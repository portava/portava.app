/** What a deletion leaves in each table, against the file that says so.
 *
 * lib/deletion/tableFates.snapshot.json is the evidence under the proposals for the
 * owner: which rows go by themselves, which stay without the person, which still name
 * them. A migration can change that without a word: a new table, a key that lets go
 * instead of taking the row along. This suite notices.
 *
 * Every table is measured, but in one deletion: one person with a row for every column
 * that can name somebody. A few rows are measured alone as well, because a row that
 * hangs on another one of theirs goes with it. helpers/tableFatesSnapshot.ts measures
 * all of them alone, and writes the file.
 *
 * Two differences between databases are known by name (helpers/tableFatesOtherDesigns.ts):
 * the person in a sensing session, which only one of two settings has, and the design of
 * a stamp. The suite looks which of them is there, and any other difference fails. */
import { after, before, describe, it } from 'node:test';
import '../helpers/withoutRulings.js'; // the deletion as it is without what the owner decided for single tables
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LOCAL_DB_URL, HAVE_DB } from './localDb.ts';
import { deleteForGood, measureFates, measureTogether, openFates, personLinks, searchEverywhere, type Fate } from '../helpers/tableFates.js';
import { databaseCopy, KEYS_CHECK_PATH, known, linkOf, syntheticSettings } from '../helpers/tableFatesSnapshot.js';
import { columnsThatDiffer, fatesHere, ISSUER, keysThatDiffer, otherDesigns, STYLES, type Db, type OtherDesigns } from '../helpers/tableFatesOtherDesigns.js';
import { readFates, type KnownFate } from '../../lib/deletion/tableFates.js';

const REMEASURE = 'Run src/test/helpers/tableFatesSnapshot.ts, read what changed, and give the table a proposal';
/** Rows that lose the person only when another row of theirs is there, with the reason. */
const TOGETHER: Record<string, string> = {
  'public.payment_transactions.subject_id: alone left, together unnamed': 'the payment ledger takes a profile id out of its texts once the payment party of that person loses its link (3823)',
};
/** The design of a stamp as 4463 makes it, for a database without it. */
const MAKE_STYLES = 'CREATE TABLE IF NOT EXISTS public.passport_stamp_styles(user_stamp_id uuid PRIMARY KEY REFERENCES public.user_stamps(id) ON DELETE CASCADE, style jsonb, revision integer NOT NULL)';
/** The receipt of the deletion itself. Its rows exist only while one runs. */
const OWN_RECEIPT = 'user_deletion_requests.execution_subject_id';

describe('what a deletion leaves in each table', { skip: HAVE_DB ? false : 'LOCAL_DB_URL is not set', concurrency: 1 }, () => {
  const written = readFates();
  let copy: Awaited<ReturnType<typeof databaseCopy>>, world: Awaited<ReturnType<typeof openFates>>, designs: OtherDesigns, file: KnownFate[], own: Map<string, KnownFate>;
  before(async () => {
    syntheticSettings(); copy = await databaseCopy(LOCAL_DB_URL, 'table_fates'); world = await openFates(copy.url);
    designs = await otherDesigns(world.db); file = fatesHere(written, designs); own = new Map(file.filter(({ link }) => link === 'own').map(fate => [linkOf(fate), fate]));
  });
  after(async () => { try { await world?.close(); } finally { await copy?.drop(); } });

  /** Each of these rows alone, with a person of its own. */
  const alone = async (...columns: string[]) => {
    const wanted = new Set(columns), tables = new Set(columns.map(column => `public.${column.split('.')[0]}`));
    const measured = await measureFates(world, { wanted: table => tables.has(table), attached: false, workers: 4 });
    await searchEverywhere(world, measured.people);
    return new Map(measured.fates.map(known).filter(fate => wanted.has(linkOf(fate))).map(fate => [linkOf(fate), fate.outcome]));
  };

  /** Looks at the copy as it would be after this change, and takes the change back. */
  const changedBy = async <T>(sql: string, look: (db: Db) => Promise<T>): Promise<T> => {
    const client = await world.db.connect();
    try { await client.query('BEGIN'); await client.query(sql); return await look(client); } finally { await client.query('ROLLBACK').catch(() => {}); client.release(); }
  };

  it('every column that can name a person was measured', async () => {
    const { live, more, gone } = await columnsThatDiffer(world.db, written);
    assert.ok(live.length > 700, `only ${live.length} columns were found, so the search has lost its subject`);
    assert.deepEqual(more, [], `new columns that can name a person. ${REMEASURE}`);
    assert.deepEqual(gone, [], `columns of the file that are gone. ${REMEASURE}`);
    assert.deepEqual([...own.values()].filter(({ outcome }) => outcome === 'not made').map(linkOf), [OWN_RECEIPT], 'a column that was never measured proves nothing');
    assert.deepEqual(written.filter(({ link }) => link === 'own').map(linkOf).filter(column => !live.includes(column)), designs.withoutIssuer ? [ISSUER] : [], 'only the one known column may be missing');
  });

  it('one person with a row for every column: the deletion finishes, and leaves nothing more than the file says', { timeout: 300_000 }, async () => {
    const fates: Fate[] = file.map(({ why, ...fate }) => ({ ...fate, table: `public.${fate.table}`, ...(fate.to && { to: `public.${fate.to}` }) }));
    const { refused, rows, without, differs } = await measureTogether(world, fates);
    assert.equal(refused, null, 'rows that go one by one must also go together');
    // A row that hangs on something of theirs goes with it. Any other difference is a change.
    assert.deepEqual(differs.filter(line => !line.endsWith('together gone')), Object.keys(TOGETHER), REMEASURE);
    assert.ok(rows > 700, `only ${rows} rows were made`);
    // Two rows of one person cannot always share what they hang on, such as the one payment of a booking. Those are measured alone.
    const missing = without.map(line => line.split(': ')[0]!.replace(/^public\./, '')), one = await alone(...missing);
    assert.deepEqual(missing.filter(column => one.get(column) !== own.get(column)!.outcome), [], REMEASURE);
  });

  it('a row alone does what the file says, and the search finds what is left', async () => {
    const samples = ['blocks.blocker_id', 'blocks.blocked_id', 'trips.owner_id', 'trip_notes.author_id', 'trip_members.user_id', 'reports.reporter_id', 'reports.target_id',
      'message_threads.created_by', 'friend_requests.recipient_id', 'rent_buddy_bookings.traveler_id', 'memories.allowed_user_ids', 'creator_attributions.beneficiary_user_id'];
    const measured = await alone(...samples);
    assert.deepEqual(samples.map(column => [column, measured.get(column)]), samples.map(column => [column, own.get(column)?.outcome]));
    assert.deepEqual([...new Set(measured.values())].sort(), ['gone', 'held', 'left', 'unnamed'], 'the sample holds every kind of answer');
  });

  it('a key that takes the row along, or lets go of it, is noticed', async () => {
    const swap = (rule: string) => world.db.query(`ALTER TABLE public.blocks DROP CONSTRAINT blocks_blocked_id_fkey;
      ALTER TABLE public.blocks ALTER COLUMN blocked_id DROP NOT NULL; ALTER TABLE public.blocks ADD CONSTRAINT blocks_blocked_id_fkey FOREIGN KEY (blocked_id) REFERENCES auth.users(id) ON DELETE ${rule}`);
    assert.equal(own.get('blocks.blocked_id')!.outcome, 'gone');
    await swap('SET NULL');
    try { assert.equal((await alone('blocks.blocked_id')).get('blocks.blocked_id'), 'unnamed'); } finally { await swap('CASCADE'); }
    assert.equal((await alone('blocks.blocked_id')).get('blocks.blocked_id'), 'gone');
  });

  it('the question for another database is the one of today, and answers with every key that differs', async () => {
    interface Answer { same: number; different: string[]; missing: string[]; new: string[]; absent_tables: number }
    const ask = async (): Promise<Answer> => {
      const answers = await world.db.query(readFileSync(KEYS_CHECK_PATH, 'utf8')) as unknown as Array<{ rows: Array<{ jsonb_pretty?: string }> }>;
      return JSON.parse(answers.find(({ rows }) => rows[0]?.jsonb_pretty)!.rows[0]!.jsonb_pretty!);
    };
    assert.deepEqual(await keysThatDiffer(world.db), [], REMEASURE);
    // The question itself is not softened: it names the key of a sensing session where that is not there.
    const missing = designs.withoutIssuer ? [`${ISSUER} -> profiles: measured c`] : [];
    const today = await ask(); assert.ok(today.same > 800); assert.deepEqual([today.different, today.missing, today.new, today.absent_tables], [[], missing, [], 0]);
    await world.db.query(`ALTER TABLE public.trip_notes DROP CONSTRAINT trip_notes_author_id_fkey; ALTER TABLE public.trip_notes ADD CONSTRAINT trip_notes_author_id_fkey FOREIGN KEY (author_id) REFERENCES public.profiles(id) ON DELETE CASCADE;
      ALTER TABLE public.trip_members DROP CONSTRAINT trip_members_user_id_fkey; ALTER TABLE public.reports ADD CONSTRAINT zz_target FOREIGN KEY (target_id) REFERENCES public.profiles(id) NOT VALID`);
    try {
      const changed = await ask(); assert.equal(changed.same, today.same - 2);
      assert.deepEqual([changed.different, changed.missing.sort(), changed.new], [['trip_notes.author_id -> profiles: measured n, here c'], [...missing, 'trip_members.user_id -> profiles: measured c'], ['reports.target_id -> profiles: a']]);
    } finally {
      await world.db.query(`ALTER TABLE public.trip_notes DROP CONSTRAINT trip_notes_author_id_fkey; ALTER TABLE public.trip_notes ADD CONSTRAINT trip_notes_author_id_fkey FOREIGN KEY (author_id) REFERENCES public.profiles(id) ON DELETE SET NULL;
        ALTER TABLE public.trip_members ADD CONSTRAINT trip_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE; ALTER TABLE public.reports DROP CONSTRAINT zz_target`);
    }
    assert.deepEqual(await ask(), today);
  });

  it('a new column with the id of a person is noticed', async () => {
    await world.db.query('CREATE TABLE public.zz_new_table(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL, note text)');
    const again = await openFates(copy.url);
    try { assert.ok(personLinks(again.schema).some(({ table, column }) => table === 'public.zz_new_table' && column === 'owner_id')); }
    finally { await again.close(); await world.db.query('DROP TABLE public.zz_new_table'); }
  });

  it('the design of a stamp goes with the stamp, words and all, and somebody else keeps theirs', async () => {
    if (!designs.styles) await world.db.query(MAKE_STYLES);
    try {
      const own = async (label: string, words: string) => {
        const user = await world.person(label), stamp = (await world.make('public.user_stamps', { user_id: user })).row.id as string;
        const style = { light: 'night', activity: 'boat', district: `${words} quay`, inscription: `for ${words}` };
        await world.db.query('INSERT INTO public.passport_stamp_styles(user_stamp_id,style,revision) VALUES($1,$2,1)', [stamp, style]);
        return { user, stamp, words };
      };
      const rowsOf = async ({ stamp }: { stamp: string }) => (await world.db.query(`SELECT (SELECT to_jsonb(s) FROM public.user_stamps s WHERE s.id=$1) AS stamp, (SELECT to_jsonb(d) FROM public.passport_stamp_styles d WHERE d.user_stamp_id=$1) AS style`, [stamp])).rows[0];
      const { rows: tables } = await world.db.query(`SELECT quote_ident(n.nspname)||'.'||quote_ident(r.relname) AS name FROM pg_class r JOIN pg_namespace n ON n.oid=r.relnamespace WHERE r.relkind='r' AND n.nspname NOT LIKE 'pg\\_%' AND n.nspname<>'information_schema' ORDER BY 1`);
      const holding = async (words: string) => { const found: string[] = []; for (const { name } of tables) if ((await world.db.query(`SELECT 1 FROM ${name} t WHERE to_jsonb(t)::text LIKE $1 LIMIT 1`, [`%${words}%`])).rowCount) found.push(name); return found; };
      const leaver = await own('leaver', 'zqleaver'), other = await own('kept', 'zqother'), before = await rowsOf(other);
      assert.ok((await rowsOf(leaver)).style, 'the design is there before'); assert.ok(before.stamp && before.style);
      assert.deepEqual(await holding(leaver.words), ['public.passport_stamp_styles'], 'the search finds the words while they are there');
      assert.equal(await deleteForGood(world, leaver.user), null);
      const { stamp, style } = await rowsOf(leaver);
      assert.deepEqual({ stamp, style }, { stamp: null, style: null }, `${linkOf(STYLES)} is ${STYLES.outcome}`);
      assert.deepEqual(await holding(leaver.words), [], 'the words are nowhere');
      assert.deepEqual(await rowsOf(other), before, 'somebody else keeps theirs, unchanged');
    } finally { if (!designs.styles) await world.db.query('DROP TABLE public.passport_stamp_styles'); }
  });

  it('only the two known differences are accepted, each exactly as it is known', async () => {
    const keys = (sql: string) => changedBy(sql, keysThatDiffer), gone = (sql: string) => changedBy(sql, async db => (await columnsThatDiffer(db, written)).gone);
    const withoutColumn = 'ALTER TABLE public.sensing_contribution_sessions DROP COLUMN IF EXISTS issued_to_profile_id CASCADE';
    const rule = (does: string) => `${MAKE_STYLES}; ALTER TABLE public.passport_stamp_styles DROP CONSTRAINT passport_stamp_styles_user_stamp_id_fkey;
      ALTER TABLE public.passport_stamp_styles ADD CONSTRAINT passport_stamp_styles_user_stamp_id_fkey FOREIGN KEY (user_stamp_id) REFERENCES public.user_stamps(id) ${does}`;
    const NEVER_APPLIED = `${withoutColumn}; DROP FUNCTION IF EXISTS public.revoke_sensing_sessions_for_profile(uuid,timestamptz)`, wanted = "-('passport_stamp_styles','user_stamp_id','user_stamps','c')";
    // Accepted: each of them, on any database.
    assert.deepEqual([await keys(rule('ON DELETE CASCADE')), await keys(NEVER_APPLIED), await gone(NEVER_APPLIED)], [[], [], []]);
    // A design that would stay without its stamp, or refuse the deletion, or hang on nothing.
    for (const [does, letter] of [['ON DELETE SET NULL', 'n'], ['ON DELETE NO ACTION', 'a'], ['ON DELETE RESTRICT', 'r']] as const)
      assert.deepEqual(await keys(rule(does)), [`+('passport_stamp_styles','user_stamp_id','user_stamps','${letter}')`, wanted], does);
    assert.deepEqual(await keys(`${MAKE_STYLES}; ALTER TABLE public.passport_stamp_styles DROP CONSTRAINT passport_stamp_styles_user_stamp_id_fkey`), [wanted]);
    // A table nobody knows that goes with a stamp or with a design, and names no person itself.
    assert.deepEqual(await keys('CREATE TABLE public.zz_unknown(id uuid PRIMARY KEY, stamp uuid REFERENCES public.user_stamps(id) ON DELETE CASCADE, note text)'), ["+('zz_unknown','stamp','user_stamps','c')"]);
    assert.deepEqual(await keys(`${MAKE_STYLES}; CREATE TABLE public.zz_unknown(id uuid PRIMARY KEY, style uuid REFERENCES public.passport_stamp_styles(user_stamp_id) ON DELETE CASCADE, note text)`), ["+('zz_unknown','style','passport_stamp_styles','c')"]);
    // Another column that is missing, and the known one where the rest of 2481 is there: somebody took it away.
    const other = 'ALTER TABLE public.trip_notes DROP COLUMN author_id CASCADE';
    assert.deepEqual([await gone(other), await keys(other)], [['trip_notes.author_id'], ["-('trip_notes','author_id','profiles','n')"]]);
    const half = `${withoutColumn}; CREATE OR REPLACE FUNCTION public.revoke_sensing_sessions_for_profile(p_profile_id uuid, p_now timestamptz) RETURNS bigint LANGUAGE sql AS 'SELECT 0::bigint'`;
    assert.deepEqual([await gone(half), await keys(half)], [[ISSUER], ["-('sensing_contribution_sessions','issued_to_profile_id','profiles','c')"]]);
    assert.deepEqual(await keysThatDiffer(world.db), [], 'every change was taken back');
  });

  it('nothing is measured while deletion is switched off', async () => {
    const user = await world.person('kept'), before = process.env.ACCOUNT_DELETION_ENABLED;
    delete process.env.ACCOUNT_DELETION_ENABLED;
    try { assert.match(String(await deleteForGood(world, user)), /authorize_permanent_deletion/); } finally { process.env.ACCOUNT_DELETION_ENABLED = before; }
    assert.equal((await world.db.query('SELECT 1 FROM public.profiles WHERE id=$1', [user])).rowCount, 1);
  });
});
