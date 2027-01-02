/**
 * The list of saved Buddies and a Buddy's page leave out whom a block parts, in either direction, and say when they could
 * not be read. Both showed the name and the photo of a Buddy who had blocked the traveler, and answered "none" to a failed read.
 *
 * Run: node --import tsx/esm --test src/test/savedBuddies.route.test.ts
 */
import { after, before, it } from "node:test";
import assert from "node:assert/strict";
import { call, makeFakeClient, startRouter, type RouterHarness } from "./telegraphCertificationHarness.js";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import buddyRouter from "../routes/rentABuddy.js";

const id = (n: number) => `a0000000-0000-4000-8000-00000000000${n}`;
const [ME, KIND, BLOCKED_ME, BLOCKED] = [1, 2, 3, 4].map(id);
const card = (n: number, user_id: string) => ({ id: id(n), user_id, display_name: `Buddy ${n}`, categories: [], status: "active", admin_status: "active", risk_hold: false, legal_name: "Never sent" });
const seed = () => ({
  profiles: [ME, KIND, BLOCKED_ME, BLOCKED].map((x) => ({ id: x, handle: x, role: "user", account_status: "active" })),
  feature_flags: [{ flag: "rent_buddy_enabled", enabled: true }],
  blocks: [{ id: id(8), blocker_id: BLOCKED_ME, blocked_id: ME }, { id: id(9), blocker_id: ME, blocked_id: BLOCKED }],
  rent_buddy_profiles: [card(5, KIND), card(6, BLOCKED_ME), card(7, BLOCKED)],
  rent_buddy_saved: [card(5, KIND), card(6, BLOCKED_ME), card(7, BLOCKED), null]
    .map((profile, i) => ({ user_id: ME, buddy_id: profile?.id ?? id(i), rent_buddy_profiles: profile })),
});
let http: RouterHarness;
const saved = (errors = {}) => ask("/rent-a-buddy/saved", errors);
const ask = async (path: string, errors = {}) => {
  const db = makeFakeClient(seed(), { errors });
  _setTestClient(db, true); _setTestServiceClient(db as never);
  return call(http.base, "GET", path, ME);
};

before(async () => { http = await startRouter(buddyRouter); });
after(async () => { _setTestServiceClient(null); await http.close(); });

it("shows only those whom no block parts", async () => {
  const { status, body } = await saved();
  assert.equal(status, 200);
  assert.deepEqual(body.saved.map((b: { displayName: string }) => b.displayName), ["Buddy 5"]);
  assert.ok(!JSON.stringify(body).includes("Never sent"));
});

for (const table of ["rent_buddy_saved", "blocks"]) {
  it(`does not answer "none saved" when ${table} cannot be read`, async () => {
    const { status, body } = await saved({ [table]: { code: "08006", message: "connection lost" } });
    assert.equal(status, 503);
    assert.equal(body.saved, undefined);
  });
}

it("closes the page of a Buddy whom a block parts, in both ways to it", async () => {
  for (const [n, who, open] of [[5, KIND, true], [6, BLOCKED_ME, false], [7, BLOCKED, false]] as const) {
    for (const path of [`/rent-a-buddy/buddies/${id(n)}`, `/rent-a-buddy/by-user/${who}`]) {
      const { status, body } = await ask(path);
      assert.equal(status, 200);
      assert.equal(body.buddy?.displayName ?? null, open ? `Buddy ${n}` : null, path);
    }
  }
});

for (const table of ["rent_buddy_profiles", "blocks"]) {
  it(`does not answer "no such Buddy" when ${table} cannot be read`, async () => {
    assert.equal((await ask(`/rent-a-buddy/buddies/${id(5)}`, { [table]: { code: "08006", message: "connection lost" } })).status, 503);
  });
}
