const mongoose = require('mongoose');
const AuthorSchema = require('./AuthorSchema');

const ArticleSchema = new mongoose.Schema({
  slug: { type: String, required: true, unique: true },
  title: { type: String, required: true },
  authors: { type: [AuthorSchema], required: true },
  abstract: { type: String, required: true },
  abstractExcerpt: { type: String, required: true },
  keywords: { type: [String], default: [] },
  doi: { type: String, default: '' },
  articleType: { type: String, default: 'Original Research Article' },
  openAccess: { type: Boolean, default: true },
  license: { type: String, default: 'CC BY 4.0' },
  licenseUrl: { type: String, default: 'https://creativecommons.org/licenses/by/4.0/' },
  issue: { type: mongoose.Schema.Types.ObjectId, ref: 'Issue', required: true },
  articleNumber: { type: Number, required: true },
  pages: { type: String, required: true },
  // Optional — only present on articles published through the real
  // submission workflow (not the earlier seed data), so the article page
  // can show a genuine Received/Accepted/Published timeline where it exists.
  receivedDate: { type: Date, default: null },
  acceptedDate: { type: Date, default: null },
  publishedDate: { type: Date, required: true },
  fileId: { type: mongoose.Schema.Types.ObjectId, default: null },
  ojsSubmissionId: { type: Number, default: null, index: true },
  ojsPdfUrl: { type: String, default: '' },
  ojsUrl: { type: String, default: '' }
}, { timestamps: true });

ArticleSchema.index({ issue: 1, articleNumber: 1 }, { unique: true });

module.exports = mongoose.model('Article', ArticleSchema);
