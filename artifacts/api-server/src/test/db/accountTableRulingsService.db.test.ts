/** What the owner said yes to, carried out inside a real deletion, on a real database.
 *
 * The three lines with which AccountDeletionService.ts calls
 * services/accountDeletion/approvedRulings.ts stand in the header of that file. For the
 * service itself there is no yes here (withoutRulings.ts); the made-up yes runs at those places:
 * the harness sees every call by name and lets something happen before it. The claim, the
 * identity and all rows are real, only Storage and Auth are fakes.
 *
 * The approvals are made up: rows that go, a name that is cleared, an id in a list, a text
 * that is emptied, a link to a post of theirs, a document that has that post somewhere in it,
 * and a trip with its conversation that go only when nobody else is in them. Beside most of
 * these stands a table of the same shape without a yes, and everywhere a row of somebody
 * else. What is left is read over a connection of its own. */
import { after, before, describe, it as test } from 'node:test';
import '../helpers/withoutRulings.js'; // the deletion as it is without what the owner decided for single tables
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { Approval } from '../../lib/deletion/approvals.js';
import { groupDigest, stepsDigest, type Fate, type RulingStep, type TableProposal } from '../../lib/deletion/proposals/index.js';
import { renderTableRulings } from '../../scripts/renderTableRulings.js';
import { executeAccountDeletion, type DeletionOutcome } from '../../services/accountDeletion/AccountDeletionService.js';
import { readDeletionReconciliation } from '../../services/accountDeletion/DeletionReconciliation.js';
import { approvedRulingsReady, carryOutApprovedRulings, ROWS_AT_ONCE, RULING_STOPPED, type Moment, type Rulings } from '../../services/accountDeletion/approvedRulings.js';
import { interruptionHarness, type Row } from '../helpers/accountDeletionInterruption.js';
import { enableSyntheticDeletion } from '../helpers/permanentDeletionRollout.js';
import { openPressedLayoverDb, PRESSED_SKIP_REASON } from './pressedLayoverDb.js';
import { takeBackRulingChanges } from '../helpers/withoutRulingChanges.js';

const it = (name: string, run: () => Promise<void>) => test(name, { timeout: 120_000 }, run);
const proposal = (table: string, group: string, fate: Fate, ...steps: RulingStep[]): TableProposal => ({ table, group, fate, steps, holds: 'synthetic', why: 'synthetic', evidence: 'synthetic' });
const yes = (group: string, proposals: readonly TableProposal[]): Approval => ({ group, digest: groupDigest(group, proposals), on: '2026-12-24' });

const linked = (column: string, inside?: true): RulingStep => ({ act: 'delete', column, inside, through: { table: 'posts', key: 'id', by: 'author_id' } });
/** The trips stand before what they wait for, so that the order of the list alone would be
 * wrong. The second group is proposed in the same way, and nobody said yes. */
const LIST: TableProposal[] = [
  { ...proposal('map_telemetry_events', 'answered', 'remove', { act: 'delete', column: 'viewer_id' }), first: true },
  { ...proposal('post_event_links', 'answered', 'remove', linked('post_id')), first: true },
  { ...proposal('place_living_cache', 'answered', 'remove', linked('payload', true)), first: true },
  proposal('conversation_action_refs', 'answered', 'unname', { act: 'clear', column: 'created_by' }),
  { ...proposal('stories', 'answered', 'remove', { act: 'take out', column: 'allowed_user_ids' }, { act: 'take out', column: 'hidden_user_ids' }), asks: 'account_table_doors_ready' },
  proposal('trip_notes', 'answered', 'unname', { act: 'clear', column: 'author_id', empty: ['title', 'content'] }),
  proposal('trips', 'answered', 'unname', { act: 'delete', column: 'owner_id', alone: [{ table: 'trip_members', key: 'trip_id', by: 'user_id' }, { table: 'message_threads', key: 'trip_id', by: 'created_by' }] }, { act: 'clear', column: 'owner_id' }),
  proposal('trip_members', 'answered', 'remove', { act: 'delete', column: 'user_id' }),
  proposal('message_threads', 'answered', 'unname', { act: 'delete', column: 'created_by', alone: [{ table: 'message_thread_members', key: 'thread_id', by: 'user_id' }] }, { act: 'clear', column: 'created_by' }),
  proposal('map_telemetry_drops', 'open', 'remove', { act: 'delete', column: 'viewer_id' }),
  { ...proposal('post_hides', 'open', 'remove', linked('post_id')), first: true },
  { ...proposal('weather_cache', 'open', 'remove', linked('forecasts_json', true)), first: true },
  proposal('plan_geofences', 'open', 'unname', { act: 'clear', column: 'created_by' }),
  proposal('memories', 'open', 'remove', { act: 'take out', column: 'allowed_user_ids' }, { act: 'take out', column: 'hidden_user_ids' }),
  proposal('event_updates', 'open', 'unname', { act: 'clear', column: 'author_id', empty: ['body'] }),
];
const ANSWERED: Rulings = { proposals: LIST, approvals: [yes('answered', LIST)] };
/** More than two calls take away. */
const MANY = 2 * ROWS_AT_ONCE + 1;
/** Rows that are found by something else than an `id`. */
const KEYS: Record<string, string> = { trip_members: 'trip_id', post_event_links: 'event_id', post_hides: 'user_id', place_living_cache: 'place_id', weather_cache: 'destination' };

describe('approved rulings inside a real deletion', { skip: PRESSED_SKIP_REASON }, () => {
  enableSyntheticDeletion();
  let db: Awaited<ReturnType<typeof openPressedLayoverDb>>, h: ReturnType<typeof interruptionHarness>, apart: pg.Pool;
  before(async () => {
    db = await openPressedLayoverDb();
    await takeBackRulingChanges(async sql => { if (/^SELECT /.test(sql)) return { rows: await db.query(sql) }; await db.exec(sql); return { rows: [] }; }); // they are there once they have a number
    await db.exec(renderTableRulings(LIST)); // the migration as it is proposed, with the made-up list
    await installed(true);
    const admin = (await db.seedUser('rulings-operator')).id;
    await db.exec(`UPDATE profiles SET role='admin' WHERE id='${admin}'`);
    h = interruptionHarness(db, admin);
    apart = new pg.Pool({ connectionString: db.databaseUrl!, max: 2, application_name: 'rulings-witness' });
  });
  after(async () => { await apart?.end(); await db?.close(); });

  /** Stands for another change of the database that one of the tables needs, and only says whether it is there. */
  const installed = (answer: boolean) => db.exec(`CREATE OR REPLACE FUNCTION public.account_table_doors_ready() RETURNS boolean LANGUAGE sql AS $$ SELECT ${answer} $$; GRANT EXECUTE ON FUNCTION public.account_table_doors_ready() TO service_role`);

  type Subject = Awaited<ReturnType<ReturnType<typeof interruptionHarness>['requested']>> & { other: string };
  /** Someone who asked for the deletion, with rows of each kind in both groups, and somebody else with the same. */
  async function subject(): Promise<Subject> {
    const s = await h.requested(), other = (await db.seedUser('rulings-other')).id, host = (await db.seedUser('rulings-host')).id;
    for (const [person, many] of [[s.user, MANY], [other, 2]] as const) await db.exec(`
      INSERT INTO map_telemetry_events(viewer_id,event_name,map_session_id,client_ts) SELECT '${person}','map_opened','SYNTHETIC',now() FROM generate_series(1,${many});
      INSERT INTO map_telemetry_drops(viewer_id,dropped) SELECT '${person}',1 FROM generate_series(1,2);
      WITH thread AS (INSERT INTO message_threads(thread_type,title) VALUES('group','SYNTHETIC') RETURNING id)
        INSERT INTO conversation_action_refs(conversation_id,object_type,object_id,created_by) SELECT id,'trip',gen_random_uuid(),'${person}' FROM thread;
      WITH trip AS (INSERT INTO trips(title,destination_city,owner_id) VALUES('SYNTHETIC','SYNTHETIC','${host}') RETURNING id),
        noted AS (INSERT INTO trip_notes(trip_id,author_id,title,content) SELECT id,'${person}','A title of ${person}','A text of ${person}' FROM trip)
        INSERT INTO plan_geofences(trip_id,created_by) SELECT id,'${person}' FROM trip;
      WITH event AS (INSERT INTO events(title,host_id) VALUES('SYNTHETIC','${host}') RETURNING id)
        INSERT INTO event_updates(event_id,author_id,body) SELECT id,'${person}','A text of ${person}' FROM event`);
    // A trip with its conversation, for each of them alone, and one of the leaving person that the other one is on.
    for (const [title, owner, ...guests] of [['Alone', s.user], ['Alone', other], ['Together', s.user, other]] as const) {
      const trip = randomUUID(), thread = randomUUID(); await db.exec(`INSERT INTO trips(id,title,destination_city,owner_id) VALUES('${trip}','${title}','SYNTHETIC','${owner}')`);
      for (const guest of guests) await db.exec(`INSERT INTO trip_members(trip_id,user_id,role,status) VALUES('${trip}','${guest}','member','accepted')`);
      await db.exec(`INSERT INTO message_threads(id,thread_type,trip_id,title,created_by) VALUES('${thread}','trip','${trip}','${title}','${owner}')`);
      for (const member of [owner, ...guests]) await db.exec(`INSERT INTO message_thread_members(thread_id,user_id) VALUES('${thread}','${member}')`);
    }
    // What somebody else has of the two posts. The one of the leaving person stays as an empty remainder, because of a reply.
    await db.exec(`WITH theirs AS (INSERT INTO posts(author_id,content,visibility,status) VALUES('${other}','Another post','public','active') RETURNING id),
        event AS (INSERT INTO events(title,host_id) VALUES('Linked','${host}') RETURNING id),
        pair AS (SELECT id FROM theirs UNION ALL SELECT '${s.thread}'::uuid),
        hidden AS (INSERT INTO post_hides(user_id,post_id) SELECT '${host}'::uuid,id FROM pair)
        INSERT INTO post_event_links(post_id,event_id) SELECT pair.id,event.id FROM pair,event;
      WITH shown(place,post,person) AS (VALUES(gen_random_uuid(),'${s.thread}','${host}'),(gen_random_uuid(),'${randomUUID()}','${other}')),
        place AS (INSERT INTO places(id,name,normalized_name) SELECT place,'SYNTHETIC',place::text FROM shown),
        cached AS (INSERT INTO weather_cache(destination,date_key,brief_summary,forecasts_json) SELECT place::text,'SYNTHETIC','SYNTHETIC',jsonb_build_array(jsonb_build_object('post',post,'by',person)) FROM shown)
        INSERT INTO place_living_cache(place_id,payload) SELECT place,jsonb_build_object('wall',jsonb_build_array(jsonb_build_object('id',post,'liked_by',person))) FROM shown;
      INSERT INTO stories(owner_id,media_url,media_type,allowed_user_ids,hidden_user_ids) VALUES('${host}','SYNTHETIC','image',ARRAY['${s.user}','${other}']::uuid[],ARRAY['${s.user}']::uuid[]),('${host}','SYNTHETIC','image',ARRAY['${other}']::uuid[],'{}');
      INSERT INTO memories(owner_id,allowed_user_ids,hidden_user_ids) VALUES('${host}',ARRAY['${s.user}','${other}']::uuid[],ARRAY['${s.user}']::uuid[])`);
    return { ...s, other };
  }
  /** Every row of these tables that says one of the two names, or has the post of the leaving
   * person beside it, found once and then followed. Their own story is not one of them:
   * another step of the deletion takes it. */
  async function left(s: Subject): Promise<Record<string, any>> {
    const found: Record<string, unknown> = {}, read = async (sql: string, ...values: unknown[]) => (await apart.query(sql, values)).rows as Row[];
    for (const { table } of LIST) {
      if (table.startsWith('map_')) { found[table] = Object.fromEntries((await read(`SELECT viewer_id AS person,count(*)::int AS rows FROM ${table} WHERE viewer_id=ANY($1) GROUP BY 1`, [s.user, s.other])).map(row => [row.person, row.rows])); continue; }
      const key = KEYS[table] ?? 'id';
      ids[table] ??= (await read(`SELECT DISTINCT ${key} AS key FROM ${table} t WHERE t::text ~ $1${table === 'stories' ? ` AND owner_id<>'${s.user}'` : ''}`, `${s.user}|${s.other}|${s.thread}`)).map(row => row.key);
      found[table] = (await read(`SELECT to_jsonb(t)-'updated_at' AS row FROM ${table} t WHERE ${key}=ANY($1) ORDER BY ${key},to_jsonb(t)->>'user_id',to_jsonb(t)->>'post_id'`, ids[table])).map(({ row }) => row);
    }
    return found;
  }
  let ids: Record<string, string[]> = {};
  const receipt = async (s: Subject) => (await apart.query('SELECT * FROM user_deletion_requests WHERE recovery_generation=$1', [s.generation])).rows[0] as Row;
  const identity = async (s: Subject) => (await apart.query('SELECT count(*)::int AS n FROM auth.users WHERE id=$1', [s.user])).rows[0].n as number;

  /** Whatever is asked of it, it answers with an error at once. */
  const over = (): any => new Proxy(() => {}, { apply: over, get: (_, key) => (key === 'then' ? (done: (answer: unknown) => void) => done({ data: null, error: { message: 'the line has returned' } }) : over) });
  /** One attempt with the three lines of approvedRulings.ts in it. When one of the calls
   * after the claim returns, nothing goes through any more except the end of a failed
   * attempt. `between` happens after the first call and before the last one. */
  async function attempt(s: Subject, given: Rulings, between?: () => Promise<void>) {
    const seen: { ready?: boolean; early?: Record<string, number>; touched?: Record<string, number>; error?: string; calls: string[]; outcome?: DeletionOutcome } = { calls: [] };
    let previous = '', released = false, ours = false, returned = false;
    const own = async <Value>(run: () => Promise<Value>) => { ours = true; try { return await run(); } finally { ours = false; } };
    const carryOut = async (moment: Moment) => {
      const claim = await receipt(s);
      try { return await own(() => carryOutApprovedRulings(worker.client, s.user, { request: claim.deletion_request_id, token: claim.execution_token }, moment, given)); }
      catch (error: any) { seen.error = error.message; returned = true; return undefined; }
    };
    const worker = h.worker(s.user, undefined, async call => {
      if (ours) { seen.calls.push(call); return; }
      const last = previous; previous = call; if (call === 'PATCH collections') released = true;
      if (last === 'rpc/erase_media_events_for_actor' && call !== last) { seen.early = await carryOut('first'); await between?.(); }
      if (released && last === 'GET post_destination_references' && !seen.touched && !returned) seen.touched = await carryOut('last');
      // A read is repeated when it fails, and does no harm here. Everything else ends at once.
      if (returned && !call.startsWith('GET ') && call !== 'rpc/finish_account_deletion_attempt') throw new Error('the line has returned');
    });
    const sc = new Proxy(worker.client, { get(client, key) {
      if (key === 'from') return (table: string) => (returned ? over() : client.from(table));
      if (key !== 'rpc') return client[key];
      return async (name: string, args: unknown) => {
        if (returned && name !== 'finish_account_deletion_attempt') return over();
        const answer = await client.rpc(name, args); if (name !== 'account_deletion_checks_ready') return answer;
        seen.ready = await own(() => approvedRulingsReady(client, given)); return seen.ready ? answer : { data: false, error: null };
      };
    } });
    seen.outcome = await executeAccountDeletion(sc, s.user, s.opts);
    return seen as Required<typeof seen>;
  }
  /** What a finished deletion does to these rows without any ruling: some keys let go of the
   * person, and one takes the row. The conversations go on naming them, and somebody else's
   * link and document still lead to what is left of the post. */
  const withoutRulings = (s: Subject, was: Record<string, any>): Record<string, any> => ({ ...was, trip_notes: cleared(s, was.trip_notes, 'author_id'), event_updates: cleared(s, was.event_updates, 'author_id'), trips: cleared(s, was.trips, 'owner_id'), trip_members: without(s, was.trip_members) });
  const without = (s: Subject, rows: Row[]) => rows.filter(row => row.user_id !== s.user), shared = (s: Subject, rows: Row[], owner: string) => rows.filter(row => row.title === 'Together' || row[owner] !== s.user);
  const cleared = (s: Subject, rows: Row[], column: string, more: Row = {}) => rows.map(row => (row[column] === s.user ? { ...row, [column]: null, ...more } : row));
  const taken = (s: Subject, rows: Row[]) => rows.map(row => ({ ...row, allowed_user_ids: row.allowed_user_ids.filter((id: string) => id !== s.user), hidden_user_ids: row.hidden_user_ids.filter((id: string) => id !== s.user) }));
  const unlinked = (s: Subject, rows: Row[]) => rows.filter(row => !JSON.stringify(row).includes(s.thread));
  /** The rows of the answered tables that a deletion has changed by its end. */
  const carriedOut = (s: Subject, was: Record<string, any>): Record<string, any> => ({ map_telemetry_events: { [s.other]: 2 }, post_event_links: unlinked(s, was.post_event_links), place_living_cache: unlinked(s, was.place_living_cache), conversation_action_refs: cleared(s, was.conversation_action_refs, 'created_by'), stories: taken(s, was.stories),
    trip_notes: cleared(s, was.trip_notes, 'author_id', { title: null, content: '' }), trips: cleared(s, shared(s, was.trips, 'owner_id'), 'owner_id'), message_threads: cleared(s, shared(s, was.message_threads, 'created_by'), 'created_by') });
  async function start() {
    ids = {}; const s = await subject(), was = await left(s);
    assert.deepEqual([was.map_telemetry_events[s.user], ...['post_event_links', 'post_hides', 'place_living_cache', 'weather_cache', 'trips', 'message_threads', 'trip_members'].map(table => was[table].length)], [MANY, 2, 2, 2, 2, 3, 3, 4]);
    return { s, was };
  }

  async function refusedBeforeTheClaim(given: Rulings, why: string, s: Subject, was: Record<string, any>) {
    const pending = await receipt(s), { ready, outcome, touched } = await attempt(s, given);
    assert.deepEqual([ready, touched, outcome.ok, outcome.steps.map(({ step }) => step), outcome.deletionRequestId], [false, undefined, false, ['authorize_permanent_deletion'], undefined], why);
    assert.deepEqual(await receipt(s), pending, `${why}: not claimed`); assert.deepEqual(await left(s), was, why);
  }

  it('starts no deletion on a database without the migration, and the account can still be recovered', async () => {
    const { s, was } = await start(), named = (now: string, then: string) => db.exec(`ALTER FUNCTION public.${now}(jsonb) RENAME TO ${then}`);
    await named('account_table_rulings_ready', 'synthetic_absent');
    try { await refusedBeforeTheClaim(ANSWERED, 'the migration is missing', s, was); } finally { await named('synthetic_absent', 'account_table_rulings_ready'); }
    const recovered = await db.client.rpc('recover_deleted_account', { p_actor: s.user, p_user: s.user, p_generation: s.generation, p_reason: 'Synthetic change of mind' });
    assert.equal(recovered.data?.ok, true);
  });

  it('starts no deletion when the database, or the yes, has other steps, or another change is missing', async () => {
    const { s, was } = await start(), other = LIST.map(each => (each.table === 'trip_notes' ? proposal('trip_notes', 'answered', 'unname', { act: 'clear', column: 'author_id' }) : each));
    await refusedBeforeTheClaim({ proposals: other, approvals: [yes('answered', other)] }, 'the database has other steps for one of the tables', s, was);
    await refusedBeforeTheClaim({ proposals: other, approvals: ANSWERED.approvals }, 'the yes was to other steps', s, was);
    try {
      await installed(false); await refusedBeforeTheClaim(ANSWERED, 'a change that one table needs says that it is not installed', s, was);
      await db.exec('ALTER FUNCTION public.account_table_doors_ready() RENAME TO synthetic_absent'); await refusedBeforeTheClaim(ANSWERED, 'that change is missing', s, was);
    } finally { await db.exec('DROP FUNCTION IF EXISTS public.synthetic_absent()'); await installed(true); }
  });

  it('changes nothing without a yes, whatever the database could do', async () => {
    const { s, was } = await start(), { ready, early, touched, calls, outcome } = await attempt(s, { proposals: LIST, approvals: [] });
    assert.deepEqual([ready, early, touched, calls, outcome.ok, await identity(s)], [true, {}, {}, [], true, 0], 'the deletion finished, and none of the questions was asked');
    assert.deepEqual(await left(s), withoutRulings(s, was));
    assert.deepEqual((await apart.query('SELECT author_id FROM posts WHERE id=$1', [s.thread])).rows, [{ author_id: null }], 'the post stayed as a remainder that says no name, so its links are only found before');
  });

  it('carries out what was approved, and leaves the rest and everybody else alone', async () => {
    const { s, was } = await start(), late = () => db.exec(`INSERT INTO map_telemetry_events(viewer_id,event_name,map_session_id,client_ts) SELECT '${s.user}','map_opened','SYNTHETIC',now() FROM generate_series(1,3)`);
    const { ready, early, touched, calls, outcome } = await attempt(s, ANSWERED, late), now = await left(s);
    assert.deepEqual([ready, outcome.ok, outcome.warnings, await identity(s), (await receipt(s)).status], [true, true, [], 0, 'completed'], JSON.stringify(outcome.steps.filter(({ ok }) => !ok)));
    assert.deepEqual(early, { map_telemetry_events: MANY, post_event_links: 1, place_living_cache: 1 }, 'the link and the document go while the post still says whose it is');
    assert.deepEqual(Object.keys(touched), ['map_telemetry_events', 'post_event_links', 'place_living_cache', 'conversation_action_refs', 'stories', 'trip_notes', 'trip_members', 'message_threads', 'trips'], 'a trip after its conversation and its members');
    assert.deepEqual([touched.map_telemetry_events, touched.post_event_links, touched.place_living_cache, touched.conversation_action_refs, touched.trip_notes, touched.trip_members, touched.message_threads, touched.trips], [3, 0, 0, 1, 1, 2, 2, 2], 'three rows came in between');
    assert.ok(touched.stories! >= 1);
    const asked = calls.filter(call => call === 'rpc/apply_account_table_ruling').length;
    assert.ok(asked >= 14 && calls.length === asked + 2, `the events took more than two calls: ${calls.join()}`);
    assert.deepEqual(now, { ...withoutRulings(s, was), ...carriedOut(s, was) });
    // The tables beside them would have lost the same, and still name the person or have the post.
    assert.equal(now.map_telemetry_drops[s.user], 2); assert.match(JSON.stringify([now.post_hides, now.weather_cache]), new RegExp(`${s.thread}.*${s.thread}`)); assert.match(JSON.stringify([now.plan_geofences, now.memories, now.event_updates]), new RegExp(`${s.user}.*${s.user}`));
    assert.doesNotMatch(JSON.stringify(LIST.filter(({ group }) => group === 'answered').map(({ table }) => now[table])), new RegExp(`${s.user}|${s.thread}`));
  });

  /** Refuses every change of one table, in a way that nobody can know beforehand. */
  async function refusing(table: string, how: string, run: () => ReturnType<typeof attempt>) {
    await db.exec(`CREATE FUNCTION public.synthetic_refusal() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.created_at IS NOT NULL THEN RAISE EXCEPTION 'SYNTHETIC refusal of %', OLD; END IF; RETURN NEW; END $$;
      CREATE TRIGGER synthetic_refusal BEFORE ${how} ON public.${table} FOR EACH ROW EXECUTE FUNCTION public.synthetic_refusal()`);
    try { return await run(); } finally { await db.exec(`DROP TRIGGER synthetic_refusal ON public.${table}; DROP FUNCTION public.synthetic_refusal()`); }
  }

  it('stops before any content goes when a table of the first moment fails, and says that it began', async () => {
    const { s, was } = await start(), content = await h.content(s.user), first = await refusing('post_event_links', 'DELETE', () => attempt(s, ANSWERED));
    assert.match(first.error, new RegExp(`^${RULING_STOPPED}:post_event_links:.*synthetic_refusal`));
    assert.deepEqual([first.touched, first.outcome.ok, await identity(s), (await receipt(s)).status], [undefined, false, 1, 'failed'], 'the last moment was never reached');
    assert.deepEqual(await h.content(s.user), { ...content, events: 0 }, 'posts, stories, files and drafts are all there');
    assert.deepEqual(await left(s), { ...was, map_telemetry_events: { [s.other]: 2 } }, 'only the approved table before it was changed');
    const { request, report } = { request: (await receipt(s)).deletion_request_id, report: await readDeletionReconciliation(db.client, (await receipt(s)).deletion_request_id, s.generation) };
    assert.ok(report.kind === 'ok', request); assert.equal(report.report.evidence.erasureBegan, true, 'the report does not call it untouched');
    const second = await attempt(s, ANSWERED);
    assert.deepEqual([second.outcome.ok, second.early, await identity(s), h.authCount(s.user)], [true, { map_telemetry_events: 0, post_event_links: 1, place_living_cache: 1 }, 0, 1]);
    assert.deepEqual(await left(s), { ...withoutRulings(s, was), ...carriedOut(s, was) });
  });

  it('keeps the identity when a table of the last moment fails, and the next attempt does the rest', async () => {
    const { s, was } = await start(), first = await refusing('stories', 'UPDATE', () => attempt(s, ANSWERED));
    assert.match(first.error, new RegExp(`^${RULING_STOPPED}:stories:.*synthetic_refusal`));
    assert.deepEqual([first.outcome.ok, await identity(s), h.authCount(s.user), (await receipt(s)).status], [false, 1, 0, 'failed'], 'nobody was asked to remove the identity');
    const done = carriedOut(s, was);
    assert.deepEqual(await left(s), { ...was, map_telemetry_events: done.map_telemetry_events, post_event_links: done.post_event_links, place_living_cache: done.place_living_cache, conversation_action_refs: done.conversation_action_refs }, 'the tables before it are done, the ones after it were not begun');
    const second = await attempt(s, ANSWERED);
    assert.deepEqual([second.outcome.ok, await identity(s), h.authCount(s.user), (await receipt(s)).status], [true, 0, 1, 'completed']);
    assert.deepEqual([second.early, second.touched.conversation_action_refs, second.touched.trip_notes], [{ map_telemetry_events: 0, post_event_links: 0, place_living_cache: 0 }, 0, 1], 'nothing is counted twice');
    assert.deepEqual(await left(s), { ...withoutRulings(s, was), ...done });
  });
});
