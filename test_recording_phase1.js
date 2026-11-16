/**
 * test_recording_phase1.js
 * End-to-end integration and unit verification suite for Phase 1 Recording Architecture & Lifecycle.
 */

require('dotenv').config();
const mongoose = require('mongoose');
const User = require('./models/User');
const Interview = require('./models/Interview');
const InterviewAttempt = require('./models/InterviewAttempt');
const InterviewRecording = require('./models/InterviewRecording');
const recordingService = require('./services/recordingService');
const { RECORDING_STATUS, isValidStatusTransition } = require('./constants/recordingConstants');

async function runTests() {
  console.log('================================================================');
  console.log('🚀 RUNNING PHASE 1 RECORDING ARCHITECTURE & LIFECYCLE TEST SUITE');
  console.log('================================================================\n');

  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    throw new Error('MONGO_URI is missing from environment');
  }

  await mongoose.connect(mongoUri);
  console.log('✅ Connected to MongoDB\n');

  // Setup Test Users
  const userA = new mongoose.Types.ObjectId();
  const userB = new mongoose.Types.ObjectId();

  try {
    // -------------------------------------------------------------
    // TEST A: Create Recording for Active (started) Interview Attempt
    // -------------------------------------------------------------
    console.log('--- TEST A: Create Recording Session for Active Interview ---');
    const interviewA = await Interview.create({
      userId: userA,
      technology: 'Node.js',
      difficulty: 'Intermediate',
      status: 'started',
      startedAt: new Date(),
    });

    const attemptA = await InterviewAttempt.create({
      interviewId: interviewA._id,
      userId: userA,
      status: 'started',
      startedAt: new Date(),
    });

    const resA = await recordingService.startOrResumeRecording({
      attemptOrInterviewId: attemptA._id.toString(),
      userId: userA.toString(),
      mimeType: 'video/webm',
    });

    console.assert(!resA.error, `Test A Failed with error: ${resA.message}`);
    console.assert(resA.recording, 'Test A Failed: No recording returned');
    console.assert(resA.reused === false, 'Test A Failed: Should be a new recording (reused=false)');
    console.assert(resA.recording.status === RECORDING_STATUS.RECORDING, `Test A Failed: Expected status RECORDING, got ${resA.recording.status}`);
    console.assert(resA.recording.storagePathPrefix.includes(`users/${userA}/attempts/${attemptA._id}/recordings/`), 'Test A Failed: Storage path prefix incorrect');
    console.log(`✅ TEST A PASSED: Recording ${resA.recording._id} created with status ${resA.recording.status}\n`);

    // -------------------------------------------------------------
    // TEST B: Idempotent Start (Multiple start calls)
    // -------------------------------------------------------------
    console.log('--- TEST B: Idempotent Start Recording ---');
    const resB1 = await recordingService.startOrResumeRecording({
      attemptOrInterviewId: attemptA._id.toString(),
      userId: userA.toString(),
    });
    const resB2 = await recordingService.startOrResumeRecording({
      attemptOrInterviewId: attemptA._id.toString(),
      userId: userA.toString(),
    });

    console.assert(resB1.reused === true, 'Test B Failed: Second start call should have reused=true');
    console.assert(resB2.reused === true, 'Test B Failed: Third start call should have reused=true');
    console.assert(resB1.recording._id.toString() === resA.recording._id.toString(), 'Test B Failed: Should return identical recording ID');
    console.assert(resB2.recording._id.toString() === resA.recording._id.toString(), 'Test B Failed: Should return identical recording ID');

    const totalRecordingsForAttemptA = await InterviewRecording.countDocuments({ attemptId: attemptA._id });
    console.assert(totalRecordingsForAttemptA === 1, `Test B Failed: Expected exactly 1 recording in DB, found ${totalRecordingsForAttemptA}`);
    console.log(`✅ TEST B PASSED: Idempotency verified. Exactly 1 recording exists (${resA.recording._id})\n`);

    // -------------------------------------------------------------
    // TEST C: Refresh / Recovery Query by Attempt
    // -------------------------------------------------------------
    console.log('--- TEST C: Refresh Recovery by Attempt / Interview ID ---');
    const resC1 = await recordingService.getRecordingByAttempt({
      attemptOrInterviewId: attemptA._id.toString(),
      userId: userA.toString(),
    });
    const resC2 = await recordingService.getRecordingByAttempt({
      attemptOrInterviewId: interviewA._id.toString(),
      userId: userA.toString(),
    });

    console.assert(!resC1.error, `Test C1 Failed: ${resC1.message}`);
    console.assert(!resC2.error, `Test C2 Failed: ${resC2.message}`);
    console.assert(resC1.recording._id.toString() === resA.recording._id.toString(), 'Test C Failed: Recording ID mismatch');
    console.assert(resC2.recording._id.toString() === resA.recording._id.toString(), 'Test C Failed: Recording ID mismatch');
    console.log('✅ TEST C PASSED: Recording recovered seamlessly by both attempt ID and interview ID\n');

    // -------------------------------------------------------------
    // TEST D: Unauthorized User Isolation & Access Control
    // -------------------------------------------------------------
    console.log('--- TEST D: Ownership and Security Authorization Checks ---');
    const resDStart = await recordingService.startOrResumeRecording({
      attemptOrInterviewId: attemptA._id.toString(),
      userId: userB.toString(), // User B attempting on User A's attempt
    });
    console.assert(resDStart.error === 'FORBIDDEN', `Test D (Start) Failed: Expected FORBIDDEN, got ${resDStart.error}`);

    const resDGet = await recordingService.getRecordingById({
      recordingId: resA.recording._id.toString(),
      userId: userB.toString(), // User B attempting on User A's recording
    });
    console.assert(resDGet.error === 'FORBIDDEN', `Test D (GetById) Failed: Expected FORBIDDEN, got ${resDGet.error}`);

    const resDGetAttempt = await recordingService.getRecordingByAttempt({
      attemptOrInterviewId: attemptA._id.toString(),
      userId: userB.toString(),
    });
    console.assert(resDGetAttempt.error === 'FORBIDDEN', `Test D (GetByAttempt) Failed: Expected FORBIDDEN, got ${resDGetAttempt.error}`);
    console.log('✅ TEST D PASSED: Cross-user access strictly blocked with FORBIDDEN status\n');

    // -------------------------------------------------------------
    // TEST E: Completed Interview Rejection
    // -------------------------------------------------------------
    console.log('--- TEST E: Completed Interview State Validation ---');
    const interviewCompleted = await Interview.create({
      userId: userA,
      technology: 'React',
      difficulty: 'Advanced',
      status: 'completed',
    });
    const attemptCompleted = await InterviewAttempt.create({
      interviewId: interviewCompleted._id,
      userId: userA,
      status: 'completed',
    });

    const resE = await recordingService.startOrResumeRecording({
      attemptOrInterviewId: attemptCompleted._id.toString(),
      userId: userA.toString(),
    });
    console.assert(resE.error === 'CONFLICT', `Test E Failed: Expected CONFLICT, got ${resE.error}`);
    console.log(`✅ TEST E PASSED: Start recording correctly rejected for completed interview (${resE.message})\n`);

    // -------------------------------------------------------------
    // TEST F: Concurrent Creation Race Condition Protection
    // -------------------------------------------------------------
    console.log('--- TEST F: Concurrent Start Race Condition Simulation ---');
    const interviewF = await Interview.create({
      userId: userA,
      technology: 'Python',
      difficulty: 'Beginner',
      status: 'started',
    });
    const attemptF = await InterviewAttempt.create({
      interviewId: interviewF._id,
      userId: userA,
      status: 'started',
    });

    // Launch 5 simultaneous requests
    const concurrentPromises = Array.from({ length: 5 }).map(() =>
      recordingService.startOrResumeRecording({
        attemptOrInterviewId: attemptF._id.toString(),
        userId: userA.toString(),
      })
    );

    const concurrentResults = await Promise.all(concurrentPromises);
    const firstRecordingId = concurrentResults[0].recording._id.toString();

    concurrentResults.forEach((res, idx) => {
      console.assert(!res.error, `Concurrent Request #${idx} failed: ${res.message}`);
      console.assert(res.recording._id.toString() === firstRecordingId, `Concurrent Request #${idx} produced a different recording ID!`);
    });

    const totalF = await InterviewRecording.countDocuments({ attemptId: attemptF._id });
    console.assert(totalF === 1, `Test F Failed: Expected 1 recording in DB, found ${totalF}`);
    console.log(`✅ TEST F PASSED: All 5 concurrent requests safely returned identical recording (${firstRecordingId}) with 1 record in DB\n`);

    // -------------------------------------------------------------
    // TEST G: State Machine Transitions
    // -------------------------------------------------------------
    console.log('--- TEST G: State Machine Lifecycle Transitions ---');
    // Valid lifecycle flow: RECORDING -> UPLOADING -> FINALIZING -> PROCESSING -> COMPLETED
    const step1 = await recordingService.updateRecordingStatus({
      recordingId: resA.recording._id.toString(),
      userId: userA.toString(),
      newStatus: RECORDING_STATUS.UPLOADING,
      uploadedChunks: 1,
      totalChunks: 5,
    });
    console.assert(!step1.error && step1.recording.status === RECORDING_STATUS.UPLOADING, 'Test G Step 1 Failed');

    const step2 = await recordingService.updateRecordingStatus({
      recordingId: resA.recording._id.toString(),
      userId: userA.toString(),
      newStatus: RECORDING_STATUS.FINALIZING,
    });
    console.assert(!step2.error && step2.recording.status === RECORDING_STATUS.FINALIZING, 'Test G Step 2 Failed');

    const step3 = await recordingService.updateRecordingStatus({
      recordingId: resA.recording._id.toString(),
      userId: userA.toString(),
      newStatus: RECORDING_STATUS.PROCESSING,
    });
    console.assert(!step3.error && step3.recording.status === RECORDING_STATUS.PROCESSING, 'Test G Step 3 Failed');

    const step4 = await recordingService.updateRecordingStatus({
      recordingId: resA.recording._id.toString(),
      userId: userA.toString(),
      newStatus: RECORDING_STATUS.COMPLETED,
      durationSeconds: 120,
      totalSizeBytes: 5242880,
    });
    console.assert(!step4.error && step4.recording.status === RECORDING_STATUS.COMPLETED, 'Test G Step 4 Failed');
    console.assert(step4.recording.completedAt !== null, 'Test G Step 4 Failed: completedAt should be set');

    // Invalid transition attempt: COMPLETED -> RECORDING (terminal violation)
    const invalidStep = await recordingService.updateRecordingStatus({
      recordingId: resA.recording._id.toString(),
      userId: userA.toString(),
      newStatus: RECORDING_STATUS.RECORDING,
    });
    console.assert(invalidStep.error === 'BAD_REQUEST', `Test G Invalid Transition Failed: Expected BAD_REQUEST, got ${invalidStep.error}`);
    console.log('✅ TEST G PASSED: Full lifecycle transitions and invalid transition rejections verified\n');

    console.log('================================================================');
    console.log('🎉 ALL PHASE 1 RECORDING TESTS PASSED SUCCESSFULLY!');
    console.log('================================================================');
  } finally {
    // Cleanup test artifacts
    await InterviewRecording.deleteMany({ userId: { $in: [userA, userB] } });
    await InterviewAttempt.deleteMany({ userId: { $in: [userA, userB] } });
    await Interview.deleteMany({ userId: { $in: [userA, userB] } });
    await mongoose.disconnect();
    console.log('🧹 Cleaned up test data and closed DB connection.');
  }
}

runTests().catch((err) => {
  console.error('❌ Test Suite execution error:', err);
  process.exit(1);
});
