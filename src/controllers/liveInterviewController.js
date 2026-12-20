const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const LiveInterview = require('../models/LiveInterview');
const User = require('../models/User');
const emailService = require('../services/emailService');
const {
  generateMeetingId,
  generateSecureToken,
  hashToken,
  encryptToken,
  decryptToken,
  verifyTokenHash,
  buildMeetingLink,
} = require('../utils/meetingToken');
const { generateIcsContent, buildGoogleCalendarUrl } = require('../utils/calendar');
const MeetingParticipant = require('../models/MeetingParticipant');
const MeetingMessage = require('../models/MeetingMessage');
const recordingService = require('../services/recordingService');
const { getIo } = require('../services/socketService');
const { endLiveMeetingRoom } = require('../socket/liveMeetingSocket');

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const getMeetingLinkForInterview = (interview, req = null) => {
  const rawToken = decryptToken(interview.invitationTokenEncrypted);
  return buildMeetingLink(interview.meetingId, rawToken, req);
};

const buildCalendarUrlForInterview = (interview, meetingLink) => {
  return buildGoogleCalendarUrl({
    title: interview.title,
    description: `${interview.description || ''}${interview.instructions ? `\n\nInstructions: ${interview.instructions}` : ''}`.trim(),
    startDate: interview.scheduledAt,
    endDate: interview.endsAt,
    meetingLink,
    timezone: interview.timezone,
  });
};

const serializeInterviewForHost = (interview, req = null) => {
  const meetingLink = getMeetingLinkForInterview(interview, req);
  const googleCalendarUrl = buildCalendarUrlForInterview(interview, meetingLink);

  return {
    _id: interview._id,
    id: interview._id,
    meetingId: interview.meetingId,
    title: interview.title,
    topic: interview.title,
    description: interview.description,
    interviewType: interview.interviewType,
    scheduledAt: interview.scheduledAt,
    endsAt: interview.endsAt,
    duration: interview.duration,
    timezone: interview.timezone,
    instructions: interview.instructions,
    host: interview.host,
    interviewerName: interview.host?.name || '',
    interviewerEmail: interview.host?.email || '',
    candidate: interview.candidate,
    candidateName: interview.candidate?.name || '',
    candidateEmail: interview.candidate?.email || '',
    participants: interview.participants || [],
    meetingLink,
    googleCalendarUrl,
    accessSettings: interview.accessSettings,
    status: interview.status,
    invitationStatus: interview.invitationStatus,
    invitationMeta: interview.invitationMeta,
    sequence: interview.sequence,
    startedAt: interview.startedAt,
    endedAt: interview.endedAt,
    cancelledAt: interview.cancelledAt,
    cancelReason: interview.cancelReason,
    createdAt: interview.createdAt,
    updatedAt: interview.updatedAt,
  };
};

const buildParticipantList = ({ host, candidate, additionalParticipants = [], existingParticipants = [] }) => {
  const existingByEmail = new Map(
    (existingParticipants || []).map((p) => [String(p.email).toLowerCase(), p])
  );
  const merged = new Map();

  if (candidate?.email) {
    const email = candidate.email.toLowerCase().trim();
    const prev = existingByEmail.get(email);
    merged.set(email, {
      name: candidate.name.trim(),
      email,
      role: 'candidate',
      invitationStatus: prev?.invitationStatus || 'pending',
      lastError: prev?.lastError || '',
      invitedAt: prev?.invitedAt,
    });
  }

  if (host?.email) {
    const email = host.email.toLowerCase().trim();
    if (!merged.has(email)) {
      const prev = existingByEmail.get(email);
      merged.set(email, {
        name: host.name.trim(),
        email,
        role: 'interviewer',
        invitationStatus: prev?.invitationStatus || 'pending',
        lastError: prev?.lastError || '',
        invitedAt: prev?.invitedAt,
      });
    }
  }

  for (const item of additionalParticipants || []) {
    const email = String(item?.email || '').toLowerCase().trim();
    if (!email) continue;
    if (!merged.has(email)) {
      const prev = existingByEmail.get(email);
      merged.set(email, {
        name: String(item?.name || '').trim() || email.split('@')[0],
        email,
        role: ['interviewer', 'candidate', 'guest'].includes(item?.role) ? item.role : 'guest',
        invitationStatus: prev?.invitationStatus || 'pending',
        lastError: prev?.lastError || '',
        invitedAt: prev?.invitedAt,
      });
    }
  }

  return Array.from(merged.values());
};

const computeOverallInvitationStatus = (participants) => {
  if (!participants || participants.length === 0) return 'pending';
  const sent = participants.filter((p) => p.invitationStatus === 'sent').length;
  const failed = participants.filter((p) => p.invitationStatus === 'failed').length;
  if (sent === participants.length) return 'sent';
  if (sent > 0) return 'partial';
  if (failed > 0) return 'failed';
  return 'pending';
};

async function dispatchInvitations(interview, { mode = 'all', isReschedule = false, targetEmails = null, req = null } = {}) {
  const meetingLink = getMeetingLinkForInterview(interview, req);
  const googleCalendarUrl = buildCalendarUrlForInterview(interview, meetingLink);
  const icsContent = generateIcsContent({
    uid: interview.meetingId,
    title: interview.title,
    description: `${interview.description || ''}${interview.instructions ? `\n\nInstructions: ${interview.instructions}` : ''}`.trim(),
    startDate: interview.scheduledAt,
    endDate: interview.endsAt,
    meetingLink,
    organizerName: interview.host?.name || 'HireView',
    organizerEmail: interview.host?.email || process.env.SMTP_FROM_EMAIL || 'no-reply@hireview.com',
    attendees: interview.participants,
    method: 'REQUEST',
    sequence: interview.sequence || 0,
  });

  let sentInRun = 0;
  let failedInRun = 0;
  let lastError = '';

  for (const participant of interview.participants) {
    const emailMatch =
      !Array.isArray(targetEmails) ||
      targetEmails.includes(String(participant.email || '').toLowerCase());
    const shouldSend =
      emailMatch &&
      (mode === 'all' ||
        mode === 'resend' ||
        participant.invitationStatus !== 'sent');

    if (!shouldSend) continue;

    const result = await emailService.sendLiveInterviewInvitation({
      toEmail: participant.email,
      recipientName: participant.name,
      role: participant.role,
      interview,
      meetingLink,
      isReschedule,
      icsContent,
      googleCalendarUrl,
    });

    if (result && result.delivered) {
      participant.invitationStatus = 'sent';
      participant.lastError = '';
      participant.invitedAt = new Date();
      sentInRun += 1;
    } else {
      participant.invitationStatus = 'failed';
      participant.lastError = result?.error || 'Email delivery failed';
      failedInRun += 1;
      lastError = participant.lastError;
    }
  }

  interview.invitationStatus = computeOverallInvitationStatus(interview.participants);
  interview.invitationMeta = {
    sentCount: interview.participants.filter((p) => p.invitationStatus === 'sent').length,
    failedCount: interview.participants.filter((p) => p.invitationStatus === 'failed').length,
    lastSentAt: sentInRun > 0 ? new Date() : interview.invitationMeta?.lastSentAt,
    lastError,
  };

  await interview.save();
  return { sentInRun, failedInRun, lastError };
}

const validateSchedulePayload = (body, { allowPastForCompleted = false } = {}) => {
  const errors = {};
  const title = String(body.title || body.topic || '').trim();
  const description = String(body.description || '').trim();
  const interviewType = body.interviewType || 'Technical';
  const timezone = String(body.timezone || 'UTC').trim();
  const instructions = String(body.instructions || '').trim();

  if (!title || title.length < 3) {
    errors.title = 'Meeting title must be at least 3 characters.';
  }

  const hostName = String(body.hostName || body.host?.name || '').trim();
  const hostEmail = String(body.hostEmail || body.host?.email || '').trim().toLowerCase();
  if (!hostName) {
    errors.hostName = 'Host name is required.';
  }
  if (!hostEmail || !EMAIL_REGEX.test(hostEmail)) {
    errors.hostEmail = 'Please provide a valid host email address.';
  }

  const candidateName = String(body.candidateName || body.candidate?.name || '').trim();
  const candidateEmail = String(body.candidateEmail || body.candidate?.email || '').trim().toLowerCase();
  if (!candidateName) {
    errors.candidateName = 'Candidate name is required.';
  }
  if (!candidateEmail || !EMAIL_REGEX.test(candidateEmail)) {
    errors.candidateEmail = 'Please provide a valid candidate email address.';
  }

  const scheduledDate = new Date(body.scheduledAt || body.date);
  if (Number.isNaN(scheduledDate.getTime())) {
    errors.scheduledAt = 'Please select a valid interview date and start time.';
  } else if (!allowPastForCompleted && scheduledDate.getTime() <= Date.now()) {
    errors.scheduledAt = 'Interview date and start time must be in the future.';
  }

  let durationMinutes = Number(body.duration);
  if (body.endTime && !Number.isNaN(scheduledDate.getTime())) {
    const endDate = new Date(body.endTime);
    if (Number.isNaN(endDate.getTime()) || endDate <= scheduledDate) {
      errors.endTime = 'End time must be after the start time.';
    } else {
      durationMinutes = Math.round((endDate.getTime() - scheduledDate.getTime()) / 60000);
    }
  }

  if (!Number.isFinite(durationMinutes) || durationMinutes < 15 || durationMinutes > 480) {
    errors.duration = 'Duration must be between 15 and 480 minutes.';
  }

  const additionalParticipants = Array.isArray(body.participants) ? body.participants : [];
  for (let i = 0; i < additionalParticipants.length; i++) {
    const p = additionalParticipants[i];
    const pEmail = String(p?.email || '').trim();
    if (pEmail && !EMAIL_REGEX.test(pEmail)) {
      errors[`participant_${i}`] = `Participant #${i + 1} has an invalid email address.`;
    }
  }

  const accessSettings = {
    autoGenerateLink: body.accessSettings?.autoGenerateLink !== false,
    waitingRoomEnabled: body.accessSettings?.waitingRoomEnabled !== false,
    allowJoinBeforeHost: Boolean(body.accessSettings?.allowJoinBeforeHost),
    requireHostAuth: body.accessSettings?.requireHostAuth !== false,
    allowGuests: body.accessSettings?.allowGuests !== false,
    accessLevel: ['invite_only', 'authenticated_only', 'anyone_with_link'].includes(
      body.accessSettings?.accessLevel
    )
      ? body.accessSettings.accessLevel
      : 'invite_only',
  };

  return {
    isValid: Object.keys(errors).length === 0,
    errors,
    parsed: {
      title,
      description,
      interviewType,
      scheduledAt: scheduledDate,
      duration: durationMinutes,
      endsAt: new Date(scheduledDate.getTime() + (durationMinutes || 0) * 60000),
      timezone,
      instructions,
      host: { name: hostName, email: hostEmail },
      candidate: { name: candidateName, email: candidateEmail },
      additionalParticipants,
      accessSettings,
    },
  };
};

// @desc    Schedule a new One-on-One Live Interview
// @route   POST /api/v1/live-interview/schedule
// @access  Private
exports.scheduleLiveInterview = async (req, res, next) => {
  try {
    const idempotencyKey = String(req.body.idempotencyKey || '').trim();

    if (idempotencyKey) {
      const existingByKey = await LiveInterview.findOne({
        createdBy: req.user.id,
        idempotencyKey,
      }).select('+invitationTokenEncrypted');

      if (existingByKey) {
        return res.status(200).json({
          success: true,
          duplicatePrevented: true,
          message: 'Interview already scheduled.',
          interview: serializeInterviewForHost(existingByKey),
        });
      }
    }

    const payloadWithHostDefaults = {
      ...req.body,
      hostName: req.body.hostName || req.body.host?.name || req.user.username,
      hostEmail: req.body.hostEmail || req.body.host?.email || req.user.email,
    };

    const { isValid, errors, parsed } = validateSchedulePayload(payloadWithHostDefaults);
    if (!isValid) {
      return res.status(400).json({
        success: false,
        message: Object.values(errors)[0] || 'Validation failed.',
        errors,
      });
    }

    // Check overlapping schedule for same host or candidate
    const conflict = await LiveInterview.findOne({
      status: { $in: ['upcoming', 'live'] },
      scheduledAt: { $lt: parsed.endsAt },
      endsAt: { $gt: parsed.scheduledAt },
      $or: [
        { 'host.email': parsed.host.email },
        { 'candidate.email': parsed.candidate.email },
      ],
    });

    if (conflict) {
      return res.status(409).json({
        success: false,
        message: `Schedule conflict with "${conflict.title}" (${conflict.meetingId}) at that time window.`,
      });
    }

    // Generate unique meetingId and secure token
    let meetingId = generateMeetingId();
    while (await LiveInterview.exists({ meetingId })) {
      meetingId = generateMeetingId();
    }

    const rawToken = generateSecureToken();
    const invitationTokenHash = hashToken(rawToken);
    const invitationTokenEncrypted = encryptToken(rawToken);

    const participants = buildParticipantList({
      host: parsed.host,
      candidate: parsed.candidate,
      additionalParticipants: parsed.additionalParticipants,
    });

    const interview = await LiveInterview.create({
      meetingId,
      title: parsed.title,
      description: parsed.description,
      interviewType: parsed.interviewType,
      scheduledAt: parsed.scheduledAt,
      endsAt: parsed.endsAt,
      duration: parsed.duration,
      timezone: parsed.timezone,
      instructions: parsed.instructions,
      host: {
        userId: req.user.id,
        name: parsed.host.name,
        email: parsed.host.email,
      },
      candidate: parsed.candidate,
      participants,
      invitationTokenHash,
      invitationTokenEncrypted,
      accessSettings: parsed.accessSettings,
      status: 'upcoming',
      invitationStatus: 'pending',
      createdBy: req.user.id,
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });

    const sendInvitations = req.body.sendInvitations !== false;
    let deliverySummary = { sentInRun: 0, failedInRun: 0, lastError: '' };

    if (sendInvitations) {
      deliverySummary = await dispatchInvitations(interview, {
        mode: 'all',
        isReschedule: false,
        req,
      });
    }

    const saved = await LiveInterview.findById(interview._id).select('+invitationTokenEncrypted');

    return res.status(201).json({
      success: true,
      message: sendInvitations
        ? deliverySummary.failedInRun === 0
          ? 'Interview scheduled and invitations sent successfully.'
          : deliverySummary.sentInRun > 0
          ? 'Interview scheduled, but some email invitations failed to deliver.'
          : 'Interview scheduled, but email invitation delivery failed.'
        : 'Interview scheduled. Invitations saved as pending (Send Later).',
      deliverySummary,
      interview: serializeInterviewForHost(saved, req),
    });
  } catch (err) {
    if (err.code === 11000 && req.body.idempotencyKey) {
      const existing = await LiveInterview.findOne({
        createdBy: req.user.id,
        idempotencyKey: req.body.idempotencyKey,
      }).select('+invitationTokenEncrypted');
      if (existing) {
        return res.status(200).json({
          success: true,
          duplicatePrevented: true,
          interview: serializeInterviewForHost(existing),
        });
      }
    }
    next(err);
  }
};

const buildUserAccessFilter = (userId, userEmail) => ({
  $or: [
    { createdBy: userId },
    { 'host.userId': userId },
    ...(userEmail
      ? [
          { 'host.email': userEmail },
          { 'candidate.email': userEmail },
          { 'participants.email': userEmail },
        ]
      : []),
  ],
});

const syncMissedInterviews = async (userId, userEmail) => {
  const cutoff = new Date(Date.now() - 60 * 60 * 1000);
  await LiveInterview.updateMany(
    {
      ...buildUserAccessFilter(userId, userEmail),
      status: 'upcoming',
      endsAt: { $lt: cutoff },
    },
    { $set: { status: 'missed' } }
  );
};

// @desc    Get all One-on-One Live Interviews for authenticated user
// @route   GET /api/v1/live-interview
// @access  Private
exports.getLiveInterviews = async (req, res, next) => {
  try {
    const userEmail = String(req.user.email || '').toLowerCase();
    await syncMissedInterviews(req.user.id, userEmail);

    const filter = buildUserAccessFilter(req.user.id, userEmail);

    if (req.query.status && req.query.status !== 'all') {
      filter.status = String(req.query.status).toLowerCase();
    }

    const sortDir = req.query.sort === 'desc' ? -1 : 1;
    const docs = await LiveInterview.find(filter)
      .select('+invitationTokenEncrypted')
      .sort({ scheduledAt: sortDir, createdAt: -1 });

    const interviews = docs.map((doc) => serializeInterviewForHost(doc, req));

    return res.status(200).json({
      success: true,
      count: interviews.length,
      interviews,
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Get One-on-One Live Interview analytics & reports
// @route   GET /api/v1/live-interview/analytics
// @access  Private
exports.getLiveInterviewAnalytics = async (req, res, next) => {
  try {
    const userEmail = String(req.user.email || '').toLowerCase();
    await syncMissedInterviews(req.user.id, userEmail);

    const filter = buildUserAccessFilter(req.user.id, userEmail);

    if (req.query.from || req.query.to) {
      filter.scheduledAt = {};
      if (req.query.from) {
        const rawFrom = String(req.query.from).trim();
        const fromDate = /^\d{4}-\d{2}-\d{2}$/.test(rawFrom)
          ? new Date(`${rawFrom}T00:00:00.000Z`)
          : new Date(rawFrom);
        if (!Number.isNaN(fromDate.getTime())) filter.scheduledAt.$gte = fromDate;
      }
      if (req.query.to) {
        const rawTo = String(req.query.to).trim();
        const toDate = /^\d{4}-\d{2}-\d{2}$/.test(rawTo)
          ? new Date(`${rawTo}T23:59:59.999Z`)
          : new Date(rawTo);
        if (!Number.isNaN(toDate.getTime())) filter.scheduledAt.$lte = toDate;
      }
      if (Object.keys(filter.scheduledAt).length === 0) {
        delete filter.scheduledAt;
      }
    }

    const docs = await LiveInterview.find(filter)
      .select('+invitationTokenEncrypted')
      .sort({ scheduledAt: 1 });

    const total = docs.length;
    const completed = docs.filter((d) => d.status === 'completed').length;
    const cancelled = docs.filter((d) => d.status === 'cancelled').length;
    const missed = docs.filter((d) => d.status === 'missed').length;
    const upcoming = docs.filter((d) => d.status === 'upcoming').length;
    const live = docs.filter((d) => d.status === 'live').length;

    const concluded = completed + cancelled + missed;
    const completionRate = concluded > 0 ? Math.round((completed / concluded) * 100) : 0;
    const cancellationRate = total > 0 ? Math.round((cancelled / total) * 100) : 0;
    const avgDuration =
      total > 0
        ? Math.round(docs.reduce((sum, d) => sum + (d.duration || 0), 0) / total)
        : 0;

    // Group trends by date (YYYY-MM-DD)
    const trendMap = new Map();
    const typeMap = new Map();

    for (const d of docs) {
      const dateKey = d.scheduledAt
        ? new Date(d.scheduledAt).toISOString().slice(0, 10)
        : new Date(d.createdAt).toISOString().slice(0, 10);
      if (!trendMap.has(dateKey)) {
        trendMap.set(dateKey, {
          date: dateKey,
          total: 0,
          completed: 0,
          cancelled: 0,
          missed: 0,
          upcoming: 0,
        });
      }
      const bucket = trendMap.get(dateKey);
      bucket.total += 1;
      if (bucket[d.status] !== undefined) bucket[d.status] += 1;

      const tKey = d.interviewType || 'Technical';
      typeMap.set(tKey, (typeMap.get(tKey) || 0) + 1);
    }

    const trends = Array.from(trendMap.values());
    const typeBreakdown = Array.from(typeMap.entries()).map(([type, count]) => ({
      type,
      count,
    }));

    return res.status(200).json({
      success: true,
      summary: {
        total,
        completed,
        cancelled,
        missed,
        upcoming,
        live,
        completionRate,
        cancellationRate,
        averageDurationMinutes: avgDuration,
      },
      trends,
      typeBreakdown,
      records: docs.slice().reverse().map((doc) => serializeInterviewForHost(doc, req)),
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Get single Live Interview details
// @route   GET /api/v1/live-interview/:id
// @access  Private
exports.getLiveInterviewById = async (req, res, next) => {
  try {
    const userEmail = String(req.user.email || '').toLowerCase();
    const interview = await LiveInterview.findOne({
      _id: req.params.id,
      $or: [
        { createdBy: req.user.id },
        { 'host.userId': req.user.id },
        ...(userEmail
          ? [
              { 'host.email': userEmail },
              { 'candidate.email': userEmail },
              { 'participants.email': userEmail },
            ]
          : []),
      ],
    }).select('+invitationTokenEncrypted');

    if (!interview) {
      return res.status(404).json({ success: false, message: 'Live interview not found.' });
    }

    return res.status(200).json({
      success: true,
      interview: serializeInterviewForHost(interview, req),
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Get individual One-on-One Live Interview report (attendance, chat logs, recording)
// @route   GET /api/v1/live-interview/:id/report
// @access  Private
exports.getLiveInterviewReport = async (req, res, next) => {
  try {
    const userEmail = String(req.user.email || '').toLowerCase();
    await syncMissedInterviews(req.user.id, userEmail);

    const accessFilter = buildUserAccessFilter(req.user.id, userEmail);
    const interview = await LiveInterview.findOne({
      _id: req.params.id,
      ...accessFilter,
    }).select('+invitationTokenEncrypted');

    if (!interview) {
      return res.status(404).json({ success: false, message: 'Live interview not found.' });
    }

    const [attendance, chatMessages, recordingResult] = await Promise.all([
      MeetingParticipant.find({ interviewId: interview._id }).sort({ joinedAt: 1 }).lean(),
      MeetingMessage.find({ interviewId: interview._id }).sort({ timestamp: 1 }).lean(),
      recordingService.getEnrichedRecordingForUser({
        userId: req.user.id,
        interviewId: interview._id,
        meetingId: interview.meetingId,
      }),
    ]);

    return res.status(200).json({
      success: true,
      kind: 'live',
      interview: serializeInterviewForHost(interview, req),
      attendance: attendance || [],
      chatMessages: chatMessages || [],
      recording: recordingResult.recording,
      storageConfigured: recordingResult.storageConfigured,
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Update / Reschedule Live Interview (preserves meetingId and meetingLink)
// @route   PUT /api/v1/live-interview/:id
// @access  Private
exports.updateLiveInterview = async (req, res, next) => {
  try {
    const interview = await LiveInterview.findOne({
      _id: req.params.id,
      $or: [{ createdBy: req.user.id }, { 'host.userId': req.user.id }],
    }).select('+invitationTokenEncrypted');

    if (!interview) {
      return res.status(404).json({ success: false, message: 'Live interview not found or unauthorized.' });
    }

    if (interview.status === 'cancelled' || interview.status === 'completed') {
      return res.status(400).json({
        success: false,
        message: `Cannot edit or reschedule an interview that is already ${interview.status}.`,
      });
    }

    const mergedPayload = {
      title: req.body.title ?? interview.title,
      description: req.body.description ?? interview.description,
      interviewType: req.body.interviewType ?? interview.interviewType,
      scheduledAt: req.body.scheduledAt ?? interview.scheduledAt,
      endTime: req.body.endTime,
      duration: req.body.duration ?? interview.duration,
      timezone: req.body.timezone ?? interview.timezone,
      instructions: req.body.instructions ?? interview.instructions,
      hostName: req.body.hostName ?? interview.host?.name,
      hostEmail: req.body.hostEmail ?? interview.host?.email,
      candidateName: req.body.candidateName ?? interview.candidate?.name,
      candidateEmail: req.body.candidateEmail ?? interview.candidate?.email,
      participants: req.body.participants ?? interview.participants.filter((p) => p.role === 'guest' || (p.email !== interview.candidate?.email && p.email !== interview.host?.email)),
      accessSettings: req.body.accessSettings ?? interview.accessSettings,
    };

    const { isValid, errors, parsed } = validateSchedulePayload(mergedPayload);
    if (!isValid) {
      return res.status(400).json({
        success: false,
        message: Object.values(errors)[0] || 'Validation failed.',
        errors,
      });
    }

    const conflict = await LiveInterview.findOne({
      _id: { $ne: interview._id },
      status: { $in: ['upcoming', 'live'] },
      scheduledAt: { $lt: parsed.endsAt },
      endsAt: { $gt: parsed.scheduledAt },
      $or: [
        { 'host.email': parsed.host.email },
        { 'candidate.email': parsed.candidate.email },
      ],
    });

    if (conflict) {
      return res.status(409).json({
        success: false,
        message: `Schedule conflict with "${conflict.title}" (${conflict.meetingId}) at that time window.`,
      });
    }

    const timeChanged =
      new Date(interview.scheduledAt).getTime() !== parsed.scheduledAt.getTime() ||
      interview.duration !== parsed.duration;

    interview.title = parsed.title;
    interview.description = parsed.description;
    interview.interviewType = parsed.interviewType;
    interview.scheduledAt = parsed.scheduledAt;
    interview.endsAt = parsed.endsAt;
    interview.duration = parsed.duration;
    interview.timezone = parsed.timezone;
    interview.instructions = parsed.instructions;
    interview.host = {
      userId: interview.host.userId,
      name: parsed.host.name,
      email: parsed.host.email,
    };
    interview.candidate = parsed.candidate;
    interview.participants = buildParticipantList({
      host: parsed.host,
      candidate: parsed.candidate,
      additionalParticipants: parsed.additionalParticipants,
      existingParticipants: interview.participants,
    });
    interview.accessSettings = parsed.accessSettings;
    interview.sequence = (interview.sequence || 0) + 1;

    if (timeChanged) {
      interview.reminder24hSent = false;
      interview.reminder15mSent = false;
    }

    await interview.save();

    const notifyParticipants = req.body.notifyParticipants !== false;
    let deliverySummary = null;
    if (notifyParticipants) {
      deliverySummary = await dispatchInvitations(interview, {
        mode: 'all',
        isReschedule: true,
        req,
      });
    } else {
      interview.invitationStatus = computeOverallInvitationStatus(interview.participants);
      await interview.save();
    }

    const updated = await LiveInterview.findById(interview._id).select('+invitationTokenEncrypted');

    return res.status(200).json({
      success: true,
      message: notifyParticipants
        ? deliverySummary?.failedInRun === 0
          ? 'Interview updated and participants notified.'
          : 'Interview updated, but some notification emails failed to deliver.'
        : 'Interview schedule updated.',
      deliverySummary,
      interview: serializeInterviewForHost(updated, req),
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Send or Resend email invitations for a scheduled Live Interview
// @route   POST /api/v1/live-interview/:id/send-invitations
// @access  Private
exports.sendInvitations = async (req, res, next) => {
  try {
    const interview = await LiveInterview.findOne({
      _id: req.params.id,
      $or: [{ createdBy: req.user.id }, { 'host.userId': req.user.id }],
    }).select('+invitationTokenEncrypted');

    if (!interview) {
      return res.status(404).json({ success: false, message: 'Live interview not found or unauthorized.' });
    }

    if (interview.status === 'cancelled') {
      return res.status(400).json({ success: false, message: 'Cannot send invitations for a cancelled interview.' });
    }

    const mode = req.body.mode === 'pending_only' ? 'pending_only' : 'resend';
    const targetEmails = Array.isArray(req.body.emails)
      ? req.body.emails.map((e) => String(e || '').toLowerCase().trim()).filter(Boolean)
      : null;

    const deliverySummary = await dispatchInvitations(interview, {
      mode,
      isReschedule: (interview.sequence || 0) > 0,
      targetEmails,
      req,
    });

    const refreshed = await LiveInterview.findById(interview._id).select('+invitationTokenEncrypted');

    return res.status(deliverySummary.sentInRun > 0 || deliverySummary.failedInRun === 0 ? 200 : 502).json({
      success: deliverySummary.failedInRun === 0,
      message:
        deliverySummary.failedInRun === 0
          ? `Invitations delivered to ${deliverySummary.sentInRun} recipient(s).`
          : deliverySummary.sentInRun > 0
          ? `Delivered to ${deliverySummary.sentInRun} recipient(s); ${deliverySummary.failedInRun} failed.`
          : `Failed to send invitation emails: ${deliverySummary.lastError || 'SMTP error'}`,
      deliverySummary,
      interview: serializeInterviewForHost(refreshed, req),
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Add an additional participant and optionally send invitation immediately
// @route   POST /api/v1/live-interview/:id/participants
// @access  Private
exports.addAndInviteParticipant = async (req, res, next) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const name = String(req.body.name || '').trim() || email.split('@')[0];
    const role = ['interviewer', 'candidate', 'guest'].includes(req.body.role)
      ? req.body.role
      : 'guest';
    const sendEmail = req.body.sendEmail !== false;

    if (!email || !EMAIL_REGEX.test(email)) {
      return res.status(400).json({ success: false, message: 'Please provide a valid participant email address.' });
    }

    const interview = await LiveInterview.findOne({
      _id: req.params.id,
      $or: [{ createdBy: req.user.id }, { 'host.userId': req.user.id }],
    }).select('+invitationTokenEncrypted');

    if (!interview) {
      return res.status(404).json({ success: false, message: 'Live interview not found or unauthorized.' });
    }

    if (interview.status === 'cancelled' || interview.status === 'completed') {
      return res.status(400).json({
        success: false,
        message: `Cannot add participants to a ${interview.status} interview.`,
      });
    }

    const existing = interview.participants.find((p) => p.email === email);
    if (existing) {
      existing.name = name || existing.name;
      existing.role = role;
    } else {
      interview.participants.push({
        name,
        email,
        role,
        invitationStatus: 'pending',
      });
    }

    await interview.save();

    let deliverySummary = { sentInRun: 0, failedInRun: 0, lastError: '' };
    if (sendEmail) {
      deliverySummary = await dispatchInvitations(interview, {
        mode: 'resend',
        targetEmails: [email],
        isReschedule: false,
        req,
      });
    }

    const refreshed = await LiveInterview.findById(interview._id).select('+invitationTokenEncrypted');

    return res.status(sendEmail && deliverySummary.failedInRun > 0 ? 502 : 200).json({
      success: !sendEmail || deliverySummary.failedInRun === 0,
      message: sendEmail
        ? deliverySummary.failedInRun === 0
          ? `Invitation sent to ${email}.`
          : `Participant added, but email delivery to ${email} failed: ${deliverySummary.lastError}`
        : `Participant ${email} added.`,
      deliverySummary,
      interview: serializeInterviewForHost(refreshed, req),
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Cancel Live Interview and notify participants
// @route   PUT /api/v1/live-interview/:id/cancel
// @access  Private
exports.cancelLiveInterview = async (req, res, next) => {
  try {
    const interview = await LiveInterview.findOne({
      _id: req.params.id,
      $or: [{ createdBy: req.user.id }, { 'host.userId': req.user.id }],
    }).select('+invitationTokenEncrypted');

    if (!interview) {
      return res.status(404).json({ success: false, message: 'Live interview not found or unauthorized.' });
    }

    if (interview.status === 'cancelled') {
      return res.status(400).json({ success: false, message: 'Interview is already cancelled.' });
    }

    if (interview.status === 'completed') {
      return res.status(400).json({ success: false, message: 'Completed interviews cannot be cancelled.' });
    }

    interview.status = 'cancelled';
    interview.cancelledAt = new Date();
    interview.cancelReason = String(req.body.reason || '').trim();
    interview.sequence = (interview.sequence || 0) + 1;
    await interview.save();

    const icsContent = generateIcsContent({
      uid: interview.meetingId,
      title: interview.title,
      description: interview.description,
      startDate: interview.scheduledAt,
      endDate: interview.endsAt,
      organizerName: interview.host?.name || 'HireView',
      organizerEmail: interview.host?.email || process.env.SMTP_FROM_EMAIL || 'no-reply@hireview.com',
      attendees: interview.participants,
      method: 'CANCEL',
      sequence: interview.sequence,
    });

    let notifiedCount = 0;
    let failedCount = 0;

    for (const participant of interview.participants) {
      const result = await emailService.sendLiveInterviewCancellation({
        toEmail: participant.email,
        recipientName: participant.name,
        interview,
        icsContent,
      });
      if (result?.delivered) notifiedCount += 1;
      else failedCount += 1;
    }

    return res.status(200).json({
      success: true,
      message:
        failedCount === 0
          ? 'Interview cancelled and participants notified.'
          : 'Interview cancelled, though some cancellation emails could not be delivered.',
      notifiedCount,
      failedCount,
      interview: serializeInterviewForHost(interview, req),
    });
  } catch (err) {
    next(err);
  }
};

// @desc    End a live one-on-one interview and mark it completed
// @route   PUT /api/v1/live-interview/:id/end
// @access  Private (Host)
exports.endLiveInterview = async (req, res, next) => {
  try {
    const idParam = String(req.params.id || '').trim();
    const userEmail = String(req.user.email || '').toLowerCase().trim();
    const idFilter = mongoose.Types.ObjectId.isValid(idParam)
      ? { $or: [{ _id: idParam }, { meetingId: idParam }] }
      : { meetingId: idParam };

    const interview = await LiveInterview.findOne({
      $and: [
        idFilter,
        {
          $or: [
            { createdBy: req.user.id },
            { 'host.userId': req.user.id },
            ...(userEmail ? [{ 'host.email': userEmail }] : []),
          ],
        },
      ],
    }).select('+invitationTokenEncrypted');

    if (!interview) {
      return res.status(404).json({
        success: false,
        message: 'Live interview not found or only the host can end it.',
      });
    }

    if (interview.status === 'cancelled') {
      return res.status(400).json({
        success: false,
        message: 'Cancelled interviews cannot be ended.',
      });
    }

    if (interview.status === 'completed') {
      return res.status(200).json({
        success: true,
        alreadyEnded: true,
        message: 'Interview has already ended.',
        interview: serializeInterviewForHost(interview, req),
      });
    }

    const now = new Date();
    interview.status = 'completed';
    if (!interview.startedAt) {
      interview.startedAt = interview.scheduledAt || now;
    }
    interview.endedAt = now;
    await interview.save();

    await MeetingParticipant.updateMany(
      { meetingId: interview.meetingId, leftAt: { $exists: false } },
      { leftAt: now, connectionStatus: 'left' }
    );

    const roomBroadcast = endLiveMeetingRoom(interview.meetingId);
    if (!roomBroadcast.emitted) {
      const io = req.app?.get('io') || getIo();
      if (io) {
        const nsp = io.of('/live-meeting');
        nsp.to(`meeting:${interview.meetingId}`).emit('meeting:ended', {
          message: 'The host has ended the interview for everyone.',
        });
        nsp.to(`waiting:${interview.meetingId}`).emit('meeting:ended', {
          message: 'The host has ended the interview.',
        });
      }
    }

    return res.status(200).json({
      success: true,
      message: 'Interview ended and marked as completed.',
      roomBroadcast,
      interview: serializeInterviewForHost(interview, req),
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Download .ics calendar invitation for an interview
// @route   GET /api/v1/live-interview/:id/ics
// @access  Private
exports.downloadInterviewIcs = async (req, res, next) => {
  try {
    const userEmail = String(req.user.email || '').toLowerCase();
    const interview = await LiveInterview.findOne({
      _id: req.params.id,
      $or: [
        { createdBy: req.user.id },
        { 'host.userId': req.user.id },
        ...(userEmail ? [{ 'participants.email': userEmail }] : []),
      ],
    }).select('+invitationTokenEncrypted');

    if (!interview) {
      return res.status(404).json({ success: false, message: 'Interview not found.' });
    }

    const meetingLink = getMeetingLinkForInterview(interview, req);
    const ics = generateIcsContent({
      uid: interview.meetingId,
      title: interview.title,
      description: `${interview.description || ''}${interview.instructions ? `\n\nInstructions: ${interview.instructions}` : ''}`.trim(),
      startDate: interview.scheduledAt,
      endDate: interview.endsAt,
      meetingLink,
      organizerName: interview.host?.name || 'HireView',
      organizerEmail: interview.host?.email || 'no-reply@hireview.com',
      attendees: interview.participants,
      method: interview.status === 'cancelled' ? 'CANCEL' : 'REQUEST',
      sequence: interview.sequence || 0,
    });

    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="hireview-interview-${interview.meetingId}.ics"`
    );
    return res.status(200).send(ics);
  } catch (err) {
    next(err);
  }
};

// @desc    Return WebRTC ICE (STUN/TURN) configuration from environment
// @route   GET /api/v1/live-interview/ice-servers
// @access  Public (meeting participants)
exports.getIceServers = (req, res) => {
  const iceServers = [
    {
      urls: process.env.STUN_URL
        ? process.env.STUN_URL.split(',').map((s) => s.trim()).filter(Boolean)
        : ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'],
    },
  ];

  if (process.env.TURN_URL) {
    iceServers.push({
      urls: process.env.TURN_URL.split(',').map((s) => s.trim()).filter(Boolean),
      ...(process.env.TURN_USERNAME ? { username: process.env.TURN_USERNAME } : {}),
      ...(process.env.TURN_CREDENTIAL ? { credential: process.env.TURN_CREDENTIAL } : {}),
    });
  }

  return res.status(200).json({ success: true, iceServers });
};

// @desc    Validate meeting invitation link/token and return safe access metadata
// @route   GET /api/v1/live-interview/meeting/:meetingId/access
// @access  Public / Optional Auth
exports.validateMeetingAccess = async (req, res, next) => {
  try {
    const { meetingId } = req.params;
    const token = String(req.query.token || '').trim();

    let authUser = null;
    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
      try {
        const decoded = jwt.verify(
          req.headers.authorization.split(' ')[1],
          process.env.JWT_SECRET
        );
        authUser = await User.findById(decoded.id);
      } catch {
        authUser = null;
      }
    }

    const interview = await LiveInterview.findOne({ meetingId }).select('+invitationTokenHash');
    if (!interview) {
      return res.status(404).json({
        success: false,
        code: 'MEETING_NOT_FOUND',
        message: 'Meeting not found. Please check your meeting ID or invitation link.',
      });
    }

    if (interview.status === 'cancelled') {
      return res.status(410).json({
        success: false,
        code: 'MEETING_CANCELLED',
        message: 'This interview has been cancelled by the host and can no longer be joined.',
      });
    }

    if (interview.status === 'completed') {
      return res.status(410).json({
        success: false,
        code: 'MEETING_ENDED',
        message: 'This interview has already ended.',
      });
    }

    if (
      interview.status === 'upcoming' &&
      interview.endsAt &&
      new Date(interview.endsAt).getTime() + 60 * 60 * 1000 < Date.now()
    ) {
      return res.status(410).json({
        success: false,
        code: 'MEETING_EXPIRED',
        message: 'This scheduled interview invitation has expired.',
      });
    }

    const isHost = Boolean(
      authUser &&
        (String(interview.createdBy) === String(authUser._id) ||
          String(interview.host?.userId) === String(authUser._id) ||
          interview.host?.email === String(authUser.email || '').toLowerCase())
    );

    const tokenValid = token ? verifyTokenHash(token, interview.invitationTokenHash) : false;
    const accessLevel = interview.accessSettings?.accessLevel || 'invite_only';

    if (token && !tokenValid) {
      return res.status(403).json({
        success: false,
        code: 'INVALID_MEETING_TOKEN',
        message: 'Invalid or tampered meeting invitation token.',
      });
    }

    if (accessLevel === 'authenticated_only' && !authUser) {
      return res.status(401).json({
        success: false,
        code: 'AUTH_REQUIRED',
        message: 'Please sign in to your HireView account to join this meeting.',
      });
    }

    if (accessLevel === 'invite_only' && !isHost && !tokenValid) {
      return res.status(403).json({
        success: false,
        code: 'INVITE_TOKEN_REQUIRED',
        message: 'A valid meeting invitation link token is required to access this interview.',
      });
    }

    if (!interview.accessSettings?.allowGuests && !authUser) {
      return res.status(401).json({
        success: false,
        code: 'GUESTS_DISABLED',
        message: 'Guest access is disabled for this interview. Please sign in to continue.',
      });
    }

    const meetingLink = buildMeetingLink(interview.meetingId, token || undefined, req);
    const googleCalendarUrl = buildCalendarUrlForInterview(interview, meetingLink);

    return res.status(200).json({
      success: true,
      accessGranted: true,
      role: isHost ? 'host' : 'participant',
      displayNameHint: isHost ? authUser?.username || interview.host?.name : authUser?.username || '',
      meeting: {
        id: interview._id,
        meetingId: interview.meetingId,
        title: interview.title,
        description: interview.description,
        interviewType: interview.interviewType,
        scheduledAt: interview.scheduledAt,
        endsAt: interview.endsAt,
        duration: interview.duration,
        timezone: interview.timezone,
        instructions: interview.instructions,
        status: interview.status,
        hostName: interview.host?.name,
        candidateName: interview.candidate?.name,
        accessSettings: interview.accessSettings,
        googleCalendarUrl,
      },
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Download public .ics for a valid meeting token
// @route   GET /api/v1/live-interview/meeting/:meetingId/ics
// @access  Public (token validated)
exports.downloadMeetingIcsByToken = async (req, res, next) => {
  try {
    const { meetingId } = req.params;
    const token = String(req.query.token || '').trim();
    const interview = await LiveInterview.findOne({ meetingId }).select('+invitationTokenHash');

    if (!interview) {
      return res.status(404).json({ success: false, message: 'Meeting not found.' });
    }

    if (!verifyTokenHash(token, interview.invitationTokenHash)) {
      return res.status(403).json({ success: false, message: 'Invalid invitation token.' });
    }

    const meetingLink = buildMeetingLink(interview.meetingId, token, req);
    const ics = generateIcsContent({
      uid: interview.meetingId,
      title: interview.title,
      description: interview.description,
      startDate: interview.scheduledAt,
      endDate: interview.endsAt,
      meetingLink,
      organizerName: interview.host?.name || 'HireView',
      organizerEmail: interview.host?.email || 'no-reply@hireview.com',
      attendees: interview.participants,
      method: interview.status === 'cancelled' ? 'CANCEL' : 'REQUEST',
      sequence: interview.sequence || 0,
    });

    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="hireview-interview-${interview.meetingId}.ics"`
    );
    return res.status(200).send(ics);
  } catch (err) {
    next(err);
  }
};

// @desc    Return WebRTC ICE (STUN/TURN) configuration from environment
// @route   GET /api/v1/live-interview/ice-servers
// @access  Public (meeting participants)
exports.getIceServers = (req, res) => {
  const iceServers = [
    {
      urls: process.env.STUN_URL
        ? process.env.STUN_URL.split(',').map((s) => s.trim()).filter(Boolean)
        : ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'],
    },
  ];

  if (process.env.TURN_URL) {
    iceServers.push({
      urls: process.env.TURN_URL.split(',').map((s) => s.trim()).filter(Boolean),
      ...(process.env.TURN_USERNAME ? { username: process.env.TURN_USERNAME } : {}),
      ...(process.env.TURN_CREDENTIAL ? { credential: process.env.TURN_CREDENTIAL } : {}),
    });
  }

  return res.status(200).json({ success: true, iceServers });
};
