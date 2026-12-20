const {
  startInterview,
  submitAnswer,
  completeInterview,
  getHistory,
  getInterviewDetails,
  getInterviewReport,
  getAnalytics,
  analyzeResumeUpload,
} = require('../controllers/interviewController');
const express = require("express");
const multer = require('multer');
const { MAX_RESUME_BYTES } = require('../services/resumeParserService');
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
} = require('../controllers/interviewManagementController');
const {
  startRecording,
  getRecordingByAttempt,
} = require('../controllers/recordingController');

const { protect } = require('../middleware/auth');

const router = express.Router();
router.use(protect);

const resumeUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_RESUME_BYTES },
});

const handleResumeUploadMiddleware = (req, res, next) => {
  resumeUpload.single('resume')(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({
        success: false,
        message: 'Resume file size exceeds the 5 MB limit.',
      });
    }
    return res.status(400).json({
      success: false,
      message: err.message || 'Invalid resume upload payload.',
    });
  });
};

// Interview lifecycle endpoints
router.post('/resume/analyze', handleResumeUploadMiddleware, analyzeResumeUpload);
router.post('/start', startInterview);
router.post('/submit', submitAnswer);
router.post('/:id/complete', completeInterview);
router.get('/history', getHistory);
router.get('/analytics/dashboard', getAnalytics);
router.get('/:id/report', getInterviewReport);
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
