/**
 * D17-2 — a chat sync that overlaps an acceptance must not close the chat that the acceptance just opened.
 *
 * Both helpers mark as left whoever is in the chat and not in the crew. Reading the crew first, a sync saw the traveler
 * as invited, then saw the chat that their acceptance had opened meanwhile, and closed it. That row looks like a
 * deliberate exit, which nothing opens again. So the chat is read first: whoever is evicted was there before.
 * Removed AND back between the two reads, the traveler was there before as well: only the row that was read is closed.
 *
 * Two syncs at once may both see that somebody is missing. The first one adds them; the second one must leave that row as
 * it is and still succeed.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *   node --import tsx/esm --test src/test/tripChatSyncReopened.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { syncTripChatMembers as fromLib, syncCircleChatMembers as circleFromLib } from "../lib/chatSync.js";
import { subscribe } from "../lib/telegraphEvents.js";
import { syncTripChatMembers as fromService, syncCircleChatMembers as circleFromService } from "../services/groupChatSync.js";
import { threadRoleRefusal } from "./helpers/failClosedSupabase.js";

type Row = Record<string, any>;
const HOST = "host", BEN = "ben", CAM = "cam";

/**
 * Ben's acceptance commits right after the `commitAfter`-th read of the crew or the chat. With `removeAfter` he is in
 * the crew until his removal commits after that read. As in the database, each return starts a new `joined_at`.
 * The `failAt`-th read gives no answer.
 */
function world(commitAfter: number, removeAfter = 0, failAt = 0) {
  const tables: Record<string, Row[]> = {
    trips: [{ id: "trip", owner_id: HOST, title: "Porto", destination_city: "Porto" }],
    message_threads: [{ id: "thread", trip_id: "trip", thread_type: "trip" }],
    trip_members: [{ trip_id: "trip", user_id: BEN, ...(removeAfter ? { role: "member", status: "accepted" } : { role: "invited", status: "invited" }) }],
    message_thread_members: [
      { thread_id: "thread", user_id: HOST, role: "admin", joined_at: "2026-11-01T00:00:00Z", left_at: null },
      { thread_id: "thread", user_id: BEN, role: "member", joined_at: "2026-11-02T00:00:00Z", left_at: removeAfter ? null : "2026-12-01T00:00:00Z" },
      { thread_id: "thread", user_id: CAM, role: "member", joined_at: "2026-11-02T00:00:00Z", left_at: null }, // no longer in the crew
    ],
  };
  let reads = 0;
  const from = (table: string) => {
    const tests: Array<(r: Row) => boolean> = [];
    let patch: Row | null = null;
    const run = () => {
      const rows = (tables[table] ?? []).filter((r) => tests.every((t) => t(r)));
      if (patch) { for (const r of rows) Object.assign(r, patch); return rows; }
      const answer = structuredClone(rows);
      if (["trip_members", "message_thread_members"].includes(table)) {
        const [member, seat] = [tables.trip_members![0]!, tables.message_thread_members![1]!];
        reads += 1;
        if (reads === failAt) return null;
        if (reads === removeAfter) {
          Object.assign(member, { role: "invited", status: "invited" });
          seat.left_at = "2026-12-01T00:00:00Z";
        }
        if (reads === commitAfter) {
          Object.assign(member, { role: "member", status: "accepted" });
          Object.assign(seat, { joined_at: "2026-12-02T00:00:00Z", left_at: null });
        }
      }
      return answer;
    };
    const q: any = {
      select: () => q, limit: () => q, order: () => q,
      update: (p: Row) => { patch = p; return q; },
      upsert: () => { throw new Error("nobody is missing from the chat"); },
      insert: () => { throw new Error("nobody is missing from the chat"); },
      eq: (c: string, v: unknown) => { tests.push((r) => r[c] === v); return q; },
      is: (c: string, v: unknown) => { tests.push((r) => r[c] === v); return q; },
      in: (c: string, v: unknown[]) => { tests.push((r) => v.includes(r[c])); return q; },
      maybeSingle: async () => ({ data: run()![0] ?? null, error: null }),
      then: (done: any, failed: any) => Promise.resolve().then(run)
        .then((data) => ({ data, error: data ? null : { message: "no answer" } })).then(done, failed),
    };
    return q;
  };
  const inChat = () => tables.message_thread_members!.filter((r) => r.left_at === null).map((r) => r.user_id);
  return { sc: { from } as any, inChat, reads: () => reads };
}

describe("a trip chat sync that overlaps an acceptance", () => {
  for (const [name, sync] of [
    ["lib/chatSync", (sc: any) => fromLib("trip", sc)],
    ["services/groupChatSync", (sc: any) => fromService(sc, "trip")],
  ] as const) {
    it(`${name}: whenever the acceptance is saved, the traveler stays in the chat and a removed one goes`, async () => {
      const total = world(0);
      assert.equal(await sync(total.sc), "thread");
      assert.deepEqual(total.inChat(), [HOST], "control: without the acceptance only the host stays");
      for (let after = 1; after <= total.reads(); after += 1) {
        const w = world(after);
        assert.equal(await sync(w.sc), "thread");
        assert.deepEqual(w.inChat(), [HOST, BEN], `saved after read ${after} of ${total.reads()}`);
      }
    });

    it(`${name}: when any read of the crew or the chat gives no answer, nobody is closed`, async () => {
      const total = world(0);
      await sync(total.sc);
      for (let failAt = 1; failAt <= total.reads(); failAt += 1) {
        const w = world(0, 0, failAt);
        assert.equal(await Promise.resolve(sync(w.sc)).catch(() => null), null, `read ${failAt}`);
        assert.deepEqual(w.inChat(), [HOST, CAM], `read ${failAt}`);
      }
    });

    it(`${name}: removed and back again while it runs, the traveler stays in the chat; removed only, they go`, async () => {
      const total = world(0, 1);
      assert.equal(await sync(total.sc), "thread");
      assert.deepEqual(total.inChat(), [HOST], "control: without the return only the host stays");
      for (let removed = 1; removed <= total.reads(); removed += 1) {
        for (let back = removed; back <= total.reads(); back += 1) {
          const w = world(back, removed);
          assert.equal(await sync(w.sc), "thread");
          assert.deepEqual(w.inChat(), [HOST, BEN], `removed after read ${removed}, back after read ${back}`);
        }
      }
    });
  }
});

/** The chat has only its host; Ben is missing. The first sync waits at its first write until `meanwhile` has run. */
function missing(meanwhile: (chat: Row[]) => Promise<void>) {
  const chat: Row[] = [{ thread_id: "thread", user_id: HOST, role: "admin", joined_at: "2026-11-01T00:00:00Z", left_at: null }];
  const tables: Record<string, Row[]> = {
    trips: [{ id: "trip", owner_id: HOST, title: "Porto", destination_city: "Porto" }],
    profiles: [{ id: HOST, name: "Host", handle: "host" }],
    message_threads: [{ id: "thread", trip_id: "trip", thread_type: "trip" }, { id: "thread", circle_owner_id: HOST, thread_type: "circle" }],
    trip_members: [{ trip_id: "trip", user_id: BEN, role: "member", status: "accepted" }],
    circle_memberships: [{ user_id: HOST, other_id: BEN }],
    circle_invites: [{ owner_id: HOST, recipient_id: BEN, status: "accepted" }],
    message_thread_members: chat,
  };
  let first = true;
  const from = (table: string) => {
    const tests: Array<(r: Row) => boolean> = [];
    let patch: Row | null = null, adds: Row[] | null = null, options: Row = {};
    const run = async () => {
      if (adds) {
        if (first) { first = false; await meanwhile(chat); }
        const refused = threadRoleRefusal(table, adds); // ON CONFLICT does not skip a CHECK
        if (refused) return { data: null, error: refused };
        const added: Row[] = [];
        for (const row of adds) {
          const there = chat.find((r) => r.thread_id === row.thread_id && r.user_id === row.user_id);
          if (there && !options.onConflict) return { data: null, error: { code: "23505", message: "duplicate key" } };
          if (there && options.ignoreDuplicates) continue;
          if (there) Object.assign(there, row); else chat.push({ ...row });
          added.push({ ...row });
        }
        return { data: added, error: null };
      }
      const rows = (tables[table] ?? []).filter((r) => tests.every((t) => t(r)));
      if (patch && threadRoleRefusal(table, patch)) return { data: null, error: threadRoleRefusal(table, patch) };
      if (patch) for (const r of rows) Object.assign(r, patch);
      return { data: structuredClone(rows), error: null };
    };
    const q: any = {
      select: () => q, limit: () => q, order: () => q,
      update: (p: Row) => { patch = p; return q; },
      insert: (r: Row | Row[]) => { adds = [r].flat(); return q; },
      upsert: (r: Row | Row[], o: Row) => { adds = [r].flat(); options = o; return q; },
      eq: (c: string, v: unknown) => { tests.push((r) => r[c] === v); return q; },
      is: (c: string, v: unknown) => { tests.push((r) => r[c] === v); return q; },
      in: (c: string, v: unknown[]) => { tests.push((r) => v.includes(r[c])); return q; },
      maybeSingle: async () => ({ data: (await run()).data![0] ?? null, error: null }),
      then: (done: any, failed: any) => run().then(done, failed),
    };
    return q;
  };
  return { sc: { from } as any, chat };
}

describe("two chat syncs that both saw somebody missing", () => {
  for (const [name, sync] of [
    ["lib/chatSync, trip", (sc: any) => fromLib("trip", sc)],
    ["lib/chatSync, circle", (sc: any) => circleFromLib(HOST, sc)],
    ["services/groupChatSync, trip", (sc: any) => fromService(sc, "trip")],
    ["services/groupChatSync, circle", (sc: any) => circleFromService(sc, HOST)],
  ] as const) {
    it(`${name}: both succeed, the person is in the chat once and is announced once`, async () => {
      const joined: unknown[] = [];
      const stop = subscribe(HOST, (e: any) => { if (e.type === "member.joined") joined.push(e.payload.userId); });
      let other: unknown = null;
      const w = missing(async () => { other = await sync(w.sc); });
      assert.equal(await sync(w.sc), "thread");
      await new Promise((r) => setTimeout(r, 15)); // the announcements are not awaited
      stop();
      assert.equal(other, "thread");
      assert.deepEqual(w.chat.map((r) => [r.user_id, r.left_at]), [[HOST, null], [BEN, null]]);
      assert.deepEqual(joined, [BEN]);
    });

    it(`${name}: a row that appeared meanwhile is not changed, not even one that is closed again`, async () => {
      const row = { thread_id: "thread", user_id: BEN, role: "admin", joined_at: "2026-12-02T00:00:00Z", left_at: "2026-12-03T00:00:00Z" };
      const w = missing(async (chat) => { chat.push({ ...row }); });
      assert.equal(await sync(w.sc), "thread");
      assert.deepEqual(w.chat[1], row);
    });
  }
});
