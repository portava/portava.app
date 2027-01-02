/** What a real deletion leaves in each table, measured and not reasoned.
 *
 * For every column that can name a person: one made-up person, one made-up row that
 * names them there and somebody else everywhere else, a real executeAccountDeletion,
 * and then a look at that row. For every row that only hangs on something of theirs,
 * such as a note on their trip, the same with the row belonging to somebody else. At
 * the end the whole database is searched for the person: id, handle and address.
 *
 * Only the companies outside are fakes (accountDeletionInterruption.ts). The deletion,
 * the claim, the triggers and the foreign keys are the real ones.
 *
 * What it cannot show: a row that only a route writes in a certain way, an id inside
 * jsonb, and what a job removes later. Whoever sorts a table reads its writers. */
import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import { makeBridge, lit, type BridgeEngine } from '../db/postgrestSqlBridge.js';
import { _markPostgrestBackedForTest } from '../../lib/supabase.js';
import { executeAccountDeletion } from '../../services/accountDeletion/AccountDeletionService.js';
import { PERSON_COLUMN } from '../../lib/deletion/personColumns.js';
import { GENERAL_NAMES } from '../../lib/deletion/leftoverIds.js';
import type { Outcome } from '../../lib/deletion/tableFates.js';
import { interruptionHarness } from './accountDeletionInterruption.js';
import { CannotMake, isPerson, qualified, readSchema, rowMaker, type Hints, type Json, type Made, type Table, type Theirs } from './syntheticRows.js';

export interface Fate {
  table: string; column: string;
  /** own: the column names the person. attached: the row is somebody else's and hangs on a row of theirs. */
  link: 'own' | 'attached';
  /** For an attached row: the table that the column points at. */
  to?: string;
  outcome: Outcome;
  /** The refusal, or why no row could be made. */
  note?: string;
  /** What the deletion changed in a row that stayed, besides the column itself. */
  changed?: string[];
  /** Columns that still hold a text, a place or a document after the deletion. */
  holds?: string[];
  /** Where else the person's id, handle or address was found afterwards. */
  elsewhere?: string[];
}

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
/** Rows whose rules the search cannot meet by trying. */
export const HINTS: Hints = {
  event_trips_group_reviews: () => ({ scenario: { participants: ['x'] } }),
  notification_allowance_policies: () => ({ version: `v-${randomUUID()}`, windows: [{ hours: 24, limit: 1 }] }), notification_allowance_trials: () => ({ trial_key: `t-${randomUUID()}`, treatment_share: 0.5, target_assigned: 2, status: 'draft' }), notification_allowance_assignments: () => ({ arm: 'treatment' }), notification_allowance_units: () => ({ state: 'accepted', trial_key: null, arm: null, settled_at: '2026-12-24T10:00:00Z' }),
  roam_trip_links: given => { const booker = given.booker ?? given.people?.[0] ?? randomUUID(); return { booker, people: [...new Set([booker, ...(given.people ?? [])])] }; },
  rent_buddy_monthly_payouts: () => ({ period: '2026-11' }),
  layover_route_subjects: () => ({ route_ref: `layover-route:v1:${hash(randomUUID())}` }),
  media_dubbing_artifacts: () => { const id = randomUUID(); return { id, storage_path: `synthetic-dubbing/${id}.wav` }; },
  trip_nearby_epochs: () => ({ epoch_start: '2026-12-24T10:00:00Z', expires_at: '2026-12-24T10:01:00Z' }),
  map_telemetry_disabled_discards: () => ({ bucket_hour: '2026-12-24T10:00:00Z' }),
  roam_city_models: () => ({ payload: '{}', checksum: hash('{}'), starts_at: '2026-12-24T10:00:00Z', expires_at: '2026-12-25T10:00:00Z' }),
  sensing_published_aggregates: () => ({ distinct_contributors: 15, distinct_groups: 5, contribution_count: 15 }),
  intel_live_promoted_scopes: () => { const zone = randomUUID(); return { zone_id: zone, claim_type: 'crowd', scope_key: `${zone}|crowd` }; },
  memory_episodes: given => (given.merged_into_id ? { state: 'merged' } : {}),
  posts: given => (given.post_reference_id ? { id: given.post_reference_id } : {}),
  layover_discovery_consents: given => (given.ended_by_user_id ? { requester_user_id: given.ended_by_user_id, status: 'withdrawn', responded_at: null, ended_at: '2026-12-24T10:00:00Z' } : {}),
  // Nothing was sent to a vendor yet, so the deletion has nobody to ask.
  identity_verifications: () => ({ provider: 'stripe', provider_session_id: null, provider_verification_ref: null }),
  // A draft that nobody sent to the outside service, with its file where drafts are stored.
  media_generation_jobs: given => { const id = randomUUID(), owner = given.owner_user_id ?? randomUUID(); return { id, owner_user_id: owner, storage_path: `${owner}/${id}/output.webp` }; },
  // Their own file, in the place where an upload puts it.
  media_assets: given => { const owner = given.owner_user_id ?? given.uploader_user_id ?? randomUUID(); return { owner_user_id: owner, uploader_user_id: owner, storage_bucket: 'post-media', storage_path: `${owner}/${randomUUID()}.jpg`, media_type: 'image', mime_type: 'image/jpeg', size_bytes: 100, width: 10, height: 10, moderation_status: 'approved', processing_status: 'ready' }; },
};
/** Nobody outside this computer is ever asked, whatever a row says. */
const outside = globalThis.fetch, LOOPBACK = ['127.0.0.1', 'localhost', '[::1]'];
const stayHere = (async (input: any, init?: any) => {
  const host = new URL(typeof input === 'string' ? input : input.url ?? input).hostname;
  if (!LOOPBACK.includes(host)) throw new Error(`The measurement asks nobody outside: ${host}`);
  return outside(input, init);
}) as typeof fetch;

/** A database, the real client on it, and an administrator who may delete. */
export async function openFates(url: string) {
  if (!LOOPBACK.includes(new URL(url).hostname)) throw new Error('Fates are measured on a local database only');
  globalThis.fetch = stayHere;
  const db = new pg.Pool({ connectionString: url, max: 24, application_name: 'table-fates' });
  db.on('error', () => {});
  const last = (result: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(result) ? result.at(-1)! : result);
  const engine: BridgeEngine = {
    query: async sql => last(await db.query(sql)).rows,
    async request(statements, role, claims) {
      const client = await db.connect();
      try {
        await client.query(`BEGIN; SET LOCAL ROLE ${role}; SET LOCAL TIME ZONE 'UTC'; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
        let result: pg.QueryResult | undefined;
        for (const statement of statements) result = last(await client.query(statement));
        await client.query('COMMIT');
        const value = result?.rows[0] ? Object.values(result.rows[0])[0] : null;
        return typeof value === 'string' ? value : JSON.stringify(value ?? null);
      } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; } finally { client.release(); }
    },
  };
  const { client } = makeBridge(engine, { url: 'http://table-fates.invalid', tokens: () => ({}) });
  _markPostgrestBackedForTest(client);
  const schema = await readSchema(db), maker = rowMaker(db, schema, HINTS), admin = await maker.person('operator');
  await db.query(`UPDATE public.profiles SET role='admin' WHERE id=$1`, [admin]);
  const harness = interruptionHarness({ client, query: engine.query, exec: async (sql: string) => { await db.query(sql); } } as any, admin);
  return { db, schema, client, harness, admin, ...maker, close: async () => { globalThis.fetch = outside; await db.end(); } };
}
type World = Awaited<ReturnType<typeof openFates>>;

/** Deletes the account for good, the way an administrator does. Null when it is gone, otherwise what refused. */
export async function deleteForGood(world: World, user: string): Promise<string | null> {
  const { data, error } = await world.client.rpc('request_recoverable_account_deletion', { p_user: user });
  if (error || data?.ok !== true) return `request: ${JSON.stringify(error ?? data)}`;
  // They asked an hour ago: a deletion may refuse to start right after the request.
  await world.db.query("UPDATE public.user_deletion_requests SET requested_at=requested_at-interval '1 hour' WHERE user_id=$1", [user]);
  const outcome = await executeAccountDeletion(world.harness.worker(user).client, user, { actorId: world.admin, generation: String(data.generation), reason: 'Synthetic measurement' });
  const present = (await world.db.query('SELECT 1 FROM auth.users WHERE id=$1 UNION ALL SELECT 1 FROM public.profiles WHERE id=$1', [user])).rowCount;
  if (outcome.ok && !present) return null;
  const failed = outcome.steps.filter(step => !step.ok).map(step => `${step.step}: ${step.error}`);
  return failed.join(' | ').replaceAll(user, '<person>') || 'the identity is still there';
}

const SCALAR = /^(?:uuid|text|character varying.*|character\(36\))$/;
export interface PersonLink { table: string; column: string; type: string; key: string | null }
/** Every column that can hold the id of a person: by its foreign key, by a key to a column that holds one, or by its name. */
export function personLinks(schema: Map<string, Table>): PersonLink[] {
  const found = new Map<string, PersonLink>(), general = new Set(GENERAL_NAMES.flatMap(({ table, columns }) => columns.map(column => `public.${table}.${column}`)));
  const add = (table: Table, column: string, key: string | null) => { const type = table.columns.get(column)?.type; if (type && !found.has(`${table.name}.${column}`)) { found.set(`${table.name}.${column}`, { table: table.name, column, type, key }); return true; } return false; };
  const tables = [...schema.values()].filter(({ name }) => name.startsWith('public.') && !isPerson(name));
  for (let more = true; more;) {
    more = false;
    for (const table of tables) for (const key of table.keys) key.columns.forEach((column, at) => {
      if (isPerson(key.table) || found.has(`${key.table}.${key.refers[at]}`)) more = add(table, column, key.onDelete) || more;
    });
  }
  for (const table of tables) for (const column of table.columns.values()) {
    if (table.keys.some(key => key.columns.includes(column.name))) continue;
    const id = column.type === 'uuid' || column.type === 'uuid[]' || isTextId(column.name, column.type);
    if (id && PERSON_COLUMN.test(column.name) || general.has(`${table.name}.${column.name}`)) add(table, column.name, null);
  }
  return [...found.values()].sort((a, b) => a.table.localeCompare(b.table) || a.column.localeCompare(b.column));
}
const isTextId = (name: string, type: string) => /^(?:text|character varying)/.test(type) && /_(?:ids?|key)$/.test(name);

/** The first person is somebody else, so that a list is not only this person's. */
const valueFor = (type: string, user: string) => (/\[\]$/.test(type) ? [user] : user);
const CONTENT = /^(?:text|jsonb?|bytea|character|geography|geometry|double|numeric|inet)/;

/** The row as it is now, or null. It is asked for the way it was given back, because a time is written differently in JSON and in a text. */
async function look(world: World, { table, row }: Made): Promise<Json | null> {
  const info = world.schema.get(table)!, at = info.primary.length > 0 ? info.primary : [...info.columns.keys()].filter(column => row[column] !== null && !/^(?:json|geo|double|numeric)/.test(info.columns.get(column)!.type));
  const { rows } = await world.db.query(`SELECT to_jsonb(t) AS row FROM ${qualified(table)} t WHERE to_jsonb(t) @> $1::jsonb`, [JSON.stringify(Object.fromEntries(at.map(column => [column, row[column]])))]);
  return rows[0]?.row ?? null;
}
const names = (value: unknown, user: string) => JSON.stringify(value ?? null).includes(user);
const filled = (value: unknown) => value !== null && value !== undefined && value !== '' && JSON.stringify(value) !== '{}' && JSON.stringify(value) !== '[]';

/** Deletes the person, then says what became of the row. */
async function follow(world: World, user: string, made: Made, link: Omit<Fate, 'outcome'>): Promise<Fate> {
  for (const value of Object.values(made.row)) if (typeof value === 'string' && value.startsWith(`${user}/`)) world.harness.objects.add(`${made.row.storage_bucket ?? 'post-media'}/${value}`);
  // A row that cannot be found before the deletion would look as if the deletion had taken it.
  if (!await look(world, made)) throw new CannotMake(made.table, 'not_found_again before the deletion');
  const refused = await deleteForGood(world, user);
  if (refused) return { ...link, outcome: 'held', note: refused };
  const after = await look(world, made);
  if (!after) return { ...link, outcome: 'gone' };
  const info = world.schema.get(made.table)!, keyed = new Set(info.keys.flatMap(key => key.columns));
  const changed = Object.keys(after).filter(column => column !== link.column && JSON.stringify(after[column]) !== JSON.stringify(made.row[column]));
  const holds = [...info.columns.values()].filter(column => CONTENT.test(column.type) && !column.values && !keyed.has(column.name) && filled(after[column.name])).map(column => column.name);
  const still = link.link === 'own' ? names(after[link.column], user) : after[link.column] !== null;
  return { ...link, outcome: !still ? 'unnamed' : link.link === 'own' ? 'left' : 'untouched', ...(changed.length && { changed }), ...(holds.length && { holds }) };
}

export interface Measured { fates: Fate[]; people: Map<string, { fate: Fate; user: string }> }
/** Measures every link that `wanted` accepts, several deletions at a time. */
export async function measureFates(world: World, { wanted = () => true, attached = true, workers = 6, progress = () => {} }: {
  wanted?: (table: string) => boolean; attached?: boolean; workers?: number; progress?: (done: number, of: number) => void } = {}): Promise<Measured> {
  const fates: Fate[] = [], people: Measured['people'] = new Map();
  /** How to make a row of this table that goes with the account, and one that stays behind: needed for what hangs on it. */
  type Recipe = (user: string) => Promise<Made>;
  const goes = new Map<string, Recipe>(), stays = new Map<string, Recipe>();
  const run = async (cases: Array<{ link: Omit<Fate, 'outcome'>; make: (user: string) => Promise<Made> }>) => {
    const queue = [...cases]; let done = 0;
    await Promise.all(Array.from({ length: workers }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const { link, make } = next, user = await world.person('leaver');
        let fate: Fate;
        try { const made = await make(user); fate = await follow(world, user, made, link); }
        catch (error) { fate = { ...link, outcome: 'not made', note: (error instanceof CannotMake ? error.message : String((error as Error)?.stack ?? error)).slice(0, 600) }; }
        people.set(user, { fate, user }); fates.push(fate); progress(++done, cases.length);
        const known = fate.outcome === 'gone' ? goes : ['unnamed', 'left', 'untouched'].includes(fate.outcome) ? stays : null;
        if (known && !known.has(link.table)) known.set(link.table, make);
      }
    }));
  };
  const own = personLinks(world.schema).filter(({ table }) => wanted(table) || attached);
  const makeOwn = ({ table, column, type }: PersonLink) => (user: string) => world.make(table, { [column]: valueFor(type, user) });
  await run(own.map(link => ({ link: { table: link.table, column: link.column, link: 'own' as const }, make: makeOwn(link) })));
  // What hangs on a row that goes, and then what hangs on that. Rows that hang on one that
  // stays are only measured where nothing else says anything about their table.
  const seen = new Set<string>();
  for (const recipes of attached ? [goes, stays] : []) for (let level = 0; level < 8; level++) {
    const cases: Parameters<typeof run>[0] = [], measured = new Set(fates.map(({ table }) => table));
    for (const table of world.schema.values()) for (const key of table.keys) {
      const recipe = recipes.get(key.table), id = `${table.name}.${key.name}`;
      if (!table.name.startsWith('public.') || isPerson(key.table) || !recipe || seen.has(id) || recipes === stays && measured.has(table.name)) continue;
      seen.add(id);
      cases.push({ link: { table: table.name, column: key.columns[0]!, link: 'attached', to: key.table }, make: async user => {
        const parent = await recipe(user);
        return world.make(table.name, Object.fromEntries(key.columns.map((name, at) => [name, parent.row[key.refers[at]!]])));
      } });
    }
    if (cases.length === 0) break;
    await run(cases);
  }
  return { fates, people };
}

/** One person with a row in every table that does not hold a deletion, and their rows hang on
 * each other where they can: their note on their trip, their review of their event. A row
 * alone can go where two that belong together refuse. Says what refused, and what stayed. */
export async function measureTogether(world: World, fates: readonly Fate[]): Promise<{ refused: string | null; rows: number; without: string[]; differs: string[] }> {
  // Where a row like that holds the deletion, it hangs on somebody else's: the hold is measured already.
  // Nothing hangs on a booking or an offer of theirs: a review or a payment there is always between
  // its two people, and one between strangers would refuse for a reason that cannot happen.
  const theirs: Theirs = { rows: new Map(), except: new Set(fates.filter(fate => fate.link === 'attached' && (fate.outcome === 'held' || /^public\.(?:rent_buddy|rab)_/.test(fate.to!))).map(fate => `${fate.table}>${fate.to}`)) };
  const user = await world.person('leaver'), made: Array<{ fate: Fate; row: Made }> = [], without: string[] = [];
  const types = new Map(personLinks(world.schema).map(link => [`${link.table}.${link.column}`, link.type]));
  // What a row needs comes before the row, so that it can hang on it.
  const depth = (name: string, above: string[] = []): number => (above.includes(name) ? 0 : 1 + Math.max(0, ...world.schema.get(name)!.keys.filter(key => !isPerson(key.table)).map(key => depth(key.table, [...above, name]))));
  const own = fates.filter(fate => fate.link === 'own' && ['gone', 'unnamed', 'left'].includes(fate.outcome)).map(fate => ({ fate, at: depth(fate.table) })).sort((a, b) => a.at - b.at || a.fate.table.localeCompare(b.fate.table) || a.fate.column.localeCompare(b.fate.column));
  for (const { fate } of own) {
    try {
      const row = await world.make(fate.table, { [fate.column]: valueFor(types.get(`${fate.table}.${fate.column}`)!, user) }, [], theirs);
      if (!await look(world, row)) throw new CannotMake(fate.table, 'not_found_again before the deletion');
      made.push({ fate, row }); if (fate.outcome === 'gone' && !theirs.rows.has(fate.table)) theirs.rows.set(fate.table, row.row);
      for (const value of Object.values(row.row)) if (typeof value === 'string' && value.startsWith(`${user}/`)) world.harness.objects.add(`${row.row.storage_bucket ?? 'post-media'}/${value}`);
    } catch (error) { without.push(`${fate.table}.${fate.column}: ${(error as Error).message.slice(0, 200)}`); }
  }
  const refused = await deleteForGood(world, user), differs: string[] = [];
  if (!refused) for (const { fate, row } of made) {
    const after = await look(world, row), now: Outcome = !after ? 'gone' : names(after[fate.column], user) ? 'left' : 'unnamed';
    if (now !== fate.outcome) differs.push(`${fate.table}.${fate.column}: alone ${fate.outcome}, together ${now}`);
  }
  return { refused, rows: made.length, without, differs };
}

/** Searches every table of every schema for the people who are gone. Rows that are known
 * to name one are the control: a search that misses one of them proves nothing, and fails. */
export async function searchEverywhere(world: World, people: Measured['people']): Promise<void> {
  const missed = new Map([...people].filter(([, { fate }]) => fate.outcome === 'left'));
  const { rows: tables } = await world.db.query(`SELECT n.nspname AS schema, r.relname AS name FROM pg_class r JOIN pg_namespace n ON n.oid=r.relnamespace WHERE r.relkind IN ('r','p') AND n.nspname NOT LIKE 'pg\\_%' AND n.nspname<>'information_schema' ORDER BY 1,2`);
  const gone = new Map([...people].filter(([, { fate }]) => fate.outcome !== 'held' && fate.outcome !== 'not made'));
  const ID = /[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}/gi, short = new Map([...gone.keys()].map(user => [user.slice(0, 8), user]));
  for (const { schema, name } of tables) {
    const { rows } = await world.db.query(`SELECT to_jsonb(t) AS row FROM "${schema}"."${name}" t`);
    for (const { row } of rows) for (const [column, value] of Object.entries(row)) {
      const text = JSON.stringify(value); if (text.length < 12) continue;
      const found = new Set([...text.matchAll(ID)].map(match => match[0].replace(/-/g, '').toLowerCase()).map(id => [...[id.slice(0, 8)]].map(part => short.get(part)).find(user => user?.replace(/-/g, '') === id)).filter(Boolean) as string[]);
      for (const match of text.matchAll(/leaver_\d+_([0-9a-f]{8})/g)) { const user = short.get(match[1]!); if (user) found.add(user); }
      for (const user of found) {
        const { fate } = gone.get(user)!, place = `${schema === 'public' ? '' : `${schema}.`}${name}.${column}`;
        if (place === `${fate.table.replace(/^public\./, '')}.${fate.column}`) { missed.delete(user); continue; }
        (fate.elsewhere ??= []).includes(place) || fate.elsewhere!.push(place);
      }
    }
  }
  if (missed.size > 0) throw new Error(`The search did not find ${missed.size} people who are known to be there, such as in ${[...missed.values()][0]!.fate.table}.${[...missed.values()][0]!.fate.column}`);
}
