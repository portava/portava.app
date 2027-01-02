/**
 * The routes tell the other person: an accepted friend request (three ways to accept one), an invitation to a circle, new or
 * renewed, and one to a meetup. The notices themselves are pinned in socialActivityNotifications.test.ts.
 *
 * Run: node --import tsx/esm --test src/test/invitationNotices.route.test.ts
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { makeFakeClient } from "./telegraphCertificationHarness.js";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import friendsRouter from "../routes/friends.js";
import requestsRouter from "../routes/requests.js";
import meetupsRouter from "../routes/meetups.js";

const [ALICE, BOB, REQ, MEET] = ["a", "b", "c", "d"].map((x) => `${x}0000000-0000-4000-8000-000000000001`);
const person = (id: string, handle: string) => ({ id, handle, username: handle, role: "user", account_status: "active", date_of_birth: "1990-01-01" });
let store: ReturnType<typeof makeFakeClient>, server: http.Server, base = "";

function use(extra: Record<string, any[]> = {}) {
  store = makeFakeClient({ profiles: [person(ALICE, "alice"), person(BOB, "bob")], blocks: [], notifications: [], friend_requests: [], user_friendships: [], circle_invites: [], circle_memberships: [], ...extra });
  _setTestClient(store as any, true); _setTestServiceClient(store as any);
}
async function call(who: string, path: string, body: object = {}) {
  const res = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${who}` }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() as any };
}
/** The notice goes out beside the answer: wait for it. */
async function told() {
  const rows = store._store.notifications as Array<Record<string, any>>;
  for (let i = 0; i < 100 && rows.length === 0; i += 1) await new Promise((r) => setTimeout(r, 5));
  return rows.map((n) => [n.user_id, n.event_type]);
}
const pending = { id: REQ, requester_id: ALICE, recipient_id: BOB, status: "pending" };

describe("the other person is told", () => {
  before(async () => {
    const app = express(); app.use(express.json());
    app.use((req: any, _res, next) => { req.log = { error() {}, warn() {}, info() {} }; next(); });
    for (const router of [friendsRouter, requestsRouter, meetupsRouter]) app.use("/api", router);
    server = app.listen(0, "127.0.0.1"); await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as any).port}/api`;
  });
  after(() => { server.close(); _setTestClient(null as any, false); _setTestServiceClient(null as any); });

  for (const [name, path, body] of [
    ["on the profile", `/friend-requests/${REQ}/accept`, {}],
    ["in the requests", `/me/requests/friend_request/${REQ}/accept`, {}],
    ["by asking back", `/users/${ALICE}/friend-request`, {}],
  ] as const) {
    it(`a friend request accepted ${name}`, async () => {
      use({ friend_requests: [{ ...pending }] });
      const res = await call(BOB, path, body);
      assert.deepEqual([res.status, res.body.status], [200, "friends"], JSON.stringify(res.body));
      assert.deepEqual(await told(), [[ALICE, "trip_crew.friend_accepted"]]);
    });
  }

  it("an invitation to a circle, new or renewed", async () => {
    for (const circle_invites of [[], [{ id: REQ, owner_id: ALICE, recipient_id: BOB, status: "cancelled", responded_at: null }]]) {
      use({ circle_invites });
      const res = await call(ALICE, "/circle-invites", { recipientId: BOB });
      assert.equal(res.body.status, "pending", JSON.stringify(res.body));
      assert.deepEqual(await told(), [[BOB, "trip_crew.circle_invite"]]);
    }
  });

  it("an invitation to a meetup", async () => {
    use({ meetups: [{ id: MEET, creator_id: ALICE, title: "Coffee", status: "proposed", trip_id: null, circle_owner_id: null, visibility: "public" }], meetup_invites: [], user_friendships: [{ user_a: ALICE, user_b: BOB }] });
    const res = await call(ALICE, `/meetups/${MEET}/invites`, { userIds: [BOB] });
    assert.deepEqual([res.status, res.body.invited], [200, [BOB]], JSON.stringify(res.body));
    assert.deepEqual(await told(), [[BOB, "trip_crew.meetup_invite"]]);
  });
});
