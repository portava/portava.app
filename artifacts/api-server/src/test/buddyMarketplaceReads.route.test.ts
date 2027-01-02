/**
 * The Buddy search obeys the order and the filters the page offers; the administrators' figures are those of the chosen days and
 * never a 0 that only means "not read"; a control that does not exist is refused; a postcard can be taken out of the passport.
 */
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import rentABuddyRouter from "../routes/rentABuddy.js";
import marketplaceRouter from "../routes/rentABuddyMarketplace.js";
import rolloutRouter from "../routes/rentABuddyRollout.js";
import passportRouter from "../routes/passport.js";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { call as send, makeFakeClient, startRouter } from "./telegraphCertificationHarness.js";

const ME = "11111111-1111-4111-8111-111111111111", CARD = "22222222-2222-4222-8222-222222222222", OTHER = "33333333-3333-4333-8333-333333333333";
const buddy = (id: string, over: object) => ({
  id, user_id: `user-${id}`, display_name: id, city: "Lisbon", country: "PT", status: "active", admin_status: "active", risk_hold: false, categories: ["city"], languages: ["English"],
  verification_status: "unverified", hourly_rate_usd: 30, average_rating: 4, review_count: 1, response_time_h: 3, available_now: false, created_at: "2026-01-01T00:00:00Z", ...over,
});
const days = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
let store: any;
const use = (errors: object = {}) => {
  const sc = makeFakeClient({
    profiles: [{ id: ME, handle: "anna", username: "anna", role: "admin", account_status: "active", date_of_birth: "1990-01-01" }],
    feature_flags: [{ flag: "rent_buddy_enabled", enabled: true }],
    rent_buddy_profiles: [
      buddy("busy", { review_count: 9, hourly_rate_usd: 50, average_rating: 4.2, created_at: "2026-02-01T00:00:00Z" }),
      buddy("best", { review_count: 5, hourly_rate_usd: 40, average_rating: 4.9, verification_status: "verified", response_time_h: 1 }),
      buddy("cheap", { review_count: 2, hourly_rate_usd: 10, average_rating: 3.5, available_now: true, created_at: "2026-03-01T00:00:00Z" }),
    ],
    rent_buddy_bookings: [
      { id: "new", status: "completed", total_usd: 40, city: "Lisbon", category: "city", created_at: days(2) },
      { id: "old", status: "completed", total_usd: 100, city: "Porto", category: "city", created_at: days(60) },
    ],
    rent_buddy_applications: [], rent_buddy_policy_flags: [], blocks: [], rent_buddy_global_controls: [{ id: 1, all_bookings_paused: false }], rent_buddy_launch_audit_log: [],
    passport_postcards: [{ id: CARD, user_id: ME, status: "active", pinned_at: days(1) }, { id: OTHER, user_id: "someone", status: "active" }],
  }, { errors } as any);
  store = sc._store; _setTestClient(sc as any, true); _setTestServiceClient(sc as any);
};
const call = async (router: unknown, method: "GET" | "POST" | "PATCH", path: string, body?: unknown) => {
  const server = await startRouter(router as any);
  try { return await send(server.base, method, path, ME, body); } finally { await server.close(); }
};
afterEach(() => { _setTestClient(null as any, false); _setTestServiceClient(null as any); });

describe("the Buddy search", () => {
  const found = async (body: object) => ((await call(rentABuddyRouter, "POST", "/rent-a-buddy/search", { city: "Lisbon", ...body })).body.buddies as any[]).map((b) => b.id);
  it("comes in the order that was chosen", async () => {
    use();
    assert.deepEqual(await found({ sortBy: "best_match" }), ["busy", "best", "cheap"], "most reviews first");
    assert.deepEqual(await found({ sortBy: "highest_rated" }), ["best", "busy", "cheap"]);
    assert.deepEqual(await found({ sortBy: "price_low" }), ["cheap", "best", "busy"]);
    assert.deepEqual(await found({ sortBy: "price_high" }), ["busy", "best", "cheap"]);
    assert.deepEqual(await found({ sortBy: "newest" }), ["cheap", "busy", "best"]);
    assert.deepEqual(await found({ sortBy: "response_time" }), ["best", "busy", "cheap"]);
    assert.deepEqual(await found({ sortBy: "available_soon" }), ["cheap", "best", "busy"]);
    assert.deepEqual(await found({ sortBy: "constructor" }), ["busy", "best", "cheap"], "an unknown order changes nothing");
  });
  it("leaves out who is not verified or rated lower, and turns the page within the order", async () => {
    use();
    assert.deepEqual(await found({ verifiedOnly: true }), ["best"]);
    assert.deepEqual(await found({ minRating: 4 }), ["busy", "best"]);
    assert.deepEqual(await found({ sortBy: "price_low", perPage: 1, page: 2 }), ["best"]);
  });
});

describe("the administrators' figures", () => {
  it("count the bookings of the chosen days", async () => {
    use();
    const read = async (query: string) => (await call(rentABuddyRouter, "GET", `/rent-a-buddy/admin/analytics${query}`)).body;
    const month = await read("?days=30"), quarter = await read("?days=90"), all = await read("");
    assert.deepEqual([month.totalBookings, month.totalRevenue], [1, 40], JSON.stringify(month));
    assert.deepEqual([quarter.totalBookings, quarter.totalRevenue], [2, 140]);
    assert.deepEqual([all.totalBookings, all.activeBuddies], [2, 3]);
  });
  it("read the same, however the rows happen to be stored", async () => {
    use();
    Object.assign(store, {
      rent_buddy_waitlist: [{ id: "w1", city: "Porto", category: null, status: "waiting" }, { id: "w2", city: "Lisbon", category: "city", status: "waiting" }],
      rent_buddy_fee_rules: [{ id: "f1", buddy_level: "new" }, { id: "f2", buddy_level: "pro" }], rent_buddy_marketplace_analytics_events: [],
    });
    store.rent_buddy_profiles[0].city = "Porto";
    store.rent_buddy_bookings.push({ id: "third", status: "requested", total_usd: 10, city: "Faro", category: "food", created_at: days(1) }, { id: "fourth", status: "accepted", total_usd: 10, city: "Porto", category: "night", created_at: days(1) });
    const figures = async () => {
      const { period: _now, ...marketplace } = (await call(marketplaceRouter, "GET", "/rent-a-buddy/admin/marketplace/analytics")).body;
      return JSON.stringify([(await call(rentABuddyRouter, "GET", "/rent-a-buddy/admin/analytics")).body, marketplace]);
    };
    const before = await figures();
    for (const word of ["Faro", "requested", "Porto:any", "pro"]) assert.ok(before.includes(word), `control: ${word}`);
    for (const table of ["rent_buddy_bookings", "rent_buddy_waitlist", "rent_buddy_profiles", "rent_buddy_fee_rules"]) {
      store[table].reverse();
      assert.equal(await figures(), before, table);
    }
  });
  it("are refused when one could not be read", async () => {
    use({ rent_buddy_bookings: { message: "down" } });
    assert.ok((await call(rentABuddyRouter, "GET", "/rent-a-buddy/admin/analytics?days=30")).status >= 500);
  });
});

it("a control that does not exist is refused, and nothing is written down as changed", async () => {
  use();
  assert.equal((await call(rolloutRouter, "PATCH", "/admin/rent-buddy/global-controls", { force_delayed_posting: true })).status, 400);
  assert.equal(store.rent_buddy_launch_audit_log.length, 0);
});

it("a postcard leaves the passport with a state the database knows, and only its owner's", async () => {
  use();
  assert.equal((await call(passportRouter, "PATCH", `/passport/postcards/${CARD}/remove`)).status, 204);
  assert.deepEqual([store.passport_postcards[0].status, store.passport_postcards[0].pinned_at], ["deleted", null]);
  assert.equal((await call(passportRouter, "PATCH", `/passport/postcards/${OTHER}/remove`)).status, 403);
  assert.equal(store.passport_postcards[1].status, "active");
});
