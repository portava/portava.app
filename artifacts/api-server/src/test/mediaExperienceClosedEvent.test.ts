/**
 * Media tells about an event only whom the event's own page tells.
 *
 * GET /media/experiences/:id, and the button "View event" under a post that is linked to an event,
 * asked for the audience of the event and not for its state. The title, the start and the end of a
 * public event that was still a draft, or was cancelled or archived, went to everybody who knew its
 * id, and so did an event of a circle or a trip to somebody who had answered it and then left.
 *
 * Every case asks the rule of the event's page first and holds Media against that answer.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/mediaExperienceClosedEvent.test.ts
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { _clearTestClient, _setTestClient } from "../lib/http.js";
import { _markPostgrestBackedForTest } from "../lib/supabase.js";
import { readEventViewAccess } from "../lib/eventViewAccess.js";
import { ownedFilesWorld, type OwnedFilesWorld } from "./helpers/ownedFilesWorld.js";
import mediaWorldRouter from "../routes/mediaWorld.js";
import mediaActionsRouter from "../routes/mediaActions.js";

type Row = Record<string, any>;
const id = (kind: string, n: number) => `ae000000-0000-4000-${kind}-00000000000${n}`;
const HOST = id("a000", 1), READER = id("a000", 2), EVENT = id("b000", 1), POST = id("c000", 1), CIRCLE = id("a000", 3), TRIP = id("d000", 1);
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
let w: OwnedFilesWorld, server: http.Server, base = "";

before(async () => {
  const app = express();
  app.use((req: any, _res, next) => { req.log = { info() {}, debug() {}, warn() {}, error() {} }; next(); });
  app.use(mediaWorldRouter, mediaActionsRouter);
  await new Promise<void>((ready) => { server = app.listen(0, "127.0.0.1", () => ready()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => { _clearTestClient(); server.close(); });

async function asked(event: Row, more: Record<string, Row[]> = {}) {
  w = ownedFilesWorld();
  _markPostgrestBackedForTest(w.client);
  _setTestClient(w.client, true);
  w.tokens.reader = READER;
  const t = w.tables as Record<string, Row[]>;
  t.profiles = [HOST, READER, CIRCLE].map((who) => ({ id: who, account_status: "active", role: "user", is_private: false, handle: who.slice(-4), name: "N", avatar_url: null, cover_photo_url: null, user_account_states: [] }));
  const row = { id: EVENT, host_id: HOST, title: "Dinner at my flat", state: "open", visibility: "public", starts_at: inDays(2), ends_at: inDays(2.1), circle_id: null, trip_id: null, verified_only: false, trust_score_min: null, age_min: null, age_max: null, ...event };
  t.events = [row];
  t.post_event_links = [{ post_id: POST, event_id: EVENT }];
  t.posts = [{ id: POST, author_id: HOST, visibility: "public", status: "active", post_status: "published", content: "soon", created_at: inDays(-1), published_at: inDays(-1), publish_at: null, deleted_at: null, tombstoned_at: null, trip_id: null, media_urls: [], location_privacy_mode: "none", location_name: null, location_city: null, location_country: null, canonical_place_id: null, geo_restriction: null, age_restriction_enabled: false, age_min: null, age_max: null, profiles: t.profiles[0], post_media: [{ id: id("e000", 1), media_type: "image", public_url: `post-media/${HOST}/1.jpg`, processing_status: "ready", moderation_status: "approved", sort_order: 0 }] }];
  Object.assign(t, more);
  const page = await readEventViewAccess(w.client, row as any, READER);
  const get = async (path: string) => (await fetch(`${base}${path}`, { headers: { authorization: "Bearer reader" } })).text();
  const experience = await get(`/media/experiences/${EVENT}`), actions = await get(`/media/${POST}/actions`);
  return { page, named: experience.includes("Dinner at my flat"), told: experience.includes(row.starts_at), button: actions.includes("view_event") };
}
const CLOSED = { page: "denied", named: false, told: false, button: false };
const OPEN = { page: "allowed", named: true, told: true, button: true };
const answered = { event_rsvps: [{ event_id: EVENT, user_id: READER, status: "going" }] };

describe("an event whose page does not open", () => {
  for (const state of ["draft", "cancelled", "archived"]) {
    it(`a public one that is ${state}`, async () => assert.deepEqual(await asked({ state }), CLOSED));
  }
  it("one of a circle, for somebody who had answered it and left the circle", async () => {
    assert.deepEqual(await asked({ visibility: "circle", circle_id: CIRCLE }, answered), CLOSED);
  });
  it("one of a trip, for somebody who had answered it and left the trip", async () => {
    assert.deepEqual(await asked({ visibility: "trip", trip_id: TRIP }, answered), CLOSED);
  });
});

describe("control: an event whose page opens", () => {
  it("a public one", async () => assert.deepEqual(await asked({}), OPEN));
  it("one for friends, for somebody who answered it", async () => assert.deepEqual(await asked({ visibility: "friends_only" }, answered), OPEN));
  it("a cancelled one, for its co-host", async () => {
    assert.deepEqual(await asked({ state: "cancelled" }, { event_roles: [{ event_id: EVENT, user_id: READER, role: "co_host" }] }), OPEN);
  });
});
