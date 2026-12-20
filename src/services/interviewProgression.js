const PHASES = ['fundamentals', 'concepts', 'application', 'problem_solving', 'advanced'];

/**
 * Calculates the next phase of the interview based on performance and configuration.
 * @param {string} currentPhase - The current phase of the interview.
 * @param {number} lastScore - The score of the most recent answer (0-100).
 * @param {number} questionIndex - The 0-based index of the question just answered.
 * @param {string} difficulty - The overall interview level (Beginner, Intermediate, Advanced, Senior).
 * @param {number} totalQuestions - The total number of questions expected in the interview.
 * @returns {string} The next phase to use.
 */
exports.calculateNextPhase = (currentPhase, lastScore, questionIndex, difficulty, totalQuestions = 5) => {
  const currentIndex = PHASES.indexOf(currentPhase);
  if (currentIndex === -1) return 'fundamentals';

  // If candidate is struggling significantly, we don't progress them yet.
  if (lastScore < 50) {
    return currentPhase; // Keep them in current phase
  }

  const levelLower = (difficulty || '').toLowerCase();
  let maxPhaseIndex = 2; // Default max to 'application'

  if (levelLower === 'beginner') {
    maxPhaseIndex = 3; // up to 'problem_solving'
  } else if (levelLower === 'intermediate') {
    maxPhaseIndex = 4; // up to 'advanced' (but very late)
  } else if (levelLower === 'advanced' || levelLower === 'senior') {
    maxPhaseIndex = 4; // up to 'advanced'
  }

  // Calculate roughly how fast we should progress
  // For a 10 question interview for a Senior, they might reach advanced by Q5.
  // We'll use a simple threshold based on question index and level.
  let shouldProgress = false;

  if (lastScore >= 70) {
    // They answered well, they are eligible to progress
    // Depending on level, progress faster
    if (levelLower === 'beginner') {
       // Beginners need more questions per phase
       if (questionIndex >= (currentIndex + 1) * 2) shouldProgress = true;
    } else if (levelLower === 'intermediate') {
       if (questionIndex >= (currentIndex + 1) * 1.5) shouldProgress = true;
    } else {
       // Seniors progress rapidly if they answer well
       if (questionIndex >= currentIndex + 1) shouldProgress = true;
    }
  }


  if (shouldProgress && currentIndex < maxPhaseIndex) {
    return PHASES[currentIndex + 1];
  }

  return currentPhase;
};

const HR_PHASES = [
  'greeting',
  'introduction',
  'current_role',
  'experience',
  'company',
  'responsibilities',
  'achievements',
  'motivation',
  'strengths_weaknesses',
  'behavioral',
  'teamwork_communication',
  'situational',
  'career_goals',
  'role_expectations',
  'candidate_questions',
  'closing'
];

/**
 * Calculates the next phase for an HR interview.
 */
exports.calculateNextHRPhase = (currentPhase, lastScore, questionIndex, totalQuestions = 16) => {
  const currentIndex = HR_PHASES.indexOf(currentPhase);
  if (currentIndex === -1) return 'greeting';

  if (lastScore < 60) {
    // If they score somewhat poorly, maybe keep them there for one more question to dig deeper
    // But don't punish them forever in HR.
    if (questionIndex >= (currentIndex + 1) * 2) {
       // Force progress if stuck
       if (currentIndex < HR_PHASES.length - 1) return HR_PHASES[currentIndex + 1];
    }
    return currentPhase;
  }

  // HR generally progresses fairly linearly.
  // 1-2 questions per phase.
  if (questionIndex >= currentIndex + 1) {
    if (currentIndex < HR_PHASES.length - 1) return HR_PHASES[currentIndex + 1];
  }

  return currentPhase;
};

const RESUME_STAGES = [
  'greeting',
  'introduction',
  'role_exploration',
  'basic_technical',
  'intermediate_technical',
  'project_exploration',
  'situational_hr',
  'advanced_technical',
  'closing',
];

const getResumeTimePlan = (durationHours = 0.5) => {
  const totalMinutes = Math.max(20, Math.round((Number(durationHours) || 0.5) * 60));
  const isExtended = totalMinutes >= 40;
  // Balanced allocations across rapport, role, progressive technical, projects, situational/HR, and closing
  const stageWeights = isExtended
    ? [
        { stage: 'greeting', mins: 1 },
        { stage: 'introduction', mins: 3 },
        { stage: 'role_exploration', mins: 4 },
        { stage: 'basic_technical', mins: 6 },
        { stage: 'intermediate_technical', mins: 8 },
        { stage: 'project_exploration', mins: 10 },
        { stage: 'situational_hr', mins: 6 },
        { stage: 'advanced_technical', mins: 4 },
        { stage: 'closing', mins: 3 },
      ]
    : [
        { stage: 'greeting', mins: 1 },
        { stage: 'introduction', mins: 2 },
        { stage: 'role_exploration', mins: 3 },
        { stage: 'basic_technical', mins: 4 },
        { stage: 'intermediate_technical', mins: 5 },
        { stage: 'project_exploration', mins: 7 },
        { stage: 'situational_hr', mins: 4 },
        { stage: 'advanced_technical', mins: 2 },
        { stage: 'closing', mins: 2 },
      ];

  let cumulative = 0;
  return stageWeights.map((item, idx) => {
    const startMinute = cumulative;
    cumulative += item.mins;
    return {
      stage: item.stage,
      allocatedMinutes: item.mins,
      startMinute,
      endMinute: idx === stageWeights.length - 1 ? totalMinutes : cumulative,
    };
  });
};

// Natural interleaved conversation sequence (mixes technical, project, situational, and HR naturally)
const INTERLEAVED_SEQUENCE_30 = [
  'greeting',
  'introduction',
  'role_exploration',
  'basic_technical',
  'intermediate_technical',
  'project_exploration',
  'project_exploration',
  'situational_hr',
  'intermediate_technical',
  'situational_hr',
  'advanced_technical',
  'closing',
];

const INTERLEAVED_SEQUENCE_45 = [
  'greeting',
  'introduction',
  'role_exploration',
  'role_exploration',
  'basic_technical',
  'basic_technical',
  'intermediate_technical',
  'project_exploration',
  'project_exploration',
  'situational_hr',
  'intermediate_technical',
  'project_exploration',
  'situational_hr',
  'advanced_technical',
  'advanced_technical',
  'closing',
];

const isCandidateUnsure = (answerText = '') => {
  const lower = String(answerText || '').toLowerCase();
  return /\b(don't know|do not know|not sure|no idea|haven't worked|never used|can't recall|skip)\b/.test(
    lower
  );
};

/**
 * Stateful, human-like conversational progression controller for Resume-Based AI Interviews.
 * Controls stage flow, adaptive difficulty, natural follow-up vs topic pivot, and time-aware closing.
 */
exports.evaluateResumeProgression = ({
  currentPhase = 'greeting',
  lastScore = 75,
  lastAnswerText = '',
  questions = [],
  endsAt,
  durationHours = 0.5,
  timeRemainingMinutes,
}) => {
  const totalMinutes = Math.max(20, Math.round((Number(durationHours) || 0.5) * 60));
  const remaining =
    typeof timeRemainingMinutes === 'number'
      ? Math.max(0, timeRemainingMinutes)
      : endsAt
      ? Math.max(0, (new Date(endsAt).getTime() - Date.now()) / 60000)
      : totalMinutes;
  const elapsedMinutes = Math.max(0, totalMinutes - remaining);
  const plan = getResumeTimePlan(durationHours);

  const is45Min = totalMinutes >= 40;
  const sequence = is45Min ? INTERLEAVED_SEQUENCE_45 : INTERLEAVED_SEQUENCE_30;
  const turnCount = Array.isArray(questions) ? questions.length : 0;
  const maxCeiling = is45Min ? 18 : 14;

  // Compute candidate's demonstrated technical performance so far
  const techTurns = (questions || []).filter((q) =>
    ['basic_technical', 'intermediate_technical', 'project_exploration', 'advanced_technical'].includes(
      q?.phase
    ) && typeof q?.feedback?.score === 'number'
  );
  const demonstratedTechAvg =
    techTurns.length > 0
      ? Math.round(techTurns.reduce((s, q) => s + q.feedback.score, 0) / techTurns.length)
      : 75;

  const difficultyBand =
    demonstratedTechAvg >= 78 && techTurns.length >= 3
      ? 'advanced'
      : demonstratedTechAvg >= 58 && turnCount >= 4
      ? 'intermediate'
      : 'basic';

  // Graceful end after closing question answered or time expired
  if (currentPhase === 'closing' || remaining <= 0.5 || turnCount >= maxCeiling) {
    return {
      shouldComplete: true,
      nextStage: 'closing',
      stagePlan: plan,
      elapsedMinutes,
      remainingMinutes: remaining,
      totalMinutes,
      followUpMode: 'none',
      isFollowUp: false,
      difficultyBand,
    };
  }

  // Always step linearly through greeting -> introduction -> role_exploration first
  if (currentPhase === 'greeting') {
    return {
      shouldComplete: false,
      nextStage: 'introduction',
      stagePlan: plan,
      elapsedMinutes,
      remainingMinutes: remaining,
      totalMinutes,
      followUpMode: 'none',
      isFollowUp: false,
      difficultyBand: 'basic',
    };
  }

  if (currentPhase === 'introduction') {
    return {
      shouldComplete: false,
      nextStage: 'role_exploration',
      stagePlan: plan,
      elapsedMinutes,
      remainingMinutes: remaining,
      totalMinutes,
      followUpMode: 'none',
      isFollowUp: false,
      difficultyBand: 'basic',
    };
  }

  // Enter closing gracefully when little session time remains
  const closingThreshold = is45Min ? 3.5 : 2.5;
  if (remaining <= closingThreshold || turnCount >= sequence.length - 1) {
    return {
      shouldComplete: false,
      nextStage: 'closing',
      stagePlan: plan,
      elapsedMinutes,
      remainingMinutes: remaining,
      totalMinutes,
      followUpMode: 'none',
      isFollowUp: false,
      difficultyBand,
    };
  }

  // Check consecutive turns on the exact same topic so we don't interrogate or loop
  const lastTopic = questions[turnCount - 1]?.topic;
  let consecutiveSameTopic = 0;
  for (let i = turnCount - 1; i >= 0; i--) {
    if (lastTopic && questions[i]?.topic === lastTopic) {
      consecutiveSameTopic++;
    } else {
      break;
    }
  }

  const unsure = isCandidateUnsure(lastAnswerText);

  // Adaptive follow-up logic for active middle stages
  if (unsure || lastScore < 45) {
    // Candidate struggled or didn't know -> acknowledge warmly and pivot to a different topic/stage
    const nextPlanned = sequence[Math.min(turnCount, sequence.length - 1)];
    const pivotStage =
      nextPlanned === 'advanced_technical' && demonstratedTechAvg < 60
        ? 'situational_hr'
        : nextPlanned;
    return {
      shouldComplete: false,
      nextStage: pivotStage,
      stagePlan: plan,
      elapsedMinutes,
      remainingMinutes: remaining,
      totalMinutes,
      followUpMode: 'pivot_warmly',
      isFollowUp: false,
      difficultyBand: 'basic',
    };
  }

  // Strong or partial answer on project / intermediate / role: allow 1 natural follow-up before moving
  const allowFollowUpInStage = ['role_exploration', 'basic_technical', 'intermediate_technical', 'project_exploration'].includes(
    currentPhase
  );
  if (allowFollowUpInStage && consecutiveSameTopic < 2 && lastScore >= 50 && turnCount < sequence.length - 3) {
    // Deepen strong project/technical answers; clarify partial answers
    const shouldStayForFollowUp =
      currentPhase === 'project_exploration' || (lastScore >= 50 && lastScore < 72);
    if (shouldStayForFollowUp) {
      return {
        shouldComplete: false,
        nextStage: currentPhase,
        stagePlan: plan,
        elapsedMinutes,
        remainingMinutes: remaining,
        totalMinutes,
        followUpMode: lastScore >= 72 ? 'deepen' : 'clarify',
        isFollowUp: true,
        difficultyBand,
      };
    }
  }

  // Advance along the interleaved conversational sequence, gated by demonstrated competence
  let plannedStage = sequence[Math.min(turnCount, sequence.length - 1)];
  if (plannedStage === 'advanced_technical' && demonstratedTechAvg < 60) {
    // Gate Stage 8 Advanced questions: stay in intermediate/situational if fundamentals weren't demonstrated
    plannedStage = turnCount % 2 === 0 ? 'situational_hr' : 'intermediate_technical';
  }

  return {
    shouldComplete: false,
    nextStage: plannedStage,
    stagePlan: plan,
    elapsedMinutes,
    remainingMinutes: remaining,
    totalMinutes,
    followUpMode: 'none',
    isFollowUp: false,
    difficultyBand,
  };
};

exports.calculateNextResumePhase = (
  currentPhase,
  lastScore,
  questionIndex,
  difficulty,
  totalQuestions = 12
) => {
  const res = exports.evaluateResumeProgression({
    currentPhase,
    lastScore,
    questions: new Array(Math.max(0, questionIndex)).fill({ phase: currentPhase }),
    durationHours: totalQuestions >= 15 ? 0.75 : 0.5,
  });
  return res.nextStage;
};

exports.RESUME_STAGES = RESUME_STAGES;
exports.getResumeTimePlan = getResumeTimePlan;
