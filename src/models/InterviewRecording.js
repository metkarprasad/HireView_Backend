/**
 * models/InterviewRecording.js
 * Mongoose Schema & Model for Interview Video Recording Sessions.
 * Exactly one recording session per InterviewAttempt.
 */

const mongoose = require('mongoose');
const { RECORDING_STATUS, STORAGE_CONFIG } = require('../src/constants/recordingConstants');

const InterviewRecordingSchema = new mongoose.Schema(
  {
    attemptId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'InterviewAttempt',
      required: [true, 'Attempt ID is required for a recording session'],
      unique: true, // Core Business Rule: At most ONE recording session per interview attempt
      index: true,
    },
    interviewId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Interview',
      required: [true, 'Interview ID is required'],
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User ID is required'],
      index: true,
    },
    bucketName: {
      type: String,
      required: [true, 'Storage bucket name is required'],
      default: STORAGE_CONFIG.DEFAULT_BUCKET,
      trim: true,
    },
    storagePathPrefix: {
      type: String,
      required: [true, 'Storage path prefix is required'],
      trim: true,
    },
    status: {
      type: String,
      enum: Object.values(RECORDING_STATUS),
      default: RECORDING_STATUS.INITIALIZED,
      required: true,
      index: true,
    },
    mimeType: {
      type: String,
      default: STORAGE_CONFIG.DEFAULT_MIME_TYPE,
      trim: true,
    },
    totalChunks: {
      type: Number,
      default: 0,
      min: 0,
    },
    uploadedChunks: {
      type: Number,
      default: 0,
      min: 0,
    },
    durationSeconds: {
      type: Number,
      default: null,
      min: 0,
    },
    totalSizeBytes: {
      type: Number,
      default: 0,
      min: 0,
    },
    startedAt: {
      type: Date,
      default: Date.now,
    },
    completedAt: {
      type: Date,
      default: null,
    },
    errorMessage: {
      type: String,
      default: null,
      trim: true,
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform(doc, ret) {
        ret.id = ret._id;
        delete ret.__v;
        return ret;
      },
    },
  }
);

// Compound index for user query isolation and sorting
InterviewRecordingSchema.index({ userId: 1, createdAt: -1 });

module.exports = mongoose.model('InterviewRecording', InterviewRecordingSchema);
