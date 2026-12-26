/**
 * The Buddy's own packages and extras: the names the app reads, a changed service that is checked again, and a read that
 * failed said as such (it used to look like an empty list).
 */
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import rentABuddyRouter from "../routes/rentABuddy.js";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { call as send, makeFakeClient, startRouter } from "./telegraphCertificationHarness.js";

const ME = "11111111-1111-4111-8111-111111111111", ROW = "22222222-2222-4222-8222-222222222222";
const PACKAGE = { id: ROW, buddy_id: "b1", title: "Night market", description: null, category: "food", duration_h: 2.5, price_usd: "60.00", max_group: 4, is_active: true,
  stops: ["Gate", "Stalls"], meetup_rules: "Exit 3", admin_review_status: "approved", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" };
const EXTRA = { id: ROW, buddy_id: "b1", title: "Pickup", description: "By taxi", price_usd: "20.00", is_active: true, created_at: "2026-01-01T00:00:00Z" };
let store: any;
const use = (errors: object = {}) => {
  const sc = makeFakeClient({
    profiles: [{ id: ME, handle: "anna", username: "anna", role: "user", account_status: "active", date_of_birth: "1990-01-01" }],
    feature_flags: [{ flag: "rent_buddy_enabled", enabled: true }], rent_buddy_profiles: [{ id: "b1", user_id: ME }],
    rent_buddy_packages: [{ ...PACKAGE }, { ...PACKAGE, id: "other", buddy_id: "b2" }], rent_buddy_addons: [{ ...EXTRA }],
  }, { errors } as any);
  store = sc._store; _setTestClient(sc as any, true); _setTestServiceClient(sc as any);
};
const call = async (method: "GET" | "PATCH", path: string, body?: unknown) => {
  const server = await startRouter(rentABuddyRouter as any);
  try { return await send(server.base, method, path, ME, body); } finally { await server.close(); }
};
afterEach(() => { _setTestClient(null as any, false); _setTestServiceClient(null as any); });

describe("a Buddy's own packages", () => {
  it("arrive under the names the app reads", async () => {
    use();
    const packages = await call("GET", "/rent-a-buddy/dashboard/packages");
    assert.deepEqual(packages.body.packages, [{
      id: ROW, buddyId: "b1", title: "Night market", description: null, category: "food", durationH: 2.5, priceUsd: 60, maxGroup: 4, isActive: true,
      stops: ["Gate", "Stalls"], meetupRules: "Exit 3", adminReviewStatus: "approved", createdAt: PACKAGE.created_at, updatedAt: PACKAGE.updated_at,
    }]);
    const extras = await call("GET", "/rent-a-buddy/dashboard/addons");
    assert.deepEqual(extras.body.addons, [{ id: ROW, buddyId: "b1", title: "Pickup", description: "By taxi", priceUsd: 20, isActive: true, createdAt: EXTRA.created_at }]);
  });

  it("another service is saved and checked again; the same one is not", async () => {
    use();
    const path = `/rent-a-buddy/dashboard/packages/${ROW}`, mine = () => [store.rent_buddy_packages[0].category, store.rent_buddy_packages[0].admin_review_status];
    assert.deepEqual((await call("PATCH", path, { title: "Night walk", category: "food" })).body, { ok: true });
    assert.deepEqual(mine(), ["food", "approved"]);
    assert.deepEqual((await call("PATCH", path, { category: "nightlife" })).body, { ok: true, adminReviewStatus: "pending" });
    assert.deepEqual(mine(), ["nightlife", "pending"]);
    store.rent_buddy_packages[0].admin_review_status = "disabled";
    await call("PATCH", path, { category: "city" });
    assert.deepEqual(mine(), ["city", "disabled"], "what the team took down stays down");
    assert.equal((await call("PATCH", path, { category: "" })).status, 400);
    assert.equal(store.rent_buddy_packages[1].category, "food", "nobody else's");
  });

  it("a list that could not be read is not an empty one", async () => {
    use({ rent_buddy_packages: { message: "down" }, rent_buddy_addons: { message: "down" } });
    for (const what of ["packages", "addons"]) assert.ok((await call("GET", `/rent-a-buddy/dashboard/${what}`)).status >= 500, what);
  });
});
