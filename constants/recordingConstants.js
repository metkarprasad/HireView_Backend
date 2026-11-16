/**
 * constants/recordingConstants.js
 * Centralized constants and state machine transitions for Interview Video Recordings.
 */

const RECORDING_STATUS = Object.freeze({
  INITIALIZED: 'INITIALIZED',
  RECORDING: 'RECORDING',
  UPLOADING: 'UPLOADING',
  FINALIZING: 'FINALIZING',
  PROCESSING: 'PROCESSING',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
  RECOVERABLE: 'RECOVERABLE',
});

/**
 * Strict state machine transition rules.
 * Defines allowed transitions from any given recording status.
 */
const ALLOWED_STATUS_TRANSITIONS = Object.freeze({
  [RECORDING_STATUS.INITIALIZED]: [
    RECORDING_STATUS.RECORDING,
    RECORDING_STATUS.FAILED,
    RECORDING_STATUS.RECOVERABLE,
  ],
  [RECORDING_STATUS.RECORDING]: [
    RECORDING_STATUS.UPLOADING,
    RECORDING_STATUS.FINALIZING,
    RECORDING_STATUS.RECOVERABLE,
    RECORDING_STATUS.FAILED,
  ],
  [RECORDING_STATUS.UPLOADING]: [
    RECORDING_STATUS.FINALIZING,
    RECORDING_STATUS.RECORDING,
    RECORDING_STATUS.RECOVERABLE,
    RECORDING_STATUS.FAILED,
  ],
  [RECORDING_STATUS.FINALIZING]: [
    RECORDING_STATUS.PROCESSING,
    RECORDING_STATUS.FAILED,
    RECORDING_STATUS.RECOVERABLE,
  ],
  [RECORDING_STATUS.PROCESSING]: [
    RECORDING_STATUS.COMPLETED,
    RECORDING_STATUS.FAILED,
  ],
  [RECORDING_STATUS.RECOVERABLE]: [
    RECORDING_STATUS.RECORDING,
    RECORDING_STATUS.UPLOADING,
    RECORDING_STATUS.FAILED,
  ],
  [RECORDING_STATUS.FAILED]: [
    RECORDING_STATUS.RECOVERABLE,
  ],
  [RECORDING_STATUS.COMPLETED]: [], // Terminal state
});

/**
 * Check whether a requested status transition is valid according to the state machine.
 * @param {string} currentStatus
 * @param {string} nextStatus
 * @returns {boolean}
 */
function isValidStatusTransition(currentStatus, nextStatus) {
  if (!currentStatus || !nextStatus) return false;
  if (currentStatus === nextStatus) return true; // Idempotent self-transition
  const allowed = ALLOWED_STATUS_TRANSITIONS[currentStatus];
  return Array.isArray(allowed) && allowed.includes(nextStatus);
}

/**
 * Statuses that are considered active/in-progress for idempotency checks.
 */
const ACTIVE_RECORDING_STATUSES = Object.freeze([
  RECORDING_STATUS.INITIALIZED,
  RECORDING_STATUS.RECORDING,
  RECORDING_STATUS.UPLOADING,
  RECORDING_STATUS.RECOVERABLE,
]);

/**
 * Default storage configuration
 */
const STORAGE_CONFIG = Object.freeze({
  DEFAULT_BUCKET: process.env.SUPABASE_RECORDINGS_BUCKET || 'interview-recordings',
  DEFAULT_MIME_TYPE: 'video/webm',
});

module.exports = {
  RECORDING_STATUS,
  ALLOWED_STATUS_TRANSITIONS,
  ACTIVE_RECORDING_STATUSES,
  STORAGE_CONFIG,
  isValidStatusTransition,
};
