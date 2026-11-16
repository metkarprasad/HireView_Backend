/**
 * test_recording_phase3_backend.js
 * Automated integration test suite for Phase 3 Chunk Upload Backend APIs,
 * Idempotency, Ownership Authorization, and Atomic Recording Counters.
 */

const mongoose = require('mongoose');
const dotenv = require('dotenv');
dotenv.config();

const User = require('./models/User');
const Interview = require('./models/Interview');
const InterviewAttempt = require('./models/InterviewAttempt');
const InterviewRecording = require('./models/InterviewRecording');
const InterviewRecordingChunk = require('./models/InterviewRecordingChunk');
const recordingService = require('./services/recordingService');
const { RECORDING_STATUS } = require('./constants/recordingConstants');

const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/hireview_test';

async function runPhase3Tests() {
  console.log('================================================================');
  console.log('🚀 RUNNING PHASE 3 CHUNK UPLOAD & BACKEND LIFECYCLE TEST SUITE');
  console.log('================================================================\n');

  try {
    await mongoose.connect(MONGO_URI);
    console.log('✅ Connected to MongoDB\n');

    // Setup Test Users
    const candidateA = new mongoose.Types.ObjectId();
    const candidateB = new mongoose.Types.ObjectId();

    // Setup Test Interview & Attempt
    const interview = await Interview.create({
      userId: candidateA,
      interviewType: 'Technical',
      technology: 'Node.js',
      difficulty: 'Senior',
      status: 'started',
      questions: [{ questionText: 'Explain distributed consensus algorithms.' }],
    });

    const attempt = await InterviewAttempt.create({
      interviewId: interview._id,
      userId: candidateA,
      status: 'started',
      startedAt: new Date(),
    });

    // Start Recording Session
    const startRes = await recordingService.startOrResumeRecording({
      attemptOrInterviewId: attempt._id.toString(),
      userId: candidateA.toString(),
      mimeType: 'video/webm;codecs=vp9,opus',
    });
    const recording = startRes.recording;
    const recordingId = recording._id.toString();

    console.log(`[SETUP] Active recording session: ${recordingId}`);

    // --- TEST A: Deterministic Chunk Storage Path Generation ---
    console.log('\n--- TEST A: Deterministic Storage Path Generation ---');
    const path0 = recordingService.buildChunkStoragePath({
      userId: candidateA.toString(),
      attemptId: attempt._id.toString(),
      recordingId,
      chunkIndex: 0,
      mimeType: 'video/webm',
    });
    const path25 = recordingService.buildChunkStoragePath({
      userId: candidateA.toString(),
      attemptId: attempt._id.toString(),
      recordingId,
      chunkIndex: 25,
      mimeType: 'video/mp4',
    });

    console.assert(
      path0 === `users/${candidateA}/attempts/${attempt._id}/recordings/${recordingId}/chunks/chunk-000000.webm`,
      'Test A.1 Failed: Path 0 format mismatch'
    );
    console.assert(
      path25 === `users/${candidateA}/attempts/${attempt._id}/recordings/${recordingId}/chunks/chunk-000025.mp4`,
      'Test A.2 Failed: Path 25 format mismatch'
    );
    console.log(`✅ TEST A PASSED: Deterministic paths generated: \n   ${path0}\n   ${path25}`);

    // --- TEST B: Authorize Chunk Upload (First Call) ---
    console.log('\n--- TEST B: Authorize Chunk Upload (First Call) ---');
    const authRes0 = await recordingService.authorizeChunkUpload({
      recordingId,
      chunkIndex: 0,
      userId: candidateA.toString(),
      sizeBytes: 524288, // 512 KB
      mimeType: 'video/webm',
    });

    console.assert(authRes0.status === 'AUTHORIZED', 'Test B.1 Failed');
    console.assert(authRes0.alreadyUploaded === false, 'Test B.2 Failed');
    console.assert(!!authRes0.uploadUrl, 'Test B.3 Failed: Missing uploadUrl');
    console.assert(authRes0.chunkIndex === 0, 'Test B.4 Failed');

    const chunkInDb = await InterviewRecordingChunk.findOne({ recordingId, chunkIndex: 0 });
    console.assert(chunkInDb !== null, 'Test B.5 Failed: Chunk record not created in DB');
    console.assert(chunkInDb.status === 'UPLOADING', 'Test B.6 Failed');
    console.log('✅ TEST B PASSED: Chunk #0 authorization generated with status UPLOADING');

    // --- TEST C: Idempotent Chunk Authorization ---
    console.log('\n--- TEST C: Idempotent Chunk Authorization ---');
    const authRes0Retry = await recordingService.authorizeChunkUpload({
      recordingId,
      chunkIndex: 0,
      userId: candidateA.toString(),
      sizeBytes: 524288,
      mimeType: 'video/webm',
    });

    console.assert(authRes0Retry.status === 'AUTHORIZED', 'Test C.1 Failed');
    const chunkCount0 = await InterviewRecordingChunk.countDocuments({ recordingId, chunkIndex: 0 });
    console.assert(chunkCount0 === 1, `Test C.2 Failed: Expected 1 chunk record, got ${chunkCount0}`);
    console.log('✅ TEST C PASSED: Idempotent authorization verified. Exactly 1 chunk record exists.');

    // --- TEST D: Security & Ownership Protection ---
    console.log('\n--- TEST D: Security & Ownership Verification ---');
    const unauthorizedAuth = await recordingService.authorizeChunkUpload({
      recordingId,
      chunkIndex: 1,
      userId: candidateB.toString(), // Candidate B trying to upload into Candidate A's recording
      sizeBytes: 500000,
    });
    console.assert(unauthorizedAuth.error === 'FORBIDDEN', 'Test D.1 Failed: Cross-user authorization should be FORBIDDEN');

    const unauthorizedComplete = await recordingService.completeChunkUpload({
      recordingId,
      chunkIndex: 0,
      userId: candidateB.toString(),
    });
    console.assert(unauthorizedComplete.error === 'FORBIDDEN', 'Test D.2 Failed: Cross-user completion should be FORBIDDEN');
    console.log('✅ TEST D PASSED: Unauthorized cross-user access strictly blocked with FORBIDDEN');

    // --- TEST E: Chunk Completion & Atomic Counters ---
    console.log('\n--- TEST E: Chunk Completion & Atomic Counter Updates ---');
    const completeRes0 = await recordingService.completeChunkUpload({
      recordingId,
      chunkIndex: 0,
      userId: candidateA.toString(),
      sizeBytes: 524288,
    });

    console.assert(completeRes0.success === true, 'Test E.1 Failed');
    console.assert(completeRes0.status === 'UPLOADED', 'Test E.2 Failed');

    const updatedChunk = await InterviewRecordingChunk.findOne({ recordingId, chunkIndex: 0 });
    console.assert(updatedChunk.status === 'UPLOADED', 'Test E.3 Failed');
    console.assert(updatedChunk.uploadedAt !== null, 'Test E.4 Failed');

    const updatedRecording = await InterviewRecording.findById(recordingId);
    console.assert(updatedRecording.uploadedChunks === 1, `Test E.5 Failed: Expected 1, got ${updatedRecording.uploadedChunks}`);
    console.assert(updatedRecording.totalSizeBytes === 524288, `Test E.6 Failed: Expected 524288, got ${updatedRecording.totalSizeBytes}`);
    console.assert(updatedRecording.totalChunks === 1, `Test E.7 Failed: Expected 1, got ${updatedRecording.totalChunks}`);
    console.log('✅ TEST E PASSED: Chunk completed and recording uploadedChunks/totalSizeBytes atomically updated');

    // --- TEST F: Idempotent Chunk Completion ---
    console.log('\n--- TEST F: Idempotent Chunk Completion ---');
    const duplicateComplete = await recordingService.completeChunkUpload({
      recordingId,
      chunkIndex: 0,
      userId: candidateA.toString(),
      sizeBytes: 524288,
    });

    console.assert(duplicateComplete.success === true, 'Test F.1 Failed');
    const recheckedRecording = await InterviewRecording.findById(recordingId);
    console.assert(
      recheckedRecording.uploadedChunks === 1,
      `Test F.2 Failed: uploadedChunks should remain 1, got ${recheckedRecording.uploadedChunks}`
    );
    console.assert(
      recheckedRecording.totalSizeBytes === 524288,
      `Test F.3 Failed: totalSizeBytes should remain 524288, got ${recheckedRecording.totalSizeBytes}`
    );
    console.log('✅ TEST F PASSED: Idempotent completion prevents duplicate counter increments');

    // --- TEST G: Authorize Upload for Already-Uploaded Chunk ---
    console.log('\n--- TEST G: Authorize Upload for Already-Uploaded Chunk ---');
    const alreadyUploadedAuth = await recordingService.authorizeChunkUpload({
      recordingId,
      chunkIndex: 0,
      userId: candidateA.toString(),
    });
    console.assert(alreadyUploadedAuth.alreadyUploaded === true, 'Test G.1 Failed');
    console.assert(alreadyUploadedAuth.status === 'UPLOADED', 'Test G.2 Failed');
    console.log('✅ TEST G PASSED: System returns alreadyUploaded: true without issuing duplicate upload instructions');

    // --- TEST H: Sequential Multi-Chunk Upload Lifecycle ---
    console.log('\n--- TEST H: Multi-Chunk Upload Flow (Chunks #1 & #2) ---');
    await recordingService.authorizeChunkUpload({ recordingId, chunkIndex: 1, userId: candidateA.toString(), sizeBytes: 600000 });
    await recordingService.completeChunkUpload({ recordingId, chunkIndex: 1, userId: candidateA.toString(), sizeBytes: 600000 });

    await recordingService.authorizeChunkUpload({ recordingId, chunkIndex: 2, userId: candidateA.toString(), sizeBytes: 650000 });
    await recordingService.completeChunkUpload({ recordingId, chunkIndex: 2, userId: candidateA.toString(), sizeBytes: 650000 });

    const finalRec = await InterviewRecording.findById(recordingId);
    console.assert(finalRec.uploadedChunks === 3, `Test H.1 Failed: Expected 3, got ${finalRec.uploadedChunks}`);
    console.assert(finalRec.totalSizeBytes === 524288 + 600000 + 650000, `Test H.2 Failed: Total bytes mismatch`);
    console.assert(finalRec.totalChunks === 3, `Test H.3 Failed: Expected 3 totalChunks`);
    console.log(`✅ TEST H PASSED: Multi-chunk flow finalized (3 chunks, ${finalRec.totalSizeBytes} bytes)`);

    // Clean up test data
    await InterviewRecordingChunk.deleteMany({ recordingId });
    await InterviewRecording.deleteOne({ _id: recordingId });
    await InterviewAttempt.deleteOne({ _id: attempt._id });
    await Interview.deleteOne({ _id: interview._id });

    console.log('\n================================================================');
    console.log('🎉 ALL PHASE 3 BACKEND INTEGRATION TESTS PASSED!');
    console.log('================================================================');
  } catch (error) {
    console.error('❌ PHASE 3 BACKEND TEST SUITE FAILED:', error);
    process.exit(1);
  } finally {
    await mongoose.disconnect();
  }
}

runPhase3Tests();
