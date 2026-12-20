const express = require('express');
const { protect } = require('../middleware/auth');
const {
  scheduleLiveInterview,
  getLiveInterviews,
  getLiveInterviewAnalytics,
  getLiveInterviewById,
  getLiveInterviewReport,
  updateLiveInterview,
  sendInvitations,
  addAndInviteParticipant,
  cancelLiveInterview,
  endLiveInterview,
  downloadInterviewIcs,
  validateMeetingAccess,
  downloadMeetingIcsByToken,
  getIceServers,
} = require('../controllers/liveInterviewController');

const router = express.Router();

// Public / token-validated meeting access & ICE configuration endpoints
router.get('/ice-servers', getIceServers);
router.get('/meeting/:meetingId/access', validateMeetingAccess);
router.get('/meeting/:meetingId/ics', downloadMeetingIcsByToken);

// Authenticated scheduling & management endpoints
router.use(protect);
router.get('/', getLiveInterviews);
router.get('/analytics', getLiveInterviewAnalytics);
router.post('/schedule', scheduleLiveInterview);
router.get('/:id/report', getLiveInterviewReport);
router.get('/:id', getLiveInterviewById);
router.put('/:id', updateLiveInterview);
router.post('/:id/send-invitations', sendInvitations);
router.post('/:id/participants', addAndInviteParticipant);
router.put('/:id/cancel', cancelLiveInterview);
router.put('/:id/end', endLiveInterview);
router.get('/:id/ics', downloadInterviewIcs);

module.exports = router;
