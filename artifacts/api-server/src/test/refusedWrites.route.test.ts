/**
 * A person who takes something away (a review, a share link, a reminder, a role, a consent, a saved Buddy) or changes their
 * Buddy page is told when the database refused. These answers said "ok" and nothing was changed.
 *
 * Run: node --import tsx/esm --test src/test/refusedWrites.route.test.ts
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { makeFakeClient } from "./telegraphCertificationHarness.js";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import eventsRouter from "../routes/events.js";
import postsRouter from "../routes/posts.js";
import buddyRouter from "../routes/rentABuddy.js";

const id = (c: string) => `${c}0000000-0000-4000-8000-000000000001`;
const [ANNA, BEN, EVENT, ROW, POST, COMMENT, BUDDY, BOOKING] = ["a", "b", "c", "d", "e", "f", "1", "2"].map(id);
const person = (x: string, handle: string) => ({ id: x, handle, username: handle, role: "user", account_status: "active", date_of_birth: "1990-01-01" });
const seed = () => ({
  profiles: [person(ANNA, "anna"), person(BEN, "ben")], blocks: [], feature_flags: [{ flag: "rent_buddy_enabled", enabled: true }],
  events: [{ id: EVENT, host_id: ANNA, title: "Walk", status: "open", visibility: "public" }],
  event_roles: [{ event_id: EVENT, user_id: BEN, role: "co_host" }], event_cohosts: [{ event_id: EVENT, user_id: BEN, permissions: {} }],
  event_reviews: [{ event_id: EVENT, reviewer_id: ANNA, rating: 4 }],
  event_share_links: [{ id: ROW, event_id: EVENT }], event_reminders: [{ id: ROW, event_id: EVENT, user_id: ANNA }],
  posts: [{ id: POST, user_id: ANNA, author_id: ANNA, visibility: "public", status: "active", trip_id: null }],
  post_reactions: [{ post_id: POST, user_id: ANNA, emoji: "x" }],
  posts_comments: [{ id: COMMENT, post_id: POST, deleted_at: null }], comment_likes: [{ comment_id: COMMENT, user_id: ANNA }],
  rent_buddy_profiles: [{ id: BUDDY, user_id: ANNA, bio: "old" }], rent_buddy_saved: [{ user_id: ANNA, buddy_id: BUDDY }],
  rent_buddy_addons: [{ id: ROW, buddy_id: BUDDY, title: "Photo stop" }], rent_buddy_availability: [],
  rent_buddy_bookings: [{ id: BOOKING, traveler_id: BEN, buddy_id: BUDDY, status: "scheduled" }], rent_buddy_safety_events: [],
  rent_buddy_tag_consents: [{ id: ROW, booking_id: BOOKING, requester_id: BEN, target_id: ANNA, consent_status: "pending" }],
});
let server: http.Server, base = "";
const consent = (s: ReturnType<typeof seed>) => s.rent_buddy_tag_consents[0].consent_status;

/** [what the person does, method, address, body, the table that refuses, has it happened?] */
const cases: Array<[string, string, string, object, string, (s: ReturnType<typeof seed>) => boolean]> = [
  ["removes a role", "DELETE", `/events/${EVENT}/roles/${BEN}`, {}, "event_roles", (s) => s.event_roles.length === 0],
  ["removes a role and the co-host rights left with it", "DELETE", `/events/${EVENT}/roles/${BEN}`, {}, "event_cohosts", (s) => s.event_cohosts.length === 0],
  ["removes their review", "DELETE", `/events/${EVENT}/reviews`, {}, "event_reviews", (s) => s.event_reviews.length === 0],
  ["revokes a share link", "DELETE", `/events/${EVENT}/share-link/${ROW}`, {}, "event_share_links", (s) => s.event_share_links.length === 0],
  ["removes a reminder", "DELETE", `/events/${EVENT}/reminders/${ROW}`, {}, "event_reminders", (s) => s.event_reminders.length === 0],
  ["takes a reaction back", "DELETE", `/posts/${POST}/reactions`, {}, "post_reactions", (s) => s.post_reactions.length === 0],
  ["takes a comment's like back", "DELETE", `/posts/${POST}/comments/${COMMENT}/like`, {}, "comment_likes", (s) => s.comment_likes.length === 0],
  ["agrees to be named", "POST", `/rent-a-buddy/tag-consents/${ROW}/approve`, {}, "rent_buddy_tag_consents", (s) => consent(s) === "approved"],
  ["does not want to be named", "POST", `/rent-a-buddy/tag-consents/${ROW}/decline`, {}, "rent_buddy_tag_consents", (s) => consent(s) === "declined"],
  ["takes the consent back", "DELETE", `/rent-a-buddy/tag-consents/${ROW}`, {}, "rent_buddy_tag_consents", (s) => consent(s) === "removed"],
  ["forgets a saved Buddy", "DELETE", `/rent-a-buddy/saved/${BUDDY}`, {}, "rent_buddy_saved", (s) => s.rent_buddy_saved.length === 0],
  ["changes the Buddy page", "PATCH", "/rent-a-buddy/me/profile", { bio: "new" }, "rent_buddy_profiles", (s) => s.rent_buddy_profiles[0].bio === "new"],
  ["changes the calendar", "PATCH", "/rent-a-buddy/me/availability", { entries: [{ date: "2026-12-30", isAvailable: false }] }, "rent_buddy_availability", (s) => s.rent_buddy_availability.length === 1],
  ["removes an extra", "DELETE", `/rent-a-buddy/dashboard/addons/${ROW}`, {}, "rent_buddy_addons", (s) => s.rent_buddy_addons.length === 0],
];

describe("a refused write is not answered with ok", () => {
  before(async () => {
    const app = express(); app.use(express.json());
    app.use((req: any, _res, next) => { req.log = { error() {}, warn() {}, info() {} }; next(); });
    for (const router of [eventsRouter, postsRouter, buddyRouter]) app.use("/api", router);
    server = app.listen(0, "127.0.0.1"); await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as any).port}/api`;
  });
  after(() => { server.close(); _setTestClient(null as any, false); _setTestServiceClient(null as any); });

  for (const [name, method, path, body, table, happened] of cases) {
    it(name, async () => {
      for (const refuses of [true, false]) {
        const store = makeFakeClient(seed(), refuses ? { errors: { [table]: { message: "refused", ops: ["insert", "update", "upsert", "delete"] } } } as any : undefined);
        _setTestClient(store as any, true); _setTestServiceClient(store as any);
        const res = await fetch(base + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${ANNA}` }, ...(method === "DELETE" ? {} : { body: JSON.stringify(body) }) });
        const answer = await res.json() as any;
        assert.deepEqual([res.status, answer.error ?? null], refuses ? [500, "db_error"] : [200, null], `${refuses ? "refused" : "accepted"}: ${JSON.stringify(answer)}`);
        assert.equal(happened(store._store as any), !refuses, refuses ? "nothing was changed" : "it was changed");
      }
    });
  }
});
