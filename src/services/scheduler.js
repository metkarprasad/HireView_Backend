const Interview = require('../models/Interview');
const LiveInterview = require('../models/LiveInterview');
const emailService = require('./emailService');
const { decryptToken, buildMeetingLink } = require('../utils/meetingToken');

let intervalId = null;

const runSchedulerCheck = async () => {
  try {
    const now = new Date();
    // Look for interviews scheduled between 9 and 11 minutes in the future
    const windowStart = new Date(now.getTime() + 9 * 60 * 1000);
    const windowEnd = new Date(now.getTime() + 11 * 60 * 1000);

    // Find interviews scheduled in that time window which haven't sent a reminder
    const upcomingInterviews = await Interview.find({
      status: 'scheduled',
      isScheduled: true,
      scheduledAt: { $gte: windowStart, $lte: windowEnd },
      reminderSent: { $ne: true },
    }).populate('userId');

    if (upcomingInterviews.length > 0) {
      console.log(`[SCHEDULER] Found ${upcomingInterviews.length} upcoming scheduled interview(s) to notify.`);
      
      for (const interview of upcomingInterviews) {
        const user = interview.userId;
        if (!user || !user.email) {
          console.warn(`[SCHEDULER] Could not notify for interview ${interview._id} because user details are missing.`);
          continue;
        }

        // Send email notification
        await emailService.sendInterviewReminder(
          user.email,
          user.username,
          interview.technology,
          interview.difficulty,
          interview.scheduledAt,
          interview.duration
        );

        // Update database to mark notification as sent
        interview.reminderSent = true;
        await interview.save();
        console.log(`[SCHEDULER] Marked interview ${interview._id} reminderSent as true.`);
      }
    }

    // LiveInterview reminders (24 hours and 15 minutes before scheduledAt)
    const reminderWindows = [
      {
        field: 'reminder24hSent',
        label: '24 hours',
        startMs: 23 * 60 * 60 * 1000 + 55 * 60 * 1000,
        endMs: 24 * 60 * 60 * 1000 + 5 * 60 * 1000,
      },
      {
        field: 'reminder15mSent',
        label: '15 minutes',
        startMs: 14 * 60 * 1000,
        endMs: 16 * 60 * 1000,
      },
    ];

    for (const win of reminderWindows) {
      const start = new Date(now.getTime() + win.startMs);
      const end = new Date(now.getTime() + win.endMs);
      const liveMatches = await LiveInterview.find({
        status: 'upcoming',
        scheduledAt: { $gte: start, $lte: end },
        [win.field]: { $ne: true },
      }).select('+invitationTokenEncrypted');

      for (const live of liveMatches) {
        const rawToken = decryptToken(live.invitationTokenEncrypted);
        const meetingLink = buildMeetingLink(live.meetingId, rawToken);
        const recipients = new Map();
        if (live.host?.email) {
          recipients.set(live.host.email.toLowerCase(), { name: live.host.name, email: live.host.email });
        }
        if (live.candidate?.email) {
          recipients.set(live.candidate.email.toLowerCase(), { name: live.candidate.name, email: live.candidate.email });
        }
        for (const p of live.participants || []) {
          if (p.email) {
            recipients.set(p.email.toLowerCase(), { name: p.name, email: p.email });
          }
        }

        for (const recipient of recipients.values()) {
          await emailService.sendLiveInterviewReminder({
            toEmail: recipient.email,
            recipientName: recipient.name,
            interview: live,
            meetingLink,
            windowLabel: win.label,
          });
        }

        live[win.field] = true;
        await live.save();
        console.log(`[SCHEDULER] Sent ${win.label} live interview reminder for ${live.meetingId}`);
      }
    }
  } catch (err) {
    console.error('[SCHEDULER ERROR] Error in reminder scheduler loop:', err.message);
  }
};

const startReminderScheduler = () => {
  if (intervalId) {
    console.warn('[SCHEDULER] Scheduler is already running.');
    return;
  }

  console.log('[SCHEDULER] Initializing AI Interview reminder scheduler (scanning every 60s)...');
  
  // Run once immediately on start
  runSchedulerCheck();

  // Run every 60 seconds
  intervalId = setInterval(runSchedulerCheck, 60 * 1000);
};

const stopReminderScheduler = () => {
  if (intervalId) {
    clearInterval(intervalId);
    intervalId = null;
    console.log('[SCHEDULER] Stopped AI Interview reminder scheduler.');
  }
};

module.exports = {
  startReminderScheduler,
  stopReminderScheduler,
};
