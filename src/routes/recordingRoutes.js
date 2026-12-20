/**
 * routes/recordingRoutes.js
 * Express router for Interview Video Recording endpoints.
 */

const express = require('express');
const {
  listUserRecordings,
  startRecording,
  getRecordingById,
  getRecordingByAttempt,
  updateRecordingStatus,
  authorizeChunkUpload,
  completeChunkUpload,
} = require('../controllers/recordingController');
const { protect } = require('../middleware/auth');

const router = express.Router();

// Apply authentication middleware to all recording routes
router.use(protect);

// List recordings accessible to authenticated user
router.get('/', listUserRecordings);

// Recording lifecycle & attempt routes
router.post('/attempts/:attemptId/start', startRecording);
router.get('/attempts/:attemptId', getRecordingByAttempt);

// Direct recording resource routes
router.get('/:recordingId', getRecordingById);
router.patch('/:recordingId/status', updateRecordingStatus);

// Phase 3: Secure Chunk Direct Upload Routes
router.post('/:recordingId/chunks/:chunkIndex/upload-authorize', authorizeChunkUpload);
router.post('/:recordingId/chunks/:chunkIndex/complete', completeChunkUpload);

module.exports = router;
