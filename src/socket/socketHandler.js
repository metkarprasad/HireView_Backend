// socket/socketHandler.js
// Handles Socket.io events for real-time interview sessions
// Requires JWT authentication on connection as per user preference.

const jwt = require('jsonwebtoken');
const { emitToRoom } = require('../services/socketService');
const Interview = require('../models/Interview');
const InterviewAttempt = require('../models/InterviewAttempt');
const groqService = require('../services/groqService');
const progressionService = require('../services/interviewProgression');
const { finalizeInterviewCompletion, QUESTION_LIMIT } = require('../controllers/interviewController');

module.exports = (io) => {
  // Authenticate each socket connection
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token;
    if (!token) {
      return next(new Error('Authentication error: No token provided'));
    }
    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      socket.user = decoded; // attach user info to socket
      next();
    } catch (err) {
      console.error('Socket auth failed', err.message);
      next(new Error('Authentication error'));
    }
  });

  io.on('connection', (socket) => {
    console.log(`🔌 Socket connected: ${socket.id} (user ${socket.user?.id || 'unknown'})`);

    // Join an interview room
    socket.on('joinInterview', async ({ interviewId }) => {
      if (!interviewId) return;
      try {
        const query = { _id: interviewId };
        if (socket.user?.id) query.userId = socket.user.id;
        const interview = await Interview.findOne(query);
        if (!interview) return;

        if (interview.status === 'completed') {
          socket.emit('interviewCompleted', interview.overallFeedback || { status: 'completed' });
          return;
        }

        if (interview.status === 'cancelled' || interview.status === 'missed') {
          socket.emit('interviewUnavailable', {
            status: interview.status,
            message: `This interview session is ${interview.status} and cannot be joined.`,
          });
          return;
        }

        socket.join(interviewId);
        console.log(`Socket ${socket.id} joined interview ${interviewId}`);
        emitToRoom(io, interviewId, 'attemptCreated', {
          id: interview._id,
          endsAt: interview.endsAt,
          interviewerConfig: interview.interviewerConfig,
        });
      } catch (err) {
        console.error('Error joining interview:', err);
      }
    });

    // Start interview – typically triggered after join
    socket.on('startInterview', async ({ interviewId }) => {
      if (!interviewId) return;
      try {
        const query = { _id: interviewId };
        if (socket.user?.id) query.userId = socket.user.id;
        const interview = await Interview.findOne(query);
        if (!interview) return;

        if (interview.status === 'completed') {
          socket.emit('interviewCompleted', interview.overallFeedback || { status: 'completed' });
          return;
        }

        if (interview.status === 'cancelled' || interview.status === 'missed') {
          socket.emit('interviewUnavailable', {
            status: interview.status,
            message: `This interview session is ${interview.status} and cannot be started.`,
          });
          return;
        }

        if (interview.questions.length > 0) {
          const activeQuestion =
            interview.questions.find((q) => !q.answerText) ||
            interview.questions[interview.questions.length - 1];
          emitToRoom(io, interviewId, 'question', activeQuestion);
        }
      } catch (err) {
        console.error('Error starting interview:', err);
      }
    });

    // Submit answer from client
    socket.on('submitAnswer', async ({ interviewId, attemptId, answer }) => {
      if (!interviewId || !answer) return;
      
      try {
        const query = { _id: interviewId };
        if (socket.user?.id) query.userId = socket.user.id;
        const interview = await Interview.findOne(query).select('+resumeData.extractedText');
        if (!interview) return;

        if (interview.status === 'completed') {
          emitToRoom(io, interviewId, 'interviewCompleted', interview.overallFeedback);
          return;
        }

        const currentQuestionIndex = interview.questions.length - 1;
        const currentQuestion = interview.questions[currentQuestionIndex];

        // Process answer via AI evaluator
        let feedback;
        if (interview.interviewType === 'HR') {
          feedback = await groqService.evaluateHRAnswer(
            currentQuestion.questionText,
            answer,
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
            answer,
            interview.technology,
            interview.difficulty
          );
        } else {
          feedback = await groqService.evaluateAnswer(
            { 
              questionText: currentQuestion.questionText, 
              expectedAnswer: currentQuestion.expectedAnswer,
              questionType: currentQuestion.questionType,
              codingRequired: currentQuestion.codingRequired
            }, 
            answer, 
            interview.technology, 
            interview.difficulty
          );
        }

        currentQuestion.answerText = answer;
        currentQuestion.feedback = feedback;

        emitToRoom(io, interviewId, 'feedback', feedback);

        // Calculate next phase
        const limit = interview.questionLimit || QUESTION_LIMIT || 5;
        const currentTime = new Date();
        const timeRemainingMs = (interview.endsAt ? interview.endsAt.getTime() : (interview.startedAt || interview.createdAt).getTime() + (interview.duration || 1) * 60 * 60 * 1000) - currentTime.getTime();
        const timeRemaining = Math.max(0, timeRemainingMs / 60000); // in minutes

        let shouldContinue = interview.questions.length < limit && timeRemaining > 0;
        let resumeProg = null;

        if (interview.interviewType === 'HR') {
          interview.currentPhase = progressionService.calculateNextHRPhase(
            interview.currentPhase || 'greeting',
            feedback.score || 0,
            interview.questions.length,
            16
          );
        } else if (interview.interviewType === 'Resume') {
          resumeProg = progressionService.evaluateResumeProgression({
            currentPhase: interview.currentPhase || 'greeting',
            lastScore: feedback.score || 0,
            lastAnswerText: answer,
            questions: interview.questions,
            startedAt: interview.startedAt || interview.createdAt,
            endsAt: interview.endsAt,
            durationHours: interview.duration || 0.5,
            timeRemainingMinutes: timeRemaining,
          });
          shouldContinue = !resumeProg.shouldComplete;
          if (shouldContinue) {
            interview.currentPhase = resumeProg.nextStage;
          }
        } else {
          interview.currentPhase = progressionService.calculateNextPhase(
            interview.currentPhase || 'fundamentals',
            feedback.score || 0,
            interview.questions.length,
            interview.difficulty,
            limit
          );
        }

        if (shouldContinue) {
          // Get next adaptive question
          let nextQuestionData;
          if (interview.interviewType === 'HR') {
            nextQuestionData = await groqService.generateHRQuestion(
              interview.difficulty,
              interview.experience || 0,
              interview.currentPhase,
              interview.questions,
              timeRemaining,
              0,
              interview.interviewerConfig?.style || 'Professional'
            );
          } else if (interview.interviewType === 'Resume') {
            nextQuestionData = await groqService.generateResumeQuestion(
              interview.resumeData?.parsedProfile || {},
              interview.resumeData?.extractedText || '',
              interview.difficulty,
              interview.experience || 0,
              interview.currentPhase,
              interview.questions,
              resumeProg?.remainingMinutes ?? timeRemaining,
              interview.interviewerConfig?.style || 'Professional',
              interview.resumeData?.focusAreas || [],
              0,
              {
                isFollowUp: Boolean(resumeProg?.isFollowUp),
                followUpMode: resumeProg?.followUpMode || 'none',
                difficultyBand: resumeProg?.difficultyBand || 'intermediate',
              }
            );
          } else {
            nextQuestionData = await groqService.generateQuestion(
              interview.technology,
              interview.difficulty,
              interview.experience || 0,
              interview.currentPhase,
              interview.questions,
              0,
              timeRemaining,
              interview.interviewerConfig?.style || 'Professional'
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
          // Emit the full object so frontend can check questionType
          emitToRoom(io, interviewId, 'question', interview.questions[interview.questions.length - 1]);
        } else {
          // Complete the interview session
          const overallReport = await finalizeInterviewCompletion(interview, socket.user?.id || interview.userId);
          emitToRoom(io, interviewId, 'interviewCompleted', overallReport);
        }
      } catch (err) {
        console.error('Socket submitAnswer error:', err);
      }
    });

    // Skip question from client
    socket.on('skipQuestion', async ({ interviewId, attemptId }) => {
      if (!interviewId) return;
      
      try {
        const query = { _id: interviewId };
        if (socket.user?.id) query.userId = socket.user.id;
        const interview = await Interview.findOne(query).select('+resumeData.extractedText');
        if (!interview) return;

        if (interview.status === 'completed') {
          emitToRoom(io, interviewId, 'interviewCompleted', interview.overallFeedback);
          return;
        }

        const currentQuestionIndex = interview.questions.length - 1;
        const currentQuestion = interview.questions[currentQuestionIndex];

        // Mark as skipped
        currentQuestion.answerText = '[SKIPPED]';
        currentQuestion.feedback = {
          correctness: 0,
          technicalAccuracy: 0,
          completeness: 0,
          score: 0,
          maxScore: 100,
          percentage: 0,
          comments: "Candidate skipped this question.",
          strengths: "N/A",
          weakAreas: "Question was skipped.",
          improvements: currentQuestion.expectedAnswer ? `Recommended Approach: ${currentQuestion.expectedAnswer}` : "Review official documentation."
        };

        const currentTime = new Date();
        const timeRemainingMs = (interview.endsAt ? interview.endsAt.getTime() : (interview.startedAt || interview.createdAt).getTime() + (interview.duration || 1) * 60 * 60 * 1000) - currentTime.getTime();
        const timeRemaining = Math.max(0, timeRemainingMs / 60000); // in minutes

        const limit = interview.questionLimit || QUESTION_LIMIT || 5;
        let shouldContinue = interview.questions.length < limit && timeRemaining > 0;
        let resumeProg = null;

        if (interview.interviewType === 'Resume') {
          resumeProg = progressionService.evaluateResumeProgression({
            currentPhase: interview.currentPhase || 'greeting',
            lastScore: 75, // Move forward on skip without nagging follow-up
            lastAnswerText: '[SKIPPED]',
            questions: interview.questions,
            startedAt: interview.startedAt || interview.createdAt,
            endsAt: interview.endsAt,
            durationHours: interview.duration || 0.5,
            timeRemainingMinutes: timeRemaining,
          });
          shouldContinue = !resumeProg.shouldComplete;
          if (shouldContinue) {
            interview.currentPhase = resumeProg.nextStage;
          }
        }

        if (shouldContinue) {
          let nextQuestionData;
          if (interview.interviewType === 'HR') {
            nextQuestionData = await groqService.generateHRQuestion(
              interview.difficulty,
              interview.experience || 0,
              interview.currentPhase || 'greeting',
              interview.questions,
              timeRemaining,
              0,
              interview.interviewerConfig?.style || 'Professional'
            );
          } else if (interview.interviewType === 'Resume') {
            nextQuestionData = await groqService.generateResumeQuestion(
              interview.resumeData?.parsedProfile || {},
              interview.resumeData?.extractedText || '',
              interview.difficulty,
              interview.experience || 0,
              interview.currentPhase || 'introduction',
              interview.questions,
              resumeProg?.remainingMinutes ?? timeRemaining,
              interview.interviewerConfig?.style || 'Professional',
              interview.resumeData?.focusAreas || [],
              0,
              {
                isFollowUp: false,
                followUpMode: 'pivot_warmly',
                difficultyBand: resumeProg?.difficultyBand || 'basic',
              }
            );
          } else {
            nextQuestionData = await groqService.generateQuestion(
              interview.technology,
              interview.difficulty,
              interview.experience || 0,
              interview.currentPhase || 'fundamentals',
              interview.questions,
              0,
              timeRemaining,
              interview.interviewerConfig?.style || 'Professional'
            );
          }

          interview.questions.push({
            phase:
              interview.currentPhase ||
              (interview.interviewType === 'HR'
                ? 'greeting'
                : interview.interviewType === 'Resume'
                ? 'introduction_basic'
                : 'fundamentals'),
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
          // Emit the full object
          emitToRoom(io, interviewId, 'question', interview.questions[interview.questions.length - 1]);
        } else {
          const overallReport = await finalizeInterviewCompletion(interview, socket.user?.id || interview.userId);
          emitToRoom(io, interviewId, 'interviewCompleted', overallReport);
        }
      } catch (err) {
        console.error('Socket skipQuestion error:', err);
      }
    });

    // End / Complete interview event from client
    socket.on('endInterview', async ({ interviewId, attemptId }) => {
      if (!interviewId) return;
      try {
        const query = { _id: interviewId };
        if (socket.user?.id) query.userId = socket.user.id;
        const interview = await Interview.findOne(query).select('+resumeData.extractedText');
        if (!interview) return;

        const overallReport = await finalizeInterviewCompletion(interview, socket.user?.id || interview.userId);
        emitToRoom(io, interviewId, 'interviewCompleted', overallReport);
      } catch (err) {
        console.error('Socket endInterview error:', err);
      }
    });
    
    // Handler for real-time candidate transcript
    socket.on('answerCandidate', async ({ interviewId, transcript }) => {
      if (!interviewId) return;
      const nextQuestion = await require('../services/groqService').generateQuestion('General', 'Intermediate', 0, 'fundamentals', [{ questionText: transcript }]);
      emitToRoom(io, interviewId, 'question', nextQuestion);
    });
    
    socket.on('disconnect', () => {
      console.log(`🔌 Socket disconnected: ${socket.id}`);
    });
  });
};
