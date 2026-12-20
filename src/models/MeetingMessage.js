const mongoose = require('mongoose');

const MeetingMessageSchema = new mongoose.Schema(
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
    senderId: {
      type: String,
      default: '',
    },
    senderName: {
      type: String,
      required: true,
      trim: true,
    },
    senderEmail: {
      type: String,
      default: '',
      trim: true,
    },
    senderRole: {
      type: String,
      enum: ['host', 'interviewer', 'candidate', 'guest', 'participant'],
      default: 'participant',
    },
    message: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2000,
    },
    timestamp: {
      type: Date,
      default: Date.now,
    },
  },
  {
    timestamps: true,
  }
);

module.exports = mongoose.model('MeetingMessage', MeetingMessageSchema);
