const Interview = require('../models/Interview');
const InterviewAttempt = require('../models/InterviewAttempt');
const InterviewAnalytics = require('../models/InterviewAnalytics');
const InterviewTranscript = require('../models/InterviewTranscript');
const InterviewCodeSubmission = require('../models/InterviewCodeSubmission');
const InterviewReview = require('../models/InterviewReview');
const InterviewNote = require('../models/InterviewNote');
const InterviewEvent = require('../models/InterviewEvent');
const ResumeUpload = require('../models/ResumeUpload');
const recordingService = require('../services/recordingService');
const { extractResumeText } = require('../services/resumeParserService');
const { uploadBufferObject, isSupabaseConfigured } = require('../services/supabaseStorageService');
const { gatherPublicCompanySources } = require('../services/companyResearchService');
const { evaluateResumeProgression } = require('../services/interviewProgression');
const groqService = require('../services/groqService');
const emailService = require('../services/emailService');

const QUESTION_LIMIT = 5;

/**
 * Helper to finalize interview completion idempotently and persist attempt & analytics
 */
async function finalizeInterviewCompletion(interview, userId) {
  if (interview.status === 'completed' && interview.overallFeedback?.score !== undefined) {
    return interview.overallFeedback;
  }

  interview.status = 'completed';
  interview.endsAt = new Date();

  // Generate overall evaluation report (fall back cleanly if LLM fails so completion always persists)
  let overallReport;
  try {
    if (interview.interviewType === 'HR') {
      overallReport = await groqService.generateOverallHRReport(
        interview.difficulty,
        interview.questions
      );
    } else if (interview.interviewType === 'Resume') {
      overallReport = await groqService.generateResumeOverallReport(
        interview.difficulty,
        interview.questions,
        interview.resumeData?.parsedProfile || {}
      );
    } else {
      overallReport = await groqService.generateOverallReport(
        interview.technology || 'General',
        interview.difficulty,
        interview.questions
      );
    }
  } catch (reportErr) {
    console.warn('[INTERVIEW COMPLETE] Report generation failed, using fallback summary:', reportErr.message);
    const scored = (interview.questions || []).filter((q) => typeof q.feedback?.score === 'number');
    const avg = scored.length > 0
      ? Math.round(scored.reduce((sum, q) => sum + q.feedback.score, 0) / scored.length)
      : 0;
    overallReport = {
      score: avg,
      overallScore: avg,
      summary: 'Interview session completed.',
      strengths: ['Completed the interview session.'],
      weakAreas: [],
      studyTopics: [],
    };
  }

  interview.overallFeedback = overallReport;
  await interview.save();

  // Synchronize InterviewAttempt record
  const attempt = await InterviewAttempt.findOneAndUpdate(
    { interviewId: interview._id, userId: userId },
    {
      interviewId: interview._id,
      userId: userId,
      status: 'completed',
      endedAt: new Date(),
    },
    { upsert: true, new: true }
  );

  // Synchronize InterviewAnalytics record
  if (attempt) {
    await InterviewAnalytics.findOneAndUpdate(
      { attemptId: attempt._id },
      {
        attemptId: attempt._id,
        overallScore: overallReport.score || 0,
        technicalScore: interview.interviewType !== 'HR' ? (overallReport.score || 0) : undefined,
        communicationScore: overallReport.communication || undefined,
        strengths: overallReport.strengths || [],
        weaknesses: overallReport.weakAreas || [],
        improvementSuggestions: overallReport.studyTopics || [],
      },
      { upsert: true, new: true }
    );
  }

  return overallReport;
}

// @desc    Upload, parse, and analyze a candidate resume (PDF/DOCX)
// @route   POST /api/interviews/resume/analyze
// @access  Private
exports.analyzeResumeUpload = async (req, res, next) => {
  try {
    const { format, extractedText, safeFileName } = await extractResumeText(req.file);

    let storagePath = '';
    if (isSupabaseConfigured()) {
      const candidatePath = `users/${req.user.id}/resumes/${Date.now()}-${safeFileName}`;
      const uploaded = await uploadBufferObject({
        storagePath: candidatePath,
        buffer: req.file.buffer,
        contentType: req.file.mimetype,
      });
      if (uploaded) storagePath = uploaded;
    }

    const parsedProfile = await groqService.analyzeResumeContent(extractedText);

    if (Array.isArray(parsedProfile.roles) && parsedProfile.roles.length > 0) {
      try {
        const companySources = await gatherPublicCompanySources(parsedProfile.roles, extractedText);
        parsedProfile.companyResearch = await groqService.summarizeCompanyResearch(companySources);
      } catch (researchErr) {
        console.warn('Company research skipped:', researchErr.message);
        parsedProfile.companyResearch = [];
      }
    }

    const resumeDoc = await ResumeUpload.create({
      userId: req.user.id,
      fileName: req.file.originalname || safeFileName,
      fileSize: req.file.size || req.file.buffer.length,
      mimeType: req.file.mimetype || (format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
      storagePath,
      extractedText,
      parsedProfile,
      recommendedDifficulty: parsedProfile.recommendedDifficulty || 'Intermediate',
      recommendedFocusAreas: parsedProfile.focusAreas || [],
    });

    return res.status(201).json({
      success: true,
      resume: {
        _id: resumeDoc._id,
        fileName: resumeDoc.fileName,
        fileSize: resumeDoc.fileSize,
        mimeType: resumeDoc.mimeType,
        storagePath: resumeDoc.storagePath,
        parsedProfile: resumeDoc.parsedProfile,
        recommendedDifficulty: resumeDoc.recommendedDifficulty,
        recommendedFocusAreas: resumeDoc.recommendedFocusAreas,
        createdAt: resumeDoc.createdAt,
      },
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    next(error);
  }
};

// @desc    Start a new interview session and get first question
// @route   POST /api/interviews/start
// @access  Private
exports.startInterview = async (req, res, next) => {
  const {
    interviewType = 'Technical',
    technology,
    difficulty,
    experience,
    duration = 1.0,
    questionLimit,
    resumeId,
    focusAreas = [],
    isScheduled = false,
    scheduledAt,
    interviewerConfig = {
      avatar: 'professional_male',
      voiceURI: '',
      region: 'Default',
      style: 'Professional',
      speed: 1.0
    }
  } = req.body;

  if (interviewType === 'Technical' && (!technology || !difficulty)) {
    return res.status(400).json({ success: false, message: 'Please specify technology and difficulty for a technical interview' });
  }

  if (interviewType === 'HR' && !difficulty) {
    return res.status(400).json({ success: false, message: 'Please specify the level for the HR interview' });
  }

  if (interviewType === 'Resume' && !resumeId) {
    return res.status(400).json({ success: false, message: 'Please upload and analyze a resume first' });
  }

  const selectedDuration = duration ? parseFloat(duration) : (interviewType === 'Resume' ? 0.5 : 1.0);
  if (selectedDuration < 0.5 || selectedDuration > 4.0) {
    return res.status(400).json({ success: false, message: 'Duration must be between 0.5 and 4 hours' });
  }

  const parsedLimit = questionLimit ? parseInt(questionLimit, 10) : QUESTION_LIMIT;
  const selectedQuestionLimit =
    interviewType === 'Resume'
      ? selectedDuration >= 0.7
        ? 18
        : 14
      : Number.isFinite(parsedLimit)
      ? Math.max(3, Math.min(15, parsedLimit))
      : QUESTION_LIMIT;

  try {
    let resumeDoc = null;
    let resolvedDifficulty = difficulty;
    let resolvedTechnology = interviewType === 'Technical' ? technology : undefined;
    let resolvedExperience = experience !== undefined ? Number(experience) : 0;
    const selectedFocusAreas = Array.isArray(focusAreas)
      ? focusAreas.map((f) => String(f || '').trim()).filter(Boolean).slice(0, 10)
      : [];

    if (interviewType === 'Resume') {
      resumeDoc = await ResumeUpload.findOne({ _id: resumeId, userId: req.user.id }).select('+extractedText');
      if (!resumeDoc) {
        return res.status(404).json({ success: false, message: 'Analyzed resume not found. Please upload your resume again.' });
      }
      if (!resolvedDifficulty) {
        resolvedDifficulty = resumeDoc.recommendedDifficulty || 'Intermediate';
      }
      const inferredSkills = [
        ...(resumeDoc.parsedProfile?.skills || []),
        ...(resumeDoc.parsedProfile?.languagesAndFrameworks || []),
      ].filter(Boolean);
      resolvedTechnology = inferredSkills.slice(0, 3).join(', ') || 'Resume-Based';
      if (experience === undefined && typeof resumeDoc.parsedProfile?.experienceYears === 'number') {
        resolvedExperience = resumeDoc.parsedProfile.experienceYears;
      }
    }

    const initialPhase =
      interviewType === 'HR'
        ? 'greeting'
        : interviewType === 'Resume'
        ? 'greeting'
        : 'fundamentals';

    if (isScheduled) {
      if (!scheduledAt) {
        return res.status(400).json({ success: false, message: 'Scheduled date and time is required' });
      }

      const interview = await Interview.create({
        userId: req.user.id,
        interviewType,
        technology: resolvedTechnology,
        difficulty: resolvedDifficulty,
        status: 'scheduled',
        currentPhase: initialPhase,
        duration: selectedDuration,
        questionLimit: selectedQuestionLimit,
        experience: resolvedExperience || 0,
        isScheduled: true,
        scheduledAt: new Date(scheduledAt),
        interviewerConfig,
        resumeId: resumeDoc?._id || null,
        resumeData: resumeDoc
          ? {
              fileName: resumeDoc.fileName,
              fileSize: resumeDoc.fileSize,
              mimeType: resumeDoc.mimeType,
              storagePath: resumeDoc.storagePath,
              extractedText: resumeDoc.extractedText,
              parsedProfile: resumeDoc.parsedProfile,
              focusAreas: selectedFocusAreas.length > 0 ? selectedFocusAreas : resumeDoc.recommendedFocusAreas || [],
            }
          : undefined,
        questions: [],
      });

      // Synchronize InterviewAttempt record
      await InterviewAttempt.findOneAndUpdate(
        { interviewId: interview._id, userId: req.user.id },
        {
          interviewId: interview._id,
          userId: req.user.id,
          status: 'scheduled',
          isScheduled: true,
          scheduledAt: interview.scheduledAt,
          durationHours: selectedDuration,
        },
        { upsert: true, new: true }
      );

      // Send immediate email confirmation
      try {
        await emailService.sendInterviewConfirmation(
          req.user.email,
          req.user.username,
          interview.technology || (interviewType === 'Resume' ? 'Resume-Based AI' : 'HR'),
          interview.difficulty,
          interview.scheduledAt,
          interview.duration
        );
      } catch (mailErr) {
        console.warn('Email confirmation failed to send:', mailErr.message);
      }

      return res.status(201).json({
        success: true,
        status: 'scheduled',
        interviewId: interview._id,
        interviewType: interview.interviewType,
        technology: interview.technology,
        difficulty: interview.difficulty,
        duration: interview.duration,
        questionLimit: interview.questionLimit,
        scheduledAt: interview.scheduledAt,
      });
    }

    // Otherwise, start immediately
    // 1. Generate first question
    let firstQuestionData;
    if (interviewType === 'HR') {
      firstQuestionData = await groqService.generateHRQuestion(resolvedDifficulty, resolvedExperience || 0, 'greeting', []);
    } else if (interviewType === 'Resume') {
      firstQuestionData = await groqService.generateResumeQuestion(
        resumeDoc.parsedProfile,
        resumeDoc.extractedText,
        resolvedDifficulty,
        resolvedExperience || 0,
        'greeting',
        [],
        selectedDuration * 60,
        interviewerConfig?.style || 'Professional',
        selectedFocusAreas.length > 0 ? selectedFocusAreas : resumeDoc.recommendedFocusAreas || []
      );
    } else {
      firstQuestionData = await groqService.generateQuestion(technology, resolvedDifficulty, resolvedExperience || 0, 'fundamentals', []);
    }

    // 2. Create Interview session in DB
    const startedAt = new Date();
    const endsAt = new Date(startedAt.getTime() + selectedDuration * 60 * 60 * 1000);

    const interview = await Interview.create({
      userId: req.user.id,
      interviewType,
      technology: resolvedTechnology,
      difficulty: resolvedDifficulty,
      experience: resolvedExperience || 0,
      status: 'started',
      currentPhase: initialPhase,
      duration: selectedDuration,
      questionLimit: selectedQuestionLimit,
      isScheduled: false,
      startedAt,
      endsAt,
      interviewerConfig,
      resumeId: resumeDoc?._id || null,
      resumeData: resumeDoc
        ? {
            fileName: resumeDoc.fileName,
            fileSize: resumeDoc.fileSize,
            mimeType: resumeDoc.mimeType,
            storagePath: resumeDoc.storagePath,
            extractedText: resumeDoc.extractedText,
            parsedProfile: resumeDoc.parsedProfile,
            focusAreas: selectedFocusAreas.length > 0 ? selectedFocusAreas : resumeDoc.recommendedFocusAreas || [],
          }
        : undefined,
      questions: [
        {
          phase: initialPhase,
          questionText: firstQuestionData.questionText || firstQuestionData,
          expectedAnswer: firstQuestionData.expectedAnswer || '',
          difficulty: firstQuestionData.difficulty || resolvedDifficulty,
          topic: firstQuestionData.topic || '',
          skillsTested: firstQuestionData.skillsTested || [],
          questionType: firstQuestionData.questionType || 'conceptual',
          codingRequired: firstQuestionData.codingRequired || false,
          language: firstQuestionData.language || '',
          starterCode: firstQuestionData.starterCode || '',
          answerText: '',
        },
      ],
    });

    // Synchronize InterviewAttempt record
    await InterviewAttempt.findOneAndUpdate(
      { interviewId: interview._id, userId: req.user.id },
      {
        interviewId: interview._id,
        userId: req.user.id,
        status: 'started',
        isScheduled: false,
        startedAt,
        durationHours: selectedDuration,
      },
      { upsert: true, new: true }
    );

    res.status(201).json({
      success: true,
      interviewId: interview._id,
      interviewType: interview.interviewType,
      technology: interview.technology,
      difficulty: interview.difficulty,
      questionIndex: 0,
      question: firstQuestionData.questionText || firstQuestionData,
      totalQuestions: selectedQuestionLimit,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Submit answer to current question and get next question or overall report
// @route   POST /api/interviews/submit
// @access  Private
exports.submitAnswer = async (req, res, next) => {
  const { interviewId, answerText } = req.body;

  if (!interviewId || answerText === undefined) {
    return res.status(400).json({ success: false, message: 'Please provide interview ID and answer text' });
  }

  try {
    const interview = await Interview.findOne({ _id: interviewId, userId: req.user.id }).select('+resumeData.extractedText');

    if (!interview) {
      return res.status(404).json({ success: false, message: 'Interview session not found' });
    }

    if (interview.status === 'completed') {
      return res.status(200).json({
        success: true,
        status: 'completed',
        overallReport: interview.overallFeedback,
        interviewId: interview._id,
      });
    }

    const currentQuestionIndex = interview.questions.length - 1;
    const currentQuestion = interview.questions[currentQuestionIndex];

    // 1. Evaluate current answer
    let feedback;
    if (interview.interviewType === 'HR') {
      feedback = await groqService.evaluateHRAnswer(
        currentQuestion.questionText,
        answerText,
        interview.difficulty
      );
    } else if (interview.interviewType === 'Resume') {
      feedback = await groqService.evaluateResumeTurn(
        {
          phase: currentQuestion.phase || interview.currentPhase || 'basic_technical',
          questionText: currentQuestion.questionText,
          expectedAnswer: currentQuestion.expectedAnswer,
          questionType: currentQuestion.questionType,
          codingRequired: currentQuestion.codingRequired,
        },
        answerText,
        interview.technology,
        interview.difficulty
      );
    } else {
      feedback = await groqService.evaluateAnswer(
        {
          questionText: currentQuestion.questionText,
          expectedAnswer: currentQuestion.expectedAnswer,
          questionType: currentQuestion.questionType,
          codingRequired: currentQuestion.codingRequired,
        },
        answerText,
        interview.technology,
        interview.difficulty
      );
    }

    // Update current question with user's response and feedback
    currentQuestion.answerText = answerText;
    currentQuestion.feedback = feedback;

    // 2. Decide if we should generate next question or compile overall report
    const limit = interview.questionLimit || QUESTION_LIMIT;
    let shouldContinue = interview.questions.length < limit;
    let resumeProg = null;

    if (interview.interviewType === 'Resume') {
      resumeProg = evaluateResumeProgression({
        currentPhase: interview.currentPhase || 'greeting',
        lastScore: feedback.score || 0,
        lastAnswerText: answerText,
        questions: interview.questions,
        startedAt: interview.startedAt || interview.createdAt,
        endsAt: interview.endsAt,
        durationHours: interview.duration || 0.5,
      });
      shouldContinue = !resumeProg.shouldComplete;
      if (shouldContinue) {
        interview.currentPhase = resumeProg.nextStage;
      }
    }

    if (shouldContinue) {
      // Generate next question
      let nextQuestionData;
      if (interview.interviewType === 'HR') {
        nextQuestionData = await groqService.generateHRQuestion(
          interview.difficulty,
          interview.experience || 0,
          interview.currentPhase || 'greeting',
          interview.questions
        );
      } else if (interview.interviewType === 'Resume') {
        nextQuestionData = await groqService.generateResumeQuestion(
          interview.resumeData?.parsedProfile || {},
          interview.resumeData?.extractedText || '',
          interview.difficulty,
          interview.experience || 0,
          interview.currentPhase || 'introduction',
          interview.questions,
          resumeProg.remainingMinutes,
          interview.interviewerConfig?.style || 'Professional',
          interview.resumeData?.focusAreas || [],
          0,
          {
            isFollowUp: resumeProg.isFollowUp,
            followUpMode: resumeProg.followUpMode,
            difficultyBand: resumeProg.difficultyBand,
          }
        );
      } else {
        nextQuestionData = await groqService.generateQuestion(
          interview.technology,
          interview.difficulty,
          interview.experience || 0,
          interview.currentPhase || 'fundamentals',
          interview.questions
        );
      }

      interview.questions.push({
        phase: interview.currentPhase,
        questionText: nextQuestionData.questionText || nextQuestionData,
        expectedAnswer: nextQuestionData.expectedAnswer || '',
        difficulty: nextQuestionData.difficulty || interview.difficulty,
        topic: nextQuestionData.topic || '',
        skillsTested: nextQuestionData.skillsTested || [],
        questionType: nextQuestionData.questionType || 'conceptual',
        codingRequired: nextQuestionData.codingRequired || false,
        language: nextQuestionData.language || '',
        starterCode: nextQuestionData.starterCode || '',
        answerText: '',
      });

      await interview.save();

      res.status(200).json({
        success: true,
        status: 'ongoing',
        feedback: currentQuestion.feedback,
        nextQuestion: nextQuestionData.questionText || nextQuestionData,
        questionIndex: interview.questions.length - 1,
        totalQuestions: limit,
      });
    } else {
      // Complete the interview session
      const overallReport = await finalizeInterviewCompletion(interview, req.user.id);

      res.status(200).json({
        success: true,
        status: 'completed',
        feedback: currentQuestion.feedback,
        overallReport: overallReport,
        interviewId: interview._id,
      });
    }
  } catch (error) {
    next(error);
  }
};

// @desc    Manually or idempotently complete an interview session and generate final report
// @route   POST /api/interviews/:id/complete
// @access  Private
exports.completeInterview = async (req, res, next) => {
  try {
    const interview = await Interview.findOne({ _id: req.params.id, userId: req.user.id });
    if (!interview) {
      return res.status(404).json({ success: false, message: 'Interview session not found' });
    }

    const overallReport = await finalizeInterviewCompletion(interview, req.user.id);

    return res.status(200).json({
      success: true,
      status: 'completed',
      interviewId: interview._id,
      overallReport: overallReport || interview.overallFeedback,
      interview,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get user's completed interview sessions history
// @route   GET /api/interviews/history
// @access  Private
exports.getHistory = async (req, res, next) => {
  try {
    const interviews = await Interview.find({
      userId: req.user.id,
    }).sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      count: interviews.length,
      interviews,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get details of a single interview session
// @route   GET /api/interviews/:id
// @access  Private
exports.getInterviewDetails = async (req, res, next) => {
  try {
    const interview = await Interview.findOne({
      _id: req.params.id,
      userId: req.user.id,
    }).select('+resumeData.extractedText');

    if (!interview) {
      return res.status(404).json({ success: false, message: 'Interview session not found' });
    }

    // If the interview is scheduled and not started yet, start it now
    if (interview.status === 'scheduled') {
      interview.status = 'started';
      interview.startedAt = new Date();
      interview.endsAt = new Date(interview.startedAt.getTime() + (interview.duration || 1.0) * 60 * 60 * 1000);

      if (interview.questions.length === 0) {
        let firstQuestionData;
        if (interview.interviewType === 'HR') {
          firstQuestionData = await groqService.generateHRQuestion(
            interview.difficulty,
            interview.experience || 0,
            interview.currentPhase || 'greeting',
            []
          );
        } else if (interview.interviewType === 'Resume') {
          firstQuestionData = await groqService.generateResumeQuestion(
            interview.resumeData?.parsedProfile || {},
            interview.resumeData?.extractedText || '',
            interview.difficulty,
            interview.experience || 0,
            interview.currentPhase || 'greeting',
            [],
            (interview.duration || 0.5) * 60,
            interview.interviewerConfig?.style || 'Professional',
            interview.resumeData?.focusAreas || []
          );
        } else {
          firstQuestionData = await groqService.generateQuestion(
            interview.technology,
            interview.difficulty,
            interview.experience || 0,
            interview.currentPhase || 'fundamentals',
            []
          );
        }

        interview.questions.push({
          questionText: firstQuestionData.questionText || firstQuestionData,
          expectedAnswer: firstQuestionData.expectedAnswer || '',
          difficulty: firstQuestionData.difficulty || interview.difficulty,
          topic: firstQuestionData.topic || '',
          skillsTested: firstQuestionData.skillsTested || [],
          questionType: firstQuestionData.questionType || 'conceptual',
          codingRequired: firstQuestionData.codingRequired || false,
          language: firstQuestionData.language || '',
          starterCode: firstQuestionData.starterCode || '',
          answerText: '',
        });
      }
      await interview.save();

      // Update attempt to started
      await InterviewAttempt.findOneAndUpdate(
        { interviewId: interview._id, userId: req.user.id },
        { status: 'started', startedAt: interview.startedAt },
        { upsert: true, new: true }
      );
    }

    res.status(200).json({
      success: true,
      interview,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get comprehensive individual interview analytics & report
// @route   GET /api/interviews/:id/report
// @access  Private
exports.getInterviewReport = async (req, res, next) => {
  try {
    const interview = await Interview.findOne({
      _id: req.params.id,
      userId: req.user.id,
    }).populate('userId', 'username email profileImage');

    if (!interview) {
      return res.status(404).json({ success: false, message: 'Interview session not found' });
    }

    if (interview.status !== 'completed' && interview.questions?.length > 0 && interview.status !== 'cancelled' && interview.status !== 'missed') {
      await finalizeInterviewCompletion(interview, req.user.id);
    }

    const attempt = await InterviewAttempt.findOne({
      interviewId: interview._id,
      userId: req.user.id,
    }).lean();

    const attemptId = attempt?._id || interview._id;

    const [analytics, transcript, codeSubmissions, review, note, events, recordingResult] = await Promise.all([
      attempt ? InterviewAnalytics.findOne({ attemptId: attempt._id }).lean() : Promise.resolve(null),
      InterviewTranscript.findOne({ attemptId }).lean(),
      attempt ? InterviewCodeSubmission.find({ attemptId: attempt._id }).sort({ createdAt: 1 }).lean() : Promise.resolve([]),
      InterviewReview.findOne({ attemptId: { $in: [interview._id, attemptId] }, userId: req.user.id }).lean(),
      attempt ? InterviewNote.findOne({ attemptId: attempt._id, userId: req.user.id }).lean() : Promise.resolve(null),
      attempt ? InterviewEvent.find({ attemptId: attempt._id }).sort({ timestamp: 1 }).lean() : Promise.resolve([]),
      recordingService.getEnrichedRecordingForUser({
        userId: req.user.id,
        interviewId: interview._id,
        attemptId: attempt?._id,
      }),
    ]);

    const candidateUser = interview.userId && typeof interview.userId === 'object'
      ? {
          id: interview.userId._id,
          name: interview.userId.username || req.user.username || 'Candidate',
          email: interview.userId.email || req.user.email || '',
          profileImage: interview.userId.profileImage || '',
        }
      : {
          id: req.user.id,
          name: req.user.username || 'Candidate',
          email: req.user.email || '',
          profileImage: '',
        };

    return res.status(200).json({
      success: true,
      kind: 'ai',
      interview,
      candidate: candidateUser,
      attempt: attempt || null,
      analytics: analytics || null,
      transcript: transcript || null,
      codeSubmissions: codeSubmissions || [],
      review: review || null,
      note: note || null,
      events: events || [],
      recording: recordingResult.recording,
      storageConfigured: recordingResult.storageConfigured,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get user performance analytics
// @route   GET /api/interviews/analytics/dashboard
// @access  Private
exports.getAnalytics = async (req, res, next) => {
  try {
    const interviews = await Interview.find({
      userId: req.user.id,
      status: 'completed',
    }).sort({ createdAt: 1 }); // chronological order for line chart

    if (interviews.length === 0) {
      return res.status(200).json({
        success: true,
        summary: {
          totalCompleted: 0,
          averageScore: 0,
          difficultyDistribution: { Beginner: 0, Intermediate: 0, Advanced: 0, Senior: 0 },
          techScores: [],
          scoreHistory: [],
        },
      });
    }

    // 1. General Totals
    const totalCompleted = interviews.length;
    const averageScore = Math.round(
      interviews.reduce((sum, item) => sum + (item.overallFeedback?.score || 0), 0) / totalCompleted
    );

    // 2. Score History (Chronological)
    const scoreHistory = interviews.map((item) => ({
      date: item.createdAt ? item.createdAt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : 'Recent',
      score: item.overallFeedback?.score || 0,
      tech: item.interviewType === 'HR' ? 'HR' : (item.technology || 'Technical'),
      difficulty: item.difficulty,
    }));

    // 3. Technology / Track proficiency scores & Difficulty distribution
    const techGroups = {};
    const difficultyDist = { Beginner: 0, Intermediate: 0, Advanced: 0, Senior: 0 };

    interviews.forEach((item) => {
      const techKey = item.interviewType === 'HR' ? 'HR Interview' : (item.technology || 'Technical');

      if (!techGroups[techKey]) {
        techGroups[techKey] = { sum: 0, count: 0 };
      }
      techGroups[techKey].sum += item.overallFeedback?.score || 0;
      techGroups[techKey].count += 1;

      if (item.difficulty) {
        difficultyDist[item.difficulty] = (difficultyDist[item.difficulty] || 0) + 1;
      }
    });

    const techScores = Object.keys(techGroups).map((tech) => ({
      technology: tech,
      score: Math.round(techGroups[tech].sum / techGroups[tech].count),
      count: techGroups[tech].count,
    }));

    res.status(200).json({
      success: true,
      summary: {
        totalCompleted,
        averageScore,
        difficultyDistribution: difficultyDist,
        techScores,
        scoreHistory,
      },
    });
  } catch (error) {
    next(error);
  }
};


exports.scheduleLiveInterview=async(req, res, next)=>{

}
exports.finalizeInterviewCompletion = finalizeInterviewCompletion;
exports.QUESTION_LIMIT = QUESTION_LIMIT;
