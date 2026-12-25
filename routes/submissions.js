const express = require('express');
const crypto = require('crypto');
const mongoose = require('mongoose');
const router = express.Router();
const Submission = require('../models/Submission');
const upload = require('../utils/upload');
const { verifyFileMagic } = require('../utils/magicBytes');
const { uploadBuffer } = require('../utils/gridfs');
const userAuth = require('../middleware/userAuth');
const { requireRole } = userAuth;
const { pushSubmissionToOjs, normalizeArticleType } = require('../utils/ojs');
const { notifyEditors } = require('../utils/notify');
const { trySendEmail, sendSubmissionReceivedEmail } = require('../utils/email');
const KEYWORDS = require('../config/keywords');

function generateReferenceId() {
  const year = new Date().getFullYear();
  const rand = crypto.randomInt(1000, 10000);
  return `CF-${year}-${rand}`;
}

// @route   POST api/submissions
// @desc    Submit a manuscript (multipart: manuscript file + JSON fields)
// @access  Author only — submissions are tied to the account that made them
router.post('/', userAuth, requireRole('author'), upload.single('manuscript'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ msg: 'Manuscript file is required' });
    }

    const { title, abstract, keywords, authors, correspondingAuthor, coverLetter, articleType } = req.body;

    if (!title || !abstract || !authors || !correspondingAuthor) {
      return res.status(400).json({ msg: 'title, abstract, authors, and correspondingAuthor are required' });
    }

    let parsedAuthors, parsedCorresponding, parsedKeywords;
    try {
      parsedAuthors = typeof authors === 'string' ? JSON.parse(authors) : authors;
      parsedCorresponding = typeof correspondingAuthor === 'string' ? JSON.parse(correspondingAuthor) : correspondingAuthor;
      parsedKeywords = keywords ? (typeof keywords === 'string' ? JSON.parse(keywords) : keywords) : [];
    } catch (err) {
      return res.status(400).json({ msg: 'authors, correspondingAuthor, and keywords must be valid JSON' });
    }

    if (!Array.isArray(parsedAuthors) || parsedAuthors.length === 0) {
      return res.status(400).json({ msg: 'At least one author is required' });
    }
    const corrEmail = String(parsedCorresponding?.email || '').trim();
    if (!parsedCorresponding?.name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(corrEmail)) {
      return res.status(400).json({ msg: 'A valid correspondingAuthor name and email are required' });
    }

    const magicCheck = verifyFileMagic(req.file.buffer, req.file.originalname, ['.pdf', '.doc', '.docx']);
    if (!magicCheck.ok) {
      return res.status(400).json({ msg: magicCheck.msg });
    }

    const cleanKeywords = Array.isArray(parsedKeywords)
      ? parsedKeywords.map((k) => String(k).trim()).filter((k) => KEYWORDS.includes(k)).slice(0, 8)
      : [];
    const normalizedType = normalizeArticleType(articleType);

    const manuscriptFileId = await uploadBuffer(req.file.buffer, req.file.originalname, req.file.mimetype);

    let referenceId = generateReferenceId();
    while (await Submission.findOne({ referenceId })) {
      referenceId = generateReferenceId();
    }

    const submission = new Submission({
      title,
      abstract,
      keywords: cleanKeywords,
      articleType: ['Original Research Article', 'Review Article', 'Perspective Article'].includes(normalizedType)
        ? normalizedType
        : 'Original Research Article',
      authors: parsedAuthors,
      correspondingAuthor: parsedCorresponding,
      coverLetter: coverLetter || '',
      manuscriptFileId,
      author: req.user.id,
      referenceId
    });

    await submission.save();

    await notifyEditors({
      io: req.app.get('io'),
      type: 'submission_received',
      title: 'New manuscript submitted',
      body: `${submission.referenceId}: ${submission.title}`,
      link: `/admin/submission?id=${submission._id}`
    });

    const feBase = (process.env.FRONTEND_URL || process.env.CLIENT_URL || 'https://crossfieldjournal.org').replace(/\/+$/, '');
    await trySendEmail(() =>
      sendSubmissionReceivedEmail(
        parsedCorresponding.email,
        submission.referenceId,
        submission.title,
        `${feBase}/dashboard`
      )
    );

    let ojsWarning = null;
    try {
      const ojsResult = await pushSubmissionToOjs({
        title,
        abstract,
        keywords: cleanKeywords,
        articleType: submission.articleType,
        authors: parsedAuthors,
        fileBuffer: req.file.buffer,
        fileName: req.file.originalname,
        mimeType: req.file.mimetype
      });
      if (ojsResult) {
        submission.ojsSubmissionId = ojsResult.ojsSubmissionId;
        submission.ojsUrl = ojsResult.ojsUrl;
        await submission.save();
      }
    } catch (ojsErr) {
      // Submission is already saved in MongoDB; surface OJS forwarding issues
      // without discarding the author's submission.
      console.error('OJS submission forwarding failed:', ojsErr.message);
      ojsWarning = ojsErr.message;
    }

    res.status(201).json({
      referenceId: submission.referenceId,
      articleType: submission.articleType,
      keywords: submission.keywords,
      ojsSubmissionId: submission.ojsSubmissionId || null,
      ojsUrl: submission.ojsUrl || null,
      ...(ojsWarning ? { ojsWarning } : {})
    });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

// @route   POST api/submissions/:id/revise
// @desc    Upload a revised manuscript when status is revision_requested
// @access  Author only (must own the submission)
router.post('/:id/revise', userAuth, requireRole('author'), upload.single('manuscript'), async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ msg: 'Invalid submission id' });
    }
    if (!req.file) {
      return res.status(400).json({ msg: 'Revised manuscript file is required' });
    }
    const magicCheck = verifyFileMagic(req.file.buffer, req.file.originalname, ['.pdf', '.doc', '.docx']);
    if (!magicCheck.ok) {
      return res.status(400).json({ msg: magicCheck.msg });
    }

    const submission = await Submission.findOne({ _id: req.params.id, author: req.user.id });
    if (!submission) {
      return res.status(404).json({ msg: 'Submission not found' });
    }
    if (submission.status !== 'revision_requested') {
      return res.status(400).json({ msg: 'Revisions can only be uploaded when revision_requested' });
    }

    const newFileId = await uploadBuffer(req.file.buffer, req.file.originalname, req.file.mimetype);
    const responseNote = String(req.body?.note || '').trim();

    submission.revisionHistory.push({
      fileId: submission.manuscriptFileId,
      uploadedAt: new Date(),
      note: responseNote || `Previous version replaced on revision ${(submission.revisionCount || 0) + 1}`
    });
    submission.manuscriptFileId = newFileId;
    submission.revisionCount = (submission.revisionCount || 0) + 1;
    submission.status = 'under_review';
    submission.notes.push({
      by: 'Author',
      text: responseNote
        ? `Revision #${submission.revisionCount} uploaded: ${responseNote}`
        : `Revision #${submission.revisionCount} uploaded by author.`
    });

    await submission.save();

    await notifyEditors({
      io: req.app.get('io'),
      editorId: submission.assignedEditor,
      type: 'revision_submitted',
      title: 'Revised manuscript uploaded',
      body: `${submission.referenceId}: Revision #${submission.revisionCount}`,
      link: `/admin/submission?id=${submission._id}`
    });

    res.json(submission);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

module.exports = router;
