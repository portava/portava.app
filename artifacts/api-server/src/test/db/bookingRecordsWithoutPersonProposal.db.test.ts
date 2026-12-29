/** PROPOSED: a Rent-a-Buddy booking stays without the person who left it
 * (4419_booking_records_without_person.sql), in real deletions on a throwaway copy.
 *
 * Two people with finished bookings of every kind, and beside them a row in every table that
 * can hang on a booking, on a Buddy page or on a request, one for each column that can name
 * one of the two. Then the traveller leaves, or the Buddy, or both. The claim, the steps, the
 * triggers and the keys are real. Only Storage and Auth are fakes. The service itself
 * asks for the approved steps, carries them out and lets go of the holds, with the yes that a case gives.
 *
 * What is there afterwards is read over a connection of its own, and the whole database is
 * searched for the id, the handle and the address of whoever left. */
import { after, before, describe, it as test } from 'node:test';
import '../helpers/withoutRulings.js'; // the deletion as it is without what the owner decided for single tables
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { groupDigest, TABLE_PROPOSALS, type TableProposal } from '../../lib/deletion/proposals/index.js';
import { renderTableRulings } from '../../scripts/renderTableRulings.js';
import { executeAccountDeletion } from '../../services/accountDeletion/AccountDeletionService.js';
import { BOOKING_RECORDS_READY, heldAfterApproval } from '../../services/accountDeletion/approvedHolds.js';
import { _setRulingsForTest, type Rulings } from '../../services/accountDeletion/approvedRulings.js';
import { REFUSING_REFERENCES } from '../../services/accountDeletion/erasureHolds.js';
import type { Json, Theirs } from '../helpers/syntheticRows.js';
import { openFates, personLinks, searchEverywhere, type Fate } from '../helpers/tableFates.js';
import { databaseCopy, syntheticSettings } from '../helpers/tableFatesSnapshot.js';
import { HAVE_DB, LOCAL_DB_URL } from './localDb.js';
import { takeBackRulingChanges } from '../helpers/withoutRulingChanges.js';

const it = (name: string, run: () => Promise<void>, timeout = 120_000) => test(name, { timeout }, run);
const proposed = (name: string) => readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8');
const MIGRATION = proposed('migrations/4419_booking_records_without_person.sql'), ROLLBACK = proposed('../../../db/rollback/2026-12-24-4419-booking-records-without-person-rollback.sql');

/** What is proposed for bookings, for the Buddy page and for all that hangs on them, as one question. Nobody has said yes
 * to it. Here somebody does, and what a proposal still waits for (`needs`) counts as built. */
const PROPOSED = TABLE_PROPOSALS.map(({ needs, ...each }): TableProposal => each);
const LIST: TableProposal[] = PROPOSED.filter(({ table, fate }) => /^(?:rab|rent_buddy|buddy)_/.test(table) && fate !== 'ask').map((each, _, all) => ({ ...each, group: 'bookings', after: each.after?.filter(name => all.some(({ table }) => table === name)) }));
const yes = (proposals: readonly TableProposal[]): Rulings => ({ proposals, approvals: [...new Set(proposals.map(({ group }) => group))].map(group => ({ group, digest: groupDigest(group, proposals), on: '2026-12-24' })) });
const YES = yes(LIST), NO: Rulings = { proposals: LIST, approvals: [] };
const YEAR = new Date().getUTCFullYear() + 2, LATER = `${YEAR}-02-01T00:00:00Z`; // what must lie ahead
/** Columns that hold the number of a page and have no key to it. */
const PAGE_NUMBERS = ['rab_action_receipts.buddy_id', 'rab_served_segments.buddy_id', 'rab_owner_operations.buddy'];
/** Only administrators stand here, for a decision about money, and there the proposal is to keep the name. */
const OF_THE_TEAM = /^(?:rab_finance_corrective_links\.linked_by|rab_finance_decisions\.operator_id|rab_internal_holds\.released_by|rab_payout_responsibility\.recorded_by|rab_refund_reconciliations\.operator_id|rab_segment_correction_terms\.actor|rab_segment_decisions\.decided_by)$/;
/** What the other person and the books need. Not one of these rows may be lost when somebody leaves. */
const NEEDED = `rent_buddy_bookings rent_buddy_tips rent_buddy_payouts rent_buddy_booking_payments rent_buddy_payment_refunds rent_buddy_earnings_entries rent_buddy_earnings_ledger rent_buddy_ledger_allocation_cursors
  rent_buddy_booking_addons rent_buddy_booking_extensions rent_buddy_disputes rent_buddy_policy_flags rent_buddy_safety_events rent_buddy_safety_checkins rent_buddy_support_reports buddy_booking_events buddy_booking_change_requests
  rab_accepted_segment_terms rab_served_segments rab_action_receipts rab_cash_reports rab_owner_operations rab_payer_reservations rab_owner_absences rab_unsubmitted_releases rab_internal_holds rab_late_rescues rab_rescue_meetups
  rab_service_plans rab_service_members rab_plan_positions rab_ending_notices rab_finance_followups rab_finance_decisions rab_segment_decisions rab_segment_settlements rab_refund_reconciliations rab_staffing_cases`.split(/\s+/);

describe('PROPOSED: booking records without the person who left', { skip: HAVE_DB ? false : 'LOCAL_DB_URL is not set', concurrency: 1 }, () => {
  let copy: Awaited<ReturnType<typeof databaseCopy>>, world: Awaited<ReturnType<typeof openFates>>, witness: pg.Client;
  before(async () => {
    syntheticSettings(); copy = await databaseCopy(LOCAL_DB_URL, 'booking_records');
    const plain = new pg.Client({ connectionString: copy.url }); await plain.connect(); try { await takeBackRulingChanges(sql => plain.query(sql)); } finally { await plain.end(); } // they are there once they have a number
    world = await openFates(copy.url);
    witness = new pg.Client({ connectionString: copy.url, application_name: 'booking-witness' }); await witness.connect();
  });
  after(async () => { try { await witness?.end(); await world?.close(); } finally { await copy?.drop(); } });

  let installing: Promise<unknown> | undefined;
  /** The migration, and the list of steps beside it. The first test looks at the database before that. */
  const installed = () => installing ??= world.db.query(MIGRATION).then(() => world.db.query(renderTableRulings(TABLE_PROPOSALS)));

  const read = async (sql: string, ...values: unknown[]): Promise<Json[]> => (await witness.query(sql, values)).rows;
  const make = async (table: string, given: Json = {}, theirs?: Theirs): Promise<Json> => (await world.make(`public.${table}`, given, [], theirs)).row;
  /** One statement, the way the server sends it: as the service role, with every trigger on. */
  async function send(sql: string, ...values: unknown[]): Promise<Json[]> {
    const client = await world.db.connect();
    try { await client.query('BEGIN; SET LOCAL ROLE service_role'); const { rows } = await client.query(sql, values); await client.query('COMMIT'); return rows; }
    catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  }
  const saying = (why: RegExp, sql: string) => (error: any) => { assert.match(`${error.code} ${error.message}`, why, sql); return true; };
  const refused = (why: RegExp, sql: string, ...values: unknown[]) => assert.rejects(send(sql, ...values), saying(why, sql));
  const rowOf = async (table: string, id: string): Promise<Json | null> => (await read(`SELECT to_jsonb(t) AS row FROM public.${table} t WHERE id=$1`, id))[0]?.row ?? null;
  const counts = async (tables: readonly string[]): Promise<Record<string, number>> => Object.fromEntries(await Promise.all(tables.map(async table => [table, (await read(`SELECT count(*)::int AS n FROM public.${table}`))[0]!.n])));
  /** Every function, trigger, key, CHECK, right and NOT NULL of the schema. */
  const schemaNow = async (): Promise<string[]> => (await read(`SELECT 'function '||p.oid::regprocedure||' '||pg_get_functiondef(p.oid)||coalesce(p.proacl::text,'') AS line FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.prokind IN ('f','p')
    UNION ALL SELECT 'trigger '||tgrelid::regclass||' '||tgenabled::text||' '||pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal UNION ALL SELECT 'rule '||conrelid::regclass||' '||conname||' '||pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace='public'::regnamespace
    UNION ALL SELECT 'column '||a.attrelid::regclass||' '||a.attname||' '||a.attnotnull::text FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid WHERE c.relnamespace='public'::regnamespace AND c.relkind='r' AND a.attnum>0 ORDER BY 1`)).map(({ line }) => line);

  // ── Two people and their bookings ───────────────────────────────────────────
  type Pair = Awaited<ReturnType<typeof pair>>;
  /** A Buddy with a page that has something of everything on it, and a traveller with a trip and a request. */
  async function pair() {
    const traveller = await world.person('leaver'), buddy = await world.person('leaver');
    const page = await make('rent_buddy_profiles', { user_id: buddy, status: 'active', admin_status: 'active', verified: true, display_name: `Buddy ${buddy}`, bio: `Bio of ${buddy}`, city: 'Paris', hourly_rate_usd: 20, date_of_birth: '1990-01-01', meetup_base_lat: 48.8, meetup_base_lng: 2.3 });
    const tour = await make('rent_buddy_packages', { buddy_id: page.id, title: `Tour of ${buddy}`, price_usd: 40, duration_h: 2, category: 'city', max_group: 4, is_active: true, admin_review_status: 'approved' }), extra = await make('rent_buddy_addons', { buddy_id: page.id, title: 'Photos', price_usd: 5 });
    const trip = await make('trips', { owner_id: traveller }), request = await make('rent_buddy_requests', { traveler_id: traveller, notified_buddy_ids: [page.id] }), offer = await make('rent_buddy_offers', { request_id: request.id, buddy_profile_id: page.id, buddy_user_id: buddy });
    /** A booking of the two that both agreed to, with all that is frozen in it. */
    const booking = (more: Json = {}) => make('rent_buddy_bookings', { buddy_id: page.id, traveler_id: traveller, status: 'completed', city: 'Paris', category: 'city', booking_date: '2026-11-02', start_time: '10:00:00', duration_h: 2, group_size: 1, total_usd: 40,
      reviewed_total_minor: 4000, payment_mode: 'full_in_app', rab_quote_version: 1, rab_accepted_version: 1, rab_generation: 1, rab_quote_retired: false, rab_zone: 'UTC', rab_starts_at: '2026-11-02T10:00:00Z', started_at: '2026-11-02T10:00:00Z', completed_at: '2026-11-02T12:00:00Z',
      rab_meeting_label: `The cafe near ${traveller}`, rab_open_key: `open-${randomUUID()}`, rab_open_digest: 'synthetic', rab_terms_digest: 'synthetic', notes: `Notes of ${traveller}`, route_plan: [{ name: `The hotel of ${traveller}` }], trip_id: trip.id, rab_settlement_hold: false,
      package_id: null, offer_id: null, request_id: null, group_lead_id: null, rab_request_id: null, rab_rescue_of: null, rab_supersedes: null, rab_settlement_terms: null, rab_market_offer_terms: null, rab_gap_receipt: null, rab_experience_receipt: null, cancellation_reason: null, decline_reason: null, dispute_reason: null, ...more });
    return { traveller, buddy, page, tour, extra, trip, request, offer, booking };
  }
  const LEGACY = { rab_quote_version: null, rab_accepted_version: null, rab_open_key: null, rab_open_digest: null, rab_meeting_label: null, rab_terms_digest: null, reviewed_total_minor: null, rab_zone: null, rab_starts_at: null };
  /** One booking of every kind that a guard looks at, and the records of the first one. */
  async function history(p: Pair) {
    const { booking, page, tour, extra, request, offer, traveller, buddy } = p;
    const bookings = {
      // A tour with a copy of what was sold and stages of the price.
      tour: await booking({ package_id: tour.id, rab_experience_receipt: { content: { title: 'The old town' } }, rab_settlement_terms: { currency: 'USD', buddyId: page.id, tipMinor: 0, serviceMinor: 4000, milestones: [{ id: 'walk', label: 'The walk', amountMinor: 4000 }] } }),
      // From an offer in the market, for a free afternoon of the trip.
      offer: await booking({ offer_id: offer.id, request_id: request.id, rab_market_offer_terms: { buddy: page.id, request: request.id, totalMinor: 4000, gap: { trip: p.trip.id } }, rab_gap_receipt: { trip: p.trip.id } }),
      layover: await booking({ category: 'layover' }), old: await booking({ ...LEGACY }),
      // Cancelled after it was paid, so its earnings line keeps the amounts.
      cancelled: await booking({ status: 'cancelled_by_traveler', cancellation_reason: `Reason of ${traveller}` }), dropped: await booking({ status: 'cancelled_by_buddy', cancellation_reason: 'What the Buddy wrote stays' }),
      asked: await booking({ status: 'requested', rab_accepted_version: null, started_at: null, completed_at: null, expires_at: `${YEAR}-01-01T00:00:00Z` }), waiting: await booking({ ...LEGACY, status: 'pending', started_at: null, completed_at: null }),
    };
    const id = bookings.tour.id, records: Array<[string, Json]> = [];
    const keep = async (table: string, given: Json) => { const row = await make(table, given); records.push([table, row]); return row; };
    await make('layover_buddy_booking_links', { booking_id: bookings.layover.id, user_id: traveller, layover_session_id: (await make('layover_sessions', { user_id: traveller })).id, timezone: 'UTC', earliest_start_at: '2026-11-02T08:00:00Z', certified_end_by: '2026-11-02T18:00:00Z' });
    await keep('rent_buddy_tips', { booking_id: id, traveler_id: traveller, buddy_user_id: buddy, amount_usd: 7, note: `Thank you, says ${traveller}` });
    await keep('rent_buddy_payouts', { booking_id: id, buddy_id: page.id, held_by: null, released_by: null });
    await keep('rent_buddy_booking_addons', { booking_id: id, addon_id: extra.id, title: 'Photos', price_usd: 5 });
    await keep('rent_buddy_booking_payments', { booking_id: id, state: 'succeeded', intent_state: 'succeeded', amount_minor: 4000, service_minor: 4000, payer_fee_minor: 0, tip_minor: 0, tax_minor: 0, amount_captured_minor: 4000, amount_refunded_minor: 0, provider_cancel_owed: false, disputes: {} });
    await keep('rent_buddy_earnings_entries', { booking_id: id, beneficiary_user_id: null });
    await keep('rent_buddy_earnings_ledger', { booking_id: bookings.cancelled.id, traveler_id: traveller, buddy_user_id: buddy, buddy_net_estimated_amount: 32, cash_balance_due: 0 });
    const terms = await make('rab_accepted_segment_terms', { booking_id: id, buddy_id: page.id }), served = await make('rab_served_segments', { booking_id: id, buddy_id: page.id });
    const review = await make('rent_buddy_reviews', { booking_id: id, reviewer_id: traveller, reviewee_id: buddy, role: 'traveler', rating: 5, body: `A text of ${traveller}`, moderation_status: 'approved' });
    await make('rab_review_effects', { review_id: review.id });
    return { bookings, records, terms, served, review };
  }
  /** For each of the two a row in every table around their bookings, for every column that can name somebody. */
  async function surround(p: Pair): Promise<number> {
    const roots = ['public.rent_buddy_bookings', 'public.rent_buddy_profiles', 'public.rent_buddy_requests'], near = new Set(roots), links = personLinks(world.schema), cases: Array<() => Promise<unknown>> = [];
    for (let more = true; more;) { more = false; for (const { name, keys } of world.schema.values()) if (name.startsWith('public.') && !near.has(name) && keys.some(key => near.has(key.table))) { near.add(name); more = true; } }
    for (const name of [...near].filter(each => !roots.includes(each))) {
      const table = world.schema.get(name)!, bare = name.slice('public.'.length), toRoot = table.keys.find(key => key.table === roots[0]) ?? table.keys.find(key => roots.includes(key.table));
      const people = bare === 'rent_buddy_earnings_entries' ? [] : links.filter(link => link.table === name && !/_(?:device|key)$/.test(link.column) && !PAGE_NUMBERS.includes(`${bare}.${link.column}`) && !OF_THE_TEAM.test(`${bare}.${link.column}`) && !table.keys.some(key => key.columns.includes(link.column) && roots.includes(key.table)));
      for (const [link, who] of people.length ? people.flatMap(each => [[each, p.traveller], [each, p.buddy]] as const) : [[undefined, '']] as const) cases.push(async () => {
        const layover = bare === 'layover_buddy_booking_links', booking = await p.booking(layover ? { category: 'layover' } : {}), request = await make('rent_buddy_requests', { traveler_id: p.traveller, notified_buddy_ids: [p.page.id] });
        const theirs: Theirs = { rows: new Map([[roots[0]!, booking], [roots[1]!, p.page], [roots[2]!, request]]), except: new Set() }, given: Json = toRoot ? { [toRoot.columns[0]!]: theirs.rows.get(toRoot.table)!.id } : {};
        for (const column of PAGE_NUMBERS) if (column.startsWith(`${bare}.`)) given[column.split('.')[1]!] = p.page.id;
        if (link) given[link.column] = /\[\]$/.test(link.type) ? [who] : who; else if (bare === 'rent_buddy_earnings_entries') given.beneficiary_user_id = null;
        if (layover) Object.assign(given, { timezone: 'UTC', earliest_start_at: '2026-11-02T08:00:00Z', certified_end_by: '2026-11-02T18:00:00Z' });
        // Only an accepted introduction can have a report about unwanted contact.
        if (bare === 'rab_intro_contact_reports') given.intro = (await make('rab_introductions', { booking_id: booking.id, traveler: p.traveller, recipient: p.page.id, state: 'introduced' })).id;
        return make(bare, given, theirs);
      });
    }
    const queue = [...cases]; await Promise.all(Array.from({ length: 8 }, async () => { for (let next = queue.shift(); next; next = queue.shift()) await next(); }));
    return cases.length;
  }
  /** All the money that came with those rows arrived, every dispute is over, and nobody waits for a refund. */
  const settle = () => world.db.query(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE rent_buddy_payment_refunds SET state='succeeded',amount_minor=1,not_repeated_by=NULL,given_up_minor=NULL,paid_outside_minor=NULL,given_up_by_hand_minor=NULL;
    UPDATE rent_buddy_booking_payments p SET state='succeeded',provider_cancel_owed=false,disputes='{}',loss_adjustment_minor=0,intent_state='succeeded',amount_captured_minor=amount_minor,amount_refunded_minor=(SELECT count(*) FROM rent_buddy_payment_refunds r WHERE r.booking_payment_id=p.id);
    UPDATE rent_buddy_disputes SET status='resolved'; UPDATE rent_buddy_support_reports SET status='closed'; UPDATE rab_late_rescues SET finance_state='released'; COMMIT`);

  // ── A deletion ──────────────────────────────────────────────────────────────
  const WHOLE = [...REFUSING_REFERENCES]; let deletions = 0, restore: (() => void) | undefined;
  /** Deletes the account for good, with this yes. Null when it is gone, otherwise what stopped it.
   * `meanwhile` happens after the claim, just before the last steps. Deletions beside each other have the same yes. */
  async function leave(user: string, given: Rulings = YES, meanwhile?: () => Promise<unknown>): Promise<string | null> {
    const { data, error } = await world.client.rpc('request_recoverable_account_deletion', { p_user: user }); assert.equal(data?.ok, true, JSON.stringify(error ?? data));
    // They asked an hour ago: a deletion may refuse to start right after the request.
    await world.db.query("UPDATE public.user_deletion_requests SET requested_at=requested_at-interval '1 hour' WHERE user_id=$1", [user]);
    let released = false, happened = false; if (deletions++ === 0) restore = _setRulingsForTest(given);
    const worker = world.harness.worker(user, undefined, async call => {
      if (call === 'PATCH collections') released = true;
      if (released && call === 'rpc/apply_account_table_ruling' && !happened) { happened = true; await meanwhile?.(); }
    });
    try {
      const outcome = await executeAccountDeletion(worker.client, user, { actorId: world.admin, generation: String(data.generation), reason: 'Synthetic deletion' });
      const there = (await read('SELECT 1 FROM auth.users WHERE id=$1 UNION ALL SELECT 1 FROM profiles WHERE id=$1', user)).length;
      if (outcome.ok && there === 0) return null;
      return outcome.steps.filter(({ ok }) => !ok).map(({ step, error: why }) => `${step}: ${why}`).join(' | ') || 'the identity is still there';
    } finally { if (--deletions === 0) restore!(); }
  }
  /** Where anything still says who left. */
  async function named(user: string): Promise<string[]> {
    const fate: Fate = { table: 'public.nowhere', column: 'nothing', link: 'own', outcome: 'gone' }; await searchEverywhere(world, new Map([[user, { fate, user }]])); return fate.elsewhere ?? [];
  }
  const same = async (records: ReadonlyArray<readonly [string, Json]>, change: (table: string, row: Json) => Json, why: string) => { for (const [table, row] of records) assert.deepEqual(await rowOf(table, row.id), change(table, row), `${why}: ${table}`); };
  const WITHOUT_TRAVELLER = { traveler_id: null, notes: null, route_plan: [], rab_meeting_label: null, trip_id: null, rab_open_key: null, rab_open_digest: null, rab_market_offer_terms: null, rab_gap_receipt: null };
  /** What a booking is afterwards. A request that was still open is closed, and by whom depends on who left. */
  async function bookingsAre(h: Awaited<ReturnType<typeof history>>, left: { traveller?: boolean; buddy?: boolean }, closed: string): Promise<void> {
    for (const [kind, was] of Object.entries(h.bookings)) {
      const now = (await rowOf('rent_buddy_bookings', was.id))!, open = ['asked', 'waiting'].includes(kind); assert.ok(now, `${kind} is still there`);
      const expected = { ...was, ...(left.traveller && WITHOUT_TRAVELLER), ...(left.traveller && kind === 'cancelled' && { cancellation_reason: null }), ...(left.buddy && kind === 'tour' && { package_id: null }), ...(open && { status: closed }) };
      if (open) { if (closed === 'cancelled_by_traveler') assert.ok(now.cancelled_at); for (const row of [now, expected] as Json[]) for (const column of ['updated_at', 'cancelled_at']) delete row[column]; }
      assert.deepEqual(now, expected, kind);
    }
  }
  const recordsWithout = (left: { traveller?: boolean; buddy?: boolean }) => (table: string, row: Json): Json => ({ ...row,
    ...(left.traveller && (table === 'rent_buddy_tips' ? { traveler_id: null, note: null } : table === 'rent_buddy_earnings_ledger' ? { traveler_id: null } : {})),
    ...(left.buddy && (['rent_buddy_tips', 'rent_buddy_earnings_ledger'].includes(table) ? { buddy_user_id: null } : table === 'rent_buddy_booking_addons' ? { addon_id: null } : {})) });
  /** An empty page, as a new one would be, that nobody can book. */
  async function emptyPage(page: Json): Promise<void> {
    const now = (await rowOf('rent_buddy_profiles', page.id))!, fresh = (await make('rent_buddy_profiles', { city: '' }));
    const kept = ['id', 'user_id', 'created_at', 'updated_at'], told = Object.entries(now).filter(([column, value]) => !kept.includes(column) && value !== null && JSON.stringify(value) === JSON.stringify(page[column]) && typeof value === 'string');
    assert.deepEqual([now.user_id, now.status, now.verified, now.city, now.display_name, now.bio, now.date_of_birth, now.hourly_rate_usd, now.meetup_base_lat], [null, 'paused', false, '', null, null, null, null, null]);
    assert.deepEqual(told.filter(([column]) => String(fresh[column]) !== String(now[column]) && column !== 'status'), [], 'nothing of the old page is on it');
    for (const table of ['rent_buddy_packages', 'rent_buddy_addons', 'rent_buddy_availability', 'buddy_services', 'buddy_availability_exceptions', 'rent_buddy_saved', 'rent_buddy_match_scores', 'rent_buddy_marketplace_analytics_events']) assert.equal((await read(`SELECT count(*)::int AS n FROM public.${table} WHERE buddy_id=$1`, page.id))[0]!.n, 0, table);
  }

  // ── Without a yes ───────────────────────────────────────────────────────────
  /** What two deletions without a yes do to a pair with records, and to one with a plain old booking. */
  async function withoutYes(): Promise<unknown> {
    const p = await pair(), h = await history(p), plain = await pair(), only = await plain.booking(LEGACY), tip = await make('rent_buddy_tips', { booking_id: only.id, traveler_id: plain.traveller, buddy_user_id: plain.buddy });
    const held = [await leave(p.traveller, NO), await leave(p.buddy, NO)];
    await bookingsAre({ ...h, bookings: Object.fromEntries(Object.entries(h.bookings).filter(([kind]) => !['asked', 'waiting'].includes(kind))) as typeof h.bookings }, {}, ''); await same(h.records, (_, row) => row, 'nothing was changed');
    const buddyHeld = await leave(plain.buddy, NO), page = await rowOf('rent_buddy_profiles', plain.page.id);
    const travellerLeft = await leave(plain.traveller, NO), went = [await rowOf('rent_buddy_bookings', only.id), await rowOf('rent_buddy_tips', tip.id)];
    return { held, buddyHeld, pageStays: page?.bio === plain.page.bio, travellerLeft, went, buddyLeft: await leave(plain.buddy, NO), pageGone: await rowOf('rent_buddy_profiles', plain.page.id) };
  }

  it('changes nothing for anybody without a yes, and can be taken back exactly', async () => {
    const was = await schemaNow(), today = await withoutYes();
    assert.deepEqual(today, { held: ['authorize_permanent_deletion: erasure_held:ledger_records,rent_a_buddy_records', 'authorize_permanent_deletion: erasure_held:rent_a_buddy_records'],
      buddyHeld: 'authorize_permanent_deletion: erasure_held:rent_a_buddy_records', pageStays: true, travellerLeft: null, went: [null, null], buddyLeft: null, pageGone: null }, 'this is how it is today');
    await world.db.query(MIGRATION); const applied = await schemaNow(); assert.notDeepEqual(applied, was);
    await world.db.query(ROLLBACK); assert.deepEqual(await schemaNow(), was, 'every function, trigger, right and rule is what it was');
    await world.db.query(MIGRATION); assert.deepEqual(await schemaNow(), applied); await world.db.query(MIGRATION); assert.deepEqual(await schemaNow(), applied, 'applied twice');
    // With the list of steps beside it, columns may be empty. Nobody empties them.
    await installed();
    assert.deepEqual(await withoutYes(), today, 'the same people are held, and the same rows go');
  });

  it('starts no deletion with a yes while the database does not have it', async () => {
    await installed();
    const p = await pair(); await history(p); await world.db.query(ROLLBACK); const holding = async () => (await heldAfterApproval(world.client, WHOLE, YES)).references;
    try {
      assert.deepEqual(await holding(), WHOLE, 'every record holds as before');
      assert.match((await leave(p.traveller))!, /^authorize_permanent_deletion: /); assert.match((await leave(p.buddy))!, /^authorize_permanent_deletion: /);
    } finally { await world.db.query(MIGRATION); }
    assert.deepEqual((await holding()).filter(({ owned }) => owned.startsWith('rent_buddy_')), [], 'and with it none does');
    assert.equal((await rowOf('rent_buddy_bookings', (await p.booking()).id))!.traveler_id, p.traveller);
    // A trigger that is off, or a function that a later migration wrote without its line, counts as missing. So does a new
    // column of the page that could not be emptied.
    const ready = async () => (await send(`SELECT public.${BOOKING_RECORDS_READY}() AS yes`))[0]!.yes; assert.equal(await ready(), true);
    await world.db.query('ALTER TABLE rent_buddy_profiles DISABLE TRIGGER buddy_page_lost_person'); try { assert.equal(await ready(), false); } finally { await world.db.query('ALTER TABLE rent_buddy_profiles ENABLE TRIGGER buddy_page_lost_person'); }
    await world.db.query('ALTER TABLE rent_buddy_profiles ADD COLUMN proposed_mark integer NOT NULL DEFAULT 0; ALTER TABLE rent_buddy_profiles ALTER COLUMN proposed_mark DROP DEFAULT'); try { assert.equal(await ready(), false); } finally { await world.db.query('ALTER TABLE rent_buddy_profiles DROP COLUMN proposed_mark'); }
    const [{ text }] = await read(`SELECT pg_get_functiondef('rab_record_cash(uuid,uuid,uuid,integer,bigint,text,text)'::regprocedure) AS text`) as [Json];
    await world.db.query(text.replace('p_actor IS DISTINCT FROM b.traveler_id', 'p_actor<>b.traveler_id')); try { assert.equal(await ready(), false); } finally { await world.db.query(text); }
    const [{ text: objection }] = await read(`SELECT pg_get_functiondef('rab_appeal_review(uuid,uuid,text)'::regprocedure) AS text`) as [Json];
    await world.db.query(objection.replace('p_actor IS DISTINCT FROM r.reviewer_id', 'p_actor<>r.reviewer_id')); try { assert.equal(await ready(), false); } finally { await world.db.query(objection); }
    assert.equal(await ready(), true);
  });

  // ── The traveller, the Buddy, and both ──────────────────────────────────────
  it('the traveller leaves, then the Buddy: the records stay, and nothing names either of them', async () => {
    await installed();
    const p = await pair(), h = await history(p), rows = await surround(p); await settle(); assert.ok(rows > 140, `only ${rows} rows around the bookings`);
    const before = await counts(NEEDED);
    assert.equal(await leave(p.traveller), null);
    assert.deepEqual(await named(p.traveller), []); assert.deepEqual(await counts(NEEDED), before, 'no record is lost');
    await bookingsAre(h, { traveller: true }, 'cancelled_by_traveler'); await same(h.records, recordsWithout({ traveller: true }), 'for the Buddy');
    assert.deepEqual((await read('SELECT to_jsonb(t) AS row FROM rab_accepted_segment_terms t WHERE booking_id=$1', h.bookings.tour.id))[0]!.row, h.terms); assert.equal((await rowOf('rent_buddy_profiles', p.page.id))!.user_id, p.buddy);
    const review = (await rowOf('rent_buddy_reviews', h.review.id))!; assert.deepEqual([review.reviewer_id, review.body, review.rating, review.reviewee_id], [null, null, h.review.rating, p.buddy], 'the stars stay for the Buddy');
    assert.deepEqual((await read(`SELECT DISTINCT status::text FROM rent_buddy_bookings WHERE traveler_id IS NULL AND status IN ('pending','requested','scheduled','confirmed','in_progress')`)), [], 'nobody waits for somebody who is gone');

    assert.equal(await leave(p.buddy), null);
    assert.deepEqual(await named(p.buddy), []); assert.deepEqual(await counts(NEEDED), before);
    await bookingsAre(h, { traveller: true, buddy: true }, 'cancelled_by_traveler'); await same(h.records, recordsWithout({ traveller: true, buddy: true }), 'for the books'); await emptyPage(p.page);
  });

  it('the Buddy leaves, then the traveller: an empty page stays for the bookings, and then nothing names either of them', async () => {
    await installed();
    const p = await pair(), h = await history(p); await surround(p); await settle(); const before = await counts(NEEDED);
    assert.equal(await leave(p.buddy), null);
    assert.deepEqual(await named(p.buddy), []); assert.deepEqual(await counts(NEEDED), before, 'no record is lost');
    await bookingsAre(h, { buddy: true }, 'declined'); await same(h.records, recordsWithout({ buddy: true }), 'for the traveller'); await emptyPage(p.page);
    assert.deepEqual((await rowOf('rent_buddy_bookings', h.bookings.tour.id))!.rab_experience_receipt, { content: { title: 'The old town' } }, 'the copy of what was sold');
    assert.equal(await rowOf('rent_buddy_reviews', h.review.id), null, 'a review of the Buddy goes with the Buddy');

    assert.equal(await leave(p.traveller), null);
    assert.deepEqual(await named(p.traveller), []); assert.deepEqual(await counts(NEEDED), before);
    await bookingsAre(h, { traveller: true, buddy: true }, 'declined'); await same(h.records, recordsWithout({ traveller: true, buddy: true }), 'for the books');
  });

  it('a suggested meeting place goes with the traveller and with whoever suggested it, and the other changes stay', async () => {
    await installed();
    const p = await pair(), { traveller, buddy } = p, all = async (booking: Json) => (await read('SELECT id FROM buddy_booking_change_requests WHERE booking_id=$1 ORDER BY id', booking.id)).map(({ id }) => id), sorted = (...rows: Json[]) => rows.map(({ id }) => id).sort();
    /** A booking with a place that each of the two suggested, and another hour that the Buddy did. */
    const suggested = async () => {
      const booking = await p.booking(LEGACY), change = (by: string, change_field: string, proposed_value: Json, status = 'approved') => make('buddy_booking_change_requests', { booking_id: booking.id, change_field, current_value: {}, proposed_value, status, requested_by: by,
        responded_by: status === 'pending' ? null : by === buddy ? traveller : buddy, reason: `Reason of ${by}`, response_note: null });
      return { booking, hour: await change(buddy, 'start_time', { start_time: '11:00' }), byBuddy: await change(buddy, 'meeting_place', { meeting_place: 'The fountain' }), waiting: await change(buddy, 'meeting_place', { meeting_place: 'The station' }, 'pending'), byTraveller: await change(traveller, 'meeting_place', { meeting_place: 'The old bridge' }) };
    };
    const theirs = await suggested(), other = await pair(), untouched = await make('buddy_booking_change_requests', { booking_id: (await other.booking(LEGACY)).id, change_field: 'meeting_place', current_value: {}, proposed_value: { meeting_place: 'The fountain' }, status: 'approved', requested_by: other.buddy, responded_by: other.traveller, reason: null, response_note: null });
    // The Buddy leaves first here: what the traveller suggested is still the traveller's.
    assert.equal(await leave(buddy), null);
    assert.deepEqual(await all(theirs.booking), sorted(theirs.hour, theirs.byTraveller));
    assert.deepEqual(await rowOf('buddy_booking_change_requests', theirs.hour.id), { ...theirs.hour, requested_by: null, reason: null }); assert.deepEqual(await rowOf('buddy_booking_change_requests', theirs.byTraveller.id), { ...theirs.byTraveller, responded_by: null });
    assert.equal(await leave(traveller), null);
    assert.deepEqual(await all(theirs.booking), sorted(theirs.hour)); assert.deepEqual(await rowOf('buddy_booking_change_requests', theirs.hour.id), { ...theirs.hour, requested_by: null, responded_by: null, reason: null });
    // And the traveller first: every place of the booking goes, also those that the Buddy suggested.
    const booking = await other.booking(LEGACY), place = await make('buddy_booking_change_requests', { booking_id: booking.id, change_field: 'meeting_place', current_value: {}, proposed_value: { meeting_place: 'The station' }, status: 'pending', requested_by: other.buddy, responded_by: null, reason: null, response_note: null });
    assert.deepEqual(await rowOf('buddy_booking_change_requests', untouched.id), untouched, 'nothing of anybody else went so far');
    assert.equal(await leave(other.traveller), null);
    assert.deepEqual([await rowOf('buddy_booking_change_requests', place.id), await rowOf('buddy_booking_change_requests', untouched.id)], [null, null]);
    assert.ok(await rowOf('rent_buddy_bookings', booking.id), 'the booking is still there for the Buddy');
  });

  it('a page that nobody booked goes with everything on it', async () => {
    await installed();
    const p = await pair(); await make('rab_radar_preferences', { buddy_id: p.page.id }); await make('rab_provider_evidence', { buddy_id: p.page.id }); await make('rab_experience_editions', { buddy_id: p.page.id, package_id: p.tour.id, state: 'published' });
    assert.equal(await leave(p.buddy), null);
    assert.deepEqual([await rowOf('rent_buddy_profiles', p.page.id), await rowOf('rent_buddy_packages', p.tour.id), await rowOf('rent_buddy_addons', p.extra.id), await rowOf('rent_buddy_offers', p.offer.id)], [null, null, null, null]);
    assert.ok(await rowOf('rent_buddy_requests', p.request.id), 'the request of the traveller stays'); assert.deepEqual(await named(p.buddy), []);
  });

  it('the other person is not in the way, also while their own deletion runs or has failed', async () => {
    await installed();
    const p = await pair(), h = await history(p); await make('user_deletion_requests', { user_id: p.buddy, status: 'failed' });
    assert.equal(await leave(p.traveller), null); await bookingsAre(h, { traveller: true }, 'cancelled_by_traveler');
  });

  // ── What goes on afterwards, and what is still refused ──────────────────────
  it('lets a person go only in their own claimed deletion, and nothing else with them', async () => {
    await installed();
    const p = await pair(), h = await history(p), other = await world.person(), { tour, old, offer, layover } = h.bookings, change = 'UPDATE rent_buddy_bookings SET', tip = h.records[0]![1];
    const claimed = async (user: string, run: () => Promise<void>) => { const { id } = { id: randomUUID() }; await make('user_deletion_requests', { deletion_request_id: id, user_id: user, status: 'executing' }); try { await run(); } finally { await world.db.query('DELETE FROM user_deletion_requests WHERE deletion_request_id=$1', [id]); } };
    const ordinary = async () => {
      await refused(/immutable_appointment_terms/, `${change} traveler_id=$2 WHERE id=$1`, tour.id, other); await refused(/^23502 .*"traveler_id"/, `${change} traveler_id=NULL WHERE id=$1`, tour.id); await refused(/^23502 /, `${change} traveler_id=NULL WHERE id=$1`, old.id);
      await refused(/immutable_appointment_terms/, `${change} rab_meeting_label=NULL WHERE id=$1`, tour.id); await refused(/immutable_appointment_terms|purchased_edition_immutable/, `${change} package_id=NULL WHERE id=$1`, tour.id);
      await refused(/gap_receipt_immutable|immutable_appointment_terms/, `${change} rab_gap_receipt=NULL WHERE id=$1`, offer.id); await refused(/market_offer_changed/, `${change} rab_market_offer_terms=NULL WHERE id=$1`, offer.id);
      await refused(/^23502 /, 'UPDATE rent_buddy_tips SET traveler_id=NULL WHERE id=$1', tip.id); await refused(/^23502 /, 'UPDATE rent_buddy_reviews SET reviewer_id=NULL WHERE id=$1', h.review.id);
    };
    await ordinary();
    await refused(/^23502 /, 'UPDATE rent_buddy_profiles SET user_id=NULL WHERE id=$1', p.page.id); await refused(/^23502 /, `INSERT INTO rent_buddy_profiles(city) VALUES('Paris')`); await refused(/^23502 /, 'INSERT INTO rent_buddy_tips(booking_id,amount_usd) VALUES($1,1)', old.id);
    // Somebody else's deletion opens nothing.
    await claimed(p.buddy, ordinary);
    await claimed(p.traveller, async () => {
      const taken = `${change} traveler_id=NULL,notes=NULL,rab_meeting_label=NULL`;
      for (const more of ['total_usd=1,reviewed_total_minor=100', "status='cancelled'", "city='Rome'", "rab_meeting_label='Elsewhere'", 'buddy_id=gen_random_uuid()', 'package_id=NULL']) await refused(/immutable_appointment_terms|purchased_edition_immutable/, `${more.startsWith('rab_meeting') ? `${change} traveler_id=NULL` : taken},${more} WHERE id=$1`, tour.id);
      await refused(/immutable_appointment_terms/, `${change} rab_meeting_label=NULL WHERE id=$1`, tour.id); await refused(/immutable_appointment_terms/, `${change} traveler_id=$2 WHERE id=$1`, tour.id, other);
    });
    await bookingsAre(h, {}, 'requested').catch(error => { if (!/waiting/.test(error.message)) throw error; });
    // What an ordinary day needs still works: another booking, a note on it, an earnings line.
    const [made] = await send(`INSERT INTO rent_buddy_bookings(buddy_id,traveler_id,booking_date,duration_h,city,category,total_usd,payment_mode) VALUES($1,$2,'${YEAR}-05-01',2,'Paris','city',40,'full_in_app') RETURNING id`, p.page.id, p.traveller);
    await send(`${change} notes='See you there',status='confirmed' WHERE id=$1`, made!.id); await send('INSERT INTO rent_buddy_earnings_ledger(booking_id,buddy_user_id,traveler_id) VALUES($1,$2,$3)', made!.id, p.buddy, p.traveller);
    await refused(/appointment_offer_closed/, 'UPDATE rent_buddy_earnings_ledger SET buddy_net_estimated_amount=99 WHERE booking_id=$1', h.bookings.cancelled.id); await refused(/appointment_offer_closed/, 'UPDATE rent_buddy_earnings_ledger SET traveler_id=$2 WHERE booking_id=$1', h.bookings.cancelled.id, other);
    assert.ok(layover);
  });

  it('goes on with a booking whose people have left, and lets no stranger into it', async () => {
    await installed();
    const p = await pair(), h = await history(p), { tour, layover } = h.bookings, stranger = await world.person(), transfer = randomUUID(), cash = 'SELECT public.rab_record_cash($1,$2,$3,$4,$5,$6,$7)';
    await world.db.query('UPDATE rent_buddy_bookings SET rab_settlement_hold=true WHERE id=$1', [tour.id]);
    assert.equal(await leave(p.traveller), null);
    // A layover booking asked for its layover at every change, and that is gone.
    assert.equal((await read('SELECT count(*)::int AS n FROM layover_buddy_booking_links WHERE booking_id=$1', layover.id))[0]!.n, 0);
    for (const { id } of [tour, layover]) await send('UPDATE rent_buddy_bookings SET updated_at=now(),dispute_window_expires_at=now() WHERE id=$1', id);
    await refused(/booking_unavailable/, cash, stranger, tour.id, transfer, 1, 4000, 'USD', 'to_buddy'); await send(cash, p.buddy, tour.id, transfer, 1, 4000, 'USD', 'to_buddy');
    // An objection hides the review until somebody decides. Only the two people of the review can make one.
    await world.db.query('UPDATE rent_buddy_reviews SET is_public=true WHERE id=$1', [h.review.id]); const objection = 'SELECT public.rab_appeal_review($1,$2,$3) AS id', objections = async () => (await read('SELECT appellant FROM rab_review_appeals WHERE review_id=$1', h.review.id)).map(({ appellant }) => appellant);
    await refused(/review_unavailable/, objection, stranger, h.review.id, 'SYNTHETIC'); await refused(/review_unavailable/, objection, p.traveller, h.review.id, 'SYNTHETIC'); await refused(/review_unavailable/, objection, null, h.review.id, 'SYNTHETIC'); assert.deepEqual(await objections(), []);
    await send(objection, p.buddy, h.review.id, 'SYNTHETIC'); assert.deepEqual(await objections(), [p.buddy]);
    for (const status of ['confirmed', 'scheduled', 'in_progress']) await refused(/booking_party_unavailable|traveler_consent_required|meetup_review_required/, `UPDATE rent_buddy_bookings SET status='${status}' WHERE id=$1`, tour.id);
    await refused(/booking_party_unavailable/, `UPDATE rent_buddy_bookings SET status='confirmed' WHERE id=$1`, h.bookings.old.id);
    await send('UPDATE rent_buddy_bookings SET rab_settlement_hold=false WHERE id=$1', tour.id);

    assert.equal(await leave(p.buddy), null);
    await send('UPDATE rent_buddy_bookings SET updated_at=now(),dispute_window_expires_at=now() WHERE id=$1', tour.id); await refused(/booking_unavailable/, cash, stranger, tour.id, randomUUID(), 1, 4000, 'USD', 'to_buddy');
    await refused(/booking_party_unavailable/, `INSERT INTO rent_buddy_bookings(buddy_id,traveler_id,booking_date,duration_h,city,category,total_usd,payment_mode) VALUES($1,$2,'${YEAR}-05-01',2,'Paris','city',40,'full_in_app')`, p.page.id, stranger);
  });

  it('an administrator leaves, and the next one takes over', async () => {
    await installed();
    const p = await pair(), staff = await world.person('leaver'), next = await world.person(), booking = await p.booking({ rab_settlement_hold: true }), month = '2026-11-01';
    await make('rab_served_segments', { booking_id: booking.id, buddy_id: p.page.id }); await make('rab_finance_followups', { booking_id: booking.id, owner_id: staff, next_update: `${YEAR}-01-01T00:00:00Z` });
    const hold = await make('rab_internal_holds', { booking_id: booking.id, shown_update: null, released_at: '2026-11-03T00:00:00Z' }); await make('rab_staffing_cases', { market: 'paris', service: 'city', month, owner_id: staff, state: 'open', completed_at: null });
    // A studio tour is frozen, and the key takes the name off it at the very end.
    await make('rab_experience_editions', { buddy_id: p.page.id, package_id: p.tour.id, state: 'published', reviewed_by: staff }); await world.db.query('BEGIN; SET LOCAL session_replication_role=replica; UPDATE rent_buddy_packages SET admin_reviewed_by=$$' + staff + '$$ WHERE id=$$' + p.tour.id + '$$; COMMIT');
    await refused(/purchased_edition_immutable/, 'UPDATE rent_buddy_packages SET admin_reviewed_by=NULL WHERE id=$1', p.tour.id); await refused(/finance_case_changed/, 'SELECT public.rab_finance_followup($1,$2,$3)', next, booking.id, LATER);
    for (const table of ['rab_finance_followups', 'rab_staffing_cases']) { const sql = `UPDATE ${table} SET owner_id=NULL WHERE owner_id='${staff}'`; await assert.rejects(world.db.query(sql), saying(/^23502 /, sql)); }
    assert.equal(await leave(staff), null); assert.deepEqual(await named(staff), []);
    const told = async () => (await read('SELECT to_jsonb(h) AS row FROM rab_internal_holds h WHERE booking_id=$1', booking.id))[0]!.row; assert.deepEqual(await told(), hold, 'the two people of the booking were not told a date');
    await refused(/purchased_edition_immutable/, `UPDATE rent_buddy_packages SET title='Another tour' WHERE id=$1`, p.tour.id);
    await send('SELECT public.rab_finance_followup($1,$2,$3)', next, booking.id, LATER); const [{ row: now }] = await read('SELECT to_jsonb(f) AS row FROM rab_finance_followups f WHERE booking_id=$1', booking.id) as [Json];
    assert.deepEqual([now.owner_id, now.next_update, (await told()).shown_update], [next, LATER.replace('Z', '+00:00'), LATER.replace('Z', '+00:00')], 'a new date is told');
    await send(`SELECT * FROM public.rab_staffing_action($1,'paris','city',$2,NULL,true)`, next, month); assert.equal((await read(`SELECT state FROM rab_staffing_cases WHERE market='paris' AND service='city' AND month=$1`, month))[0]!.state, 'completed');
  });

  it('an introduction loses only the person who leaves', async () => {
    await installed();
    const p = await pair(), booking = await p.booking(), other = await pair(), sponsor = p.buddy;
    const introduced = await make('rab_introductions', { booking_id: booking.id, traveler: p.traveller, sponsor, recipient: other.page.id, state: 'introduced', shared: { name: 'Synthetic' } });
    // The server writes them only through functions that run as the owner of the table.
    const guarded = async (...more: string[]) => { for (const change of ['traveler=gen_random_uuid()', 'sponsor=NULL', 'traveler=NULL,market=$$elsewhere$$', 'shared=NULL', ...more]) { const sql = `UPDATE rab_introductions SET ${change} WHERE id='${introduced.id}'`; await assert.rejects(world.db.query(sql), saying(/intro_unavailable/, sql)); } };
    // Nor does it pass to the page of somebody who has left already.
    const nobody = await pair(); await nobody.booking(); assert.equal(await leave(nobody.buddy), null); await guarded();
    for (const user of [p.traveller, other.buddy]) {
      const request = randomUUID(); await make('user_deletion_requests', { deletion_request_id: request, user_id: user, status: 'executing' });
      try { await guarded(`recipient='${nobody.page.id}'`); } finally { await world.db.query('DELETE FROM user_deletion_requests WHERE deletion_request_id=$1', [request]); }
    }
    const steps: Array<[string, Json]> = [[p.traveller, { traveler: null, shared: null }], [other.buddy, { recipient: null }], [sponsor, { sponsor: null }]]; let expected: Json = introduced;
    for (const [user, without] of steps) { assert.equal(await leave(user), null); expected = { ...expected, ...without }; assert.deepEqual(await rowOf('rab_introductions', introduced.id), expected); }
    assert.equal(await rowOf('rent_buddy_profiles', other.page.id), null, 'nothing holds the page of the third any more');
  });

  // ── What stops both of them ─────────────────────────────────────────────────
  it('a running booking, an open dispute and open money stop both people, and no longer than that', async () => {
    await installed();
    const paid = { state: 'succeeded', intent_state: 'succeeded', currency: 'USD', amount_minor: 4000, service_minor: 4000, payer_fee_minor: 0, tip_minor: 0, tax_minor: 0, amount_captured_minor: 4000, amount_refunded_minor: 0, provider_cancel_owed: false, disputes: {} };
    const payment = (more: Json) => async (_: Pair, booking_id: string) => (await make('rent_buddy_booking_payments', { booking_id, ...paid, ...more })).id as string, unpaid = { amount_captured_minor: 0, intent_ref: 'synthetic' };
    const cashOf = async (p: Pair, booking_id: string, amounts: number[]) => { const transfer_id = randomUUID(); for (const [at, actor] of [p.traveller, p.buddy].entries()) if (amounts[at] !== undefined) await make('rab_cash_reports', { booking_id, transfer_id, actor, revision: 1, amount_minor: amounts[at], currency: 'USD', direction: 'to_buddy' }); };
    const RUNNING = 'buddy_booking_underway', DISPUTE = 'buddy_dispute_open', MONEY = 'buddy_payment_open';
    const cases: Array<[string, Json, ((p: Pair, booking: string) => Promise<unknown>) | null, string | null]> = [
      ['agreed', { status: 'scheduled' }, null, RUNNING], ['running', { status: 'in_progress' }, null, RUNNING], ['disputed', { status: 'disputed' }, null, DISPUTE], ['a reported no-show', { status: 'no_show_pending' }, null, DISPUTE],
      ['a dispute beside a finished booking', {}, (_, booking_id) => make('rent_buddy_disputes', { booking_id, status: 'reviewing' }), DISPUTE],
      ['a payment that can still be taken', {}, payment({ ...unpaid, state: 'failed', intent_state: 'requires_payment_method' }), MONEY], ['a bank dispute', {}, payment({ state: 'disputed', disputes: { synthetic: { accepted: { state: 'needs_response', amountMinor: 4000, currency: 'USD', updatedAt: '2026-11-03T00:00:00Z' }, reconcile: null } } }), MONEY],
      ['a refund under way', {}, async (p, id) => make('rent_buddy_payment_refunds', { booking_payment_id: await payment({})(p, id), state: 'pending', amount_minor: 4000 }), MONEY],
      ['a refund the server still has to ask for', { status: 'cancelled_by_buddy' }, (_, offer_id) => make('rab_late_rescues', { offer_id, finance_state: 'reconcile' }), MONEY],
      ['a request for a refund', {}, (p, booking_id) => make('rent_buddy_support_reports', { booking_id, reporter_id: p.traveller, category: 'refund_request', status: 'open' }), MONEY],
      ['money that our team decided to give back', { rab_settlement_hold: true }, async (p, booking_id) => { await payment({})(p, booking_id); await make('rab_served_segments', { booking_id, buddy_id: p.page.id, agreed_minor: null, currency: 'USD' }); await make('rab_segment_decisions', { booking_id, due_minor: 1000, currency: 'USD' }); }, MONEY],
      ['two statements about cash that differ', { rab_settlement_hold: true }, (p, id) => cashOf(p, id, [4000, 3000]), MONEY],
      // And these do not.
      ['paid, and nothing else', {}, payment({}), null], ['a payment that was cancelled', {}, payment({ ...unpaid, state: 'canceled', intent_state: 'canceled' }), null],
      ['the same statement about cash', { rab_settlement_hold: true }, (p, id) => cashOf(p, id, [4000, 4000]), null], ['a statement that nobody answered', { rab_settlement_hold: true }, (p, id) => cashOf(p, id, [4000]), null],
      ['another report that support has open', {}, (p, booking_id) => make('rent_buddy_support_reports', { booking_id, reporter_id: p.traveller, category: 'other', status: 'open' }), null],
    ];
    // The server knows two of the three reasons by name. Without a line for the third it only says that the claim was not made.
    const HELD: Record<string, RegExp> = { [RUNNING]: /erasure_held:buddy_booking$/, [DISPUTE]: /erasure_held:open_dispute$/, [MONEY]: /could not be confirmed|erasure_held:/ };
    const one = async ([what, given, more, why]: typeof cases[number]) => {
      const p = await pair(), { id } = await p.booking(given); await more?.(p, id); const was = await rowOf('rent_buddy_bookings', id);
      assert.equal((await read('SELECT public.buddy_booking_unsettled(b) AS why FROM rent_buddy_bookings b WHERE id=$1', id))[0]!.why, why, what);
      for (const user of [p.traveller, p.buddy]) {
        const outcome = await leave(user); if (!why) { assert.equal(outcome, null, what); continue; }
        assert.match(outcome ?? 'gone', HELD[why]!, `${what}, ${user === p.traveller ? 'the traveller' : 'the Buddy'}`); assert.deepEqual(await rowOf('rent_buddy_bookings', id), was, what);
        const [request] = await read('SELECT status,execution_token FROM user_deletion_requests WHERE user_id=$1', user); assert.deepEqual([request!.status === 'executing', request!.execution_token], [false, null], `${what}: nothing was claimed, so the account can still be recovered`);
        // The database says it by itself, also to a server that asks nothing before.
        const claim = await world.client.rpc('claim_account_permanent_deletion', { p_actor: world.admin, p_user: user, p_generation: (await read('SELECT recovery_generation FROM user_deletion_requests WHERE user_id=$1', user))[0]!.recovery_generation, p_token: randomUUID(), p_reason: 'Synthetic', p_protocol: 1 });
        assert.equal(claim.error?.message, why, what);
      }
    };
    // All of them end before the first one that is wrong is told, so that none runs on beside the next test.
    const queue = [...cases], wrong: unknown[] = []; await Promise.all([1, 2, 3, 4].map(async () => { for (let next = queue.shift(); next; next = queue.shift()) await one(next).catch(error => { wrong.push(error); }); })); if (wrong.length > 0) throw wrong[0];
    // The dispute is over, and both can go.
    const p = await pair(), booking = await p.booking(), dispute = await make('rent_buddy_disputes', { booking_id: booking.id, status: 'open' });
    assert.match((await leave(p.buddy))!, /open_dispute/); await send(`UPDATE rent_buddy_disputes SET status='resolved' WHERE id=$1`, dispute.id); assert.equal(await leave(p.buddy), null); assert.equal(await leave(p.traveller), null);
  });

  it('a dispute that is opened after the claim stops the step, and the account is still there', async () => {
    await installed();
    for (const [column, step] of [['traveller', 'rent_buddy_bookings:.*booking_lost_traveler'], ['buddy', 'rent_buddy_profiles:.*buddy_page_lost_person']] as const) {
      const p = await pair(), booking = await p.booking(), was = [booking, p.page], open = () => make('rent_buddy_disputes', { booking_id: booking.id, status: 'open' });
      assert.match((await leave(p[column], YES, open))!, new RegExp(`approved_ruling_stopped:${step}`));
      assert.deepEqual([await rowOf('rent_buddy_bookings', booking.id), await rowOf('rent_buddy_profiles', p.page.id)], was); assert.equal((await read('SELECT count(*)::int AS n FROM auth.users WHERE id=$1', p[column]))[0]!.n, 1);
    }
  });

  it('every other hold ends as well, once its question has a yes', async () => {
    await installed(); for (const file of ['migrations/4418_event_manager_erasure.sql', 'migrations/4421_account_table_doors.sql']) await world.db.query(proposed(file));
    const all = PROPOSED.filter(({ group }) => ['chats', 'trips', 'reports', 'gatherings', 'trust'].includes(group)), texts = all.map(each => (each.table === 'shared_moment_contributions' ? { ...each, first: true as const } : each));
    const holds: Record<string, (user: string, other: string) => Promise<Array<[string, Json]>>> = {
      circle_chat: async (user, other) => { const chat = await make('message_threads', { thread_type: 'circle', circle_owner_id: user, created_by: user, trip_id: null, title: 'Synthetic' }); await make('message_thread_members', { thread_id: chat.id, user_id: other }); return [['message_threads', chat]]; },
      trip_subgroup_plan: async (user, other) => { const trip_id = (await make('trips', { owner_id: other })).id, group = await make('trip_subgroups', { trip_id, created_by: user }); return [['trip_subgroups', group], ['trip_plan_items', await make('trip_plan_items', { trip_id, subgroup_id: group.id, plan_scope: 'subgroup', creator_id: other })]]; },
      report_evidence: async user => { const report = await make('reports', { reporter_id: user }); return [['reports', report], ['report_evidence', await make('report_evidence', { report_id: report.id })]]; },
      moment_recap: async user => { const moment = await make('shared_moments', { owner_id: user }); await make('live_place_recaps', { moment_id: moment.id, owner_id: user, place_day_id: null }); return []; },
      trust_restriction: async user => { const event = await make('trust_events', { user_id: user }); return [['trust_restrictions', await make('trust_restrictions', { user_id: user, source_event_id: event.id })]]; },
      moment_contributions: async (user, other) => { const moment_id = (await make('shared_moments', { owner_id: other })).id; for (const caption of ['One', 'Two']) await make('shared_moment_contributions', { moment_id, contributor_id: user, post_id: (await make('posts', { author_id: user })).id, status: 'approved', caption }); return []; },
    };
    // Two texts of one person in one album collide as soon as their posts are gone. At the last moment it is too late for them.
    const user = await world.person('leaver'); await holds.moment_contributions!(user, await world.person()); assert.equal(await leave(user, yes(texts.map(({ first, ...each }) => each))), 'authorize_permanent_deletion: erasure_held:moment_contributions');
    for (const [hold, begin] of Object.entries(holds)) {
      const user = await world.person('leaver'), stays = await begin(user, await world.person());
      assert.equal(await leave(user, NO), `authorize_permanent_deletion: erasure_held:${hold}`); assert.equal(await leave(user, yes(hold === 'moment_contributions' ? texts : all)), null, hold);
      for (const [table, row] of stays) assert.ok(await rowOf(table, row.id), `${hold}: ${table} stays for the others`);
    }
  }, 240_000);

  it('cannot be taken back once a record has lost its person', async () => {
    await installed();
    const applied = await schemaNow(); await assert.rejects(world.db.query(ROLLBACK), /ROLLBACK REFUSED \(booking_records_without_person\): there are rows without their person in .*rent_buddy_bookings\.traveler_id/);
    await world.db.query('ROLLBACK').catch(() => {}); assert.deepEqual(await schemaNow(), applied, 'nothing was taken back');
  });
});
