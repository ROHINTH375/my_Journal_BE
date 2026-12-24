function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function splitAuthorName(fullName) {
  const cleaned = String(fullName || '').trim().replace(/\s+/g, ' ');
  if (!cleaned) return { givenName: '', surname: 'Contributor' };
  const parts = cleaned.split(' ');
  if (parts.length === 1) {
    return { givenName: '', surname: parts[0] };
  }
  return {
    givenName: parts.slice(0, -1).join(' '),
    surname: parts[parts.length - 1],
  };
}

function parsePages(pagesRaw) {
  const trimmed = String(pagesRaw || '').trim();
  if (!trimmed) return null;
  const parts = trimmed.split(/\s*[–-]\s*/).filter(Boolean);
  if (!parts.length) return null;
  return {
    firstPage: parts[0],
    lastPage: parts[1] || parts[0],
  };
}

function normalizeIssn(raw) {
  const compact = String(raw || '').trim().replace(/\s+/g, '').toUpperCase();
  if (!compact) return '';
  const digits = compact.replace(/-/g, '');
  if (!/^\d{7}[\dX]$/.test(digits)) return null;
  return `${digits.slice(0, 4)}-${digits.slice(4)}`;
}

function buildDefaultArticleDoi(doiPrefix, issue, article, index) {
  const prefix = String(doiPrefix || '').trim().replace(/\/+$/, '');
  const vol = Number(issue?.volume) || 1;
  const num = Number(issue?.number) || 1;
  const seq = Number(article?.articleNumber) || index + 1;
  return `${prefix}/crossfield.v${vol}i${num}.${seq}`;
}

function buildCrossrefDepositXml({
  issue,
  articles,
  doiPrefix,
  eIssn = '',
  frontendUrl = 'https://crossfieldjournal.org',
  journalTitle = 'Crossfield: A Journal of Interdisciplinary Research',
  abbrevTitle = 'Crossfield',
  publisherName = 'CrossField Publishers',
  depositorName = 'CrossField Publishers',
  depositorEmail = 'editor@crossfieldjournal.org',
  now = new Date(),
}) {
  const cleanPrefix = String(doiPrefix || '').trim().replace(/\/+$/, '');
  if (!/^10\.\d{4,9}$/.test(cleanPrefix)) {
    const err = new Error('Valid Crossref DOI prefix required (e.g. 10.12345)');
    err.status = 400;
    throw err;
  }

  let formattedIssn = '';
  if (eIssn && String(eIssn).trim()) {
    formattedIssn = normalizeIssn(eIssn);
    if (!formattedIssn) {
      const err = new Error('e-ISSN must be 8 digits (e.g. 1234-5678)');
      err.status = 400;
      throw err;
    }
  }

  if (!Array.isArray(articles) || articles.length === 0) {
    const err = new Error('No published articles found in the selected issue');
    err.status = 400;
    throw err;
  }

  const baseFrontend = String(frontendUrl || 'https://crossfieldjournal.org').replace(/\/+$/, '');
  const pad2 = (n) => String(n).padStart(2, '0');
  const timestamp = [
    now.getUTCFullYear(),
    pad2(now.getUTCMonth() + 1),
    pad2(now.getUTCDate()),
    pad2(now.getUTCHours()),
    pad2(now.getUTCMinutes()),
    pad2(now.getUTCSeconds()),
  ].join('');
  const vol = Number(issue?.volume) || 1;
  const issueNum = Number(issue?.number) || 1;
  const issueYear = Number(issue?.year) || now.getUTCFullYear();
  const batchId = `crossfield-v${vol}-i${issueNum}-${timestamp}`;

  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<doi_batch xmlns="http://www.crossref.org/schema/5.3.1"',
    '  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"',
    '  version="5.3.1"',
    '  xsi:schemaLocation="http://www.crossref.org/schema/5.3.1 http://www.crossref.org/schemas/crossref5.3.1.xsd">',
    '  <head>',
    `    <doi_batch_id>${escapeXml(batchId)}</doi_batch_id>`,
    `    <timestamp>${timestamp}</timestamp>`,
    '    <depositor>',
    `      <depositor_name>${escapeXml(depositorName)}</depositor_name>`,
    `      <email_address>${escapeXml(depositorEmail)}</email_address>`,
    '    </depositor>',
    `    <registrant>${escapeXml(publisherName)}</registrant>`,
    '  </head>',
    '  <body>',
    '    <journal>',
    '      <journal_metadata language="en">',
    `        <full_title>${escapeXml(journalTitle)}</full_title>`,
    `        <abbrev_title>${escapeXml(abbrevTitle)}</abbrev_title>`,
  ];

  if (formattedIssn) {
    lines.push(`        <issn media_type="electronic">${escapeXml(formattedIssn)}</issn>`);
  }

  lines.push(
    '      </journal_metadata>',
    '      <journal_issue>',
    '        <publication_date media_type="online">',
    `          <year>${issueYear}</year>`,
    '        </publication_date>',
    '        <journal_volume>',
    `          <volume>${vol}</volume>`,
    '        </journal_volume>',
    `        <issue>${issueNum}</issue>`,
    '      </journal_issue>'
  );

  const assignedDois = [];

  articles.forEach((article, idx) => {
    const pubDate = article.publishedDate ? new Date(article.publishedDate) : now;
    const safeDate = Number.isNaN(pubDate.getTime()) ? now : pubDate;
    const pubYear = safeDate.getUTCFullYear();
    const pubMonth = pad2(safeDate.getUTCMonth() + 1);
    const pubDay = pad2(safeDate.getUTCDate());
    const doi = String(article.doi || '').trim() || buildDefaultArticleDoi(cleanPrefix, issue, article, idx);
    const resourceUrl = `${baseFrontend}/article/${encodeURIComponent(article.slug)}/`;
    const pages = parsePages(article.pages);
    const authors = Array.isArray(article.authors) && article.authors.length
      ? article.authors
      : [{ name: 'Editorial Contributor', affiliation: publisherName }];

    assignedDois.push({ slug: article.slug, doi, resourceUrl });

    lines.push(
      '      <journal_article publication_type="full_text">',
      '        <titles>',
      `          <title>${escapeXml(article.title)}</title>`,
      '        </titles>',
      '        <contributors>'
    );

    authors.forEach((author, aIdx) => {
      const seq = aIdx === 0 ? 'first' : 'additional';
      const { givenName, surname } = splitAuthorName(author.name);
      lines.push(`          <person_name sequence="${seq}" contributor_role="author">`);
      if (givenName) {
        lines.push(`            <given_name>${escapeXml(givenName)}</given_name>`);
      }
      lines.push(`            <surname>${escapeXml(surname)}</surname>`);
      if (author.affiliation) {
        lines.push(
          '            <affiliations>',
          '              <institution>',
          `                <institution_name>${escapeXml(author.affiliation)}</institution_name>`,
          '              </institution>',
          '            </affiliations>'
        );
      }
      lines.push('          </person_name>');
    });

    lines.push(
      '        </contributors>',
      '        <publication_date media_type="online">',
      `          <month>${pubMonth}</month>`,
      `          <day>${pubDay}</day>`,
      `          <year>${pubYear}</year>`,
      '        </publication_date>'
    );

    if (pages) {
      lines.push(
        '        <pages>',
        `          <first_page>${escapeXml(pages.firstPage)}</first_page>`,
        `          <last_page>${escapeXml(pages.lastPage)}</last_page>`,
        '        </pages>'
      );
    }

    if (article.articleNumber) {
      lines.push(
        '        <publisher_item>',
        `          <item_number item_number_type="article_number">${escapeXml(article.articleNumber)}</item_number>`,
        '        </publisher_item>'
      );
    }

    lines.push(
      '        <doi_data>',
      `          <doi>${escapeXml(doi)}</doi>`,
      `          <resource>${escapeXml(resourceUrl)}</resource>`,
      '        </doi_data>',
      '      </journal_article>'
    );
  });

  lines.push('    </journal>', '  </body>', '</doi_batch>', '');

  return {
    xml: lines.join('\n'),
    batchId,
    assignedDois,
  };
}

module.exports = {
  buildCrossrefDepositXml,
  buildDefaultArticleDoi,
  normalizeIssn,
};
