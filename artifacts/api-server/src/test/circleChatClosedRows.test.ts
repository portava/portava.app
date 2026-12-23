/**
 * CB87, CB95 — a closed row in a circle's chat stays closed in every whole sync, and a sync that runs during a removal
 * does not put the removed person back.
 *
 * The database here is one list of statements. Other work can run before each of them, so every order of a sync and a
 * removal is tried. The clock advances one second per statement. As in migrations 2400 and 2966, `visible_from_at` starts
 * with the row and moves when a closed row opens.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *   node --import tsx/esm --test src/test/circleChatClosedRows.test.ts
 */
import { after, before, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { closeCircleChatSeat, syncCircleChatMembers as circleFromLib, syncTripChatMembers as tripFromLib } from "../lib/chatSync.js";
import { syncCircleChatMembers as circleFromService, syncTripChatMembers as tripFromService } from "../services/groupChatSync.js";
import { subscribe } from "../lib/telegraphEvents.js";
import { threadRoleRefusal } from "./helpers/failClosedSupabase.js";

type Row = Record<string, any>;
const [OWNER, BEN, CAM, DAN] = ["owner", "ben", "cam", "dan"];
const JOINED = "2026-11-01T00:00:00.000Z", LEFT = "2026-12-01T00:00:00.000Z";
const now = () => new Date().toISOString();

const seat = (user_id: string, over: Row = {}): Row => ({ thread_id: "chat", user_id, role: "member", joined_at: JOINED, visible_from_at: JOINED, left_at: null, ...over });
const invite = (recipient_id: string, over: Row = {}): Row => ({ owner_id: OWNER, recipient_id, status: "accepted", responded_at: JOINED, ...over });

/** Ben, Cam and Dan are in the circle. Cam left its chat himself. Dan's row is given by the case. */
function world(dan: Row | null, danAccepted = JOINED) {
  const tables: Record<string, Row[]> = {
    profiles: [{ id: OWNER, name: "Mai", handle: "mai" }],
    trips: [{ id: "trip", owner_id: OWNER, title: "Porto", destination_city: "Porto" }],
    trip_members: [BEN, CAM].map((user_id) => ({ trip_id: "trip", user_id, role: "member", status: "accepted" })),
    message_threads: [{ id: "chat", thread_type: "circle", circle_owner_id: OWNER }],
    circle_memberships: [BEN, CAM, DAN].map((other_id) => ({ user_id: OWNER, other_id })),
    circle_invites: [invite(BEN), invite(CAM), invite(DAN, { responded_at: danAccepted })],
    message_thread_members: [seat(OWNER), seat(BEN), seat(CAM, { left_at: LEFT }), ...(dan ? [dan] : [])],
  };
  /** Runs before statement n of the sync; `n` counts from 0. The work itself is not counted. */
  let meanwhile: ((n: number) => Promise<void>) | null = null, failAt = -1, count = 0;
  const from = (table: string) => {
    const tests: Array<(r: Row) => boolean> = [];
    let patch: Row | null = null, adds: Row[] | null = null, options: Row = {}, remove = false;
    const run = async (): Promise<{ data: Row[] | null; error: Row | null }> => {
      if (meanwhile) {
        const work = meanwhile, n = count++;
        meanwhile = null;
        await work(n);
        meanwhile = work;
        if (n === failAt) return { data: null, error: { message: `no answer from ${table}` } };
      }
      mock.timers.tick(1000);
      const refused = threadRoleRefusal(table, adds ?? patch ?? {});
      if (refused) return { data: null, error: refused };
      const all = (tables[table] ??= []);
      if (adds) {
        const added: Row[] = [];
        for (const row of adds) {
          const there = all.find((r) => r.thread_id === row.thread_id && r.user_id === row.user_id);
          if (there && !options.onConflict) return { data: null, error: { code: "23505", message: "duplicate key" } };
          if (there && options.ignoreDuplicates) continue;
          if (there) write(there, row); else all.push({ visible_from_at: row.joined_at, ...row });
          added.push({ ...row });
        }
        return { data: added, error: null };
      }
      const rows = all.filter((r) => tests.every((t) => t(r)));
      if (patch) for (const r of rows) write(r, patch);
      if (remove) tables[table] = all.filter((r) => !rows.includes(r));
      return { data: structuredClone(rows), error: null };
    };
    const write = (r: Row, p: Row) => { if (r.left_at && p.left_at === null) r.visible_from_at = now(); Object.assign(r, p); };
    const q: any = {
      select: () => q,
      eq: (c: string, v: unknown) => { tests.push((r) => r[c] === v); return q; },
      is: (c: string, v: unknown) => { tests.push((r) => r[c] === v); return q; },
      in: (c: string, v: unknown[]) => { tests.push((r) => v.includes(r[c])); return q; },
      update: (p: Row) => { patch = p; return q; },
      upsert: (r: Row | Row[], o: Row) => { adds = [r].flat(); options = o; return q; },
      insert: (r: Row | Row[]) => { adds = [r].flat(); return q; },
      delete: () => { remove = true; return q; },
      maybeSingle: async () => { const r = await run(); return { data: r.data?.[0] ?? null, error: r.error }; },
      then: (done: any, failed: any) => run().then(done, failed),
    };
    return q;
  };
  const sc = { from } as any;
  const row = (id: string) => tables.message_thread_members!.find((r) => r.user_id === id);
  return {
    sc, tables, row, open: (id: string) => row(id)?.left_at === null,
    /** One run of a sync with other work between its statements. Answers how many statements it had; null if it failed. */
    async during(sync: () => Promise<unknown>, work: (n: number) => Promise<void> = async () => {}, fail = -1) {
      count = 0; failAt = fail; meanwhile = work;
      const result = await sync().catch(() => null);
      await quiet();
      meanwhile = null;
      return result === null ? null : count;
    },
    /** POST /threads/:threadId/leave. Answers whether there was an open row to close. */
    async leave(id: string) {
      const { data } = await sc.from("message_thread_members").update({ left_at: now() }).eq("user_id", id).is("left_at", null);
      return data.length > 0;
    },
    /** The statements of DELETE /circles/:circleOwnerId/members/:memberId, in its order (pinned in circleChatRemoval.test.ts). */
    removal: (id: string): Array<() => Promise<unknown>> => [
      () => sc.from("circle_invites").update({ status: "cancelled" }).eq("recipient_id", id).eq("status", "accepted"),
      () => closeCircleChatSeat(sc, OWNER, id),
      () => sc.from("circle_memberships").delete().eq("other_id", id),
      () => closeCircleChatSeat(sc, OWNER, id),
    ],
    /** Invited again, and accepted: both accept routes write these two rows. */
    async accept(id: string) {
      await sc.from("circle_invites").update({ status: "accepted", responded_at: now() }).eq("recipient_id", id);
      tables.circle_memberships!.push({ user_id: OWNER, other_id: id });
    },
  };
}
type World = ReturnType<typeof world>;
/** The announcement of a newcomer is not awaited by the sync; it reads the chat as well. */
const quiet = async () => { for (let i = 0; i < 50; i += 1) await null; };
const all = async (steps: Array<() => Promise<unknown>>) => { for (const step of steps) await step(); };

/** Every way to place `steps` steps, in their order, before the statements 0..last. */
function* places(steps: number, last: number, first = 0): Generator<number[]> {
  if (steps === 0) { yield []; return; }
  for (let at = first; at <= last; at += 1) for (const rest of places(steps - 1, last, at)) yield [at, ...rest];
}

const circleSyncs: Array<[string, (sc: any, openedBy?: string) => Promise<unknown>]> = [
  ["lib/chatSync", (sc, openedBy) => circleFromLib(OWNER, sc, openedBy)],
  ["services/groupChatSync", (sc, openedBy) => circleFromService(sc, OWNER, openedBy)],
];

const errors = console.error;
before(() => { mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-10T00:00:00Z") }); console.error = () => {}; });
after(() => { mock.timers.reset(); console.error = errors; });

for (const [name, sync] of circleSyncs) {
  describe(`${name}: a closed row in the circle chat`, () => {
    it("stays as it is when somebody else accepts or opens the chat, the owner's row as well; open rows are not touched", async () => {
      for (const openedBy of [undefined, BEN]) {
        const w = world(null, now());
        w.row(OWNER)!.left_at = LEFT;
        const were = structuredClone(w.tables.message_thread_members!);
        assert.equal(await sync(w.sc, openedBy), "chat");
        assert.deepEqual(w.tables.message_thread_members!.slice(0, 3), were);
        assert.equal(w.open(DAN), true, "the person who accepted is in the chat");
      }
    });

    it("opens for the person who opens the chat, and for nobody else", async () => {
      for (const [who, other] of [[CAM, OWNER], [OWNER, CAM]] as const) {
        const w = world(seat(DAN));
        w.row(OWNER)!.left_at = LEFT;
        assert.equal(await sync(w.sc, who), "chat");
        assert.deepEqual([w.open(who), w.row(other)!.left_at], [true, LEFT]);
        assert.ok(w.row(who)!.joined_at > LEFT && w.row(who)!.visible_from_at > LEFT, "what was sent meanwhile stays outside the new interval");
      }
    });

    it("does not open for somebody who was removed, not even when they ask for it", async () => {
      const w = world(seat(DAN));
      await all(w.removal(DAN));
      const closed = structuredClone(w.row(DAN));
      assert.equal(await sync(w.sc, DAN), "chat");
      assert.deepEqual(w.row(DAN), closed);
    });

    it("opens after a removal, a new invitation and its acceptance; a later exit is kept", async () => {
      const w = world(seat(DAN));
      const joined: string[] = [];
      const stop = subscribe(BEN, (e: any) => { if (e.type === "member.joined") joined.push(e.payload.userId); });
      await all(w.removal(DAN));
      const removedAt = w.row(DAN)!.left_at as string;
      await w.accept(DAN);
      assert.equal(await sync(w.sc), "chat");
      assert.deepEqual([w.open(DAN), w.row(CAM)!.left_at], [true, LEFT]);
      assert.ok(w.row(DAN)!.joined_at > removedAt && w.row(DAN)!.visible_from_at > removedAt, "a new interval starts");
      await quiet();
      stop();
      assert.deepEqual(joined, [DAN]);

      assert.equal(await w.leave(DAN), true);
      const closed = structuredClone(w.row(DAN));
      assert.equal(await sync(w.sc), "chat");
      assert.deepEqual(w.row(DAN), closed, "the same acceptance does not count twice");
    });
  });

  describe(`${name}: other work between the statements of the sync`, () => {
    // Dan's row, when he accepted, and who opens the chat.
    const starts: Array<[string, () => World, string | undefined]> = [
      ["in the chat", () => world(seat(DAN)), undefined],
      ["just accepted, without a row", () => world(null, now()), undefined],
      ["just accepted again, with a closed row", () => world(seat(DAN, { left_at: LEFT }), now()), undefined],
      ["left the chat and opens it", () => world(seat(DAN, { left_at: LEFT })), DAN],
    ];
    for (const [start, make, openedBy] of starts) {
      it(`${start}: removed in any order, the person is out of the chat`, async () => {
        const control = make();
        const total = await control.during(() => sync(control.sc, openedBy));
        assert.ok(total !== null && total > 4);
        assert.equal(control.open(DAN), true, "control: without the removal the person is in the chat");
        for (const at of places(4, total + 1)) {
          const w = make(), steps = w.removal(DAN);
          await w.during(() => sync(w.sc, openedBy), async (n) => { for (const [i, step] of steps.entries()) if (at[i] === n) await step(); });
          for (const [i, step] of steps.entries()) if (at[i]! >= total) await step(); // what is left of the removal, after the sync
          assert.deepEqual([w.open(DAN), w.open(BEN), w.row(CAM)!.left_at], [false, true, LEFT], `the removal ran before the statements ${at}`);
        }
      });

      it(`${start}: an exit while the sync runs is kept`, async () => {
        const total = (await (async (w: World) => w.during(() => sync(w.sc, openedBy)))(make()))!;
        let exits = 0;
        for (let at = 0; at < total; at += 1) {
          const w = make();
          let left = false;
          await w.during(() => sync(w.sc, openedBy), async (n) => { if (n === at) left = await w.leave(DAN); });
          if (left) { exits += 1; assert.equal(w.open(DAN), false, `left before statement ${at}`); }
        }
        assert.ok(exits > 0);
      });
    }

    it("closed again after a return: the older acceptance or an older request does not open it", async () => {
      for (const [make, openedBy] of [[starts[2]![1], undefined], [starts[3]![1], DAN]] as const) {
        const total = (await (async (w: World) => w.during(() => sync(w.sc, openedBy)))(make()))!;
        for (let at = 0; at < total; at += 1) {
          const w = make();
          let left = "";
          await w.during(() => sync(w.sc, openedBy), async (n) => {
            if (n !== at) return;
            await sync(w.sc, DAN); // another request opens it first
            assert.equal(await w.leave(DAN), true);
            left = w.row(DAN)!.left_at;
          });
          if (openedBy && at <= 4) continue; // the exit was there when this request read the chat: it opens it on purpose
          assert.equal(w.row(DAN)!.left_at, left, `before statement ${at}`);
        }
      }
    });

    it("removed, invited again, accepted and back while the sync runs: the person stays", async () => {
      const total = (await (async (w: World) => w.during(() => sync(w.sc)))(world(seat(DAN))))!;
      for (const [out, back] of places(2, total)) { // statement `total` closes the row of a person who is gone
        if (out === total) continue;
        const w = world(seat(DAN));
        await w.during(() => sync(w.sc), async (n) => {
          if (n === out) await all(w.removal(DAN));
          if (n === back) { await w.accept(DAN); assert.equal(await circleFromLib(OWNER, w.sc), "chat"); }
        });
        if (!w.tables.circle_memberships!.some((r) => r.other_id === DAN)) { await w.accept(DAN); await sync(w.sc); } // the sync had ended before that
        assert.equal(w.open(DAN), true, `removed before statement ${out}, back before statement ${back}`);
      }
    });

    it("a statement without an answer is reported, and nobody who left is put back", async () => {
      const make = () => { const w = world(null, now()); w.tables.circle_memberships!.splice(0, 1); return w; }; // Ben has to go
      const total = (await (async (w: World) => w.during(() => sync(w.sc)))(make()))!;
      for (let at = 0; at < total; at += 1) {
        const w = make();
        const done = await w.during(() => sync(w.sc), undefined, at);
        // The last three belong to the announcement, which is not part of the sync: the chat's members, whose circle it is, the blocks. It ends at the one that has no answer.
        if (done !== null) assert.equal(done, at < total - 3 ? total : at + 1, "only the owner's name may be missing: the chat has a title already");
        assert.equal(w.row(CAM)!.left_at, LEFT, `statement ${at}`);
        assert.equal(await sync(w.sc), "chat");
        assert.deepEqual([w.open(DAN), w.open(BEN)], [true, false], `the next sync completes it (statement ${at})`);
      }
    });
  });
}

describe("the trip chat has the same rule already", () => {
  for (const [name, sync] of [["lib/chatSync", (sc: any) => tripFromLib("trip", sc)], ["services/groupChatSync", (sc: any) => tripFromService(sc, "trip")]] as const) {
    it(`${name}: a traveler who left the chat is not put back`, async () => {
      const w = world(null);
      w.tables.message_threads = [{ id: "chat", thread_type: "trip", trip_id: "trip" }];
      w.tables.message_thread_members!.splice(1, 1); // Ben is new
      const cam = structuredClone(w.row(CAM));
      assert.equal(await sync(w.sc), "chat");
      assert.deepEqual([w.open(BEN), w.row(CAM)], [true, cam]);
    });
  }
});
