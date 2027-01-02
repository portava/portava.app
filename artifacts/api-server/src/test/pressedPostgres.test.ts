import { test } from "node:test";
import assert from "node:assert/strict";
import { resetFixtureTransaction, assertSnapshotFixturesEmpty, assertSnapshotRestorable, reusableDatabaseName, assertReusableDatabaseIdentity, assertSnapshotToolchain } from "./db/pressedSnapshot.js";
import { Client } from 'pg';
import { pressedPostgresServer, pressedPostgresConnection } from "./db/pressedPostgres.js";
import { pressedMigrationOmissions, executePressedMigrationChain, pressedMigrationSql, watchRequests } from './db/pressedLayoverDb.js';

test("destructive PostgreSQL proof harness refuses hosted and overridden destinations", () => {
  for (const url of [
    "postgresql://postgres@example.com/db", "postgresql://postgres@127.0.0.1.example.com/db",
    "https://127.0.0.1/db", "postgresql://postgres@127.0.0.1/db?host=example.com",
    "postgresql://postgres@127.0.0.1/db?hostaddr=10.0.0.1", "postgresql://postgres@localhost/db?service=production",
    "postgresql://postgres@localhost/db?servicefile=/tmp/pg_service.conf", "postgresql://postgres@localhost/db?dbname=production",
  ]) assert.throws(() => pressedPostgresServer(url));
  for (const name of ['postgres', 'production', 'portava_local_copy', '']) {
    assert.throws(() => reusableDatabaseName(new URL(`postgresql://postgres@127.0.0.1/${name}`)), /designated reusable/);
  }
  assert.equal(reusableDatabaseName(new URL('postgresql://postgres@127.0.0.1/portava_ci_repairs')), 'portava_ci_repairs');
  for (const host of ["127.0.0.1", "localhost", "[::1]"]) {
    assert.equal(pressedPostgresServer(`postgresql://postgres@${host}:54329/portava_local`).hostname, host);
  }
});
test('accepted IPv6 loopback reaches pg as an IPv6 literal, not a bracketed DNS name',()=>{
 const client=new Client({connectionString:pressedPostgresConnection('postgresql://postgres@[::1]:54339/original','postgres')});
 assert.equal((client as unknown as {connectionParameters:{host:string;database:string}}).connectionParameters.host,'::1');
 assert.equal((client as unknown as {connectionParameters:{database:string}}).connectionParameters.database,'postgres');
});
test('absent variants exclude only explicit causal dependencies, including transitive ones',()=>{
 const order=['2700_certified.sql','2992_ledger.sql','3620_boundary.sql','3621_erasure.sql','3622_retention.sql','3623_version.sql','3792_verdict.sql','3828_pointer.sql','3871_status.sql','3873_cas.sql','3895_routes.sql','3896_immutable.sql','3897_actions.sql','3898_plans.sql','3899_objective.sql','3907_activity.sql'];
 const plan=pressedMigrationOmissions(order,['2700']);
 assert.deepEqual([...plan.keys()].sort(),['2700_certified.sql','2992_ledger.sql','3623_version.sql','3792_verdict.sql','3828_pointer.sql','3871_status.sql','3873_cas.sql','3895_routes.sql','3896_immutable.sql','3897_actions.sql','3898_plans.sql'].sort());
 assert.deepEqual([...pressedMigrationOmissions(order,['3620']).keys()].sort(),['3620_boundary.sql','3621_erasure.sql','3622_retention.sql']);
 assert.deepEqual([...pressedMigrationOmissions(order,['3899']).keys()].sort(),['3899_objective.sql','3907_activity.sql']);
 assert.throws(()=>pressedMigrationOmissions(order,['9999']),/Unsupported absent migration/);
 for(const dependency of ['2860','2992','3623','3828','3871','3873','3895']){
  const variant=pressedMigrationOmissions([`${dependency}_dependency.sql`,'3908_route_fanout.sql'],[dependency]);
  assert.deepEqual(variant.get('3908_route_fanout.sql'),[`${dependency}_dependency.sql`]);
 }
});
test('an unrelated migration error aborts every absent replay instead of publishing a partial template',async()=>{
 for(const code of ['42601','42501','55P03']){
  let closed=false;const executed:string[]=[];
  const db={exec:async(sql:string)=>{executed.push(sql);if(sql==='3899_objective.sql')throw Object.assign(new Error('injected unrelated migration failure'),{code});},close:async()=>{closed=true;}};
  await assert.rejects(executePressedMigrationChain(db,['2700_certified.sql','2992_ledger.sql','3899_objective.sql','3907_activity.sql'],['2700'],new Set(),f=>f),new RegExp(`3899_objective.sql: ${code}`));
  assert.equal(closed,true);assert.ok(!executed.includes('3907_activity.sql'));assert.ok(!executed.includes('2992_ledger.sql'));
 }
});


test('isolated replay omits only the reviewed host scheduler registration', () => {
 const registration = "create extension if not exists pg_cron with schema pg_catalog;\nselect cron.schedule('intelligence-system-monitor-hourly', '7 * * * *',\n  $job$set statement_timeout='20s'; set lock_timeout='2s'; select intelligence_monitor.collect();$job$);";
 const body = 'CREATE TABLE intelligence_monitor.snapshots(id uuid);\n';
 assert.equal(pressedMigrationSql('4026_intelligence_system_monitor.sql', body + registration), body);
 assert.equal(pressedMigrationSql('4027_whole_system_monitor.sql', body), body);
 assert.throws(() => pressedMigrationSql('4026_intelligence_system_monitor.sql', body), /registration changed/);
 assert.throws(() => pressedMigrationSql('4026_intelligence_system_monitor.sql', body + registration + '\nDROP TABLE public.posts;'), /registration changed/);
});


test('Docker fixture identity requires an independently pinned exact cluster, never a private-address allowance', () => {
 const url=new URL('postgresql://postgres@127.0.0.1/portava_local');
 const identity={name:'portava_local',role:'postgres',host:'172.18.0.2',cluster:'7708745771566368102'};
 assert.throws(()=>assertReusableDatabaseIdentity(identity,url,''),/identity mismatch/);
 assert.throws(()=>assertReusableDatabaseIdentity(identity,url,'7708745771566368103'),/identity mismatch/);
 assert.doesNotThrow(()=>assertReusableDatabaseIdentity(identity,url,identity.cluster));
 for(const patch of [{name:'production'},{role:'service_role'},{cluster:'not-a-cluster'},{host:null}]) {
  assert.throws(()=>assertReusableDatabaseIdentity({...identity,...patch},url,identity.cluster),/identity mismatch/);
 }
 assert.throws(()=>assertReusableDatabaseIdentity(identity,new URL('postgresql://postgres@example.com/portava_local'),identity.cluster),/identity mismatch/);
 assert.throws(()=>assertReusableDatabaseIdentity({...identity,host:'127.0.0.1'},url,'7708745771566368103'),/identity mismatch/);
 assert.doesNotThrow(()=>assertReusableDatabaseIdentity({...identity,host:'127.0.0.1'},url,identity.cluster));
});

test('snapshot tools must match the actual server major, including both archive writer and reader', () => {
 for (const major of [16, 17, 18]) {
  const server = `${major}0015`;
  assert.doesNotThrow(() => assertSnapshotToolchain(server, `pg_dump (PostgreSQL) ${major}.6 (Ubuntu)\n`, `pg_restore (PostgreSQL) ${major}.12 (Homebrew)\n`));
  for (const wrong of [major - 1, major + 1]) {
   assert.throws(() => assertSnapshotToolchain(server, `pg_dump (PostgreSQL) ${wrong}.6`, `pg_restore (PostgreSQL) ${major}.6`), /matching the PostgreSQL server major/);
   assert.throws(() => assertSnapshotToolchain(server, `pg_dump (PostgreSQL) ${major}.6`, `pg_restore (PostgreSQL) ${wrong}.6`), /matching the PostgreSQL server major/);
  }
 }
 for (const server of ['', '16.15', 'unknown']) assert.throws(() => assertSnapshotToolchain(server, 'pg_dump (PostgreSQL) 16.15', 'pg_restore (PostgreSQL) 16.15'));
 for (const bad of ['', 'pg_dump (PostgreSQL) 16devel', 'unrecognized tool 16.15']) assert.throws(() => assertSnapshotToolchain('160015', bad, 'pg_restore (PostgreSQL) 16.15'));
});

test('snapshot preflight refuses delivery rows left behind after profile cleanup', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite();
  try {
    await assertSnapshotFixturesEmpty(db);
    await db.exec(`CREATE TABLE profiles(id int);
      CREATE TABLE notifications(user_id int);
      CREATE TABLE notification_delivery_attempts(user_id int);
      INSERT INTO notification_delivery_attempts VALUES (1);`);
    await assert.rejects(assertSnapshotFixturesEmpty(db), /public\.notification_delivery_attempts/);
    assert.equal((await db.query('SELECT * FROM notification_delivery_attempts')).rows.length, 1);
    await db.exec('DELETE FROM notification_delivery_attempts; INSERT INTO notifications VALUES (1)');
    await assert.rejects(assertSnapshotFixturesEmpty(db), /public\.notifications/);
    await db.exec('DELETE FROM notifications');
    await assertSnapshotFixturesEmpty(db);
  } finally { await db.close(); }
});

test('snapshot preflight names a row whose parent is gone, before anything is cleared', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite();
  try {
    await assertSnapshotRestorable(db);
    await db.exec(`CREATE TABLE booking(id int PRIMARY KEY, day int, UNIQUE(id, day));
      CREATE TABLE terms(booking_id int CONSTRAINT terms_booking REFERENCES booking);
      CREATE TABLE "Odd name"(b int, "Day" int, CONSTRAINT odd_pair FOREIGN KEY (b, "Day") REFERENCES booking(id, day));
      INSERT INTO booking VALUES (1, 5); INSERT INTO terms VALUES (1), (NULL); INSERT INTO "Odd name" VALUES (1, 5), (2, NULL);`);
    await assertSnapshotRestorable(db);
    await db.exec("SET session_replication_role=replica; DELETE FROM booking; SET session_replication_role=origin");
    await assert.rejects(assertSnapshotRestorable(db), /"Odd name" \(odd_pair\), terms \(terms_booking\); finish their cleanup/);
    await db.exec('DELETE FROM terms WHERE booking_id = 1; DELETE FROM "Odd name" WHERE "Day" = 5');
    await assertSnapshotRestorable(db);
  } finally { await db.close(); }
});

test("fixture reset restarts the whole transaction after a deadlock and commits once", async () => {
  const log: string[] = [];
  const db = { async query(sql: string) { log.push(sql); } };
  let attempts = 0;
  await resetFixtureTransaction(db, async () => {
    log.push("publications", "postgis");
    if (++attempts === 1) throw Object.assign(new Error("deadlock"), { code: "40P01" });
    log.push("schemas");
  });
  assert.deepEqual(log, ["BEGIN", "publications", "postgis", "ROLLBACK",
    "BEGIN", "publications", "postgis", "schemas", "COMMIT"]);
});

test("fixture reset bounds deadlock retries and propagates the last failure", async () => {
  const log: string[] = [];
  const db = { async query(sql: string) { log.push(sql); } };
  let attempts = 0;
  await assert.rejects(resetFixtureTransaction(db, async () => {
    throw Object.assign(new Error("deadlock " + ++attempts), { code: "40P01" });
  }), /deadlock 3/);
  assert.deepEqual(log, ["BEGIN", "ROLLBACK", "BEGIN", "ROLLBACK", "BEGIN", "ROLLBACK"]);
});

test("fixture reset never retries an unrelated error, failed rollback or uncertain commit", async () => {
  for (const failure of ["reset", "ROLLBACK", "COMMIT"]) {
    const log: string[] = [];
    const error = Object.assign(new Error(failure), { code: failure === "reset" ? "42501" : "40P01" });
    const db = { async query(sql: string) { log.push(sql); if (failure === sql) throw error; } };
    await assert.rejects(resetFixtureTransaction(db, async () => {
      if (failure === "reset") throw error;
      if (failure === "ROLLBACK") throw Object.assign(new Error("deadlock"), { code: "40P01" });
    }), (err: unknown) => err === error);
    assert.deepEqual(log, ["BEGIN", failure === "COMMIT" ? "COMMIT" : "ROLLBACK"]);
  }
});

test("a historical Memory replay repins only when both kernel changes are present", () => {
  const order = ["4036_origin.sql", "4042_conflicts.sql", "4067_participants.sql", "4096_repin.sql", "4475_decisions.sql"];
  assert.deepEqual([...pressedMigrationOmissions(order, [])], []);
  assert.deepEqual(pressedMigrationOmissions(order, ["4036"]).get("4096_repin.sql"), ["4042_conflicts.sql"]);
  assert.deepEqual(pressedMigrationOmissions(order, ["4067"]).get("4096_repin.sql"), ["4067_participants.sql"]);
  assert.equal(pressedMigrationOmissions(order, ["4036"]).has("4067_participants.sql"), false);
  for (const missing of ["4036", "4042", "4067", "4096"]) {
    assert.deepEqual(pressedMigrationOmissions(order, [missing]).get("4475_decisions.sql"), ["4096_repin.sql"]);
  }
  assert.deepEqual([...pressedMigrationOmissions(order, ["4475"])], [["4475_decisions.sql", []]]);
});

test('a chain without the flights leaves out the approved deletion steps that name them, and what is built on those', () => {
  const order = ['3826_flights.sql', '3827_connection.sql', '4418_events.sql', '4419_bookings.sql', '4420_steps.sql', '4421_doors.sql'];
  for (const absent of ['3826', '3827']) assert.deepEqual([...pressedMigrationOmissions(order, [absent]).keys()].filter((file) => file > '4').sort(), ['4420_steps.sql', '4421_doors.sql'], absent);
  assert.deepEqual([...pressedMigrationOmissions(order, ['4418']).keys()].sort(), ['4418_events.sql', '4421_doors.sql']);
  assert.deepEqual([...pressedMigrationOmissions(['3826_flights.sql', '4471_proposals.sql'], ['3826']).keys()], ['3826_flights.sql', '4471_proposals.sql']);
});

test('a database closes only after the writes that a route left behind, and never waits for good', async () => {
  const written: string[] = [], open: Array<() => void> = [];
  const engine = { request: async ([step]: string[]) => { await new Promise<void>((done) => { open.push(done); }); written.push(step!); return 'null'; } };
  const quiet = watchRequests(engine), ask = (step: string) => engine.request([step]);
  const left = (async () => { await ask('stamp'); await ask('credit'); return performance.now(); })();
  let closed = 0;
  const close = quiet(40).then(() => { closed = performance.now(); });
  for (const before of [[], ['stamp']]) {
    await new Promise((done) => { setTimeout(done, 80); });
    assert.equal(closed, 0); assert.deepEqual(written, before);
    open.shift()!();
  }
  const ended = await left; await close;
  assert.deepEqual(written, ['stamp', 'credit']); assert.ok(closed - ended >= 39, `closed ${closed - ended} ms after the last write`);
  void ask('never'); await quiet(40, 80); assert.deepEqual(written, ['stamp', 'credit']);
});
