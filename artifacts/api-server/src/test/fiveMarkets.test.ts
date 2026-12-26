/** The rules of the five planned countries that need no database (lib/markets, services/markets). Planning brief of 26 December
 * 2026. The days are worked out by hand here and not with the code that is tested. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { listSql } from '../scripts/fiveMarketsList.js';
import { DUTIES, dutiesOf } from '../lib/markets/childSafetyDuties.js';
import { addDays, addWorkingDays, REQUEST_KINDS, requestDue, reviewDue } from '../lib/markets/clocks.js';
import { isMarket, MARKET, marketOf, MARKETS, type Market } from '../lib/markets/markets.js';
import { emergencyNumbers, namesSomebody, NOTICE_LANGUAGES, restrictionNotice, TRANSLATIONS_REVIEWED, type NoticeFacts } from '../lib/markets/notices.js';
import { FEATURE_FLAG, FEATURES, REQUIREMENTS, requirementsOf } from '../lib/markets/requirements.js';
import { keepUntil, RECORD_KINDS, RETENTION_RULES, type Condition, type RecordKind, type StartEvent } from '../lib/markets/retentionRules.js';
import { dac7Possible, usFederalForm } from '../lib/markets/sellerTax.js';
import { quoteBookingCharge } from '../services/payments/bookingPayments/bookingQuote.js';
import { guideMayWork, marketLaunched, payoutRoute } from '../services/markets/sellers.js';
import { newCode } from '../services/moderation/safetyRestrictions.js';

const at = (text: string) => new Date(text), day = (date: Date) => date.toISOString().slice(0, 10);
describe('the register', () => {
  it('names each of the twelve questions and each of the five countries, says who confirms, and has no word for "approved"', () => {
    for (let question = 1; question <= 12; question++) for (const market of MARKETS) assert.ok(REQUIREMENTS.some(each => (each.questions as readonly number[]).includes(question) && each.markets.includes(market)), `question ${question}, ${market}`);
    for (const feature of FEATURES) for (const market of MARKETS) assert.ok(requirementsOf(feature, market).length > 0, `${feature}, ${market}`);
    for (const each of REQUIREMENTS) assert.deepEqual(Object.keys(each).sort(), ['by', 'features', 'id', 'markets', 'pages', 'questions', 'what']);
    assert.equal(FEATURE_FLAG.account_deletion, null); assert.equal(new Set(REQUIREMENTS.map(each => each.id)).size, REQUIREMENTS.length);
  });
  it('is the same list in the database file, which holds no proof, no command and no switch that is on', () => {
    const sql = readFileSync(new URL('./db/proposals/market_activation.sql', import.meta.url), 'utf8'); assert.ok(sql.includes(listSql()), 'run src/scripts/fiveMarketsList.ts --write'); assert.doesNotMatch(sql, /INSERT INTO public\.market_(evidence|activation_commands)/); assert.doesNotMatch(sql, /_enabled', true/);
  });
  it('knows a country by what the person gave, and guesses none', () => {
    for (const [person, market] of [[{ country_code: 'th' }, 'TH'], [{ home_country: 'Vietnam' }, 'VN'], [{ country: 'Philippines' }, 'PH'], [{ country_code: ' ', home_country: 'Japan' }, 'JP'], [{ country_code: 'FR', home_country: 'Japan' }, null], [{ country: 'Atlantis' }, null], [{}, null], [null, null], [undefined, null]] as const) assert.equal(marketOf(person as never), market, JSON.stringify(person));
    for (const other of ['us', 'FR', '', null, 1, 'toString']) assert.equal(isMarket(other), false);
  });
});
describe('deadlines', () => {
  it('count working days in the country and leave out the weekend', () => {
    // Friday, 1 January 2027, 10:00 in Hanoi. Two working days later is Tuesday the 5th, 10:00 there.
    assert.equal(addWorkingDays(at('2027-01-01T03:00:00Z'), 2, 'VN').toISOString(), '2027-01-05T03:00:00.000Z');
    // The same moment is Thursday evening in California. Ten working days later is Thursday the 14th.
    assert.equal(addWorkingDays(at('2027-01-01T03:00:00Z'), 10, 'US').toISOString(), '2027-01-15T03:00:00.000Z');
    assert.equal(day(addWorkingDays(at('2027-01-02T12:00:00Z'), 1, 'JP')), '2027-01-04', 'from a Saturday');
    // Daylight saving begins on 14 March 2027: noon stays noon.
    assert.equal(addDays(at('2027-03-10T20:00:00Z'), 10, 'US').toISOString(), '2027-03-20T19:00:00.000Z');
  });
  it('of a request about personal data are the ones of the country', () => {
    const from = at('2027-03-01T05:00:00Z'), days = (kind: (typeof REQUEST_KINDS)[number], market: Market, thirdParty = false) => { const due = requestDue(kind, market, from, { thirdParty }); return [day(due.answer), day(due.done), due.byLaw, due.longestExtensionDays]; };
    assert.deepEqual(days('erase', 'VN'), ['2027-03-03', '2027-03-21', true, 20]); assert.deepEqual(days('erase', 'VN', true), ['2027-03-03', '2027-03-31', true, 20]); assert.deepEqual(days('access', 'VN'), ['2027-03-03', '2027-03-11', true, 20]); assert.deepEqual(days('object', 'VN'), ['2027-03-03', '2027-03-16', true, 20]); assert.deepEqual(days('object', 'VN', true), ['2027-03-03', '2027-03-21', true, 20]);
    assert.deepEqual(days('erase', 'US').slice(1), ['2027-04-15', true, 0]); assert.equal(days('erase', 'US')[0], '2027-03-13', 'ten working days in California, where it is still Sunday evening'); assert.deepEqual(days('erase', 'PH'), ['2027-03-03', '2027-04-12', true, 0]);
    assert.deepEqual(days('erase', 'TH'), ['2027-03-03', '2027-03-31', false, 60]); assert.deepEqual(days('erase', 'JP'), ['2027-03-03', '2027-03-15', false, 0]);
    for (const market of MARKETS) for (const kind of REQUEST_KINDS) { const due = requestDue(kind, market, from); assert.ok(due.answer > from && due.done >= due.answer, `${market} ${kind}`); } const thai = requestDue('erase', 'TH', from); assert.ok(addDays(thai.done, thai.longestExtensionDays, 'TH') <= addDays(from, 90, 'TH'));
  });
  it('of a review are 24 and 72 hours, and a shorter one of a country always counts', () => {
    const from = at('2027-03-01T00:00:00Z'), hours = (due: { look: Date; decide: Date }) => [+due.look - +from, +due.decide - +from].map(ms => ms / 3_600_000);
    for (const market of [...MARKETS, null]) { assert.deepEqual(hours(reviewDue('appeal', market, from)), [24, 72]); assert.deepEqual(hours(reviewDue('danger', market, from)), [1, 24]); }
    const stricter = { JP: { look: 6, source: 'SYNTHETIC' }, TH: { decide: 100, look: 100, source: 'SYNTHETIC' } }; assert.deepEqual(hours(reviewDue('appeal', 'JP', from, stricter)), [6, 72]); assert.deepEqual(hours(reviewDue('appeal', 'TH', from, stricter)), [24, 72], 'a longer one does not');
  });
});
describe('how long a record stays', () => {
  const until = (market: Market | 'any', record: RecordKind, days: Partial<Record<StartEvent, string>>, condition: Condition = {}) => { const answer = keepUntil([{ market, record }], Object.fromEntries(Object.entries(days).map(([event, text]) => [event, at(`${text}T00:00:00Z`)])), condition); return answer.until === null ? answer.missing : day(answer.until); };
  it('follows each rule of the brief', () => {
    const cases: [Market | 'any', RecordKind, Partial<Record<StartEvent, string>>, Condition, string][] = [
      ['US', 'company_return', { fiscal_year_end: '2026-12-31' }, {}, '2032-12-31'], ['US', 'internal_affairs', { fiscal_year_end: '2026-12-31' }, {}, '2030-12-31'], ['US', 'information_return', { return_due: '2027-02-01' }, {}, '2030-02-01'], ['US', 'information_return', { return_due: '2027-02-01' }, { withholding: true }, '2031-02-01'],
      ['VN', 'accounting_voucher', { fiscal_year_end: '2026-12-31' }, {}, '2036-12-31'], ['VN', 'administrative_record', { fiscal_year_end: '2026-12-31' }, {}, '2031-12-31'], ['VN', 'online_contract', { contract_signed: '2026-05-10' }, {}, '2029-05-10'], ['VN', 'online_contract', { contract_signed: '2026-05-10', service_ended: '2028-01-01' }, {}, '2031-01-01'], ['VN', 'system_log', { created: '2026-05-10' }, {}, '2027-05-10'],
      ['JP', 'tax_books', { return_due: '2027-02-28' }, {}, '2034-03-01'], ['JP', 'tax_books', { return_due: '2027-02-28' }, { lossYear: true }, '2037-03-01'], ['PH', 'tax_books', { return_due: '2027-04-15' }, {}, '2032-04-16'], ['PH', 'tax_books', { return_due: '2027-04-15', return_filed: '2027-06-01' }, {}, '2032-06-02'], ['PH', 'tax_books', { return_due: '2027-04-15', return_filed: '2027-03-01' }, {}, '2032-04-16'],
      ['PH', 'traffic_data', { transaction: '2026-08-31' }, {}, '2027-02-28'], ['PH', 'subscriber_identity', { transaction: '2026-01-10' }, {}, '2026-07-10'], ['PH', 'ordered_content', { order_received: '2026-01-10' }, {}, '2026-07-10'], ['PH', 'ordered_content', { order_received: '2026-01-10', order_renewed: '2026-07-01' }, {}, '2027-01-01'],
      ['TH', 'vat_document', { return_filed: '2026-01-15' }, {}, '2031-01-15'], ['TH', 'vat_document', { return_filed: '2026-01-15' }, { ordered7Years: true }, '2033-01-15'], ['TH', 'traffic_data', { created: '2026-01-01' }, {}, '2026-04-01'], ['TH', 'subscriber_identity', { service_ended: '2026-01-01' }, {}, '2026-04-01'],
      ['US', 'preservation_request', { order_received: '2026-01-01' }, {}, '2026-04-01'], ['US', 'preservation_request', { order_received: '2026-01-01', order_renewed: '2026-04-01' }, {}, '2026-06-30'], ['US', 'drug_content', { closed: '2026-01-01' }, {}, '2026-04-01'], ['US', 'privacy_request_log', { closed: '2026-01-15' }, {}, '2028-01-15'], ['US', 'child_safety_report', { submitted: '2028-02-29' }, {}, '2029-02-28'],
      ['any', 'alert_excerpt', { closed: '2026-01-01' }, {}, '2026-01-31'], ['any', 'alert_decision', { closed: '2026-01-01' }, {}, '2026-06-30'],
    ];
    for (const [market, record, days, condition, expected] of cases) assert.equal(until(market, record, days, condition), expected, `${market} ${record} ${JSON.stringify(days)} ${JSON.stringify(condition)}`);
    assert.deepEqual([...new Set(cases.map(([, record]) => record))].sort(), [...RECORD_KINDS].sort(), 'every kind has a case'); assert.deepEqual([6, 24, 99, 1].map(orderedMonths => until('TH', 'traffic_data', { created: '2026-01-01' }, { orderedMonths })), ['2026-07-01', '2028-01-01', '2028-01-01', '2026-04-01'], 'the longer of the two, and never more than two years');
  });
  it('is the longest of all rules that were assigned, and no answer as long as one thing is missing', () => {
    const days = { fiscal_year_end: at('2026-12-31T00:00:00Z'), return_due: at('2027-02-28T00:00:00Z') }, both = keepUntil([{ market: 'US', record: 'company_return' }, { market: 'VN', record: 'accounting_voucher' }, { market: 'JP', record: 'tax_books' }], days); assert.equal(both.until && day(both.until), '2036-12-31'); assert.equal(both.until && both.rules.length, 3);
    for (const [assigned, known] of [[[], days], [[{ market: 'US', record: 'company_return' }], {}], [[{ market: 'US', record: 'company_return' }], { fiscal_year_end: null }], [[{ market: 'US', record: 'company_return' }], { fiscal_year_end: new Date('no day') }], [[{ market: 'JP', record: 'accounting_voucher' }], days], [[{ market: 'US', record: 'company_return' }, { market: 'TH', record: 'vat_document' }], days], [[{ market: 'PH', record: 'tax_books' }], { fiscal_year_end: days.fiscal_year_end }]] as const) { const answer = keepUntil(assigned as never, known as never); assert.equal(answer.until, null, JSON.stringify(assigned)); assert.ok(answer.until === null && answer.missing.length > 0); }
  });
  it('says for each number how it was checked, and calls none of them confirmed', () => { for (const rule of RETENTION_RULES) { assert.ok(['excerpt', 'secondary', 'proposal'].includes(rule.basis), rule.id); assert.ok(rule.source.length > 5); } });
});
describe('child safety duties', () => {
  const T = { opened: at('2027-02-01T00:00:00Z'), reported_by_user: at('2027-02-01T00:00:00Z'), known: at('2027-02-01T01:00:00Z'), blocked: at('2027-02-01T00:00:00Z'), submitted: at('2027-02-01T03:00:00Z'), transaction: at('2027-01-20T00:00:00Z'), order_received: at('2027-02-10T00:00:00Z') };
  it('are all there when the country is not known, and only those of the country when it is', () => {
    const ids = (markets: Market[], times = T, byUser = true) => dutiesOf(markets, times, { byUser }).map(duty => duty.id); assert.deepEqual(ids([]).sort(), DUTIES.map(duty => duty.id).sort());
    for (const market of MARKETS) { const own = ids([market]); assert.ok(own.includes('us_report') && own.includes('us_keep') && own.includes('block'), market); assert.deepEqual(own.filter(id => /^(vn|jp|ph|th)_/.test(id) && !id.startsWith(market.toLowerCase())), [], market); }
    assert.ok(!ids(['US'], T, false).some(id => id.startsWith('us_ca_')), 'California asks this for reports of members'); assert.deepEqual(ids(['PH'], { opened: T.opened } as never), ['block', 'triage'], 'what has not happened starts no clock');
  });
  it('begin in California with the first moment of 2027', () => { const one = (text: string) => dutiesOf(['US'], { reported_by_user: at(text) }, { byUser: true }).length; assert.deepEqual([one('2027-01-01T07:59:59Z'), one('2027-01-01T08:00:00Z')], [0, 3]); });
});
describe('notices', () => {
  const facts: NoticeFacts = { features: ['hosting', 'account'], reasons: 'SYNTHETIC reason', facts: 'SYNTHETIC facts', automation: 'SYNTHETIC automation', until: at('2027-02-01T00:00:00Z'), caseNumber: 'RS-0123456789', code: 'ABCDEFGHJKMN', timeZone: 'Asia/Bangkok' };
  it('come in the language of the person and always in English, with everything in both', () => {
    for (const market of MARKETS) for (const language of [...NOTICE_LANGUAGES, 'tl', 'de', null]) { const { title, body } = restrictionNotice(facts, { language, market }), parts = body.split('\n\n'), own = language === 'tl' ? 'fil' : NOTICE_LANGUAGES.includes(language as never) ? language : MARKET[market].language; assert.equal(parts.length, own === 'en' ? 1 : 2, `${market} ${language}`); assert.ok(title.includes('A temporary restriction')); for (const part of parts) for (const said of [facts.reasons, facts.facts, facts.automation, facts.caseNumber, facts.code, '24', 'Request review', '2027']) assert.ok(part.includes(said), `${market} ${language} ${said}`); }
    assert.equal(TRANSLATIONS_REVIEWED, false, 'nobody has reviewed them');
  });
  it('are stopped when they lead to somebody', () => { for (const text of ['Ask someone@example.invalid', 'seen by @reporter_1', `about ${'11111111-1111-4111-8111-111111111111'}`, 'call +66 81 234 5678', 'see https://example.invalid']) assert.ok(namesSomebody(text), text); for (const text of ['Three reports in 2026 about messages at 22:30.', 'The photos are the same as before.']) assert.equal(namesSomebody(text), null, text); });
  it('name the emergency numbers the app has, and a helpline for children only where the brief has one', () => { for (const market of MARKETS) assert.ok(emergencyNumbers(market).emergency, market); assert.deepEqual(MARKETS.map(market => emergencyNumbers(market).child), [null, '111', '189', null, null]); });
  it('carry a code that nobody guesses and everybody can read', () => { const codes = new Set(Array.from({ length: 500 }, newCode)); assert.equal(codes.size, 500); for (const code of codes) assert.match(code, /^[2-9A-HJKMNP-TV-Z]{12}$/); });
});
describe('money in the five countries', () => {
  const tax = { id: 'synthetic', computeTax: async (line: any) => ({ status: 'ok', value: { ...line, taxMinor: Math.floor(line.amountMinor / 10), remittedBy: 'seller' } }), marketStatus: () => ({ configured: true }), attests: () => true } as never;
  for (const market of MARKETS) it(`${market}: price, fee, tip and tax stand apart, and not one unit is lost, also in a currency without cents`, async () => {
    for (const serviceMinor of [1, 9, 10, 99, 12_345, 7_654_321]) for (const tipMinor of [0, 1, 500]) {
      const made = await quoteBookingCharge({ serviceMinor, tipMinor, currency: MARKET[market].currency, buyerMarket: 'US', sellerMarket: market }, tax); assert.ok(made.ok); const { quote } = made, line = (key: string) => quote.lines.find(each => each.key === key)?.amount.amountMinor ?? 0;
      assert.equal(quote.amount.currency, MARKET[market].currency); assert.equal(line('commission_from_service'), Math.floor(serviceMinor / 10), 'ten percent of the service, and nothing of the tip'); assert.equal(line('service') + line('tip') + line('tax'), line('total')); assert.equal(line('buddy_receives') + line('commission_from_service'), serviceMinor + tipMinor); assert.deepEqual([quote.components.serviceMinor, quote.components.tipMinor], [serviceMinor, tipMinor]);
    }
  });
  it('names the bank route of the country, in its currency only', () => {
    assert.deepEqual([payoutRoute('US', 1, 'USD'), payoutRoute('VN', 1, 'VND'), payoutRoute('JP', 1, 'JPY'), payoutRoute('TH', 1, 'THB'), payoutRoute('PH', 5_000_000, 'PHP'), payoutRoute('PH', 5_000_001, 'PHP')], ['ACH', 'NAPAS', 'Zengin', 'PromptPay', 'InstaPay', 'PESONet']);
    for (const bad of [() => payoutRoute('JP', 1, 'USD'), () => payoutRoute('US', 0, 'USD'), () => payoutRoute('US', 1.5, 'USD'), () => payoutRoute('US', -1, 'USD')]) assert.throws(bad);
  });
  it('a federal form is due over both limits, for a card from the first payment, and for nobody while the filer is undecided', () => {
    const form = (over: object) => { const { form: name, due } = usFederalForm({ filer: 'provider', how: 'third_party_network', grossCents: 20_000_01, transactions: 201, ...over } as never); return [name, due]; };
    assert.deepEqual(form({}), ['1099-K', 'yes']); assert.deepEqual(form({ grossCents: 20_000_00 }), ['1099-K', 'no']); assert.deepEqual(form({ transactions: 200 }), ['1099-K', 'no']); assert.deepEqual(form({ how: 'direct_card', grossCents: 1, transactions: 1 }), ['1099-K', 'yes']); assert.deepEqual(form({ how: 'direct_pay' }), ['1099-NEC', 'undecided']); assert.deepEqual(form({ filer: 'undecided' }), [null, 'undecided']); assert.throws(() => form({ grossCents: 0.5 }));
    assert.deepEqual([dac7Possible({ euResident: true }), dac7Possible({ euResident: false }), dac7Possible({ euResident: null })], [true, false, null]);
  });
  it('a Buddy and a country are a no whenever something cannot be read', async () => {
    const db = (row: unknown, rpc: unknown) => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => row }) }) }), rpc: async () => rpc }), yes = { data: true, error: null };
    for (const [country, rpc, may] of [['Thailand', yes, true], ['Thailand', { data: false, error: null }, false], ['Thailand', { data: null, error: { code: '42883' } }, false], ['Thailand', { data: 'true', error: null }, false], ['France', { data: false, error: null }, true], ['Thailnd', yes, false], ['', yes, false], [null, yes, false]] as const) assert.equal(await guideMayWork(db({ data: { country }, error: null }, rpc), 'x'), may, `${country} ${JSON.stringify(rpc)}`);
    assert.equal(await guideMayWork(db({ data: null, error: { code: '57014' } }, yes), 'x'), false); assert.equal(await guideMayWork({ from: () => { throw new Error('no connection'); } }, 'x'), false); assert.equal(await marketLaunched(db({ data: { enabled: true }, error: null }, { data: false, error: null }), 'TH'), false); assert.equal(await marketLaunched(null, 'FR'), true, 'not one of the five: other locks');
  });
});
