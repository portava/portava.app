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
 * all of them alone, and writes the file. */
import { after, before, describe, it } from 'node:test';
import '../helpers/withoutRulings.js'; // the deletion as it is without what the owner decided for single tables
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LOCAL_DB_URL, HAVE_DB } from './localDb.ts';
import { deleteForGood, measureFates, measureTogether, openFates, personLinks, searchEverywhere, type Fate } from '../helpers/tableFates.js';
import { databaseCopy, KEYS_CHECK_PATH, keysCheck, known, linkOf, syntheticSettings } from '../helpers/tableFatesSnapshot.js';
import { readFates } from '../../lib/deletion/tableFates.js';

const REMEASURE = 'Run src/test/helpers/tableFatesSnapshot.ts, read what changed, and give the table a proposal';
/** Rows that lose the person only when another row of theirs is there, with the reason. */
const TOGETHER: Record<string, string> = {
  'public.payment_transactions.subject_id: alone left, together unnamed': 'the payment ledger takes a profile id out of its texts once the payment party of that person loses its link (3823)',
};
/** The receipt of the deletion itself. Its rows exist only while one runs. */
const OWN_RECEIPT = 'user_deletion_requests.execution_subject_id';

describe('what a deletion leaves in each table', { skip: HAVE_DB ? false : 'LOCAL_DB_URL is not set', concurrency: 1 }, () => {
  const file = readFates(), own = new Map(file.filter(({ link }) => link === 'own').map(fate => [linkOf(fate), fate]));
  let copy: Awaited<ReturnType<typeof databaseCopy>>, world: Awaited<ReturnType<typeof openFates>>;
  before(async () => { syntheticSettings(); copy = await databaseCopy(LOCAL_DB_URL, 'table_fates'); world = await openFates(copy.url); });
  after(async () => { try { await world?.close(); } finally { await copy?.drop(); } });

  /** Each of these rows alone, with a person of its own. */
  const alone = async (...columns: string[]) => {
    const wanted = new Set(columns), tables = new Set(columns.map(column => `public.${column.split('.')[0]}`));
    const measured = await measureFates(world, { wanted: table => tables.has(table), attached: false, workers: 4 });
    await searchEverywhere(world, measured.people);
    return new Map(measured.fates.map(known).filter(fate => wanted.has(linkOf(fate))).map(fate => [linkOf(fate), fate.outcome]));
  };

  it('every column that can name a person was measured', () => {
    const live = personLinks(world.schema).map(({ table, column }) => `${table.replace(/^public\./, '')}.${column}`);
    assert.ok(live.length > 700, `only ${live.length} columns were found, so the search has lost its subject`);
    assert.deepEqual(live.filter(column => !own.has(column)), [], `new columns that can name a person. ${REMEASURE}`);
    assert.deepEqual([...own.keys()].filter(column => !live.includes(column)), [], `columns of the file that are gone. ${REMEASURE}`);
    assert.deepEqual([...own.values()].filter(({ outcome }) => outcome === 'not made').map(linkOf), [OWN_RECEIPT], 'a column that was never measured proves nothing');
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
    assert.equal(readFileSync(KEYS_CHECK_PATH, 'utf8'), await keysCheck(world.db), REMEASURE);
    const today = await ask(); assert.ok(today.same > 800); assert.deepEqual([today.different, today.missing, today.new, today.absent_tables], [[], [], [], 0]);
    await world.db.query(`ALTER TABLE public.trip_notes DROP CONSTRAINT trip_notes_author_id_fkey; ALTER TABLE public.trip_notes ADD CONSTRAINT trip_notes_author_id_fkey FOREIGN KEY (author_id) REFERENCES public.profiles(id) ON DELETE CASCADE;
      ALTER TABLE public.trip_members DROP CONSTRAINT trip_members_user_id_fkey; ALTER TABLE public.reports ADD CONSTRAINT zz_target FOREIGN KEY (target_id) REFERENCES public.profiles(id) NOT VALID`);
    try {
      const changed = await ask(); assert.equal(changed.same, today.same - 2);
      assert.deepEqual([changed.different, changed.missing, changed.new], [['trip_notes.author_id -> profiles: measured n, here c'], ['trip_members.user_id -> profiles: measured c'], ['reports.target_id -> profiles: a']]);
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

  it('nothing is measured while deletion is switched off', async () => {
    const user = await world.person('kept'), before = process.env.ACCOUNT_DELETION_ENABLED;
    delete process.env.ACCOUNT_DELETION_ENABLED;
    try { assert.match(String(await deleteForGood(world, user)), /authorize_permanent_deletion/); } finally { process.env.ACCOUNT_DELETION_ENABLED = before; }
    assert.equal((await world.db.query('SELECT 1 FROM public.profiles WHERE id=$1', [user])).rowCount, 1);
  });
});
