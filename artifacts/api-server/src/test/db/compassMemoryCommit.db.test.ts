/** 4367 on the full disposable CI schema. Each lock schedule uses separate
 * PostgreSQL connections and verifies the blocker before releasing it. */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { HAVE_DB, seedUser } from "./localDb.ts";
import { bookingOwnerWorld, type Session, type World } from "./bookingOwnerWorld.ts";
import { migration, rollback } from "./proposalFixtures.ts";

const signature = "public.compass_commit_memory(uuid,timestamptz,jsonb,uuid,jsonb,integer)";
const since = "2026-12-01T10:00:00.123456Z";
type Seat = { actor: string; circle: string };
type Result = { state: string; memory?: { id: string } };

describe("4367 Compass memory commit and withdrawal", { skip: !HAVE_DB }, () => {
  let w: World;
  before(async () => { w = await bookingOwnerWorld("compass4367"); });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { await w?.close(); });

  async function seat(): Promise<Seat> {
    const actor = seedUser("cm_actor"), circle = seedUser("cm_owner");
    await w.root.all("INSERT INTO public.circle_memberships(user_id,other_id,created_at) VALUES($1,$2,$3)", [circle,actor,since]);
    return { actor, circle };
  }
  const edge = (s: Seat) => `user_id='${s.circle}' AND other_id='${s.actor}'`;
  const withdraw = (s: Seat) => "DELETE FROM public.circle_memberships WHERE " + edge(s);
  const contents = (s: Seat) => w.root.one<string[] | null>(
    "SELECT array_agg(content ORDER BY content) FROM public.compass_memories WHERE user_id=$1", [s.actor]);
  const original = (s: Seat) => w.root.one<string>(`INSERT INTO public.compass_memories
    (user_id,scope,circle_owner_id,content,category,source,confidence,updated_at)
    VALUES ($1,'circle',$2,'Original','food','taught',0.8,$3) RETURNING id`, [s.actor,s.circle,since]);
  const teach = (client: Session, s: Seat, options: { prior?: string; duplicate?: string; longTerm?: boolean } = {}) =>
    client.one<Result>("SELECT public.compass_commit_memory($1,$2,$3,$4,$5,$6)", [
      s.actor, since, { scope: options.longTerm ? "long_term" : "circle", circle_owner_id: options.longTerm ? null : s.circle,
        content: options.duplicate ? "Original" : "Replacement", category: "food", source: "taught", confidence: 0.9 },
      options.duplicate ?? null, JSON.stringify(options.prior ? [{ id: options.prior, updated_at: since, next_confidence: null }] : []), 50,
    ]);
  async function blocked(waiter: Session, blocker: Session, operation: Promise<unknown>) {
    // Surface a rejected or prematurely completed statement without an unhandled rejection.
    await Promise.race([w.waitingOnLock(waiter.pid), operation.then(() => assert.fail("statement did not wait"))]);
    assert.equal(await w.root.one("SELECT $1::integer=ANY(pg_blocking_pids($2))", [blocker.pid,waiter.pid]), true);
  }

  for (const change of ["withdraw", "rejoin", "edit", "delete duplicate"] as const) {
    it(`a concurrent ${change} wins against a waiting commit`, async () => {
      const s = await seat(), prior = await original(s);
      const first = await w.session("owner"), second = await w.session();
      await first.all("BEGIN");
      if (change === "withdraw") await first.all(withdraw(s));
      if (change === "rejoin") await first.all("UPDATE public.circle_memberships SET created_at=created_at+interval '1 microsecond' WHERE " + edge(s));
      if (change === "edit") await first.all("UPDATE public.compass_memories SET content='Edited',updated_at=updated_at+interval '1 microsecond' WHERE id=$1", [prior]);
      if (change === "delete duplicate") await first.all("DELETE FROM public.compass_memories WHERE id=$1", [prior]);
      const work = teach(second,s,change === "delete duplicate" ? { duplicate: prior } : { prior });
      try { await blocked(second,first,work); } finally { await first.all("COMMIT"); }
      assert.equal((await work).state, change === "withdraw" || change === "rejoin" ? "membership_changed" : "changed");
      assert.deepEqual(await contents(s), change === "delete duplicate" ? null : [change === "edit" ? "Edited" : "Original"]);
    });
  }

  it("a commit holds membership until its reviewed write finishes", async () => {
    const s = await seat(), prior = await original(s);
    const editor = await w.session("owner"), writer = await w.session(), leaving = await w.session("owner");
    await editor.all("BEGIN");
    await editor.all("SELECT id FROM public.compass_memories WHERE id=$1 FOR UPDATE",[prior]);
    const work = teach(writer,s,{prior});
    let removal: Promise<unknown> | undefined;
    try {
      await blocked(writer,editor,work);
      removal = leaving.all(withdraw(s));
      await blocked(leaving,writer,removal);
    } finally { await editor.all("COMMIT"); }
    assert.equal((await work).state,"created");
    await removal;
    assert.deepEqual(await contents(s),["Replacement"]);
    assert.equal((await teach(writer,s)).state,"membership_changed");
  });

  it("two first statements serialize before a memory row exists and return one ID", async () => {
    const s = await seat(), blocker = await w.session("owner"), a = await w.session(), b = await w.session();
    await blocker.all("BEGIN; LOCK TABLE public.compass_memories IN SHARE MODE");
    const first = teach(a,s);
    let other: Promise<Result> | undefined;
    try {
      await blocked(a,blocker,first);
      other = teach(b,s);
      await blocked(b,a,other);
    } finally { await blocker.all("COMMIT"); }
    const created = await first, replay = await other;
    assert.equal(created.state,"created");
    assert.ok(created.memory?.id);
    assert.equal(replay?.state,"existing");
    assert.equal(replay.memory?.id,created.memory.id);
    assert.deepEqual(await contents(s),["Replacement"]);
  });

  it("the cap reranks after a pending edit and preserves the edited row", async () => {
    const s = await seat(), editor = await w.session("owner"), writer = await w.session();
    await w.root.all(`INSERT INTO public.compass_memories(user_id,scope,content,updated_at)
      SELECT $1,'long_term','Preference'||i,now()-interval '1 day'+i*interval '1 second' FROM generate_series(1,50) i`, [s.actor]);
    await editor.all("BEGIN");
    await editor.all("UPDATE public.compass_memories SET content='Edited',updated_at=clock_timestamp() WHERE user_id=$1 AND content='Preference1'",[s.actor]);
    const work = teach(writer,s,{longTerm:true});
    try { await blocked(writer,editor,work); } finally { await editor.all("COMMIT"); }
    assert.equal((await work).state,"created");
    const rows = await contents(s);
    assert.equal(rows?.length,50);
    assert.ok(rows?.includes("Edited") && rows.includes("Replacement") && !rows.includes("Preference2"));
  });

  it("reapply restores the invoker and service grant without changing memory after a guarded rollback", async () => {
    const s = await seat(), client = await w.session();
    assert.equal((await teach(client,s)).state,"created");
    const properties = () => w.root.all(`SELECT pg_get_functiondef(oid) AS body,prosecdef AS definer,
      has_function_privilege('anon',oid,'execute') AS anon,has_function_privilege('authenticated',oid,'execute') AS app,
      has_function_privilege('service_role',oid,'execute') AS service FROM pg_proc WHERE oid=to_regprocedure($1)`,[signature]);
    const prior = await properties();
    assert.equal(prior.length,1);
    assert.deepEqual(prior[0],{body:prior[0]!.body,definer:false,anon:false,app:false,service:true});
    const up = migration(4367), down = rollback(4367);
    await assert.rejects(w.script(down), /Pause memory callers/);
    await w.script("ROLLBACK");
    const file = "4367_compass_memory_commit.sql";
    const digest = createHash("sha256").update(up).digest("hex");
    const receipt = "SELECT checksum FROM public.schema_migration_ledger WHERE filename=$1";
    // The CI template may have replayed DDL without the deployment ledger.
    await w.root.all("INSERT INTO public.schema_migration_ledger(filename,checksum,applied_by) VALUES ($1,$2,'ci') ON CONFLICT(filename) DO NOTHING",[file,digest]);
    assert.equal(await w.root.one(receipt,[file]),digest);
    await w.script("SET rumazi.memory_callers_paused='on'");
    await w.script(down);
    assert.deepEqual(await properties(),[]);
    assert.equal(await w.root.one(receipt,[file]),undefined);
    await assert.rejects(teach(client,s),{code:"42883"});
    assert.deepEqual(await contents(s),["Replacement"]);
    await w.script(up);
    assert.deepEqual(await properties(),prior);
    assert.equal((await teach(client,s)).state,"existing");
    assert.deepEqual(await contents(s),["Replacement"]);
  });
});
