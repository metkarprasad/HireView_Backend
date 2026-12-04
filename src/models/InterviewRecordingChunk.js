/**
 * models/InterviewRecordingChunk.js
 * Mongoose Schema & Model for Individual Video Recording Chunks.
 * Enforces UNIQUE(recordingId, chunkIndex) for idempotency and storage tracking.
 */

const mongoose = require('mongoose');
const { STORAGE_CONFIG } = require('../src/constants/recordingConstants');

const CHUNK_STATUS_ENUM = ['PENDING', 'UPLOADING', 'UPLOADED', 'FAILED', 'RETRYING'];

const InterviewRecordingChunkSchema = new mongoose.Schema(
  {
    recordingId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'InterviewRecording',
      required: [true, 'Recording ID is required'],
      index: true,
    },
    attemptId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'InterviewAttempt',
      required: [true, 'Attempt ID is required'],
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User ID is required'],
      index: true,
    },
    chunkIndex: {
      type: Number,
      required: [true, 'Chunk index is required'],
      min: 0,
    },
    storagePath: {
      type: String,
      required: [true, 'Deterministic storage path is required'],
      trim: true,
    },
    bucketName: {
      type: String,
      required: [true, 'Bucket name is required'],
      default: STORAGE_CONFIG.DEFAULT_BUCKET,
      trim: true,
    },
    sizeBytes: {
      type: Number,
      default: 0,
      min: 0,
    },
    mimeType: {
      type: String,
      default: STORAGE_CONFIG.DEFAULT_MIME_TYPE,
      trim: true,
    },
    status: {
      type: String,
      enum: CHUNK_STATUS_ENUM,
      default: 'PENDING',
      index: true,
    },
    retryCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    uploadedAt: {
      type: Date,
      default: null,
    },
    errorMessage: {
      type: String,
      default: null,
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

// Mandatory Compound Unique Constraint: One logical record per chunkIndex for any given recording
InterviewRecordingChunkSchema.index({ recordingId: 1, chunkIndex: 1 }, { unique: true });
InterviewRecordingChunkSchema.index({ userId: 1, status: 1 });

module.exports = mongoose.model('InterviewRecordingChunk', InterviewRecordingChunkSchema);
