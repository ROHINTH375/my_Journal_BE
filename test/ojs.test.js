const test = require('node:test');
const assert = require('node:assert/strict');
const {
  getOjsConfig,
  getOjsLinks,
  pickLocale,
  stripHtml,
  mapOjsIssue,
  mapOjsArticle,
  normalizeArticleType,
} = require('../utils/ojs');

test('pickLocale handles localized maps and plain strings', () => {
  assert.equal(pickLocale('Plain Title'), 'Plain Title');
  assert.equal(pickLocale({ en: 'English Title', fr_CA: 'Titre' }, 'en'), 'English Title');
  assert.equal(pickLocale({ fr_CA: 'Titre', en_US: 'US Title' }, 'de_DE'), 'US Title');
  assert.equal(pickLocale(null), '');
});

test('stripHtml removes tags and decodes entities', () => {
  const html = '<p>Interdisciplinary &amp; <em>open</em> research &nbsp; results.</p>';
  assert.equal(stripHtml(html), 'Interdisciplinary & open research results.');
});

test('getOjsConfig and getOjsLinks construct expected journal endpoints', () => {
  const prev = { ...process.env };
  process.env.OJS_URL = 'http://localhost:8080/';
  process.env.OJS_PUBLIC_URL = 'https://ojs.example.org/';
  process.env.OJS_JOURNAL_PATH = '/lattice/';
  process.env.OJS_API_KEY = 'secret-key';

  try {
    const cfg = getOjsConfig();
    assert.equal(cfg.configured, true);
    assert.equal(cfg.apiConfigured, true);
    assert.equal(cfg.apiBaseUrl, 'http://localhost:8080/index.php/lattice/api/v1');

    const links = getOjsLinks(cfg);
    assert.equal(links.editorialUrl, 'https://ojs.example.org/index.php/lattice/submissions');
    assert.equal(links.submitUrl, 'https://ojs.example.org/index.php/lattice/submission/wizard');
    assert.equal(links.loginUrl, 'https://ojs.example.org/index.php/lattice/login');
    assert.equal(links.registerUrl, 'https://ojs.example.org/index.php/lattice/user/register');
  } finally {
    process.env = prev;
  }
});

test('mapOjsIssue maps OJS issue payload to MongoDB Issue shape', () => {
  const mapped = mapOjsIssue(
    {
      id: 7,
      volume: 3,
      number: 2,
      year: 2026,
      datePublished: '2026-04-15T00:00:00Z',
      title: { en: 'Vol. 3, No. 2 (Spring 2026)' },
    },
    7,
    { locale: 'en' }
  );

  assert.equal(mapped.ojsIssueId, 7);
  assert.equal(mapped.slug, 'vol-3-no-2-2026');
  assert.equal(mapped.volume, 3);
  assert.equal(mapped.number, 2);
  assert.equal(mapped.year, 2026);
  assert.equal(mapped.season, 'Spring');
  assert.equal(mapped.isCurrent, true);
});

test('mapOjsArticle maps OJS publication and PDF galley cleanly', () => {
  const mapped = mapOjsArticle(
    {
      id: 42,
      currentPublicationId: 101,
      dateSubmitted: '2026-01-10T00:00:00Z',
      publications: [
        {
          id: 101,
          title: { en: 'Cross-Disciplinary Networks' },
          abstract: { en: '<p>We study <b>networks</b> across fields.</p>' },
          keywords: { en: ['networks', 'interdisciplinary'] },
          authors: [
            {
              givenName: { en: 'Ada' },
              familyName: { en: 'Lovelace' },
              affiliation: { en: 'Analytical Institute' },
              country: 'GB',
            },
          ],
          sectionId: 3,
          doiObject: { doi: '10.1234/lattice.42' },
          pages: '12-28',
          seq: 2,
          datePublished: '2026-03-01T00:00:00Z',
          galleys: [
            {
              id: 9,
              label: 'PDF',
              urlPublished: 'http://localhost:8080/index.php/lattice/article/download/42/9',
            },
          ],
        },
      ],
    },
    { _id: 'issue_id_1' },
    0,
    { locale: 'en', ojsUrl: 'http://localhost:8080', publicOjsUrl: 'http://localhost:8080', journalPath: 'lattice' },
    { '3': 'Review Articles' }
  );

  assert.equal(mapped.ojsSubmissionId, 42);
  assert.equal(mapped.slug, 'cross-disciplinary-networks');
  assert.equal(mapped.abstract, 'We study networks across fields.');
  assert.equal(mapped.authors[0].name, 'Ada Lovelace');
  assert.equal(mapped.doi, '10.1234/lattice.42');
  assert.equal(mapped.articleType, 'Review Article');
  assert.equal(mapped.openAccess, true);
  assert.equal(mapped.license, 'CC BY 4.0');
  assert.equal(mapped.pages, '12-28');
  assert.equal(mapped.articleNumber, 2);
  assert.equal(mapped.ojsPdfUrl, 'http://localhost:8080/index.php/lattice/article/download/42/9');
});

test('normalizeArticleType maps standard journal article categories', () => {
  assert.equal(normalizeArticleType('research-article'), 'Original Research Article');
  assert.equal(normalizeArticleType('Articles'), 'Original Research Article');
  assert.equal(normalizeArticleType('Review Articles'), 'Review Article');
  assert.equal(normalizeArticleType('Perspective'), 'Perspective Article');
});
