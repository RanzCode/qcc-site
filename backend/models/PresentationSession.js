const mongoose = require('mongoose');

// A device that joined a live session through its link or QR code.
// Only a SHA-256 hash of the device's bearer token is stored.
const deviceSchema = new mongoose.Schema({
    deviceId: { type: String, required: true },
    tokenHash: { type: String, required: true },
    name: { type: String, trim: true, maxlength: 40, default: 'Remote device' },
    status: {
        type: String,
        enum: ['pending', 'authorized', 'revoked'],
        default: 'pending'
    },
    joinedAt: { type: Date, default: Date.now },
    lastSeenAt: { type: Date, default: Date.now }
}, { _id: false });

const presentationSessionSchema = new mongoose.Schema({
    // Random, unguessable id used in URLs. Never the Mongo _id.
    publicId: { type: String, required: true, unique: true, index: true },
    // Secret carried in the join link / QR code. Rotating it stops new joins
    // through old links without affecting devices that already joined.
    joinKey: { type: String, required: true },
    presentation: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Presentation',
        required: true
    },
    title: { type: String, trim: true },
    status: {
        type: String,
        enum: ['active', 'ended'],
        default: 'active',
        index: true
    },
    currentSlide: { type: Number, default: 1, min: 1 },
    slideCount: { type: Number, default: 0, min: 0 },
    // Master switch: when false, no remote device can change slides.
    remoteControlEnabled: { type: Boolean, default: true },
    // When true, new devices wait in "pending" until an admin authorizes them.
    requireApproval: { type: Boolean, default: true },
    devices: { type: [deviceSchema], default: [] },
    createdBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true
    },
    expiresAt: { type: Date, required: true },
    endedAt: { type: Date, default: null },
    endReason: { type: String, default: null },
    // Ended sessions are removed from the database 30 days after they end.
    purgeAt: { type: Date, default: null }
}, {
    timestamps: true
});

presentationSessionSchema.index({ purgeAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('PresentationSession', presentationSessionSchema);
