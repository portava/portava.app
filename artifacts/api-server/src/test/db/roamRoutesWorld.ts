/**
 * roamRoutesWorld: the mounted Roam, Watch, Grid and Home routes over a throwaway database.
 * Used by roamPublicReplay.http.db.test.ts and roamOldAppRequests.http.db.test.ts. Not a test file.
 *
 * Real: the routes, the server's own client, PostgREST and the installed SQL. Synthetic: a bearer token is a person's id,
 * every person and post, and the hours a test moves when it says so.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express from "express";

import { _clearTestClient, _setTestClient } from "../../lib/http.js";
import mediaFeed from "../../routes/mediaFeed.js";
import mediaWorld from "../../routes/mediaWorld.js";
import roamOutings from "../../routes/roamOutings.js";
import wall from "../../routes/wall.js";
import type { World } from "./bookingOwnerWorld.ts";
import { gatewayClient, localGateway } from "./roamLocalGateway.ts";

type Json = Record<string, any>;
export type RoutesWorld = Awaited<ReturnType<typeof roamRoutesWorld>>;
export const inMs = (ms: number) => new Date(Date.now() + ms).toISOString();

export async function roamRoutesWorld(w: World) {
  await w.root.all(`INSERT INTO public.feature_flags(flag,enabled) SELECT unnest($1::text[]),true ON CONFLICT(flag) DO UPDATE SET enabled=true`,
    [["roam_activity_enabled", "roam_public_live_plans_enabled", "roam_assisted_offers_enabled", "shared_moments_enabled", "external_places_enabled",
      "live_places_enabled", "place_days_enabled", "MEDIA_FOLLOWING_ENABLED", "MEDIA_VIEW_MODE_GRID_ENABLED", "wall_enabled"]]);
  const people = new Set<string>();
  const gateway = await localGateway(w.url);
  const client = gatewayClient(gateway.origin, gateway.service, (token) => people.has(token) ? token : null);
  _setTestClient(client, true);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { Object.assign(req, { log: { warn() {}, error() {}, debug() {}, info() {} } }); next(); });
  for (const router of [roamOutings, wall, mediaWorld, mediaFeed]) app.use("/api", router);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

  async function person(label: string) {
    const id = randomUUID();
    await w.root.all("INSERT INTO auth.users(id,email) VALUES ($1,$2)", [id, `${id}@example.invalid`]);
    await w.root.all(`INSERT INTO public.profiles(id,handle,name,is_private) VALUES ($1,$2,$3,false)
      ON CONFLICT(id) DO UPDATE SET is_private=false`, [id, `${label}_${id.slice(0, 8)}`, label]);
    people.add(id);
    return id;
  }
  async function place(city: string) {
    const id = randomUUID();
    await w.root.all("INSERT INTO public.places(id,name,normalized_name,city,status) VALUES ($1,'Hall','hall',$2,'active')", [id, city]);
    return id;
  }
  /** One request through the mounted routes. A body makes it a POST. */
  async function call(who: string, path: string, body?: Json | null, status = 200): Promise<Json> {
    const res = await fetch(base + path, { method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${who}`, "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    const data = await res.json() as Json;
    assert.equal(res.status, status, `${path}: ${JSON.stringify(data)}`);
    return data;
  }
  const cmd = (action: string, more: Json = {}): Json => ({ action, checkpoint: 1, key: randomUUID(), ...more });
  const act = (who: string, outing: string, command: Json, status = 200) => call(who, `/roam/outings/${outing}/actions`, command, status);
  const block = (from: string, to: string) => w.root.all("INSERT INTO public.blocks(blocker_id,blocked_id) VALUES ($1,$2)", [from, to]);
  const unblock = (from: string, to: string) => w.root.all("DELETE FROM public.blocks WHERE blocker_id=$1 AND blocked_id=$2", [from, to]);

  /** A public Live Plan published, and unless told otherwise started, by its host through the routes. */
  async function livePlan(over: Json = {}, at: { host?: string; city?: string; place?: string; start?: false } = {}) {
    const host = at.host ?? await person("host"), city = at.city ?? `Town ${randomUUID().slice(0, 8)}`;
    const venue = at.place ?? await place(city), post = randomUUID(), id = randomUUID();
    await w.root.all("INSERT INTO public.posts(id,author_id,canonical_place_id) VALUES ($1,$2,$3)", [post, host, venue]);
    const terms = { id, postId: post, placeId: venue, publicMedia: true, activity: "walk", zone: "UTC", cohosts: [], capacity: 3, allowLate: true, waitlistEnabled: true,
      holdSeconds: 60, reconfirmSeconds: 60, meeting: "Museum entrance", startsAt: inMs(-10_000), endsAt: inMs(7_200_000), requestUntil: inMs(4_000_000),
      decisionUntil: inMs(5_000_000), meetUntil: inMs(6_000_000), ...over };
    assert.equal((await call(host, "/roam/publications", terms)).outcome, "published");
    if (at.start !== false) assert.equal((await act(host, id, cmd("start"))).outcome, "started");
    return { id, host, city, place: venue, post };
  }
  /** The city panel a person opens: the Live Plans they may ask to join, each with the card that asks. */
  const panel = async (who: string, city: string, party = 2) => (await call(who, "/roam/live-plans", { opened: true, city, party })).cards as Json[];

  return { client, base, people, person, place, call, cmd, act, block, unblock, livePlan, panel,
    async close() { server.closeAllConnections(); await new Promise((r) => server.close(r)); _clearTestClient(); await gateway.stop(); } };
}
