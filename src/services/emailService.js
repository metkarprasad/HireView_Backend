const nodemailer = require('nodemailer');
const fs = require('fs');
const path = require('path');

// Ensure backend .env is loaded even when emailService is imported outside server.js
if (!process.env.SMTP_USER && !process.env.EMAIL_USER) {
  require('dotenv').config({ path: path.resolve(__dirname, '..', '..', '.env') });
}

const stripQuotes = (val) => String(val || '').trim().replace(/^['"]|['"]$/g, '');

// Support both SMTP_* and EMAIL_* environment variable conventions
const rawSmtpHost = stripQuotes(process.env.SMTP_HOST || process.env.EMAIL_HOST || 'smtp.gmail.com');
const rawSmtpUser = stripQuotes(process.env.SMTP_USER || process.env.EMAIL_USER);
const rawPassInput = stripQuotes(process.env.SMTP_PASS || process.env.EMAIL_PASS);
const rawSmtpPass = rawSmtpHost.toLowerCase().includes('gmail')
  ? rawPassInput.replace(/\s+/g, '')
  : rawPassInput;

const hasSmtpConfig = Boolean(rawSmtpHost && rawSmtpUser && rawSmtpPass);

let transporter = null;
if (hasSmtpConfig) {
  transporter = nodemailer.createTransport({
    host: rawSmtpHost,
    port: parseInt(process.env.SMTP_PORT || process.env.EMAIL_PORT || '587', 10),
    secure: (process.env.SMTP_SECURE || process.env.EMAIL_SECURE) === 'true', // true for 465, false for other ports
    auth: {
      user: rawSmtpUser,
      pass: rawSmtpPass,
    },
  });

  // Verify SMTP configuration on startup so invalid credentials are surfaced immediately in logs
  transporter.verify().then(() => {
    console.log(`[EMAIL READY] SMTP transporter verified (${rawSmtpHost} as ${rawSmtpUser})`);
  }).catch((err) => {
    console.error(`[EMAIL CONFIG ERROR] SMTP verification failed (${rawSmtpHost} as ${rawSmtpUser}):`, err.message);
  });
}

/**
 * Log mock/fallback emails to a local file for dev verification
 */
function logEmailToFile(to, subject, content) {
  const logPath = path.join(__dirname, '..', 'sent_emails_log.txt');
  const logEntry = `
========================================
TIMESTAMP: ${new Date().toISOString()}
TO: ${to}
SUBJECT: ${subject}
CONTENT:
${content}
========================================
\n`;

  try {
    fs.appendFileSync(logPath, logEntry, 'utf8');
    console.log(`[MOCK EMAIL] Saved email notification log to: sent_emails_log.txt (Recipient: ${to})`);
  } catch (err) {
    console.error('[EMAIL ERROR] Failed to write mock email log:', err.message);
  }
}

/**
 * Deliver an email via configured SMTP transporter or fall back to local log file.
 * Returns structured delivery status so callers know if real SMTP delivery failed.
 */
async function deliverEmail({ to, subject, text, html, attachments, label = 'email' }) {
  if (!transporter) {
    logEmailToFile(to, subject, text);
    return { delivered: false, mode: 'mock', error: 'SMTP is not configured on the server' };
  }

  try {
    const info = await transporter.sendMail({
      from: `"${process.env.SMTP_FROM_NAME || 'HireView'}" <${process.env.SMTP_FROM_EMAIL || rawSmtpUser || 'no-reply@hireview.com'}>`,
      to,
      subject,
      text,
      ...(html ? { html } : {}),
      ...(attachments?.length ? { attachments } : {}),
    });
    const accepted = Array.isArray(info?.accepted) ? info.accepted : [];
    if (accepted.length === 0) {
      throw new Error('SMTP server did not accept any recipient address');
    }
    console.log(`[EMAIL SUCCESS] Sent ${label} to ${to} (messageId: ${info.messageId})`);
    return { delivered: true, mode: 'smtp', messageId: info.messageId || null, error: null };
  } catch (err) {
    console.error(`[EMAIL ERROR] Failed to send ${label} to ${to}:`, err.message);
    logEmailToFile(to, subject, text);
    return {
      delivered: false,
      mode: 'fallback',
      error: err.message,
      code: err.code || null,
    };
  }
}

/**
 * Send an email reminder to the user
 * @param {string} toEmail Recipient email
 * @param {string} username Username
 * @param {string} technology Tech name
 * @param {string} difficulty Difficulty level
 * @param {Date} scheduledAt Interview start time
 * @param {number} duration Duration in hours
 */
const sendInterviewReminder = async (toEmail, username, technology, difficulty, scheduledAt, duration) => {
  const subject = `Reminder: Your ${technology} (${difficulty}) AI Interview is in 10 minutes`;
  const formattedTime = new Date(scheduledAt).toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
  const formattedDate = new Date(scheduledAt).toLocaleDateString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  const textContent = `Hi ${username},\n\nThis is a friendly reminder that your scheduled ${technology} (${difficulty}) AI Interview is starting in 10 minutes at ${formattedTime} on ${formattedDate}.\n\nInterview Details:\n- Technology: ${technology}\n- Difficulty: ${difficulty}\n- Duration: ${duration} hours\n\nPlease log into the HireView platform to start your session.\n\nGood luck,\nThe HireView Team`;

  const htmlContent = `
    <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0; border-radius: 12px; background-color: #ffffff;">
      <h2 style="color: #4f46e5; margin-bottom: 20px;">HireView AI Interview Reminder</h2>
      <p style="font-size: 16px; color: #334155; line-height: 1.6;">Hi <strong>${username}</strong>,</p>
      <p style="font-size: 15px; color: #334155; line-height: 1.6;">This is a friendly reminder that your scheduled AI Interview is starting in <strong>10 minutes</strong>!</p>
      
      <div style="background-color: #f8fafc; border-left: 4px solid #4f46e5; padding: 15px; margin: 20px 0; border-radius: 0 8px 8px 0;">
        <h3 style="margin-top: 0; color: #1e293b; font-size: 16px;">Interview Details</h3>
        <table style="width: 100%; font-size: 14px; border-collapse: collapse; color: #475569;">
          <tr>
            <td style="padding: 4px 0; font-weight: bold; width: 120px;">Technology:</td>
            <td style="padding: 4px 0;">${technology}</td>
          </tr>
          <tr>
            <td style="padding: 4px 0; font-weight: bold;">Difficulty:</td>
            <td style="padding: 4px 0;">${difficulty}</td>
          </tr>
          <tr>
            <td style="padding: 4px 0; font-weight: bold;">Scheduled Time:</td>
            <td style="padding: 4px 0;">${formattedTime} (${formattedDate})</td>
          </tr>
          <tr>
            <td style="padding: 4px 0; font-weight: bold;">Duration:</td>
            <td style="padding: 4px 0;">${duration} hours</td>
          </tr>
        </table>
      </div>

      <p style="font-size: 15px; color: #334155; line-height: 1.6;">Please log into the HireView platform and head to your dashboard to launch your interview.</p>
      <p style="font-size: 14px; color: #64748b; margin-top: 30px;">Best of luck,<br>The HireView Team</p>
    </div>
  `;

  return deliverEmail({
    to: toEmail,
    subject,
    text: textContent,
    html: htmlContent,
    label: 'SMTP reminder',
  });
};

/**
 * Send an immediate confirmation email to the user when an interview is scheduled
 * @param {string} toEmail Recipient email
 * @param {string} username Username
 * @param {string} technology Tech name
 * @param {string} difficulty Difficulty level
 * @param {Date} scheduledAt Interview start time
 * @param {number} duration Duration in hours
 */
const sendInterviewConfirmation = async (toEmail, username, technology, difficulty, scheduledAt, duration) => {
  const subject = `Confirmation: Your ${technology} (${difficulty}) AI Interview is scheduled`;
  const formattedTime = new Date(scheduledAt).toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
  const formattedDate = new Date(scheduledAt).toLocaleDateString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  const textContent = `Hi ${username},\n\nThank you for scheduling your ${technology} (${difficulty}) AI Interview on HireView.\n\nYour interview is confirmed for:\n- Date: ${formattedDate}\n- Time: ${formattedTime}\n- Technology: ${technology}\n- Difficulty: ${difficulty}\n- Duration: ${duration} hours\n\nYou will receive a reminder email 10 minutes before the session starts.\n\nBest regards,\nThe HireView Team`;

  const htmlContent = `
    <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0; border-radius: 12px; background-color: #ffffff;">
      <h2 style="color: #4f46e5; margin-bottom: 20px;">Interview Scheduled Successfully!</h2>
      <p style="font-size: 16px; color: #334155; line-height: 1.6;">Hi <strong>${username}</strong>,</p>
      <p style="font-size: 15px; color: #334155; line-height: 1.6;">Thank you for scheduling your AI Interview. Your session has been successfully booked on the HireView platform.</p>
      
      <div style="background-color: #f8fafc; border-left: 4px solid #10b981; padding: 15px; margin: 20px 0; border-radius: 0 8px 8px 0;">
        <h3 style="margin-top: 0; color: #1e293b; font-size: 16px;">Scheduled Details</h3>
        <table style="width: 100%; font-size: 14px; border-collapse: collapse; color: #475569;">
          <tr>
            <td style="padding: 4px 0; font-weight: bold; width: 120px;">Technology:</td>
            <td style="padding: 4px 0;">${technology}</td>
          </tr>
          <tr>
            <td style="padding: 4px 0; font-weight: bold;">Difficulty:</td>
            <td style="padding: 4px 0;">${difficulty}</td>
          </tr>
          <tr>
            <td style="padding: 4px 0; font-weight: bold;">Scheduled Time:</td>
            <td style="padding: 4px 0;">${formattedTime} (${formattedDate})</td>
          </tr>
          <tr>
            <td style="padding: 4px 0; font-weight: bold;">Duration:</td>
            <td style="padding: 4px 0;">${duration} hours</td>
          </tr>
        </table>
      </div>

      <p style="font-size: 15px; color: #334155; line-height: 1.6;">We will send you a final reminder email 10 minutes prior to the start time with instructions to begin your session.</p>
      <p style="font-size: 14px; color: #64748b; margin-top: 30px;">Best regards,<br>The HireView Team</p>
    </div>
  `;

  return deliverEmail({
    to: toEmail,
    subject,
    text: textContent,
    html: htmlContent,
    label: 'SMTP confirmation',
  });
};

/**
 * Send interview cancellation email
 */
const sendInterviewCancellation = async (toEmail, interview) => {
  const subject = `Interview Cancelled: ${interview.technology} (${interview.difficulty})`;
  const textContent = `Hi ${interview.username || ''},\n\nYour scheduled interview on ${new Date(interview.scheduledAt).toLocaleString()} has been cancelled.\n\nIf you wish to reschedule, please use the HireView platform.\n\nBest regards,\nHireView Team`;
  return deliverEmail({
    to: toEmail,
    subject,
    text: textContent,
    label: 'cancellation email',
  });
};

/**
 * Send interview reschedule email
 */
const sendInterviewReschedule = async (toEmail, interview) => {
  const subject = `Interview Rescheduled: ${interview.technology} (${interview.difficulty})`;
  const formattedTime = new Date(interview.scheduledAt).toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
  const formattedDate = new Date(interview.scheduledAt).toLocaleDateString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
  const textContent = `Hi ${interview.username || ''},\n\nYour interview has been rescheduled to ${formattedDate} at ${formattedTime}.\n\nWe look forward to seeing you then.\n\nBest regards,\nHireView Team`;
  return deliverEmail({
    to: toEmail,
    subject,
    text: textContent,
    label: 'reschedule email',
  });
};

/**
 * Send Email Verification OTP
 * @param {string} toEmail Recipient email
 * @param {string} username Candidate name
 * @param {string} otp 6-digit OTP code
 */
const sendVerificationEmail = async (toEmail, username, otp) => {
  const subject = `Your HireView Verification Code: ${otp}`;
  const textContent = `Hi ${username || 'there'},\n\nYour 6-digit email verification code is: ${otp}\n\nThis code will expire in 10 minutes. Please do not share this code with anyone.\n\nBest regards,\nThe HireView Team`;

  const htmlContent = `
    <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 16px; background-color: #ffffff;">
      <div style="text-align: center; margin-bottom: 24px;">
        <h2 style="color: #4f46e5; margin: 0; font-size: 24px; font-weight: 800;">HireView AI</h2>
        <p style="color: #64748b; font-size: 14px; margin-top: 4px;">Smart AI Interview Platform</p>
      </div>
      <h3 style="color: #1e293b; font-size: 18px; margin-bottom: 12px;">Verify Your Email Address</h3>
      <p style="font-size: 15px; color: #334155; line-height: 1.6;">Hi <strong>${username || 'Candidate'}</strong>,</p>
      <p style="font-size: 15px; color: #334155; line-height: 1.6;">Thank you for using HireView. Use the following 6-digit verification code to verify your email address:</p>
      
      <div style="background: linear-gradient(135deg, #4f46e5 0%, #6366f1 100%); padding: 20px; margin: 24px 0; border-radius: 12px; text-align: center;">
        <span style="font-size: 32px; font-weight: 800; letter-spacing: 8px; color: #ffffff; font-family: monospace;">${otp}</span>
      </div>

      <p style="font-size: 13px; color: #64748b; line-height: 1.5;">This verification code is valid for <strong>10 minutes</strong>. If you did not request this code, please ignore this email.</p>
      <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 24px 0;" />
      <p style="font-size: 12px; color: #94a3b8; text-align: center; margin: 0;">&copy; ${new Date().getFullYear()} HireView AI. All rights reserved.</p>
    </div>
  `;

  return deliverEmail({
    to: toEmail,
    subject,
    text: textContent,
    html: htmlContent,
    label: 'verification OTP',
  });
};

/**
 * Send Password Reset OTP
 * @param {string} toEmail Recipient email
 * @param {string} username Candidate name
 * @param {string} otp 6-digit OTP code
 */
const sendPasswordResetOtpEmail = async (toEmail, username, otp) => {
  const subject = `Your Password Reset Code: ${otp}`;
  const textContent = `Hi ${username || 'there'},\n\nWe received a request to reset your HireView account password. Your 6-digit reset code is: ${otp}\n\nThis code will expire in 10 minutes. If you did not request a password reset, please secure your account immediately.\n\nBest regards,\nThe HireView Team`;

  const htmlContent = `
    <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 16px; background-color: #ffffff;">
      <div style="text-align: center; margin-bottom: 24px;">
        <h2 style="color: #4f46e5; margin: 0; font-size: 24px; font-weight: 800;">HireView AI</h2>
        <p style="color: #64748b; font-size: 14px; margin-top: 4px;">Password Reset Request</p>
      </div>
      <h3 style="color: #1e293b; font-size: 18px; margin-bottom: 12px;">Reset Your Password</h3>
      <p style="font-size: 15px; color: #334155; line-height: 1.6;">Hi <strong>${username || 'Candidate'}</strong>,</p>
      <p style="font-size: 15px; color: #334155; line-height: 1.6;">We received a request to reset your account password. Enter the 6-digit verification code below:</p>
      
      <div style="background: linear-gradient(135deg, #e11d48 0%, #f43f5e 100%); padding: 20px; margin: 24px 0; border-radius: 12px; text-align: center;">
        <span style="font-size: 32px; font-weight: 800; letter-spacing: 8px; color: #ffffff; font-family: monospace;">${otp}</span>
      </div>

      <p style="font-size: 13px; color: #64748b; line-height: 1.5;">This code will expire in <strong>10 minutes</strong>. If you did not request a password reset, you can safely ignore this email.</p>
      <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 24px 0;" />
      <p style="font-size: 12px; color: #94a3b8; text-align: center; margin: 0;">&copy; ${new Date().getFullYear()} HireView AI. All rights reserved.</p>
    </div>
  `;

  return deliverEmail({
    to: toEmail,
    subject,
    text: textContent,
    html: htmlContent,
    label: 'password reset OTP',
  });
};

const formatDateTimeInZone = (scheduledAt, timezone = 'UTC') => {
  const dateObj = new Date(scheduledAt);
  try {
    const formattedDate = dateObj.toLocaleDateString('en-US', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      timeZone: timezone || 'UTC',
    });
    const formattedTime = dateObj.toLocaleTimeString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
      timeZone: timezone || 'UTC',
    });
    return { formattedDate, formattedTime };
  } catch {
    return {
      formattedDate: dateObj.toDateString(),
      formattedTime: dateObj.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true }),
    };
  }
};

const sendLiveInterviewInvitation = async ({
  toEmail,
  recipientName,
  role = 'candidate',
  interview,
  meetingLink,
  isReschedule = false,
  icsContent,
  googleCalendarUrl,
}) => {
  const { formattedDate, formattedTime } = formatDateTimeInZone(interview.scheduledAt, interview.timezone);
  const subjectPrefix = isReschedule ? 'Updated Interview Schedule' : 'Interview Invitation';
  const subject = `${subjectPrefix} – ${interview.title}`;

  const roleNotice =
    role === 'interviewer'
      ? 'You are scheduled to host/conduct this live interview on HireView.'
      : role === 'guest'
      ? 'You have been invited as a participant to attend this live interview on HireView.'
      : 'You have been invited to attend a live one-on-one interview on HireView.';

  const textContent = [
    `Hello ${recipientName || 'there'},`,
    '',
    isReschedule
      ? `Please note that the schedule or details for "${interview.title}" have been updated.`
      : roleNotice,
    '',
    'Interview Details:',
    `- Interview Title: ${interview.title}`,
    `- Type: ${interview.interviewType || 'Technical'}`,
    `- Date: ${formattedDate}`,
    `- Time: ${formattedTime} (${interview.timezone || 'UTC'})`,
    `- Duration: ${interview.duration} minutes`,
    `- Host / Interviewer: ${interview.host?.name || 'Assigned Interviewer'}`,
    `- Candidate: ${interview.candidate?.name || 'Candidate'}`,
    `- Meeting ID: ${interview.meetingId}`,
    `- Meeting Link: ${meetingLink}`,
    ...(interview.instructions ? [`- Instructions: ${interview.instructions}`] : []),
    ...(googleCalendarUrl ? [`- Add to Google Calendar: ${googleCalendarUrl}`] : []),
    '',
    'Please join the meeting using the link above at the scheduled time.',
    '',
    'Regards,',
    'HireView Team',
  ].join('\n');

  const htmlContent = `
    <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 620px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 14px; background-color: #ffffff;">
      <div style="border-bottom: 1px solid #e2e8f0; padding-bottom: 16px; margin-bottom: 20px;">
        <h2 style="color: #4f46e5; margin: 0; font-size: 22px; font-weight: 800;">HireView</h2>
        <p style="color: #64748b; font-size: 13px; margin: 4px 0 0;">${isReschedule ? 'Updated Live Interview Schedule' : 'One-on-One Live Interview Invitation'}</p>
      </div>

      <p style="font-size: 15px; color: #1e293b; line-height: 1.6;">Hello <strong>${recipientName || 'there'}</strong>,</p>
      <p style="font-size: 15px; color: #334155; line-height: 1.6;">
        ${isReschedule ? `The schedule for <strong>${interview.title}</strong> has been updated. Please review the new details below.` : roleNotice}
      </p>

      <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-left: 4px solid #4f46e5; padding: 16px; margin: 20px 0; border-radius: 10px;">
        <h3 style="margin: 0 0 12px; color: #0f172a; font-size: 15px;">Interview Details</h3>
        <table style="width: 100%; font-size: 13px; border-collapse: collapse; color: #334155;">
          <tr><td style="padding: 5px 0; font-weight: 600; width: 135px; color: #64748b;">Interview Title:</td><td style="padding: 5px 0; font-weight: 600;">${interview.title}</td></tr>
          <tr><td style="padding: 5px 0; font-weight: 600; color: #64748b;">Interview Type:</td><td style="padding: 5px 0;">${interview.interviewType || 'Technical'}</td></tr>
          <tr><td style="padding: 5px 0; font-weight: 600; color: #64748b;">Date:</td><td style="padding: 5px 0;">${formattedDate}</td></tr>
          <tr><td style="padding: 5px 0; font-weight: 600; color: #64748b;">Time:</td><td style="padding: 5px 0;">${formattedTime} (${interview.timezone || 'UTC'})</td></tr>
          <tr><td style="padding: 5px 0; font-weight: 600; color: #64748b;">Duration:</td><td style="padding: 5px 0;">${interview.duration} minutes</td></tr>
          <tr><td style="padding: 5px 0; font-weight: 600; color: #64748b;">Interviewer:</td><td style="padding: 5px 0;">${interview.host?.name || 'Assigned Interviewer'}</td></tr>
          <tr><td style="padding: 5px 0; font-weight: 600; color: #64748b;">Candidate:</td><td style="padding: 5px 0;">${interview.candidate?.name || 'Candidate'}</td></tr>
          <tr><td style="padding: 5px 0; font-weight: 600; color: #64748b;">Meeting ID:</td><td style="padding: 5px 0; font-family: monospace;">${interview.meetingId}</td></tr>
        </table>
      </div>

      ${
        interview.instructions
          ? `<div style="background-color: #eef2ff; border: 1px solid #c7d2fe; padding: 12px 14px; border-radius: 10px; margin-bottom: 20px;">
               <p style="margin: 0 0 4px; font-size: 12px; font-weight: 700; color: #3730a3; text-transform: uppercase;">Instructions</p>
               <p style="margin: 0; font-size: 13px; color: #312e81; line-height: 1.5;">${interview.instructions}</p>
             </div>`
          : ''
      }

      <div style="text-align: center; margin: 24px 0;">
        <a href="${meetingLink}" style="display: inline-block; padding: 12px 26px; background-color: #4f46e5; color: #ffffff; text-decoration: none; border-radius: 10px; font-weight: 700; font-size: 14px;">Join Meeting</a>
        ${
          googleCalendarUrl
            ? `<a href="${googleCalendarUrl}" style="display: inline-block; margin-left: 10px; padding: 12px 20px; background-color: #f1f5f9; color: #0f172a; text-decoration: none; border-radius: 10px; font-weight: 600; font-size: 13px; border: 1px solid #cbd5e1;">Add to Google Calendar</a>`
            : ''
        }
      </div>

      <p style="font-size: 12px; color: #64748b; word-break: break-all;">
        Direct Meeting Link: <a href="${meetingLink}" style="color: #4f46e5;">${meetingLink}</a>
      </p>

      <p style="font-size: 14px; color: #475569; margin-top: 24px;">Please join the meeting using the link above at the scheduled time.</p>
      <p style="font-size: 14px; color: #64748b; margin-top: 16px;">Regards,<br/><strong>HireView Team</strong></p>
    </div>
  `;

  return deliverEmail({
    to: toEmail,
    subject,
    text: textContent,
    html: htmlContent,
    attachments: icsContent
      ? [
          {
            filename: `hireview-interview-${interview.meetingId}.ics`,
            content: icsContent,
            contentType: 'text/calendar; charset=utf-8; method=REQUEST',
          },
        ]
      : undefined,
    label: `live interview invitation (${role})`,
  });
};

const sendLiveInterviewCancellation = async ({
  toEmail,
  recipientName,
  interview,
  icsContent,
}) => {
  const { formattedDate, formattedTime } = formatDateTimeInZone(interview.scheduledAt, interview.timezone);
  const subject = `Interview Cancelled – ${interview.title}`;
  const textContent = [
    `Hello ${recipientName || 'there'},`,
    '',
    `The scheduled interview "${interview.title}" on ${formattedDate} at ${formattedTime} (${interview.timezone || 'UTC'}) has been cancelled.`,
    '',
    'If you have any questions, please reach out to your interview coordinator.',
    '',
    'Regards,',
    'HireView Team',
  ].join('\n');

  const htmlContent = `
    <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 14px; background-color: #ffffff;">
      <h2 style="color: #e11d48; margin: 0 0 12px; font-size: 20px;">Interview Cancelled</h2>
      <p style="font-size: 15px; color: #334155;">Hello <strong>${recipientName || 'there'}</strong>,</p>
      <p style="font-size: 14px; color: #334155; line-height: 1.6;">
        The live interview <strong>${interview.title}</strong> scheduled for <strong>${formattedDate}</strong> at <strong>${formattedTime} (${interview.timezone || 'UTC'})</strong> has been cancelled.
      </p>
      <p style="font-size: 13px; color: #64748b; margin-top: 24px;">Regards,<br/><strong>HireView Team</strong></p>
    </div>
  `;

  return deliverEmail({
    to: toEmail,
    subject,
    text: textContent,
    html: htmlContent,
    attachments: icsContent
      ? [
          {
            filename: `hireview-cancelled-${interview.meetingId}.ics`,
            content: icsContent,
            contentType: 'text/calendar; charset=utf-8; method=CANCEL',
          },
        ]
      : undefined,
    label: 'live interview cancellation',
  });
};

const sendLiveInterviewReminder = async ({
  toEmail,
  recipientName,
  interview,
  meetingLink,
  windowLabel = '15 minutes',
}) => {
  const { formattedDate, formattedTime } = formatDateTimeInZone(interview.scheduledAt, interview.timezone);
  const subject = `Reminder: "${interview.title}" starts in ${windowLabel}`;
  const textContent = [
    `Hello ${recipientName || 'there'},`,
    '',
    `This is a reminder that your live interview "${interview.title}" is starting in ${windowLabel}.`,
    `- Date: ${formattedDate}`,
    `- Time: ${formattedTime} (${interview.timezone || 'UTC'})`,
    `- Duration: ${interview.duration} minutes`,
    `- Meeting Link: ${meetingLink}`,
    '',
    'Regards,',
    'HireView Team',
  ].join('\n');

  const htmlContent = `
    <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 14px; background-color: #ffffff;">
      <h2 style="color: #4f46e5; margin: 0 0 12px; font-size: 20px;">Interview Reminder (${windowLabel})</h2>
      <p style="font-size: 15px; color: #334155;">Hello <strong>${recipientName || 'there'}</strong>,</p>
      <p style="font-size: 14px; color: #334155; line-height: 1.6;">
        Your live interview <strong>${interview.title}</strong> is scheduled for <strong>${formattedDate}</strong> at <strong>${formattedTime} (${interview.timezone || 'UTC'})</strong>.
      </p>
      <div style="text-align: center; margin: 22px 0;">
        <a href="${meetingLink}" style="display: inline-block; padding: 12px 24px; background-color: #4f46e5; color: #ffffff; text-decoration: none; border-radius: 10px; font-weight: 700; font-size: 14px;">Join Meeting</a>
      </div>
      <p style="font-size: 13px; color: #64748b;">Regards,<br/><strong>HireView Team</strong></p>
    </div>
  `;

  return deliverEmail({
    to: toEmail,
    subject,
    text: textContent,
    html: htmlContent,
    label: `live interview reminder (${windowLabel})`,
  });
};

module.exports = {
  sendInterviewReminder,
  sendInterviewConfirmation,
  sendInterviewCancellation,
  sendInterviewReschedule,
  sendVerificationEmail,
  sendPasswordResetOtpEmail,
  sendLiveInterviewInvitation,
  sendLiveInterviewCancellation,
  sendLiveInterviewReminder,
};
