/** The drafts of the privacy notices for the five countries, and the report about what is open (docs/compliance/five-markets,
 * docs/qualification/five-markets). They have to say what the code does, and nobody may take them for approved. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MARKET, MARKETS } from '../lib/markets/markets.js';
import { NOTICE_LANGUAGES } from '../lib/markets/notices.js';
import { REPORT, withLists } from '../scripts/fiveMarketsReport.js';

const file = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8'), notice = (language: string) => file(`../../../../docs/compliance/five-markets/privacy-notice.${language}.md`);
describe('the drafts of the privacy notice', () => {
  it('are there in the language of every country, with the same twelve parts, and each still says that it is a draft', () => {
    assert.deepEqual([...new Set(MARKETS.map(market => MARKET[market].language))].sort(), [...NOTICE_LANGUAGES].sort());
    for (const language of NOTICE_LANGUAGES) {
      const text = notice(language); assert.match(text.split('\n')[2]!, /^> .*DRAFT/, language); assert.deepEqual([...text.matchAll(/^## (\d+)\. ./gm)].map(match => Number(match[1])), Array.from({ length: 12 }, (_, at) => at + 1), language);
      for (const open of ['[COMPANY LEGAL NAME]', '[ADDRESS]', '[PRIVACY EMAIL]', '[LAWYER', '[NUMBER]', '[NAMES, COUNTRIES, PURPOSE]']) assert.ok(text.includes(open), `${language}: ${open} is filled in. Who said so?`); assert.ok(text.includes('Request review'), language);
    }
  });
  it('name the periods that the database has', () => {
    const cases = file('./db/proposals/safety_review.sql'), records = file('./db/proposals/records_and_requests.sql'); assert.match(cases, /WHEN 'spam' THEN interval '90 days' WHEN 'repeated_harm' THEN interval '1 year' WHEN 'severe_harm' THEN interval '2 years'/); assert.match(cases, /forget_at timestamptz NOT NULL DEFAULT now\(\) \+ interval '30 days'/);
    assert.match(records, /pg_catalog\.now\(\)-interval '30 days'/); assert.match(records, /pg_catalog\.now\(\)-interval '180 days'/); assert.match(records, /closed_at \+ interval '24 months'/);
    for (const language of NOTICE_LANGUAGES) { const rows = notice(language).split('\n').filter(line => line.startsWith('| ')).slice(2).map(line => /\d+/.exec(line.split('|')[2]!)?.[0] ?? null); assert.deepEqual(rows, ['30', '90', '1', '2', '30', '180', '24', null], language); }
  });
});
describe('the report', () => {
  const text = readFileSync(REPORT, 'utf8');
  it('lists what the register says is open, and says NO-GO', () => { assert.equal(text, withLists(text), 'run src/scripts/fiveMarketsReport.ts --write'); assert.match(text, /^\*\*Release status: NO-GO\.\*\*/m); });
  it('knows every word for how far something is', () => { for (const word of ['Implemented', 'Tested', 'Independently verified', 'Awaiting legal approval', 'Awaiting provider approval', 'Blocked', 'Unverified']) assert.ok(text.includes(word), word); });
});
