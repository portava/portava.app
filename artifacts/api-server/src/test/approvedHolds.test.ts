/** A record stops holding a deletion only after a yes, and only when the approved steps leave
 * nothing that could refuse. These tests start from proposals that settle every entry of the
 * real list, and then take one thing away at a time: a yes, a step, half of a step, a change
 * of the database. Every time exactly the entries that needed it have to hold again.
 *
 * What the database does is in db/bookingRecordsWithoutPersonProposal.db.test.ts. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { groupDigest, PROPOSAL_GROUPS, TABLE_PROPOSALS, type RulingStep, type TableProposal } from '../lib/deletion/proposals/index.js';
import { REFUSING_REFERENCES } from '../services/accountDeletion/erasureHolds.js';
import { BOOKING_RECORDS_READY, heldAfterApproval, stillHeld, type Refusal, type StillHeld } from '../services/accountDeletion/approvedHolds.js';
import type { Rulings } from '../services/accountDeletion/approvedRulings.js';

/** The database has everything. */
const ALL = () => true, DOORS = 'account_table_doors_ready';
/** Each table is a question of its own, so that one answer can be missing. */
const proposal = (table: string, ...steps: RulingStep[]): TableProposal => ({ table, group: table, fate: steps.some(({ act }) => act === 'delete') ? 'remove' : steps.length > 0 ? 'unname' : 'keep', steps, holds: 'synthetic', why: 'synthetic', evidence: 'synthetic' });
const answered = (proposals: readonly TableProposal[], without: readonly string[] = []): Rulings => ({ proposals, approvals: proposals.filter(({ table }) => !without.includes(table)).map(({ group }) => ({ group, digest: groupDigest(group, proposals), on: '2026-12-24' })) });
/** Every reference that holds, as `hold: table.column of owned by column`. */
const lines = (references: readonly Refusal[]): string[] => references.flatMap(({ hold, owned, by, references: each }) => each.map(([table, column]) => `${hold}: ${table}.${column} of ${owned}.${by}`));
const holding = ({ references, contributions }: StillHeld): string[] => [...lines(references), ...(contributions ? ['moment_contributions'] : [])];
const EVERYTHING = [...lines(REFUSING_REFERENCES), 'moment_contributions'];

const clear = (column: string, empty?: readonly string[]): RulingStep => ({ act: 'clear', column, ...(empty && { empty }) });
const gone = (column: string, table: string, by: string): RulingStep => ({ act: 'delete', column, through: { table, key: 'id', by } });
/** What stays without its person, and what goes before the row it hangs on. */
const STAYS = { rent_buddy_bookings: clear('traveler_id', ['notes']), rent_buddy_profiles: clear('user_id'), trip_subgroups: clear('created_by'), reports: clear('reporter_id') };
const GOES: Record<string, RulingStep[]> = {
  message_threads: [clear('created_by'), clear('circle_owner_id', ['title'])], live_place_recaps: [gone('moment_id', 'shared_moments', 'owner_id')],
  trust_restrictions: [{ act: 'replace', column: 'user_id', empty: ['source_event_id', 'reason'] }], rent_buddy_reviews: [clear('reviewer_id', ['body'])],
  rab_gap_briefs: [gone('request_id', 'rent_buddy_requests', 'traveler_id')], rab_pilot_enrollments: [gone('request_id', 'rent_buddy_requests', 'traveler_id')],
  rab_radar_deliveries: [gone('buddy_id', 'rent_buddy_profiles', 'user_id'), gone('request_id', 'rent_buddy_requests', 'traveler_id')],
  rab_review_appeals: [gone('review_id', 'rent_buddy_reviews', 'reviewee_id')], rab_review_effects: [gone('review_id', 'rent_buddy_reviews', 'reviewee_id')],
  shared_moment_contributions: [{ act: 'delete', column: 'contributor_id' }],
};
const ANSWERED_BEFORE = ['rent_buddy_booking_payments', 'rent_buddy_earnings_entries'];
/** Every table of the list: with a step where one is needed, and otherwise only with a yes to what it is. */
const SETTLED: TableProposal[] = [...new Set([...REFUSING_REFERENCES.flatMap(({ owned, references }) => [owned as string, ...references.map(([table]) => table as string)]), 'shared_moment_contributions'])]
  .filter(table => !ANSWERED_BEFORE.includes(table)).map(table => ({ ...proposal(table, ...(table in STAYS ? [STAYS[table as keyof typeof STAYS]] : GOES[table] ?? [])),
    // A rule of this table refuses the row, so its proposal needs another change of the database.
    ...(table === 'message_threads' && { asks: DOORS }), ...(table === 'shared_moment_contributions' && { first: true as const }) }));
const changed = (table: string, ...steps: RulingStep[]): TableProposal[] => SETTLED.map(each => (each.table === table ? { ...each, ...proposal(table, ...steps) } : each));
const about = (...words: string[]) => EVERYTHING.filter(line => words.some(word => line.includes(word)));

describe('records that hold a deletion, after the owner answered', () => {
  it('changes nothing without a yes, and does not ask the database', async () => {
    const sc = new Proxy({}, { get: () => assert.fail('nobody is asked') });
    for (const proposals of [[], SETTLED]) {
      const given = { proposals, approvals: [] };
      assert.equal(stillHeld(REFUSING_REFERENCES, ALL, given).references, REFUSING_REFERENCES, 'the same list, not a copy');
      assert.deepEqual(holding(stillHeld(REFUSING_REFERENCES, ALL, given)), EVERYTHING);
      assert.deepEqual(holding(await heldAfterApproval(sc, REFUSING_REFERENCES, given)), EVERYTHING);
    }
    // What stands in the code today lets go of nothing that has no yes.
    assert.deepEqual(holding(stillHeld(REFUSING_REFERENCES, ALL)), holding(await heldAfterApproval({ rpc: async () => ({ data: true, error: null }) }, REFUSING_REFERENCES)));
  });

  it('lets go of everything once every table has a yes, and its steps leave nothing that refuses', () => {
    assert.deepEqual(holding(stillHeld(REFUSING_REFERENCES, ALL, answered(SETTLED))), []);
    assert.ok(EVERYTHING.length > 45, 'the whole list was asked about');
  });

  it('goes on holding what waits for an answer, and only that', () => {
    for (const { table } of SETTLED) {
      const left = holding(stillHeld(REFUSING_REFERENCES, ALL, answered(SETTLED, [table])));
      const expected = table === 'shared_moment_contributions' ? ['moment_contributions']
        // Without a yes to the bookings nothing of a booking can stay, and so on. A review has two people.
        : about(`: ${table}.`, ...(table in STAYS ? [` of ${table}.`] : table === 'rent_buddy_reviews' ? [' of rent_buddy_reviews.reviewer_id'] : []));
      // A row that is deleted by a step of its own needs nothing from the other table.
      assert.deepEqual(left, expected.filter(line => table !== 'rent_buddy_profiles' || !line.includes('rab_radar_deliveries')), table);
      // These two go without a step of theirs, so a yes to them changes nothing here.
      assert.equal(left.length > 0, !['rent_buddy_requests', 'shared_moments', 'trust_events', 'profiles'].includes(table), table);
    }
  });

  it('needs the row to stay without the person in every case', () => {
    const page = { table: 'rent_buddy_bookings', key: 'buddy_id', by: 'id' };
    for (const [why, ...steps] of [
      ['nothing is done', ], ['another column is emptied', clear('group_lead_id')], ['only in some states', { ...clear('traveler_id'), only: { column: 'status', in: ['completed'] } }],
      ['only where nobody else is concerned', { ...clear('traveler_id'), alone: [page] }], ['the rows go', { act: 'delete', column: 'traveler_id' }],
      ['some rows go, and the rest stays', { act: 'delete', column: 'traveler_id', alone: [page] }, clear('traveler_id')], ['a number takes the place of the name, and the key would refuse it', { act: 'replace', column: 'traveler_id' }],
    ] as Array<[string, ...RulingStep[]]>)
      assert.deepEqual(holding(stillHeld(REFUSING_REFERENCES, ALL, answered(changed('rent_buddy_bookings', ...steps)))), about(' of rent_buddy_bookings.traveler_id'), why);
  });

  it('lets some of the rows go before, if none of them is one that a refusing row points at', () => {
    const others = { table: 'trip_subgroup_members', key: 'subgroup_id', by: 'user_id' }, held = about('trip_subgroup_plan');
    const left = (...alone: NonNullable<RulingStep['alone']>) => holding(stillHeld(REFUSING_REFERENCES, ALL, answered(changed('trip_subgroups', { act: 'delete', column: 'created_by', alone }, clear('created_by')))));
    for (const by of ['id', 'subgroup_id']) assert.deepEqual(left(others, { table: 'trip_plan_items', key: 'subgroup_id', by }), [], `${by} is never empty and never the person, so any plan keeps its group`);
    for (const [why, ...alone] of [
      ['nothing is said about the plans', others], ['a plan of their own would not count', others, { table: 'trip_plan_items', key: 'subgroup_id', by: 'creator_id' }],
      ['another column of the plan', others, { table: 'trip_plan_items', key: 'trip_id', by: 'id' }], ['another column of the group', others, { table: 'trip_plan_items', key: 'subgroup_id', by: 'id', of: 'trip_id' }],
    ] as Array<[string, ...NonNullable<RulingStep['alone']>]>) assert.deepEqual(left(...alone), held, why);
    // One table that is left out says nothing about the others.
    const page: RulingStep = { act: 'delete', column: 'user_id', alone: [{ table: 'rent_buddy_bookings', key: 'buddy_id', by: 'id' }] };
    assert.deepEqual(holding(stillHeld(REFUSING_REFERENCES, ALL, answered(changed('rent_buddy_profiles', page, clear('user_id'))))), about(' of rent_buddy_profiles.user_id').filter(line => !/rent_buddy_bookings\.buddy_id|rab_radar_deliveries/.test(line)));
  });

  it('needs every row that refuses to go, or to let go', () => {
    const step = GOES.live_place_recaps![0]!, recap = about('moment_recap');
    for (const [why, ...steps] of [
      ['nothing is done'], ['only in some states', { ...step, only: { column: 'status', in: ['archived'] } }], ['only the rows of their own', { act: 'delete', column: 'owner_id' }],
      ['the person is not in that column', { act: 'delete', column: 'moment_id' }], ['through another person of the album', gone('moment_id', 'shared_moments', 'approved_by')], ['through another table', gone('moment_id', 'trips', 'owner_id')],
    ] as Array<[string, ...RulingStep[]]>)
      assert.deepEqual(holding(stillHeld(REFUSING_REFERENCES, ALL, answered(changed('live_place_recaps', ...steps)))), recap, why);
    assert.deepEqual(holding(stillHeld(REFUSING_REFERENCES, ALL, answered(changed('live_place_recaps', { ...step, act: 'clear' })))), [], 'an empty reference refuses nothing');
    for (const steps of [[clear('created_by')], [{ ...clear('circle_owner_id'), only: { column: 'thread_type', in: ['circle'] } }], [{ ...clear('circle_owner_id'), through: { table: 'message_thread_members', key: 'thread_id', by: 'user_id' } }]])
      assert.deepEqual(holding(stillHeld(REFUSING_REFERENCES, ALL, answered(changed('message_threads', ...steps)))), about('circle_chat'));
    assert.deepEqual(holding(stillHeld(REFUSING_REFERENCES, ALL, answered(changed('trust_restrictions', { act: 'replace', column: 'user_id', empty: ['reason'] })))), about('trust_restriction'), 'it still cites the event');
    assert.deepEqual(holding(stillHeld(REFUSING_REFERENCES, ALL, answered(changed('trust_restrictions', { act: 'delete', column: 'user_id' })))), []);
    assert.deepEqual(holding(stillHeld(REFUSING_REFERENCES, ALL, answered(SETTLED.map(({ first, ...each }) => each)))), ['moment_contributions'], 'at the last moment their posts are gone, and the texts have collided');
    for (const steps of [[], [{ act: 'delete', column: 'contributor_id', only: { column: 'status', in: ['pending', 'removed'] } }], [gone('contributor_id', 'shared_moments', 'owner_id')], [clear('contributor_id')]] as RulingStep[][])
      assert.deepEqual(holding(stillHeld(REFUSING_REFERENCES, ALL, answered(changed('shared_moment_contributions', ...steps)))), ['moment_contributions'], 'two texts of theirs would still collide');
  });

  it('needs the other changes of the database, each for its own records', async () => {
    const buddy = about('rent_a_buddy_records', 'ledger_records'), doors = about('circle_chat'), given = answered(SETTLED);
    assert.equal(buddy.length + doors.length + about('trip_subgroup_plan', 'report_evidence', 'moment_recap', 'trust_restriction').length, EVERYTHING.length - 1);
    for (const [bookings, tables, expected] of [[true, true, []], [false, true, buddy], [true, false, doors], [false, false, [...doors, ...buddy]]] as Array<[boolean, boolean, string[]]>) {
      const asked: string[] = [], answers: Record<string, boolean> = { [BOOKING_RECORDS_READY]: bookings, [DOORS]: tables };
      const sc = { rpc: async (name: string) => { asked.push(name); return { data: answers[name], error: null }; } };
      assert.deepEqual(holding(stillHeld(REFUSING_REFERENCES, name => answers[name] === true, given)), expected);
      assert.deepEqual(holding(await heldAfterApproval(sc, REFUSING_REFERENCES, given)), expected); assert.deepEqual(asked.sort(), Object.keys(answers).sort(), 'each question once');
    }
    // No answer is a no: the function is missing, says something else, or the line is down.
    for (const rpc of [async () => ({ data: null, error: { code: 'PGRST202' } }), async () => ({ data: 'true', error: null }), async () => ({ data: true, error: { code: '57014' } }), async () => { throw new Error('no line'); }])
      assert.deepEqual(holding(await heldAfterApproval({ rpc }, REFUSING_REFERENCES, given)), [...doors, ...buddy]);
  });

  it('asks the question that a proposal names, also for a table that would need none', async () => {
    const list = SETTLED.map(each => (['report_evidence', 'message_threads', 'shared_moment_contributions'].includes(each.table) ? { ...each, asks: DOORS } : each)), no = (question: string) => question !== DOORS;
    assert.deepEqual(holding(stillHeld(REFUSING_REFERENCES, no, answered(list))), about('circle_chat', 'report_evidence', 'moment_contributions')); assert.deepEqual(holding(stillHeld(REFUSING_REFERENCES, no, answered(SETTLED))), about('circle_chat'));
    // The rule of a table does not go away because somebody proposed steps and named no change of it.
    const nameless = SETTLED.map(({ asks, ...each }) => each);
    assert.deepEqual(holding(stillHeld(REFUSING_REFERENCES, ALL, answered(nameless))), about('circle_chat'));
    // And a yes to one table asks nothing about the others.
    const asked: string[] = [], sc = { rpc: async (name: string) => { asked.push(name); return { data: true, error: null }; } };
    assert.deepEqual(holding(await heldAfterApproval(sc, REFUSING_REFERENCES, answered(SETTLED, SETTLED.map(({ table }) => table).filter(table => !['reports', 'report_evidence'].includes(table))))), EVERYTHING.filter(line => !line.startsWith('report_evidence')));
    assert.deepEqual(asked, []);
  });

  it('has an end for every hold of the real list, once every question has a yes', () => {
    // A question that only asks cannot have one. And what a proposal still waits for (`needs`) counts as built here.
    const proposals = TABLE_PROPOSALS.map(({ needs, ...each }) => each), open = new Set(proposals.filter(({ fate }) => fate === 'ask').map(({ group }) => group)), groups = PROPOSAL_GROUPS.map(({ id }) => id).filter(id => !open.has(id));
    const yes = (ids: readonly string[]): Rulings => ({ proposals, approvals: ids.map(group => ({ group, digest: groupDigest(group, proposals), on: '2026-12-24' })) });
    // Their texts in the albums of others have to go at the first moment, and hold until the list says so.
    const texts = proposals.find(({ table }) => table === 'shared_moment_contributions')?.first ? [] : ['moment_contributions'];
    assert.deepEqual(holding(stillHeld(REFUSING_REFERENCES, ALL, yes(groups))), texts);
    // Without the database everything waits that needs a change of it, and nothing else.
    assert.deepEqual(holding(stillHeld(REFUSING_REFERENCES, () => false, yes(groups))).filter(line => !/rent_a_buddy_records|ledger_records/.test(line)), [...about('circle_chat', 'trip_subgroup_plan'), ...texts]);
    // Each of these waits for its own question, and none for the others.
    for (const [hold, group] of [['circle_chat', 'chats'], ['trip_subgroup_plan', 'trips'], ['report_evidence', 'reports'], ['moment_recap', 'gatherings'], ['trust_restriction', 'trust'], ['moment_contributions', 'gatherings']] as const) {
      assert.ok(holding(stillHeld(REFUSING_REFERENCES, ALL, yes(groups.filter(id => id !== group)))).some(line => line.startsWith(hold)), hold);
    }
  });

  it('lets go of nothing when one of the answers does not fit any more', () => {
    const given = answered(SETTLED), other = changed('reports', clear('reviewed_by'));
    assert.deepEqual(holding(stillHeld(REFUSING_REFERENCES, ALL, { proposals: other, approvals: given.approvals })), EVERYTHING, 'the yes was to other steps, so none is carried out');
    assert.deepEqual(holding(stillHeld(REFUSING_REFERENCES, ALL, { proposals: SETTLED, approvals: [...given.approvals, { group: 'nothing', digest: '', on: '2026-12-24' }] })), EVERYTHING);
  });
});
