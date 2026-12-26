/** Questions 6 to 9, 11 and 12 of the planning brief on a real database (records_and_requests.sql, services/retention,
 * services/markets/privacyRequests.ts and their routes). Everybody and everything in here is synthetic. */
import { after, before, beforeEach, describe, it as test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import requestsRouter from '../../routes/privacyRequests.js';
import { requestDue, REQUEST_KINDS } from '../../lib/markets/clocks.js';
import { MARKETS } from '../../lib/markets/markets.js';
import { openTaxNumber, sealTaxNumber } from '../../services/markets/taxNumber.js';
import { planRetention, replayAfterRestore, runRetention } from '../../services/retention/retentionPlan.js';
import { marketWorld, proposalFile } from '../helpers/marketWorld.js';
import { HAVE_DB } from './localDb.js';
import { refused, type Json } from './tableRulingsWorld.js';

const it = (name: string, run: () => Promise<void>) => test(name, { timeout: 60_000 }, run);
const DAY = 86_400_000, LONG = 'SYNTHETIC reasons that are long enough to be read', REASON = 'SYNTHETIC legal reason that is long enough';
describe('PROPOSED: holds, retention, requests about personal data, and who decided about money', { skip: !HAVE_DB }, () => {
  const w = marketWorld(['market_activation', 'safety_review', 'records_and_requests']), { owner, one, all, call, signUp, staff, send } = w, sc = () => w.it.bridge.client as any;
  before(async () => { await w.open([requestsRouter]); await w.turnOn('retention'); await w.turnOn('privacy_requests'); await owner.query("INSERT INTO public.restricted_readers(user_id,reads) VALUES($1,'staff_identity'),($1,'seller_tax')", [staff.third]); }); after(() => w.close()); beforeEach(() => w.fresh(...Object.values(staff)));

  /** A report with everything that hangs on it, closed so many days ago. */
  async function report({ days = 40, status = 'dismissed', target }: { days?: number | null; status?: string; target?: string } = {}) {
    const reporter = await signUp(), about = target ?? await signUp(), id = randomUUID(), evidence = randomUUID();
    await owner.query("INSERT INTO public.reports(id,reporter_id,target_type,target_id,reason_code,reason_detail,moderation_notes,severity,status,reviewed_at) VALUES($1,$2,'user',$3,'harassment','SYNTHETIC detail','SYNTHETIC notes','high',$4,$5)", [id, reporter, about, status, days === null ? null : new Date(Date.now() - days * DAY)]);
    await owner.query("INSERT INTO public.telegraph_report_evidence(id,report_id,target_type,target_id,body_snapshot,context,capture_status) VALUES($1,$2,'message',$3,'SYNTHETIC words','{\"near\":\"SYNTHETIC place\"}','captured')", [evidence, id, randomUUID()]);
    await owner.query("INSERT INTO public.report_evidence(report_id,evidence_type,content_ref) VALUES($1,'context','SYNTHETIC')", [id]); return { id, evidence, reporter, about };
  }
  const reportOf = (id: string) => one('SELECT * FROM public.reports WHERE id=$1', [id]), evidenceOf = (id: string) => one('SELECT * FROM public.telegraph_report_evidence WHERE id=$1', [id]);
  const hold = (table: string, recordIds: string[], over: Json = {}, as = 'first') => call('POST', '/admin/legal-holds', { table, recordIds, kind: 'claim', market: 'US', legalReason: REASON, reference: 'SYNTHETIC-1', ownerName: 'Synthetic Owner', days: 60, ...over }, as);
  const words = async (id: string, evidence: string) => { const r = await reportOf(id), e = await evidenceOf(evidence); return [r?.reason_detail ?? null, r?.moderation_notes ?? null, e?.body_snapshot ?? null, e?.context ?? null]; };
  const FULL = ['SYNTHETIC detail', 'SYNTHETIC notes', 'SYNTHETIC words', { near: 'SYNTHETIC place' }], EMPTY = [null, null, null, null];

  // ── Retention ─────────────────────────────────────────────────────────────
  it('takes the words out 30 days and the decision 180 days after a report was dismissed, and touches no other', async () => {
    const at29 = await report({ days: 29 }), at31 = await report({ days: 31 }), at179 = await report({ days: 179 }), at181 = await report({ days: 181 }), others = [await report({ days: 400, status: 'resolved' }), await report({ days: null, status: 'open' }), await report({ days: null })];
    const done = await runRetention(sc()); assert.deepEqual([done.ran, done.failed, done.unreadable], [true, 0, []]);
    assert.deepEqual(await words(at29.id, at29.evidence), FULL); for (const each of [at31, at179]) { assert.deepEqual(await words(each.id, each.evidence), EMPTY); assert.equal((await reportOf(each.id))!.status, 'dismissed', 'what was decided stays'); }
    assert.deepEqual([await reportOf(at181.id), await evidenceOf(at181.evidence)], [undefined, undefined]); for (const each of others) assert.deepEqual(await words(each.id, each.evidence), FULL);
  });
  it('does nothing at all without the switch or without a proof: neither the job nor the database', async () => {
    const { id, evidence } = await report({ days: 400 }), nothing = async (why: string) => {
      const done = await runRetention(sc()); assert.deepEqual([done.ran, done.why, done.planned], [false, why, 0]); assert.equal((await replayAfterRestore(sc())).ran, false);
      await refused(() => send("SELECT public.retention_apply('reports',$1,'delete')", [id]), /retention_is_off/); assert.deepEqual(await words(id, evidence), FULL); };
    await w.command('retention', 'stop'); await nothing('not_ready'); await w.flag('retention', false); await nothing('off'); await w.command('retention'); await nothing('off');
    const seen = await call('GET', '/admin/retention-plan'); assert.equal(seen.body.carriedOut, false); assert.ok(seen.body.counts['reports.delete'] >= 1, 'it is counted'); assert.deepEqual(await words(id, evidence), FULL); await w.flag('retention', true);
  });
  it('a legal hold keeps exactly its records, and an open appeal keeps the report', async () => {
    const held = await report({ days: 200 }), heldEvidence = await report({ days: 200 }), appealed = await report({ days: 200 }), free = await report({ days: 200 });
    assert.equal((await hold('reports', [held.id])).status, 201); assert.equal((await hold('telegraph_report_evidence', [heldEvidence.evidence])).status, 201);
    await owner.query("INSERT INTO public.appeals(appellant_id,target_type,target_id,reason,state) VALUES($1,'account_warning',$2,'SYNTHETIC reason','submitted')", [appealed.about, randomUUID()]);
    await runRetention(sc()); assert.equal((await reportOf(held.id))!.reason_detail, 'SYNTHETIC detail'); assert.ok(await reportOf(heldEvidence.id)); assert.equal((await evidenceOf(heldEvidence.evidence))!.body_snapshot, 'SYNTHETIC words'); assert.deepEqual(await words(appealed.id, appealed.evidence), FULL); assert.equal(await reportOf(free.id), undefined);
    await owner.query("UPDATE public.legal_holds SET starts_at=now()-interval '61 days', reviewed_at=now()-interval '61 days', review_due_at=now()-interval '1 day', expires_at=now()-interval '1 second' WHERE $1=ANY(record_ids)", [held.id]); await runRetention(sc()); assert.equal(await reportOf(held.id), undefined, 'the hold is over');
  });
  it('tries again after a failure, and later each time, and says so', async () => {
    const { id } = await report({ days: 200 }); await owner.query("CREATE FUNCTION public.synthetic_no() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'synthetic outage'; END$$; CREATE TRIGGER synthetic_no BEFORE DELETE ON public.reports FOR EACH ROW EXECUTE FUNCTION public.synthetic_no()");
    const failure = () => one("SELECT * FROM public.retention_failures WHERE record_id=$1 AND action='delete'", [id]);
    try {
      assert.ok((await runRetention(sc())).failed >= 1); assert.equal((await failure())!.tries, 1); assert.ok(await reportOf(id)); assert.equal((await runRetention(sc())).results.waiting! >= 1, true); assert.equal((await failure())!.tries, 1, 'not before its time');
      await owner.query("UPDATE public.retention_failures SET next_try_at=now()-interval '1 second'"); await runRetention(sc()); assert.equal((await failure())!.tries, 2); assert.ok((await failure())!.next_try_at > new Date(Date.now() + 5 * 3_600_000));
    } finally { await owner.query('DROP TRIGGER synthetic_no ON public.reports; DROP FUNCTION public.synthetic_no()'); }
    await owner.query("UPDATE public.retention_failures SET next_try_at=now()-interval '1 second'"); await runRetention(sc()); assert.deepEqual([await reportOf(id), await failure()], [undefined, undefined]);
  });
  it('takes out again what a restored backup brought back, and nothing that is held since', async () => {
    const { id, evidence, reporter, about } = await report({ days: 200 }), row = (await reportOf(id))!; await runRetention(sc()); assert.equal(await reportOf(id), undefined);
    const restore = () => owner.query("INSERT INTO public.reports(id,reporter_id,target_type,target_id,reason_code,reason_detail,severity,status,reviewed_at) VALUES($1,$2,'user',$3,'harassment','SYNTHETIC detail','high','dismissed',$4)", [id, reporter, about, row.reviewed_at]);
    await restore(); await hold('reports', [id]); await replayAfterRestore(sc()); assert.ok(await reportOf(id), 'held'); await owner.query('UPDATE public.legal_holds SET released_at=now() WHERE $1=ANY(record_ids)', [id]);
    const done = await replayAfterRestore(sc()); assert.ok(done.ran && done.planned >= 1 && done.failed === 0); assert.equal(await reportOf(id), undefined); void evidence;
    await refused(() => send("SELECT public.retention_apply('profiles',$1,'delete')", [about]), /retention_unknown/); for (const table of ['rent_buddy_booking_payments', 'payment_transactions', 'money_approvals']) await refused(() => send('SELECT public.retention_apply($1,$2,$3)', [table, randomUUID(), 'delete']), /retention_unknown/);
  });
  it('takes nothing for over that could not be read', async () => {
    const { id, evidence } = await report({ days: 200 }), broken = { ...sc(), rpc: sc().rpc.bind(sc()), from: (table: string) => (table === 'reports' || table === 'telegraph_report_evidence' ? { select: () => new Proxy({}, { get: (_t, key) => (key === 'then' ? (done: any) => done({ data: null, error: { code: '57014' } }) : () => new Proxy({}, { get: (_x, inner) => (inner === 'then' ? (done: any) => done({ data: null, error: { code: '57014' } }) : () => broken.from(table).select()) })) }) } : sc().from(table)) } as any;
    const plan = await planRetention(broken); assert.deepEqual([plan.due.filter(due => due.table !== 'privacy_requests'), plan.unreadable.length], [[], 3]); await runRetention(broken); assert.deepEqual(await words(id, evidence), FULL);
  });

  // ── Legal holds ───────────────────────────────────────────────────────────
  it('copies what it holds, so the account can go meanwhile, and gives the copy only to somebody who says why', async () => {
    const { id, evidence, reporter } = await report({ days: 5 }), made = await hold('telegraph_report_evidence', [evidence]); assert.equal(made.status, 201, JSON.stringify(made.body)); const at = made.body.id;
    await owner.query('DELETE FROM public.report_evidence WHERE report_id=$1', [id]); await owner.query('DELETE FROM auth.users WHERE id=$1', [reporter]); assert.equal(await evidenceOf(evidence), undefined, 'it went with the account');
    const read = (by: string, why: string, to: string | null = null) => send<Json>('SELECT public.legal_hold_read($1,$2,$3,$4,$5)', [at, evidence, by, why, to]);
    await refused(() => send('SELECT count(*) FROM public.legal_hold_copies'), /permission denied/); await refused(() => read(staff.first!, 'why'), /violates/); await refused(() => read(randomUUID(), REASON), /legal_hold_not_allowed/);
    const copy = await read(staff.first!, REASON, 'SYNTHETIC authority'); assert.deepEqual([copy.body_snapshot, copy.id], ['SYNTHETIC words', evidence]); const log = await all('SELECT who,what,handed_to FROM public.restricted_access_log WHERE record=$1', [`${at}/${evidence}`]); assert.deepEqual(log, [{ who: staff.first, what: 'hold_copy', handed_to: 'SYNTHETIC authority' }]);
    await refused(() => owner.query('DELETE FROM public.restricted_access_log'), /only_grows/); assert.equal((await call('POST', `/admin/legal-holds/${at}`, { what: 'release' })).status, 200); assert.equal(await read(staff.first!, REASON), null); assert.equal((await one('SELECT count(*)::int AS n FROM public.legal_hold_copies WHERE hold_id=$1', [at]))!.n, 0);
  });
  it('is never about a whole account, a record that does not exist, or a time without an end', async () => {
    const { id } = await report(), count = async () => (await one('SELECT count(*)::int AS n FROM public.legal_holds'))!.n, was = await count();
    for (const [table, ids, over, status] of [['profiles', [staff.first!], {}, 409], ['reports', [randomUUID()], {}, 409], ['reports', [id, randomUUID()], {}, 409], ['reports', [], {}, 400], ['reports', [id], { days: 731 }, 400], ['reports', [id], { days: 366 }, 409], ['reports', [id], { legalReason: 'short' }, 400], ['reports', [id], { ownerName: '' }, 400], ['reports', [id], { kind: 'preservation_request', days: 91 }, 409]] as const) assert.equal((await hold(table, [...ids], over)).status, status, JSON.stringify([table, over]));
    assert.equal((await hold('reports', [id], {}, await signUp())).status, 403); assert.equal(await count(), was);
  });
  it('is looked at every 90 days, and a request of an authority is renewed once', async () => {
    const { id } = await report({ days: 5 }), at = (await hold('reports', [id], { kind: 'preservation_request', days: 90 })).body.id, step = (body: Json) => call('POST', `/admin/legal-holds/${at}`, body), row = () => one('SELECT * FROM public.legal_holds WHERE id=$1', [at]);
    assert.ok((await row())!.review_due_at - (await row())!.reviewed_at <= 90 * DAY + 3_600_000); await owner.query("UPDATE public.legal_holds SET reviewed_at=now()-interval '89 days', review_due_at=now()-interval '1 hour' WHERE id=$1", [at]); const seen = (await call('GET', '/admin/legal-holds')).body.holds.find((each: Json) => each.id === at); assert.equal(seen.review_overdue, true); assert.equal(await send("SELECT public.legal_hold_on('reports',$1)", [id]), true, 'a late look destroys nothing');
    assert.equal((await step({ what: 'renew', days: 91 })).status, 409); assert.equal((await step({ what: 'renew', days: 90 })).status, 200); assert.equal((await step({ what: 'renew', days: 1 })).status, 409, 'a second time'); assert.equal((await step({ what: 'keep' })).status, 200);
  });

  // ── Requests about personal data ──────────────────────────────────────────
  for (const market of MARKETS) it(`${market}: every kind of request gets both deadlines of the country, also with an open report about the person`, async () => {
    for (const kind of REQUEST_KINDS) for (const reported of [false, true]) {
      const id = await signUp({ country: market }); if (reported) await report({ days: null, status: 'open', target: id });
      const asked = await call('POST', '/me/privacy-requests', { kind, statement: 'SYNTHETIC request' }, id); assert.equal(asked.status, 201, JSON.stringify(asked.body)); const row = (await one('SELECT * FROM public.privacy_requests WHERE reference=$1', [asked.body.reference]))!, due = requestDue(kind, market, row.received_at);
      assert.deepEqual([row.user_id, row.market, +row.answer_due_at, +row.done_due_at, row.longest_extension_days], [id, market, +due.answer, +due.done, due.longestExtensionDays]); assert.equal((await call('POST', '/me/privacy-requests', { kind }, id)).status, 409, 'one at a time'); w.fresh(id);
    }
  });
  it('is closed with reasons and with what is kept, why and until when. The log stays two years and the words 30 days', async () => {
    const id = await signUp({ country: 'VN' }), asked = await call('POST', '/me/privacy-requests', { kind: 'erase', statement: 'SYNTHETIC request' }, id), row = (await one('SELECT * FROM public.privacy_requests WHERE reference=$1', [asked.body.reference]))!, step = (body: Json, as = 'first') => call('POST', `/admin/privacy-requests/${row.id}`, body, as);
    assert.equal((await step({ step: 'extend', days: 21, reason: LONG })).status, 409); assert.equal((await step({ step: 'extend', days: 5, reason: 'short' })).status, 400); assert.equal((await step({ step: 'extend', days: 20, reason: LONG })).status, 200); assert.equal((await step({ step: 'extend', days: 1, reason: LONG })).status, 409, 'once');
    assert.equal((await step({ step: 'close', outcome: 'partly', reasons: LONG })).status, 409, 'partly, and nothing named'); assert.equal((await step({ step: 'close', outcome: 'refused', reasons: 'short' })).status, 400); assert.equal((await step({ step: 'close', outcome: 'done', reasons: LONG }, id)).status, 403);
    const kept = [{ what: 'the record of one payment', why: 'tax law asks for it', until: '2036-12-31' }]; assert.equal((await step({ step: 'close', outcome: 'partly', reasons: LONG, kept })).status, 200); assert.equal((await step({ step: 'answer' })).status, 409);
    const seen = (await call('GET', '/me/privacy-requests', undefined, id)).body.requests[0]; assert.deepEqual([seen.outcome, seen.kept], ['partly', kept]); assert.match((await one("SELECT body FROM public.notifications WHERE user_id=$1 AND body LIKE '%keep%'", [id]))!.body, /We keep the record of one payment until 2036-12-31, because tax law asks for it/);
    const age = (days: number) => owner.query("UPDATE public.privacy_requests SET closed_at=now()-make_interval(days=>$2), forget_at=now()-make_interval(days=>$2)+interval '24 months' WHERE id=$1", [row.id, days]), now = () => one('SELECT statement FROM public.privacy_requests WHERE id=$1', [row.id]);
    await age(29); await runRetention(sc()); assert.equal((await now())!.statement, 'SYNTHETIC request'); await age(31); await runRetention(sc()); assert.deepEqual(await now(), { statement: null }); await age(729); await runRetention(sc()); assert.ok(await now()); await age(733); await runRetention(sc()); assert.equal(await now(), undefined);
    await refused(() => owner.query("INSERT INTO public.privacy_requests(reference,kind,market,answer_due_at,done_due_at,outcome,outcome_reasons,closed_at,forget_at) VALUES('PR-0000000000','erase','US',now(),now(),'done','SYNTHETIC reasons that are long',now(),now()+interval '23 months')"), /privacy_requests_log/);
  });
  it('stays when the account is deleted, without leading to it, and is not stored while it is off or the country is unknown', async () => {
    const id = await signUp({ country: 'JP' }), asked = await call('POST', '/me/privacy-requests', { kind: 'erase' }, id); await owner.query('DELETE FROM auth.users WHERE id=$1', [id]); assert.equal((await one('SELECT user_id FROM public.privacy_requests WHERE reference=$1', [asked.body.reference]))!.user_id, null);
    const nobody = await signUp({ country: 'FR' }), here = await signUp({ country: 'PH' }); assert.equal((await call('POST', '/me/privacy-requests', { kind: 'access' }, nobody)).status, 409); await w.flag('privacy_requests', false); assert.equal((await call('POST', '/me/privacy-requests', { kind: 'access' }, here)).status, 404); assert.equal((await call('GET', '/me/privacy-requests', undefined, here)).body.available, false); await w.flag('privacy_requests', true);
    assert.equal((await one('SELECT count(*)::int AS n FROM public.privacy_requests WHERE user_id=ANY($1)', [[nobody, here]]))!.n, 0);
  });
  it('an accepted objection ends an open match and keeps the person out of the matching', async () => {
    const id = await signUp({ country: 'TH' }), ref = 'SC-00000000AAAA'; await owner.query("INSERT INTO public.safety_cases(case_ref,market,offence,severity,finding,authority,evidence_ref,notice_given_at,appeal_status,decided_at,expires_at,confirmed_at,reviewed_at,review_due_at,state) VALUES($1,'TH','scam','repeated_harm','SYNTHETIC finding with words','SYNTHETIC','SYNTHETIC',now(),'not_appealed',now(),now()+interval '10 days',now(),now(),now()+interval '10 days','active')", [ref]);
    await owner.query("INSERT INTO public.ban_return_matches(user_id,case_ref,matched_on,review_priority,look_due_at,expires_at) VALUES($1,$2,'phone','raised',now(),now()+interval '1 day')", [id, ref]);
    const asked = await call('POST', '/me/privacy-requests', { kind: 'object' }, id), row = (await one('SELECT id FROM public.privacy_requests WHERE reference=$1', [asked.body.reference]))!; assert.equal((await call('POST', `/admin/privacy-requests/${row.id}`, { step: 'close', outcome: 'done', reasons: LONG })).status, 200);
    assert.deepEqual([(await one('SELECT state FROM public.ban_return_matches WHERE user_id=$1', [id]))!.state, (await one('SELECT accepted_by FROM public.matching_exclusions WHERE user_id=$1', [id]))!.accepted_by], ['ended', staff.first]);
  });

  // ── Money and staff ───────────────────────────────────────────────────────
  it('writes down who decided about money, in every table in which somebody does, whichever program did it', async () => {
    const { insert } = await w.maker() as any, tables: Record<string, [string, string]> = { rab_finance_decisions: ['operator_id', 'INSERT'], rab_payout_reconciliations: ['operator_id', 'INSERT'], rab_refund_reconciliations: ['operator_id', 'INSERT'], rab_segment_decisions: ['decided_by', 'INSERT'], trail_fare_outside_returns: ['recorded_by', 'INSERT'], rab_payout_responsibility: ['recorded_by', 'INSERT'], rent_buddy_payouts: ['released_by', 'UPDATE'], rent_buddy_monthly_payouts: ['released_by', 'UPDATE'] };
    void insert; const notes = await all("SELECT tgrelid::regclass::text AS tab, count(*)::int AS n FROM pg_trigger WHERE tgfoid='public.money_approval_note()'::regprocedure AND tgenabled='O' GROUP BY 1 ORDER BY 1"); assert.deepEqual(notes.map(row => row.tab).sort(), Object.keys(tables).sort());
    // Every column that says who of the team decided about money is watched, or named here with the reason why not.
    const known = await all("SELECT table_name||'.'||column_name AS at FROM information_schema.columns WHERE table_schema='public' AND column_name IN ('operator_id','decided_by','recorded_by','released_by','held_by','approved_by') AND table_name ~ '(pay|refund|fare|ledger|payout|fee|commission|finance|segment_decisions|creator_booking)' AND table_name NOT IN (SELECT table_name FROM information_schema.views WHERE table_schema='public') ORDER BY 1");
    const watched = new Set((await all("SELECT tgrelid::regclass::text||'.'||substr(tgname,12) AS at FROM pg_trigger WHERE tgfoid='public.money_approval_note()'::regprocedure")).map(row => row.at)); assert.deepEqual(known.map(row => row.at).filter(at => !watched.has(at)), ['creator_booking_rate_editions.approved_by' /* a price list for creators, no payment */]);
    // The real trigger on a table of its own shape, because these tables refuse a row without a real payment behind it.
    await owner.query("CREATE TABLE public.synthetic_money(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), operator_id uuid, kind text, reason text, payment_id uuid); CREATE TRIGGER synthetic_note AFTER INSERT OR UPDATE ON public.synthetic_money FOR EACH ROW EXECUTE FUNCTION public.money_approval_note('operator_id','kind','reason','payment_id','id')");
    const payment = randomUUID(), row = (await owner.query("INSERT INTO public.synthetic_money(operator_id,kind,reason,payment_id) VALUES($1,'refund','SYNTHETIC reason',$2) RETURNING id", [staff.second, payment])).rows[0].id; await owner.query("INSERT INTO public.synthetic_money(kind) VALUES('by a machine')"); await owner.query("UPDATE public.synthetic_money SET reason='changed' WHERE id=$1", [row]);
    const noted = await all("SELECT * FROM public.money_approvals WHERE source_table='synthetic_money'"); assert.equal(noted.length, 1); assert.deepEqual([noted[0]!.role, noted[0]!.decision, noted[0]!.reason, noted[0]!.transaction_ref, noted[0]!.source_id], ['admin', 'synthetic_money.refund', 'SYNTHETIC reason', payment, row]); assert.ok(!JSON.stringify(noted).includes(staff.second!), 'a reference, and not the account');
    await refused(() => owner.query("UPDATE public.money_approvals SET reason='other'"), /only_grows/); await refused(() => send('DELETE FROM public.money_approvals'), /permission denied/); await owner.query('DROP TABLE public.synthetic_money');
    const ref = noted[0]!.staff_ref, read = (by: string, why = REASON) => send<Json>('SELECT public.staff_identity_read($1,$2,$3)', [ref, by, why]); await refused(() => send('SELECT count(*) FROM public.staff_identities'), /permission denied/); await refused(() => send("INSERT INTO public.restricted_readers(user_id,reads) VALUES($1,'staff_identity')", [staff.first]), /permission denied/); await refused(() => read(staff.first!), /restricted_not_allowed/); await refused(() => read(staff.third!, 'why'), /violates/);
    assert.equal((await read(staff.third!)).name, 'second'); assert.deepEqual(await all('SELECT who FROM public.restricted_access_log WHERE record=$1', [ref]), [{ who: staff.third }]);
    await owner.query('DELETE FROM auth.users WHERE id=$1', [staff.second]).catch(() => {}); assert.equal((await read(staff.third!)).name, 'second', 'who approved is found also after they left');
    await runRetention(sc()); assert.ok(await read(staff.third!), 'without a day nobody has said that it is over'); await owner.query("UPDATE public.staff_identities SET needed_until=current_date-1 WHERE staff_ref=$1", [ref]); await runRetention(sc()); assert.equal(await read(staff.third!), null); assert.equal((await all("SELECT 1 FROM public.money_approvals WHERE staff_ref=$1", [ref])).length, 1, 'the decision stays');
  });
  it('keeps the tax number of a Buddy sealed, apart from their page, and closes it to daily work after the last payment', async () => {
    const env = { SELLER_TAX_KEY: 'synthetic-key-for-this-test-only-000000' } as NodeJS.ProcessEnv, seller = await signUp({ country: 'VN' }), number = 'SYN-123456789', sealed = sealTaxNumber(number, seller, 'VN', env);
    const store = (over: Json = {}) => { const row: Json = { seller_user_id: seller, market: 'VN', legal_name: 'Synthetic Person', tax_residence: 'VN', tax_id_sealed: sealed, provider_reference: 'acct_synthetic', ...over }; return send(`INSERT INTO public.seller_tax_records(${Object.keys(row).join(',')}) VALUES(${Object.keys(row).map((_, at) => `$${at + 1}`).join(',')})`, Object.values(row)); };
    for (const over of [{ tax_id_sealed: number }, { provider_reference: 'VN 0123456789 bank' }, { legal_name: 'Card 4242424242424242' }, { market: 'FR' }]) await refused(() => store(over), /violates/); await store();
    const stored = JSON.stringify(await one('SELECT * FROM public.seller_tax_records WHERE seller_user_id=$1', [seller])); assert.ok(!stored.includes('123456789')); const read = (by: string, use: string) => send<Json>('SELECT public.seller_tax_read($1,$2,$3,$4,$5)', [seller, 'VN', by, use, REASON]);
    await refused(() => send('SELECT count(*) FROM public.seller_tax_records'), /permission denied/); await refused(() => read(seller, 'operations'), /restricted_not_allowed/); await refused(() => read(staff.first!, 'tax'), /restricted_not_allowed/);
    const daily = await read(staff.first!, 'operations'); assert.equal('tax_id_sealed' in daily, false); const full = await read(staff.third!, 'tax'); assert.equal(openTaxNumber(full.tax_id_sealed, seller, 'VN', env), number);
    for (const [who, market, key] of [[randomUUID(), 'VN', env], [seller, 'TH', env], [seller, 'VN', { SELLER_TAX_KEY: 'another-key-that-is-long-enough-000000' } as NodeJS.ProcessEnv], [seller, 'VN', {}]] as const) assert.equal(openTaxNumber(sealed, who, market, key as NodeJS.ProcessEnv), null); assert.throws(() => sealTaxNumber(number, seller, 'VN', {}), /never stored open/);
    await owner.query('UPDATE public.seller_tax_records SET settled_at=now() WHERE seller_user_id=$1', [seller]); await refused(() => read(staff.first!, 'operations'), /seller_tax_settled/); assert.ok(await read(staff.third!, 'tax')); await owner.query('DELETE FROM auth.users WHERE id=$1', [seller]); assert.ok(await read(staff.third!, 'tax'), 'a duty outlives the page'); assert.equal((await all("SELECT 1 FROM public.restricted_access_log WHERE what='seller_tax'")).length, 4);
  });

  it('says NO-GO with every line that is open, and also when the database does not answer', async () => {
    const seen = await call('GET', '/admin/market-readiness'); assert.equal(seen.body.status, 'NO-GO'); const payments = seen.body.features.find((each: Json) => each.feature === 'payments'); assert.equal(payments.state, 'off'); assert.equal(payments.missing.length, 22, 'two of the 24 lines belong to retention and to the requests as well, and those are confirmed in this copy'); assert.ok(payments.missing.every((line: Json) => line.why === 'none' && line.what));
    assert.equal(seen.body.features.find((each: Json) => each.feature === 'retention').state, 'on', 'in this copy only'); assert.equal((await call('GET', '/admin/market-readiness', undefined, await signUp())).status, 403);
  });
  it('is for the server alone, applies twice without a change, and leaves nothing when it is taken back', async () => {
    for (const role of ['anon', 'authenticated']) for (const sql of ['SELECT count(*) FROM public.privacy_requests', 'SELECT count(*) FROM public.legal_holds', "SELECT public.records_forget()", "SELECT public.legal_hold_on('reports',gen_random_uuid())"]) await refused(() => send(sql, [], role), /permission denied/);
    const was = await w.catalog(); await owner.query(proposalFile('records_and_requests')); assert.deepEqual(await w.catalog(), was); await w.flag('retention', false); await w.flag('privacy_requests', false);
    await refused(() => owner.query(proposalFile('records_and_requests.rollback')), /in force or a request is open/); await owner.query('ROLLBACK'); await owner.query("UPDATE public.legal_holds SET released_at=now() WHERE released_at IS NULL; UPDATE public.privacy_requests SET outcome='done', outcome_reasons='SYNTHETIC reasons that are long', closed_at=now(), forget_at=now()+interval '24 months' WHERE outcome IS NULL");
    await owner.query(proposalFile('records_and_requests.rollback')); const left = (await w.catalog()).filter(line => /legal_hold|retention_|privacy_request|money_|staff_identit|seller_tax|restricted_/.test(line) && !/market_|safety_review/.test(line)); assert.deepEqual(left.filter(line => !w.it.pristine.includes(line)), []);
  });
});
