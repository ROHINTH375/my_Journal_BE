const Issue = require('../models/Issue');
const Article = require('../models/Article');
const { uploadBuffer } = require('./gridfs');

/**
 * Read OJS integration settings from environment variables.
 */
function getOjsConfig() {
  const ojsUrl = (process.env.OJS_URL || '').replace(/\/+$/, '');
  const publicOjsUrl = (process.env.OJS_PUBLIC_URL || ojsUrl).replace(/\/+$/, '');
  const journalPath = (process.env.OJS_JOURNAL_PATH || 'crossfield').replace(/^\/+|\/+$/g, '');
  const apiBaseUrl = (
    process.env.OJS_API_URL ||
    (ojsUrl && journalPath ? `${ojsUrl}/index.php/${journalPath}/api/v1` : '')
  ).replace(/\/+$/, '');
  const apiKey = process.env.OJS_API_KEY || '';
  const locale = process.env.OJS_LOCALE || 'en';
  const syncSubmissions = ['true', '1', 'yes'].includes((process.env.OJS_SYNC_SUBMISSIONS || '').toLowerCase());
  const webhookSecret = process.env.OJS_WEBHOOK_SECRET || '';
  const sectionId = process.env.OJS_SECTION_ID ? Number(process.env.OJS_SECTION_ID) : null;
  const genreId = process.env.OJS_GENRE_ID ? Number(process.env.OJS_GENRE_ID) : 1;

  return {
    ojsUrl,
    publicOjsUrl,
    journalPath,
    apiBaseUrl,
    apiKey,
    locale,
    syncSubmissions,
    webhookSecret,
    sectionId,
    genreId,
    configured: Boolean(ojsUrl),
    apiConfigured: Boolean(apiBaseUrl && apiKey),
  };
}

/**
 * Build public-facing OJS URLs for editorial management, submissions, and current issue.
 */
function getOjsLinks(cfg = getOjsConfig()) {
  if (!cfg.publicOjsUrl) {
    return {
      ojsUrl: null,
      journalPath: cfg.journalPath || null,
      editorialUrl: null,
      submitUrl: null,
      loginUrl: null,
      registerUrl: null,
      currentIssueUrl: null,
    };
  }
  const base = cfg.journalPath ? `${cfg.publicOjsUrl}/index.php/${cfg.journalPath}` : cfg.publicOjsUrl;
  return {
    ojsUrl: cfg.publicOjsUrl,
    journalPath: cfg.journalPath,
    editorialUrl: `${base}/submissions`,
    submitUrl: `${base}/submission/wizard`,
    loginUrl: `${base}/login`,
    registerUrl: `${base}/user/register`,
    currentIssueUrl: `${base}/issue/current`,
  };
}

/**
 * Extract a string from an OJS localized map (e.g. { en: "...", fr_CA: "..." }) or plain string.
 */
function pickLocale(value, locale = 'en') {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string' || typeof value === 'number') return String(value).trim();
  if (Array.isArray(value)) return value.map((item) => pickLocale(item, locale)).filter(Boolean).join(', ');
  if (typeof value === 'object') {
    if (value[locale]) return pickLocale(value[locale], locale);
    const short = locale.split('_')[0];
    if (value[short]) return pickLocale(value[short], locale);
    if (value.en) return pickLocale(value.en, locale);
    if (value.en_US) return pickLocale(value.en_US, locale);
    for (const v of Object.values(value)) {
      const picked = pickLocale(v, locale);
      if (picked) return picked;
    }
  }
  return '';
}

/**
 * Strip HTML tags and decode common HTML entities from OJS rich-text abstracts.
 */
function stripHtml(html) {
  if (!html) return '';
  return String(html)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function slugify(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

function deriveSeason(dateStr) {
  const date = dateStr ? new Date(dateStr) : new Date();
  if (Number.isNaN(date.getTime())) return 'Annual';
  const month = date.getUTCMonth();
  if (month < 3) return 'Winter';
  if (month < 6) return 'Spring';
  if (month < 9) return 'Summer';
  return 'Fall';
}

/**
 * Perform an authenticated HTTP request against the OJS REST API.
 */
async function ojsRequest(path, options = {}, cfg = getOjsConfig()) {
  if (!cfg.apiConfigured) {
    const err = new Error('OJS API is not configured (set OJS_URL, OJS_JOURNAL_PATH, and OJS_API_KEY)');
    err.status = 501;
    throw err;
  }

  const headers = {
    Accept: 'application/json',
    Authorization: `Bearer ${cfg.apiKey}`,
    ...options.headers,
  };
  if (options.body && !(options.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const rawPath = path.startsWith('/') ? path : `/${path}`;
  const separator = rawPath.includes('?') ? '&' : '?';
  const url = `${cfg.apiBaseUrl}${rawPath}${separator}apiToken=${encodeURIComponent(cfg.apiKey)}`;
  const res = await fetch(url, { ...options, headers });
  const text = await res.text();

  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }

  if (!res.ok) {
    const detail = typeof data === 'object' && data !== null ? data.errorMessage || data.error || JSON.stringify(data) : text;
    const err = new Error(`OJS API ${res.status} on ${path}: ${detail || res.statusText}`);
    err.status = res.status;
    err.body = data;
    throw err;
  }

  return data;
}

/**
 * Check whether the configured OJS instance and REST API are reachable.
 */
async function checkOjsHealth(cfg = getOjsConfig()) {
  const links = getOjsLinks(cfg);
  if (!cfg.configured) {
    return { ...links, configured: false, apiConfigured: false, reachable: false, status: 'not_configured' };
  }

  try {
    if (cfg.apiConfigured) {
      await ojsRequest('/issues?count=1', {}, cfg);
      return { ...links, configured: true, apiConfigured: true, reachable: true, status: 'connected' };
    }
    const res = await fetch(cfg.ojsUrl, { method: 'GET' });
    return {
      ...links,
      configured: true,
      apiConfigured: false,
      reachable: res.ok || res.status < 500,
      status: res.ok || res.status < 500 ? 'web_reachable_api_key_missing' : 'unreachable',
    };
  } catch (err) {
    return {
      ...links,
      configured: true,
      apiConfigured: cfg.apiConfigured,
      reachable: false,
      status: 'unreachable',
      error: err.message,
    };
  }
}

/**
 * Map an OJS issue object into our MongoDB Issue shape.
 */
function mapOjsIssue(ojsIssue, currentIssueId, cfg = getOjsConfig()) {
  const volume = Number(ojsIssue.volume) || 1;
  const number = Number(ojsIssue.number) || 1;
  const published = ojsIssue.datePublished ? new Date(ojsIssue.datePublished) : new Date();
  const year = Number(ojsIssue.year) || published.getUTCFullYear();
  const title = pickLocale(ojsIssue.title, cfg.locale);
  const season = deriveSeason(ojsIssue.datePublished);
  const label = title || ojsIssue.identification || `Vol. ${volume}, No. ${number} (${year})`;
  const slug = slugify(`vol-${volume}-no-${number}-${year}`) || `ojs-issue-${ojsIssue.id}`;

  return {
    ojsIssueId: Number(ojsIssue.id),
    slug,
    volume,
    number,
    year,
    season,
    label,
    isCurrent: Boolean(currentIssueId && Number(ojsIssue.id) === Number(currentIssueId)),
  };
}

function normalizeKeywords(rawKeywords, locale) {
  let list = rawKeywords;
  if (list && !Array.isArray(list) && typeof list === 'object') {
    list = list[locale] || list[locale.split('_')[0]] || list.en || list.en_US || Object.values(list)[0] || [];
  }
  if (!Array.isArray(list)) return [];
  return list
    .map((kw) => {
      if (typeof kw === 'string') return kw.trim();
      if (kw && typeof kw === 'object') return pickLocale(kw.name || kw.keyword || kw, locale);
      return '';
    })
    .filter(Boolean);
}

function pickCurrentPublication(submission) {
  if (!submission) return null;
  if (Array.isArray(submission.publications) && submission.publications.length > 0) {
    return (
      submission.publications.find((p) => Number(p.id) === Number(submission.currentPublicationId)) ||
      submission.publications[submission.publications.length - 1]
    );
  }
  return submission;
}

function findPdfGalley(publication, submissionId, cfg) {
  const galleys = Array.isArray(publication?.galleys) ? publication.galleys : [];
  const pdfGalley =
    galleys.find((g) => /pdf/i.test(String(g.label || '')) || g.file?.mimetype === 'application/pdf') || galleys[0];
  if (!pdfGalley) return null;

  const base = cfg.journalPath ? `${cfg.ojsUrl}/index.php/${cfg.journalPath}` : cfg.ojsUrl;
  const publicBase = cfg.journalPath ? `${cfg.publicOjsUrl}/index.php/${cfg.journalPath}` : cfg.publicOjsUrl;
  const downloadPath = `/article/download/${submissionId}/${pdfGalley.id}`;

  return {
    internalUrl: pdfGalley.urlPublished || (cfg.ojsUrl ? `${base}${downloadPath}` : ''),
    publicUrl: pdfGalley.urlPublished || (cfg.publicOjsUrl ? `${publicBase}${downloadPath}` : ''),
  };
}

function normalizeArticleType(raw) {
  const val = String(raw || '').trim();
  if (!val) return 'Original Research Article';
  const lower = val.toLowerCase();
  if (lower === 'research-article' || lower === 'articles' || lower.includes('original research') || lower === 'research article') {
    return 'Original Research Article';
  }
  if (lower.includes('review')) return 'Review Article';
  if (lower.includes('perspective')) return 'Perspective Article';
  return val;
}

/**
 * Map an OJS submission/publication object into our MongoDB Article shape.
 */
function mapOjsArticle(submission, issueDoc, index, cfg = getOjsConfig(), sectionMap = {}) {
  const pub = pickCurrentPublication(submission) || {};
  const submissionId = Number(submission.id || pub.submissionId);
  const title = pickLocale(pub.title || pub.fullTitle, cfg.locale) || `Untitled Article ${submissionId}`;
  const rawAbstract = pickLocale(pub.abstract, cfg.locale);
  const abstract = stripHtml(rawAbstract) || 'No abstract provided.';
  const abstractExcerpt = abstract.length > 220 ? `${abstract.slice(0, 220).trimEnd()}...` : abstract;

  const rawAuthors = Array.isArray(pub.authors) ? pub.authors : [];
  const authors =
    rawAuthors.length > 0
      ? rawAuthors.map((a) => ({
          name:
            a.fullName ||
            [pickLocale(a.givenName, cfg.locale), pickLocale(a.familyName, cfg.locale)].filter(Boolean).join(' ') ||
            'Unknown Author',
          affiliation: pickLocale(a.affiliation, cfg.locale) || 'Independent Researcher',
          country: a.country || '',
          email: a.email || undefined,
        }))
      : [{ name: 'Editorial Contributor', affiliation: 'Crossfield Journal', country: '' }];

  const keywords = normalizeKeywords(pub.keywords, cfg.locale);
  const doi = pub.doiObject?.doi || pub['pub-id::doi'] || '';
  const pages = pub.pages ? String(pub.pages).trim() : `${index + 1}`;
  const publishedDate = pub.datePublished ? new Date(pub.datePublished) : new Date();
  const receivedDate = submission.dateSubmitted ? new Date(submission.dateSubmitted) : null;
  const acceptedDate = pub.dateAccepted ? new Date(pub.dateAccepted) : null;
  const articleNumber = Number(pub.seq) > 0 ? Number(pub.seq) : index + 1;
  const slug = slugify(pub.urlPath || title) || `ojs-article-${submissionId}`;

  const sectionId = pub.sectionId || submission.sectionId;
  const rawSectionTitle =
    (sectionId && sectionMap[String(sectionId)]) ||
    pickLocale(pub.sectionTitle || pub.sectionName || submission.sectionTitle, cfg.locale);
  const articleType = normalizeArticleType(rawSectionTitle);
  const licenseUrl = pub.licenseUrl || 'https://creativecommons.org/licenses/by/4.0/';

  const base = cfg.journalPath ? `${cfg.publicOjsUrl}/index.php/${cfg.journalPath}` : cfg.publicOjsUrl;
  const ojsUrl = pub.urlPublished || submission.urlPublished || (cfg.publicOjsUrl ? `${base}/article/view/${submissionId}` : '');
  const galley = findPdfGalley(pub, submissionId, cfg);

  return {
    ojsSubmissionId: submissionId,
    slug,
    title,
    authors,
    abstract,
    abstractExcerpt,
    keywords,
    doi,
    articleType,
    openAccess: true,
    license: 'CC BY 4.0',
    licenseUrl,
    issue: issueDoc._id,
    articleNumber,
    pages,
    receivedDate,
    acceptedDate: acceptedDate && !Number.isNaN(acceptedDate.getTime()) ? acceptedDate : null,
    publishedDate: Number.isNaN(publishedDate.getTime()) ? new Date() : publishedDate,
    ojsPdfUrl: galley?.publicUrl || '',
    internalPdfUrl: galley?.internalUrl || '',
    ojsUrl,
  };
}

async function ensureUniqueArticleSlug(baseSlug, existingOjsSubmissionId) {
  let candidate = baseSlug || `ojs-article-${existingOjsSubmissionId}`;
  let suffix = 2;
  // Keep existing slug if it already belongs to this same OJS submission
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const conflict = await Article.findOne({ slug: candidate });
    if (!conflict || conflict.ojsSubmissionId === existingOjsSubmissionId) return candidate;
    candidate = `${baseSlug}-${suffix++}`;
  }
}

async function tryDownloadGalleyToGridFs(pdfUrl, titleSlug, cfg) {
  if (!pdfUrl) return null;
  try {
    const res = await fetch(pdfUrl, {
      headers: cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {},
    });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('pdf') && !contentType.includes('octet-stream')) return null;
    const arrayBuffer = await res.arrayBuffer();
    if (!arrayBuffer.byteLength) return null;
    return await uploadBuffer(Buffer.from(arrayBuffer), `${titleSlug}.pdf`, 'application/pdf');
  } catch {
    return null;
  }
}

/**
 * Pull all published issues and published articles from OJS into MongoDB.
 */
async function syncFromOjs({ forceRefreshFiles = false } = {}) {
  const cfg = getOjsConfig();
  if (!cfg.apiConfigured) {
    const err = new Error('OJS API is not configured (set OJS_URL, OJS_JOURNAL_PATH, and OJS_API_KEY)');
    err.status = 501;
    throw err;
  }

  const issuesRes = await ojsRequest('/issues?isPublished=true&count=100', {}, cfg);
  const issueSummaries = Array.isArray(issuesRes?.items) ? issuesRes.items : [];

  let currentIssueId = null;
  try {
    const currentIssue = await ojsRequest('/issues/current', {}, cfg);
    currentIssueId = currentIssue?.id || null;
  } catch (err) {
    if (err.status !== 404) throw err;
  }

  const sectionMap = {};
  try {
    const sectionsRes = await ojsRequest('/sections?count=50', {}, cfg);
    const sectionItems = Array.isArray(sectionsRes?.items) ? sectionsRes.items : [];
    for (const sec of sectionItems) {
      const title = pickLocale(sec.title || sec.abbrev, cfg.locale);
      if (sec.id && title) sectionMap[String(sec.id)] = title;
    }
  } catch {
    // Sections lookup is best-effort; falls back to Original Research Article
  }

  const issueMap = new Map();
  let issuesSynced = 0;
  let articlesSynced = 0;
  const errors = [];

  if (currentIssueId && issueSummaries.some((i) => Number(i.id) === Number(currentIssueId))) {
    await Issue.updateMany({}, { isCurrent: false });
  }

  for (const summary of issueSummaries) {
    try {
      const fullIssue = await ojsRequest(`/issues/${summary.id}`, {}, cfg);
      const mappedIssue = mapOjsIssue(fullIssue, currentIssueId, cfg);

      let issueDoc =
        (await Issue.findOne({ ojsIssueId: mappedIssue.ojsIssueId })) ||
        (await Issue.findOne({ slug: mappedIssue.slug }));

      if (issueDoc) {
        Object.assign(issueDoc, mappedIssue);
        await issueDoc.save();
      } else {
        issueDoc = await Issue.create(mappedIssue);
      }

      issueMap.set(Number(fullIssue.id), issueDoc);
      issuesSynced += 1;

      const rawArticles = Array.isArray(fullIssue.articles) ? fullIssue.articles : [];
      for (let idx = 0; idx < rawArticles.length; idx += 1) {
        const rawArticle = rawArticles[idx];
        try {
          const mapped = mapOjsArticle(rawArticle, issueDoc, idx, cfg, sectionMap);
          const existing = await Article.findOne({ ojsSubmissionId: mapped.ojsSubmissionId });
          const slug = existing ? existing.slug : await ensureUniqueArticleSlug(mapped.slug, mapped.ojsSubmissionId);

          let fileId = existing?.fileId || null;
          if ((!fileId || forceRefreshFiles) && mapped.internalPdfUrl) {
            const downloadedId = await tryDownloadGalleyToGridFs(mapped.internalPdfUrl, slug, cfg);
            if (downloadedId) fileId = downloadedId;
          }

          const payload = {
            slug,
            title: mapped.title,
            authors: mapped.authors,
            abstract: mapped.abstract,
            abstractExcerpt: mapped.abstractExcerpt,
            keywords: mapped.keywords,
            doi: mapped.doi,
            articleType: mapped.articleType,
            openAccess: mapped.openAccess,
            license: mapped.license,
            licenseUrl: mapped.licenseUrl,
            issue: mapped.issue,
            articleNumber: mapped.articleNumber,
            pages: mapped.pages,
            receivedDate: existing?.receivedDate || mapped.receivedDate,
            acceptedDate: existing?.acceptedDate || mapped.acceptedDate,
            publishedDate: mapped.publishedDate,
            fileId,
            ojsSubmissionId: mapped.ojsSubmissionId,
            ojsPdfUrl: mapped.ojsPdfUrl,
            ojsUrl: mapped.ojsUrl,
          };

          if (existing) {
            Object.assign(existing, payload);
            await existing.save();
          } else {
            await Article.create(payload);
          }
          articlesSynced += 1;
        } catch (artErr) {
          errors.push(`Article ${rawArticle?.id || idx}: ${artErr.message}`);
        }
      }
    } catch (issueErr) {
      errors.push(`Issue ${summary?.id}: ${issueErr.message}`);
    }
  }

  return {
    issuesSynced,
    articlesSynced,
    errors,
    syncedAt: new Date().toISOString(),
  };
}

async function resolveDefaultSectionId(cfg, articleType) {
  const sectionsRes = await ojsRequest('/sections?count=50', {}, cfg);
  const items = Array.isArray(sectionsRes?.items) ? sectionsRes.items : [];
  if (articleType) {
    const normalizedTarget = normalizeArticleType(articleType).toLowerCase();
    const matched = items.find((s) => {
      const title = pickLocale(s.title || s.abbrev, cfg.locale).toLowerCase();
      return normalizeArticleType(title).toLowerCase() === normalizedTarget;
    });
    if (matched) return Number(matched.id);
  }
  if (cfg.sectionId) return cfg.sectionId;
  const active = items.find((s) => !s.isInactive && !s.editorRestricted) || items[0];
  return active ? Number(active.id) : null;
}

/**
 * Forward a newly submitted manuscript from Lattice into OJS so editors can manage it in OJS.
 */
async function pushSubmissionToOjs({ title, abstract, keywords, articleType, authors, fileBuffer, fileName, mimeType }) {
  const cfg = getOjsConfig();
  if (!cfg.apiConfigured || !cfg.syncSubmissions) {
    return null;
  }

  const sectionId = await resolveDefaultSectionId(cfg, articleType);
  const createPayload = { locale: cfg.locale };
  if (sectionId) createPayload.sectionId = sectionId;

  const created = await ojsRequest(
    '/submissions',
    { method: 'POST', body: JSON.stringify(createPayload) },
    cfg
  );

  const submissionId = created.id;
  const pubId =
    created.currentPublicationId ||
    (Array.isArray(created.publications) && created.publications[0]?.id);

  if (pubId) {
    const pubPayload = {
      title: { [cfg.locale]: title },
      abstract: { [cfg.locale]: `<p>${abstract}</p>` },
    };
    if (Array.isArray(keywords) && keywords.length > 0) {
      pubPayload.keywords = { [cfg.locale]: keywords };
    }
    await ojsRequest(
      `/submissions/${submissionId}/publications/${pubId}`,
      { method: 'PUT', body: JSON.stringify(pubPayload) },
      cfg
    );

    if (Array.isArray(authors)) {
      for (let i = 0; i < authors.length; i += 1) {
        const a = authors[i];
        const parts = String(a.name || '').trim().split(/\s+/);
        const givenName = parts.slice(0, -1).join(' ') || parts[0] || 'Author';
        const familyName = parts.length > 1 ? parts[parts.length - 1] : givenName;
        try {
          await ojsRequest(
            `/submissions/${submissionId}/publications/${pubId}/contributors`,
            {
              method: 'POST',
              body: JSON.stringify({
                givenName: { [cfg.locale]: givenName },
                familyName: { [cfg.locale]: familyName },
                email: a.email || 'author@example.org',
                affiliation: { [cfg.locale]: a.affiliation || '' },
                country: a.country || 'US',
                userGroupId: Number(process.env.OJS_AUTHOR_GROUP_ID || 14),
                includeInBrowse: true,
                seq: i,
              }),
            },
            cfg
          );
        } catch {
          // Best-effort contributor creation; userGroupId differs across OJS installs
        }
      }
    }
  }

  if (fileBuffer && fileName) {
    const form = new FormData();
    form.append('fileStage', '2'); // SUBMISSION_FILE_SUBMISSION
    form.append('genreId', String(cfg.genreId));
    form.append('file', new Blob([fileBuffer], { type: mimeType || 'application/pdf' }), fileName);

    await ojsRequest(`/submissions/${submissionId}/files`, { method: 'POST', body: form }, cfg);
  }

  try {
    await ojsRequest(
      `/submissions/${submissionId}/submit`,
      { method: 'PUT', body: JSON.stringify({ confirmCopyright: true }) },
      cfg
    );
  } catch (submitErr) {
    // Submission metadata & file exist in OJS even if final submit check fails
    console.warn('OJS submission finalize warning:', submitErr.message);
  }

  const base = cfg.journalPath ? `${cfg.publicOjsUrl}/index.php/${cfg.journalPath}` : cfg.publicOjsUrl;
  return {
    ojsSubmissionId: Number(submissionId),
    ojsUrl: `${base}/workflow/index/${submissionId}/1`,
  };
}

module.exports = {
  getOjsConfig,
  getOjsLinks,
  pickLocale,
  stripHtml,
  slugify,
  normalizeArticleType,
  checkOjsHealth,
  mapOjsIssue,
  mapOjsArticle,
  syncFromOjs,
  pushSubmissionToOjs,
};
