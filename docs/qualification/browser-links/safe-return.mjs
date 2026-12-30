// Isolate the two startSession implementations. Reuse the local SQL bridge and
// identical fixtures, clocks and imports. Never overlay staging in the checkout.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const api = fileURLToPath(new URL('../../../artifacts/api-server/', import.meta.url));
const version = 'b42805a12ce87b765e32eefe8a8919e97e9ff77b';
const service = 'src/services/safeReturn/SafeReturnService.ts';
const git = args => execFileSync('git', args, { cwd: api });
const src = process.env.STAGING_SAFE_RETURN
  ? readFileSync(process.env.STAGING_SAFE_RETURN)
  : git(['show', version + ':artifacts/api-server/' + service]);
assert.equal(execFileSync('git', ['hash-object', '--stdin'], { input: src, encoding: 'utf8' }).trim(),
  'f8fcc740ca83c41c54d3e6196e3ff4a5e74d6970', 'Use the unchanged SafeReturnService.ts blob from ' + version);

const { scalar, LOCAL_DB_URL } = await import(pathToFileURL(join(api, 'src/test/db/localDb.ts')).href);
assert.match(LOCAL_DB_URL, /^postgresql:\/\/postgres@127\.0\.0\.1:\d+\/portava_local$/);
assert.match(process.env.PORTAVA_TEST_CLUSTER_ID ?? '', /^\d+$/);
assert.equal(scalar('SELECT system_identifier FROM pg_control_system()'), process.env.PORTAVA_TEST_CLUSTER_ID);
const { openForPress } = await import(pathToFileURL(join(api, 'src/test/db/pressedLayoverDb.ts')).href);
const local = await import(pathToFileURL(join(api, service)).href);
const scratch = mkdtempSync(join(tmpdir(), 'rumazi-deadline-'));
let db;
try {
  writeFileSync(join(scratch, 'package.json'), '{"type":"module"}');
  mkdirSync(join(scratch, 'src/services/safeReturn'), { recursive: true });
  for (const path of ['src/lib', 'src/services/trust', 'node_modules']) symlinkSync(join(api, path), join(scratch, path), 'dir');
  writeFileSync(join(scratch, service), src);
  const staging = await import(pathToFileURL(join(scratch, service)).href);
  db = await openForPress({ migrations: [], flags: {} });
  for (const [name, apiVersion] of [['local', local], ['staging', staging]]) {
    for (const test of ['before', 'equal', 'after', 'late at creation', 'changed before update', 'no deadline']) {
      const user = await db.seedUser('timer');
      const setup = test === 'no deadline' ? {} : test === 'late at creation'
        ? { certifiedDeadline: new Date(Date.now() - 60_000).toISOString() } : { timerMinutes: 30 };
      const created = await local.createSession(db.client, { userId: user.id, ...setup });
      assert.ok(created && !created.auditError);
      const { id, timerEndAt } = created.session;
      const end = Date.parse(timerEndAt);
      const clock = test === 'equal' ? end : test === 'after' ? end + 1000 : test === 'before' ? end - 1000 : Date.now();
      let changed = false;
      // Insert a real SQL change between any pre-read and the conditional UPDATE.
      const client = {
        from(table) {
          const query = db.client.from(table);
          if (table === 'safe_return_sessions' && test === 'changed before update') {
            const update = query.update.bind(query);
            query.update = (...args) => {
              const writer = update(...args);
              const single = writer.single.bind(writer);
              writer.single = async () => {
                await db.exec(`UPDATE safe_return_sessions SET timer_end_at='${new Date(clock).toISOString()}' WHERE id='${id}'`);
                changed = true;
                return single();
              };
              return writer;
            };
          }
          return query;
        },
      };
      const realNow = Date.now;
      let result;
      try {
        Date.now = () => clock;
        result = await apiVersion.startSession(client, id, user.id);
      } finally { Date.now = realNow; }
      assert.equal(changed, test === 'changed before update');
      const starts = ['before', 'no deadline'].includes(test) ||
        (name === 'staging' && ['late at creation', 'changed before update'].includes(test));
      assert.equal(result.outcome, starts ? 'ok' : 'no_match', name + ' / ' + test);
      assert.equal(Boolean(result.expired), name === 'staging' && ['equal', 'after'].includes(test));
      const rows = await db.query(`SELECT status,
        (SELECT count(*)::int FROM safe_return_events WHERE session_id='${id}' AND event_type='session_started') AS events
        FROM safe_return_sessions WHERE id='${id}'`);
      assert.deepEqual(rows, [{ status: starts ? 'active' : 'pending', events: starts ? 1 : 0 }]);
      console.log(name, test, result.outcome, rows[0]);
    }
  }
} finally {
  try { await db?.close(); }
  finally { rmSync(scratch, { recursive: true, force: true }); }
}
