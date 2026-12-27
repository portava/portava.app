/**
 * Removing somebody from a circle closes their row in its chat. GET /threads/:threadId/messages asks only for an open row.
 *
 * The whole sync used to do it, and never could: it wrote role 'owner', which the CHECK on the real table refuses, and
 * answered null, which nobody looked at. The table here refuses that role as well.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *   node --import tsx/esm --test src/test/circleChatRemoval.test.ts
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _clearTestClient, _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { syncCircleChatMembers as fromLib } from "../lib/chatSync.js";
import { syncCircleChatMembers as fromService } from "../services/groupChatSync.js"; import { subscribe } from "../lib/telegraphEvents.js";
import { threadRoleRefusal } from "./helpers/failClosedSupabase.js";

const [OWNER, BEN, CAM, DAN] = ["a", "b", "c", "d"].map((c) => `${c.repeat(8)}-1111-4111-8111-111111111111`) as [string, string, string, string];
const INVITE = "eeeeeeee-1111-4111-8111-111111111111";
const LEFT = "2026-12-01T00:00:00Z", JOINED = "2026-11-01T00:00:00Z";
type Row = Record<string, any>;
type Op = { table: string; kind: string; n: number };

/** Ben and Cam are in the circle and its chat; Cam left the chat himself; Dan was invited. `fail` answers one statement with an error. */
function world(over: { fail?: (op: Op) => boolean; before?: (op: Op) => void; chat?: Row[]; threads?: Row[] } = {}) {
  const seat = (user_id: string, left_at: string | null = null): Row => ({ thread_id: "chat", user_id, role: "member", joined_at: JOINED, left_at });
  const tables: Record<string, Row[]> = {
    profiles: [OWNER, BEN, CAM, DAN].map((id) => ({ id, name: "N", handle: "n", account_status: "active" })),
    message_threads: over.threads ?? [{ id: "chat", thread_type: "circle", circle_owner_id: OWNER }],
    circle_memberships: [BEN, CAM].map((other_id) => ({ user_id: OWNER, other_id })),
    circle_invites: [BEN, CAM].map((recipient_id) => ({ id: recipient_id, owner_id: OWNER, recipient_id, status: "accepted" })),
    message_thread_members: over.chat ?? [seat(OWNER), seat(BEN), seat(CAM, LEFT)],
  };
  tables.circle_invites!.push({ id: INVITE, owner_id: OWNER, recipient_id: DAN, status: "pending" });
  const counts = new Map<string, number>();
  const from = (table: string) => {
    const tests: Array<(r: Row) => boolean> = [];
    let kind = "select", payload: Row[] = [], ignore = false;
    const run = (): { data: Row[] | null; error: Row | null } => {
      const key = `${table}:${kind}`, n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      over.before?.({ table, kind, n });
      if (over.fail?.({ table, kind, n })) return { data: null, error: { code: "57P01", message: "no answer" } };
      if (kind === "insert" || kind === "upsert" || kind === "update") { const refused = threadRoleRefusal(table, payload); if (refused) return { data: null, error: refused }; }
      const all = (tables[table] ??= []), rows = all.filter((r) => tests.every((t) => t(r)));
      if (kind === "update") for (const r of rows) Object.assign(r, payload[0]);
      if (kind === "delete") tables[table] = all.filter((r) => !rows.includes(r));
      if (kind !== "insert" && kind !== "upsert") return { data: structuredClone(rows), error: null };
      const keys = table === "circle_memberships" ? ["user_id", "other_id"] : ["thread_id", "user_id"];
      const written = payload.filter((row) => {
        const there = all.find((r) => keys.every((k) => r[k] === row[k]));
        if (there && ignore) return false;
        if (there) Object.assign(there, row); else all.push({ ...row });
        return true;
      });
      return { data: structuredClone(written), error: null };
    };
    const q: any = {
      select: () => q, order: () => q, limit: () => q,
      eq: (c: string, v: unknown) => { tests.push((r) => r[c] === v); return q; },
      is: (c: string, v: unknown) => { tests.push((r) => r[c] === v); return q; },
      in: (c: string, v: unknown[]) => { tests.push((r) => v.includes(r[c])); return q; },
      update: (p: Row) => { kind = "update"; payload = [p]; return q; },
      insert: (p: Row | Row[]) => { kind = "insert"; payload = [p].flat(); return q; },
      upsert: (p: Row | Row[], o?: Row) => { kind = "upsert"; payload = [p].flat(); ignore = o?.ignoreDuplicates === true; return q; },
      delete: () => { kind = "delete"; return q; },
      maybeSingle: async () => { const r = run(); return { data: r.data?.[0] ?? null, error: r.error }; },
      single: async () => { const r = run(); return { data: r.data?.[0] ?? null, error: r.error }; },
      then: (done: any, failed: any) => Promise.resolve().then(run).then(done, failed),
    };
    return q;
  };
  const user = { id: OWNER };
  const sc: any = { from, auth: { getUser: async () => ({ data: { user }, error: null }) } };
  return {
    sc, as: (id: string) => { user.id = id; },
    chat: () => Object.fromEntries(tables.message_thread_members!.map((r) => [r.user_id, r.left_at])),
    roles: () => new Set(tables.message_thread_members!.map((r) => r.role)),
    circle: () => tables.circle_memberships!.map((r) => r.other_id), seat: (id: string) => tables.message_thread_members!.find((r) => r.user_id === id)!,
  };
}
type World = ReturnType<typeof world>;

let server: http.Server, base = "";
const logged: string[] = [];
before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { error: (_o: unknown, m: string) => { logged.push(m); }, warn() {}, info() {}, debug() {} }; next(); });
  app.use((await import("../routes/friends.js")).default);
  app.use((await import("../routes/requests.js")).default);
  app.use((await import("../routes/messaging.js")).default);
  await new Promise<void>((done) => { server = app.listen(0, "127.0.0.1", () => done()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => { server.close(); _clearTestClient(); _setTestServiceClient(null); });

async function call(w: World, method: string, path: string, body?: Row) {
  _setTestClient(w.sc, true); _setTestServiceClient(w.sc);
  logged.length = 0;
  const r = await fetch(`${base}${path}`, { method, headers: { authorization: "Bearer t", "content-type": "application/json" }, body: body && JSON.stringify(body) });
  return { status: r.status, body: await r.json() as any };
}
const remove = (w: World) => call(w, "DELETE", `/circles/${OWNER}/members/${BEN}`);

describe("the circle chat sync on a table with the real role rule", () => {
  for (const [name, sync] of [["lib/chatSync", (sc: any) => fromLib(OWNER, sc)], ["services/groupChatSync", (sc: any) => fromService(sc, OWNER)]] as const) {
    it(`${name}: adds the owner to a new chat, and later takes out who is no longer in the circle`, async () => {
      const w = world({ chat: [] });
      assert.equal(await sync(w.sc), "chat");
      assert.deepEqual(w.chat(), { [OWNER]: null, [BEN]: null, [CAM]: null });
      assert.deepEqual(w.roles(), new Set(["member"]), "the circle's host is circle_owner_id, not a role");
      await w.sc.from("circle_memberships").delete().eq("other_id", BEN);
      w.seat(OWNER).role = "admin"; // a row from elsewhere does not stop it
      assert.equal(await sync(w.sc), "chat");
      assert.deepEqual([w.chat()[OWNER], typeof w.chat()[BEN], w.chat()[CAM]], [null, "string", null]);
    });
  }
});

describe("DELETE /circles/:circleOwnerId/members/:memberId and the chat", () => {
  it("closes the removed member's row and touches nobody else's", async () => {
    const w = world();
    assert.deepEqual(await remove(w), { status: 200, body: { status: "removed", memberId: BEN } });
    assert.equal(typeof w.chat()[BEN], "string");
    assert.deepEqual([w.chat()[OWNER], w.chat()[CAM], w.circle()], [null, LEFT, [CAM]], "who left the chat themselves is not brought back");
    assert.deepEqual(logged, []);
  });

  it("ends the invitation, closes the row, ends the membership and looks at the row again, in this order", async () => {
    const order: string[] = []; // circleChatClosedRows.test.ts tries this order against a running sync
    assert.equal((await remove(world({ before: (op) => { if (op.kind !== "select") order.push(`${op.table}:${op.kind}`); } }))).status, 200);
    assert.deepEqual(order, ["circle_invites:update", "message_thread_members:update", "circle_memberships:delete", "message_thread_members:update"]);
  });

  it("an earlier exit of the removed member keeps its time, and a circle without a chat is no obstacle", async () => {
    const w = world();
    w.seat(BEN).left_at = LEFT;
    assert.equal((await remove(w)).status, 200);
    assert.equal(w.chat()[BEN], LEFT);
    assert.equal((await remove(world({ threads: [] }))).status, 200);
  });

  for (const [name, table, kind] of [["the chat cannot be read", "message_threads", "select"], ["the row cannot be closed", "message_thread_members", "update"]]) {
    it(`${name}: refuses, says so in the log, and the owner can try again`, async () => {
      let down = true;
      const w = world({ fail: (op) => down && op.table === table && op.kind === kind });
      const r = await remove(w);
      assert.deepEqual([r.status, r.body.error, r.body.retryable], [503, "degraded_unavailable", true]);
      assert.deepEqual([w.chat()[BEN], w.circle()], [null, [BEN, CAM]]);
      assert.equal(logged.length, 1);
      down = false;
      assert.equal((await remove(w)).status, 200);
      assert.deepEqual([typeof w.chat()[BEN], w.circle()], ["string", [CAM]]);
    });
  }

  it("a sync that opened the row again before the membership was gone does not keep it open", async () => {
    const w: World = world({ before: (op) => { if (op.table === "circle_memberships" && op.kind === "delete") w.seat(BEN).left_at = null; } });
    assert.equal((await remove(w)).status, 200);
    assert.equal(typeof w.chat()[BEN], "string");
  });

  it("when that second look fails, the removal stands and the log says that the chat may be open", async () => {
    const w = world({ fail: (op) => op.table === "message_thread_members" && op.kind === "update" && op.n === 2 });
    assert.equal((await remove(w)).status, 200);
    assert.match(logged.join(), /the removed member may retain chat access/);
  });

  describe("on the live stream", () => {
    /** Who hears what while `work` runs. CAM left the chat himself and DAN never was in it. */
    const heardDuring = async (work: () => Promise<unknown>): Promise<string[]> => {
      const heard: string[] = [], who = { OWNER, BEN, CAM, DAN };
      const stops = Object.entries(who).map(([name, id]) => subscribe(id, (e) => { heard.push(`${name} ${e.type} ${e.threadId} ${e.payload?.userId === BEN}`); }));
      try { await work(); await new Promise((done) => setTimeout(done, 20)); } finally { for (const stop of stops) stop(); }
      return heard.sort();
    };
    const TOLD = ["BEN member.left chat true", "OWNER member.left chat true"];

    it("the removed person and who is still in the chat are told once, when the membership is gone; nobody else is", async () => {
      const w = world();
      let members: string[] | null = null;
      const stop = subscribe(BEN, () => { members = w.circle(); });
      try { assert.deepEqual(await heardDuring(async () => assert.equal((await remove(w)).status, 200)), TOLD); } finally { stop(); }
      assert.deepEqual(members, [CAM], "a phone that reads the circle again at this moment must not find itself in it");
    });

    it("the chat was closed but the membership stayed: they are out of the chat, so that is told; the next try has nothing new to tell", async () => {
      let down = true;
      const w = world({ fail: (op) => down && op.table === "circle_memberships" && op.kind === "delete" });
      assert.deepEqual(await heardDuring(async () => assert.equal((await remove(w)).status, 500)), TOLD);
      down = false;
      assert.deepEqual(await heardDuring(async () => assert.equal((await remove(w)).status, 200)), []);
    });

    it("nothing is told when nothing was closed: they had left the chat, there is none, or the removal was refused", async () => {
      const left = world();
      left.seat(BEN).left_at = LEFT;
      for (const w of [left, world({ threads: [] }), world({ fail: (op) => op.table === "message_thread_members" && op.kind === "update" })]) {
        assert.deepEqual(await heardDuring(() => remove(w)), []);
      }
    });
  });
});

for (const path of [`/circle-invites/${INVITE}/accept`, `/me/requests/circle_invite/${INVITE}/accept`]) describe(`POST ${path.replace(INVITE, ":id")} and the chat`, () => {
  const accept = async (w: World) => {
    w.as(DAN);
    const r = await call(w, "POST", path);
    await new Promise((done) => setTimeout(done, 20)); // the sync is not awaited
    return r.status;
  };
  it("puts the new member into the chat", async () => {
    const w = world();
    assert.equal(await accept(w), 200);
    assert.deepEqual([w.chat()[DAN], logged], [null, []]);
    assert.equal(w.chat()[CAM], LEFT, "who left the chat stays out of it when somebody else accepts");
  });
  it("a member who was removed, invited again and accepts is in the chat again", async () => {
    const w = world();
    assert.equal((await remove(w)).status, 200);
    w.seat(BEN).left_at = LEFT; // the removal was some time ago
    const invited = await call(w, "POST", "/circle-invites", { recipientId: BEN });
    assert.deepEqual([invited.status, invited.body.reactivated, w.chat()[BEN]], [200, true, LEFT]);
    w.as(BEN);
    assert.equal((await call(w, "POST", path.replace(INVITE, invited.body.inviteId))).status, 200);
    await new Promise((done) => setTimeout(done, 20));
    assert.deepEqual([w.chat()[BEN], w.chat()[CAM], logged], [null, LEFT, []]);
    assert.ok(w.seat(BEN).joined_at > LEFT, "a new interval starts");
  });
  it("a sync that answers null is logged, not lost", async () => {
    const w = world({ fail: (op) => op.table === "message_threads" });
    assert.equal(await accept(w), 200);
    assert.deepEqual(logged, ["syncCircleChatMembers failed"]);
  });
});

describe("GET /circles/:circleOwnerId/chat as the app reaches it (routes/messaging.ts)", () => {
  it("who left may come back by opening the chat; anybody else opening it brings nobody back", async () => {
    const w = world();
    assert.equal((await call(w, "GET", `/circles/${OWNER}/chat`)).status, 200);
    assert.equal(w.chat()[CAM], LEFT);
    w.as(CAM);
    assert.equal((await call(w, "GET", `/circles/${OWNER}/chat`)).status, 200);
    assert.deepEqual([w.chat()[CAM], w.seat(CAM).joined_at > LEFT], [null, true]);
  });
});
