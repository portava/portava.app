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
 * not leave a page that calls the profile more private than it is. "Force
 * profile private", which an administrator chooses, is copied in the same way.
 * What an administrator has set there holds until an administrator lifts it.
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
import adminRouter from "../routes/admin.js";
import profileRouter from "../routes/profile.js";

const ME = "bb000000-0000-4000-a000-000000000029";
const ADMIN = "bb000000-0000-4000-a000-00000000002b";
const TRIP = "bb000000-0000-4000-a000-00000000002a";
const EARLIER = "2026-01-01T00:00:00.000Z";
const SINCE = "2026-01-02T00:00:00.000Z";
type Row = Record<string, any>;

let server: Server, base = "";
before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as any).log = { info() {}, warn() {}, error() {}, debug() {} }; next(); });
  app.use("/api", profileRouter, adminRouter);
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
  const db = makeChoicesDb({ profiles: [{ id: ME, account_status: "active", is_private: isPrivate }, { id: ADMIN, account_status: "active", role: "admin" }], profile_privacy_settings: privacy });
  const client = { from: (table: string) => db.from(table), auth: { getUser: async (token: string) => ({ data: { user: { id: token === "admin" ? ADMIN : ME } }, error: null }) } };
  _setTestClient(client as any, true);
  _setTestServiceClient(client as any);
  return db;
}
async function call(method: "GET" | "PATCH" | "POST", body?: Row, path = "/me/privacy", token = "me") {
  const res = await fetch(`${base}${path}`, {
    method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined,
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

describe("an administrator forces a profile private", () => {
  const OPEN = { user_id: ME, profile_visibility: "public", allow_profile_discovery: true, show_posts: true };
  const FLAG = "profile_visibility_not_applied_everywhere";
  const profile = (db: ChoicesDb) => db.tables.profiles![0]!;
  const older = (db: ChoicesDb) => db.tables.user_privacy_settings?.find((row) => row.user_id === ME);
  const restrict = () => call("POST", { reason: "reported" }, `/admin/users/${ME}/restrict-visibility`, "admin");

  it("search, the follow rules and the person's own page all follow it", async () => {
    for (const before of ["public", "followers_only", null]) {
      const db = world(before ? [{ ...OPEN, profile_visibility: before }] : []);
      const { status, answer } = await restrict();
      assert.deepEqual([status, answer], [200, { ok: true, visibilityRestricted: true }]);
      assert.deepEqual([stored(db)[0]!.profile_visibility, stored(db)[0]!.allow_profile_discovery], ["private", false]);
      assert.equal(profile(db).is_private, true, "search still finds a profile that was forced private");
      assert.equal(older(db)?.profile_visibility, "private", "the follow rules read the older table first");
      assert.equal(db.tables.profiles![1]!.is_private, undefined, "nobody else's profile is touched");
      const page = await call("GET");
      assert.deepEqual([page.answer.profile_visibility, page.answer[FLAG]], ["private", false]);
    }
  });

  it("is not reported as done while search does not know it, and works when it is asked for again", async () => {
    const db = world([{ ...OPEN }]);
    const allow = refusing(db, "profiles", { write: true });
    const { status, answer } = await restrict();
    assert.deepEqual([status, answer.visibilityRestricted, profile(db).is_private], [500, undefined, false]);
    allow();
    assert.deepEqual([(await restrict()).status, profile(db).is_private], [200, true]);
  });

  it("a choice that the person saves right after it is not written over, and the administrator is told", async () => {
    const db = world([{ ...OPEN }]);
    meanwhile(db, "profiles", () => { Object.assign(stored(db)[0]!, { profile_visibility: "public" }); Object.assign(profile(db), { is_private: false }); });
    const { status, answer } = await restrict();
    assert.deepEqual([status, answer.visibilityRestricted], [409, undefined], "the profile is public by now");
    assert.deepEqual([stored(db)[0]!.profile_visibility, profile(db).is_private], ["public", false], "the setting and the copy agree");
  });

  it("a late public of the person does not open it again", async () => {
    const db = world([{ ...OPEN, profile_visibility: "followers_only" }]);
    // The person's "public" is stored and about to be copied. The administrator's restriction is stored in between.
    meanwhile(db, "profiles", () => Object.assign(stored(db)[0]!, { profile_visibility: "private", allow_profile_discovery: false }));
    const { answer } = await call("PATCH", { profile_visibility: "public" });
    assert.deepEqual([answer.profile_visibility, answer[FLAG], profile(db).is_private], ["private", false, true]);
  });
});

describe("what an administrator has set holds until an administrator lifts it", () => {
  const OPEN = { user_id: ME, profile_visibility: "public", allow_profile_discovery: true, show_posts: true, show_stamps: true, allow_messages_from: "everyone" };
  const profile = (db: ChoicesDb) => db.tables.profiles![0]!;
  const trail = (db: ChoicesDb) => (db.tables.moderation_actions ?? []).map((row) => row.action_type);
  /** Two decisions are never of the same moment. */
  const decide = async (slug: string, of = ME, by = "admin") => {
    await new Promise((done) => setTimeout(done, 3));
    return call("POST", { reason: "reported" }, `/admin/users/${of}/${slug}`, by);
  };
  const LIFT = "lift-profile-restrictions";
  const CASES: [string, Row, Row][] = [
    ["restrict-visibility", { profile_visibility: "public" }, { profile_visibility: "private" }],
    ["restrict-visibility", { profile_visibility: "followers_only" }, { profile_visibility: "private" }],
    ["restrict-visibility", { allow_profile_discovery: true }, { allow_profile_discovery: false }],
    ["restrict-messaging", { allow_messages_from: "friends" }, { allow_messages_from: "nobody" }],
    ["hide-posts", { show_posts: true }, { show_posts: false }],
  ];

  for (const [slug, wanted, held] of CASES) {
    it(`${slug}: ${JSON.stringify(wanted)} is refused, and accepted once it is lifted`, async () => {
      const db = world([{ ...OPEN }]);
      assert.equal((await decide(slug)).status, 200);
      const before = structuredClone([stored(db), db.tables.profiles]);

      const refused = await call("PATCH", { ...wanted, show_stamps: false });
      assert.deepEqual([refused.status, refused.answer.error], [403, "forbidden"]);
      assert.match(refused.answer.message, /administrator/);
      assert.deepEqual([stored(db), db.tables.profiles], before, "nothing of a refused change is stored");

      // Everything else is still theirs, and so is saying what is set already.
      assert.equal((await call("PATCH", { ...held, show_stamps: false })).status, 200);
      assert.equal(stored(db)[0]!.show_stamps, false);

      const lifted = await decide(LIFT);
      assert.deepEqual([lifted.status, lifted.answer], [200, { ok: true, profileRestrictionsLifted: true }]);
      for (const [column, value] of Object.entries(held)) assert.equal(stored(db)[0]![column], value, "lifting opens nothing by itself");
      const { status, answer } = await call("PATCH", wanted);
      assert.equal(status, 200);
      for (const [column, value] of Object.entries(wanted)) assert.deepEqual([answer[column], stored(db)[0]![column]], [value, value]);
    });
  }

  it("the other way to open a profile is refused as well", async () => {
    const db = world([{ ...OPEN }]);
    await decide("restrict-visibility");
    const refused = await call("PATCH", { isPrivate: false, bio: "hello" }, "/me/profile");
    assert.deepEqual([refused.status, refused.answer.error, profile(db).is_private, profile(db).bio], [403, "forbidden", true, undefined]);
    assert.equal((await call("PATCH", { isPrivate: true, bio: "hello" }, "/me/profile")).status, 200);
    assert.equal(profile(db).bio, "hello");
    await decide(LIFT);
    assert.equal((await call("PATCH", { isPrivate: false }, "/me/profile")).status, 200);
    assert.equal(profile(db).is_private, false);
  });

  it("a restriction that comes while the person saves is not undone by that save", async () => {
    /** The administrator's record, setting and copies, all between the person's check and their write. */
    const restricted = (db: ChoicesDb) => {
      (db.tables.moderation_actions ??= []).push({ target_user_id: ME, action_type: "visibility_restricted", created_at: SINCE });
      Object.assign(stored(db)[0]!, { profile_visibility: "private", allow_profile_discovery: false });
      Object.assign(profile(db), { is_private: true });
    };
    for (const [table, sent, path] of [
      ["profile_privacy_settings", { profile_visibility: "public" }, "/me/privacy"],
      ["profile_privacy_settings", { allow_profile_discovery: true }, "/me/privacy"],
      ["profiles", { isPrivate: false }, "/me/profile"],
    ] as const) {
      const db = world([{ ...OPEN, profile_visibility: "followers_only" }]);
      meanwhile(db, table, () => restricted(db));
      const { status, answer } = await call("PATCH", sent, path);
      assert.deepEqual([status, answer.error], [403, "forbidden"], `${path} ${JSON.stringify(sent)}`);
      const { profile_visibility, allow_profile_discovery } = stored(db)[0]!;
      assert.deepEqual([profile_visibility, allow_profile_discovery, profile(db).is_private], ["private", false, true]);
    }
  });

  it("restores messaging and hidden posts together without resetting other profile choices", async () => {
    const db = world([{ ...OPEN, profile_visibility: "followers_only", show_stamps: false }]);
    meanwhile(db, "profile_privacy_settings", () => {
      for (const action_type of ["messaging_restricted", "posts_hidden"]) {
        (db.tables.moderation_actions ??= []).push({ target_user_id: ME, action_type, created_at: SINCE });
      }
      Object.assign(stored(db)[0]!, { allow_messages_from: "nobody", show_posts: false });
    });
    const { status, answer } = await call("PATCH", { allow_messages_from: "friends", show_posts: true });
    assert.deepEqual([status, answer.error], [403, "forbidden"]);
    const row = stored(db)[0]!;
    assert.deepEqual([row.allow_messages_from, row.show_posts], ["nobody", false]);
    assert.deepEqual([row.profile_visibility, row.allow_profile_discovery, row.show_stamps], ["followers_only", true, false]);
    assert.equal(Object.hasOwn(row, "is_private"), false);
  });

  it("the newest decision counts, for the person it is about", async () => {
    const db = world([{ ...OPEN }]);
    await decide("hide-posts"); await decide(LIFT); await decide("hide-posts");
    assert.deepEqual(trail(db), ["posts_hidden", "profile_restrictions_lifted", "posts_hidden"]);
    assert.equal((await call("PATCH", { show_posts: true })).status, 403);
    // One is no reason to hold the others, and somebody else's is none at all.
    assert.equal((await call("PATCH", { profile_visibility: "followers_only", allow_messages_from: "friends" })).status, 200);
    const other = world([{ ...OPEN }]);
    await decide("hide-posts", ADMIN);
    assert.equal((await call("PATCH", { show_posts: true })).status, 200);
    assert.equal(stored(other).find((row) => row.user_id === ME)!.show_posts, true);
  });

  it("who may write is theirs again once the messaging restriction ended elsewhere, by an appeal or a trust administrator", async () => {
    const db = world([{ ...OPEN }]);
    const open = () => call("PATCH", { allow_messages_from: "friends" });
    await decide("restrict-messaging"); await decide("hide-posts");
    assert.equal((await open()).status, 403);
    for (const row of db.tables.trust_restrictions!) row.lifted_at = SINCE;
    assert.equal((await open()).status, 200);
    assert.equal(stored(db)[0]!.allow_messages_from, "friends");
    assert.equal((await call("PATCH", { show_posts: true })).status, 403, "the others still stand");
    await decide("restrict-messaging");
    assert.equal((await open()).status, 403, "a new one holds again");

    // Whether it ended cannot be read: nothing is opened.
    db.unreadable.add("trust_restrictions");
    assert.deepEqual([(await open()).status, stored(db)[0]!.allow_messages_from], [500, "nobody"]);
  });

  describe("a bio that an administrator cleared", () => {
    const save = (body: Row) => call("PATCH", body, "/me/profile");
    const withBio = () => { const db = world([{ ...OPEN }]); profile(db).bio = "buy this"; return db; };

    it("stays empty until it is lifted, and everything else can be saved", async () => {
      const db = withBio();
      assert.deepEqual([(await decide("restrict-bio")).status, profile(db).bio], [200, null]);

      const before = structuredClone(profile(db));
      const refused = await save({ bio: "buy this again", displayName: "New name" });
      assert.deepEqual([refused.status, refused.answer.error], [403, "forbidden"]);
      assert.match(refused.answer.message, /locked your bio.*Nothing was saved/, "it says which of the changes it is");
      assert.deepEqual(profile(db), before);

      // No text is what the administrator set: saying so is no change.
      for (const bio of ["", "  ", null]) assert.equal((await save({ bio, displayName: "New name" })).status, 200, JSON.stringify(bio));
      assert.equal(profile(db).display_name, "New name");
      assert.equal((await call("PATCH", { profile_visibility: "private", show_posts: false })).status, 200);
      assert.equal((await call("PATCH", { profile_visibility: "public", show_posts: true })).status, 200, "the bio is no reason to hold the settings");

      assert.equal((await decide(LIFT)).status, 200);
      assert.ok(!String(profile(db).bio ?? "").trim(), "lifting brings no text back");
      assert.deepEqual([(await save({ bio: "I like trains" })).status, profile(db).bio], [200, "I like trains"]);
    });

    it("is cleared again when it is cleared while the person saves", async () => {
      const db = withBio();
      meanwhile(db, "profiles", () => {
        (db.tables.moderation_actions ??= []).push({ target_user_id: ME, action_type: "bio_restricted", created_at: SINCE });
        profile(db).bio = null;
      });
      const settings = structuredClone(stored(db));
      const { status, answer } = await save({ bio: "buy this again", displayName: "New name" });
      assert.deepEqual([status, answer.error, profile(db).bio], [403, "forbidden", null]);
      assert.match(answer.message, /locked your bio/);
      assert.doesNotMatch(answer.message, /Nothing was saved/, "the name was");
      assert.deepEqual([profile(db).display_name, stored(db)], ["New name", settings]);
    });

    it("is not written when nobody can tell whether it is locked", async () => {
      const db = withBio();
      db.unreadable.add("moderation_actions");
      assert.deepEqual([(await save({ bio: "another" })).status, profile(db).bio], [500, "buy this"]);
      assert.equal((await save({ displayName: "New name" })).status, 200, "a save without a bio does not ask");
    });
  });

  it("one from before the messaging restriction was stored holds as well", async () => {
    const db = world([{ ...OPEN, allow_messages_from: "nobody" }]);
    db.tables.moderation_actions = [{ target_user_id: ME, action_type: "messaging_restricted", created_at: SINCE }];
    assert.equal((await call("PATCH", { allow_messages_from: "everyone" })).status, 403);
  });

  it("nothing is opened when nobody can tell whether it is restricted", async () => {
    const db = world([{ ...OPEN, show_posts: false }]);
    db.unreadable.add("moderation_actions");
    assert.equal((await call("PATCH", { show_posts: true })).status, 500);
    assert.equal(stored(db)[0]!.show_posts, false);
    assert.equal((await call("PATCH", { show_posts: false, show_stamps: false })).status, 200, "what opens nothing does not ask");
  });

  it("only an administrator lifts it, and not from their own account", async () => {
    const db = world([{ ...OPEN }]);
    await decide("hide-posts"); await decide("hide-posts", ADMIN);
    assert.equal((await decide(LIFT, ME, "me")).status, 403);
    const own = await decide(LIFT, ADMIN);
    assert.deepEqual([own.status, own.answer.error], [403, "own_account"]);
    assert.deepEqual(trail(db), ["posts_hidden", "posts_hidden"], "nothing was lifted");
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
