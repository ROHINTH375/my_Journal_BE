const express = require('express');
const router = express.Router();
const multer = require('multer');
const mongoose = require('mongoose');
const path = require('path');
const auth = require('../middleware/auth');
const Book = require('../models/Book');
const { serializeBook } = require('./books');
const { getBucket, uploadBuffer } = require('../utils/gridfs');
const { verifyFileMagic } = require('../utils/magicBytes');

function validateBookUploads(files) {
  const coverFile = files?.cover?.[0];
  const ebookFile = files?.ebook?.[0];
  const epubFile = files?.epub?.[0];
  if (coverFile) {
    const check = verifyFileMagic(coverFile.buffer, coverFile.originalname, ['.jpg', '.jpeg', '.png', '.webp']);
    if (!check.ok) return { error: `Cover: ${check.msg}` };
  }
  if (ebookFile) {
    const check = verifyFileMagic(ebookFile.buffer, ebookFile.originalname, ['.pdf', '.epub']);
    if (!check.ok) return { error: `E-Book: ${check.msg}` };
  }
  if (epubFile) {
    const check = verifyFileMagic(epubFile.buffer, epubFile.originalname, ['.epub']);
    if (!check.ok) return { error: `EPUB: ${check.msg}` };
  }
  return { coverFile, ebookFile, epubFile };
}

const COVER_MIMETYPES = new Set(['image/jpeg', 'image/pjpeg', 'image/png', 'image/webp']);
const EBOOK_MIMETYPES = new Set([
  'application/pdf',
  'application/epub+zip',
  'application/zip',
  'application/octet-stream',
]);

const bookUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 }, // 50 MB max for PDF/EPUB & high-res cover
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mime = String(file.mimetype || '').toLowerCase();
    if (file.fieldname === 'cover') {
      if (['.jpg', '.jpeg', '.png', '.webp'].includes(ext) && COVER_MIMETYPES.has(mime)) {
        return cb(null, true);
      }
      return cb(new Error('Cover image must be .jpg, .jpeg, .png, or .webp'));
    }
    if (file.fieldname === 'ebook' || file.fieldname === 'epub') {
      if (ext === '.pdf' && mime === 'application/pdf') return cb(null, true);
      if (ext === '.epub' && EBOOK_MIMETYPES.has(mime) && mime !== 'application/pdf') return cb(null, true);
      return cb(new Error('E-Book file must be a valid .pdf or .epub'));
    }
    cb(new Error('Unexpected upload field'));
  },
}).fields([
  { name: 'cover', maxCount: 1 },
  { name: 'ebook', maxCount: 1 },
  { name: 'epub', maxCount: 1 },
]);

function handleUpload(req, res, next) {
  bookUpload(req, res, (err) => {
    if (err) {
      return res.status(400).json({ msg: err.message || 'File upload failed' });
    }
    next();
  });
}

function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

async function ensureUniqueSlug(baseSlug, excludeId = null) {
  const clean = slugify(baseSlug) || `book-${Date.now()}`;
  let candidate = clean;
  let counter = 2;
  while (true) {
    const existing = await Book.findOne({ slug: candidate });
    if (!existing || (excludeId && String(existing._id) === String(excludeId))) {
      return candidate;
    }
    candidate = `${clean}-${counter++}`;
  }
}

async function deleteGridFsFile(fileId) {
  if (!fileId) return;
  try {
    await getBucket().delete(fileId);
  } catch (err) {
    // Ignore missing file during cleanup so record operations remain resilient
  }
}

function parseJsonOrLines(val, fallback = []) {
  if (val === undefined || val === null || val === '') return fallback;
  if (Array.isArray(val)) return val;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        return Array.isArray(parsed) ? parsed : fallback;
      } catch {
        return fallback;
      }
    }
    return trimmed
      .split(/\r?\n|,/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return fallback;
}

function parseToc(val) {
  if (!val) return [];
  if (Array.isArray(val)) return val.map((s) => String(s).trim()).filter(Boolean);
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed.map((s) => String(s).trim()).filter(Boolean);
      } catch {
        // fall through to line split
      }
    }
    return trimmed
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function parseAuthors(val) {
  if (!val) return [];
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      if (Array.isArray(parsed)) val = parsed;
      else return [];
    } catch {
      return [];
    }
  }
  if (!Array.isArray(val)) return [];
  return val
    .map((a) => ({
      name: String(a.name || '').trim(),
      role: ['Author', 'Editor', 'Contributor'].includes(a.role) ? a.role : 'Author',
      affiliation: String(a.affiliation || '').trim(),
    }))
    .filter((a) => a.name);
}

router.use(auth);

// @route   GET /api/admin/books
// @desc    List all books (draft + published) for the Publisher Admin panel
router.get('/', async (req, res) => {
  try {
    const books = await Book.find({}).sort({ updatedAt: -1, createdAt: -1 });
    res.json(books.map((b) => serializeBook(b, true)));
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

// @route   GET /api/admin/books/:id
router.get('/:id', async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ msg: 'Invalid book id' });
    }
    const book = await Book.findById(req.params.id);
    if (!book) return res.status(404).json({ msg: 'Book not found' });
    res.json(serializeBook(book, true));
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

// @route   POST /api/admin/books
// @desc    Create (and optionally publish) a new E-Book / Book
router.post('/', handleUpload, async (req, res) => {
  try {
    const {
      title,
      subtitle,
      slug,
      category,
      authors,
      isbn,
      edition,
      publicationYear,
      pages,
      language,
      subjects,
      synopsis,
      tableOfContents,
      format,
      openAccess,
      license,
      licenseUrl,
      price,
      status,
    } = req.body;

    if (!title || !synopsis) {
      return res.status(400).json({ msg: 'Book title and synopsis are required' });
    }

    const parsedAuthors = parseAuthors(authors);
    if (parsedAuthors.length === 0) {
      return res.status(400).json({ msg: 'At least one author or editor is required' });
    }

    const validated = validateBookUploads(req.files);
    if (validated.error) {
      return res.status(400).json({ msg: validated.error });
    }
    const { coverFile, ebookFile, epubFile } = validated;
    const uniqueSlug = await ensureUniqueSlug(slug || title);

    const coverFileId = coverFile
      ? await uploadBuffer(coverFile.buffer, coverFile.originalname, coverFile.mimetype)
      : null;
    const ebookFileId = ebookFile
      ? await uploadBuffer(ebookFile.buffer, ebookFile.originalname, ebookFile.mimetype)
      : null;
    const epubFileId = epubFile
      ? await uploadBuffer(epubFile.buffer, epubFile.originalname, epubFile.mimetype)
      : null;

    const cleanStatus = status === 'published' ? 'published' : 'draft';
    const isOA = openAccess === undefined ? true : String(openAccess) !== 'false';
    const cleanLicenseUrl = String(
      licenseUrl !== undefined ? licenseUrl : (isOA ? 'https://creativecommons.org/licenses/by/4.0/' : '')
    ).trim();
    if (cleanLicenseUrl && !/^https?:\/\//i.test(cleanLicenseUrl)) {
      return res.status(400).json({ msg: 'License URL must begin with http:// or https://' });
    }
    const yearNum = Number(publicationYear) || new Date().getUTCFullYear();
    const pagesNum = pages ? Number(pages) : null;

    const book = new Book({
      title: String(title).trim(),
      subtitle: String(subtitle || '').trim(),
      slug: uniqueSlug,
      category: Book.CATEGORIES.includes(category) ? category : 'E-Book',
      authors: parsedAuthors,
      isbn: String(isbn || '').trim(),
      edition: String(edition || 'First Edition').trim(),
      publicationYear: yearNum,
      publishedDate: cleanStatus === 'published' ? new Date() : null,
      pages: Number.isFinite(pagesNum) && pagesNum > 0 ? pagesNum : null,
      language: String(language || 'English').trim(),
      subjects: parseJsonOrLines(subjects, []),
      synopsis: String(synopsis).trim(),
      tableOfContents: parseToc(tableOfContents),
      format: Book.FORMATS.includes(format) ? format : 'E-Book (PDF)',
      openAccess: isOA,
      license: String(license || (isOA ? 'CC BY 4.0' : 'All Rights Reserved')).trim(),
      licenseUrl: cleanLicenseUrl,
      price: String(price || (isOA ? 'Open Access (Free)' : '')).trim(),
      coverFileId,
      ebookFileId,
      epubFileId,
      status: cleanStatus,
      createdBy: req.editor?.id || null,
    });

    await book.save();
    res.status(201).json(serializeBook(book, true));
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

// @route   PUT /api/admin/books/:id
// @desc    Update book details and optionally replace cover or e-book files
router.put('/:id', handleUpload, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ msg: 'Invalid book id' });
    }
    const book = await Book.findById(req.params.id);
    if (!book) return res.status(404).json({ msg: 'Book not found' });

    const {
      title,
      subtitle,
      slug,
      category,
      authors,
      isbn,
      edition,
      publicationYear,
      pages,
      language,
      subjects,
      synopsis,
      tableOfContents,
      format,
      openAccess,
      license,
      licenseUrl,
      price,
      status,
    } = req.body;

    if (title !== undefined) book.title = String(title).trim();
    if (subtitle !== undefined) book.subtitle = String(subtitle).trim();
    if (slug !== undefined && String(slug).trim()) {
      book.slug = await ensureUniqueSlug(slug, book._id);
    }
    if (category && Book.CATEGORIES.includes(category)) book.category = category;
    if (authors !== undefined) {
      const parsedAuthors = parseAuthors(authors);
      if (parsedAuthors.length === 0) {
        return res.status(400).json({ msg: 'At least one author or editor is required' });
      }
      book.authors = parsedAuthors;
    }
    if (isbn !== undefined) book.isbn = String(isbn).trim();
    if (edition !== undefined) book.edition = String(edition).trim();
    if (publicationYear !== undefined && Number(publicationYear)) {
      book.publicationYear = Number(publicationYear);
    }
    if (pages !== undefined) {
      const pagesNum = Number(pages);
      book.pages = Number.isFinite(pagesNum) && pagesNum > 0 ? pagesNum : null;
    }
    if (language !== undefined) book.language = String(language).trim();
    if (subjects !== undefined) book.subjects = parseJsonOrLines(subjects, []);
    if (synopsis !== undefined) book.synopsis = String(synopsis).trim();
    if (tableOfContents !== undefined) book.tableOfContents = parseToc(tableOfContents);
    if (format && Book.FORMATS.includes(format)) book.format = format;
    if (openAccess !== undefined) book.openAccess = String(openAccess) !== 'false';
    if (license !== undefined) book.license = String(license).trim();
    if (licenseUrl !== undefined) {
      const cleanLicenseUrl = String(licenseUrl).trim();
      if (cleanLicenseUrl && !/^https?:\/\//i.test(cleanLicenseUrl)) {
        return res.status(400).json({ msg: 'License URL must begin with http:// or https://' });
      }
      book.licenseUrl = cleanLicenseUrl;
    }
    if (price !== undefined) book.price = String(price).trim();

    if (status === 'published' || status === 'draft') {
      if (status === 'published' && !book.publishedDate) {
        book.publishedDate = new Date();
      }
      book.status = status;
    }

    const validated = validateBookUploads(req.files);
    if (validated.error) {
      return res.status(400).json({ msg: validated.error });
    }
    const { coverFile, ebookFile, epubFile } = validated;

    if (coverFile) {
      const oldId = book.coverFileId;
      book.coverFileId = await uploadBuffer(coverFile.buffer, coverFile.originalname, coverFile.mimetype);
      await deleteGridFsFile(oldId);
    }
    if (ebookFile) {
      const oldId = book.ebookFileId;
      book.ebookFileId = await uploadBuffer(ebookFile.buffer, ebookFile.originalname, ebookFile.mimetype);
      await deleteGridFsFile(oldId);
    }
    if (epubFile) {
      const oldId = book.epubFileId;
      book.epubFileId = await uploadBuffer(epubFile.buffer, epubFile.originalname, epubFile.mimetype);
      await deleteGridFsFile(oldId);
    }

    await book.save();
    res.json(serializeBook(book, true));
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

// @route   PATCH /api/admin/books/:id/status
router.patch('/:id/status', async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ msg: 'Invalid book id' });
    }
    const book = await Book.findById(req.params.id);
    if (!book) return res.status(404).json({ msg: 'Book not found' });
    const next = req.body.status === 'published' ? 'published' : 'draft';
    if (next === 'published' && !book.publishedDate) {
      book.publishedDate = new Date();
    }
    book.status = next;
    await book.save();
    res.json(serializeBook(book, true));
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

// @route   DELETE /api/admin/books/:id
router.delete('/:id', async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ msg: 'Invalid book id' });
    }
    const book = await Book.findById(req.params.id);
    if (!book) return res.status(404).json({ msg: 'Book not found' });
    await deleteGridFsFile(book.coverFileId);
    await deleteGridFsFile(book.ebookFileId);
    await deleteGridFsFile(book.epubFileId);
    await book.deleteOne();
    res.json({ msg: 'Book deleted' });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

module.exports = router;
