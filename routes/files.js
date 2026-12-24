const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const Article = require('../models/Article');
const Book = require('../models/Book');
const Submission = require('../models/Submission');
const ReviewAssignment = require('../models/ReviewAssignment');
const { getBucket } = require('../utils/gridfs');

const SAFE_INLINE_TYPES = new Set([
  'application/pdf',
  'application/epub+zip',
  'image/jpeg',
  'image/png',
  'image/webp',
]);

async function isFilePublic(fileId) {
  const [articlePub, bookPub] = await Promise.all([
    Article.exists({ fileId }),
    Book.exists({
      status: 'published',
      $or: [{ coverFileId: fileId }, { ebookFileId: fileId }, { epubFileId: fileId }],
    }),
  ]);
  return Boolean(articlePub || bookPub);
}

async function authorizePrivateFile(req, fileId) {
  const editorToken = req.cookies?.token || req.header('x-auth-token');
  if (editorToken) {
    try {
      const decoded = jwt.verify(editorToken, process.env.JWT_SECRET);
      if (decoded?.editor?.id) return { ok: true };
    } catch {
      // fall through to user token check
    }
  }

  const userToken = req.cookies?.user_token || req.header('x-user-auth-token');
  if (!userToken) {
    return { ok: false, status: 401, msg: 'Authentication required to access this file' };
  }

  let userId;
  try {
    const decoded = jwt.verify(userToken, process.env.JWT_SECRET);
    userId = decoded?.user?.id;
  } catch {
    return { ok: false, status: 401, msg: 'Token is not valid' };
  }
  if (!userId) {
    return { ok: false, status: 401, msg: 'Token is not valid' };
  }

  const submission = await Submission.findOne({
    $or: [{ manuscriptFileId: fileId }, { 'revisionHistory.fileId': fileId }],
  }).select('_id author');

  if (!submission) {
    return { ok: false, status: 403, msg: 'Access denied' };
  }
  if (submission.author && String(submission.author) === String(userId)) {
    return { ok: true };
  }

  const assigned = await ReviewAssignment.exists({
    submission: submission._id,
    reviewer: userId,
    status: { $ne: 'declined' },
  });
  if (assigned) return { ok: true };

  return { ok: false, status: 403, msg: 'Access denied' };
}

// @route   GET api/files/:id
// @desc    Stream a stored file by id (public for published articles/books; auth-checked for unpublished drafts/manuscripts)
// @access  Public (published) / Private (unpublished)
router.get('/:id', async (req, res) => {
  let fileId;
  try {
    fileId = new mongoose.Types.ObjectId(req.params.id);
  } catch (err) {
    return res.status(400).json({ msg: 'Invalid file id' });
  }

  try {
    const files = await getBucket().find({ _id: fileId }).toArray();
    if (!files.length) {
      return res.status(404).json({ msg: 'File not found' });
    }

    const publicAllowed = await isFilePublic(fileId);
    if (!publicAllowed) {
      const authResult = await authorizePrivateFile(req, fileId);
      if (!authResult.ok) {
        return res.status(authResult.status).json({ msg: authResult.msg });
      }
    }

    const file = files[0];
    const safeFilename = String(file.filename || 'file').replace(/["\r\n]/g, '');
    const contentType = String(file.contentType || 'application/octet-stream').toLowerCase();
    const disposition = SAFE_INLINE_TYPES.has(contentType) ? 'inline' : 'attachment';

    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Type', file.contentType || 'application/octet-stream');
    res.set('Content-Disposition', `${disposition}; filename="${safeFilename}"`);
    getBucket().openDownloadStream(fileId).on('error', () => res.status(404).end()).pipe(res);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

module.exports = router;
