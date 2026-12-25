const mongoose = require('mongoose');
const AuthorSchema = require('./AuthorSchema');

const STATUSES = ['submitted', 'under_review', 'revision_requested', 'accepted', 'rejected', 'published'];
const SIMILARITY_STATUSES = ['not_checked', 'sent_for_check', 'passed', 'flagged'];

const SubmissionSchema = new mongoose.Schema({
  title: { type: String, required: true },
  abstract: { type: String, required: true },
  keywords: { type: [String], default: [] },
  authors: { type: [AuthorSchema], required: true },
  correspondingAuthor: {
    name: { type: String, required: true },
    email: { type: String, required: true },
    phone: { type: String, default: '' }
  },
  coverLetter: { type: String, default: '' },
  manuscriptFileId: { type: mongoose.Schema.Types.ObjectId, required: true },
  revisionHistory: [{
    fileId: { type: mongoose.Schema.Types.ObjectId, required: true },
    filename: { type: String, default: '' },
    uploadedAt: { type: Date, default: Date.now },
    note: { type: String, default: '' }
  }],
  revisionCount: { type: Number, default: 0 },
  articleType: {
    type: String,
    enum: ['Original Research Article', 'Review Article', 'Perspective Article', 'research-article'],
    default: 'Original Research Article'
  },
  author: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  status: { type: String, enum: STATUSES, default: 'submitted' },
  referenceId: { type: String, required: true, unique: true },
  notes: [{
    by: { type: String, required: true },
    text: { type: String, required: true },
    date: { type: Date, default: Date.now }
  }],
  assignedEditor: { type: mongoose.Schema.Types.ObjectId, ref: 'Editor', default: null },
  articleId: { type: mongoose.Schema.Types.ObjectId, ref: 'Article', default: null },
  submittedDate: { type: Date, default: Date.now },
  // Set once, the first time status transitions to 'accepted' — carried
  // over to the published Article's receivedDate/acceptedDate so real
  // articles can show a genuine review timeline (DOAJ recommends this).
  acceptedDate: { type: Date, default: null },
  similarityCheck: {
    status: { type: String, enum: SIMILARITY_STATUSES, default: 'not_checked' },
    provider: { type: String, default: '', trim: true },
    score: { type: Number, default: null, min: 0, max: 100 },
    reportUrl: { type: String, default: '', trim: true },
    notes: { type: String, default: '', trim: true },
    sentAt: { type: Date, default: null },
    checkedAt: { type: Date, default: null }
  },
  ojsSubmissionId: { type: Number, default: null, index: true },
  ojsUrl: { type: String, default: '' }
}, { timestamps: true });

SubmissionSchema.statics.STATUSES = STATUSES;
SubmissionSchema.statics.SIMILARITY_STATUSES = SIMILARITY_STATUSES;

module.exports = mongoose.model('Submission', SubmissionSchema);
