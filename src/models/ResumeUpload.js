const mongoose = require('mongoose');

const RoleSchema = new mongoose.Schema(
  {
    title: { type: String, default: '' },
    company: { type: String, default: '' },
    duration: { type: String, default: '' },
    responsibilities: { type: [String], default: [] },
    highlights: { type: [String], default: [] },
  },
  { _id: false }
);

const ProjectSchema = new mongoose.Schema(
  {
    name: { type: String, default: '' },
    technologies: { type: [String], default: [] },
    summary: { type: String, default: '' },
    candidateContribution: { type: String, default: '' },
    responsibilities: { type: String, default: '' },
    technicalChallenges: { type: [String], default: [] },
    deepDiveTopics: { type: [String], default: [] },
  },
  { _id: false }
);

const CompanyResearchSchema = new mongoose.Schema(
  {
    companyName: { type: String, default: '' },
    industry: { type: String, default: '' },
    productsSummary: { type: String, default: '' },
    engineeringContext: { type: String, default: '' },
    source: { type: String, default: '' },
    confidence: {
      type: String,
      enum: ['verified', 'limited', 'unavailable'],
      default: 'unavailable',
    },
  },
  { _id: false }
);

const ParsedResumeProfileSchema = new mongoose.Schema(
  {
    candidateName: { type: String, default: '' },
    summary: { type: String, default: '' },
    careerProgression: { type: String, default: '' },
    experienceYears: { type: Number, default: 0 },
    skills: { type: [String], default: [] },
    languagesAndFrameworks: { type: [String], default: [] },
    databases: { type: [String], default: [] },
    tools: { type: [String], default: [] },
    roles: { type: [RoleSchema], default: [] },
    projects: { type: [ProjectSchema], default: [] },
    education: { type: [String], default: [] },
    certifications: { type: [String], default: [] },
    achievements: { type: [String], default: [] },
    focusAreas: { type: [String], default: [] },
    companyResearch: { type: [CompanyResearchSchema], default: [] },
  },
  { _id: false }
);

const ResumeUploadSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    fileName: {
      type: String,
      required: true,
      trim: true,
    },
    fileSize: {
      type: Number,
      required: true,
    },
    mimeType: {
      type: String,
      required: true,
    },
    storagePath: {
      type: String,
      default: '',
    },
    extractedText: {
      type: String,
      required: true,
      select: false,
    },
    parsedProfile: {
      type: ParsedResumeProfileSchema,
      default: () => ({}),
    },
    recommendedDifficulty: {
      type: String,
      enum: ['Beginner', 'Intermediate', 'Advanced', 'Senior'],
      default: 'Intermediate',
    },
    recommendedFocusAreas: {
      type: [String],
      default: [],
    },
  },
  { timestamps: true }
);

module.exports = mongoose.model('ResumeUpload', ResumeUploadSchema);
