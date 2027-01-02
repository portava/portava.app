/**
 * One world with a person who chooses (HOST) and a second person who looks
 * (VIEWER): over the real routes, on the in-memory choices database.
 */
import { createServer } from "node:http";
import express, { type Router } from "express";
import { compassPreferencesPatchSchema } from "../../lib/compassChoices.js";
import { _setTestClient } from "../../lib/http.js";
import { invalidateFlagsCache } from "../../compass/flags.js";
import { clearCompassProfileCache } from "../../compass/CompassProfileService.js";
import { saveCompassPreferences } from "../../compass/CompassPreferencesStore.js";
import { makeChoicesDb, type ChoicesDb } from "./choicesDb.js";

export const VIEWER = "00000000-0000-4000-8000-0000000000a1", HOST = "00000000-0000-4000-8000-0000000000b1", THIRD = "00000000-0000-4000-8000-0000000000b2";
type Row = Record<string, any>;

/** Filters that the choices database does not know (ranges, text search) let every row through. A limit counts, lists carry their count, and `.not(column, "is", null)` is kept. */
const lenient = (b: any, most = Infinity, filled: readonly string[] = []): any => new Proxy(b, {
  get(at, key) {
    if (key === "then") return (done: any, failed: any) => at.then((r: any) => { if (!Array.isArray(r.data)) return r; const rows = r.data.filter((row: Row) => filled.every((column) => row[column] !== null)); return { ...r, data: rows.slice(0, most), count: rows.length }; }).then(done, failed);
    if (key === "limit") return (n: number) => lenient(at, n, filled);
    if (key === "not") return (...a: unknown[]) => { if (a[1] === "is" && a[2] === null) return lenient(at, most, [...filled, String(a[0])]); const r = "not" in at ? at.not(...a) : at; return r === at ? lenient(at, most, filled) : r; };
    if (!(key in at)) return () => lenient(at, most, filled);
    return typeof at[key] !== "function" ? at[key] : (...args: unknown[]) => { const r = at[key](...args); return r === at ? lenient(at, most, filled) : r; };
  },
});

export function makeWorld(tables: Record<string, Row[]>): ChoicesDb {
  const db: any = makeChoicesDb({
    feature_flags: ["COMPASS_ENABLED", "COMPASS_FEED_ENABLED", "rent_buddy_enabled"].map((flag) => ({ flag, enabled: true })),
    profiles: [VIEWER, HOST, THIRD].map((id) => person(id)), ...tables,
  });
  const from = db.from;
  db.from = (name: string) => lenient(from(name));
  db.rpc = async () => ({ data: null, error: { message: "no such function here" } });
  db.auth = { getUser: async () => ({ data: { user: { id: VIEWER } }, error: null }) };
  return db;
}

export const person = (id: string, more: Row = {}) => ({
  id, handle: `u${id.slice(-2)}`, username: `u${id.slice(-2)}`, name: "N", display_name: "N", account_status: "active", is_private: false, verified: true,
  current_city: "Lisbon", home_city: "Lisbon", interests: ["food"], travel_styles: [], spoken_languages: [], passport_visibility: "public",
  show_profile_picture_publicly: true, created_at: "2020-01-01T00:00:00Z", buddy_verified_at: "2020-01-01T00:00:00Z", ...more,
});

/** As HOST saves it on the page. */
export async function choose(db: ChoicesDb, body: object, who = HOST) {
  const { error } = await saveCompassPreferences(db as any, who, compassPreferencesPatchSchema.parse(body));
  if (error) throw new Error(error.message);
}

/** As another server process saved it: this process hears nothing of it. */
export function chooseElsewhere(db: ChoicesDb, columns: Row, who = HOST) {
  const rows = (db.tables.compass_user_preferences ??= []);
  const held = rows.find((row) => row.user_id === who);
  if (held) Object.assign(held, columns); else rows.push({ user_id: who, ...columns });
}

/** What VIEWER gets from a route. */
export async function look(db: ChoicesDb, router: Router, path: string, init: { method?: string; body?: object } = {}): Promise<any> {
  _setTestClient(db as any, true); invalidateFlagsCache(); clearCompassProfileCache();
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { info() {}, warn() {}, error() {}, debug() {} }; next(); });
  app.use("/api", router);
  const server = createServer(app);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    const answer = await fetch(`http://127.0.0.1:${(server.address() as any).port}/api${path}`, {
      method: init.method ?? "GET", headers: { Authorization: "Bearer t", "Content-Type": "application/json" }, body: init.body ? JSON.stringify(init.body) : undefined,
    });
    return await answer.json();
  } finally {
    await new Promise((done) => server.close(done));
  }
}
