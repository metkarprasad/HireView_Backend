const mongoose = require('mongoose');

const MeetingParticipantSchema = new mongoose.Schema(
  {
    interviewId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'LiveInterview',
      required: true,
      index: true,
    },
    meetingId: {
      type: String,
      required: true,
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    guestId: {
      type: String,
      default: '',
    },
    displayName: {
      type: String,
      required: true,
      trim: true,
    },
    email: {
      type: String,
      default: '',
      lowercase: true,
      trim: true,
    },
    role: {
      type: String,
      enum: ['host', 'participant'],
      default: 'participant',
    },
    joinedAt: {
      type: Date,
      default: Date.now,
    },
    leftAt: {
      type: Date,
    },
    connectionStatus: {
      type: String,
      enum: ['connected', 'waiting', 'left', 'removed'],
      default: 'connected',
    },
  },
  {
    timestamps: true,
  }
);

module.exports = mongoose.model('MeetingParticipant', MeetingParticipantSchema);
