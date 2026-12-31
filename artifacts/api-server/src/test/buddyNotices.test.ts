/**
 * What the Rent a Buddy pages promise to tell a person is told (services/notifications/buddyNotices.ts).
 *
 *   N1  a Buddy who comes tells the people who wait in that city, at most once a day, and the tap opens the Buddy;
 *   N2  not told: another city or category, a cancelled or ended entry, somebody told today, the Buddy, a city not open;
 *   N3  a block in either direction, or a block list that cannot be read: nobody across it is told;
 *   N4  the claim comes first: when it cannot be written, nobody is told;
 *   N5  more people wait than one read holds: all are told;
 *   R1  joining, listing and leaving the waitlist say so when the database refused, and joining again waits anew;
 *   R2  an applicant is told the decision, once, and only when it was saved;
 *   R3  a traveller is told of an offer; R4 the people who wait for a city are told when it opens or goes on.
 *
 * Run: node --import tsx/esm --test src/test/buddyNotices.test.ts
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { makeFakeClient } from "./telegraphCertificationHarness.js";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { notifyCityOpened, notifyWaitlistedTravelers } from "../services/notifications/buddyNotices.js";
import rentABuddyRouter, { TRAINING_CHECKLIST_ITEMS } from "../routes/rentABuddy.js";
import rentABuddySpecRouter from "../routes/rentABuddySpec.js";
import rentABuddyMarketplaceRouter from "../routes/rentABuddyMarketplace.js";
import rentABuddyRolloutRouter from "../routes/rentABuddyRollout.js";

const id = (n: number) => `a0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ME, ADMIN, BUDDY_USER] = [id(1), id(50), id(9)];
const BUDDY = { id: id(900), user_id: BUDDY_USER, city: "Lisbon", categories: ["city", "nightlife"] };
const NOW = Date.now(), HOUR = 3_600_000, at = (ms: number) => new Date(NOW + ms).toISOString();
const entry = (n: number, over: object = {}) => ({
  id: id(10_000 + n), user_id: id(n), city: "Lisbon", category: null, status: "active", notified_at: null, expires_at: null, created_at: at(-n * HOUR), ...over,
});
type Db = ReturnType<typeof makeFakeClient>;
/** Whose payout setup is finished. */
const payable = (...users: string[]) => ({
  payment_parties: users.map((user) => ({ id: `party-${user}`, profile_id: user })),
  rent_buddy_payment_recipients: users.map((user) => ({
    party_id: `party-${user}`, provider: "stripe", provider_account_id: "acct", onboarding: "verified", onboarding_status: "verified", charges_enabled: true, payouts_enabled: true,
  })),
});
const db = (waitlist: object[], extra: Record<string, any[]> = {}, errors: object = {}): Db => makeFakeClient({
  feature_flags: [{ flag: "rent_buddy_enabled", enabled: true }], rent_buddy_waitlist: waitlist, blocks: [], notifications: [], rent_buddy_city_rollouts: [{ id: "r1", city: "Lisbon", status: "public_mvp" }],
  profiles: [1, 2, 3, 9].map((n) => ({ id: id(n), handle: `p${n}`, username: `p${n}`, role: "user" })), ...payable(BUDDY_USER, id(8), ME), ...extra,
}, { errors } as any);
const notices = (sc: Db) => sc._store.notifications as Array<Record<string, any>>;
const told = (sc: Db) => notices(sc).map((n) => n.user_id).sort();
const come = (sc: Db, now = NOW, buddy = BUDDY) => notifyWaitlistedTravelers(sc as any, buddy, now);

describe("a Buddy comes to a city where people wait", () => {
  it("N1: tells each of them once a day, and the tap opens the Buddy", async () => {
    const sc = db([entry(1), entry(2, { city: "LISBON", category: "nightlife" })]);
    assert.equal(await come(sc), 2);
    assert.deepEqual(told(sc), [id(1), id(2)]);
    const { event_type, title, action_url } = notices(sc).find((n) => n.user_id === ME)!;
    assert.deepEqual([event_type, title, action_url], ["rent_buddy.waitlist_match", "A Buddy is there in Lisbon", `/(rent-a-buddy)/buddy/${BUDDY.id}`]);
    assert.equal(await come(sc, NOW + HOUR, { ...BUDDY, id: id(901), user_id: id(8) }), 0);
    assert.equal(told(sc).length, 2);
    notices(sc).length = 0;
    assert.equal(await come(sc, NOW + 25 * HOUR), 2, "a day later they are told again");
  });

  it("N1b: a Buddy who does not want to be recommended is not named; nor when that cannot be read; the people go on waiting", async () => {
    const chosen = (on: boolean) => ({ compass_user_preferences: [{ user_id: BUDDY_USER, rent_buddy_discoverable: on }] });
    for (const [why, sc] of [["off", db([entry(1)], chosen(false))], ["unreadable", db([entry(1)], {}, { compass_user_preferences: { message: "down" } })]] as const) {
      assert.equal(await come(sc), 0, why);
      assert.deepEqual([told(sc), sc._store.rent_buddy_waitlist[0].notified_at], [[], null], why);
    }
    assert.equal(await come(db([entry(1)], chosen(true))), 1, "CONTROL: switched on");
  });

  it("N1c: while Rent a Buddy is switched off, or its switch cannot be read, nobody is told; the people go on waiting", async () => {
    const off = [{ flag: "rent_buddy_enabled", enabled: false }];
    for (const [why, sc] of [["off", db([entry(1)], { feature_flags: off })], ["no such row", db([entry(1)], { feature_flags: [] })], ["unreadable", db([entry(1)], {}, { feature_flags: { message: "down" } })]] as const) {
      assert.equal(await come(sc), 0, why);
      assert.deepEqual([told(sc), sc._store.rent_buddy_waitlist[0].notified_at], [[], null], why);
    }
  });

  it("N2: leaves out everybody it does not concern", async () => {
    const sc = db([
      entry(1, { city: "Porto" }), entry(2, { category: "shopping" }), entry(3, { status: "cancelled" }), entry(9),
      entry(4, { expires_at: at(-HOUR) }), entry(5, { notified_at: at(-HOUR) }),
    ]);
    assert.equal(await come(sc), 0);
    for (const status of ["waitlist_only", "beta_testing", "paused", "suspended"]) {
      const closed = db([entry(1)], { rent_buddy_city_rollouts: [{ id: "r1", city: "Lisbon", status }] });
      assert.equal(await come(closed), 0, status);
      assert.equal(closed._store.rent_buddy_waitlist[0].notified_at, null, "and is still to be told");
    }
    assert.deepEqual(told(sc), []);
  });

  it("N2a: says nothing of a Buddy who cannot be booked yet, and they are still to be told", async () => {
    const [ready] = payable(BUDDY_USER).rent_buddy_payment_recipients;
    for (const rows of [[], [{ ...ready, onboarding: "pending", onboarding_status: "pending" }], [{ ...ready, charges_enabled: false }]]) {
      const sc = db([entry(1)], { rent_buddy_payment_recipients: rows });
      assert.equal(await come(sc), 0);
      assert.equal(sc._store.rent_buddy_waitlist[0].notified_at, null);
    }
    assert.equal(await come(db([entry(1)], {}, { rent_buddy_payment_recipients: { message: "down" } })), 0, "not known: nobody is told");
  });

  it("N3: tells nobody across a block, and nobody when the blocks cannot be read", async () => {
    const waiting = [entry(1), entry(2), entry(3)];
    const blocks = [{ id: "b1", blocker_id: id(1), blocked_id: BUDDY_USER }, { id: "b2", blocker_id: BUDDY_USER, blocked_id: id(2) }];
    const sc = db(waiting, { blocks });
    assert.equal(await come(sc), 1);
    assert.deepEqual(told(sc), [id(3)]);
    const unread = db(waiting, {}, { blocks: { message: "down" } });
    assert.equal(await come(unread), 0);
    assert.deepEqual(told(unread), []);
  });

  it("N4: tells nobody when it cannot note down that they were told", async () => {
    const sc = db([entry(1)], {}, { rent_buddy_waitlist: { message: "down", ops: ["update"] } });
    assert.equal(await come(sc), 0);
    assert.deepEqual(told(sc), []);
  });

  it("N5: tells everybody when more wait than one read holds", async () => {
    const people = Array.from({ length: 450 }, (_, i) => i + 1000);
    const sc = db(people.map((n) => entry(n)));
    assert.equal(await notifyCityOpened(sc as any, "Lisbon", NOW), 450);
    assert.equal(new Set(told(sc)).size, 450);
  });
});

describe("the routes", () => {
  let server: http.Server, base = "", store: Db;
  const use = (sc: Db) => { store = sc; _setTestClient(sc as any, true); _setTestServiceClient(sc as any); };
  const open = {
    feature_flags: [{ flag: "rent_buddy_enabled", enabled: true }], rent_buddy_global_controls: [{ id: 1, all_bookings_paused: false }],
    rent_buddy_admin_actions: [], rent_buddy_profiles: [],
  };
  const admins = [{ id: ADMIN, role: "admin", account_status: "active" }, { id: ME, handle: "p1", username: "p1", role: "user" }, { id: BUDDY_USER, handle: "p9", username: "p9", role: "user" }];
  const call = async (method: string, path: string, body?: unknown, who = ME) => {
    const res = await fetch(base + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${who}` }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: await res.json() as any };
  };
  /** The notice goes out beside the answer: wait for it. */
  const arrived = async (count: number) => { for (let i = 0; i < 100 && notices(store).length < count; i += 1) await new Promise((r) => setTimeout(r, 5)); return notices(store); };
  /** Nothing new after the `had` ones. They stay where they are: what the person has heard decides what is news. */
  const quiet = async (had = 0) => { await new Promise((r) => setTimeout(r, 60)); assert.deepEqual(notices(store).slice(had), []); };
  const refused = (res: { status: number; body: any }) => assert.deepEqual([res.status, res.body.error], [500, "db_error"]);
  const down = (table: string, op: string) => ({ [table]: { message: "down", ops: [op] } });
  before(async () => {
    const app = express(); app.use(express.json());
    for (const router of [rentABuddyRouter, rentABuddySpecRouter, rentABuddyMarketplaceRouter, rentABuddyRolloutRouter]) app.use("/api", router);
    server = app.listen(0, "127.0.0.1"); await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as any).port}/api`;
  });
  after(() => { server.close(); _setTestClient(null as any, false); _setTestServiceClient(null as any); });

  it("R1: the waitlist says so when the database refused, and joining again waits anew", async () => {
    const path = "/rent-a-buddy/waitlist", table = "rent_buddy_waitlist";
    use(db([entry(1)], open, down(table, "select"))); refused(await call("GET", path));
    use(db([entry(1)], open, down(table, "upsert"))); refused(await call("POST", path, { city: "Lisbon" }));
    use(db([entry(1)], open, down(table, "delete"))); refused(await call("DELETE", `${path}/Lisbon`));
    assert.equal(store._store[table].length, 1);
    use(db([entry(1), entry(2)], open));
    assert.deepEqual((await call("GET", path)).body.waitlist.map((w: any) => w.city), ["Lisbon"]);
    assert.deepEqual((await call("DELETE", `${path}/Lisbon`)).body, { ok: true });
    assert.deepEqual(store._store[table].map((w: any) => w.user_id), [id(2)]);
    const joined = await call("POST", path, { city: "Lisbon", budgetUsd: 40 });
    assert.equal(joined.status, 201, JSON.stringify(joined.body));
    const [row] = store._observed.upserts.find((u: any) => u.table === table)!.rows;
    assert.deepEqual([row.status, row.notified_at, row.expires_at, row.budget_usd], ["active", null, null, 40]);
  });

  it("R2: an applicant is told the decision, once, and only when it was saved", async () => {
    const path = "/rent-a-buddy/admin/applications/app1";
    const waiting = (errors: object = {}) => db([entry(2)], {
      ...open, profiles: admins, rent_buddy_applications: [{ id: "app1", user_id: ME, city: "Lisbon", categories: ["city"], languages: [], status: "under_review" }],
      rent_buddy_training_checklist: TRAINING_CHECKLIST_ITEMS.map((_, i) => ({ id: `t${i}`, application_id: "app1", completed: true })),
    }, errors);
    use(waiting()); assert.equal((await call("PATCH", path, { status: "rejected", reviewNotes: "private note" }, ADMIN)).status, 200);
    const [no] = await arrived(1);
    assert.deepEqual([no.user_id, no.event_type, no.action_url], [ME, "rent_buddy.application_rejected", "/(rent-a-buddy)/buddy-dashboard"]);
    assert.doesNotMatch(JSON.stringify(no), /private note/, "the note is for the administrators");
    assert.equal((await call("PATCH", path, { status: "rejected" }, ADMIN)).status, 200); await quiet(1);

    use(waiting()); const yes = await call("PATCH", path, { status: "approved" }, ADMIN);
    assert.equal(yes.status, 200, JSON.stringify(yes.body));
    assert.deepEqual((await arrived(2)).map((n) => [n.user_id, n.event_type]).sort(), [[ME, "rent_buddy.application_approved"], [id(2), "rent_buddy.waitlist_match"]]);
    store._store.rent_buddy_profiles[0].status = "active"; // an active Buddy whose categories are saved again
    assert.equal((await call("PATCH", path, { status: "approved", approvedCategories: ["city"] }, ADMIN)).status, 200); await quiet(2);

    use(waiting(down("rent_buddy_applications", "update"))); refused(await call("PATCH", path, { status: "rejected" }, ADMIN)); await quiet();
    use(waiting(down("rent_buddy_profiles", "upsert"))); refused(await call("PATCH", path, { status: "approved" }, ADMIN)); await quiet();
  });

  it("R2b: the page was not reached the first time: the second time tells the applicant, a third time nobody", async () => {
    const path = "/rent-a-buddy/admin/applications/app1", errors: Record<string, any> = down("rent_buddy_profiles", "update");
    use(db([], {
      ...open, profiles: admins, rent_buddy_applications: [{ id: "app1", user_id: ME, city: "Lisbon", categories: ["city"], languages: [], status: "under_review" }],
      rent_buddy_profiles: [{ id: "b1", user_id: ME, city: "Lisbon", status: "pending" }],
    }, errors));
    refused(await call("PATCH", path, { status: "rejected" }, ADMIN)); await quiet();
    for (const key of Object.keys(errors)) delete errors[key];
    assert.equal((await call("PATCH", path, { status: "rejected" }, ADMIN)).status, 200);
    assert.deepEqual((await arrived(1)).map((n) => [n.user_id, n.event_type]), [[ME, "rent_buddy.application_rejected"]]);
    assert.equal((await call("PATCH", path, { status: "rejected" }, ADMIN)).status, 200); await quiet(1);
  });

  it("R2a: the Buddy page of a rejected applicant says so, a Buddy stays one, and applying again is under review", async () => {
    const path = "/rent-a-buddy/admin/applications/app1";
    const applied = (status: string, errors: object = {}) => db([], {
      ...open, profiles: admins, rent_buddy_applications: [{ id: "app1", user_id: ME, city: "Lisbon", categories: ["city"], languages: [], status: "under_review" }],
      rent_buddy_profiles: [{ id: "b1", user_id: ME, city: "Lisbon", status }, { id: "b2", user_id: id(2), city: "Lisbon", status: "pending" }],
    }, errors);
    const shown = () => (store._store.rent_buddy_profiles as any[]).slice(0, 2).map((p) => p.status);
    use(applied("pending")); assert.equal((await call("PATCH", path, { status: "rejected" }, ADMIN)).status, 200);
    assert.deepEqual(shown(), ["rejected", "pending"]);
    assert.equal((await call("PATCH", path, { status: "under_review" }, ADMIN)).status, 200);
    assert.deepEqual(shown(), ["pending", "pending"], "looked at once more");
    use(applied("active")); assert.equal((await call("PATCH", path, { status: "rejected" }, ADMIN)).status, 200);
    assert.deepEqual(shown(), ["active", "pending"]);
    use(applied("pending", down("rent_buddy_profiles", "update"))); refused(await call("PATCH", path, { status: "rejected" }, ADMIN)); await quiet();
    use(applied("rejected")); const again = await call("POST", "/rent-a-buddy/apply", { city: "Lisbon", categories: ["city"] });
    assert.equal(again.status, 201, JSON.stringify(again.body));
    assert.deepEqual(shown(), ["pending", "pending"]);
  });

  it("R3: a traveller is told of an offer on the open request", async () => {
    const sc = db([], {
      ...open, profiles: admins, rent_buddy_profiles: [{ ...BUDDY, status: "active", admin_status: "active" }], rent_buddy_offers: [],
      rent_buddy_requests: [{ id: "rq1", traveler_id: ME, city: "Lisbon", category: "city", status: "open" }],
      payment_parties: [{ id: "party", profile_id: BUDDY_USER }],
      rent_buddy_payment_recipients: [{ party_id: "party", provider: "stripe", provider_account_id: "acct", onboarding: "verified", onboarding_status: "verified", charges_enabled: true, payouts_enabled: true }],
    });
    const rpc = sc.rpc; (sc as any).rpc = (name: string, args: any) => name === "rab_radar_visible" ? Promise.resolve({ data: [{ id: "rq1" }], error: null }) : rpc(name, args);
    use(sc);
    const sent = await call("POST", "/rent-a-buddy/requests/rq1/offers", { proposedPriceUsd: 40 }, BUDDY_USER);
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    const [notice] = await arrived(1);
    assert.deepEqual([notice.user_id, notice.event_type, notice.action_url], [ME, "rent_buddy.offer_received", "/(rent-a-buddy)/offers?requestId=rq1"]);
  });

  it("R4: people who wait for a city are told when it opens, or goes on", async () => {
    const city = (status: string, errors: object = {}) => db([entry(2)], {
      ...open, profiles: admins, rent_buddy_city_rollouts: [{ id: "r1", city: "Lisbon", status }], rent_buddy_qa_checklists: [], rent_buddy_rollout_audit_log: [],
    }, errors);
    const path = "/admin/rent-buddy/rollout/cities/r1";
    use(city("beta_testing")); const opened = await call("POST", `${path}/advance-status`, { overrideReason: "launch" }, ADMIN);
    assert.deepEqual([opened.status, opened.body.toStatus], [200, "public_mvp"], JSON.stringify(opened.body));
    const [notice] = await arrived(1);
    assert.deepEqual([notice.user_id, notice.event_type, notice.action_url], [id(2), "rent_buddy.waitlist_city_open", "/(rent-a-buddy)/search?city=Lisbon"]);
    use(city("paused")); assert.equal((await call("POST", `${path}/resume`, { resumeStatus: "public_mvp", overrideReason: "launch" }, ADMIN)).status, 200); assert.equal((await arrived(1)).length, 1);
    use(city("paused")); assert.equal((await call("POST", `${path}/resume`, { resumeStatus: "beta_testing" }, ADMIN)).status, 200); await quiet();
    use(city("beta_testing", down("rent_buddy_city_rollouts", "update"))); refused(await call("POST", `${path}/advance-status`, { overrideReason: "launch" }, ADMIN)); await quiet();
  });
});
