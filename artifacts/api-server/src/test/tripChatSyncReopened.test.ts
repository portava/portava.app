/**
 * D17-2 — a chat sync that overlaps an acceptance must not close the chat that the acceptance just opened.
 *
 * Both helpers mark as left whoever is in the chat and not in the crew. Reading the crew first, a sync saw the traveler
 * as invited, then saw the chat that their acceptance had opened meanwhile, and closed it. That row looks like a
 * deliberate exit, which nothing opens again. So the chat is read first: whoever is evicted was there before.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *   node --import tsx/esm --test src/test/tripChatSyncReopened.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { syncTripChatMembers as fromLib } from "../lib/chatSync.js";
import { syncTripChatMembers as fromService } from "../services/groupChatSync.js";

type Row = Record<string, any>;
const HOST = "host", BEN = "ben", CAM = "cam";

/** Ben's acceptance commits right after the `commitAfter`-th read of the crew or the chat. */
function world(commitAfter: number) {
  const tables: Record<string, Row[]> = {
    trips: [{ id: "trip", owner_id: HOST, title: "Porto", destination_city: "Porto" }],
    message_threads: [{ id: "thread", trip_id: "trip", thread_type: "trip" }],
    trip_members: [{ trip_id: "trip", user_id: BEN, role: "invited", status: "invited" }],
    message_thread_members: [
      { thread_id: "thread", user_id: HOST, role: "admin", left_at: null },
      { thread_id: "thread", user_id: BEN, role: "member", left_at: "2026-12-01T00:00:00Z" },
      { thread_id: "thread", user_id: CAM, role: "member", left_at: null }, // no longer in the crew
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
      if (["trip_members", "message_thread_members"].includes(table) && ++reads === commitAfter) {
        Object.assign(tables.trip_members![0]!, { role: "member", status: "accepted" });
        Object.assign(tables.message_thread_members![1]!, { left_at: null });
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
      maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
      then: (done: any, failed: any) => Promise.resolve().then(() => ({ data: run(), error: null })).then(done, failed),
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
  }
});
