const mongoose = require('mongoose');

// A presentation in the admin library. The PDF itself lives in GridFS
// (bucket "presentations"); this document only points at it.
const presentationSchema = new mongoose.Schema({
    title: {
        type: String,
        required: true,
        trim: true,
        maxlength: 150
    },
    fileId: {
        type: mongoose.Schema.Types.ObjectId,
        required: true
    },
    fileName: {
        type: String,
        trim: true
    },
    fileSize: {
        type: Number,
        default: 0
    },
    // Page count as measured by the admin's browser at upload time, and
    // corrected by the display page once it has loaded the PDF.
    slideCount: {
        type: Number,
        default: 0,
        min: 0
    },
    createdBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true
    }
}, {
    timestamps: true
});

module.exports = mongoose.model('Presentation', presentationSchema);
