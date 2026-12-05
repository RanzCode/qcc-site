// Live Presentation — REMOTE CONTROLLER API (public, no admin login).
//
// A device can only reach a session by presenting that session's join key
// (from the link / QR code). Joining returns a per-device bearer token that
// works for that one session only. Devices can read the slide position and
// send NEXT / BACK when an admin has authorized them; nothing else.
// No admin data, presentation files or management actions are reachable here.

const express = require('express');
const rateLimit = require('express-rate-limit');

const PresentationSession = require('../models/PresentationSession');
const hub = require('../utils/presentationHub');

const router = express.Router();

const MAX_DEVICES_PER_SESSION = Number(process.env.PRESENTATION_MAX_DEVICES) || 50;
const MIN_COMMAND_INTERVAL_MS = 200;
const LAST_SEEN_WRITE_MS = 30 * 1000;

function limiter(windowMs, max, message) {
    return rateLimit({
        windowMs,
        max,
        standardHeaders: true,
        legacyHeaders: false,
        handler: (req, res) => res.status(429).json({ error: message })
    });
}

// Join attempts are the brute-force surface: keep them tight per IP.
const joinLimiter = limiter(10 * 60 * 1000, 20, 'Too many join attempts. Please wait a few minutes.');
const commandLimiter = limiter(60 * 1000, 120, 'Too many requests. Slow down a little.');
const streamLimiter = limiter(60 * 1000, 30, 'Too many reconnects. Please wait a moment.');

// Same response for "no such session", "wrong key" and "ended" so the API
// does not reveal which sessions exist.
const NOT_AVAILABLE = { error: 'This presentation session is not available. Ask the presenter for a new link.' };

// deviceId -> timestamp of last accepted command (per-device throttle)
const lastCommandAt = new Map();

function validId(value, max = 64) {
    return typeof value === 'string' && value.length > 0 && value.length <= max && /^[A-Za-z0-9_-]+$/.test(value);
}

function bearer(req) {
    const header = req.headers.authorization || '';
    const [scheme, token] = header.split(' ');
    return scheme === 'Bearer' && validId(token, 128) ? token : null;
}

// Resolve the session + device from the URL and the device's bearer token.
async function deviceAuth(req, res, next) {
    try {
        const token = bearer(req);
        if (!validId(req.params.sid) || !token) return res.status(401).json(NOT_AVAILABLE);

        const session = await PresentationSession.findOne({ publicId: req.params.sid });
        if (!session) return res.status(401).json(NOT_AVAILABLE);
        if (session.status === 'active' && !hub.isLive(session)) {
            await hub.endSession(session, 'expired');
        }
        if (!hub.isLive(session)) return res.status(410).json({ error: 'This presentation has ended.' });

        const tokenHash = hub.hashToken(token);
        const device = session.devices.find((d) => hub.safeEqual(d.tokenHash, tokenHash));
        if (!device) return res.status(401).json(NOT_AVAILABLE);
        if (device.status === 'revoked') {
            return res.status(403).json({ error: 'The presenter disconnected this device.' });
        }

        req.presentationSession = session;
        req.device = device;
        next();
    } catch (error) {
        console.error('Remote auth error:', error);
        res.status(500).json({ error: 'Something went wrong' });
    }
}

async function touch(session, device) {
    if (Date.now() - new Date(device.lastSeenAt).getTime() < LAST_SEEN_WRITE_MS) return;
    await PresentationSession.updateOne(
        { _id: session._id, 'devices.deviceId': device.deviceId },
        { $set: { 'devices.$.lastSeenAt': new Date() } }
    ).catch(() => {});
}

// Join with the key from the link / QR code.
router.post('/sessions/:sid/join', joinLimiter, async (req, res) => {
    try {
        const { key } = req.body || {};
        if (!validId(req.params.sid) || !validId(key, 128)) return res.status(404).json(NOT_AVAILABLE);

        const session = await PresentationSession.findOne({ publicId: req.params.sid });
        if (!session || !hub.isLive(session) || !hub.safeEqual(session.joinKey, key)) {
            return res.status(404).json(NOT_AVAILABLE);
        }

        const activeDevices = session.devices.filter((d) => d.status !== 'revoked').length;
        if (activeDevices >= MAX_DEVICES_PER_SESSION) {
            return res.status(429).json({ error: 'This session has reached its device limit.' });
        }

        const name = String((req.body && req.body.name) || '')
            .replace(/[\u0000-\u001f<>]/g, '')
            .trim()
            .slice(0, 40) || 'Remote device';

        const token = hub.randomToken(32);
        const device = {
            deviceId: hub.randomToken(9),
            tokenHash: hub.hashToken(token),
            name,
            status: session.requireApproval ? 'pending' : 'authorized',
            joinedAt: new Date(),
            lastSeenAt: new Date()
        };

        const updated = await PresentationSession.findOneAndUpdate(
            { _id: session._id, status: 'active' },
            { $push: { devices: device } },
            { new: true }
        );
        if (!updated) return res.status(404).json(NOT_AVAILABLE);
        hub.broadcast(updated, { adminsOnly: true });

        res.status(201).json({
            deviceToken: token,
            state: hub.deviceView(updated, device.deviceId)
        });
    } catch (error) {
        console.error('Remote join error:', error);
        res.status(500).json({ error: 'Could not join the session' });
    }
});

router.get('/sessions/:sid/stream', streamLimiter, deviceAuth, async (req, res) => {
    await touch(req.presentationSession, req.device);
    hub.openStream(req, res, req.presentationSession, 'device', req.device.deviceId);
});

router.get('/sessions/:sid/state', commandLimiter, deviceAuth, (req, res) => {
    res.json({ state: hub.deviceView(req.presentationSession, req.device.deviceId) });
});

// NEXT / BACK only. Authorization is re-checked on every command.
router.post('/sessions/:sid/navigate', commandLimiter, deviceAuth, async (req, res) => {
    try {
        const session = req.presentationSession;
        const device = req.device;
        const action = req.body && req.body.action;

        if (action !== 'next' && action !== 'prev') {
            return res.status(400).json({ error: 'Only NEXT and BACK are allowed' });
        }
        if (device.status !== 'authorized') {
            return res.status(403).json({ error: 'Waiting for the presenter to approve this device.' });
        }
        if (!session.remoteControlEnabled) {
            return res.status(403).json({ error: 'The presenter has paused remote control.' });
        }

        const now = Date.now();
        const last = lastCommandAt.get(device.deviceId) || 0;
        if (now - last < MIN_COMMAND_INTERVAL_MS) {
            return res.status(429).json({ error: 'Too fast — try again.' });
        }
        lastCommandAt.set(device.deviceId, now);

        const updated = await hub.navigate(session.publicId, action);
        if (!updated || !hub.isLive(updated)) return res.status(410).json({ error: 'This presentation has ended.' });

        touch(session, device);
        res.json({ state: hub.deviceView(updated, device.deviceId) });
    } catch (error) {
        console.error('Remote navigate error:', error);
        res.status(500).json({ error: 'Could not change the slide' });
    }
});

// Device leaves on its own; its token stops working.
router.post('/sessions/:sid/leave', commandLimiter, deviceAuth, async (req, res) => {
    try {
        const updated = await PresentationSession.findOneAndUpdate(
            { _id: req.presentationSession._id, 'devices.deviceId': req.device.deviceId },
            { $set: { 'devices.$.status': 'revoked' } },
            { new: true }
        );
        lastCommandAt.delete(req.device.deviceId);
        if (updated) hub.broadcast(updated);
        res.json({ message: 'Left the session' });
    } catch (error) {
        console.error('Remote leave error:', error);
        res.status(500).json({ error: 'Could not leave the session' });
    }
});

// Keep the throttle map from growing forever.
const cleanup = setInterval(() => {
    const cutoff = Date.now() - 10 * 60 * 1000;
    for (const [id, ts] of lastCommandAt) {
        if (ts < cutoff) lastCommandAt.delete(id);
    }
}, 5 * 60 * 1000);
if (cleanup.unref) cleanup.unref();

module.exports = router;
