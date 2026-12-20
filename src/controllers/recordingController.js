/**
 * controllers/recordingController.js
 * REST Controller for Interview Recording Lifecycle & Metadata Endpoints.
 */

const mongoose = require('mongoose');
const recordingService = require('../services/recordingService');
const InterviewRecording = require('../models/InterviewRecording');
const InterviewRecordingChunk = require('../models/InterviewRecordingChunk');
const LiveInterview = require('../models/LiveInterview');
const Interview = require('../models/Interview');
const {
  createSignedPlaybackUrl,
  isSupabaseConfigured,
} = require('../services/supabaseStorageService');

/**
 * Format recording document to safe client-facing metadata.
 * Strips internal details or sensitive fields while providing all necessary recording info.
 */
function formatRecordingResponse(recording) {
  if (!recording) return null;
  return {
    id: recording._id || recording.id,
    attemptId: recording.attemptId,
    interviewId: recording.interviewId,
    status: recording.status,
    mimeType: recording.mimeType,
    bucketName: recording.bucketName,
    storagePathPrefix: recording.storagePathPrefix,
    totalChunks: recording.totalChunks || 0,
    uploadedChunks: recording.uploadedChunks || 0,
    durationSeconds: recording.durationSeconds,
    totalSizeBytes: recording.totalSizeBytes || 0,
    startedAt: recording.startedAt,
    completedAt: recording.completedAt,
    errorMessage: recording.errorMessage,
    createdAt: recording.createdAt,
    updatedAt: recording.updatedAt,
  };
}

/**
 * Helper to map service error codes to HTTP status codes.
 */
function mapErrorToStatusCode(errorCode) {
  switch (errorCode) {
    case 'BAD_REQUEST':
      return 400;
    case 'UNAUTHORIZED':
      return 401;
    case 'FORBIDDEN':
      return 403;
    case 'NOT_FOUND':
      return 404;
    case 'CONFLICT':
      return 409;
    default:
      return 500;
  }
}

// @desc    Start or resume an interview recording session (Idempotent)
// @route   POST /api/recordings/attempts/:attemptId/start
// @route   POST /api/interviews/:id/recording/start
// @access  Private
exports.startRecording = async (req, res, next) => {
  const attemptOrInterviewId = req.params.attemptId || req.params.id;
  const { mimeType, metadata } = req.body;

  try {
    const result = await recordingService.startOrResumeRecording({
      attemptOrInterviewId,
      userId: req.user.id,
      mimeType,
      metadata,
    });

    if (result.error) {
      return res.status(mapErrorToStatusCode(result.error)).json({
        success: false,
        message: result.message,
      });
    }

    const statusCode = result.reused ? 200 : 201;

    return res.status(statusCode).json({
      success: true,
      reused: result.reused,
      message: result.reused
        ? 'Active recording session resumed successfully'
        : 'Recording session started successfully',
      recording: formatRecordingResponse(result.recording),
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Get recording status and metadata by recording ID
// @route   GET /api/recordings/:recordingId
// @access  Private
exports.getRecordingById = async (req, res, next) => {
  const { recordingId } = req.params;

  try {
    const result = await recordingService.getRecordingById({
      recordingId,
      userId: req.user.id,
    });

    if (result.error) {
      return res.status(mapErrorToStatusCode(result.error)).json({
        success: false,
        message: result.message,
      });
    }

    return res.status(200).json({
      success: true,
      recording: formatRecordingResponse(result.recording),
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Get recording metadata by Interview Attempt ID (Recovery / Refresh)
// @route   GET /api/recordings/attempts/:attemptId
// @route   GET /api/interviews/:id/recording
// @access  Private
exports.getRecordingByAttempt = async (req, res, next) => {
  const attemptOrInterviewId = req.params.attemptId || req.params.id;

  try {
    const result = await recordingService.getRecordingByAttempt({
      attemptOrInterviewId,
      userId: req.user.id,
    });

    if (result.error) {
      return res.status(mapErrorToStatusCode(result.error)).json({
        success: false,
        message: result.message,
      });
    }

    return res.status(200).json({
      success: true,
      recording: formatRecordingResponse(result.recording),
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Update recording lifecycle status according to the state machine
// @route   PATCH /api/recordings/:recordingId/status
// @access  Private
exports.updateRecordingStatus = async (req, res, next) => {
  const { recordingId } = req.params;
  const {
    status,
    errorMessage,
    durationSeconds,
    totalSizeBytes,
    uploadedChunks,
    totalChunks,
  } = req.body;

  if (!status) {
    return res.status(400).json({
      success: false,
      message: 'New status is required',
    });
  }

  try {
    const result = await recordingService.updateRecordingStatus({
      recordingId,
      userId: req.user.id,
      newStatus: status,
      errorMessage,
      durationSeconds,
      totalSizeBytes,
      uploadedChunks,
      totalChunks,
    });

    if (result.error) {
      return res.status(mapErrorToStatusCode(result.error)).json({
        success: false,
        message: result.message,
      });
    }

    return res.status(200).json({
      success: true,
      message: `Recording status updated to ${status}`,
      recording: formatRecordingResponse(result.recording),
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Request upload authorization & signed upload credentials for a chunk
// @route   POST /api/recordings/:recordingId/chunks/:chunkIndex/upload-authorize
// @access  Private
exports.authorizeChunkUpload = async (req, res, next) => {
  const { recordingId, chunkIndex } = req.params;
  const { sizeBytes, mimeType } = req.body;

  try {
    const result = await recordingService.authorizeChunkUpload({
      recordingId,
      chunkIndex,
      userId: req.user.id,
      sizeBytes,
      mimeType,
    });

    if (result.error) {
      return res.status(mapErrorToStatusCode(result.error)).json({
        success: false,
        message: result.message,
      });
    }

    return res.status(200).json({
      success: true,
      ...result,
    });
  } catch (err) {
    next(err);
  }
};

// @desc    List all accessible interview recordings for the authenticated user
// @route   GET /api/recordings
// @access  Private
exports.listUserRecordings = async (req, res, next) => {
  try {
    const userId = req.user.id;
    const userEmail = String(req.user.email || '').toLowerCase();

    // Find recordings owned by this user
    const recordings = await InterviewRecording.find({ userId })
      .sort({ startedAt: -1, createdAt: -1 })
      .lean();

    if (recordings.length === 0) {
      return res.status(200).json({
        success: true,
        storageConfigured: isSupabaseConfigured(),
        count: 0,
        recordings: [],
      });
    }

    const interviewIds = recordings.map((r) => r.interviewId).filter(Boolean);
    const [aiInterviews, liveInterviews, chunks] = await Promise.all([
      Interview.find({ _id: { $in: interviewIds }, userId })
        .select('interviewType technology difficulty scheduledAt startedAt duration status resumeData.fileName')
        .lean(),
      LiveInterview.find({
        $or: [
          { _id: { $in: interviewIds } },
          { createdBy: userId },
          { 'host.userId': userId },
          ...(userEmail ? [{ 'host.email': userEmail }] : []),
        ],
      })
        .select('title meetingId interviewType candidate host scheduledAt duration status')
        .lean(),
      InterviewRecordingChunk.find({
        recordingId: { $in: recordings.map((r) => r._id) },
        status: 'UPLOADED',
      })
        .sort({ chunkIndex: 1 })
        .lean(),
    ]);

    const aiMap = new Map(aiInterviews.map((i) => [String(i._id), i]));
    const liveMapById = new Map(liveInterviews.map((i) => [String(i._id), i]));
    const liveMapByMeeting = new Map(liveInterviews.map((i) => [String(i.meetingId), i]));

    const firstChunkByRecording = new Map();
    for (const chunk of chunks) {
      const key = String(chunk.recordingId);
      if (!firstChunkByRecording.has(key)) {
        firstChunkByRecording.set(key, chunk);
      }
    }

    const storageReady = isSupabaseConfigured();

    const formatted = await Promise.all(
      recordings.map(async (rec) => {
        const live =
          liveMapById.get(String(rec.interviewId)) ||
          (rec.metadata?.meetingId ? liveMapByMeeting.get(String(rec.metadata.meetingId)) : null);
        const ai = aiMap.get(String(rec.interviewId));
        const firstChunk = firstChunkByRecording.get(String(rec._id));

        let playbackUrl = null;
        let downloadUrl = null;
        const canDownload = Boolean(storageReady && firstChunk && rec.userId.toString() === userId.toString());

        if (storageReady && firstChunk) {
          playbackUrl = await createSignedPlaybackUrl({
            bucketName: firstChunk.bucketName || rec.bucketName,
            storagePath: firstChunk.storagePath,
          });
          if (canDownload) {
            downloadUrl = await createSignedPlaybackUrl({
              bucketName: firstChunk.bucketName || rec.bucketName,
              storagePath: firstChunk.storagePath,
              downloadFileName: `hireview-recording-${rec._id}.webm`,
            });
          }
        }

        const rawAiType = ai?.interviewType || rec.metadata?.interviewType || null;
        const interviewCategory = live
          ? 'live'
          : rawAiType === 'Resume'
          ? 'resume'
          : 'ai';

        const title =
          live?.title ||
          rec.metadata?.title ||
          (interviewCategory === 'resume'
            ? ai?.resumeData?.fileName
              ? `Resume Interview (${ai.resumeData.fileName})`
              : 'Resume-Based AI Interview'
            : ai
            ? `${ai.technology || ai.interviewType} AI Interview`
            : 'Interview Recording');

        return {
          ...formatRecordingResponse(rec),
          title,
          interviewKind: live ? 'one-on-one' : 'ai',
          interviewCategory,
          aiInterviewType: rawAiType,
          technology: ai?.technology || null,
          difficulty: ai?.difficulty || null,
          resumeFileName: ai?.resumeData?.fileName || null,
          meetingId: live?.meetingId || rec.metadata?.meetingId || null,
          candidateName: live?.candidate?.name || req.user.username,
          candidateEmail: live?.candidate?.email || req.user.email,
          interviewerName: live?.host?.name || (ai ? 'AI Interviewer' : req.user.username),
          scheduledAt: live?.scheduledAt || ai?.scheduledAt || rec.startedAt,
          playable: Boolean(playbackUrl),
          downloadable: Boolean(downloadUrl),
          playbackUrl,
          downloadUrl,
        };
      })
    );

    return res.status(200).json({
      success: true,
      storageConfigured: storageReady,
      count: formatted.length,
      recordings: formatted,
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Confirm successful direct upload of a chunk and update recording counters
// @route   POST /api/recordings/:recordingId/chunks/:chunkIndex/complete
// @access  Private
exports.completeChunkUpload = async (req, res, next) => {
  const { recordingId, chunkIndex } = req.params;
  const { sizeBytes } = req.body;

  try {
    const result = await recordingService.completeChunkUpload({
      recordingId,
      chunkIndex,
      userId: req.user.id,
      sizeBytes,
    });

    if (result.error) {
      return res.status(mapErrorToStatusCode(result.error)).json({
        success: false,
        message: result.message,
      });
    }

    return res.status(200).json({
      success: true,
      ...result,
    });
  } catch (err) {
    next(err);
  }
};

// @desc    List all accessible interview recordings for the authenticated user
// @route   GET /api/recordings
// @access  Private
exports.listUserRecordings = async (req, res, next) => {
  try {
    const userId = req.user.id;
    const userEmail = String(req.user.email || '').toLowerCase();

    // Find recordings owned by this user
    const recordings = await InterviewRecording.find({ userId })
      .sort({ startedAt: -1, createdAt: -1 })
      .lean();

    if (recordings.length === 0) {
      return res.status(200).json({
        success: true,
        storageConfigured: isSupabaseConfigured(),
        count: 0,
        recordings: [],
      });
    }

    const interviewIds = recordings.map((r) => r.interviewId).filter(Boolean);
    const [aiInterviews, liveInterviews, chunks] = await Promise.all([
      Interview.find({ _id: { $in: interviewIds }, userId })
        .select('interviewType technology difficulty scheduledAt startedAt duration status resumeData.fileName')
        .lean(),
      LiveInterview.find({
        $or: [
          { _id: { $in: interviewIds } },
          { createdBy: userId },
          { 'host.userId': userId },
          ...(userEmail ? [{ 'host.email': userEmail }] : []),
        ],
      })
        .select('title meetingId interviewType candidate host scheduledAt duration status')
        .lean(),
      InterviewRecordingChunk.find({
        recordingId: { $in: recordings.map((r) => r._id) },
        status: 'UPLOADED',
      })
        .sort({ chunkIndex: 1 })
        .lean(),
    ]);

    const aiMap = new Map(aiInterviews.map((i) => [String(i._id), i]));
    const liveMapById = new Map(liveInterviews.map((i) => [String(i._id), i]));
    const liveMapByMeeting = new Map(liveInterviews.map((i) => [String(i.meetingId), i]));

    const firstChunkByRecording = new Map();
    for (const chunk of chunks) {
      const key = String(chunk.recordingId);
      if (!firstChunkByRecording.has(key)) {
        firstChunkByRecording.set(key, chunk);
      }
    }

    const storageReady = isSupabaseConfigured();

    const formatted = await Promise.all(
      recordings.map(async (rec) => {
        const live =
          liveMapById.get(String(rec.interviewId)) ||
          (rec.metadata?.meetingId ? liveMapByMeeting.get(String(rec.metadata.meetingId)) : null);
        const ai = aiMap.get(String(rec.interviewId));
        const firstChunk = firstChunkByRecording.get(String(rec._id));

        let playbackUrl = null;
        let downloadUrl = null;
        const canDownload = Boolean(storageReady && firstChunk && rec.userId.toString() === userId.toString());

        if (storageReady && firstChunk) {
          playbackUrl = await createSignedPlaybackUrl({
            bucketName: firstChunk.bucketName || rec.bucketName,
            storagePath: firstChunk.storagePath,
          });
          if (canDownload) {
            downloadUrl = await createSignedPlaybackUrl({
              bucketName: firstChunk.bucketName || rec.bucketName,
              storagePath: firstChunk.storagePath,
              downloadFileName: `hireview-recording-${rec._id}.webm`,
            });
          }
        }

        const rawAiType = ai?.interviewType || rec.metadata?.interviewType || null;
        const interviewCategory = live
          ? 'live'
          : rawAiType === 'Resume'
          ? 'resume'
          : 'ai';

        const title =
          live?.title ||
          rec.metadata?.title ||
          (interviewCategory === 'resume'
            ? ai?.resumeData?.fileName
              ? `Resume Interview (${ai.resumeData.fileName})`
              : 'Resume-Based AI Interview'
            : ai
            ? `${ai.technology || ai.interviewType} AI Interview`
            : 'Interview Recording');

        return {
          ...formatRecordingResponse(rec),
          title,
          interviewKind: live ? 'one-on-one' : 'ai',
          interviewCategory,
          aiInterviewType: rawAiType,
          technology: ai?.technology || null,
          difficulty: ai?.difficulty || null,
          resumeFileName: ai?.resumeData?.fileName || null,
          meetingId: live?.meetingId || rec.metadata?.meetingId || null,
          candidateName: live?.candidate?.name || req.user.username,
          candidateEmail: live?.candidate?.email || req.user.email,
          interviewerName: live?.host?.name || (ai ? 'AI Interviewer' : req.user.username),
          scheduledAt: live?.scheduledAt || ai?.scheduledAt || rec.startedAt,
          playable: Boolean(playbackUrl),
          downloadable: Boolean(downloadUrl),
          playbackUrl,
          downloadUrl,
        };
      })
    );

    return res.status(200).json({
      success: true,
      storageConfigured: storageReady,
      count: formatted.length,
      recordings: formatted,
    });
  } catch (err) {
    next(err);
  }
};
