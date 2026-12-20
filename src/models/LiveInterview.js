const mongoose = require('mongoose');

const ParticipantSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      trim: true,
      default: '',
    },
    email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
    },
    role: {
      type: String,
      enum: ['interviewer', 'candidate', 'guest'],
      default: 'guest',
    },
    invitationStatus: {
      type: String,
      enum: ['pending', 'sent', 'failed'],
      default: 'pending',
    },
    lastError: {
      type: String,
      default: '',
    },
    invitedAt: {
      type: Date,
    },
  },
  { _id: true }
);

const LiveInterviewSchema = new mongoose.Schema(
  {
    meetingId: {
      type: String,
      required: true,
      unique: true,
      index: true,
      trim: true,
    },
    title: {
      type: String,
      required: [true, 'Meeting title is required'],
      trim: true,
      maxlength: 160,
    },
    description: {
      type: String,
      trim: true,
      default: '',
      maxlength: 2000,
    },
    interviewType: {
      type: String,
      enum: ['Technical', 'System Design', 'Behavioral', 'HR', 'Panel', 'Screening'],
      default: 'Technical',
    },
    scheduledAt: {
      type: Date,
      required: [true, 'Interview date and start time are required'],
      index: true,
    },
    endsAt: {
      type: Date,
      required: true,
    },
    duration: {
      type: Number,
      required: [true, 'Duration in minutes is required'],
      min: [15, 'Duration must be at least 15 minutes'],
      max: [480, 'Duration cannot exceed 480 minutes'],
    },
    timezone: {
      type: String,
      default: 'UTC',
      trim: true,
    },
    instructions: {
      type: String,
      trim: true,
      default: '',
      maxlength: 2000,
    },
    host: {
      userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true,
      },
      name: {
        type: String,
        required: true,
        trim: true,
      },
      email: {
        type: String,
        required: true,
        lowercase: true,
        trim: true,
      },
    },
    candidate: {
      name: {
        type: String,
        required: [true, 'Candidate name is required'],
        trim: true,
      },
      email: {
        type: String,
        required: [true, 'Candidate email is required'],
        lowercase: true,
        trim: true,
      },
    },
    participants: {
      type: [ParticipantSchema],
      default: [],
    },
    invitationTokenHash: {
      type: String,
      required: true,
      select: false,
    },
    invitationTokenEncrypted: {
      type: String,
      required: true,
      select: false,
    },
    accessSettings: {
      autoGenerateLink: { type: Boolean, default: true },
      waitingRoomEnabled: { type: Boolean, default: true },
      allowJoinBeforeHost: { type: Boolean, default: false },
      requireHostAuth: { type: Boolean, default: true },
      allowGuests: { type: Boolean, default: true },
      accessLevel: {
        type: String,
        enum: ['invite_only', 'authenticated_only', 'anyone_with_link'],
        default: 'invite_only',
      },
    },
    status: {
      type: String,
      enum: ['upcoming', 'live', 'completed', 'cancelled', 'missed'],
      default: 'upcoming',
      index: true,
    },
    invitationStatus: {
      type: String,
      enum: ['pending', 'sent', 'partial', 'failed'],
      default: 'pending',
    },
    invitationMeta: {
      sentCount: { type: Number, default: 0 },
      failedCount: { type: Number, default: 0 },
      lastSentAt: { type: Date },
      lastError: { type: String, default: '' },
    },
    sequence: {
      type: Number,
      default: 0,
    },
    reminder24hSent: {
      type: Boolean,
      default: false,
    },
    reminder15mSent: {
      type: Boolean,
      default: false,
    },
    startedAt: {
      type: Date,
    },
    endedAt: {
      type: Date,
    },
    cancelledAt: {
      type: Date,
    },
    cancelReason: {
      type: String,
      default: '',
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    idempotencyKey: {
      type: String,
      trim: true,
    },
  },
  {
    timestamps: true,
  }
);

LiveInterviewSchema.index(
  { createdBy: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string', $ne: '' } } }
);

module.exports = mongoose.model('LiveInterview', LiveInterviewSchema);
