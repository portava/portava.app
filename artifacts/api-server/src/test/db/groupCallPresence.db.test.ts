/**
 * Joining, leaving and closing a group room on the migrated schema (4339): admit_group_call and end_empty_group_call
 * from two connections of the service role, and the mounted API over the same rows. Each race first sees the second
 * connection wait for the first one's lock. The media server is the only stand-in: tokens are signed here.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";

import { makeCallStore } from "../../lib/calls/callStoreAdapter.ts";
import { reconcileWebhookEvent } from "../../lib/calls/callReconciler.ts";
import { mintCallToken } from "../../lib/calls/livekitService.ts";
import routes, { _setTestCallDeps } from "../../routes/calls.ts";
import { HAVE_DB } from "./localDb.ts";
import { startPressedLayoverApp } from "./pressedLayoverApp.ts";
import { openPressedLayoverDb, type PressedDb, type PressedUser } from "./pressedLayoverDb.ts";

type Row = Record<string, any>;
const ADMIT = "public.admit_group_call(uuid,uuid,uuid,text,text,text,uuid,boolean)", END = "public.end_empty_group_call(uuid,timestamptz)";

describe("group room presence across two connections", { skip: !HAVE_DB }, () => {
  let db: PressedDb, a: PressedUser, b: PressedUser, first: pg.Client, second: pg.Client, owner: pg.Client;
  const clients: pg.Client[] = [];
  before(async () => {
    db = await openPressedLayoverDb();
    a = await db.seedUser("room_host");
    b = await db.seedUser("room_guest");
    for (let i = 0; i < 3; i++) {
      const c = new pg.Client({ connectionString: db.databaseUrl!, statement_timeout: 20_000 });
      clients.push(c);
      await c.connect();
    }
    [first, second, owner] = clients as [pg.Client, pg.Client, pg.Client];
    for (const c of [first, second]) await c.query("SET ROLE service_role");
  });
  after(async () => {
    await Promise.allSettled(clients.map((c) => c.end()));
    await db?.close();
  });

  const admit = (c: pg.Client, room: string, user: string, join: string, prev: Row | null = null, role = "listener"): Promise<string> =>
    c.query("SELECT public.admit_group_call($1,$2,$3,$4,$5,$6,$7,true) AS result",
      [room, user, join, role, prev?.["status"] ?? null, prev?.["role"] ?? null, prev?.["join_id"] ?? null]).then((r) => r.rows[0].result);
  const close = (c: pg.Client, room: string): Promise<boolean> =>
    c.query("SELECT public.end_empty_group_call($1,clock_timestamp()) AS won", [room]).then((r) => r.rows[0].won);
  const read = async (room: string, user = b.id): Promise<Row> =>
    (await first.query("SELECT * FROM public.call_participants WHERE call_id=$1 AND user_id=$2", [room, user])).rows[0];
  const set = (c: pg.Client, room: string, change: string) => c.query(`UPDATE public.call_participants SET ${change} WHERE call_id=$1 AND user_id=$2`, [room, b.id]);
  const kick = (room: string) => first.query("UPDATE public.call_participants SET status='removed' WHERE call_id=$1 AND user_id=$2 AND status='joined'", [room, b.id]);
  async function newRoom() {
    const id = randomUUID();
    await first.query(`INSERT INTO public.call_sessions(id,call_type,context_type,context_id,room_name,started_by,status)
      VALUES ($1,'group_voice','event',$2,$3,$4,'active')`, [id, randomUUID(), `fixture_${id}`, a.id]);
    return id;
  }
  /** Whom the roster policy (4339) shows this person. Clients may not read the table at all since 4399, so the read is granted for this one transaction. */
  async function rosterOf(room: string, user: string): Promise<string[]> {
    await owner.query("BEGIN");
    try {
      await owner.query("GRANT SELECT ON public.call_participants TO authenticated");
      await owner.query("SELECT set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claims',$2,true)", [user, JSON.stringify({ sub: user, role: "authenticated" })]);
      await owner.query("SET LOCAL ROLE authenticated");
      return (await owner.query("SELECT user_id FROM public.call_participants WHERE call_id=$1", [room])).rows.map((r) => r.user_id);
    } finally { await owner.query("ROLLBACK"); }
  }
  /** `write` ends on the first connection while `wait`, on the second, is seen waiting for it. Answers what `wait` got. */
  async function race<T>(write: () => Promise<unknown>, wait: () => Promise<T>, end: "COMMIT" | "ROLLBACK" = "COMMIT") {
    await first.query("BEGIN");
    let ended = false;
    try {
      await write();
      const answer = wait();
      answer.catch(() => {});
      let blocked = false;
      const until = Date.now() + 10_000;
      while (!blocked && Date.now() < until) {
        blocked = (await first.query("SELECT pg_backend_pid()=ANY(pg_blocking_pids($1)) AS blocked", [(second as any).processID])).rows[0].blocked;
        if (!blocked) await new Promise((r) => setTimeout(r, 10));
      }
      await first.query(end);
      ended = true;
      const got = await answer;
      assert.ok(blocked, `the second connection never waited for the first (${got})`);
      return got;
    } finally { if (!ended) await first.query("ROLLBACK"); }
  }

  it("both functions run with the caller's rights and a pinned search path, for the service role only", async () => {
    for (const name of [ADMIT, END]) {
      assert.deepEqual((await first.query(`SELECT prosecdef,proconfig,has_function_privilege('anon',oid,'EXECUTE') AS anon,
        has_function_privilege('authenticated',oid,'EXECUTE') AS client,has_function_privilege('service_role',oid,'EXECUTE') AS service
        FROM pg_proc WHERE oid=$1::regprocedure`, [name])).rows[0],
      { prosecdef: false, proconfig: ["search_path=pg_catalog"], anon: false, client: false, service: true });
    }
  });

  for (const end of ["COMMIT", "ROLLBACK"] as const) {
    const stays = end === "ROLLBACK";
    it(`a rejoin that waited for a removal ${stays ? "succeeds when the removal is rolled back" : "is refused, and the roster is closed to the removed guest"}`, async () => {
      const room = await newRoom();
      assert.equal(await admit(first, room, a.id, randomUUID(), null, "host"), "joined");
      assert.equal(await admit(first, room, b.id, randomUUID()), "joined");
      const was = await read(room), next = randomUUID();
      assert.equal(await race(() => kick(room), () => admit(second, room, b.id, next, was), end), stays ? "joined" : "removed_from_room");
      const now = await read(room);
      assert.deepEqual([now["id"], now["status"], now["join_id"]], [was["id"], stays ? "joined" : "removed", stays ? next : was["join_id"]]);
      assert.deepEqual((await rosterOf(room, b.id)).sort(), (stays ? [a.id, b.id] : [b.id]).sort());
      await assert.rejects(db.asUser(b.id, `SELECT user_id FROM public.call_participants WHERE call_id='${room}'`), { code: "42501" });
      if (!stays) assert.equal(await admit(second, room, b.id, randomUUID()), "removed_from_room");
    });
  }

  it("a last leave and an admission are decided in either lock order, and a room closes once", async () => {
    const room = await newRoom(), id = randomUUID();
    assert.equal(await race(async () => assert.equal(await admit(first, room, b.id, id), "joined"), () => close(second, room)), false);
    const joined = await read(room);
    assert.equal(joined["join_id"], id);
    assert.equal(await race(() => set(first, room, "status='left',left_at=clock_timestamp()"), () => admit(second, room, b.id, randomUUID(), joined)), "changed");
    const left = await read(room);
    assert.equal(await race(async () => assert.equal(await close(first, room), true), () => admit(second, room, b.id, randomUUID(), left)), "room_terminated");
    assert.equal(await close(second, room), false);
    assert.equal((await read(room))["status"], "left");
  });

  it("a promotion or a departure that commits first makes a stale join fail, and a removal still counts after it", async () => {
    const room = await newRoom();
    assert.equal(await admit(first, room, b.id, randomUUID()), "joined");
    const listener = await read(room);
    assert.equal(await race(() => set(first, room, "role='speaker'"), () => admit(second, room, b.id, randomUUID(), listener)), "changed");
    const speaker = await read(room);
    assert.equal(speaker["role"], "speaker");
    assert.equal(await admit(second, room, b.id, randomUUID(), speaker, "speaker"), "joined");
    const removed = () => second.query(`UPDATE public.call_participants SET status='removed' WHERE call_id=$1 AND user_id=$2
      AND status IN ('joined','left') AND role IN ('participant','listener','speaker')`, [room, b.id]).then((r) => r.rowCount);
    assert.equal(await race(() => set(first, room, "status='left'"), removed), 1);
    assert.equal((await read(room))["status"], "removed");
    assert.equal(await admit(second, room, b.id, randomUUID(), speaker, "speaker"), "removed_from_room");
  });

  it("of two devices that saw the same connection the first gets the place, and nobody makes themselves a speaker", async () => {
    const room = await newRoom(), id = randomUUID();
    assert.equal(await admit(first, room, b.id, randomUUID(), null, "speaker"), "changed");
    assert.equal(await read(room), undefined);
    assert.equal(await admit(first, room, b.id, randomUUID()), "joined");
    const seen = await read(room);
    assert.equal(seen["join_id_required"], true);
    assert.equal(await race(() => admit(first, room, b.id, id, seen), () => admit(second, room, b.id, randomUUID(), seen)), "changed");
    const now = await read(room);
    assert.equal(now["join_id"], id);
    assert.equal(await admit(second, room, b.id, randomUUID(), now, "speaker"), "changed");
    assert.deepEqual(await read(room), now);
  });

  it("withdrawing the two grants pauses the rooms and leaves who is in them alone", async () => {
    const room = await newRoom(), key = randomUUID();
    assert.equal(await admit(first, room, a.id, key, null, "host"), "joined");
    await db.exec(`REVOKE EXECUTE ON FUNCTION ${ADMIT},${END} FROM service_role`);
    try {
      await assert.rejects(admit(second, room, b.id, randomUUID()), { code: "42501" });
      await assert.rejects(close(second, room), { code: "42501" });
    } finally { await db.exec(`GRANT EXECUTE ON FUNCTION ${ADMIT},${END} TO service_role`); }
    assert.equal((await read(room, a.id))["join_id"], key);
    assert.equal(await admit(second, room, b.id, randomUUID()), "joined");
  });

  describe("over the mounted API", () => {
    let room: string, hostKey: string, ends = 0, removeWhileSigning = false;
    let app: Awaited<ReturnType<typeof startPressedLayoverApp>>;
    const adminOf = { endRoom: async () => { ends++; }, removeParticipant: async () => {} } as any;
    before(async () => {
      room = await newRoom();
      hostKey = randomUUID();
      assert.equal(await admit(first, room, a.id, hostKey, null, "host"), "joined");
      _setTestCallDeps({
        makeGateway: () => ({ isSessionTerminated: async () => false, wasRemovedFromCall: async () => false, eventStaffRole: async () => null, eventRoomIneligibility: async () => null }) as any,
        mintToken: async (opts) => {
          if (removeWhileSigning) await kick(room);
          return mintCallToken({ ...opts, env: { url: "wss://local.invalid", apiKey: "fixture", apiSecret: "x".repeat(40) } } as any);
        },
        livekitUrl: () => "wss://local.invalid", roomAdmin: () => adminOf,
      });
      app = await startPressedLayoverApp(db, { extraRouters: [routes] });
    });
    after(async () => { _setTestCallDeps(null); await app?.close(); });

    const join = () => app.call("POST", `/api/calls/${room}/join`, b, { joinVersion: 1 });
    const leave = (who: PressedUser, joinId?: string) => app.call("POST", `/api/calls/${room}/leave`, who, { joinId });
    const signal = (event: string, joinId: string) => reconcileWebhookEvent(makeCallStore(db.client), adminOf, { event,
      room: { name: `fixture_${room}` }, participant: { identity: b.id, attributes: { portavaJoin: joinId } } } as any, new Date().toISOString());

    it("a listener's token names the join it was made for, and only that join can leave", async () => {
      const entry = await join();
      assert.equal(entry.status, 200, entry.raw);
      const old = entry.body.joinId;
      const claims = JSON.parse(Buffer.from(entry.body.token.split(".")[1], "base64url").toString());
      assert.deepEqual([claims.attributes.portavaJoin, claims.video.canPublish], [old, false]);
      assert.equal((await read(room))["join_id"], old);
      assert.equal((await leave(b, old)).status, 200);
      assert.equal((await read(room))["status"], "left");
      const current = (await join()).body.joinId;
      assert.ok(current && current !== old);
      assert.equal((await leave(b, old)).status, 409);
      assert.equal((await leave(b)).status, 409);
      await signal("participant_left", old);
      assert.equal((await read(room))["status"], "joined");
    });

    it("a guest removed while the token is signed gets none, and late media signals do not bring them back", async () => {
      const current = (await read(room))["join_id"];
      removeWhileSigning = true;
      const denied = await join();
      removeWhileSigning = false;
      assert.deepEqual([denied.status, denied.body.token], [403, undefined]);
      await signal("participant_joined", current);
      await signal("participant_left", current);
      assert.equal((await read(room))["status"], "removed");
    });

    it("two last leaves end the room once", async () => {
      const replies = await Promise.all([leave(a, hostKey), leave(a, hostKey)]);
      assert.deepEqual(replies.map((r) => r.body.status), ["ended", "ended"]);
      assert.equal(ends, 1);
      assert.equal((await read(room))["status"], "removed");
      assert.equal((await makeCallStore(db.client).getSession(room))!.status, "ended");
    });
  });
});
