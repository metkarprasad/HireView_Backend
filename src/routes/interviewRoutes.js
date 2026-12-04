const {
  startInterview,
  submitAnswer,
  completeInterview,
  getHistory,
  getInterviewDetails,
  getAnalytics,
} = require('../src/controllers/interviewController');
const express = require("express")
const {
  cancelInterview,
  rescheduleInterview,
  submitReview,
  getReview,
  saveNote,
  getNote,
  saveCode,
  getCodeSubmissions,
  getEvents,
  getTranscript,
} = require('../src/controllers/interviewManagementController');
const {
  startRecording,
  getRecordingByAttempt,
} = require('../src/controllers/recordingController');

const { protect } = require('../src/middleware/auth');

const router = express.Router();
router.use(protect);

// Interview lifecycle endpoints
router.post('/start', startInterview);
router.post('/submit', submitAnswer);
router.post('/:id/complete', completeInterview);
router.get('/history', getHistory);
router.get('/analytics/dashboard', getAnalytics);
router.get('/:id', getInterviewDetails);

// Recording lifecycle endpoints for an interview
router.post('/:id/recording/start', startRecording);
router.get('/:id/recording', getRecordingByAttempt);

// Management endpoints
router.put('/:id/cancel', cancelInterview);
router.put('/:id/reschedule', rescheduleInterview);
router.post('/:id/review', submitReview);
router.get('/:id/review', getReview);
router.post('/:id/note', saveNote);
router.get('/:id/note', getNote);
router.post('/:id/code', saveCode);
router.get('/:id/code', getCodeSubmissions);
router.get('/:id/events', getEvents);
router.get('/:id/transcript', getTranscript);

module.exports = router;
