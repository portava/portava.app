/**
 * A delivery that hangs is given up after 60 seconds: half of the two minutes for
 * which the row belongs to this server (4406, rab_claim_ending_notices), so that
 * another server never starts while this one may still be sending.
 */
import assert from "node:assert/strict";
import { awaitLoggerTransportReady } from "./helpers/loggerTransportReady.js";
import { before, afterEach, describe, it, mock } from "node:test";
import { sendDueEndingNotices } from "../lib/rentBuddyEndingNotices.js";

before(async () => { await awaitLoggerTransportReady(); });

const row = (id: string) => ({ id, booking_id: `booking-${id}`, ended_status: "completed", from_session: true, lease: "lease", told: false, attempts: 1 });
/** A database in which the booking of "hangs" never answers, and the one of "gone" does not exist. */
function database(pages: unknown[][]) {
  const removed: string[] = [];
  const from = (table: string) => {
    const asked: Record<string, string> = {};
    let deleting = false;
    const query: any = {
      select: () => query, delete: () => { deleting = true; return query; }, eq: (k: string, v: string) => { asked[k] = v; return query; },
      maybeSingle: () => (asked.id === "booking-hangs" ? new Promise(() => {}) : Promise.resolve({ data: null, error: null })),
      then: (ok: (v: unknown) => void) => { if (deleting && table === "rab_ending_notices") removed.push(asked.id!); ok({ data: null, error: null }); },
    };
    return query;
  };
  return { db: { rpc: async () => ({ data: pages.shift() ?? [], error: null }), from } as any, removed };
}
const settle = async () => { for (let i = 0; i < 50; i++) await Promise.resolve(); };

describe("the limit of one delivery", () => {
  afterEach(() => mock.timers.reset());
  it("is 60 seconds; the row stays, and the others of the page are done", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const { db, removed } = database([[row("hangs"), row("gone")], []]);
    let pass: unknown = null;
    void sendDueEndingNotices(db).then((p) => { pass = p; });
    await settle();
    assert.deepEqual(removed, ["gone"], "a hanging one does not hold up the others");
    mock.timers.tick(59_999);
    await settle();
    assert.equal(pass, null, "not yet");
    mock.timers.tick(1);
    await settle();
    assert.deepEqual(pass, { handled: 1, failed: 1 });
    assert.deepEqual(removed, ["gone"], "it is tried again");
  });
});
