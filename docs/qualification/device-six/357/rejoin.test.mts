import { beforeEach, afterEach, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  makeWorld, oldConversation, ANA, BEN, REQUEST, REVERSED, OLD_THREAD, CLEO, type World,
} from "../../../../artifacts/api-server/src/test/helpers/acceptRecoveryWorld.ts";
import type { PostgresStore } from "../../../../artifacts/api-server/src/test/helpers/acceptRecoveryPostgres.ts";

let world: World;
let store: PostgresStore;
const before = "2026-11-02T00:00:00.000Z";
const decision = "2026-12-03T00:00:00.000Z";
const lease = "2026-12-03T00:00:00.001Z";
const args = [REQUEST, OLD_THREAD, ANA, BEN, decision, lease];
const rejoin = "SELECT telegraph_rejoin_accepted_pair($1,$2,$3,$4,$5,$6) AS outcome";
const decline = `UPDATE message_requests SET status='declined',responded_at=clock_timestamp()
                 WHERE id=$1 AND status='accepted' AND updated_at=$2 AND responded_at=$3 RETURNING status`;
const matching = [REQUEST, lease, decision];
const call = async (values = args) => (await store.pool.query(rejoin, values)).rows[0].outcome;
const active = async () => (await world.picture()).conversations.find(c => c.id === OLD_THREAD)?.active;

beforeEach(async (t) => {
  assert.ok(process.env.LAB_PG?.startsWith("/"), "requires the local disposable PostgreSQL fixture");
  world = await makeWorld();
  store = world.gw.store as PostgresStore;
  assert.equal(store.kind, "postgresql");
  await oldConversation(world, { ana: before, ben: before, archived: before });
  if (t.name.includes("an earlier reverse")) {
    await world.gw.insert("message_requests",{id:REVERSED,sender_id:BEN,recipient_id:ANA,status:"pending",created_at:before,responded_at:null});
  }
  await store.pool.query("UPDATE message_requests SET status='accepted',responded_at=$3,updated_at=$2 WHERE id=$1", matching);
});
afterEach(async () => { await world?.close(); });

for (const declineFirst of [true, false]) {
  it(`#357 PostgreSQL locks the competing ${declineFirst ? "rejoin" : "decline"} until commit`, async () => {
    const first = await store.pool.connect();
    const second = await store.pool.connect();
    const pid = async (client: typeof first) => (await client.query("SELECT pg_backend_pid() AS id")).rows[0].id;
    try {
      const pair = [await pid(first), await pid(second)];
      await first.query("BEGIN");
      const winner = declineFirst ? await first.query(decline, matching) : await first.query(rejoin, args);
      assert.deepEqual(winner.rows, [declineFirst ? {status:"declined"} : {outcome:"ready"}]);
      const loser = declineFirst ? second.query(rejoin, args) : second.query(decline, matching);
      // Observe a real wait. A test that runs sequentially cannot satisfy this assertion.
      const until = Date.now() + 10_000;
      while (!(await store.pool.query("SELECT $1::int=ANY(pg_blocking_pids($2)) AS waiting", pair)).rows[0].waiting) {
        assert.ok(Date.now() < until, "no row-lock wait was observed");
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      await first.query("COMMIT");
      assert.deepEqual((await loser).rows, declineFirst ? [{outcome:"changed"}] : []);
      const p = await world.picture();
      assert.deepEqual([p.request, await active()], declineFirst ? ["declined",0] : ["accepted",2]);
    } finally {
      await first.query("ROLLBACK");
      first.release();
      second.release();
    }
  });
}

it("#357 an unfinished decline waits for the first insert and sees its committed pair", async () => {
  await world.gw.insert("message_threads", {id:REVERSED});
  const first = await store.pool.connect();
  const second = await store.pool.connect();
  try {
    const pid = async (client: typeof first) => (await client.query("SELECT pg_backend_pid() AS id")).rows[0].id;
    const pair = [await pid(first), await pid(second)];
    await first.query("BEGIN");
    await first.query(`INSERT INTO message_thread_members(thread_id,user_id,joined_at)
      VALUES ($1,$2,$4),($1,$3,$4)`, [REVERSED, ANA, BEN, decision]);
    const late = second.query(decline, matching);
    const until = Date.now() + 10_000;
    while (!(await store.pool.query("SELECT $1::int=ANY(pg_blocking_pids($2)) AS waiting", pair)).rows[0].waiting) {
      assert.ok(Date.now() < until, "no pair-lock wait was observed");
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    await first.query("COMMIT");
    assert.deepEqual((await late).rows, []);
    const state = await world.picture();
    assert.equal(state.request, "accepted");
    assert.equal(state.conversations.find(c => c.id === REVERSED)?.active, 2);
  } finally {
    await first.query("ROLLBACK");
    first.release();
    second.release();
  }
});

it("#357 stale lease, different parties and wrong decision fail closed", async () => {
  for (const [i, invalid] of [[5, before], [2, CLEO], [3, CLEO], [4, before], [1, REVERSED]] as const) {
    const stale = [...args];
    stale[i] = invalid;
    assert.equal(await call(stale), "changed");
  }
  assert.equal(await active(), 0);
});

it("#357 equal or later departure leaves both seats untouched", async () => {
  for (const when of [decision, lease]) {
    await store.pool.query("UPDATE message_thread_members SET left_at=$1 WHERE user_id=$2", [when, BEN]);
    assert.equal(await call(), "departed");
    assert.equal(await active(), 0);
  }
});

for (const status of ["cancelled", "declined"]) {
  it(`#357 a reverse request ${status} since the acceptance prevents rejoin`, async () => {
    await world.gw.insert("message_requests", { id: REVERSED, sender_id: BEN, recipient_id: ANA, status,
      created_at: status === "cancelled" ? lease : before, responded_at: status === "cancelled" ? null : decision });
    assert.equal(await call(), "changed");
    assert.equal(await active(), 0);
  });
}

it("#357 a prior refusal permits a later valid acceptance once and preserves history", async () => {
  await world.gw.insert("message_requests", { id: REVERSED, sender_id: BEN, recipient_id: ANA,
    status:"declined", created_at:before, responded_at:before });
  assert.equal(await call(), "ready");
  assert.equal(await call(), "changed");
  assert.equal(await active(), 2);
  assert.equal((await world.gw.rows("messages")).length, 1);
  assert.ok((await world.gw.rows("message_thread_members")).every(m => m.archived_at !== null));
  const rows = (await store.pool.query("SELECT responded_at=$3 AS same,updated_at>$2 AS advanced FROM message_requests WHERE id=$1", matching)).rows;
  assert.deepEqual(rows, [{same:true,advanced:true}]);
});

it("#357 a reverse block prevents rejoin", async () => {
  await world.gw.insert("blocks", {blocker_id:BEN,blocked_id:ANA});
  assert.equal(await call(), "blocked");
  assert.equal(await active(), 0);
});

it("#357 no duplicate when another active direct thread won", async () => {
  await world.gw.insert("message_threads", {id:REVERSED});
  await world.gw.insert("message_thread_members", {thread_id:REVERSED,user_id:ANA}, {thread_id:REVERSED,user_id:BEN});
  assert.equal(await call(), "changed");
  assert.equal(await active(), 0);
});

it("#357 an event chat cannot be reopened as a direct thread", async () => {
  await world.gw.insert("events", { host_id:BEN,title:"Night market walk",chat_thread_id:OLD_THREAD });
  assert.equal(await call(), "changed");
  assert.ok((await world.gw.rows("message_thread_members")).every(m => m.left_at !== null));
});

it("#357 service-only execution, rollback and reinstallation retain guards and data", async () => {
  const signature = "telegraph_rejoin_accepted_pair(uuid,uuid,uuid,uuid,timestamptz,timestamptz)";
  const apply = (name: string) => store.pool.query(readFileSync(new URL(name, import.meta.url), "utf8").replaceAll("public.", store.schema+"."));
  const permissions = () => store.pool.query(`SELECT has_function_privilege('anon',$1,'EXECUTE') AS anon,
    has_function_privilege('authenticated',$1,'EXECUTE') AS authenticated,
    has_function_privilege('service_role',$1,'EXECUTE') AS service`, [signature]);
  assert.deepEqual((await permissions()).rows, [{anon:false,authenticated:false,service:true}]);
  const original = await world.picture();
  await apply("down.sql");
  assert.equal((await store.pool.query("SELECT to_regprocedure($1) AS fn", [signature])).rows[0].fn, null);
  assert.deepEqual(await world.picture(), original);
  await apply("up.sql");
  assert.deepEqual((await permissions()).rows, [{anon:false,authenticated:false,service:true}]);
  assert.deepEqual(await world.picture(), original);
});
const sqlFile = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8").replaceAll("public.", store.schema+".");
const signature = "telegraph_rejoin_accepted_pair(uuid,uuid,uuid,uuid,timestamptz,timestamptz)";
it("review: service_role completes the transaction given the required table access", async () => {
  const client=await store.pool.connect();
  try {
    const schema=store.schema;
    await client.query(`GRANT USAGE ON SCHEMA ${schema} TO service_role;
      GRANT SELECT ON message_requests,message_threads,message_thread_members,blocks,events TO service_role;
      GRANT UPDATE (updated_at) ON message_requests TO service_role;
      GRANT UPDATE (left_at) ON message_thread_members TO service_role;
      GRANT UPDATE (status) ON message_threads TO service_role;
      BEGIN; SET LOCAL ROLE service_role`);
    assert.equal((await client.query('SELECT current_user')).rows[0].current_user,'service_role');
    assert.equal((await client.query(rejoin,args)).rows[0].outcome,'ready');
    await client.query("COMMIT");
    assert.equal(await active(),2);
  } finally { await client.query("ROLLBACK");client.release(); }
});
it("review: a non-READ-COMMITTED session refuses rejoin", async () => {
  const client=await store.pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    assert.equal((await client.query(rejoin,args)).rows[0].outcome,'changed');
    await client.query("COMMIT");
    assert.equal(await active(),0);
  } finally { await client.query("ROLLBACK");client.release(); }
});
it("review: disabled prerequisite prevents install and leaves no partial command", async () => {
  const client=await store.pool.connect();
  try {
    await client.query(sqlFile("down.sql"));
    await client.query("ALTER TABLE message_requests DISABLE TRIGGER telegraph_request_decision");
    await assert.rejects(client.query(sqlFile('up.sql')), /4352 decision and membership guards must be enabled/);
    await client.query("ROLLBACK");
    assert.equal((await client.query("SELECT to_regprocedure($1) AS fn",[signature])).rows[0].fn,null);
  } finally {client.release();}
});
const rollback4352 = "../../../../db/rollback/2026-12-16-4352-telegraph-direct-conversations-rollback.sql";
it("#357 rolling back 4352 first is blocked and the whole rollback is undone", async () => {
  const client = await store.pool.connect();
  try {
    await assert.rejects(client.query(sqlFile(rollback4352)), { code: "2BP01" });
    await client.query("ROLLBACK");
    assert.equal((await client.query("SELECT telegraph_rejoin_guards_ready() AS ok")).rows[0].ok, true);
    assert.equal((await client.query(rejoin, args)).rows[0].outcome, "ready");
    await client.query(sqlFile("down.sql"));
    await client.query(sqlFile(rollback4352));
    assert.equal((await client.query("SELECT to_regprocedure($1) AS fn", [signature])).rows[0].fn, null);
  } finally { await client.query("ROLLBACK"); client.release(); }
});
it("#357 disabling a guard after installation refuses further writes", async () => {
  await store.pool.query("ALTER TABLE message_requests DISABLE TRIGGER telegraph_stamp_cancellation");
  assert.equal(await call(), "changed");
  assert.equal(await active(), 0);
});
it("#357 an earlier reverse request cancelled after acceptance must not reopen the old pair", async () => {
  const updated = await store.pool.query(
    "UPDATE message_requests SET status='cancelled' WHERE id=$1 AND status='pending' RETURNING responded_at > $2 AS later",
    [REVERSED, decision]);
  assert.deepEqual(updated.rows, [{later:true}]);
  assert.equal(await call(), "changed");
  assert.equal(await active(), 0);
});
it("#357 an undated earlier legacy cancellation is uncertain", async () => {
  await world.gw.insert("message_requests", { id:REVERSED, sender_id:BEN, recipient_id:ANA,
    status:"cancelled", created_at:before, responded_at:null });
  assert.equal(await call(), "changed");
  assert.equal(await active(), 0);
});
it("#357 a dated cancellation preceding a new acceptance permits the new choice", async () => {
  await world.gw.insert("message_requests", { id:REVERSED, sender_id:BEN, recipient_id:ANA,
    status:"cancelled", created_at:before, responded_at:before });
  assert.equal(await call(), "ready");
  assert.equal(await active(), 2);
});
