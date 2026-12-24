const test = require('node:test');
const assert = require('node:assert/strict');
const { buildCrossrefDepositXml, normalizeIssn } = require('../utils/crossref');

test('normalizeIssn validates and formats 8-digit ISSNs', () => {
  assert.equal(normalizeIssn('1234567X'), '1234-567X');
  assert.equal(normalizeIssn('1234-5678'), '1234-5678');
  assert.equal(normalizeIssn('invalid'), null);
});

test('buildCrossrefDepositXml targets frontend article URLs under Crossref 5.3.1 schema', () => {
  const { xml, assignedDois } = buildCrossrefDepositXml({
    issue: { volume: 1, number: 1, year: 2027 },
    doiPrefix: '10.99999',
    eIssn: '1234-5678',
    frontendUrl: 'https://crossfieldjournal.org',
    now: new Date('2027-01-15T10:00:00Z'),
    articles: [
      {
        slug: 'interdisciplinary-climate-study',
        title: 'Interdisciplinary Climate & Policy Study',
        articleNumber: 1,
        pages: '1-14',
        publishedDate: '2027-01-10T00:00:00Z',
        authors: [
          { name: 'Ada Lovelace', affiliation: 'Analytical Engine Lab' },
          { name: 'Alan Turing', affiliation: 'Manchester Computing' },
        ],
      },
    ],
  });

  assert.equal(assignedDois.length, 1);
  assert.equal(assignedDois[0].doi, '10.99999/crossfield.v1i1.1');
  assert.equal(
    assignedDois[0].resourceUrl,
    'https://crossfieldjournal.org/article/interdisciplinary-climate-study/'
  );
  assert.match(xml, /version="5\.3\.1"/);
  assert.match(xml, /<issn media_type="electronic">1234-5678<\/issn>/);
  assert.match(xml, /<doi>10\.99999\/crossfield\.v1i1\.1<\/doi>/);
  assert.match(
    xml,
    /<resource>https:\/\/crossfieldjournal\.org\/article\/interdisciplinary-climate-study\/<\/resource>/
  );
  assert.match(xml, /Interdisciplinary Climate &amp; Policy Study/);
  assert.match(xml, /<first_page>1<\/first_page>/);
  assert.match(xml, /<last_page>14<\/last_page>/);
});

test('buildCrossrefDepositXml rejects invalid DOI prefix', () => {
  assert.throws(
    () =>
      buildCrossrefDepositXml({
        issue: { volume: 1, number: 1, year: 2027 },
        doiPrefix: 'bad-prefix',
        articles: [{ slug: 'x', title: 'X', authors: [{ name: 'A B' }] }],
      }),
    /Valid Crossref DOI prefix required/
  );
});
