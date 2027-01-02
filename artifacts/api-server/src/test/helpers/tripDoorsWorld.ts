/**
 * The real routes over the in-memory database of ownedFilesWorld.ts, for suites
 * that hold what a door tells of a trip against what the trip's own page tells.
 */
import http from "node:http";
import express from "express";
import { _setTestClient, _clearTestClient } from "../../lib/http.js";
import { _markPostgrestBackedForTest, _setTestServiceClient } from "../../lib/supabase.js";
import { _resetHotPathCachesForTest } from "../../lib/hotPathCache.js";
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { globalErrorHandler } from "../../lib/errorEnvelope.js";
import { ownedFilesWorld, type OwnedFilesWorld } from "./ownedFilesWorld.js";

export type Row = Record<string, any>;
const uuid = (kind: string, n: number) => `ae000000-0000-4000-${kind}000-${String(n).padStart(12, "0")}`;
export const person = (n: number) => uuid("a", n);
export const thing = (n: number) => uuid("b", n);
export const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
/** The permissions of a place that is only the record of a trip that ended. */
export const RECORD = { access: "retained_record_only" };

export const tripRow = (over: Row): Row => ({
  id: thing(1), title: "Harvest", status: "upcoming", visibility: "private", destination_city: "Kyoto", destination_country: "Japan",
  start_date: day(10), end_date: day(14), timezone: "UTC", cover_url: null, show_header_publicly: false, show_on_profile: true, show_exact_dates: true,
  show_destination_city: true, show_in_discovery: false, allow_join_requests: false, max_members: null,
  created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", version: 1, neighborhoods: [], ...over,
});
/** A place on a trip as the database stores it: an invitation has the role `invited` and, by the column's default, the status `accepted`. */
export const seatRow = (trip: Row, user_id: string, role = "member", over: Row = {}): Row =>
  ({ trip_id: trip.id, user_id, role, status: "accepted", permissions: null, created_at: "2026-01-01T00:00:00Z", trips: trip, ...over });

const TABLES = ["trips", "trip_members", "blocks", "user_follows", "user_friendships", "friend_requests", "feature_flags", "user_privacy_settings",
  "profile_privacy_settings", "user_account_states", "events", "event_rsvps", "event_attendees", "posts", "message_thread_members"];

/** A new, empty database with these people in it; each one's name is also their sign-in. */
export function freshWorld(people: Record<string, string>): OwnedFilesWorld {
  _resetRateLimit(); _resetHotPathCachesForTest();
  const w = ownedFilesWorld();
  _markPostgrestBackedForTest(w.client);
  for (const t of TABLES) w.tables[t] ??= [];
  for (const [name, id] of Object.entries(people)) w.tokens[name] = id;
  w.tables.profiles = Object.entries(people).map(([name, id]) => ({
    id, account_status: "active", role: "user", is_private: false, passport_visibility: "public", handle: name, username: name, name, full_name: name, display_name: name,
    home_city: null, home_country: null, current_city: null, avatar_url: null, user_account_states: [], created_at: "2026-01-01T00:00:00Z", interests: [], spoken_languages: [], travel_styles: [],
  }));
  _setTestClient(w.client, true);
  _setTestServiceClient(w.client);
  return w;
}

export interface Doors {
  ask(who: string | null, path: string, body?: Row, method?: string, headers?: Record<string, string>): Promise<{ status: number; body: any; text: string }>;
  close(): void;
}

/** Serves these route modules, named from src/, under /api. */
export async function openDoors(modules: readonly string[]): Promise<Doors> {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { info() {}, debug() {}, warn() {}, error() {} }; next(); });
  for (const name of modules) app.use("/api", (await import(`../../${name}.js`)).default);
  app.use(globalErrorHandler);
  const server = http.createServer(app).listen(0, "127.0.0.1");
  await new Promise<void>((done) => server.once("listening", () => done()));
  const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
  return {
    async ask(who, path, body, method = body ? "POST" : "GET", headers = {}) {
      const r = await fetch(base + path, {
        method, redirect: "manual",
        headers: { ...headers, ...(who ? { authorization: `Bearer ${who}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const text = await r.text();
      let json: any = null;
      try { json = JSON.parse(text); } catch { /* a page */ }
      return { status: r.status, body: json, text };
    },
    close() { server.closeAllConnections(); server.close(); _clearTestClient(); _setTestServiceClient(null as any); },
  };
}
