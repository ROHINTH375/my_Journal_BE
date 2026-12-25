const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const auth = require('../middleware/auth');
const Editor = require('../models/Editor');
const Submission = require('../models/Submission');
const Article = require('../models/Article');
const Issue = require('../models/Issue');
const User = require('../models/User');
const ReviewAssignment = require('../models/ReviewAssignment');
const BoardMember = require('../models/BoardMember');
const { getBucket } = require('../utils/gridfs');
const { notify } = require('../utils/notify');
const {
  sendReviewerAssignedEmail,
  sendEditorialDecisionEmail,
  trySendEmail,
} = require('../utils/email');
const { syncFromOjs, normalizeArticleType } = require('../utils/ojs');
const { buildCrossrefDepositXml } = require('../utils/crossref');

async function triggerSiteRebuild() {
  const cfHook = process.env.CLOUDFLARE_DEPLOY_HOOK_URL;
  if (cfHook) {
    const cfRes = await fetch(cfHook, { method: 'POST' });
    if (!cfRes.ok) {
      const text = await cfRes.text();
      throw new Error(`Cloudflare deploy hook failed (${cfRes.status}): ${text}`);
    }
    return { provider: 'cloudflare', triggered: true };
  }

  const token = process.env.GITHUB_DISPATCH_TOKEN;
  const repo = process.env.GITHUB_DISPATCH_REPO || 'ROHINTH375/my_Journal_FE';
  const workflow = process.env.GITHUB_DISPATCH_WORKFLOW || 'deploy.yml';
  if (!token) return { provider: null, triggered: false };

  const ghRes = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/${workflow}/dispatches`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ ref: 'main' })
  });
  if (!ghRes.ok) {
    const text = await ghRes.text();
    throw new Error(`GitHub dispatch failed (${ghRes.status}): ${text}`);
  }
  return { provider: 'github', triggered: true };
}

router.use(auth);

function slugify(title) {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

function matchesSubmissionSearch(sub, rawQuery) {
  const tokens = String(rawQuery || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  const sim = sub.similarityCheck || {};
  const haystack = [
    sub.referenceId,
    sub.ojsSubmissionId ? `ojs-${sub.ojsSubmissionId} ${sub.ojsSubmissionId}` : '',
    sub.title,
    sub.abstract,
    sub.articleType,
    sub.status,
    sub.status ? sub.status.replace(/_/g, ' ') : '',
    sim.status,
    sim.status ? sim.status.replace(/_/g, ' ') : '',
    sim.provider,
    sim.score !== null && sim.score !== undefined ? `${sim.score}%` : '',
    sim.notes,
    ...(sub.keywords || []),
    ...(sub.authors || []).flatMap((a) => [a.name, a.affiliation, a.country, a.email]),
    sub.correspondingAuthor?.name,
    sub.correspondingAuthor?.email,
    sub.correspondingAuthor?.phone,
    ...(sub.notes || []).map((n) => n.text),
    sub.submittedDate ? new Date(sub.submittedDate).toISOString().slice(0, 10) : '',
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return tokens.every((t) => haystack.includes(t));
}

// @route   GET api/admin/submissions
// @desc    List submissions, optional ?status= and ?q= multi-term filter
router.get('/submissions', async (req, res) => {
  try {
    const filter = {};
    if (req.query.status) filter.status = String(req.query.status);
    const submissions = await Submission.find(filter)
      .populate('assignedEditor', 'name email')
      .sort({ submittedDate: -1 });
    if (req.query.q && String(req.query.q).trim()) {
      return res.json(submissions.filter((s) => matchesSubmissionSearch(s, req.query.q)));
    }
    res.json(submissions);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

// @route   GET api/admin/submissions/:id
router.get('/submissions/:id', async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ msg: 'Invalid submission id' });
    }
    const submission = await Submission.findById(req.params.id)
      .populate('assignedEditor', 'name email')
      .populate('articleId');
    if (!submission) return res.status(404).json({ msg: 'Submission not found' });
    res.json(submission);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

// @route   PATCH api/admin/submissions/:id
// @desc    Update status, append a review note, or (re)assign an editor
router.patch('/submissions/:id', async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ msg: 'Invalid submission id' });
    }
    const submission = await Submission.findById(req.params.id);
    if (!submission) return res.status(404).json({ msg: 'Submission not found' });

    const { status, note, assignedEditor, articleType } = req.body;

    const statusChanged = status && status !== submission.status;

    if (status) {
      if (!Submission.STATUSES.includes(status)) {
        return res.status(400).json({ msg: `status must be one of ${Submission.STATUSES.join(', ')}` });
      }
      if (submission.status === 'published') {
        return res.status(400).json({ msg: 'Published submissions cannot change workflow status directly' });
      }
      if (status === 'published') {
        return res.status(400).json({ msg: 'Use POST /api/admin/submissions/:id/publish to publish' });
      }
      submission.status = status;
      if (status === 'accepted' && !submission.acceptedDate) {
        submission.acceptedDate = new Date();
      } else if (status !== 'accepted') {
        submission.acceptedDate = null;
      }
    }

    if (articleType) {
      submission.articleType = normalizeArticleType(articleType);
    }

    if (note) {
      submission.notes.push({ by: req.editor.id, text: note });
    }

    if (assignedEditor !== undefined) {
      if (assignedEditor) {
        if (!mongoose.Types.ObjectId.isValid(assignedEditor)) {
          return res.status(400).json({ msg: 'Invalid assignedEditor id' });
        }
        const editorExists = await Editor.exists({ _id: assignedEditor });
        if (!editorExists) {
          return res.status(400).json({ msg: 'Assigned editor account not found' });
        }
        submission.assignedEditor = assignedEditor;
      } else {
        submission.assignedEditor = null;
      }
    } else if (!submission.assignedEditor) {
      submission.assignedEditor = req.editor.id;
    }

    await submission.save();

    if (statusChanged && submission.author) {
      await notify({
        io: req.app.get('io'),
        recipientType: 'User',
        recipient: submission.author,
        type: 'submission_status_changed',
        title: 'Your submission status changed',
        body: `"${submission.title}" is now ${status.replace(/_/g, ' ')}`,
        link: '/dashboard'
      });
    }

    if (statusChanged && submission.correspondingAuthor?.email) {
      const feBase = (process.env.FRONTEND_URL || process.env.CLIENT_URL || 'https://crossfieldjournal.org').replace(/\/+$/, '');
      await trySendEmail(() =>
        sendEditorialDecisionEmail(
          submission.correspondingAuthor.email,
          submission.referenceId,
          submission.title,
          status,
          note || '',
          `${feBase}/dashboard`
        )
      );
    }

    res.json(submission);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

// @route   PATCH api/admin/submissions/:id/similarity
// @desc    Record pre-review similarity / plagiarism check screening status & percentage
router.patch('/submissions/:id/similarity', async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ msg: 'Invalid submission id' });
    }
    const submission = await Submission.findById(req.params.id);
    if (!submission) return res.status(404).json({ msg: 'Submission not found' });

    const { status, provider, score, reportUrl, notes } = req.body || {};
    const validStatuses = Submission.SIMILARITY_STATUSES || ['not_checked', 'sent_for_check', 'passed', 'flagged'];
    if (!status || !validStatuses.includes(status)) {
      return res.status(400).json({ msg: `status must be one of ${validStatuses.join(', ')}` });
    }

    let cleanScore = null;
    if (score !== undefined && score !== null && score !== '') {
      const n = Number(score);
      if (!Number.isFinite(n) || n < 0 || n > 100) {
        return res.status(400).json({ msg: 'Similarity score must be a percentage between 0 and 100' });
      }
      cleanScore = Math.round(n * 10) / 10;
    }

    const cleanReportUrl = String(reportUrl || '').trim();
    if (cleanReportUrl && !/^https?:\/\//i.test(cleanReportUrl)) {
      return res.status(400).json({ msg: 'Report URL must begin with http:// or https://' });
    }

    const prev = submission.similarityCheck || {};
    const cleanProvider = String(provider !== undefined ? provider : prev.provider || '').trim();
    const cleanNotes = String(notes !== undefined ? notes : prev.notes || '').trim();
    const now = new Date();

    let sentAt = prev.sentAt || null;
    let checkedAt = prev.checkedAt || null;
    if (status === 'sent_for_check') {
      sentAt = now;
    } else if (status === 'passed' || status === 'flagged') {
      if (!sentAt) sentAt = now;
      checkedAt = now;
    } else if (status === 'not_checked') {
      sentAt = null;
      checkedAt = null;
      cleanScore = null;
    }

    submission.similarityCheck = {
      status,
      provider: cleanProvider,
      score: cleanScore,
      reportUrl: cleanReportUrl,
      notes: cleanNotes,
      sentAt,
      checkedAt,
    };

    if (!submission.assignedEditor) {
      submission.assignedEditor = req.editor.id;
    }

    const scoreSuffix = cleanScore !== null ? ` (${cleanScore}% similarity)` : '';
    const providerSuffix = cleanProvider ? ` via ${cleanProvider}` : '';
    const noteSuffix = cleanNotes ? ` — ${cleanNotes}` : '';
    submission.notes.push({
      by: req.editor.id,
      text: `Similarity check: ${status.replace(/_/g, ' ')}${scoreSuffix}${providerSuffix}${noteSuffix}`,
    });

    await submission.save();
    res.json(submission);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

// @route   POST api/admin/submissions/:id/publish
// @desc    Turn an accepted submission into a published Article
router.post('/submissions/:id/publish', async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ msg: 'Invalid submission id' });
    }
    const submission = await Submission.findById(req.params.id);
    if (!submission) return res.status(404).json({ msg: 'Submission not found' });
    if (submission.status !== 'accepted') {
      return res.status(400).json({ msg: 'Only an accepted submission can be published' });
    }

    const { issueId, articleNumber, pages, doi, publishedDate, abstractExcerpt, articleType } = req.body;
    if (!issueId || !articleNumber || !pages) {
      return res.status(400).json({ msg: 'issueId, articleNumber, and pages are required' });
    }

    const issue = await Issue.findById(issueId);
    if (!issue) return res.status(400).json({ msg: 'Issue not found' });

    const baseSlug = slugify(submission.title);
    let uniqueSlug = baseSlug;
    let suffix = 2;
    while (await Article.findOne({ slug: uniqueSlug })) {
      uniqueSlug = `${baseSlug}-${suffix++}`;
    }

    const article = new Article({
      slug: uniqueSlug,
      title: submission.title,
      authors: submission.authors,
      abstract: submission.abstract,
      abstractExcerpt: abstractExcerpt || `${submission.abstract.slice(0, 220)}...`,
      keywords: submission.keywords,
      doi: doi || '',
      articleType: normalizeArticleType(articleType || submission.articleType),
      openAccess: true,
      license: 'CC BY 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
      issue: issue._id,
      articleNumber,
      pages,
      receivedDate: submission.submittedDate,
      acceptedDate: submission.acceptedDate,
      publishedDate: publishedDate ? new Date(publishedDate) : new Date(),
      fileId: submission.manuscriptFileId
    });

    await article.save();

    submission.status = 'published';
    submission.articleId = article._id;
    await submission.save();

    if (submission.author) {
      await notify({
        io: req.app.get('io'),
        recipientType: 'User',
        recipient: submission.author,
        type: 'submission_published',
        title: 'Your article has been published',
        body: `${submission.title} is now published`,
        link: `/article/${article.slug}/`
      });
    }

    const rebuild = await triggerSiteRebuild().catch((e) => ({ triggered: false, error: e.message }));
    res.status(201).json({ ...article.toObject(), rebuildTriggered: Boolean(rebuild.triggered) });
  } catch (err) {
    console.error(err.message);
    if (err.code === 11000) {
      return res.status(400).json({ msg: 'That article number is already used in this issue' });
    }
    res.status(500).send('Server error');
  }
});

// @route   GET api/admin/reviewers
// @desc    List reviewer accounts with keyword matching & workload counts
router.get('/reviewers', async (req, res) => {
  try {
    const reviewers = await User.find({ role: 'reviewer' }).select('name email affiliation country keywords');
    const counts = await ReviewAssignment.aggregate([
      {
        $group: {
          _id: '$reviewer',
          activeAssignments: {
            $sum: { $cond: [{ $in: ['$status', ['invited', 'accepted']] }, 1, 0] }
          },
          completedReviews: {
            $sum: { $cond: [{ $eq: ['$status', 'completed'] }, 1, 0] }
          }
        }
      }
    ]);
    const countMap = new Map(counts.map((c) => [String(c._id), c]));

    let paperKeywords = [];
    if (req.query.submissionId) {
      if (!mongoose.Types.ObjectId.isValid(req.query.submissionId)) {
        return res.status(400).json({ msg: 'Invalid submissionId' });
      }
      const sub = await Submission.findById(req.query.submissionId).select('keywords');
      if (sub && Array.isArray(sub.keywords)) {
        paperKeywords = sub.keywords;
      }
    }
    const paperKwLower = new Set(paperKeywords.map((k) => k.toLowerCase()));

    const enriched = reviewers.map((r) => {
      const obj = r.toObject();
      const stats = countMap.get(String(r._id)) || { activeAssignments: 0, completedReviews: 0 };
      const matchedKeywords = (obj.keywords || []).filter((k) => paperKwLower.has(k.toLowerCase()));
      return {
        ...obj,
        activeAssignments: stats.activeAssignments,
        completedReviews: stats.completedReviews,
        matchedKeywords,
        matchCount: matchedKeywords.length,
      };
    });

    enriched.sort((a, b) => b.matchCount - a.matchCount || a.activeAssignments - b.activeAssignments);

    if (req.query.submissionId) {
      const availableMatchedReviewers = enriched.filter((r) => r.matchCount > 0).length;
      return res.json({
        reviewers: enriched,
        summary: {
          totalReviewers: enriched.length,
          availableMatchedReviewers,
          paperKeywords,
        },
      });
    }

    res.json(enriched);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

// @route   GET api/admin/submissions/:id/reviewers
// @desc    List reviewer assignments for a submission
router.get('/submissions/:id/reviewers', async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ msg: 'Invalid submission id' });
    }
    const assignments = await ReviewAssignment.find({ submission: req.params.id })
      .populate('reviewer', 'name email affiliation keywords')
      .sort({ assignedDate: -1 });
    res.json(assignments);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

// @route   POST api/admin/submissions/:id/reviewers
// @desc    Assign a reviewer to a submission
router.post('/submissions/:id/reviewers', async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ msg: 'Invalid submission id' });
    }
    const submission = await Submission.findById(req.params.id);
    if (!submission) return res.status(404).json({ msg: 'Submission not found' });
    if (['rejected', 'published'].includes(submission.status)) {
      return res.status(400).json({ msg: `Cannot assign reviewers to a ${submission.status} submission` });
    }

    const { reviewerId, deadlineDays, dueDate, allowFlagged } = req.body;
    if (!reviewerId) return res.status(400).json({ msg: 'reviewerId is required' });
    if (!mongoose.Types.ObjectId.isValid(reviewerId)) {
      return res.status(400).json({ msg: 'Invalid reviewerId' });
    }
    if (submission.similarityCheck?.status === 'flagged' && !allowFlagged) {
      return res.status(400).json({
        msg: 'Similarity check is flagged. Resolve or pass similarity check before assigning reviewers (or confirm allowFlagged).'
      });
    }

    const reviewer = await User.findOne({ _id: reviewerId, role: 'reviewer' });
    if (!reviewer) return res.status(400).json({ msg: 'Reviewer not found' });

    const now = new Date();
    let computedDueDate;
    if (dueDate) {
      computedDueDate = new Date(dueDate);
    } else {
      const days = Math.max(1, Math.min(90, Number(deadlineDays) || 14));
      computedDueDate = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
    }

    const assignment = await ReviewAssignment.create({
      submission: submission._id,
      reviewer: reviewer._id,
      assignedDate: now,
      dueDate: Number.isNaN(computedDueDate.getTime())
        ? new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000)
        : computedDueDate
    });

    if (!submission.assignedEditor) {
      submission.assignedEditor = req.editor.id;
    }
    if (submission.status === 'submitted') {
      submission.status = 'under_review';
    }
    await submission.save();

    await notify({
      io: req.app.get('io'),
      recipientType: 'User',
      recipient: reviewer._id,
      type: 'reviewer_assigned',
      title: 'You have been assigned a manuscript to review',
      body: submission.title,
      link: '/dashboard'
    });

    try {
      const feBase = (process.env.FRONTEND_URL || process.env.CLIENT_URL || 'http://localhost:3000').replace(/\/+$/, '');
      await sendReviewerAssignedEmail(reviewer.email, submission.title, `${feBase}/dashboard`);
    } catch (emailErr) {
      // Assignment itself succeeded (DB + in-app notification) — a failed
      // email shouldn't roll that back, just surface it in the response.
      console.error('Reviewer assignment email failed:', emailErr.message);
      return res.status(201).json({ assignment, emailWarning: emailErr.message });
    }

    res.status(201).json(assignment);
  } catch (err) {
    console.error(err.message);
    if (err.code === 11000) {
      return res.status(400).json({ msg: 'That reviewer is already assigned to this submission' });
    }
    res.status(500).send('Server error');
  }
});

// @route   POST api/admin/issues
router.post('/issues', async (req, res) => {
  try {
    const { slug, volume, number, year, season, label, isCurrent } = req.body;
    if (!slug || !volume || !number || !year || !season || !label) {
      return res.status(400).json({ msg: 'slug, volume, number, year, season, and label are required' });
    }

    if (isCurrent) {
      await Issue.updateMany({}, { isCurrent: false });
    }

    const issue = new Issue({ slug, volume, number, year, season, label, isCurrent: !!isCurrent });
    await issue.save();
    res.status(201).json(issue);
  } catch (err) {
    console.error(err.message);
    if (err.code === 11000) {
      return res.status(400).json({ msg: 'An issue with that slug already exists' });
    }
    res.status(500).send('Server error');
  }
});

// @route   POST api/admin/rebuild-site
// @desc    Trigger a Cloudflare Workers deploy hook (or GitHub Actions fallback)
router.post('/rebuild-site', async (req, res) => {
  try {
    const result = await triggerSiteRebuild();
    if (!result.triggered) {
      return res.status(501).json({
        msg: 'Set CLOUDFLARE_DEPLOY_HOOK_URL (or GITHUB_DISPATCH_TOKEN) on the backend to enable automatic rebuilds.'
      });
    }
    res.json({ msg: `Rebuild triggered (${result.provider})`, provider: result.provider });
  } catch (err) {
    console.error('Site rebuild trigger failed:', err.message);
    res.status(502).json({ msg: err.message || 'Failed to trigger rebuild' });
  }
});

// @route   POST api/admin/ojs/sync
// @desc    Pull published issues and articles from OJS into MongoDB
router.post('/ojs/sync', async (req, res) => {
  try {
    const forceRefreshFiles = Boolean(req.body?.forceRefreshFiles);
    const result = await syncFromOjs({ forceRefreshFiles });
    const rebuild = result.articlesSynced > 0
      ? await triggerSiteRebuild().catch((e) => ({ triggered: false, error: e.message }))
      : { triggered: false };
    res.json({ ...result, rebuildTriggered: Boolean(rebuild.triggered) });
  } catch (err) {
    console.error('OJS sync failed:', err.message);
    res.status(err.status || 500).json({ msg: err.message });
  }
});

// @route   POST api/admin/crossref/export
// @desc    Generate Crossref 5.3.1 XML for an issue pointing DOIs to frontend article URLs
router.post('/crossref/export', async (req, res) => {
  try {
    const { issueSlug, doiPrefix, eIssn, depositorName, depositorEmail, assignMissing } = req.body || {};
    if (!issueSlug) {
      return res.status(400).json({ msg: 'issueSlug is required' });
    }

    const issue = await Issue.findOne({ slug: String(issueSlug) });
    if (!issue) {
      return res.status(404).json({ msg: 'Issue not found' });
    }

    const articles = await Article.find({ issue: issue._id }).sort({ articleNumber: 1, publishedDate: 1 });
    const feBase = (process.env.FRONTEND_URL || process.env.CLIENT_URL || 'https://crossfieldjournal.org').replace(/\/+$/, '');

    const { xml, batchId, assignedDois } = buildCrossrefDepositXml({
      issue,
      articles,
      doiPrefix,
      eIssn,
      frontendUrl: feBase,
      depositorName: depositorName || 'CrossField Publishers',
      depositorEmail: depositorEmail || 'editor@crossfieldjournal.org',
    });

    if (assignMissing) {
      let updatedCount = 0;
      for (let i = 0; i < articles.length; i++) {
        if (!articles[i].doi && assignedDois[i]?.doi) {
          articles[i].doi = assignedDois[i].doi;
          await articles[i].save();
          updatedCount++;
        }
      }
      if (updatedCount > 0) {
        await triggerSiteRebuild().catch(() => {});
      }
    }

    res.set('Content-Type', 'application/xml; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="${issue.slug}-crossref-${batchId}.xml"`);
    res.send(xml);
  } catch (err) {
    console.error('Crossref XML export failed:', err.message);
    res.status(err.status || 500).json({ msg: err.message || 'Server error' });
  }
});

// @route   PATCH api/admin/review-assignments/:id
// @desc    Update a reviewer's deadline (dueDate)
router.patch('/review-assignments/:id', async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ msg: 'Invalid review assignment id' });
    }
    const assignment = await ReviewAssignment.findById(req.params.id);
    if (!assignment) return res.status(404).json({ msg: 'Review assignment not found' });
    const { dueDate } = req.body || {};
    if (!dueDate) return res.status(400).json({ msg: 'dueDate is required' });
    const parsed = new Date(dueDate);
    if (Number.isNaN(parsed.getTime())) return res.status(400).json({ msg: 'Invalid dueDate' });
    assignment.dueDate = parsed;
    await assignment.save();
    res.json(assignment);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

// @route   DELETE api/admin/review-assignments/:id
// @desc    Withdraw / remove a reviewer assignment
router.delete('/review-assignments/:id', async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ msg: 'Invalid review assignment id' });
    }
    const assignment = await ReviewAssignment.findById(req.params.id);
    if (!assignment) return res.status(404).json({ msg: 'Review assignment not found' });
    await assignment.deleteOne();
    res.json({ msg: 'Reviewer assignment removed' });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

// @route   DELETE api/admin/submissions/:id
// @desc    Delete an unpublished spam/test submission and its GridFS files
router.delete('/submissions/:id', async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ msg: 'Invalid submission id' });
    }
    const submission = await Submission.findById(req.params.id);
    if (!submission) return res.status(404).json({ msg: 'Submission not found' });
    if (submission.status === 'published' || submission.articleId) {
      return res.status(400).json({ msg: 'Delete the published article first before deleting this submission' });
    }

    const fileIds = [
      submission.manuscriptFileId,
      ...(submission.revisionHistory || []).map((r) => r.fileId),
    ].filter(Boolean);

    for (const fid of fileIds) {
      try {
        await getBucket().delete(fid);
      } catch {
        // Ignore already-missing GridFS files
      }
    }

    await ReviewAssignment.deleteMany({ submission: submission._id });
    await submission.deleteOne();
    res.json({ msg: 'Submission deleted' });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

// @route   PUT api/admin/issues/:id
// @desc    Edit issue details or set as current issue
router.put('/issues/:id', async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ msg: 'Invalid issue id' });
    }
    const issue = await Issue.findById(req.params.id);
    if (!issue) return res.status(404).json({ msg: 'Issue not found' });

    const { slug, volume, number, year, season, label, isCurrent } = req.body || {};
    if (isCurrent) {
      await Issue.updateMany({ _id: { $ne: issue._id } }, { isCurrent: false });
    }
    if (slug !== undefined && String(slug).trim()) issue.slug = String(slug).trim();
    if (volume !== undefined && Number(volume) > 0) issue.volume = Number(volume);
    if (number !== undefined && Number(number) > 0) issue.number = Number(number);
    if (year !== undefined && Number(year) > 0) issue.year = Number(year);
    if (season !== undefined && String(season).trim()) issue.season = String(season).trim();
    if (label !== undefined && String(label).trim()) issue.label = String(label).trim();
    if (isCurrent !== undefined) issue.isCurrent = Boolean(isCurrent);

    await issue.save();
    res.json(issue);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

// @route   DELETE api/admin/issues/:id
// @desc    Delete an empty issue that has no published articles
router.delete('/issues/:id', async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ msg: 'Invalid issue id' });
    }
    const issue = await Issue.findById(req.params.id);
    if (!issue) return res.status(404).json({ msg: 'Issue not found' });
    const count = await Article.countDocuments({ issue: issue._id });
    if (count > 0) {
      return res.status(400).json({ msg: `Cannot delete issue containing ${count} published article(s)` });
    }
    await issue.deleteOne();
    res.json({ msg: 'Issue deleted' });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

// @route   PUT api/admin/articles/:slug
// @desc    Update bibliographic metadata (DOI, pages, articleType, articleNumber) of a published article
router.put('/articles/:slug', async (req, res) => {
  try {
    const article = await Article.findOne({ slug: String(req.params.slug) });
    if (!article) return res.status(404).json({ msg: 'Article not found' });

    const { doi, pages, articleNumber, articleType, licenseUrl } = req.body || {};
    if (doi !== undefined) article.doi = String(doi).trim();
    if (pages !== undefined && String(pages).trim()) article.pages = String(pages).trim();
    if (articleNumber !== undefined && Number(articleNumber) > 0) article.articleNumber = Number(articleNumber);
    if (articleType !== undefined) article.articleType = normalizeArticleType(articleType);
    if (licenseUrl !== undefined) {
      const cleanUrl = String(licenseUrl).trim();
      if (cleanUrl && !/^https?:\/\//i.test(cleanUrl)) {
        return res.status(400).json({ msg: 'License URL must begin with http:// or https://' });
      }
      article.licenseUrl = cleanUrl;
    }

    await article.save();
    res.json(article);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

// @route   DELETE api/admin/articles/:slug
// @desc    Remove a published article and revert any linked Submission to accepted
router.delete('/articles/:slug', async (req, res) => {
  try {
    const article = await Article.findOne({ slug: String(req.params.slug) });
    if (!article) return res.status(404).json({ msg: 'Article not found' });

    const linkedSubmission = await Submission.findOne({ articleId: article._id });
    if (linkedSubmission) {
      linkedSubmission.status = 'accepted';
      linkedSubmission.articleId = null;
      await linkedSubmission.save();
    } else if (article.fileId) {
      try {
        await getBucket().delete(article.fileId);
      } catch {
        // Ignore already-missing GridFS file
      }
    }

    await article.deleteOne();
    res.json({ msg: 'Article deleted' });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

// @route   GET api/admin/overview
// @desc    Submission overview charts, Editorial Board summary, and detailed Reviewer workload/deadlines
router.get('/overview', async (req, res) => {
  try {
    const now = new Date();
    const MS_PER_DAY = 24 * 60 * 60 * 1000;

    const [submissions, reviewers, assignments, boardMembers] = await Promise.all([
      Submission.find({}).select('title referenceId status articleType similarityCheck submittedDate acceptedDate').lean(),
      User.find({ role: 'reviewer' }).select('name email affiliation country keywords createdAt').lean(),
      ReviewAssignment.find({})
        .populate('submission', 'title referenceId status submittedDate')
        .sort({ assignedDate: -1 })
        .lean(),
      BoardMember.find({}).lean(),
    ]);

    const byStatus = {
      submitted: 0,
      under_review: 0,
      revision_requested: 0,
      accepted: 0,
      rejected: 0,
      published: 0,
    };
    const byArticleType = {
      'Original Research Article': 0,
      'Review Article': 0,
      'Perspective Article': 0,
    };
    const bySimilarity = {
      not_checked: 0,
      sent_for_check: 0,
      passed: 0,
      flagged: 0,
    };

    const decisionDaysList = [];
    const monthBuckets = new Map();
    for (let i = 5; i >= 0; i--) {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
      const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
      monthBuckets.set(key, {
        month: d.toLocaleString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' }),
        count: 0,
      });
    }

    for (const s of submissions) {
      if (Object.prototype.hasOwnProperty.call(byStatus, s.status)) {
        byStatus[s.status] += 1;
      }
      const normType = normalizeArticleType(s.articleType);
      byArticleType[normType] = (byArticleType[normType] || 0) + 1;

      const simStatus = s.similarityCheck?.status || 'not_checked';
      if (Object.prototype.hasOwnProperty.call(bySimilarity, simStatus)) {
        bySimilarity[simStatus] += 1;
      }

      if (s.submittedDate) {
        const sd = new Date(s.submittedDate);
        if (!Number.isNaN(sd.getTime())) {
          const mKey = `${sd.getUTCFullYear()}-${String(sd.getUTCMonth() + 1).padStart(2, '0')}`;
          if (monthBuckets.has(mKey)) {
            monthBuckets.get(mKey).count += 1;
          }
          if (s.acceptedDate) {
            const ad = new Date(s.acceptedDate);
            if (!Number.isNaN(ad.getTime()) && ad >= sd) {
              decisionDaysList.push(Math.round((ad - sd) / MS_PER_DAY));
            }
          }
        }
      }
    }

    const total = submissions.length;
    const decided = byStatus.accepted + byStatus.published + byStatus.rejected;
    const acceptanceRate = decided > 0
      ? Math.round(((byStatus.accepted + byStatus.published) / decided) * 100)
      : null;
    const avgDecisionDays = decisionDaysList.length > 0
      ? Math.round(decisionDaysList.reduce((a, b) => a + b, 0) / decisionDaysList.length)
      : null;

    // Reviewer workload & deadlines
    const byReviewer = new Map();
    for (const a of assignments) {
      const rId = String(a.reviewer);
      if (!byReviewer.has(rId)) byReviewer.set(rId, []);
      const assignedDate = a.assignedDate ? new Date(a.assignedDate) : new Date(a.createdAt || now);
      const dueDate = a.dueDate
        ? new Date(a.dueDate)
        : new Date(assignedDate.getTime() + 14 * MS_PER_DAY);
      const isActive = a.status === 'invited' || a.status === 'accepted';
      const daysRemaining = Math.ceil((dueDate.getTime() - now.getTime()) / MS_PER_DAY);
      const isOverdue = isActive && dueDate.getTime() < now.getTime();

      byReviewer.get(rId).push({
        _id: a._id,
        submissionId: a.submission?._id || null,
        referenceId: a.submission?.referenceId || '—',
        submissionTitle: a.submission?.title || 'Submission',
        submissionStatus: a.submission?.status || '',
        status: a.status,
        recommendation: a.recommendation || null,
        assignedDate,
        respondedDate: a.respondedDate || null,
        dueDate,
        daysRemaining,
        isOverdue,
      });
    }

    let activeAssignmentsTotal = 0;
    let completedReviewsTotal = 0;
    let overdueTotal = 0;

    const reviewerRows = reviewers.map((r) => {
      const list = byReviewer.get(String(r._id)) || [];
      const activeList = list.filter((x) => x.status === 'invited' || x.status === 'accepted');
      const invitedCount = list.filter((x) => x.status === 'invited').length;
      const acceptedCount = list.filter((x) => x.status === 'accepted').length;
      const completedReviews = list.filter((x) => x.status === 'completed').length;
      const declinedCount = list.filter((x) => x.status === 'declined').length;
      const overdueCount = activeList.filter((x) => x.isOverdue).length;

      activeAssignmentsTotal += activeList.length;
      completedReviewsTotal += completedReviews;
      overdueTotal += overdueCount;

      const earliestActiveAssignedDate = activeList.length
        ? activeList.reduce((min, x) => (x.assignedDate < min ? x.assignedDate : min), activeList[0].assignedDate)
        : null;
      const nextDeadline = activeList.length
        ? activeList.reduce((min, x) => (x.dueDate < min ? x.dueDate : min), activeList[0].dueDate)
        : null;

      return {
        _id: r._id,
        name: r.name,
        email: r.email,
        affiliation: r.affiliation,
        country: r.country,
        keywords: r.keywords || [],
        memberSince: r.createdAt,
        activeAssignments: activeList.length,
        invitedCount,
        acceptedCount,
        completedReviews,
        declinedCount,
        overdueCount,
        earliestActiveAssignedDate,
        nextDeadline,
        assignments: list,
      };
    });

    reviewerRows.sort((a, b) => b.activeAssignments - a.activeAssignments || b.overdueCount - a.overdueCount || b.completedReviews - a.completedReviews);

    // Editorial board summary
    const activeBoard = boardMembers.filter((m) => m.active !== false);
    const boardByRole = {
      'editor-in-chief': activeBoard.filter((m) => m.role === 'editor-in-chief').length,
      'associate-editor': activeBoard.filter((m) => m.role === 'associate-editor').length,
      'board-member': activeBoard.filter((m) => m.role === 'board-member').length,
    };

    res.json({
      submissionStats: {
        total,
        activePipeline: byStatus.submitted + byStatus.under_review + byStatus.revision_requested + byStatus.accepted,
        byStatus,
        byArticleType,
        bySimilarity,
        acceptanceRate,
        avgDecisionDays,
        monthlyTrend: Array.from(monthBuckets.values()),
      },
      reviewerStats: {
        totalReviewers: reviewerRows.length,
        activeAssignmentsTotal,
        completedReviewsTotal,
        overdueTotal,
        reviewers: reviewerRows,
      },
      boardSummary: {
        total: boardMembers.length,
        activeCount: activeBoard.length,
        byRole: boardByRole,
        meetsIssnMinimum: activeBoard.length >= 5 && boardByRole['editor-in-chief'] >= 1,
      },
    });
  } catch (err) {
    console.error('Admin overview failed:', err.message);
    res.status(500).send('Server error');
  }
});

module.exports = router;
