/**
 * Two changes of one person's settings that meet: both must stand.
 *
 * GET /me/privacy used to write the open defaults behind its answer, and PATCH
 * /me/privacy, the Compass Sense settings and the Autopilot settings wrote back
 * every value they had read. So a choice that was saved in between, a
 * restriction set by an administrator, or an account closing, was undone by
 * somebody opening a page or moving another switch. `beforeUpdate` puts such a
 * change between the read and the write that follows it.
 *
 * Who can see a profile is stored in one row and copied to `profiles.is_private`,
 * which search reads. A copy that fails, or that a newer choice overtakes, must
 * not leave a page that calls the profile more private than it is.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/settingsSavedTogether.test.ts
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { makeChoicesDb, type ChoicesDb } from "./helpers/choicesDb.js";
import { upsertAutopilotSettings } from "../compass/CompassAutopilotEngine.js";
import { getSenseSettings, upsertSenseSettings } from "../compass/CompassSenseEngine.js";
import profileRouter from "../routes/profile.js";

const ME = "bb000000-0000-4000-a000-000000000029";
const TRIP = "bb000000-0000-4000-a000-00000000002a";
const EARLIER = "2026-01-01T00:00:00.000Z";
const SINCE = "2026-01-02T00:00:00.000Z";
type Row = Record<string, any>;

let server: Server, base = "";
before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as any).log = { info() {}, warn() {}, error() {}, debug() {} }; next(); });
  app.use("/api", profileRouter);
  server = createServer(app);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
  base = `http://127.0.0.1:${(server.address() as any).port}/api`;
});
after(() => { _setTestClient(null as any, false); _setTestServiceClient(null as any); server.close(); });

/** The other change: it lands once, right before the first write to `table`. */
function meanwhile(db: ChoicesDb, table: string, change: () => void) {
  db.beforeUpdate = (written) => { if (written !== table) return; db.beforeUpdate = null; change(); };
}
/** The other change: it lands once, right after the first read of one row of `table`. */
function afterReading(db: ChoicesDb, table: string, change: () => void) {
  const from = db.from;
  db.from = (name) => {
    const asked = from(name);
    if (name !== table) return asked;
    const read = asked.maybeSingle;
    asked.maybeSingle = async () => { const answer = await read(); db.from = from; change(); return answer; };
    return asked;
  };
}
/** Until the returned function is called, what `refuses` picks is answered with an error, as PostgREST does: it resolves, and nothing is stored. */
function refusing(db: ChoicesDb, table: string, refuses: { write?: boolean; reading?: string }) {
  const from = db.from;
  const answer = { data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } };
  const refused: any = { eq: () => refused, select: () => refused, maybeSingle: async () => answer, single: async () => answer, then: (done: any, failed: any) => Promise.resolve(answer).then(done, failed) };
  db.from = (name) => {
    const asked = from(name);
    if (name !== table) return asked;
    const { update, upsert, select } = asked;
    asked.update = refuses.write ? () => refused : update;
    asked.upsert = refuses.write ? () => refused : upsert;
    asked.select = (columns?: string) => (refuses.reading && columns === refuses.reading ? refused : select(columns));
    return asked;
  };
  return () => { db.from = from; };
}
function world(privacy: Row[], isPrivate = false) {
  const db = makeChoicesDb({ profiles: [{ id: ME, account_status: "active", is_private: isPrivate }], profile_privacy_settings: privacy });
  const client = { from: (table: string) => db.from(table), auth: { getUser: async () => ({ data: { user: { id: ME } }, error: null }) } };
  _setTestClient(client as any, true);
  _setTestServiceClient(client as any);
  return db;
}
async function call(method: "GET" | "PATCH", body?: Row) {
  const res = await fetch(`${base}/me/privacy`, {
    method, headers: { authorization: "Bearer t", "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined,
  });
  const answer = await res.json() as Row;
  await new Promise((done) => setImmediate(done)); // what the route leaves running
  return { status: res.status, answer };
}
const stored = (db: ChoicesDb) => db.tables.profile_privacy_settings!;

describe("GET /me/privacy", () => {
  it("writes nothing over a choice that is saved while the page opens", async () => {
    const db = world([]);
    meanwhile(db, "profile_privacy_settings", () => stored(db).push({ user_id: ME, profile_visibility: "private", allow_profile_discovery: false }));
    const { status, answer } = await call("GET");
    assert.equal(status, 200);
    assert.equal(answer.profile_visibility, "public", "nobody has chosen anything yet: the defaults are the answer");
    assert.notEqual(stored(db)[0]?.profile_visibility, "public", "the page wrote the open default over the choice");
    assert.deepEqual(stored(db), [], "reading the settings makes no row");
  });

  it("the defaults it answers are the ones a new row gets from the database", async () => {
    world([]);
    const { answer } = await call("GET");
    const sql = readFileSync(new URL("../../baseline/20260819_baseline_structure.sql", import.meta.url), "utf8");
    const table = sql.split("CREATE TABLE public.profile_privacy_settings (")[1]!.split("\n);")[0]!;
    const inDatabase = Object.fromEntries([...table.matchAll(/^ {4}(\w+) (?:text|boolean) DEFAULT (?:'(\w+)'::text|(true|false)) NOT NULL/gm)]
      .map(([, column, word, flag]) => [column, word ?? flag === "true"]));
    const { user_id: _u, show_profile_picture_publicly: _p, ...defaults } = answer;
    assert.deepEqual(defaults, inDatabase);
  });
});

describe("PATCH /me/privacy writes only what was sent", () => {
  const OPEN = { user_id: ME, profile_visibility: "public", allow_profile_discovery: true, show_posts: true, show_stamps: true, allow_messages_from: "everyone" };

  it("two devices that save different switches at once both keep their choice", async () => {
    const db = world([{ ...OPEN }]);
    meanwhile(db, "profile_privacy_settings", () => Object.assign(stored(db)[0]!, { profile_visibility: "private", allow_profile_discovery: false }));
    assert.equal((await call("PATCH", { show_posts: false })).status, 200);
    const { updated_at, ...row } = stored(db)[0]!;
    assert.ok(updated_at);
    assert.deepEqual(row, { ...OPEN, show_posts: false, profile_visibility: "private", allow_profile_discovery: false });
  });

  it("a restriction that an administrator sets meanwhile stands", async () => {
    const db = world([{ ...OPEN }]);
    meanwhile(db, "profile_privacy_settings", () => Object.assign(stored(db)[0]!, { allow_messages_from: "nobody" }));
    await call("PATCH", { show_stamps: false });
    assert.equal(stored(db)[0]!.allow_messages_from, "nobody");
    assert.equal(stored(db)[0]!.show_stamps, false);
  });

  it("the first save does not open an account that is being closed meanwhile", async () => {
    const db = world([]);
    meanwhile(db, "profile_privacy_settings", () => stored(db).push({ user_id: ME, allow_profile_discovery: false }));
    await call("PATCH", { show_stamps: false });
    assert.equal(stored(db).length, 1);
    assert.equal(stored(db)[0]!.allow_profile_discovery, false);
  });
});

describe("a visibility that is stored and not applied everywhere", () => {
  const OPEN = { user_id: ME, profile_visibility: "public", allow_profile_discovery: true, show_posts: true };
  const FLAG = "profile_visibility_not_applied_everywhere";
  const profile = (db: ChoicesDb) => db.tables.profiles![0]!;
  /** Another phone saves a choice, and it is applied everywhere. */
  const saveWhole = (db: ChoicesDb, profile_visibility: string) => {
    Object.assign(stored(db)[0]!, { profile_visibility });
    Object.assign(profile(db), { is_private: profile_visibility === "private" });
  };

  it("private that search does not know yet is not shown as private, until it is applied", async () => {
    const db = world([{ ...OPEN }]);
    const allow = refusing(db, "profiles", { write: true });
    assert.equal((await call("PATCH", { profile_visibility: "private" })).status, 500);
    assert.equal(stored(db)[0]!.profile_visibility, "private", "the first write stands");
    assert.equal(profile(db).is_private, false, "the second one was refused: search still finds the profile");
    allow();

    const reopened = await call("GET");
    assert.equal(reopened.status, 200);
    assert.equal(reopened.answer.profile_visibility, "public", "the page called a profile private that search still shows");
    assert.equal(reopened.answer[FLAG], true);

    // Another switch: its answer is the whole row, so it says who can see the profile as well.
    const other = await call("PATCH", { show_posts: false });
    assert.equal(other.status, 200);
    assert.deepEqual([other.answer.show_posts, other.answer.profile_visibility, other.answer[FLAG]], [false, "public", true]);

    const again = await call("PATCH", { profile_visibility: "private" });
    assert.deepEqual([again.status, again.answer.profile_visibility, again.answer[FLAG]], [200, "private", false]);
    const { answer } = await call("GET");
    assert.deepEqual([answer.profile_visibility, answer[FLAG], profile(db).is_private], ["private", false, true]);
  });

  it("a newer choice that is saved while the page opens is the one that is shown", async () => {
    for (const newer of ["followers_only", "public"]) {
      const db = world([{ ...OPEN, profile_visibility: "private" }]);
      afterReading(db, "profile_privacy_settings", () => saveWhole(db, newer));
      const { status, answer } = await call("GET");
      assert.deepEqual([status, answer.profile_visibility, answer[FLAG]], [200, newer, false]);
    }
    const db = world([{ ...OPEN }]);
    afterReading(db, "profile_privacy_settings", () => saveWhole(db, "private"));
    const { answer } = await call("GET");
    assert.deepEqual([answer.profile_visibility, answer[FLAG]], ["private", false], "it is private everywhere by now");
  });

  it("a newer private that a late public has opened again is not shown as private, and is not written over", async () => {
    const db = world([{ ...OPEN, profile_visibility: "followers_only" }]);
    // The late one is about to copy "public". Another phone saves "private", whole. The late one copies, sees the newer
    // choice, and is refused when it wants to put that right.
    let allow = () => {};
    meanwhile(db, "profiles", () => { saveWhole(db, "private"); allow = refusing(db, "profiles", { write: true }); });
    assert.equal((await call("PATCH", { profile_visibility: "public" })).status, 500);
    allow();
    assert.deepEqual([stored(db)[0]!.profile_visibility, profile(db).is_private], ["private", false]);

    const before = structuredClone(db.tables);
    const { answer } = await call("GET");
    assert.deepEqual([answer.profile_visibility, answer[FLAG]], ["public", true]);
    assert.deepEqual(db.tables, before, "reading the settings writes nothing: the newer choice stands");
  });

  it("an open choice is shown as it is stored, also when search still hides the profile", async () => {
    world([{ ...OPEN, profile_visibility: "followers_only" }], true);
    const { answer } = await call("GET");
    assert.deepEqual([answer.profile_visibility, answer[FLAG]], ["followers_only", true]);
  });

  it("private is not claimed when nobody can tell whether it is applied", async () => {
    const db = world([{ ...OPEN, profile_visibility: "private" }], true);
    const allow = refusing(db, "profiles", { reading: "is_private" });
    const page = await call("GET");
    assert.equal(page.status, 500);
    assert.equal(page.answer.profile_visibility, undefined);
    // The switch is saved, and that is what the answer says. It says nothing about the rest that it does not know.
    const { status, answer } = await call("PATCH", { show_posts: false });
    assert.deepEqual([status, answer.show_posts, "profile_visibility" in answer, FLAG in answer], [200, false, false, false]);
    allow();
    assert.equal((await call("GET")).answer.profile_visibility, "private");
  });
});

describe("the Compass settings of the same kind", () => {
  const ALL_ON = { timing: true, events: true, weather: true, circle: true, free_time: true };
  const sense = (db: ChoicesDb) => db.tables.compass_sense_settings![0]!;

  it("Compass Sense: turning one category off does not turn Sense on again", async () => {
    const db = makeChoicesDb({ compass_sense_settings: [{ user_id: ME, presence_level: "active", categories: ALL_ON, updated_at: EARLIER }] });
    meanwhile(db, "compass_sense_settings", () => Object.assign(sense(db), { presence_level: "passive", updated_at: SINCE }));
    await upsertSenseSettings(db as any, ME, { categories: { weather: false } });
    assert.equal(sense(db).presence_level, "passive");
    assert.deepEqual(sense(db).categories, { ...ALL_ON, weather: false });
  });

  it("Compass Sense: two categories turned off at once are both off", async () => {
    const db = makeChoicesDb({ compass_sense_settings: [{ user_id: ME, presence_level: "active", categories: ALL_ON, updated_at: EARLIER }] });
    meanwhile(db, "compass_sense_settings", () => Object.assign(sense(db), { categories: { ...ALL_ON, circle: false }, updated_at: SINCE }));
    const answer = await upsertSenseSettings(db as any, ME, { categories: { weather: false } });
    assert.deepEqual(sense(db).categories, { ...ALL_ON, circle: false, weather: false });
    assert.deepEqual(answer, await getSenseSettings(db as any, ME));
  });

  it("Compass Sense: two first saves at once both count", async () => {
    const db = makeChoicesDb({ compass_sense_settings: [] });
    meanwhile(db, "compass_sense_settings", () => db.tables.compass_sense_settings!.push({ user_id: ME, presence_level: "passive", categories: { ...ALL_ON, circle: false }, updated_at: EARLIER }));
    await upsertSenseSettings(db as any, ME, { categories: { weather: false } });
    assert.equal(db.tables.compass_sense_settings!.length, 1);
    assert.deepEqual(sense(db).categories, { ...ALL_ON, circle: false, weather: false });
  });

  it("Compass Sense: changing the level leaves the categories alone", async () => {
    const db = makeChoicesDb({ compass_sense_settings: [{ user_id: ME, presence_level: "passive", categories: ALL_ON, updated_at: EARLIER }] });
    meanwhile(db, "compass_sense_settings", () => Object.assign(sense(db), { categories: { ...ALL_ON, circle: false }, updated_at: SINCE }));
    await upsertSenseSettings(db as any, ME, { presenceLevel: "aware" });
    assert.equal(sense(db).presence_level, "aware");
    assert.equal(sense(db).categories.circle, false);
  });

  it("Autopilot: a permission taken back meanwhile is not given again", async () => {
    const db = makeChoicesDb({ trip_autopilot_settings: [{ trip_id: TRIP, user_id: ME, enabled: true, allow_move_flexible: true, allow_move_optional: true, allow_remove_optional: true }] });
    const row = db.tables.trip_autopilot_settings![0]!;
    meanwhile(db, "trip_autopilot_settings", () => Object.assign(row, { enabled: false, allow_remove_optional: false }));
    assert.equal((await upsertAutopilotSettings(db as any, TRIP, ME, { allowMoveFlexible: false })).status, "ok");
    assert.deepEqual([row.enabled, row.allow_move_flexible, row.allow_move_optional, row.allow_remove_optional], [false, false, true, false]);
  });
});
