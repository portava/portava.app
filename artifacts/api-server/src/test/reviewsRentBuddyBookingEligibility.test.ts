/**
 * A Rent-a-Buddy booking is not reviewed through POST /api/reviews.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/reviewsRentBuddyBookingEligibility.test.ts
 *
 * THE DEFECT. The route took entityType "rent_buddy_booking" from the two people of a booking with the status "completed",
 * stored the review as "published" and credited its writer with trust in the same request. No meeting had to be confirmed
 * and no service to have taken place, no moderator saw it, and it worked while Rent a Buddy was switched off. The
 * booking's own review (POST /rent-a-buddy/bookings/:bookingId/review) waits for all of that.
 *
 * THE FIX. It is refused with a code of its own that says where to go, for everybody and before anything is read about the
 * booking. Reviews that were stored here before can still be read, changed and withdrawn by their writer; what
 * administrators do with them is in adminOwnBookingDecisions.test.ts and reportedReviewRemoval.test.ts.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { makeSchemaStrictClient, type Seed } from "./helpers/schemaStrictSupabase.js";
import reviewsRouter from "../routes/reviews.js";

const TRAVELER = "10000000-0000-4000-a000-000000000001";
const BUDDY_USER = "20000000-0000-4000-a000-000000000002";
const STRANGER = "30000000-0000-4000-a000-000000000003";
const BUDDY_PROFILE = "40000000-0000-4000-a000-000000000004";
const BOOKING = "50000000-0000-4000-a000-000000000005";
const PENDING_BOOKING = "60000000-0000-4000-a000-000000000006";
const OLD_REVIEW = "70000000-0000-4000-a000-000000000007";
const TOKENS: Record<string, string> = { "tok-traveler": TRAVELER, "tok-buddy": BUDDY_USER, "tok-stranger": STRANGER, "tok-profile-id": BUDDY_PROFILE };

const noopLog = { info() {}, warn() {}, error() {}, debug() {}, child() { return noopLog; } };

function world(): Seed {
  return {
    profiles: [TRAVELER, BUDDY_USER, STRANGER, BUDDY_PROFILE].map((id) => ({ id, role: "user", handle: id.slice(0, 2) })),
    user_account_states: [],
    // Trust on: a credit would be stored if the route still gave one. Rent a Buddy off, as it is by default.
    feature_flags: [{ flag: "trust_engine_enabled", enabled: true }, { flag: "rent_buddy_enabled", enabled: false }],
    rent_buddy_profiles: [{ id: BUDDY_PROFILE, user_id: BUDDY_USER, status: "active", buddy_level: "new" }],
    rent_buddy_bookings: [
      { id: BOOKING, status: "completed", traveler_id: TRAVELER, buddy_id: BUDDY_PROFILE },
      { id: PENDING_BOOKING, status: "confirmed", traveler_id: TRAVELER, buddy_id: BUDDY_PROFILE },
    ],
    reviews: [],
  };
}

const auth = {
  getUser: async (token: string) => (TOKENS[token]
    ? { data: { user: { id: TOKENS[token] } }, error: null }
    : { data: { user: null }, error: { message: "invalid" } }),
};

let server: http.Server;
let base: string;
before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as any).log = noopLog; next(); });
  app.use("/api", reviewsRouter);
  server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  _setTestClient(null as any, false);
  _setTestServiceClient(null);
});

function install(seed: Seed) {
  const strict = makeSchemaStrictClient(seed);
  const client = { from: (t: string) => strict.from(t), rpc: strict.rpc, auth };
  _setTestClient(client as any, true);
  _setTestServiceClient(client as any);
  return strict;
}

async function call(token: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: any; raw: string }> {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const raw = await res.text();
  let said: any;
  try { said = JSON.parse(raw); } catch { said = raw; }
  return { status: res.status, body: said, raw };
}
const review = (token: string, entityId: string) =>
  call(token, "POST", "/reviews", { entityType: "rent_buddy_booking", entityId, rating: 5, body: "Great day out" });

describe("POST /api/reviews for a rent_buddy_booking", () => {
  it("is refused for both people, with a code of its own that points to the booking, and writes nothing", async () => {
    for (const rentBuddy of [false, true]) for (const token of ["tok-traveler", "tok-buddy"]) {
      const seed = world(); seed["feature_flags"]![1]!["enabled"] = rentBuddy;
      const strict = install(seed);
      const r = await review(token, BOOKING);
      assert.deepEqual([r.status, r.body.error], [409, "review_on_booking"], `${token}: ${r.raw}`);
      assert.match(r.body.message, /Open the booking to leave your review/);
      assert.equal("retryable" in r.body, false, "trying again changes nothing");
      assert.deepEqual(strict.writes, [], "no review, no trust, no count, no notice");
    }
  });

  it("says the same to a stranger and for a booking that is not completed: nothing about it is told", async () => {
    for (const [token, booking] of [["tok-stranger", BOOKING], ["tok-profile-id", BOOKING], ["tok-traveler", PENDING_BOOKING], ["tok-stranger", STRANGER]] as const) {
      const strict = install(world());
      const r = await review(token, booking);
      assert.deepEqual([r.status, r.body.error], [409, "review_on_booking"], `${token}: ${r.raw}`);
      assert.deepEqual(strict.writes, []);
    }
  });
});

describe("a review of a Buddy booking that was stored here before", () => {
  const old = () => {
    const seed = world();
    seed["reviews"] = [{ id: OLD_REVIEW, reviewer_id: TRAVELER, entity_type: "rent_buddy_booking", entity_id: BOOKING, rating: 4, body: "From before", tags: [], photos: [], visibility: "public", state: "published" }];
    return install(seed);
  };
  const mine = () => call("tok-traveler", "GET", `/reviews/my-review?entityType=rent_buddy_booking&entityId=${BOOKING}`);

  it("can be read and changed by its writer, which credits nothing", async () => {
    const strict = old();
    const read = await mine();
    assert.deepEqual([read.status, read.body.exists, read.body.body], [200, true, "From before"], read.raw);
    const changed = await call("tok-traveler", "PATCH", `/reviews/${OLD_REVIEW}`, { body: "Other words" });
    assert.deepEqual([changed.status, changed.body.body], [200, "Other words"], changed.raw);
    assert.deepEqual([...new Set(strict.writes.map((w) => w.table))], ["reviews"]);
    assert.equal((await call("tok-buddy", "PATCH", `/reviews/${OLD_REVIEW}`, { body: "x" })).status, 403);
  });

  it("can be withdrawn by its writer", async () => {
    const strict = old();
    const gone = await call("tok-traveler", "DELETE", `/reviews/${OLD_REVIEW}`);
    assert.deepEqual([gone.status, gone.body.state], [200, "hidden"], gone.raw);
    assert.deepEqual(strict.writes.map((w) => [w.table, w.rows[0]!["state"]]), [["reviews", "hidden"]]);
  });
});
