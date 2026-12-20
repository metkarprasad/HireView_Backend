const formatIcsDateUtc = (dateInput) => {
  const date = new Date(dateInput);
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
};

const escapeIcsText = (value) => {
  return String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
};

const generateIcsContent = ({
  uid,
  title,
  description = '',
  startDate,
  endDate,
  meetingLink,
  organizerName = 'HireView',
  organizerEmail = 'no-reply@hireview.com',
  attendees = [],
  method = 'REQUEST',
  sequence = 0,
}) => {
  const dtStamp = formatIcsDateUtc(new Date());
  const dtStart = formatIcsDateUtc(startDate);
  const dtEnd = formatIcsDateUtc(endDate);
  const fullDesc = meetingLink
    ? `${description ? `${description}\n\n` : ''}Join Meeting: ${meetingLink}`
    : description;

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//HireView//Live Interview Scheduling//EN',
    'CALSCALE:GREGORIAN',
    `METHOD:${method}`,
    'BEGIN:VEVENT',
    `UID:${escapeIcsText(uid)}@hireview`,
    `DTSTAMP:${dtStamp}`,
    `DTSTART:${dtStart}`,
    `DTEND:${dtEnd}`,
    `SEQUENCE:${sequence}`,
    `SUMMARY:${escapeIcsText(title)}`,
    `DESCRIPTION:${escapeIcsText(fullDesc)}`,
    ...(meetingLink ? [`LOCATION:${escapeIcsText(meetingLink)}`, `URL:${escapeIcsText(meetingLink)}`] : []),
    `ORGANIZER;CN=${escapeIcsText(organizerName)}:MAILTO:${escapeIcsText(organizerEmail)}`,
    `STATUS:${method === 'CANCEL' ? 'CANCELLED' : 'CONFIRMED'}`,
  ];

  for (const att of attendees) {
    if (!att?.email) continue;
    lines.push(
      `ATTENDEE;CN=${escapeIcsText(att.name || att.email)};RSVP=TRUE:MAILTO:${escapeIcsText(att.email)}`
    );
  }

  if (method !== 'CANCEL') {
    lines.push(
      'BEGIN:VALARM',
      'TRIGGER:-PT15M',
      'ACTION:DISPLAY',
      'DESCRIPTION:HireView Interview starts in 15 minutes',
      'END:VALARM'
    );
  }

  lines.push('END:VEVENT', 'END:VCALENDAR');
  return lines.join('\r\n');
};

const buildGoogleCalendarUrl = ({
  title,
  description = '',
  startDate,
  endDate,
  meetingLink,
  timezone = 'UTC',
}) => {
  const startUtc = formatIcsDateUtc(startDate);
  const endUtc = formatIcsDateUtc(endDate);
  const details = meetingLink
    ? `${description ? `${description}\n\n` : ''}Join HireView Meeting: ${meetingLink}`
    : description;

  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: title || 'HireView Interview',
    dates: `${startUtc}/${endUtc}`,
    details,
    location: meetingLink || 'HireView Live Meeting',
    ctz: timezone || 'UTC',
  });

  return `https://calendar.google.com/calendar/render?${params.toString()}`;
};

module.exports = {
  generateIcsContent,
  buildGoogleCalendarUrl,
};
