/**
 * services/recordingService.js
 * Business logic and lifecycle orchestrator for Interview Video Recordings.
 */

const mongoose = require('mongoose');
const InterviewRecording = require('../models/InterviewRecording');
const InterviewRecordingChunk = require('../models/InterviewRecordingChunk');
const InterviewAttempt = require('../models/InterviewAttempt');
const Interview = require('../models/Interview');
const {
  createSignedChunkUploadUrl,
  verifyStorageObjectExists,
  createSignedPlaybackUrl,
  isSupabaseConfigured,
} = require('./supabaseStorageService');
const {
  RECORDING_STATUS,
  ACTIVE_RECORDING_STATUSES,
  STORAGE_CONFIG,
  isValidStatusTransition,
} = require('../constants/recordingConstants');

/**
 * Deterministic storage path generator for recordings.
 * Structure: users/{userId}/attempts/{attemptId}/recordings/{recordingId}
 * @param {Object} params
 * @param {string} params.userId
 * @param {string} params.attemptId
 * @param {string} params.recordingId
 * @returns {string}
 */
function buildRecordingStoragePathPrefix({ userId, attemptId, recordingId }) {
  if (!userId || !attemptId || !recordingId) {
    throw new Error('userId, attemptId, and recordingId are required to construct storage path prefix');
  }
  return `users/${userId}/attempts/${attemptId}/recordings/${recordingId}`;
}

/**
 * Helper to safely resolve an InterviewAttempt from either attemptId or interviewId,
 * verifying that it belongs to the authenticated user.
 * @param {Object} params
 * @param {string} params.attemptOrInterviewId
 * @param {string} params.userId
 * @returns {Promise<{ attempt?: Object, error?: string, message?: string }>}
 */
async function resolveAttemptAndVerifyAccess({ attemptOrInterviewId, userId }) {
  if (!attemptOrInterviewId || !mongoose.Types.ObjectId.isValid(attemptOrInterviewId)) {
    return { error: 'BAD_REQUEST', message: 'Invalid attempt or interview ID format' };
  }

  // 1. Check if attemptOrInterviewId directly matches an InterviewAttempt _id
  let attempt = await InterviewAttempt.findById(attemptOrInterviewId);

  if (attempt) {
    if (attempt.userId.toString() !== userId.toString()) {
      console.warn(`[RECORDING SECURITY] User ${userId} attempted unauthorized access to attempt ${attempt._id}`);
      return { error: 'FORBIDDEN', message: 'Forbidden: You do not have permission to access this interview attempt' };
    }
    return { attempt };
  }

  // 2. Fallback: check if attemptOrInterviewId matches an interviewId in InterviewAttempt
  attempt = await InterviewAttempt.findOne({ interviewId: attemptOrInterviewId, userId });
  if (attempt) {
    return { attempt };
  }

  // 3. Fallback: check if the parent Interview exists for this user and create/sync attempt
  const interview = await Interview.findOne({ _id: attemptOrInterviewId });
  if (!interview) {
    return { error: 'NOT_FOUND', message: 'Interview attempt not found' };
  }

  if (interview.userId.toString() !== userId.toString()) {
    console.warn(`[RECORDING SECURITY] User ${userId} attempted unauthorized access to interview ${interview._id}`);
    return { error: 'FORBIDDEN', message: 'Forbidden: You do not have permission to access this interview' };
  }

  // Create/upsert attempt record if parent interview is valid
  attempt = await InterviewAttempt.findOneAndUpdate(
    { interviewId: interview._id, userId },
    {
      interviewId: interview._id,
      userId,
      status: interview.status || 'started',
      isScheduled: interview.isScheduled || false,
      scheduledAt: interview.scheduledAt,
      startedAt: interview.startedAt || new Date(),
    },
    { upsert: true, new: true }
  );

  return { attempt };
}

/**
 * Start or resume an interview recording session idempotently.
 * @param {Object} params
 * @param {string} params.attemptOrInterviewId
 * @param {string} params.userId
 * @param {string} [params.mimeType]
 * @param {Object} [params.metadata]
 * @returns {Promise<Object>}
 */
async function startOrResumeRecording({ attemptOrInterviewId, userId, mimeType, metadata }) {
  const { attempt, error, message } = await resolveAttemptAndVerifyAccess({
    attemptOrInterviewId,
    userId,
  });

  if (error) {
    return { error, message };
  }

  // Business Rule: Check if attempt state allows starting a recording
  // Eligible state: 'started' or active interview
  const terminalAttemptStatuses = ['completed', 'cancelled', 'missed'];
  if (terminalAttemptStatuses.includes(attempt.status)) {
    console.warn(`[RECORDING] Rejected start recording for attempt ${attempt._id} with status ${attempt.status}`);
    return {
      error: 'CONFLICT',
      message: `Cannot start recording: Interview attempt is currently '${attempt.status}'. Recording is only permitted for active interviews.`,
    };
  }

  // Check for existing recording session for this attempt
  const existingRecording = await InterviewRecording.findOne({ attemptId: attempt._id });

  if (existingRecording) {
    if (ACTIVE_RECORDING_STATUSES.includes(existingRecording.status)) {
      console.log(`[RECORDING IDEMPOTENCY] Reusing active recording session ${existingRecording._id} for attempt ${attempt._id}`);
      return { recording: existingRecording, reused: true };
    }

    if (existingRecording.status === RECORDING_STATUS.COMPLETED) {
      console.log(`[RECORDING IDEMPOTENCY] Recording session ${existingRecording._id} already completed for attempt ${attempt._id}`);
      return { recording: existingRecording, reused: true, isCompleted: true };
    }
  }

  // Create new recording session
  const recordingId = new mongoose.Types.ObjectId();
  const storagePathPrefix = buildRecordingStoragePathPrefix({
    userId: userId.toString(),
    attemptId: attempt._id.toString(),
    recordingId: recordingId.toString(),
  });

  try {
    const recording = await InterviewRecording.create({
      _id: recordingId,
      attemptId: attempt._id,
      interviewId: attempt.interviewId,
      userId,
      bucketName: STORAGE_CONFIG.DEFAULT_BUCKET,
      storagePathPrefix,
      status: RECORDING_STATUS.RECORDING,
      mimeType: mimeType || STORAGE_CONFIG.DEFAULT_MIME_TYPE,
      startedAt: new Date(),
      metadata: metadata || {},
    });

    console.log(`[RECORDING LIFECYCLE] Created new recording session ${recording._id} for attempt ${attempt._id} (User: ${userId})`);
    return { recording, reused: false };
  } catch (err) {
    // Handle concurrent duplicate creation race condition gracefully
    if (err.code === 11000) {
      console.log(`[RECORDING RACE PROTECTION] Concurrent recording creation detected for attempt ${attempt._id}. Re-querying source of truth.`);
      const concurrentRecording = await InterviewRecording.findOne({ attemptId: attempt._id });
      if (concurrentRecording) {
        return { recording: concurrentRecording, reused: true };
      }
    }
    throw err;
  }
}

/**
 * Retrieve recording metadata by recordingId with strict ownership verification.
 * @param {Object} params
 * @param {string} params.recordingId
 * @param {string} params.userId
 * @returns {Promise<Object>}
 */
async function getRecordingById({ recordingId, userId }) {
  if (!recordingId || !mongoose.Types.ObjectId.isValid(recordingId)) {
    return { error: 'BAD_REQUEST', message: 'Invalid recording ID format' };
  }

  const recording = await InterviewRecording.findById(recordingId);

  if (!recording) {
    return { error: 'NOT_FOUND', message: 'Recording session not found' };
  }

  if (recording.userId.toString() !== userId.toString()) {
    console.warn(`[RECORDING SECURITY] User ${userId} attempted unauthorized access to recording ${recordingId}`);
    return { error: 'FORBIDDEN', message: 'Forbidden: You do not have permission to access this recording' };
  }

  return { recording };
}

/**
 * Retrieve recording by InterviewAttempt or Interview ID.
 * @param {Object} params
 * @param {string} params.attemptOrInterviewId
 * @param {string} params.userId
 * @returns {Promise<Object>}
 */
async function getRecordingByAttempt({ attemptOrInterviewId, userId }) {
  const { attempt, error, message } = await resolveAttemptAndVerifyAccess({
    attemptOrInterviewId,
    userId,
  });

  if (error) {
    return { error, message };
  }

  const recording = await InterviewRecording.findOne({ attemptId: attempt._id });

  if (!recording) {
    return { error: 'NOT_FOUND', message: 'No recording session found for this interview attempt' };
  }

  if (recording.userId.toString() !== userId.toString()) {
    return { error: 'FORBIDDEN', message: 'Forbidden: You do not have permission to access this recording' };
  }

  return { recording };
}

/**
 * Update recording status adhering to the strict state machine rules.
 * @param {Object} params
 * @param {string} params.recordingId
 * @param {string} params.userId
 * @param {string} params.newStatus
 * @param {string} [params.errorMessage]
 * @param {number} [params.durationSeconds]
 * @param {number} [params.totalSizeBytes]
 * @param {number} [params.uploadedChunks]
 * @param {number} [params.totalChunks]
 * @returns {Promise<Object>}
 */
async function updateRecordingStatus({
  recordingId,
  userId,
  newStatus,
  errorMessage,
  durationSeconds,
  totalSizeBytes,
  uploadedChunks,
  totalChunks,
}) {
  const result = await getRecordingById({ recordingId, userId });
  if (result.error) {
    return result;
  }

  const { recording } = result;

  // Validate state machine transition
  if (!isValidStatusTransition(recording.status, newStatus)) {
    console.warn(`[RECORDING LIFECYCLE] Invalid status transition rejected: '${recording.status}' -> '${newStatus}' on recording ${recordingId}`);
    return {
      error: 'BAD_REQUEST',
      message: `Invalid recording status transition from '${recording.status}' to '${newStatus}'`,
    };
  }

  recording.status = newStatus;

  if (errorMessage !== undefined) {
    recording.errorMessage = errorMessage;
  }

  if (durationSeconds !== undefined && durationSeconds !== null) {
    recording.durationSeconds = durationSeconds;
  }

  if (totalSizeBytes !== undefined && totalSizeBytes !== null) {
    recording.totalSizeBytes = totalSizeBytes;
  }

  if (uploadedChunks !== undefined && uploadedChunks !== null) {
    recording.uploadedChunks = uploadedChunks;
  }

  if (totalChunks !== undefined && totalChunks !== null) {
    recording.totalChunks = totalChunks;
  }

  if (newStatus === RECORDING_STATUS.COMPLETED) {
    recording.completedAt = new Date();
  }

  await recording.save();
  console.log(`[RECORDING LIFECYCLE] Recording ${recordingId} transitioned to '${newStatus}'`);

  return { recording };
}

/**
 * Map MIME type string to standard file extension.
 * @param {string} mimeType
 * @returns {string}
 */
function mimeTypeToExtension(mimeType) {
  if (!mimeType) return 'webm';
  const cleanMime = mimeType.toLowerCase();
  if (cleanMime.includes('webm')) return 'webm';
  if (cleanMime.includes('mp4')) return 'mp4';
  if (cleanMime.includes('ogg') || cleanMime.includes('ogv')) return 'ogv';
  return 'webm';
}

/**
 * Deterministic storage path generator for individual video chunks.
 * Structure: users/{userId}/attempts/{attemptId}/recordings/{recordingId}/chunks/chunk-000000.webm
 * @param {Object} params
 * @param {string} params.userId
 * @param {string} params.attemptId
 * @param {string} params.recordingId
 * @param {number} params.chunkIndex
 * @param {string} [params.mimeType]
 * @returns {string}
 */
function buildChunkStoragePath({ userId, attemptId, recordingId, chunkIndex, mimeType }) {
  if (!userId || !attemptId || !recordingId || chunkIndex === undefined || chunkIndex === null) {
    throw new Error('userId, attemptId, recordingId, and chunkIndex are required to construct chunk storage path');
  }
  const ext = mimeTypeToExtension(mimeType);
  const formattedIndex = String(chunkIndex).padStart(6, '0');
  return `users/${userId}/attempts/${attemptId}/recordings/${recordingId}/chunks/chunk-${formattedIndex}.${ext}`;
}

/**
 * Authorize upload of a specific chunk idempotently and generate signed upload credentials.
 * @param {Object} params
 * @param {string} params.recordingId
 * @param {number} params.chunkIndex
 * @param {string} params.userId
 * @param {number} [params.sizeBytes]
 * @param {string} [params.mimeType]
 * @returns {Promise<Object>}
 */
async function authorizeChunkUpload({ recordingId, chunkIndex, userId, sizeBytes = 0, mimeType }) {
  if (!recordingId || !mongoose.Types.ObjectId.isValid(recordingId)) {
    return { error: 'BAD_REQUEST', message: 'Invalid recording ID format' };
  }

  const parsedIndex = parseInt(chunkIndex, 10);
  if (isNaN(parsedIndex) || parsedIndex < 0) {
    return { error: 'BAD_REQUEST', message: 'chunkIndex must be a non-negative integer' };
  }

  // Size limit check (max 100MB per 10-second chunk)
  const parsedSize = parseInt(sizeBytes, 10) || 0;
  if (parsedSize > 100 * 1024 * 1024) {
    return { error: 'BAD_REQUEST', message: 'Chunk size exceeds the 100MB allowable limit' };
  }

  // Find parent recording and verify ownership
  const recording = await InterviewRecording.findById(recordingId);
  if (!recording) {
    return { error: 'NOT_FOUND', message: 'Recording session not found' };
  }

  if (recording.userId.toString() !== userId.toString()) {
    console.warn(`[RECORDING SECURITY] Unauthorized chunk upload authorization attempt by user ${userId} for recording ${recordingId}`);
    return { error: 'FORBIDDEN', message: 'Forbidden: You do not have permission to upload to this recording' };
  }

  // Verify recording is eligible for chunk uploads
  const uploadableRecordingStatuses = [
    RECORDING_STATUS.INITIALIZED,
    RECORDING_STATUS.RECORDING,
    RECORDING_STATUS.UPLOADING,
    RECORDING_STATUS.FINALIZING,
    RECORDING_STATUS.RECOVERABLE,
  ];

  if (!uploadableRecordingStatuses.includes(recording.status)) {
    return {
      error: 'CONFLICT',
      message: `Cannot upload chunk: Recording is in '${recording.status}' state.`,
    };
  }

  const selectedMime = mimeType || recording.mimeType || STORAGE_CONFIG.DEFAULT_MIME_TYPE;
  const storagePath = buildChunkStoragePath({
    userId: recording.userId.toString(),
    attemptId: recording.attemptId.toString(),
    recordingId: recording._id.toString(),
    chunkIndex: parsedIndex,
    mimeType: selectedMime,
  });

  // Idempotent Chunk Record Management
  let chunk = await InterviewRecordingChunk.findOne({
    recordingId: recording._id,
    chunkIndex: parsedIndex,
  });

  if (chunk) {
    // If already uploaded, return idempotent success
    if (chunk.status === 'UPLOADED') {
      console.log(`[CHUNK IDEMPOTENCY] Chunk #${parsedIndex} already uploaded for recording ${recordingId}.`);
      return {
        alreadyUploaded: true,
        status: 'UPLOADED',
        recordingId: recording._id,
        chunkIndex: parsedIndex,
        storagePath: chunk.storagePath,
        bucketName: chunk.bucketName,
      };
    }

    // Reuse and update existing chunk record
    chunk.status = 'UPLOADING';
    chunk.retryCount = (chunk.retryCount || 0) + 1;
    if (parsedSize > 0) chunk.sizeBytes = parsedSize;
    if (selectedMime) chunk.mimeType = selectedMime;
    await chunk.save();
  } else {
    try {
      chunk = await InterviewRecordingChunk.create({
        recordingId: recording._id,
        attemptId: recording.attemptId,
        userId: recording.userId,
        chunkIndex: parsedIndex,
        storagePath,
        bucketName: recording.bucketName || STORAGE_CONFIG.DEFAULT_BUCKET,
        sizeBytes: parsedSize,
        mimeType: selectedMime,
        status: 'UPLOADING',
        retryCount: 0,
      });
    } catch (err) {
      // Handle concurrent duplicate authorization race condition
      if (err.code === 11000) {
        chunk = await InterviewRecordingChunk.findOne({
          recordingId: recording._id,
          chunkIndex: parsedIndex,
        });
      } else {
        throw err;
      }
    }
  }

  // Generate temporary signed upload URL
  const uploadCredentials = await createSignedChunkUploadUrl({
    bucketName: chunk.bucketName,
    storagePath: chunk.storagePath,
    expiresInSeconds: 900, // 15 minutes
  });

  console.log(`[CHUNK AUTHORIZED] Authorized chunk #${parsedIndex} upload for recording ${recordingId} (Path: ${chunk.storagePath})`);

  return {
    alreadyUploaded: false,
    recordingId: recording._id,
    chunkIndex: parsedIndex,
    status: 'AUTHORIZED',
    bucketName: chunk.bucketName,
    storagePath: chunk.storagePath,
    uploadUrl: uploadCredentials.uploadUrl,
    token: uploadCredentials.token,
    expiresIn: 900,
  };
}

/**
 * Confirm chunk upload completion, verify storage, and atomically update recording counters.
 * @param {Object} params
 * @param {string} params.recordingId
 * @param {number} params.chunkIndex
 * @param {string} params.userId
 * @param {number} [params.sizeBytes]
 * @returns {Promise<Object>}
 */
async function completeChunkUpload({ recordingId, chunkIndex, userId, sizeBytes }) {
  if (!recordingId || !mongoose.Types.ObjectId.isValid(recordingId)) {
    return { error: 'BAD_REQUEST', message: 'Invalid recording ID format' };
  }

  const parsedIndex = parseInt(chunkIndex, 10);
  if (isNaN(parsedIndex) || parsedIndex < 0) {
    return { error: 'BAD_REQUEST', message: 'chunkIndex must be a non-negative integer' };
  }

  // Find parent recording and verify ownership
  const recording = await InterviewRecording.findById(recordingId);
  if (!recording) {
    return { error: 'NOT_FOUND', message: 'Recording session not found' };
  }

  if (recording.userId.toString() !== userId.toString()) {
    console.warn(`[RECORDING SECURITY] Unauthorized chunk complete attempt by user ${userId} for recording ${recordingId}`);
    return { error: 'FORBIDDEN', message: 'Forbidden: You do not have permission to modify this recording' };
  }

  // Find chunk record
  const chunk = await InterviewRecordingChunk.findOne({
    recordingId: recording._id,
    chunkIndex: parsedIndex,
  });

  if (!chunk) {
    return { error: 'NOT_FOUND', message: `Chunk record #${parsedIndex} not found. Must request authorization first.` };
  }

  // Idempotency: If already uploaded, return current state without double-incrementing counters
  if (chunk.status === 'UPLOADED') {
    console.log(`[CHUNK COMPLETION IDEMPOTENCY] Chunk #${parsedIndex} for recording ${recordingId} was already marked UPLOADED.`);
    return {
      success: true,
      message: 'Chunk already marked as uploaded',
      chunkIndex: parsedIndex,
      status: 'UPLOADED',
      recordingId: recording._id,
      uploadedAt: chunk.uploadedAt,
    };
  }

  // Optional: Verify storage object exists
  const objectExists = await verifyStorageObjectExists({
    bucketName: chunk.bucketName,
    storagePath: chunk.storagePath,
  });

  if (!objectExists) {
    console.warn(`[CHUNK COMPLETION WARNING] Storage object missing on complete for ${chunk.storagePath}`);
    chunk.status = 'FAILED';
    chunk.errorMessage = 'Storage object verification failed';
    await chunk.save();
    return { error: 'BAD_REQUEST', message: 'Storage object could not be verified in storage bucket' };
  }

  const finalSizeBytes = (sizeBytes && parseInt(sizeBytes, 10)) || chunk.sizeBytes || 0;

  // Mark chunk as UPLOADED
  chunk.status = 'UPLOADED';
  chunk.uploadedAt = new Date();
  if (finalSizeBytes > 0) {
    chunk.sizeBytes = finalSizeBytes;
  }
  chunk.errorMessage = null;
  await chunk.save();

  // Atomically increment recording uploadedChunks and update totalChunks if higher
  await InterviewRecording.updateOne(
    { _id: recording._id },
    {
      $inc: { uploadedChunks: 1, totalSizeBytes: finalSizeBytes },
      $max: { totalChunks: parsedIndex + 1 },
      $set: {
        status: recording.status === RECORDING_STATUS.RECORDING ? RECORDING_STATUS.RECORDING : RECORDING_STATUS.UPLOADING,
      },
    }
  );

  console.log(`[CHUNK COMPLETION SUCCESS] Chunk #${parsedIndex} successfully marked UPLOADED for recording ${recordingId}`);

  return {
    success: true,
    message: 'Chunk upload completed successfully',
    chunkIndex: parsedIndex,
    status: 'UPLOADED',
    recordingId: recording._id,
    uploadedAt: chunk.uploadedAt,
  };
}

/**
 * Resolve the latest accessible recording for a user and generate signed URLs if configured.
 */
async function getEnrichedRecordingForUser({ userId, interviewId, attemptId, meetingId }) {
  const orConditions = [];
  if (attemptId) orConditions.push({ attemptId });
  if (interviewId) {
    orConditions.push({ interviewId });
    orConditions.push({ attemptId: interviewId });
  }
  if (meetingId) {
    orConditions.push({ 'metadata.meetingId': meetingId });
  }

  if (orConditions.length === 0) return { recording: null, storageConfigured: isSupabaseConfigured() };

  const rec = await InterviewRecording.findOne({
    userId,
    $or: orConditions,
  })
    .sort({ startedAt: -1, createdAt: -1 })
    .lean();

  const storageConfigured = isSupabaseConfigured();
  if (!rec) return { recording: null, storageConfigured };

  const firstChunk = await InterviewRecordingChunk.findOne({
    recordingId: rec._id,
    status: 'UPLOADED',
  })
    .sort({ chunkIndex: 1 })
    .lean();

  let playbackUrl = null;
  let downloadUrl = null;
  if (storageConfigured && firstChunk) {
    playbackUrl = await createSignedPlaybackUrl({
      bucketName: firstChunk.bucketName || rec.bucketName,
      storagePath: firstChunk.storagePath,
    });
    if (playbackUrl) {
      downloadUrl = await createSignedPlaybackUrl({
        bucketName: firstChunk.bucketName || rec.bucketName,
        storagePath: firstChunk.storagePath,
        downloadFileName: `hireview-recording-${rec._id}.webm`,
      });
    }
  }

  return {
    storageConfigured,
    recording: {
      id: rec._id,
      attemptId: rec.attemptId,
      interviewId: rec.interviewId,
      status: rec.status,
      mimeType: rec.mimeType,
      totalChunks: rec.totalChunks || 0,
      uploadedChunks: rec.uploadedChunks || 0,
      durationSeconds: rec.durationSeconds,
      totalSizeBytes: rec.totalSizeBytes || 0,
      startedAt: rec.startedAt,
      completedAt: rec.completedAt,
      playable: Boolean(playbackUrl),
      downloadable: Boolean(downloadUrl),
      playbackUrl,
      downloadUrl,
    },
  };
}

module.exports = {
  buildRecordingStoragePathPrefix,
  buildChunkStoragePath,
  mimeTypeToExtension,
  resolveAttemptAndVerifyAccess,
  startOrResumeRecording,
  getRecordingById,
  getRecordingByAttempt,
  updateRecordingStatus,
  authorizeChunkUpload,
  completeChunkUpload,
  getEnrichedRecordingForUser,
};

