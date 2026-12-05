// Live Presentation hub: keeps the open event streams for each session and
// pushes session state to them. Two kinds of listener exist:
//   - admin  : the display screen and the Admin Dashboard (full state)
//   - device : a remote controller (only what a controller needs to know)
//
// Streams are Server-Sent-Events-formatted responses read with fetch(), so
// credentials travel in the Authorization header rather than in the URL.

const crypto = require('crypto');
const PresentationSession = require('../models/PresentationSession');

const HEARTBEAT_MS = 25 * 1000;
const SESSION_HOURS = Number(process.env.PRESENTATION_SESSION_HOURS) || 6;
const PURGE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

// publicId -> Set<{ res, role, deviceId }>
const listeners = new Map();

function randomToken(bytes = 32) {
    return crypto.randomBytes(bytes).toString('base64url');
}

function hashToken(token) {
    return crypto.createHash('sha256').update(String(token)).digest('hex');
}

// Constant-time string comparison for secrets.
function safeEqual(a, b) {
    const bufA = Buffer.from(String(a));
    const bufB = Buffer.from(String(b));
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

function connectedDeviceIds(publicId) {
    const ids = new Set();
    const set = listeners.get(publicId);
    if (set) {
        for (const l of set) {
            if (l.role === 'device') ids.add(l.deviceId);
        }
    }
    return ids;
}

function isLive(session) {
    return session.status === 'active' && session.expiresAt > new Date();
}

function adminView(session) {
    const connected = connectedDeviceIds(session.publicId);
    return {
        sessionId: session.publicId,
        presentationId: String(session.presentation && session.presentation._id
            ? session.presentation._id
            : session.presentation),
        title: session.title,
        status: isLive(session) ? 'active' : 'ended',
        currentSlide: session.currentSlide,
        slideCount: session.slideCount,
        remoteControlEnabled: session.remoteControlEnabled,
        requireApproval: session.requireApproval,
        expiresAt: session.expiresAt,
        createdAt: session.createdAt,
        devices: session.devices
            .filter((d) => d.status !== 'revoked')
            .map((d) => ({
                deviceId: d.deviceId,
                name: d.name,
                status: d.status,
                connected: connected.has(d.deviceId),
                joinedAt: d.joinedAt,
                lastSeenAt: d.lastSeenAt
            }))
    };
}

// What a remote controller is allowed to see: no join key, no other devices,
// no presentation id or file.
function deviceView(session, deviceId) {
    const device = session.devices.find((d) => d.deviceId === deviceId);
    const live = isLive(session);
    return {
        title: session.title,
        status: live ? 'active' : 'ended',
        currentSlide: session.currentSlide,
        slideCount: session.slideCount,
        remoteControlEnabled: session.remoteControlEnabled,
        you: device ? { name: device.name, status: device.status } : { status: 'revoked' },
        canControl: Boolean(live && device && device.status === 'authorized' && session.remoteControlEnabled)
    };
}

function write(res, event, data) {
    if (res.writableEnded || res.destroyed) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function closeListener(publicId, listener) {
    const set = listeners.get(publicId);
    if (set) {
        set.delete(listener);
        if (!set.size) listeners.delete(publicId);
    }
    if (!listener.res.writableEnded) listener.res.end();
}

function openStream(req, res, session, role, deviceId) {
    res.status(200);
    res.set({
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
    });
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    const listener = { res, role, deviceId };
    if (!listeners.has(session.publicId)) listeners.set(session.publicId, new Set());
    listeners.get(session.publicId).add(listener);

    write(res, 'state', role === 'admin' ? adminView(session) : deviceView(session, deviceId));

    const heartbeat = setInterval(() => {
        if (!res.writableEnded && !res.destroyed) res.write(': ping\n\n');
    }, HEARTBEAT_MS);

    res.on('close', () => {
        clearInterval(heartbeat);
        const set = listeners.get(session.publicId);
        if (set) {
            set.delete(listener);
            if (!set.size) listeners.delete(session.publicId);
        }
        // A controller dropping off changes the admin's device list.
        if (role === 'device') {
            PresentationSession.findOne({ publicId: session.publicId })
                .then((fresh) => { if (fresh) broadcast(fresh); })
                .catch(() => {});
        }
    });

    // A newly connected controller shows up as "connected" for admins.
    if (role === 'device') broadcast(session, { adminsOnly: true });
}

// Push the current state to everyone listening on this session. Devices that
// are no longer authorized to listen are sent their final state and dropped.
function broadcast(session, { adminsOnly = false } = {}) {
    const set = listeners.get(session.publicId);
    if (!set) return;

    const live = isLive(session);
    const admin = adminView(session);

    for (const l of Array.from(set)) {
        if (l.role === 'admin') {
            write(l.res, live ? 'state' : 'ended', admin);
            if (!live) closeListener(session.publicId, l);
            continue;
        }
        if (adminsOnly) continue;

        const view = deviceView(session, l.deviceId);
        if (!live) {
            write(l.res, 'ended', view);
            closeListener(session.publicId, l);
        } else if (view.you.status === 'revoked') {
            write(l.res, 'revoked', view);
            closeListener(session.publicId, l);
        } else {
            write(l.res, 'state', view);
        }
    }
}

// Move the slide. Uses a conditional update so two controllers pressing NEXT
// at the same moment advance one slide each rather than racing.
async function navigate(publicId, action, slide) {
    for (let attempt = 0; attempt < 5; attempt++) {
        const session = await PresentationSession.findOne({ publicId, status: 'active' });
        if (!session || !isLive(session)) return null;

        const max = session.slideCount > 0 ? session.slideCount : Number.MAX_SAFE_INTEGER;
        let target = session.currentSlide;
        if (action === 'next') target += 1;
        else if (action === 'prev') target -= 1;
        else if (action === 'first') target = 1;
        else if (action === 'last' && session.slideCount > 0) target = session.slideCount;
        else if (action === 'goto') target = Number(slide);
        if (!Number.isInteger(target)) return session;
        target = Math.min(Math.max(target, 1), max);

        if (target === session.currentSlide) return session;

        const updated = await PresentationSession.findOneAndUpdate(
            { _id: session._id, status: 'active', currentSlide: session.currentSlide },
            { $set: { currentSlide: target } },
            { new: true }
        );
        if (updated) {
            broadcast(updated);
            return updated;
        }
    }
    return PresentationSession.findOne({ publicId });
}

async function endSession(session, reason) {
    if (session.status !== 'ended') {
        session.status = 'ended';
        session.endedAt = new Date();
        session.endReason = reason;
        session.purgeAt = new Date(Date.now() + PURGE_AFTER_MS);
        await session.save();
    }
    broadcast(session);
    return session;
}

// End sessions whose time ran out, and tell anyone still listening.
async function sweepExpired() {
    try {
        const expired = await PresentationSession.find({
            status: 'active',
            expiresAt: { $lte: new Date() }
        });
        for (const session of expired) {
            await endSession(session, 'expired');
        }
    } catch (error) {
        console.error('Presentation session sweep error:', error.message);
    }
}

const sweepTimer = setInterval(sweepExpired, 60 * 1000);
if (sweepTimer.unref) sweepTimer.unref();

module.exports = {
    SESSION_HOURS,
    randomToken,
    hashToken,
    safeEqual,
    isLive,
    adminView,
    deviceView,
    openStream,
    broadcast,
    navigate,
    endSession
};
