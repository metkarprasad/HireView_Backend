const path = require('path');
const pdfParse = require('pdf-parse');
const mammoth = require('mammoth');

const MAX_RESUME_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_EXTRACTED_CHARS = 12000;
const MIN_READABLE_CHARS = 40;

const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);

const ALLOWED_EXTENSIONS = new Set(['.pdf', '.docx']);

const hasPdfSignature = (buffer) =>
  buffer.length >= 4 && buffer.subarray(0, 4).toString('ascii') === '%PDF';

const hasZipSignature = (buffer) =>
  buffer.length >= 4 &&
  buffer[0] === 0x50 &&
  buffer[1] === 0x4b &&
  (buffer[2] === 0x03 || buffer[2] === 0x05 || buffer[2] === 0x07);

/**
 * Clean and normalize extracted resume text safely.
 */
function normalizeResumeText(rawText) {
  if (!rawText || typeof rawText !== 'string') return '';
  return rawText
    .replace(/\u0000/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_EXTRACTED_CHARS);
}

/**
 * Sanitize uploaded filename for storage paths.
 */
function sanitizeResumeFileName(originalName = 'resume.pdf') {
  const base = path.basename(originalName);
  return base.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'resume.pdf';
}

/**
 * Validate uploaded resume file format, size, and binary signature.
 */
function validateResumeFile(file) {
  if (!file || !file.buffer || file.buffer.length === 0) {
    return { valid: false, message: 'No resume file was uploaded.' };
  }

  if (file.size > MAX_RESUME_BYTES || file.buffer.length > MAX_RESUME_BYTES) {
    return { valid: false, message: 'Resume file size exceeds the 5 MB limit.' };
  }

  const ext = path.extname(file.originalname || '').toLowerCase();
  const mime = String(file.mimetype || '').toLowerCase();

  if (!ALLOWED_EXTENSIONS.has(ext) && !ALLOWED_MIME_TYPES.has(mime)) {
    return { valid: false, message: 'Unsupported file format. Please upload a PDF or DOCX resume.' };
  }

  const isPdf = ext === '.pdf' || mime === 'application/pdf';
  const isDocx =
    ext === '.docx' ||
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

  if (isPdf && !hasPdfSignature(file.buffer)) {
    return { valid: false, message: 'Invalid or corrupted PDF file.' };
  }

  if (isDocx && !hasZipSignature(file.buffer)) {
    return { valid: false, message: 'Invalid or corrupted DOCX file.' };
  }

  return { valid: true, format: isPdf ? 'pdf' : 'docx' };
}

/**
 * Extract readable normalized text from an uploaded PDF or DOCX buffer.
 */
async function extractResumeText(file) {
  const validation = validateResumeFile(file);
  if (!validation.valid) {
    const err = new Error(validation.message);
    err.statusCode = 400;
    throw err;
  }

  let rawText = '';
  // Copy into a standalone unpooled Buffer (byteOffset=0) so parsers like pdf.js
  // never read adjacent zero bytes from Node's shared 8KB Buffer.concat pool.
  const cleanBuffer = Buffer.from(Uint8Array.from(file.buffer).buffer);
  try {
    if (validation.format === 'pdf') {
      const pdfData = await pdfParse(cleanBuffer);
      rawText = pdfData?.text || '';
    } else {
      const docxData = await mammoth.extractRawText({ buffer: cleanBuffer });
      rawText = docxData?.value || '';
    }
  } catch (parseErr) {
    const err = new Error(
      `Failed to extract readable text from your ${validation.format.toUpperCase()} resume: ${parseErr.message}`
    );
    err.statusCode = 422;
    throw err;
  }

  const normalized = normalizeResumeText(rawText);
  if (normalized.length < MIN_READABLE_CHARS) {
    const err = new Error(
      'Could not extract enough readable text from this resume. If this is a scanned image PDF, please upload a text-based PDF or DOCX.'
    );
    err.statusCode = 422;
    throw err;
  }

  return {
    format: validation.format,
    extractedText: normalized,
    safeFileName: sanitizeResumeFileName(file.originalname),
  };
}

module.exports = {
  MAX_RESUME_BYTES,
  normalizeResumeText,
  validateResumeFile,
  extractResumeText,
  sanitizeResumeFileName,
};
