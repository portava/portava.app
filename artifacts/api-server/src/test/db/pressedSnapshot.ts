/** Reversible fixture snapshots, never database clones. Only the designated
 * loopback test database is reset, under the caller's exclusive database lease.
 * A recovery marker survives crashes; a later run refuses to overwrite it. */
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Client } from 'pg';
import type { ReplayReport } from './pressedLayoverDb.js';

const run = promisify(execFile);
const digest = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';
// Autovacuum can lock posts while DROP EXTENSION postgis locks its dependencies.
// Only replay the transactional reset after a confirmed rollback. A commit
// error has an uncertain outcome and must leave recovery to the lease holder.
export async function resetFixtureTransaction(
  db: { query(sql: string): Promise<unknown> },
  reset: () => Promise<void>,
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    await db.query('BEGIN');
    try {
      await reset();
    } catch (error) {
      await db.query('ROLLBACK');
      if (attempt >= 3 || (error as { code?: string } | null)?.code !== '40P01') throw error;
      await delay(100 * attempt);
      continue;
    }
    await db.query('COMMIT');
    return;
  }
}

export function reusableDatabaseName(url: URL): string {
  const name = decodeURIComponent(url.pathname.slice(1));
  if (!['portava_local', 'portava_ci_repairs'].includes(name)) throw new Error('Pressed replay requires the designated reusable test database');
  return name;
}

export interface ReusableDatabaseIdentity { name: string; role: string; host: string | null; cluster: string }
/** Docker port forwarding preserves a loopback client destination but reports
 * the container's internal server address. Accept it only when the job has
 * independently pinned this exact cluster through its service container. */
export function assertReusableDatabaseIdentity(identity: ReusableDatabaseIdentity, url: URL, expectedCluster = process.env.PORTAVA_TEST_CLUSTER_ID): void {
  const name = reusableDatabaseName(url);
  const loopback = identity.host === '127.0.0.1' || identity.host === '::1';
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || identity.name !== name || identity.role !== 'postgres' ||
      typeof identity.host !== 'string' || !/^\d+$/.test(identity.cluster) || (expectedCluster !== undefined && identity.cluster !== expectedCluster) ||
      (!loopback && (!expectedCluster || !/^\d+$/.test(expectedCluster)))) throw new Error('Pressed replay target identity mismatch');
}

/** A newer pg_dump can READ an older server but cannot promise to restore its
 * output back into that server. pg_restore also emits version-specific SETs.
 * Require both tools to match before saving or clearing any fixture state. */
export function assertSnapshotToolchain(serverVersion: string, dumpVersion: string, restoreVersion: string): void {
  const serverMajor = /^\d{6}$/.test(serverVersion) ? Math.floor(Number(serverVersion) / 10000) : 0;
  const majorOf = (tool: string, version: string) => Number(new RegExp(`^${tool} \\(PostgreSQL\\) (\\d+)\\.\\d+(?:\\s|$)`).exec(version.trim())?.[1] ?? 0);
  if (serverMajor < 10 || majorOf('pg_dump', dumpVersion) !== serverMajor || majorOf('pg_restore', restoreVersion) !== serverMajor) {
    throw new Error('Pressed snapshots require pg_dump and pg_restore matching the PostgreSQL server major; reset refused');
  }
}

export async function assertSnapshotFixturesEmpty(db: {
  query(sql: string, params?: string[]): Promise<{ rows: { relation?: unknown; empty?: boolean }[] }>;
}) {
  // The dump can succeed with orphaned delivery rows but restoring the FK
  // would fail after clear(). Check these user-owned rows before saving.
  for (const table of ['auth.users', 'public.profiles', 'public.notifications', 'public.notification_delivery_attempts']) {
    const lookup = await db.query('SELECT to_regclass($1) AS relation', [table]);
    if (lookup.rows[0]?.relation === null) continue;
    if (!lookup.rows[0]?.relation) throw new Error(`Cannot verify snapshot relation ${table}`);
    const check = await db.query(`SELECT NOT EXISTS(SELECT 1 FROM ${table}) AS empty`);
    if (check.rows[0]?.empty !== true) {
      throw new Error(`Pressed replay refuses a database containing user fixtures in ${table}; finish their cleanup first`);
    }
  }
}

/** A row whose foreign key points at nothing (a suite that deleted its parents
 * with constraints off) dumps cleanly and cannot be restored: the database
 * would stay empty, and every later suite would fail for it. Name it here,
 * while nothing has been cleared. Not handled, because no foreign key through
 * 4390 needs it: MATCH FULL, tables that inherit, and columns whose collations
 * differ from the referenced ones. */
export async function assertSnapshotRestorable(db: {
  query(sql: string): Promise<{ rows: { orphans?: unknown; constraint?: unknown }[] }>;
}) {
  const checks = (await db.query(`SELECT format('SELECT %L AS "constraint" WHERE EXISTS (SELECT 1 FROM %s c WHERE %s AND NOT EXISTS (SELECT 1 FROM %s p WHERE %s))',
      k.conrelid::regclass || ' (' || k.conname || ')', k.conrelid::regclass,
      string_agg(format('c.%I IS NOT NULL', child.attname), ' AND ' ORDER BY key.n), k.confrelid::regclass,
      string_agg(format('p.%I OPERATOR(%I.%s) c.%I', parent.attname, ns.nspname, op.oprname, child.attname), ' AND ' ORDER BY key.n)) AS orphans
    FROM pg_constraint k
    CROSS JOIN LATERAL unnest(k.conkey, k.confkey, k.conpfeqop) WITH ORDINALITY AS key(child, parent, op, n)
    JOIN pg_attribute child ON child.attrelid = k.conrelid AND child.attnum = key.child
    JOIN pg_attribute parent ON parent.attrelid = k.confrelid AND parent.attnum = key.parent
    JOIN pg_operator op ON op.oid = key.op JOIN pg_namespace ns ON ns.oid = op.oprnamespace
    WHERE k.contype = 'f' AND k.convalidated AND k.conparentid = 0
    GROUP BY k.oid, k.conrelid, k.conname, k.confrelid ORDER BY k.conrelid::regclass::text, k.conname`)).rows;
  const orphaned: unknown[] = [];
  // In batches: one statement over every constraint would plan thousands of relations at once.
  for (let at = 0; at < checks.length; at += 100) {
    orphaned.push(...(await db.query(checks.slice(at, at + 100).map(row => row.orphans).join('\nUNION ALL\n'))).rows.map(row => row.constraint));
  }
  if (orphaned.length) throw new Error(`Pressed replay refuses a database it could not restore: orphaned rows in ${orphaned.join(', ')}; finish their cleanup first`);
}

export async function openSnapshotLease(db: Client, url: URL, recoveryChecksum?: string) {
  const name = reusableDatabaseName(url);
  const identity = (await db.query(`SELECT current_database() AS name, current_user AS role,
    host(inet_server_addr()) AS host, system_identifier::text AS cluster,
    current_setting('server_version_num') AS server_version FROM pg_control_system()`)).rows[0];
  assertReusableDatabaseIdentity(identity, url);
  const toolEnvironment = { ...process.env, LC_ALL: 'C' };
  const [dumpVersion, restoreVersion] = await Promise.all(['pg_dump', 'pg_restore'].map(async tool =>
    (await run(tool, ['--version'], { env: toolEnvironment, timeout: 10_000, maxBuffer: 4096 })).stdout));
  assertSnapshotToolchain(identity.server_version, dumpVersion!, restoreVersion!);
  if (!(await db.query("SELECT pg_try_advisory_lock(hashtext('pressed-reusable-fixture')) AS locked")).rows[0].locked) throw new Error('Pressed fixture already leased; close the current whole-database variant first');
  const root = join(process.env.PRESSED_SNAPSHOT_ROOT || tmpdir(), 'portava-pressed-snapshots', `${identity.cluster}-${name}`);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const marker = join(root, 'RECOVERY.json');
  const recovery = existsSync(marker) ? JSON.parse(readFileSync(marker, 'utf8')) as { identity: typeof identity; baseline: string; checksum: string } : null;
  if (recovery && !recoveryChecksum) throw new Error(`Unfinished pressed recovery; inspect ${marker} before another replay`);
  if (recoveryChecksum && (!recovery || recovery.checksum !== recoveryChecksum || recovery.identity.cluster !== identity.cluster || recovery.identity.name !== name || recovery.baseline !== join(root, 'recovery.dump'))) throw new Error('Explicit recovery does not match the recorded fixture identity and checksum');
  await assertSnapshotFixturesEmpty(db);
  // Recovery saves nothing from this state: it discards it and restores the recorded baseline.
  if (!recovery) await assertSnapshotRestorable(db);
  if ((await db.query("SELECT 1 FROM pg_extension WHERE extname='pg_cron'")).rowCount &&
    (await db.query("SELECT current_setting('cron.launch_active_jobs',true) AS value")).rows[0].value !== 'off') throw new Error('Pressed replay requires the disposable scheduler to be disabled');

  // Passwords stay out of process arguments and error messages.
  const connection = new URL(url); const password = decodeURIComponent(connection.password); connection.password = '';
  const env = { ...toolEnvironment, ...(password ? { PGPASSWORD: password } : {}) };
  const command = async (tool: string, args: string[]) => {
    try { return (await run(tool, args, { env, timeout: 180_000, maxBuffer: 8 * 1024 * 1024 })).stdout; }
    catch (error) { const e = error as { stderr?: string; code?: unknown }; throw new Error(`${tool} failed (${String(e.code)}): ${(e.stderr ?? '').slice(-2000)}`); }
  };
  const save = async (path: string) => {
    const temporary = path + '.building';
    await command('pg_dump', ['--format=custom', '--file', temporary, '--dbname', connection.toString()]);
    await command('pg_restore', ['--list', temporary]);
    renameSync(temporary, path);
    return digest(path);
  };
  const clear = async () => {
    await db.query('ROLLBACK; RESET ROLE; RESET ALL; SET lock_timeout=\'5s\'');
    // These are database-level objects, not children of an application schema.
    // Publications are part of the synthetic Supabase shim and must be reset
    // with it. External integrations are never disposable fixture contents.
    const external = (await db.query('SELECT (SELECT count(*) FROM pg_subscription) + (SELECT count(*) FROM pg_foreign_server) + (SELECT count(*) FROM pg_largeobject_metadata) AS count')).rows[0];
    if (Number(external.count)) throw new Error('Pressed reset refuses subscriptions, foreign servers or large objects');
    const publications = (await db.query('SELECT pubname FROM pg_publication')).rows;
    const extensions = (await db.query("SELECT extname FROM pg_extension WHERE extname<>'plpgsql'")).rows;
    const schemas = (await db.query("SELECT nspname FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname<>'information_schema'")).rows;
    // The CI launcher runs in postgres so portava_local can be cloned.
    // pg_cron refuses CREATE EXTENSION in a different database. Keep its
    // installed objects and clear its dumped data before each restore.
    const keepCron = extensions.some(row => row.extname === 'pg_cron');
    if (keepCron && (await db.query("SELECT current_setting('cron.launch_active_jobs') AS cron_launch_active_jobs")).rows[0].cron_launch_active_jobs !== 'off') {
      throw new Error('Pressed reset requires disabled cron jobs');
    }
    await resetFixtureTransaction(db, async () => {
      for (const row of publications) await db.query(`DROP PUBLICATION ${quote(row.pubname)}`);
      if (keepCron) await db.query('TRUNCATE cron.job, cron.job_run_details RESTART IDENTITY');
      for (const row of extensions) if (row.extname !== 'pg_cron') await db.query(`DROP EXTENSION IF EXISTS ${quote(row.extname)} CASCADE`);
      for (const row of schemas) if (!keepCron || row.nspname !== 'cron') await db.query(`DROP SCHEMA IF EXISTS ${quote(row.nspname)} CASCADE`);
    });
  };
  const restore = async (path: string, checksum: string) => {
    if (digest(path) !== checksum) throw new Error('Pressed snapshot checksum mismatch; reset refused');
    const contents = await command('pg_restore', ['--list', path]);
    // A SCHEMA TOC entry may contain only ALTER OWNER: pg_dump assumes
    // initdb already created public. Inspect that entry's actual SQL.
    const schemaList = join(root, 'public-schema.list');
    writeFileSync(schemaList, contents.split('\n').filter(line => /\bSCHEMA - public\s/.test(line)).join('\n') + '\n', { mode: 0o600 });
    let schemaSql: string;
    try { schemaSql = await command('pg_restore', ['--use-list', schemaList, '--file=-', path]); }
    finally { rmSync(schemaList, { force: true }); }
    await clear();
    if (!/^CREATE SCHEMA (?:public|"public")(?:\s|;)/m.test(schemaSql)) await db.query('CREATE SCHEMA public AUTHORIZATION postgres');
    await command('pg_restore', ['--exit-on-error', '--single-transaction', '--dbname', connection.toString(), path]);
  };
  const baseline = join(root, 'recovery.dump');
  const checksum = recovery ? recovery.checksum : await save(baseline);
  if (!recovery) writeFileSync(marker, JSON.stringify({ identity, baseline, checksum }), { mode: 0o600 });
  let restored = false;
  return {
    clear,
    async cached(key: string): Promise<ReplayReport | null> {
      const path = join(root, `${key}.dump`), meta = join(root, `${key}.json`);
      if (!existsSync(meta)) return null;
      const saved = JSON.parse(readFileSync(meta, 'utf8')) as { checksum: string; report: ReplayReport };
      if (saved.report.key !== key) throw new Error('Pressed cached report identity mismatch');
      await restore(path, saved.checksum);
      return saved.report;
    },
    async cache(key: string, report: ReplayReport) {
      const path = join(root, `${key}.dump`);
      const checksum = await save(path);
      writeFileSync(join(root, `${key}.json`), JSON.stringify({ checksum, report }), { mode: 0o600 });
      const cached = readdirSync(root).filter(file => /^[a-f0-9]{24}\.json$/.test(file))
        .sort((a, b) => statSync(join(root, b)).mtimeMs - statSync(join(root, a)).mtimeMs);
      for (const old of cached.slice(6)) {
        if (old === `${key}.json`) continue;
        rmSync(join(root, old)); rmSync(join(root, old.replace(/\.json$/, '.dump')), { force: true });
      }
    },
    async restore() {
      if (restored) return;
      await restore(baseline, checksum);
      restored = true;
      rmSync(marker); rmSync(baseline);
    },
  };
}
