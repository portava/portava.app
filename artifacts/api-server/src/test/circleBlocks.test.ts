/**
 * CB111, CB118, CB119 — a trusted circle and its chat across a block, and an acceptance that fails halfway.
 *
 * The database is one list of statements that run one after the other; other work can run before each of them, so a block
 * is tried at every point of an acceptance and of both syncs.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *   node --import tsx/esm --test src/test/circleBlocks.test.ts
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _clearTestClient, _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { syncCircleChatMembers as fromLib, syncCircleChatSoon } from "../lib/chatSync.js";
import { acceptCircleInvite, circleInviteBarred, endCircleStanding, endCircleStandingSoon, enterCircle } from "../lib/circleStanding.js";
import { syncCircleChatMembers as fromService } from "../services/groupChatSync.js";
import { ANA, BEN, CAM, DAN, DIRECTIONS, INVITE, JOINED, LEFT, UNKNOWN, world, type Row, type World } from "./helpers/circleWorld.js";

let server: http.Server, base = "";
const logged: string[] = [];
const log = { error: (_o: unknown, m: string) => { logged.push(m); }, warn() {}, info() {}, debug() {} };
before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = log; next(); });
  for (const name of ["friends", "requests", "blocks", "messaging"]) app.use((await import(`../routes/${name}.js`)).default);
  await new Promise<void>((done) => { server = app.listen(0, "127.0.0.1", () => done()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => { server.close(); _clearTestClient(); _setTestServiceClient(null); });

async function call(w: World, who: string, method: string, path: string, body?: Row) {
  w.as(who); _setTestClient(w.sc, true); _setTestServiceClient(w.sc);
  logged.length = 0; w.writes.length = 0;
  // The in-memory interleavings can outlast the server's keep-alive window
  // while the event loop is busy. Give each request a fresh loopback socket.
  const r = await fetch(`${base}${path}`, {
    method, headers: { authorization: "Bearer t", "content-type": "application/json", connection: "close" },
    body: body && JSON.stringify(body),
  });
  return { status: r.status, body: await r.json() as any };
}
const later = (ms = 20) => new Promise((done) => setTimeout(done, ms));
const PATHS = [(id: string) => `/circle-invites/${id}/accept`, (id: string) => `/me/requests/circle_invite/${id}/accept`];

for (const path of PATHS) describe(`POST ${path(":id")}`, () => {
  for (const [who, by, whom] of DIRECTIONS) {
    it(`${who}: the answer of an invitation that does not exist, and nothing is written`, async () => {
      const w = world();
      w.block(by, whom);
      const r = await call(w, BEN, "POST", path(INVITE));
      assert.deepEqual([w.writes, w.invite().status], [[], "pending"]);
      assert.deepEqual(r, await call(world(), BEN, "POST", path(UNKNOWN)));
      assert.equal(r.status, 404);
      await later();
      assert.deepEqual([w.inCircle(BEN), w.seat(BEN)], [false, undefined]);
    });
  }

  it("blocks that cannot be read: a 503 that may be repeated, and nothing is written", async () => {
    const w = world({ fail: (op) => op.table === "blocks" });
    const r = await call(w, BEN, "POST", path(INVITE));
    assert.deepEqual([r.status, r.body.error, r.body.retryable, w.writes], [503, "degraded_unavailable", true, []]);
    await later();
    assert.equal(w.seat(BEN), undefined);
  });

  it("control: without a block the person is in the circle and in its chat", async () => {
    const w = world();
    assert.deepEqual(await call(w, BEN, "POST", path(INVITE)), { status: 200, body: { status: "accepted", ownerId: ANA } });
    await later();
    assert.deepEqual([w.invite().status, w.inCircle(BEN), w.open(BEN), logged], ["accepted", true, true, []]);
  });

  it("the membership cannot be written: an error, the invitation is still open, and the next attempt completes it (CB119)", async () => {
    const w = world({ fail: (op) => op.table === "circle_memberships" && op.kind === "upsert" && op.n === 1 });
    const r = await call(w, BEN, "POST", path(INVITE));
    assert.deepEqual([r.status, r.body.error, w.invite().status, w.inCircle(BEN)], [500, "db_error", "pending", false]);
    assert.equal((await call(w, BEN, "POST", path(INVITE))).status, 200);
    await later();
    assert.deepEqual([w.invite().status, w.inCircle(BEN), w.open(BEN)], ["accepted", true, true]);
  });

  it("the chat cannot be read once: the person gets the chat without anybody else opening it (CB118)", async () => {
    const w = world({ fail: (op) => op.table === "message_thread_members" && op.kind === "select" && op.n === 1 });
    assert.equal((await call(w, BEN, "POST", path(INVITE))).status, 200);
    await later();
    assert.deepEqual([w.open(BEN), logged], [false, ["syncCircleChatMembers failed"]]);
    await later(700);
    assert.equal(w.open(BEN), true);
  });
});

/** An acceptance that the database left halfway: its outage begins with the second look at the blocks, or the mark alone fails. */
const halfway = async (path: (id: string) => string, outage: "from the second look on" | "of the mark") => {
  let down = true, looked = 0;
  const w = world({ fail: (op) => {
    if (!down) return false;
    if (outage === "of the mark") return op.table === "circle_invites" && op.kind === "update";
    if (op.table === "blocks") looked += 1;
    return looked > 2 && !(op.table === "blocks" && looked <= 2); // the first look reads both directions
  } });
  const r = await call(w, BEN, "POST", path(INVITE));
  assert.ok([500, 503].includes(r.status), `${r.status}`);
  await later();
  down = false;
  return w;
};

describe("an acceptance that was left halfway", () => {
  for (const path of PATHS) for (const again of PATHS) {
    it(`${path(":id")} loses the database at the second look: the next attempt at ${again(":id")} ends in the circle and its chat`, async () => {
      const w = await halfway(path, "from the second look on");
      assert.deepEqual([w.invite().status, w.inCircle(BEN), w.open(BEN)], ["accepted", true, false], "the case: all written, and no answer that says so");
      assert.deepEqual(await call(w, BEN, "POST", again(INVITE)), { status: 200, body: { status: "accepted", ownerId: ANA } });
      await later();
      assert.deepEqual([w.invite().status, w.inCircle(BEN), w.open(BEN)], ["accepted", true, true]);
    });
  }
  for (const path of PATHS) {
    it(`${path(":id")}: the next attempt looks at the block, and at who is really in the circle`, async () => {
      for (const [, by, whom] of DIRECTIONS) {
        const w = await halfway(path, "from the second look on");
        w.block(by, whom);
        assert.equal((await call(w, BEN, "POST", path(INVITE))).status, 404);
        assert.deepEqual([w.invite().status, w.inCircle(BEN), w.open(BEN)], ["cancelled", false, false]);
      }
      let down = "blocks";
      const w = world({ fail: (op) => op.table === down });
      w.join(BEN);
      for (down of ["blocks", "circle_memberships"]) {
        const r = await call(w, BEN, "POST", path(INVITE));
        assert.deepEqual([r.status, r.body.retryable, w.writes], [503, true, []], down);
      }
      down = "";
      w.tables.circle_memberships = [];
      const r = await call(w, BEN, "POST", path(INVITE));
      assert.deepEqual([r.status, r.body.message, w.inCircle(BEN)], [400, "Invite is already accepted", false], "nobody is brought back into a circle");
      assert.equal((await call(w, DAN, "POST", path(INVITE))).status, 403, "somebody else learns nothing");
    });
  }

  const CLOSED = [
    ["cancelled", ANA, (id: string) => `/me/requests/circle_invite/${id}/cancel`],
    ["declined", BEN, (id: string) => `/me/requests/circle_invite/${id}/decline`],
    ["declined", BEN, (id: string) => `/circle-invites/${id}/decline`],
  ] as const;
  for (const [status, who, close] of CLOSED) {
    for (const path of PATHS) it(`${path(":id")} fails at the mark, then POST ${close(":id")}: nothing of it stays`, async () => {
      const w = await halfway(path, "of the mark");
      assert.deepEqual([w.invite().status, w.inCircle(BEN)], ["pending", true], "the case");
      w.tables.message_thread_members!.push({ thread_id: "chat", user_id: BEN, role: "member", joined_at: JOINED, left_at: null });
      assert.deepEqual(await call(w, who, "POST", close(INVITE)), { status: 200, body: { status } });
      assert.deepEqual([w.invite().status, w.inCircle(BEN), w.open(BEN), w.inCircle(CAM), w.open(CAM)], [status, false, false, true, true]);
    });

    it(`POST ${close(":id")}: the leftover cannot be ended: a 503, and the next attempt ends it`, async () => {
      for (const table of ["circle_memberships", "message_thread_members"]) for (const kind of ["select", "delete", "update"]) {
        let down = true;
        const w = world({ fail: (op) => down && op.table === table && op.kind === kind });
        w.join(BEN);
        Object.assign(w.invite(), { status: "pending", responded_at: null });
        const r = await call(w, who, "POST", close(INVITE));
        if (r.status !== 200) {
          assert.deepEqual([r.status, r.body.error, r.body.retryable], [503, "degraded_unavailable", true]);
          down = false;
          assert.equal((await call(w, who, "POST", close(INVITE))).status, 200);
        }
        assert.deepEqual([w.invite().status, w.inCircle(BEN), w.open(BEN)], [status, false, false], `${table} ${kind}`);
      }
    });

    it(`POST ${close(":id")}, while the other accepts, at every point: the invitation, the circle and the chat agree`, async () => {
      const accept = async (w: World) => {
        const refused = await acceptCircleInvite(w.sc, w.sc, { id: INVITE, owner_id: ANA, recipient_id: BEN, status: "pending" }, log);
        if (!refused) await syncCircleChatSoon(ANA, w.sc, log, []);
        return refused;
      };
      const ends = new Set<string>();
      for (let at = 0; at < 8; at += 1) {
        const w = world();
        let answer: any, accepted: unknown = "not run";
        await w.during(async () => { answer = await call(w, who, "POST", close(INVITE)); }, async (n) => { if (n === at) accepted = await accept(w); });
        const yes = w.invite().status === "accepted";
        if (yes) assert.deepEqual([answer.status, answer.body.message], [400, "Invite is already accepted"]); else assert.deepEqual([answer.status, w.invite().status], [200, status]);
        assert.deepEqual([w.inCircle(BEN), w.open(BEN), accepted === null], [yes, yes, yes], `before statement ${at}`);
        ends.add(w.invite().status);
        if (accepted === "not run") break;
      }
      assert.deepEqual(ends, new Set(["accepted", status]), "both orders happened");
    });

    it(`POST ${close(":id")}: an accepted, a missing and an unreadable invitation get true answers`, async () => {
      const member = world();
      member.join(BEN);
      const r = await call(member, who, "POST", close(INVITE));
      assert.deepEqual([r.status, r.body.message, member.inCircle(BEN), member.open(BEN), member.writes], [400, "Invite is already accepted", true, true, []]);
      assert.equal((await call(world(), who, "POST", close(UNKNOWN))).status, 404);
      const down = await call(world({ fail: (op) => op.table === "circle_invites" && op.kind === "select" }), who, "POST", close(INVITE));
      assert.deepEqual([down.status, down.body.retryable], [503, true]);
      assert.equal((await call(world(), DAN, "POST", close(INVITE))).status, 403);
    });
  }
});

describe("the age limit of the circle, whichever way the invitation is accepted", () => {
  const limited = (birth: string | null, over: Parameters<typeof world>[0] = {}) => {
    const w = world(over);
    w.tables.circle_age_settings = [{ owner_id: ANA, age_limit_enabled: true, min_age: 30, max_age: 40 }];
    w.tables.profiles!.find((p) => p.id === BEN)!.date_of_birth = birth;
    return w;
  };
  const born = (age: number) => `${new Date().getUTCFullYear() - age}-01-01`;
  const INVITEDS = ["circle_memberships:upsert", "circle_invites:update"];
  for (const path of PATHS) {
    it(`POST ${path(":id")}: outside the limit 403 and nothing written; unreadable 503; inside it 200`, async () => {
      for (const birth of [born(20), born(50), null]) {
        const w = limited(birth), r = await call(w, BEN, "POST", path(INVITE));
        assert.deepEqual([r.status, r.body.error, typeof r.body.reason, typeof r.body.message], [403, "age_not_eligible", "string", "string"]);
        await later();
        assert.deepEqual([w.writes, w.invite().status, w.inCircle(BEN)], [["age_limit_audit_log:insert"], "pending", false]);
        const { actor_user_id, target_type, target_id, action, reason } = w.tables.age_limit_audit_log![0]!;
        assert.deepEqual([actor_user_id, target_type, target_id, action, reason], [BEN, "circle", ANA, "circle_invite_accept_blocked", r.body.reason]);
      }
      const down = limited(born(35), { fail: (op) => op.table === "circle_age_settings" }), r = await call(down, BEN, "POST", path(INVITE));
      assert.deepEqual([r.status, r.body.retryable, down.writes], [503, true, []]);
      const inside = limited(born(35));
      assert.equal((await call(inside, BEN, "POST", path(INVITE))).status, 200);
      assert.deepEqual(inside.writes.slice(0, 2), INVITEDS);
    });
  }
});

describe("the badge", () => {
  const badge = async (w: World) => { const r = await call(w, BEN, "GET", "/me/unread-counts"); return [r.status, r.body.notifications, r.body.degraded ?? []]; };
  it("counts a circle invitation, but not across a block, and says when it cannot know", async () => {
    assert.deepEqual(await badge(world()), [200, 1, []], "control");
    for (const [who, by, whom] of DIRECTIONS) {
      const w = world();
      w.tables.circle_invites!.push({ id: "dan", owner_id: DAN, recipient_id: BEN, status: "pending", created_at: JOINED });
      w.block(by, whom);
      assert.deepEqual(await badge(w), [200, 1, []], `${who}: only the invitation of somebody else`);
    }
    const [status, notifications, degraded] = await badge(world({ fail: (op) => op.table === "blocks" }));
    assert.deepEqual([status, notifications], [200, 0]);
    assert.ok(degraded.includes("notifications"));
  });
});

describe("other work between the statements of an acceptance", () => {
  const accept = async (w: World) => {
    const inv = { ...w.invite(), id: INVITE, owner_id: ANA, recipient_id: BEN };
    const refused = await circleInviteBarred(w.sc, inv) ?? await enterCircle(w.sc, inv);
    if (!refused) await syncCircleChatSoon(ANA, w.sc, log, []);
    return refused;
  };
  for (const [who, by, whom] of DIRECTIONS) {
    it(`${who} at any point: nobody is left in the circle or its chat`, async () => {
      const total = await (async (w: World) => w.during(() => accept(w)))(world());
      assert.ok(total > 10);
      for (let at = 0; at <= total; at += 1) for (let end = at; end <= total; end += 1) {
        const w = world();
        const steps = [() => { w.block(by, whom); return Promise.resolve(); }, async () => { await endCircleStanding(w.sc, ANA, BEN); await endCircleStanding(w.sc, BEN, ANA); }];
        let did = 0;
        await w.during(() => accept(w), async (n) => { if (n === at) { did = 1; await steps[0]!(); } if (n === end && did) { did = 2; await steps[1]!(); } });
        for (const step of steps.slice(did)) await step(); // what is left of the block, after the acceptance
        assert.deepEqual([w.inCircle(BEN), w.open(BEN), w.invite().status, w.inCircle(CAM), w.open(CAM)], [false, false, "cancelled", true, true], `blocked before statement ${at}, ended before ${end}`);
      }
    });
  }

  it("a block that lands before the second look is found even when its own clean-up fails", async () => {
    let looks = 0;
    for (let at = 0; at < 30; at += 1) {
      const w = world();
      let barred: any;
      await w.during(async () => { barred = await accept(w); }, async (n) => { if (n === at) w.block(ANA, BEN); });
      if (!barred) break;
      looks += 1;
      assert.deepEqual([barred.code, w.inCircle(BEN), w.open(BEN)], ["not_found", false, false], `before statement ${at}`);
    }
    assert.ok(looks >= 5, "the check, both writes and the second look");
  });

  it("the second look has no answer: the invitation is open again, and the next attempt completes it", async () => {
    let down = true;
    const w = world({ fail: (op) => down && op.table === "blocks" && op.n > 2 });
    assert.equal((await accept(w))?.code, "degraded_unavailable");
    assert.deepEqual([w.invite().status, w.invite().responded_at, w.inCircle(BEN), w.open(BEN)], ["pending", null, false, false]);
    down = false;
    assert.equal(await accept(w), null);
    assert.deepEqual([w.inCircle(BEN), w.open(BEN)], [true, true]);
  });

  it("cancelled by the owner meanwhile: not in the circle; accepted twice at once: in it", async () => {
    const cancelled = world(), twice = world();
    let answer: any;
    await cancelled.during(async () => { answer = await accept(cancelled); }, async (n) => { if (n === 2) cancelled.invite().status = "cancelled"; });
    assert.deepEqual([answer.code, cancelled.inCircle(BEN), cancelled.invite().status], ["not_found", false, "cancelled"]);
    await twice.during(async () => { answer = await accept(twice); }, async (n) => { if (n === 2) await accept(twice); });
    assert.deepEqual([answer.message, twice.inCircle(BEN), twice.open(BEN)], ["Invite is already accepted", true, true]);
  });
});

for (const [name, sync] of [["lib/chatSync", (sc: any, by?: string) => fromLib(ANA, sc, by)], ["services/groupChatSync", (sc: any, by?: string) => fromService(sc, ANA, by)]] as const) {
  describe(`${name} across a block with the circle's owner`, () => {
    const errors = console.error;
    before(() => { console.error = () => {}; });
    after(() => { console.error = errors; });
    for (const [who, by, whom] of DIRECTIONS) {
      it(`${who}: seats nobody, opens nothing, not even for the person who asks, and closes an open row`, async () => {
        for (const start of ["no row", "closed", "open"]) for (const openedBy of [undefined, BEN]) {
          const w = world();
          w.join(BEN, start === "closed" ? LEFT : null);
          if (start === "no row") w.tables.message_thread_members!.pop();
          w.invite().responded_at = "2026-12-20T00:00:00.000Z"; // newer than the exit: without the block it opens the row
          const free = structuredClone(w.tables);
          w.block(by, whom);
          assert.equal(await sync(w.sc, openedBy), "chat");
          assert.deepEqual([w.open(BEN), w.open(CAM), w.open(ANA)], [false, true, true], start);
          if (start !== "open") assert.equal(w.seat(BEN)?.left_at, start === "closed" ? LEFT : undefined);
          Object.assign(w.tables, free);
          assert.equal(await sync(w.sc, openedBy), "chat");
          assert.equal(w.open(BEN), true, `control, without the block: ${start}`);
        }
      });
    }

    it("a block at any point of the sync: the row is closed in the end", async () => {
      const make = () => { const w = world(); w.join(BEN); w.tables.message_thread_members!.pop(); return w; };
      const total = await (async (w: World) => w.during(() => sync(w.sc)))(make());
      for (let at = 0; at <= total; at += 1) for (let end = at; end <= total; end += 1) {
        const w = make();
        let did = 0;
        await w.during(() => sync(w.sc), async (n) => { if (n === at) { did = 1; w.block(ANA, BEN); } if (n === end && did) { did = 2; await endCircleStanding(w.sc, ANA, BEN); } });
        if (did < 1) w.block(ANA, BEN);
        if (did < 2) await endCircleStanding(w.sc, ANA, BEN);
        assert.deepEqual([w.open(BEN), w.open(CAM)], [false, true], `blocked before statement ${at}, ended before ${end}`);
      }
    });

    it("blocks that cannot be read: nobody is seated and the failure is reported", async () => {
      const w = world({ fail: (op) => op.table === "blocks" });
      w.join(BEN); w.tables.message_thread_members!.pop();
      assert.equal(await Promise.resolve(sync(w.sc)).catch(() => null), null);
      assert.deepEqual([w.seat(BEN), w.open(CAM)], [undefined, true]);
    });
  });
}

describe("POST /users/:userId/block", () => {
  const mine = (w: World) => { w.tables.circle_invites!.push({ id: "own", owner_id: BEN, recipient_id: ANA, status: "pending", created_at: JOINED }); return w; };
  for (const [by, whom] of [[ANA, BEN], [BEN, ANA]] as const) {
    it(`cancels the pending circle invitations in both directions (${by === ANA ? "the owner" : "the invited person"} blocks)`, async () => {
      const w = mine(world());
      const r = await call(w, by, "POST", `/users/${whom}/block`);
      assert.deepEqual([r.status, r.body.cleanup], [200, { complete: true }]);
      assert.deepEqual(["cam", INVITE, "own"].map((id) => w.invite(id).status), ["accepted", "cancelled", "cancelled"]);
    });
    it(`ends an existing membership and the open chat row (${by === ANA ? "the owner" : "the member"} blocks)`, async () => {
      const w = world();
      w.join(BEN);
      assert.deepEqual((await call(w, by, "POST", `/users/${whom}/block`)).body.cleanup, { complete: true });
      assert.deepEqual([w.inCircle(BEN), w.open(BEN), w.invite().status], [false, false, "cancelled"]);
      assert.deepEqual([w.inCircle(CAM), w.open(CAM), w.open(ANA)], [true, true, true], "nobody else is touched");
    });
  }
  for (const table of ["circle_invites", "circle_memberships", "message_thread_members"]) {
    it(`${table} cannot be written: the block stands and the answer names the step`, async () => {
      const w = world({ fail: (op) => op.table === table && op.kind !== "select" });
      w.join(BEN);
      const r = await call(w, ANA, "POST", `/users/${BEN}/block`);
      assert.deepEqual([r.status, r.body.blocked, r.body.cleanup.complete, r.body.cleanup.residual.includes("circle_own")], [200, true, false, true]);
      assert.equal(logged.length > 0, true);
      if (table !== "message_thread_members") assert.equal(w.open(BEN), false, "the chat is closed whatever happens to the rest");
    });
  }
});

describe("the clean-up of a block that failed", () => {
  for (const [by, whom] of [[ANA, BEN], [BEN, ANA]] as const) for (const table of ["circle_invites", "circle_memberships", "message_thread_members"]) {
    it(`is repeated after the answer (${by === ANA ? "the owner" : "the member"} blocks, ${table} could not be written)`, async () => {
      let down = true;
      const w = world({ fail: (op) => down && op.table === table && op.kind !== "select" });
      w.join(BEN);
      const r = await call(w, by, "POST", `/users/${whom}/block`);
      assert.deepEqual([r.status, r.body.cleanup.complete], [200, false]);
      down = false;
      await later(700);
      assert.deepEqual([w.invite().status, w.inCircle(BEN), w.open(BEN), w.inCircle(CAM), w.open(CAM)], ["cancelled", false, false, true, true]);
    });
  }
  it("is repeated as often as there are waits, logs each failure and never rejects", async () => {
    const w = world({ fail: (op) => op.table === "circle_memberships" });
    w.block(ANA, BEN);
    logged.length = 0;
    await endCircleStandingSoon(w.sc, ANA, BEN, log, [1, 1, 1]);
    assert.equal(logged.length, 3);
  });
  it("does not end what the two agreed on after the block was lifted, and does nothing on a guess", async () => {
    const free = world(), unknown = world({ fail: (op) => op.table === "blocks" });
    for (const w of [free, unknown]) { w.join(BEN); await endCircleStandingSoon(w.sc, ANA, BEN, log, [1]); assert.deepEqual([w.inCircle(BEN), w.open(BEN), w.writes], [true, true, []]); }
  });
});

describe("DELETE /circles/:circleOwnerId/members/:memberId, while an acceptance is not finished", () => {
  const REMOVE = `/circles/${ANA}/members/${BEN}`;
  const alone = (w: World) => [w.inCircle(BEN), w.open(BEN), w.inCircle(CAM), w.open(CAM)];
  for (const path of PATHS) {
    it(`${path(":id")} fails at the mark: after the removal the old invitation does not put the person back`, async () => {
      const w = await halfway(path, "of the mark");
      assert.deepEqual([w.invite().status, w.inCircle(BEN)], ["pending", true], "the case");
      assert.deepEqual([(await call(w, ANA, "DELETE", REMOVE)).status, w.invite().status, alone(w)], [200, "cancelled", [false, false, true, true]]);
      for (const again of PATHS) {
        const r = await call(w, BEN, "POST", again(INVITE));
        assert.deepEqual([r.status, r.body.message, w.writes.filter((write) => !write.endsWith("_members:update"))], [400, "Invite is already cancelled", []], "at most a chat row is closed");
      }
      await later();
      assert.deepEqual(alone(w), [false, false, true, true]);
      assert.equal((await call(w, ANA, "POST", "/circle-invites", { recipientId: BEN })).body.status, "pending", "the owner may invite again");
    });
  }
  const accept = async (w: World) => {
    const refused = await acceptCircleInvite(w.sc, w.sc, { id: INVITE, owner_id: ANA, recipient_id: BEN, status: "pending" }, log);
    if (!refused) await syncCircleChatSoon(ANA, w.sc, log, []);
    return refused;
  };
  it("the removal at any point of an acceptance: whoever was removed is out, with no invitation to come back by", async () => {
    const answers = new Set<number>();
    for (let at = 0; at < 40; at += 1) {
      const w = world();
      let removed: any;
      await w.during(() => accept(w), async (n) => { if (n === at) removed = await call(w, ANA, "DELETE", REMOVE); });
      if (!removed) break;
      answers.add(removed.status);
      if (removed.status === 200) assert.deepEqual([w.invite().status, alone(w)], ["cancelled", [false, false, true, true]], `before statement ${at}`);
      else assert.deepEqual([removed.status, w.invite().status, w.inCircle(BEN)], [404, "accepted", true], `before statement ${at}: nobody to remove yet`);
    }
    assert.deepEqual([...answers].sort(), [200, 404], "both orders happened");
  });
  it("the acceptance again, at any point of the removal of a half-finished one: never in the circle on a cancelled invitation", async () => {
    const ends = new Set<boolean>();
    for (let at = 0; at < 40; at += 1) {
      const w = await halfway(PATHS[0]!, "of the mark");
      let accepted: unknown = "not run", removed: any;
      await w.during(async () => { removed = await call(w, ANA, "DELETE", REMOVE); }, async (n) => { if (n === at) accepted = await accept(w); });
      if (accepted === "not run") break;
      assert.deepEqual([removed.status, w.invite().status, alone(w)], [200, "cancelled", [false, false, true, true]], `before statement ${at}`);
      ends.add(accepted === null);
    }
    assert.equal(ends.size, 2, "both orders happened");
  });
});

it("an id in capitals is the same person: no invitation across a block, and none to oneself", async () => {
  for (const [, by, whom] of DIRECTIONS) {
    const w = world(); w.tables.circle_invites!.pop(); w.block(by, whom);
    const r = await call(w, ANA, "POST", "/circle-invites", { recipientId: BEN.toUpperCase() });
    assert.deepEqual([r.status, r.body.error, w.writes], [403, "forbidden", []]);
  }
  const w = world();
  assert.deepEqual([(await call(w, ANA, "POST", "/circle-invites", { recipientId: ANA.toUpperCase() })).status, w.writes], [400, []]);
});

describe("the pause after a declined circle invitation", () => {
  const DECLINES = [`/circle-invites/${INVITE}/decline`, `/me/requests/circle_invite/${INVITE}/decline`];
  const invite = (w: World, whom = BEN) => call(w, ANA, "POST", "/circle-invites", { recipientId: whom });
  const pause = (w: World) => w.tables.user_interaction_cooldowns ?? [];
  const NOW = "You cannot invite this person to your circle right now.";
  for (const decline of DECLINES) {
    it(`${decline.replace(INVITE, ":id")}: no new invitation for 48 hours, and the refusal has the words of the one across a block`, async () => {
      const w = world(), from = Date.now();
      assert.deepEqual(await call(w, BEN, "POST", decline), { status: 200, body: { status: "declined" } });
      assert.deepEqual(pause(w).map((r) => [r.user_id, r.target_user_id, r.cooldown_type]), [[ANA, BEN, "circle_invite"]]);
      const hours = (Date.parse(pause(w)[0]!.expires_at) - from) / 3_600_000;
      assert.ok(hours >= 48 && hours < 48.1, `${hours}`);
      const r = await invite(w);
      assert.deepEqual([r.status, r.body.error, r.body.message, w.invite().status, w.writes], [403, "forbidden", NOW, "declined", []]);
      for (const [, by, whom] of DIRECTIONS) { const blocked = world(); blocked.block(by, whom); assert.deepEqual(await invite(blocked), r, "the words are the same across a block"); }
      assert.equal((await invite(w, DAN)).status, 201, "others can be invited");
      pause(w)[0]!.expires_at = new Date(Date.now() - 1000).toISOString();
      w.invite().responded_at = new Date(Date.now() - 48 * 3_600_000 - 1000).toISOString(); // both say when it was declined
      const after = await invite(w);
      assert.deepEqual([after.status, after.body.status, w.invite().status], [200, "pending", "pending"]);
    });
    it(`${decline.replace(INVITE, ":id")}: declining again does not make the pause longer; one that cannot be written does not undo the decline`, async () => {
      const w = world();
      await call(w, BEN, "POST", decline);
      pause(w)[0]!.expires_at = "2026-01-01T00:00:00.000Z";
      assert.equal((await call(w, BEN, "POST", decline)).status, 200);
      assert.equal(pause(w)[0]!.expires_at, "2026-01-01T00:00:00.000Z");
      const down = world({ fail: (op) => op.table === "user_interaction_cooldowns" });
      assert.equal((await call(down, BEN, "POST", decline)).status, 200);
      assert.equal(down.invite().status, "declined");
    });
    it(`${decline.replace(INVITE, ":id")}: the 48 hours hold when their own row could not be written, and end when they are over`, async () => {
      let failed = 0;
      const w = world({ fail: (op) => op.table === "user_interaction_cooldowns" && op.kind !== "select" && failed++ === 0 });
      assert.equal((await call(w, BEN, "POST", decline)).status, 200);
      assert.deepEqual([failed, pause(w)], [1, []], "the case: the row is not there");
      const r = await invite(w), inTime = world();
      await call(inTime, BEN, "POST", decline);
      assert.deepEqual([r, w.invite().status], [await invite(inTime), "declined"]);
      w.invite().responded_at = new Date(Date.now() - 49 * 3_600_000).toISOString();
      const later = await invite(w);
      assert.deepEqual([later.status, later.body.status, w.invite().status], [200, "pending", "pending"]);
    });
    it(`${decline.replace(INVITE, ":id")}: invited again between any two statements of the decline, the invitation stays declined; and declined between any two of the invitation`, async () => {
      let runs = 0;
      for (const first of ["decline", "invite"]) for (let at = 0; at < 40; at += 1) {
        const w = world();
        if (first === "invite") Object.assign(w.invite(), { status: "cancelled" }); // reopened by the invitation, and declined at once
        let ran = false, answered: Promise<unknown> = Promise.resolve();
        const one = () => (first === "decline" ? call(w, BEN, "POST", decline) : invite(w));
        const other = async () => { if (first === "decline") await invite(w); else if (w.invite().status === "cancelled") Object.assign(w.invite(), { status: "declined", responded_at: new Date().toISOString() }); else await call(w, BEN, "POST", decline); };
        await w.during(one, async (n) => { if (n === at) { ran = true; answered = other(); await answered; w.as(first === "decline" ? BEN : ANA); } });
        if (!ran) break;
        await answered; // the notice of an invitation goes out after its answer: a decline in between has to be answered too
        runs += 1;
        assert.equal(w.invite().status, "declined", `${first}, before statement ${at}`);
      }
      assert.ok(runs > 6, `${runs}`);
    });
  }
  it("a pause that cannot be read: a 503 that may be repeated, and no invitation, neither the old one nor a new one", async () => {
    for (const old of [true, false]) {
      const w = world({ fail: (op) => op.table === "user_interaction_cooldowns" });
      if (old) w.invite().status = "declined"; else w.tables.circle_invites!.pop();
      const r = await invite(w);
      assert.deepEqual([r.status, r.body.error, r.body.retryable, w.writes], [503, "degraded_unavailable", true, []]);
    }
  });
  it("it also holds when the declined invitation itself is gone, and it is the owner's alone", async () => {
    const w = world();
    await call(w, BEN, "POST", DECLINES[0]!);
    w.tables.circle_invites = w.tables.circle_invites!.filter((r) => r.id !== INVITE);
    assert.equal((await invite(w)).status, 403);
    assert.equal((await call(w, BEN, "POST", "/circle-invites", { recipientId: ANA })).status, 201);
  });
  it("cancelled by the owner is no decline: they may invite again at once", async () => {
    const w = world();
    assert.equal((await call(w, ANA, "POST", `/me/requests/circle_invite/${INVITE}/cancel`)).status, 200);
    assert.deepEqual([pause(w), (await invite(w)).body.status], [[], "pending"]);
  });
});

describe("the owner's invitation routes do not name a decline", () => {
  const cancel = (w: World) => call(w, ANA, "POST", `/me/requests/circle_invite/${INVITE}/cancel`);
  const listed = async (w: World, who: string) => (await call(w, who, "GET", "/me/requests")).body.items.filter((i: Row) => i.id === INVITE).map((i: Row) => [i.direction, i.status]);
  /** What the routes of the invitation and the member list answer Ana; accept and decline are for the person who is invited. It is not all she can ask: GET /users/:id/interaction-context says whether Ben blocked her, and a refused invitation without a block means the pause after a decline. */
  const seen = async (w: World) => ({
    list: await listed(w, ANA),
    cancel: await cancel(w), again: await cancel(w), listAfter: await listed(w, ANA),
    invite: await call(w, ANA, "POST", "/circle-invites", { recipientId: BEN }),
    members: await call(w, ANA, "GET", `/circles/${ANA}/members`),
    others: await Promise.all([...PATHS, (id: string) => `/circle-invites/${id}/decline`, (id: string) => `/me/requests/circle_invite/${id}/decline`].map((path) => call(w, ANA, "POST", path(INVITE)))),
  });
  for (const decline of [`/circle-invites/${INVITE}/decline`, `/me/requests/circle_invite/${INVITE}/decline`]) {
    it(`${decline.replace(INVITE, ":id")}: each of these answers to the owner is the one after a block; the invited person still sees their own answer`, async () => {
      const w = world();
      assert.equal((await call(w, BEN, "POST", decline)).status, 200);
      const declined = await seen(w);
      assert.deepEqual([declined.list, declined.cancel, declined.again], [[], { status: 200, body: { status: "cancelled" } }, { status: 200, body: { status: "cancelled" } }]);
      for (const stored of ["cancelled", "declined"]) for (const [who, by, whom] of DIRECTIONS) { // what the block found: a pending one, which it ends, or one declined before
        const blocked = world();
        blocked.invite().status = stored;
        blocked.block(by, whom);
        assert.deepEqual(await seen(blocked), declined, `${who}, ${stored}`);
      }
      assert.doesNotMatch(JSON.stringify(declined), /declin(?!e this invite)/i, "none of these answers names it");
      assert.deepEqual([w.invite().status, await listed(w, BEN)], ["declined", [["incoming", "declined"]]]);
    });
  }
  it("declined at any point of the owner's cancelling: the answer is the same", async () => {
    const ends = new Set<string>();
    for (let at = 0; at < 20; at += 1) {
      const w = world();
      let answer: any, ran = false;
      await w.during(async () => { answer = await cancel(w); }, async (n) => { if (n === at) { ran = true; if (w.invite().status === "pending") w.invite().status = "declined"; } });
      assert.deepEqual(answer, { status: 200, body: { status: "cancelled" } }, `before statement ${at}`);
      ends.add(w.invite().status);
      if (!ran) break;
    }
    assert.deepEqual(ends, new Set(["declined", "cancelled"]), "both orders happened");
  });
  it("an open, an accepted and a cancelled invitation stay in the owner's list, with their state", async () => {
    for (const status of ["pending", "accepted", "cancelled"]) { const w = world(); w.invite().status = status; assert.deepEqual(await listed(w, ANA), [["outgoing", status]]); }
  });
});

describe("circle invitations across a block elsewhere", () => {
  const circle = (r: any) => r.body.items.filter((i: any) => i.type === "circle_invite").map((i: any) => i.id).sort();
  for (const [who, by, whom] of DIRECTIONS) {
    it(`${who}: an old invitation is in neither list and not in the count`, async () => {
      const w = world();
      assert.deepEqual([circle(await call(w, BEN, "GET", "/me/requests")), circle(await call(w, ANA, "GET", "/me/requests")), (await call(w, BEN, "GET", "/me/requests/count")).body], [[INVITE], ["cam", INVITE], { count: 1 }], "control");
      w.block(by, whom);
      assert.deepEqual([circle(await call(w, BEN, "GET", "/me/requests")), circle(await call(w, ANA, "GET", "/me/requests")), (await call(w, BEN, "GET", "/me/requests/count")).body], [[], ["cam"], { count: 0 }]);
    });
    it(`${who}: a new invitation is refused, whatever the old one says`, async () => {
      for (const status of ["pending", "accepted", "declined", null]) {
        const w = world();
        if (status) w.invite().status = status; else w.tables.circle_invites!.pop();
        const were = structuredClone(w.tables.circle_invites);
        w.block(by, whom);
        const r = await call(w, ANA, "POST", "/circle-invites", { recipientId: BEN });
        assert.deepEqual([r.status, r.body.error, w.writes, w.tables.circle_invites], [403, "forbidden", [], were]);
      }
    });
    it(`${who}: a member who is still in the circle gets the answer of a stranger from its chat`, async () => {
      const w = world();
      w.join(BEN);
      w.block(by, whom);
      const r = await call(w, BEN, "GET", `/circles/${ANA}/chat`);
      assert.deepEqual([r.status, w.writes], [403, []]);
      assert.deepEqual(r, await call(world(), DAN, "GET", `/circles/${ANA}/chat`));
    });
  }
  it("blocks that cannot be read: 503 at each of these doors", async () => {
    const down = () => { const w = world({ fail: (op) => op.table === "blocks" }); w.join(BEN); return w; };
    for (const [who, method, path] of [[BEN, "GET", "/me/requests"], [ANA, "POST", "/circle-invites"], [BEN, "GET", `/circles/${ANA}/chat`]] as const) {
      const r = await call(down(), who, method, path, method === "POST" ? { recipientId: BEN } : undefined);
      assert.deepEqual([r.status, r.body.error], [503, "degraded_unavailable"], path);
    }
    const w = world({ fail: (op) => op.table === "blocks" });
    assert.equal((await call(w, BEN, "GET", "/me/requests/count")).status, 503);
  });
  it("accepted but not in the circle (an old failed acceptance): inviting again opens the invitation; a member stays one (CB119)", async () => {
    const w = world();
    w.invite().status = "accepted";
    const again = await call(w, ANA, "POST", "/circle-invites", { recipientId: BEN });
    assert.deepEqual([again.status, again.body.status, w.invite().status], [200, "pending", "pending"]);
    const member = await call(w, ANA, "POST", "/circle-invites", { recipientId: CAM });
    assert.deepEqual([member.status, member.body.status, w.writes], [200, "accepted", []]);
  });
});

describe("the sync after an acceptance (CB118)", () => {
  it("is repeated as often as there are waits, logs each failure, and neither rejects nor goes on for ever", async () => {
    const errors = console.error;
    console.error = () => {};
    logged.length = 0;
    await syncCircleChatSoon(ANA, world({ fail: (op) => op.table === "message_threads" }).sc, log, [1, 1]).finally(() => { console.error = errors; });
    assert.equal(logged.length, 3);
  });
});
