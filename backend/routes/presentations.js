// Live Presentation — ADMIN API.
// Every route here requires a logged-in administrator. Remote controllers
// never call these; they use the separate /api/remote router.

const express = require('express');
const mongoose = require('mongoose');
const multer = require('multer');
const QRCode = require('qrcode');
const { Readable } = require('stream');

const Presentation = require('../models/Presentation');
const PresentationSession = require('../models/PresentationSession');
const { authenticateToken, requireAdmin } = require('../middleware/auth');
const { allowedOrigins } = require('../config/origins');
const hub = require('../utils/presentationHub');

const router = express.Router();
router.use(authenticateToken, requireAdmin);

const MAX_PDF_BYTES = 40 * 1024 * 1024;
const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_PDF_BYTES, files: 1 }
});

function bucket() {
    return new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'presentations' });
}

function isPdf(buffer) {
    return buffer && buffer.length > 5 && buffer.slice(0, 5).toString('latin1') === '%PDF-';
}

function cleanTitle(value, fallback) {
    const title = String(value || '').trim().slice(0, 150);
    return title || fallback;
}

async function findActiveSession(publicId) {
    if (typeof publicId !== 'string' || publicId.length > 64) return null;
    const session = await PresentationSession.findOne({ publicId });
    if (!session) return null;
    if (session.status === 'active' && !hub.isLive(session)) {
        await hub.endSession(session, 'expired');
    }
    return session;
}

// ---------------------------------------------------------------------------
// Presentation library
// ---------------------------------------------------------------------------

router.get('/', async (req, res) => {
    try {
        const presentations = await Presentation.find({})
            .populate('createdBy', 'firstName lastName')
            .sort({ createdAt: -1 });
        res.json({ presentations });
    } catch (error) {
        console.error('List presentations error:', error);
        res.status(500).json({ error: 'Failed to load presentations' });
    }
});

router.post('/', (req, res, next) => {
    upload.single('file')(req, res, (err) => {
        if (err) {
            const message = err.code === 'LIMIT_FILE_SIZE'
                ? 'PDF is too large (40 MB maximum)'
                : 'Upload failed';
            return res.status(400).json({ error: message });
        }
        next();
    });
}, async (req, res) => {
    try {
        if (!req.file || !isPdf(req.file.buffer)) {
            return res.status(400).json({ error: 'Please choose a PDF file' });
        }

        const fileName = String(req.file.originalname || 'presentation.pdf').slice(0, 200);
        const title = cleanTitle(req.body.title, fileName.replace(/\.pdf$/i, ''));
        const slideCount = Math.max(0, Math.min(Number.parseInt(req.body.slideCount, 10) || 0, 2000));

        const uploadStream = bucket().openUploadStream(fileName, {
            contentType: 'application/pdf',
            metadata: { uploadedBy: req.user._id }
        });
        await new Promise((resolve, reject) => {
            Readable.from(req.file.buffer).pipe(uploadStream)
                .on('finish', resolve)
                .on('error', reject);
        });

        const presentation = await Presentation.create({
            title,
            fileId: uploadStream.id,
            fileName,
            fileSize: req.file.size,
            slideCount,
            createdBy: req.user._id
        });

        res.status(201).json({ message: 'Presentation uploaded', presentation });
    } catch (error) {
        console.error('Upload presentation error:', error);
        res.status(500).json({ error: 'Failed to upload presentation' });
    }
});

router.put('/:id', async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(404).json({ error: 'Presentation not found' });
        }
        const presentation = await Presentation.findById(req.params.id);
        if (!presentation) return res.status(404).json({ error: 'Presentation not found' });

        presentation.title = cleanTitle(req.body.title, presentation.title);
        await presentation.save();
        res.json({ message: 'Presentation updated', presentation });
    } catch (error) {
        console.error('Update presentation error:', error);
        res.status(500).json({ error: 'Failed to update presentation' });
    }
});

router.delete('/:id', async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(404).json({ error: 'Presentation not found' });
        }
        const presentation = await Presentation.findById(req.params.id);
        if (!presentation) return res.status(404).json({ error: 'Presentation not found' });

        const sessions = await PresentationSession.find({ presentation: presentation._id, status: 'active' });
        for (const session of sessions) {
            await hub.endSession(session, 'presentation_deleted');
        }

        try {
            await bucket().delete(presentation.fileId);
        } catch (e) {
            console.warn('Presentation file already missing:', e.message);
        }
        await presentation.deleteOne();

        res.json({ message: 'Presentation deleted' });
    } catch (error) {
        console.error('Delete presentation error:', error);
        res.status(500).json({ error: 'Failed to delete presentation' });
    }
});

// The PDF itself. Admin-only: the display screen fetches it with the admin's
// token. Remote controllers never receive presentation content.
router.get('/:id/file', async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(404).json({ error: 'Presentation not found' });
        }
        const presentation = await Presentation.findById(req.params.id);
        if (!presentation) return res.status(404).json({ error: 'Presentation not found' });

        res.set({
            'Content-Type': 'application/pdf',
            'Cache-Control': 'private, no-store'
        });
        bucket().openDownloadStream(presentation.fileId)
            .on('error', () => {
                if (!res.headersSent) res.status(404).json({ error: 'Presentation file missing' });
                else res.end();
            })
            .pipe(res);
    } catch (error) {
        console.error('Download presentation error:', error);
        res.status(500).json({ error: 'Failed to load presentation' });
    }
});

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

// Launch a live session for a presentation.
router.post('/:id/sessions', async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(404).json({ error: 'Presentation not found' });
        }
        const presentation = await Presentation.findById(req.params.id);
        if (!presentation) return res.status(404).json({ error: 'Presentation not found' });

        const session = await PresentationSession.create({
            publicId: hub.randomToken(16),
            joinKey: hub.randomToken(24),
            presentation: presentation._id,
            title: presentation.title,
            slideCount: presentation.slideCount,
            requireApproval: req.body.requireApproval !== false,
            remoteControlEnabled: req.body.remoteControlEnabled !== false,
            createdBy: req.user._id,
            expiresAt: new Date(Date.now() + hub.SESSION_HOURS * 60 * 60 * 1000)
        });

        res.status(201).json({ message: 'Session launched', session: hub.adminView(session) });
    } catch (error) {
        console.error('Launch session error:', error);
        res.status(500).json({ error: 'Failed to launch session' });
    }
});

router.get('/sessions/active', async (req, res) => {
    try {
        const sessions = await PresentationSession.find({
            status: 'active',
            expiresAt: { $gt: new Date() }
        }).sort({ createdAt: -1 });
        res.json({ sessions: sessions.map(hub.adminView) });
    } catch (error) {
        console.error('List sessions error:', error);
        res.status(500).json({ error: 'Failed to load sessions' });
    }
});

router.get('/sessions/:sid', async (req, res) => {
    const session = await findActiveSession(req.params.sid).catch(() => null);
    if (!session) return res.status(404).json({ error: 'Session not found' });
    res.json({ session: hub.adminView(session) });
});

// Join link + QR code. The link is built for the site the admin is using, but
// only if that site is one this API trusts.
router.get('/sessions/:sid/join-link', async (req, res) => {
    try {
        const session = await findActiveSession(req.params.sid);
        if (!session || !hub.isLive(session)) return res.status(404).json({ error: 'Session not found or ended' });

        const requested = String(req.query.origin || '');
        const origin = allowedOrigins.includes(requested)
            ? requested
            : (allowedOrigins.find((o) => o.startsWith('https://')) || allowedOrigins[0]);

        const joinUrl = `${origin}/remote.html?s=${encodeURIComponent(session.publicId)}#k=${encodeURIComponent(session.joinKey)}`;
        const qrSvg = await QRCode.toString(joinUrl, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });

        res.set('Cache-Control', 'no-store');
        res.json({ joinUrl, qrSvg });
    } catch (error) {
        console.error('Join link error:', error);
        res.status(500).json({ error: 'Failed to build join link' });
    }
});

// Live state for the display screen and the dashboard.
router.get('/sessions/:sid/stream', async (req, res) => {
    const session = await findActiveSession(req.params.sid).catch(() => null);
    if (!session || !hub.isLive(session)) return res.status(404).json({ error: 'Session not found or ended' });
    hub.openStream(req, res, session, 'admin');
});

router.post('/sessions/:sid/navigate', async (req, res) => {
    try {
        const { action, slide } = req.body || {};
        if (!['next', 'prev', 'first', 'last', 'goto'].includes(action)) {
            return res.status(400).json({ error: 'Unknown action' });
        }
        const session = await hub.navigate(req.params.sid, action, slide);
        if (!session || !hub.isLive(session)) return res.status(404).json({ error: 'Session not found or ended' });
        res.json({ currentSlide: session.currentSlide, slideCount: session.slideCount });
    } catch (error) {
        console.error('Admin navigate error:', error);
        res.status(500).json({ error: 'Failed to change slide' });
    }
});

// Settings: remote control on/off, approval required for new devices.
router.patch('/sessions/:sid', async (req, res) => {
    try {
        const session = await findActiveSession(req.params.sid);
        if (!session || !hub.isLive(session)) return res.status(404).json({ error: 'Session not found or ended' });

        if (typeof req.body.remoteControlEnabled === 'boolean') {
            session.remoteControlEnabled = req.body.remoteControlEnabled;
        }
        if (typeof req.body.requireApproval === 'boolean') {
            session.requireApproval = req.body.requireApproval;
        }
        await session.save();
        hub.broadcast(session);
        res.json({ session: hub.adminView(session) });
    } catch (error) {
        console.error('Update session error:', error);
        res.status(500).json({ error: 'Failed to update session' });
    }
});

// The display screen reports the real page count once the PDF has loaded.
router.post('/sessions/:sid/slide-count', async (req, res) => {
    try {
        const count = Number.parseInt(req.body.slideCount, 10);
        if (!Number.isInteger(count) || count < 1 || count > 2000) {
            return res.status(400).json({ error: 'Invalid slide count' });
        }
        const session = await findActiveSession(req.params.sid);
        if (!session || !hub.isLive(session)) return res.status(404).json({ error: 'Session not found or ended' });

        if (session.slideCount !== count) {
            session.slideCount = count;
            if (session.currentSlide > count) session.currentSlide = count;
            await session.save();
            await Presentation.updateOne({ _id: session.presentation }, { $set: { slideCount: count } });
            hub.broadcast(session);
        }
        res.json({ slideCount: count });
    } catch (error) {
        console.error('Slide count error:', error);
        res.status(500).json({ error: 'Failed to save slide count' });
    }
});

async function setDeviceStatus(req, res, status) {
    try {
        const session = await findActiveSession(req.params.sid);
        if (!session || !hub.isLive(session)) return res.status(404).json({ error: 'Session not found or ended' });

        const device = session.devices.find((d) => d.deviceId === req.params.deviceId);
        if (!device || device.status === 'revoked') return res.status(404).json({ error: 'Device not found' });

        device.status = status;
        await session.save();
        hub.broadcast(session);
        res.json({ session: hub.adminView(session) });
    } catch (error) {
        console.error('Device status error:', error);
        res.status(500).json({ error: 'Failed to update device' });
    }
}

router.post('/sessions/:sid/devices/:deviceId/authorize', (req, res) => setDeviceStatus(req, res, 'authorized'));
router.post('/sessions/:sid/devices/:deviceId/revoke', (req, res) => setDeviceStatus(req, res, 'revoked'));

// New join link: old links/QR codes stop working for new devices.
router.post('/sessions/:sid/rotate-key', async (req, res) => {
    try {
        const session = await findActiveSession(req.params.sid);
        if (!session || !hub.isLive(session)) return res.status(404).json({ error: 'Session not found or ended' });
        session.joinKey = hub.randomToken(24);
        await session.save();
        res.json({ message: 'Join link replaced' });
    } catch (error) {
        console.error('Rotate key error:', error);
        res.status(500).json({ error: 'Failed to replace join link' });
    }
});

router.post('/sessions/:sid/end', async (req, res) => {
    try {
        const session = await findActiveSession(req.params.sid);
        if (!session) return res.status(404).json({ error: 'Session not found' });
        await hub.endSession(session, 'ended_by_admin');
        res.json({ message: 'Session ended' });
    } catch (error) {
        console.error('End session error:', error);
        res.status(500).json({ error: 'Failed to end session' });
    }
});

module.exports = router;
