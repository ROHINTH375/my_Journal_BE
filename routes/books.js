const express = require('express');
const router = express.Router();
const Book = require('../models/Book');

function serializeBook(book, includePrivate = false) {
  const data = {
    _id: book._id,
    slug: book.slug,
    title: book.title,
    subtitle: book.subtitle || '',
    category: book.category,
    authors: book.authors || [],
    isbn: book.isbn || '',
    edition: book.edition || 'First Edition',
    publicationYear: book.publicationYear,
    publishedDate: book.publishedDate || book.createdAt,
    pages: book.pages || null,
    language: book.language || 'English',
    subjects: book.subjects || [],
    synopsis: book.synopsis,
    tableOfContents: book.tableOfContents || [],
    format: book.format || 'E-Book (PDF)',
    openAccess: book.openAccess !== false,
    license: book.license || 'CC BY 4.0',
    licenseUrl: book.licenseUrl || 'https://creativecommons.org/licenses/by/4.0/',
    price: book.price || (book.openAccess !== false ? 'Open Access (Free)' : ''),
    coverUrl: book.coverFileId ? `/api/files/${book.coverFileId}` : null,
    ebookUrl: book.ebookFileId ? `/api/files/${book.ebookFileId}` : null,
    epubUrl: book.epubFileId ? `/api/files/${book.epubFileId}` : null,
  };
  if (includePrivate) {
    data.status = book.status;
    data.createdAt = book.createdAt;
    data.updatedAt = book.updatedAt;
  }
  return data;
}

// @route   GET /api/books
// @desc    List published books/e-books
// @access  Public
router.get('/', async (req, res) => {
  try {
    const filter = { status: 'published' };
    if (req.query.category && req.query.category !== 'all') {
      filter.category = String(req.query.category);
    }
    const books = await Book.find(filter).sort({ publishedDate: -1, createdAt: -1 });
    res.json(books.map((b) => serializeBook(b, false)));
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

// @route   GET /api/books/:slug
// @desc    Get single published book by slug
// @access  Public
router.get('/:slug', async (req, res) => {
  try {
    const book = await Book.findOne({ slug: String(req.params.slug).toLowerCase(), status: 'published' });
    if (!book) return res.status(404).json({ msg: 'Book not found' });
    res.json(serializeBook(book, false));
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

module.exports = { router, serializeBook };
