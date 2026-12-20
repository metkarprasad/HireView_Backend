const crypto = require('crypto');
const { parseCorsOrigins } = require('../helpers/security');

const getEncryptionKey = () => {
  const secret = process.env.MEETING_TOKEN_SECRET || process.env.JWT_SECRET || 'supersecretkey123';
  return crypto.createHash('sha256').update(String(secret)).digest();
};

const generateMeetingId = () => {
  const part1 = crypto.randomBytes(2).toString('hex');
  const part2 = crypto.randomBytes(3).toString('hex');
  return `hv-${part1}-${part2}`;
};

const generateSecureToken = () => {
  return crypto.randomBytes(24).toString('hex');
};

const hashToken = (token) => {
  return crypto.createHash('sha256').update(String(token || '').trim()).digest('hex');
};

const encryptToken = (token) => {
  const iv = crypto.randomBytes(12);
  const key = getEncryptionKey();
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(String(token), 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
};

const decryptToken = (payload) => {
  if (!payload || typeof payload !== 'string') return '';
  const parts = payload.split(':');
  if (parts.length !== 3) return '';
  const [ivHex, tagHex, encryptedHex] = parts;
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    getEncryptionKey(),
    Buffer.from(ivHex, 'hex')
  );
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(encryptedHex, 'hex')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
};

const verifyTokenHash = (incomingToken, storedHash) => {
  if (!incomingToken || !storedHash) return false;
  const incomingHash = hashToken(incomingToken);
  const a = Buffer.from(incomingHash, 'hex');
  const b = Buffer.from(storedHash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
};

const isLocalhostUrl = (urlStr) => {
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(String(urlStr || '').trim());
};

const getFrontendBaseUrl = (req = null) => {
  const envUrl = String(process.env.FRONTEND_URL || '').trim().replace(/\/+$/, '');
  const reqOrigin = req?.headers?.origin
    ? String(req.headers.origin).trim().replace(/\/+$/, '')
    : '';

  if (reqOrigin) {
    const allowedOrigins = parseCorsOrigins(
      process.env.CORS_ORIGIN || process.env.cors_origin,
      process.env.FRONTEND_URL
    );
    if (allowedOrigins.includes(reqOrigin)) {
      if (!envUrl || isLocalhostUrl(envUrl) || !isLocalhostUrl(reqOrigin)) {
        return reqOrigin;
      }
    }
  }

  return envUrl || 'http://localhost:5173';
};

const buildMeetingLink = (meetingId, rawToken, req = null) => {
  const baseUrl = getFrontendBaseUrl(req);
  if (!rawToken) {
    return `${baseUrl}/meeting/${meetingId}`;
  }
  return `${baseUrl}/meeting/${meetingId}?token=${encodeURIComponent(rawToken)}`;
};

module.exports = {
  generateMeetingId,
  generateSecureToken,
  hashToken,
  encryptToken,
  decryptToken,
  verifyTokenHash,
  getFrontendBaseUrl,
  buildMeetingLink,
};
