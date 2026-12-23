/**
 * The city beside a message request is the sender's position, so it goes out only when the sender lets others see it,
 * not while their sharing is paused, off or switched off, and not when that could not be read.
 *
 * Run: node --import tsx/esm --test src/test/messageRequestSenderCity.test.ts
 */
import { after, before, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import messagingRouter from "../routes/messaging.js";
import { crewStore, type CrewStore } from "./helpers/crewStore.js";

const ME = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", ANA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", BEN = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const SETTINGS = "location_preferences", MASTER = "user_privacy_settings";
const world = (over: Record<string, any[]> = {}): CrewStore => crewStore({
  profiles: [ME, ANA, BEN].map((id) => ({ id, handle: id.slice(0, 4), username: id.slice(0, 4), name: "N", account_status: "active", user_account_states: [] })),
  message_requests: [ANA, BEN].map((sender_id, i) => ({ id: `r-${i}`, sender_id, recipient_id: ME, status: "pending", preview_text: "Hi", created_at: "2026-12-23T10:00:00.000Z" })),
  user_location_state: [{ user_id: ANA, city: "Cebu City" }, { user_id: BEN, city: "Manila" }], ...over,
}, { me: ME });

let server: http.Server, base = "";
before(async () => {
  const app = express();
  app.use((req: any, _res, next) => { req.log = { error() {}, warn() {}, info() {}, debug() {} }; next(); });
  app.use("/api", messagingRouter);
  await new Promise<void>((ok) => { server = app.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${(server.address() as any).port}/api`; ok(); }); });
});
after(() => new Promise<void>((ok) => server.close(() => ok())));
/** The cities of Ana and Ben, in that order; both requests are always listed. */
async function cities(store: CrewStore): Promise<unknown[]> {
  _setTestClient(store.client, true); _setTestServiceClient(store.client);
  const res = await fetch(`${base}/me/message-requests`, { headers: { authorization: "Bearer me" } }), text = await res.text();
  assert.equal(res.status, 200, text);
  const { requests } = JSON.parse(text) as { requests: any[] };
  return [ANA, BEN].map((id) => { const sender = requests.find((r) => r.sender.id === id)!.sender; assert.ok("city" in sender); return sender.city; });
}

it("a sender who made no choice, or who shares, is shown with the city as before", async () => {
  assert.deepEqual(await cities(world()), ["Cebu City", "Manila"]);
  assert.deepEqual(await cities(world({ [SETTINGS]: [{ user_id: ANA, location_mode: "city_only", sharing_paused: false }], [MASTER]: [{ user_id: ANA, allow_location_sharing: true }] })), ["Cebu City", "Manila"]);
});
for (const [why, how] of [
  ["paused", { [SETTINGS]: [{ user_id: ANA, location_mode: "nearby", sharing_paused: true }] }],
  ["location mode Off", { [SETTINGS]: [{ user_id: ANA, location_mode: "off", sharing_paused: false }] }],
  ["location sharing switched off", { [MASTER]: [{ user_id: ANA, allow_location_sharing: false }] }],
] as Array<[string, Record<string, any[]>]>) it(`${why}: no city for that sender, and the others stay as they are`, async () => {
  assert.deepEqual(await cities(world(how)), [null, "Manila"]);
});
for (const table of [SETTINGS, MASTER]) it(`${table} fails, or gives no answer: the requests are listed, and no city is sent`, async () => {
  for (const way of ["fails", "silent"] as const) {
    const store = world(); store[way] = (q) => q.table === table;
    assert.deepEqual(await cities(store), [null, null], way);
  }
});
