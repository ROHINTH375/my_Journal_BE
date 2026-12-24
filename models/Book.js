const mongoose = require('mongoose');

const BOOK_CATEGORIES = [
  'E-Book',
  'Research Monograph',
  'Academic Textbook',
  'Reference Book',
  'Edited Volume',
];

const BOOK_FORMATS = [
  'E-Book (PDF)',
  'E-Book (EPUB)',
  'E-Book (PDF & EPUB)',
  'Print & E-Book',
];

const BookAuthorSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    role: { type: String, enum: ['Author', 'Editor', 'Contributor'], default: 'Author' },
    affiliation: { type: String, default: '', trim: true },
  },
  { _id: false }
);

const BookSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    subtitle: { type: String, default: '', trim: true },
    slug: { type: String, required: true, unique: true, trim: true, lowercase: true },
    category: { type: String, enum: BOOK_CATEGORIES, default: 'E-Book' },
    authors: { type: [BookAuthorSchema], default: [] },
    isbn: { type: String, default: '', trim: true },
    edition: { type: String, default: 'First Edition', trim: true },
    publicationYear: { type: Number, default: () => new Date().getUTCFullYear() },
    publishedDate: { type: Date, default: null },
    pages: { type: Number, default: null },
    language: { type: String, default: 'English', trim: true },
    subjects: { type: [String], default: [] },
    synopsis: { type: String, required: true, trim: true },
    tableOfContents: { type: [String], default: [] },
    format: { type: String, enum: BOOK_FORMATS, default: 'E-Book (PDF)' },
    openAccess: { type: Boolean, default: true },
    license: { type: String, default: 'CC BY 4.0', trim: true },
    licenseUrl: {
      type: String,
      default: 'https://creativecommons.org/licenses/by/4.0/',
      trim: true,
    },
    price: { type: String, default: 'Open Access (Free)', trim: true },
    coverFileId: { type: mongoose.Schema.Types.ObjectId, default: null },
    ebookFileId: { type: mongoose.Schema.Types.ObjectId, default: null },
    epubFileId: { type: mongoose.Schema.Types.ObjectId, default: null },
    status: { type: String, enum: ['draft', 'published'], default: 'draft' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Editor', default: null },
  },
  { timestamps: true }
);

BookSchema.statics.CATEGORIES = BOOK_CATEGORIES;
BookSchema.statics.FORMATS = BOOK_FORMATS;

module.exports = mongoose.model('Book', BookSchema);
