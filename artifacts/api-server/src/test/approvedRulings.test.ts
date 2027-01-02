/** Only what the owner said yes to is carried out. These tests ask one question in many
 * ways: which tables were named in a call to the database? The database here is a small
 * stand-in. What a real one does with the calls is in db/accountTableRulingsService.db.test.ts. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APPROVALS, type Approval } from '../lib/deletion/approvals.js';
import { FATES, groupDigest, PROPOSAL_GROUPS, stepsDigest, TABLE_PROPOSALS, type Fate, type RulingStep, type TableProposal } from '../lib/deletion/proposals/index.js';
import { APPROVALS_UNFIT, approvedRulingsReady, approvedWork, carryOutApprovedRulings, MOST_CALLS, ROWS_AT_ONCE, rowsIn, RULING_STOPPED, rulingStopped, STILL_WRITTEN, stoppedAt, type Rulings } from '../services/accountDeletion/approvedRulings.js';

const USER = 'dddddddd-0000-4000-8000-000000000001', CLAIM = { request: 'aaaaaaaa-0000-4000-8000-000000000001', token: 'bbbbbbbb-0000-4000-8000-000000000001' };
const gone: RulingStep = { act: 'delete', column: 'user_id' }, unnamed: RulingStep = { act: 'clear', column: 'user_id' };
/** Reads another table to find its rows, or to see that nobody else is concerned. */
const alone = (...tables: string[]): RulingStep => ({ ...gone, alone: tables.map(table => ({ table, key: 'parent_id', by: 'user_id' })) });
const through = (table: string): RulingStep => ({ act: 'delete', column: 'parent_id', through: { table, key: 'id', by: 'user_id' } });
const proposal = (table: string, group: string, fate: Fate, ...steps: RulingStep[]): TableProposal => ({ table, group, fate, steps, holds: 'synthetic', why: 'synthetic', evidence: 'synthetic' });
const first = (one: TableProposal): TableProposal => ({ ...one, first: true });
const after = (one: TableProposal, ...tables: string[]): TableProposal => ({ ...one, after: tables });
const yes = (group: string, proposals: readonly TableProposal[]): Approval => ({ group, digest: groupDigest(group, proposals), on: '2026-12-24' });

/** Every fate. One question where two of four tables change, one more that changes rows,
 * one that is still open, and one where nothing has to be done. */
const LIST = [
  proposal('goes_table', 'everything', 'goes'), proposal('remove_table', 'everything', 'remove', gone), proposal('unname_table', 'everything', 'unname', unnamed),
  proposal('keep_table', 'everything', 'keep'), proposal('ask_table', 'open question', 'ask'), proposal('other_table', 'another', 'remove', gone),
  proposal('kept_a', 'only kept', 'keep'), proposal('goes_b', 'only kept', 'goes'), proposal('undone_unname', 'only kept', 'unname'),
];
type Call = { name: string; args: any };
/** Answers both questions, and notes every call. `rows`: how many rows of each table still
 * name the person. `instead` gives another answer for one table or question, or throws, and
 * the only answer to a question that no other table here has. */
function database(rows: Record<string, number> = {}, instead: (call: Call, nth: number) => unknown = () => undefined) {
  const calls: Call[] = [], touch = (what: string) => assert.fail(`nothing but the two questions is asked, and this was ${what}`);
  const sc = new Proxy({}, { get(_, name) {
    if (name === 'then') return undefined;
    if (name !== 'rpc') return touch(String(name));
    return async (fn: string, args: any) => {
      const call = { name: fn, args }; calls.push(call);
      const other = instead(call, calls.length); if (other !== undefined) return other;
      if (fn === 'account_table_rulings_ready') return { data: true, error: null };
      if (fn !== 'apply_account_table_ruling') return touch(fn);
      const left = rows[args.p_table] ?? 0, touched = Math.min(left, args.p_limit); rows[args.p_table] = left - touched;
      return { data: { touched, done: left <= args.p_limit }, error: null };
    };
  } });
  const named = () => calls.flatMap(({ name, args }) => (name === 'account_table_rulings_ready' ? Object.keys(args.p_rulings) : name === 'apply_account_table_ruling' ? [args.p_table] : []));
  return { sc, calls, rows, named };
}
const FULL = () => ({ remove_table: 3, unname_table: 2, other_table: 4, keep_table: 9, ask_table: 9, goes_table: 9 });
/** The question before the claim, and both calls after it. */
async function whole(db: ReturnType<typeof database>, given?: Rulings) {
  const ready = await approvedRulingsReady(db.sc, given), early = await carryOutApprovedRulings(db.sc, USER, CLAIM, 'first', given);
  return { ready, early, touched: await carryOutApprovedRulings(db.sc, USER, CLAIM, 'last', given) };
}
const last = (db: ReturnType<typeof database>, given: Rulings) => carryOutApprovedRulings(db.sc, USER, CLAIM, 'last', given);

describe('approved rulings of an account deletion', () => {
  it('asks the database nothing while there is no yes, whatever is proposed', async () => {
    assert.deepEqual([...new Set(LIST.map(({ fate }) => fate))].sort(), [...FATES].sort(), 'the list has every fate');
    for (const proposals of [LIST, LIST.map(first), ...LIST.map(one => [one]), []]) {
      const db = database(FULL());
      assert.deepEqual(await whole(db, { proposals, approvals: [] }), { ready: true, early: {}, touched: {} });
      assert.deepEqual(db.calls, []); assert.deepEqual(db.rows, FULL());
    }
  });

  it('names no table of the real list whose question has no yes', async () => {
    const db = database({}, ({ name }) => (name.startsWith('account_') && name.endsWith('_ready') ? { data: true, error: null } : undefined)), said = new Set(APPROVALS.map(({ group }) => group));
    // While something that a step needs is not built, a yes lets no deletion start and names no table.
    const waits = TABLE_PROPOSALS.some(each => said.has(each.group) && each.steps.length > 0 && each.needs);
    assert.equal(await approvedRulingsReady(db.sc), !waits, 'the approvals that are in the code fit the proposals that are in the code');
    for (const moment of ['first', 'last'] as const) { const run = carryOutApprovedRulings(db.sc, USER, CLAIM, moment); if (waits) await assert.rejects(run); else await run; }
    if (waits) assert.deepEqual(db.named(), []);
    for (const table of db.named()) assert.ok(TABLE_PROPOSALS.some(each => each.table === table && said.has(each.group)), table);
    if (said.size === 0) assert.deepEqual(db.calls, []);
  });

  it('names only the tables of the question that was answered, and of those only the ones where something is done', async () => {
    const db = database(FULL()), given = { proposals: LIST, approvals: [yes('everything', LIST)] };
    assert.deepEqual(await whole(db, given), { ready: true, early: {}, touched: { remove_table: 3, unname_table: 2 } });
    assert.deepEqual([...new Set(db.named())].sort(), ['remove_table', 'unname_table']);
    assert.deepEqual(db.rows, { ...FULL(), remove_table: 0, unname_table: 0 }, 'nothing else changed');
    const other = database(FULL());
    assert.deepEqual((await whole(other, { proposals: LIST, approvals: [yes('another', LIST)] })).touched, { other_table: 4 });
    assert.deepEqual([...new Set(other.named())], ['other_table']);
  });

  it('asks nothing when the yes is to tables that stay or go by themselves', async () => {
    const db = database(FULL());
    assert.deepEqual(await whole(db, { proposals: LIST, approvals: [yes('only kept', LIST)] }), { ready: true, early: {}, touched: {} });
    assert.deepEqual(db.calls, []);
  });

  it('sends the digest of the approved steps, with the claim and the person, and never the steps', async () => {
    const db = database(FULL()), [, remove] = LIST;
    await whole(db, { proposals: LIST, approvals: [yes('everything', LIST)] });
    assert.deepEqual(db.calls[0], { name: 'account_table_rulings_ready', args: { p_rulings: { remove_table: stepsDigest(LIST[1]!), unname_table: stepsDigest(LIST[2]!) } } });
    assert.deepEqual(db.calls[1], { name: 'apply_account_table_ruling', args: { p_request: CLAIM.request, p_token: CLAIM.token, p_user: USER, p_table: 'remove_table', p_digest: stepsDigest(remove!), p_limit: ROWS_AT_ONCE } });
  });

  it('lets nothing start on an old yes, once a proposal says something else', async () => {
    const approvals = [yes('everything', LIST), yes('another', LIST)];
    const changed = (table: string, change: Partial<TableProposal>) => LIST.map(each => (each.table === table ? { ...each, ...change } : each));
    const cases: Array<[string, TableProposal[], Approval[]]> = [
      ['another column', changed('remove_table', { steps: [{ act: 'delete', column: 'owner_id' }] }), approvals],
      ['one more column is emptied', changed('unname_table', { steps: [{ ...unnamed, empty: ['note'] }] }), approvals],
      ['a table that was to stay now goes', changed('keep_table', { fate: 'remove', steps: [gone] }), approvals],
      ['a table goes at another moment', changed('remove_table', { first: true }), approvals],
      ['a table was added to the question', [...LIST, proposal('new_table', 'everything', 'remove', gone)], approvals],
      ['a table left the question', LIST.filter(({ table }) => table !== 'goes_table'), approvals],
      ['a question that nobody asked', LIST, [...approvals, { group: 'nobody asked', digest: groupDigest('nobody asked', LIST), on: '2026-12-24' }]],
      ['a question that is still open', LIST, [...approvals, yes('open question', LIST)]],
      ['a digest of something else', LIST, [approvals[0]!, { ...approvals[1]!, digest: approvals[0]!.digest }]],
    ];
    for (const [name, proposals, said] of cases) {
      const db = database(FULL());
      assert.equal(await approvedRulingsReady(db.sc, { proposals, approvals: said }), false, name);
      for (const moment of ['first', 'last'] as const) await assert.rejects(carryOutApprovedRulings(db.sc, USER, CLAIM, moment, { proposals, approvals: said }), (error: Error) => error.message.startsWith(`${APPROVALS_UNFIT}:`), `${name}, ${moment}`);
      assert.deepEqual(db.calls, [], `${name}: not one call, also not for the part that still fits`);
    }
    const reworded = database(FULL(), ({ name }) => (name === 'account_table_doors_ready' ? { data: true, error: null } : undefined)), proposals = changed('remove_table', { why: 'the same, in better words', others: 'nobody', after: ['unname_table'], asks: 'account_table_doors_ready' });
    assert.equal((await whole(reworded, { proposals, approvals })).ready, true, 'words may be corrected, and the order and what has to be installed, which change no effect');
    assert.equal(reworded.rows.remove_table, 0);
  });

  it('lets nothing start when the steps are not what the owner read', async () => {
    const cases: Array<[string, TableProposal[], RegExp]> = [
      ['a table that stays', [proposal('kept', 'g', 'keep', gone)], /kept/], ['a table that goes by itself', [proposal('goes', 'g', 'goes', gone)], /goes/],
      ['a table that needs the owner', [proposal('asked', 'g', 'ask', unnamed)], /waits for an answer/], ['rows that were to stay', [proposal('stays', 'g', 'unname', unnamed, gone)], /stays.*every one/],
      ['some of them on a condition, and then all', [proposal('stays', 'g', 'unname', alone('others'), gone)], /stays.*every one/],
      ['one table twice', [proposal('twice', 'g', 'remove', gone), proposal('twice', 'g', 'unname', unnamed)], /twice/],
      ['a circle of rows that are found through each other', [proposal('one', 'g', 'remove', through('two')), proposal('two', 'g', 'remove', through('one'))], /^one, two: each has to go before another/],
      ['a circle of rows that wait for each other', [proposal('trip', 'g', 'unname', alone('chat')), proposal('chat', 'g', 'unname', alone('trip'))], /^trip, chat: each/],
      ['one table that has to go before another and after it', [proposal('trip', 'g', 'remove', alone('member'), through('member')), proposal('member', 'g', 'remove', gone)], /^trip, member: each/],
      ['a circle of three, with one more that only waits for it', [proposal('waits', 'g', 'unname', alone('a')), proposal('a', 'g', 'unname', alone('b')), proposal('b', 'g', 'unname', alone('c')), proposal('c', 'g', 'remove', alone('a'))], /^a, b, c: each/],
      ['steps that would run too early', [{ ...proposal('photos', 'g', 'unname', unnamed), needs: 'The files have to be collected first.' }], /^photos: its steps wait for something that is not built yet/],
      ...['', 'Ready', 'a b', 'account_table_doors_ready()', 'public.account_table_doors_ready', 'account_table_doors_ready;', 'account_table_doors_ready\n', 'account_table_door_ready', 'constructor'].map((asks): [string, TableProposal[], RegExp] =>
        [`a question that nobody knows: ${JSON.stringify(asks)}`, [{ ...proposal('page', 'g', 'goes'), asks }], /^page: asks ".*, and the server knows no change of that name/]),
      ['a circle of keys', [after(proposal('booking', 'g', 'remove', gone), 'receipt'), after(proposal('receipt', 'g', 'remove', gone), 'booking')], /^booking, receipt: each/],
      ['held by a table that nobody proposed', [after(proposal('booking', 'g', 'remove', gone), 'reciept')], /^booking: has to go after reciept, and no steps are proposed/],
      ['held by a table that stays as it is', [after(proposal('booking', 'g', 'remove', gone), 'receipt'), proposal('receipt', 'g', 'keep')], /^booking: has to go after receipt, and no steps are proposed/],
      ['held by itself', [after(proposal('booking', 'g', 'remove', gone), 'booking')], /^booking: has to go after booking, and no steps are proposed for another/],
      ['held at the first moment by a table that goes later', [first(after(proposal('booking', 'g', 'remove', gone), 'receipt')), proposal('receipt', 'g', 'remove', gone)], /^receipt: has to go before booking, which goes at the first moment/],
      ['found through a table that goes at the first moment', [first(proposal('parent', 'g', 'remove', gone)), proposal('child', 'g', 'remove', through('parent'))], /^child: has to go before parent, which goes at the first moment/],
      ['waited for at the first moment', [first(proposal('trip', 'g', 'unname', alone('chat'))), proposal('chat', 'g', 'remove', gone)], /^chat: has to go before trip, which goes at the first moment/],
    ];
    for (const [name, bad, words] of cases) {
      const proposals = [proposal('fine', 'g', 'remove', gone), ...bad], given = { proposals, approvals: [yes('g', proposals)] }, db = database({ fine: 1 });
      assert.match(approvedWork(given).problems.join(), words, name);
      assert.equal(await approvedRulingsReady(db.sc, given), false, name);
      for (const moment of ['first', 'last'] as const) await assert.rejects(carryOutApprovedRulings(db.sc, USER, CLAIM, moment, given), new RegExp(APPROVALS_UNFIT), `${name}, ${moment}`);
      assert.deepEqual(db.calls, [], name);
    }
    const fits = (name: string, one: TableProposal) => assert.deepEqual(approvedWork({ proposals: [one], approvals: [yes('g', [one])] }), { work: [one], asks: [], problems: [] }, name);
    fits('rows of theirs may go while a name in other rows is cleared', proposal('mixed', 'g', 'remove', gone, { act: 'clear', column: 'reviewed_by' }));
    fits('a trip that nobody else is on goes, a shared one stays', proposal('trip', 'g', 'unname', alone('member'), unnamed));
    fits('a table without steps may say what is missing', { ...proposal('fine', 'g', 'remove', gone), needs: undefined });
    fits('a draft goes, and what was sent stays', proposal('letter', 'g', 'unname', { ...gone, only: { column: 'state', in: ['draft'] } }, unnamed));
  });

  it('could carry out the whole real list, should every question get a yes', () => {
    const open = new Set(TABLE_PROPOSALS.filter(({ fate }) => fate === 'ask').map(({ group }) => group));
    const approvals = PROPOSAL_GROUPS.filter(({ id }) => !open.has(id) && TABLE_PROPOSALS.some(({ group }) => group === id)).map(({ id }) => yes(id, TABLE_PROPOSALS));
    const { work, problems } = approvedWork({ proposals: TABLE_PROPOSALS, approvals });
    // What still has to be built is said for each table, and it holds every deletion back. Nothing else is wrong with the list.
    const early = TABLE_PROPOSALS.filter(({ steps, needs, group }) => steps.length > 0 && needs && !open.has(group)).map(({ table }) => `${table}: its steps wait for something that is not built yet, see "needs" in its proposal`);
    assert.deepEqual(problems, early); assert.equal(work.length, TABLE_PROPOSALS.filter(({ group, steps }) => steps.length > 0 && !open.has(group)).length);
  });

  it('starts only when the database answers exactly true', async () => {
    const given = { proposals: LIST, approvals: [yes('everything', LIST)] };
    const answers: unknown[] = [false, null, undefined, 'true', 1, {}, [true], { ok: true }].map(data => ({ data, error: null }));
    answers.push({ data: true, error: { code: 'PGRST202', message: 'no such function' } }, { data: null, error: { code: '42501', message: 'denied' } }, null, {});
    for (const answer of answers) assert.equal(await approvedRulingsReady(database(FULL(), () => answer).sc, given), false, JSON.stringify(answer));
    assert.equal(await approvedRulingsReady(database(FULL(), () => { throw new Error('no connection'); }).sc, given), false);
    assert.equal(await approvedRulingsReady(database(FULL()).sc, given), true);
  });

  it('starts only when every other change that an approved table needs is installed', async () => {
    const asking = (one: TableProposal, asks: string): TableProposal => ({ ...one, asks }), booking = 'account_booking_records_ready', doors = 'account_table_doors_ready';
    const proposals = [asking(proposal('page', 'g', 'unname', unnamed), booking), asking(proposal('receipt', 'g', 'remove', gone), booking), asking(proposal('goes_with_the_page', 'g', 'goes'), doors), asking(proposal('kept', 'h', 'keep'), doors), asking(proposal('open', 'i', 'remove', gone), booking)];
    const ask = async (groups: string[], answers: Record<string, unknown>) => {
      const db = database({ page: 1, receipt: 1, open: 1 }, ({ name }) => { const answer = answers[name]; if (answer instanceof Error) throw answer; return name in answers ? answer : undefined; });
      return { ready: await approvedRulingsReady(db.sc, { proposals, approvals: groups.map(group => yes(group, proposals)) }), asked: db.calls.map(({ name }) => name), args: db.calls.at(-1)?.args };
    };
    const good = { data: true, error: null }, steps = 'account_table_rulings_ready';
    assert.deepEqual(await ask(['g', 'h'], { [booking]: good, [doors]: good }), { ready: true, asked: [steps, booking, doors], args: undefined }, 'each once, also for a table without steps');
    assert.deepEqual(await ask(['h'], { [doors]: good }), { ready: true, asked: [doors], args: undefined }, 'also when no table has steps, and never for a table without a yes');
    assert.deepEqual(await ask(['h'], { [doors]: { data: false, error: null } }), { ready: false, asked: [doors], args: undefined });
    assert.deepEqual(await ask([], {}), { ready: true, asked: [], args: undefined }, 'nothing without a yes');
    const bad: unknown[] = [false, null, undefined, 'true', 1, {}].map(data => ({ data, error: null })); bad.push({ data: true, error: { code: 'PGRST202', message: 'no such function' } }, { data: null, error: { code: '42501', message: 'denied' } }, null, {}, new Error('no connection'));
    for (const answer of bad) {
      assert.deepEqual(await ask(['g'], { [booking]: answer, [doors]: good }), { ready: false, asked: [steps, booking], args: undefined }, JSON.stringify(answer));
      assert.deepEqual((await ask(['g'], { [booking]: good, [doors]: answer })).ready, false, `the second one: ${JSON.stringify(answer)}`);
      assert.deepEqual((await ask(['g'], { [steps]: answer })).asked, [steps], `the steps come first, and nothing is asked after a no: ${JSON.stringify(answer)}`);
    }
  });

  it('stops at the first table that is not finished, names it, and goes on there the next time', async () => {
    const proposals = ['first', 'second', 'third'].map(table => proposal(table, 'g', 'remove', gone)), given = { proposals, approvals: [yes('g', proposals)] };
    const bad: Array<[string, () => unknown]> = [
      ['an error that is only returned', () => ({ data: null, error: { code: '23503', message: 'Synthetic refusal' } })], ['an error beside an answer', () => ({ data: { touched: 1, done: true }, error: { message: 'Synthetic refusal' } })],
      ['a lost reply', () => { throw new Error('fetch failed'); }], ['no answer', () => null], ['an empty one', () => ({ data: null, error: null })], ['a number alone', () => ({ data: 1, error: null })],
      ...[{ done: true }, { touched: 1 }, { touched: '1', done: true }, { touched: -1, done: true }, { touched: 0.5, done: true }, { touched: 1, done: 'true' }, { touched: null, done: true }].map(data => [JSON.stringify(data), () => ({ data, error: null })] as [string, () => unknown]),
    ];
    for (const [name, answer] of bad) {
      let broken = true;
      const db = database({ first: 1, second: 2, third: 3 }, ({ args }) => (broken && args.p_table === 'second' ? answer() ?? null : undefined));
      await assert.rejects(last(db, given), (error: Error) => error.message.startsWith(`${RULING_STOPPED}:second:`), name);
      assert.deepEqual(db.named(), ['first', 'second'], `${name}: the third was not touched`); assert.deepEqual(db.rows, { first: 0, second: 2, third: 3 }, name);
      broken = false;
      assert.deepEqual(await last(db, given), { first: 0, second: 2, third: 3 }, `${name}: the next attempt repeats nothing and does the rest`);
      assert.deepEqual(db.rows, { first: 0, second: 0, third: 0 }, name);
    }
  });

  /** The order in which tables are done, with a yes to these questions. */
  async function order(proposals: TableProposal[], groups = ['g'], moment: 'first' | 'last' = 'last') {
    const db = database(); await carryOutApprovedRulings(db.sc, USER, CLAIM, moment, { proposals, approvals: groups.map(group => yes(group, proposals)) }); return db.named();
  }

  it('does a table before the one its rows are found through, and after the ones it asks for somebody else', async () => {
    const proposals = [proposal('b', 'g', 'remove', gone), proposal('grandparent', 'h', 'unname', unnamed), proposal('trips', 'g', 'unname', alone('threads', 'members', 'posts'), unnamed), proposal('threads', 'g', 'unname', alone('events', 'thread_members'), unnamed),
      proposal('parent', 'g', 'remove', through('grandparent'), gone), proposal('events', 'h', 'unname', alone('attendees'), unnamed), proposal('members', 'h', 'remove', gone), proposal('child', 'h', 'remove', through('parent')),
      proposal('own_replies', 'g', 'remove', through('own_replies'), alone('own_replies'), gone), proposal('a', 'g', 'remove', through('somewhere'), alone('elsewhere'))];
    const all = await order(proposals, ['h', 'g']), at = (table: string) => all.indexOf(table);
    assert.deepEqual([...all].sort(), proposals.map(({ table }) => table).sort(), 'each once');
    assert.ok(at('events') < at('threads') && at('threads') < at('trips') && at('members') < at('trips'), `the conversation of an event, then of a trip, then the trip: ${all.join()}`);
    assert.ok(at('child') < at('parent') && at('parent') < at('grandparent'), `what hangs on a row before the row: ${all.join()}`);
    assert.deepEqual(await order(proposals), ['b', 'threads', 'trips', 'parent', 'own_replies', 'a'], 'nothing waits for a table that is not approved, and the rest keeps the order of the list');
  });

  it('does what holds a row before that row, and starts nothing when that has no yes', async () => {
    const proposals = [after(proposal('booking', 'g', 'remove', gone), 'receipt', 'segment'), proposal('receipt', 'h', 'unname', unnamed), after(proposal('segment', 'g', 'remove', gone), 'receipt'), proposal('a', 'g', 'remove', gone)];
    assert.deepEqual(await order(proposals, ['g', 'h']), ['receipt', 'segment', 'booking', 'a']);
    const groups = [{ id: 'h', title: 'Receipts of a booking', suggestion: '', why: '' }], given = { proposals, approvals: [yes('g', proposals)], groups }, db = database({ booking: 1, receipt: 1, segment: 1, a: 1 });
    const missing = (table: string) => `${table}: can only go after receipt, and the question "Receipts of a booking" that receipt belongs to has no yes`;
    assert.deepEqual(approvedWork(given).problems, [missing('booking'), missing('segment')]);
    assert.equal(await approvedRulingsReady(db.sc, given), false, 'before the claim, and not when the content is gone');
    for (const moment of ['first', 'last'] as const) await assert.rejects(carryOutApprovedRulings(db.sc, USER, CLAIM, moment, given), new RegExp(`${APPROVALS_UNFIT}.*Receipts of a booking`));
    assert.deepEqual([db.calls, db.rows], [[], { booking: 1, receipt: 1, segment: 1, a: 1 }]);
    assert.match(approvedWork({ ...given, groups: [] }).problems[0]!, /the question "h" that receipt/, 'a question without words is named by its id');
    assert.deepEqual(approvedWork({ proposals, approvals: [yes('h', proposals)] }), { work: [proposals[1]], asks: [], problems: [] }, 'the table that holds may go alone');
  });

  it('does only what is marked at the first moment, and everything at the last one', async () => {
    const proposals = [proposal('late', 'g', 'remove', gone), first(proposal('link', 'g', 'remove', through('posts'))), proposal('trip', 'g', 'unname', alone('link'), unnamed), first(proposal('note', 'h', 'remove', gone)), first(proposal('kept', 'g', 'keep')), first(proposal('open', 'i', 'remove', gone))];
    assert.deepEqual([await order(proposals, ['g', 'h'], 'first'), await order(proposals, ['g'], 'first'), await order([proposals[0]!], ['g'], 'first')], [['link', 'note'], ['link'], []]);
    assert.deepEqual(await order(proposals, ['g', 'h']), ['late', 'link', 'trip', 'note'], 'also what came in after the first moment'); const place = first(proposal('external_place_references', 'g', 'remove', gone)); assert.deepEqual([await order([place, proposals[1]!], ['g'], 'first'), await order([place], ['g'])], [['link'], ['external_place_references']], 'the posts still need to know which place they put on the shared list');
    const db = database({ late: 1, link: 2, note: 1, trip: 1, open: 9 }), given = { proposals, approvals: [yes('g', proposals), yes('h', proposals)] };
    assert.deepEqual(await whole(db, given), { ready: true, early: { link: 2, note: 1 }, touched: { late: 1, link: 0, trip: 1, note: 0 } }); assert.deepEqual(db.rows, { late: 0, link: 0, note: 0, trip: 0, open: 9 });
    const broken = database({ link: 1, note: 1 }, ({ args }) => (args.p_table === 'link' ? { data: null, error: { message: 'Synthetic refusal' } } : undefined));
    await assert.rejects(carryOutApprovedRulings(broken.sc, USER, CLAIM, 'first', given), new RegExp(`^Error: ${RULING_STOPPED}:link:`)); assert.deepEqual(broken.rows, { link: 1, note: 1 }, 'the one after it was not begun');
  });

  it('does once more only what an open request can still write, and each of those tables has a yes', async () => {
    const [chat, map] = STILL_WRITTEN as [string, ...string[]], proposals = [first(proposal('early', 'g', 'remove', gone)), proposal(chat, 'g', 'remove', gone), proposal('late', 'g', 'remove', gone), proposal(map!, 'no yes', 'remove', gone)];
    const db = database({ early: 1, [chat]: 2, late: 1, [map!]: 1 });
    assert.deepEqual(await carryOutApprovedRulings(db.sc, USER, CLAIM, 'late', { proposals, approvals: [yes('g', proposals)] }), { [chat]: 2 }); assert.deepEqual(db.named(), [chat]);
    const { work } = approvedWork(); assert.deepEqual(STILL_WRITTEN.filter(table => !work.some(one => one.table === table)), [], 'without a yes nothing would take what is written there');
    const failed = await carryOutApprovedRulings(database({}, () => ({ data: null, error: { message: 'refused' } })).sc, USER, CLAIM, 'late').then(() => null, (error: Error) => error);
    assert.ok(STILL_WRITTEN.includes(stoppedAt(failed))); assert.deepEqual([undefined, new Error('fetch failed'), new Error(`${APPROVALS_UNFIT}:trips: x`)].map(stoppedAt), Array(3).fill('what was approved for single tables'));
  });

  it('marks everything in the real list that hangs on records the deletion removes in between', () => {
    const service = readFileSync(new URL('../services/accountDeletion/AccountDeletionService.ts', import.meta.url), 'utf8');
    // Posts and media records go through a function of the database, the others by a step with their name.
    const gone_by_then = new Set(['posts', 'media_assets', ...[...service.matchAll(/\.from\((["'])(\w+)\1\)\s*\.delete\(/g)].map(found => found[2]!)]);
    for (const table of ['messages', 'memories', 'stories', 'reviews', 'layover_sessions']) assert.ok(gone_by_then.has(table), `the steps of the service are read: ${table}`);
    const tooLate = (proposals: readonly TableProposal[]) => proposals.filter(one => !one.first && one.steps.some(step => step.through && gone_by_then.has(step.through.table))).map(({ table }) => table);
    assert.deepEqual(tooLate(TABLE_PROPOSALS), []);
    const link = proposal('link', 'g', 'remove', through('posts'));
    assert.deepEqual([tooLate([link]), tooLate([first(link)]), tooLate([proposal('note', 'g', 'remove', through('trips'))])], [['link'], [], []], 'this check can fail');
  });

  it('repeats a table until it is done, and never for ever', async () => {
    const proposals = [proposal('many', 'g', 'remove', gone), proposal('few', 'g', 'remove', gone)], given = { proposals, approvals: [yes('g', proposals)] };
    const db = database({ many: 2 * ROWS_AT_ONCE + 1, few: 1 });
    assert.deepEqual(await last(db, given), { many: 2 * ROWS_AT_ONCE + 1, few: 1 });
    assert.deepEqual(db.named(), ['many', 'many', 'many', 'few']); assert.deepEqual(db.rows, { many: 0, few: 0 });
    const endless = database({}, () => ({ data: { touched: 1, done: false }, error: null }));
    const more = await last(endless, given).then(() => '', (error: Error) => error.message);
    assert.equal(endless.calls.length, MOST_CALLS); assert.match(more, new RegExp(`^${RULING_STOPPED}:many:`)); assert.match(rulingStopped(more), /many.*nothing went wrong.*next attempt/);
    const idle = database({}, () => ({ data: { touched: 0, done: false }, error: null }));
    await assert.rejects(last(idle, given), new RegExp(`^Error: ${RULING_STOPPED}:many:`));
    assert.equal(idle.calls.length, 1, 'a database that changes nothing is not asked again');
  });

  it('counts the rows for the step, and tells an administrator the table without quoting the database', async () => {
    assert.equal(rowsIn({ a: 2, b: 3 }), 5); assert.equal(rowsIn({}), 0);
    const told = rulingStopped(`${RULING_STOPPED}:trip_events:new row (${USER}, secret:note) violates a rule`);
    assert.match(told, /trip_events.*identity stays.*another reviewed attempt/); assert.doesNotMatch(told, new RegExp(`${USER}|secret|violates`));
    const early = rulingStopped(`${RULING_STOPPED}:post_event_links:refused (${USER})`, 'first');
    assert.match(early, /post_event_links.*stopped before it removed any post, message or file.*another reviewed attempt/); assert.doesNotMatch(early, new RegExp(`${USER}|identity stays`));
    for (const other of [undefined, '', 'fetch failed', `${APPROVALS_UNFIT}:trip_events: "keep" changes nothing`]) {
      assert.match(rulingStopped(other), /none of it was carried out.*identity stays/, String(other)); assert.match(rulingStopped(other, 'first'), /none of it was carried out.*before it removed any post/, String(other));
    }
  });
});
