/**
 * Whoever sees a highlight can open its photo or video, and nobody else can.
 *
 * The lists, the highlight's own page and the file check are asked the same
 * question for every audience a highlight can have and every person who could
 * ask, over the real routes. The file check used to answer with a rule of its own ("public
 * and unexpired"): a highlight for nearby travelers, a circle or a trip was in
 * the list with an empty picture, and one its owner had archived or kept
 * private still gave out its file.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/highlightFileAudience.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";
import express from "express";
import { _setTestClient, _clearTestClient } from "../lib/http.js";
import { authorizeMediaAccess, mediaAccessDeadline, publicUrlFor } from "../lib/mediaAccess.js";
import { ownedFilesWorld, type OwnedFilesWorld } from "./helpers/ownedFilesWorld.js";

const person = (n: number) => `a2000000-0000-4000-a000-00000000000${n}`;
const OWNER = person(1);
/** Everybody who could ask, by what they are to the owner. */
const PEOPLE = {
  owner: OWNER,
  stranger: person(2),
  inCircle: person(3),
  onTrip: person(4),
  invitedToTrip: person(5),
  leftTrip: person(6),
  blockedByOwner: person(7),
  blockedTheOwner: person(8),
  onlyTheTripsRecord: person(9), // given back the record of the ended trip, and no more
} as const;
type Person = keyof typeof PEOPLE;
const EVERYONE = Object.keys(PEOPLE) as Person[];
const NOT_BLOCKED = EVERYONE.filter((p) => !p.startsWith("blocked"));

const PATH = `${OWNER}/evening.jpg`;
const FILE = `post-media/${PATH}`;
const hour = 3_600_000;
const inHours = (n: number) => new Date(Date.now() + n * hour).toISOString();

let w: OwnedFilesWorld;
let server: http.Server;
let base = "";

const highlight = (over: Record<string, unknown> = {}) => ({
  id: randomUUID(), owner_id: OWNER, media_url: FILE, media_type: "image/jpeg", visibility: "public",
  created_at: inHours(-1), expires_at: inHours(5), deleted_at: null, archived_at: null, pinned_at: null, ...over,
});

beforeEach(() => {
  w = ownedFilesWorld();
  for (const [name, id] of Object.entries(PEOPLE)) w.tokens[name] = id;
  const ids = Object.values(PEOPLE);
  w.tables.profiles = ids.map((id) => ({
    id, account_status: "active", role: "user", is_private: false, passport_visibility: "public", handle: id, name: "N",
    avatar_url: null, cover_photo_url: null, user_account_states: [], created_at: "2026-01-01T00:00:00Z",
  }));
  w.tables.circle_memberships = [{ user_id: OWNER, other_id: PEOPLE.inCircle, status: "accepted", created_at: inHours(-9) }];
  const trip = randomUUID();
  w.tables.trips = [{ id: trip, owner_id: OWNER, cover_url: null, created_at: inHours(-9) }];
  w.tables.trip_members = [
    { trip_id: trip, user_id: OWNER, role: "owner", status: "accepted" },
    { trip_id: trip, user_id: PEOPLE.onTrip, role: "member", status: "accepted" },
    { trip_id: trip, user_id: PEOPLE.invitedToTrip, role: "member", status: "invited" },
    { trip_id: trip, user_id: PEOPLE.leftTrip, role: "member", status: "removed" },
    { trip_id: trip, user_id: PEOPLE.onlyTheTripsRecord, role: "member", status: "accepted", permissions: { access: "retained_record_only" } },
  ];
  w.tables.blocks = [
    { blocker_id: OWNER, blocked_id: PEOPLE.blockedByOwner },
    { blocker_id: PEOPLE.blockedTheOwner, blocked_id: OWNER },
  ];
  _setTestClient(w.client, true);
});

before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { info() {}, debug() {}, warn() {}, error() {} }; next(); });
  for (const name of ["highlights", "mediaFile", "storyArchive", "stories"]) app.use("/api", (await import(`../routes/${name}.js`)).default);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((done) => server.once("listening", () => done()));
  base = `http://127.0.0.1:${(server.address() as any).port}/api`;
});
after(() => {
  server.closeAllConnections(); server.close();
  _clearTestClient();
});

async function call(who: Person, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const r = await fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${who}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}

const opens = (who: Person, path = PATH) => authorizeMediaAccess(w.client, PEOPLE[who], "post-media", path);
const filter = async (test: (who: Person) => Promise<boolean>): Promise<Person[]> => {
  const out: Person[] = [];
  for (const who of EVERYONE) if (await test(who)) out.push(who);
  return out;
};
/** Who gets the file. */
const whoOpens = (path = PATH) => filter((who) => opens(who, path));
/** Whether this person gets the highlight's own page, with this file on it. */
const pageOpens = async (who: Person, id: string): Promise<boolean> => {
  const r = await call(who, "GET", `/highlights/${id}`);
  assert.ok(r.status === 200 || r.status === 404, `the highlight as ${who}: ${JSON.stringify(r.body)}`);
  if (r.status === 200) assert.equal(r.body.media_url, FILE);
  return r.status === 200;
};
/** Who gets the highlight, through each of the three doors to it. */
const whoSees = async (id: string) => ({
  profile: await filter(async (who) => {
    const r = await call(who, "GET", `/users/${OWNER}/highlights`);
    assert.equal(r.status, 200, `profile list as ${who}: ${JSON.stringify(r.body)}`);
    return r.body.highlights.some((h: any) => h.id === id && h.media_url === FILE);
  }),
  feed: await filter(async (who) => {
    const r = await call(who, "GET", "/highlights/active");
    assert.equal(r.status, 200, `active list as ${who}: ${JSON.stringify(r.body)}`);
    return r.body.highlights.some((h: any) => h.id === id && h.media_url === FILE);
  }),
  page: await filter((who) => pageOpens(who, id)),
});

const AUDIENCE: Record<string, Person[]> = {
  public: NOT_BLOCKED,
  travelers_nearby: NOT_BLOCKED,
  circle_only: ["owner", "inCircle"],
  trip_only: ["owner", "onTrip"],
  private: ["owner"],
};

describe("the file of a highlight has the audience of the highlight", () => {
  for (const [visibility, audience] of Object.entries(AUDIENCE)) {
    it(`${visibility}: ${audience.join(", ")}`, async () => {
      const h = highlight({ visibility });
      w.tables.highlights = [h];
      const seen = await whoSees(h.id);
      assert.deepEqual(seen.profile, audience, "the list on the profile");
      assert.deepEqual(seen.page, audience, "the page of the highlight");
      if (visibility !== "private") assert.deepEqual(seen.feed, audience, "the list of everybody's highlights");
      assert.deepEqual(await whoOpens(), audience, "the file");
    });
  }

  it("an audience nobody knows opens nothing", async () => {
    w.tables.highlights = [highlight({ visibility: "close_friends" })];
    assert.deepEqual(await whoOpens(), ["owner"]);
  });

  it("a highlight that is gone, over or withdrawn keeps its file with the owner", async () => {
    for (const visibility of ["public", "travelers_nearby", "circle_only", "trip_only"]) {
      for (const [what, over] of Object.entries({
        expired: { expires_at: inHours(-1) },
        archived: { archived_at: inHours(-1) },
        deleted: { deleted_at: inHours(-1) },
      })) {
        w.tables.highlights = [highlight({ visibility, ...over })];
        assert.deepEqual(await whoOpens(), ["owner"], `${visibility}, ${what}`);
      }
    }
  });

  it("a highlight that never ends keeps its file open", async () => {
    w.tables.highlights = [highlight({ visibility: "trip_only", expires_at: null })];
    assert.deepEqual(await whoOpens(), ["owner", "onTrip"]);
  });

  it("the owner's choice to keep a highlight private, or not to share it, holds for the file", async () => {
    for (const visibility of ["public", "travelers_nearby", "circle_only", "trip_only"]) {
      const h = highlight({ visibility });
      w.tables.highlights = [h];
      w.tables.highlight_resurfacing_preferences = [];
      w.tables.highlight_projection_policies = [];
      assert.deepEqual(await whoOpens(), AUDIENCE[visibility], `${visibility}: control`);

      w.tables.highlight_projection_policies = [{ highlight_id: h.id, owner_id: OWNER, consent_share: false }];
      assert.deepEqual((await whoSees(h.id)).profile, ["owner"], `${visibility}: not shared, the list`);
      assert.deepEqual(await whoOpens(), ["owner"], `${visibility}: not shared, the file`);
      w.tables.highlight_projection_policies = [];

      const kept = await call("owner", "PUT", `/highlights/resurfacing-controls`, { control: "KEEP_PRIVATE_FOREVER", subjectId: h.id });
      assert.ok(kept.status < 300, JSON.stringify(kept));
      assert.deepEqual((await whoSees(h.id)).profile, ["owner"], `${visibility}: kept private, the list`);
      assert.deepEqual(await whoOpens(), ["owner"], `${visibility}: kept private, the file`);
    }
  });

  it("leaving the circle or the trip, or a block, closes the file", async () => {
    w.tables.highlights = [highlight({ visibility: "circle_only" })];
    assert.equal(await opens("inCircle"), true);
    w.tables.circle_memberships = [];
    assert.equal(await opens("inCircle"), false, "out of the circle");

    w.tables.highlights = [highlight({ visibility: "trip_only" })];
    assert.equal(await opens("onTrip"), true);
    w.tables.blocks!.push({ blocker_id: OWNER, blocked_id: PEOPLE.onTrip });
    assert.equal(await opens("onTrip"), false, "blocked");
    w.tables.blocks!.pop();
    w.tables.trip_members!.find((m) => m.user_id === PEOPLE.onTrip)!.status = "removed";
    assert.equal(await opens("onTrip"), false, "off the trip");
  });

  it("the file closes with the page when the owner's account is not in good standing", async () => {
    const owner = () => w.tables.profiles!.find((p) => p.id === OWNER)!;
    const states: Record<string, Record<string, unknown>> = {
      banned: { user_account_states: [{ state: "banned", expires_at: null }] },
      suspended: { user_account_states: [{ state: "suspended", expires_at: inHours(5) }] },
      deactivated: { account_status: "deactivated" },
      "about to be deleted": { account_status: "pending_deletion" },
    };
    for (const visibility of ["public", "travelers_nearby", "circle_only", "trip_only"]) {
      const h = highlight({ visibility });
      w.tables.highlights = [h];
      const who = AUDIENCE[visibility]!.at(-1)!;
      for (const [what, over] of Object.entries(states)) {
        const before = { ...owner() };
        Object.assign(owner(), over);
        assert.equal(await pageOpens(who, h.id), false, `${visibility}, ${what}: the page`);
        assert.equal(await opens(who), false, `${visibility}, ${what}: the file`);
        Object.assign(owner(), before);
      }
      Object.assign(owner(), { user_account_states: [{ state: "suspended", expires_at: inHours(-5) }] });
      assert.equal(await opens(who), true, `${visibility}: a suspension that is over`);
      Object.assign(owner(), { user_account_states: [] });
    }
  });

  it("being in the circle the other way round is not enough", async () => {
    w.tables.highlights = [highlight({ visibility: "circle_only" })];
    w.tables.circle_memberships = [{ user_id: PEOPLE.stranger, other_id: OWNER, status: "accepted" }];
    assert.equal(await opens("stranger"), false, "the owner is in the stranger's circle, not the stranger in the owner's");
  });
});

describe("a check that could not be made opens nothing", () => {
  const cases: Array<[table: string, visibility: string, who: Person]> = [
    ["highlights", "travelers_nearby", "stranger"],
    ["blocks", "travelers_nearby", "stranger"],
    ["circle_memberships", "circle_only", "inCircle"],
    ["trip_members", "trip_only", "onTrip"],
    ["trips", "trip_only", "onTrip"],
    ["highlight_projection_policies", "travelers_nearby", "stranger"],
    ["highlight_resurfacing_preferences", "travelers_nearby", "stranger"],
    ["profiles", "travelers_nearby", "stranger"],
  ];
  for (const [table, visibility, who] of cases) {
    it(`${table} cannot be read: ${visibility} for ${who}`, async () => {
      w.tables.highlights = [highlight({ visibility })];
      assert.equal(await opens(who), true, "control: it opens while everything can be read");
      w.readErrors[table] = { code: "57014", message: "statement timeout" };
      assert.equal(await opens(who), false);
      assert.equal(await opens("owner"), true, "the owner needs none of these reads");
    });
  }
});

describe("one file, several uses", () => {
  it("a highlight that does not open the file does not stand in front of one that does", async () => {
    for (const over of [{ visibility: "private" }, { visibility: "private", expires_at: null }, { expires_at: inHours(-1) }, { archived_at: inHours(-1), expires_at: null }]) {
      for (const order of ["first", "last"]) {
        const rows = [highlight(over), highlight({ visibility: "trip_only" })];
        w.tables.highlights = order === "first" ? rows : rows.reverse();
        assert.deepEqual(await whoOpens(), ["owner", "onTrip"], `${JSON.stringify(over)} comes ${order}`);
      }
    }
  });

  it("two highlights open it for both audiences", async () => {
    w.tables.highlights = [highlight({ visibility: "circle_only" }), highlight({ visibility: "trip_only" })];
    assert.deepEqual(await whoOpens(), ["owner", "inCircle", "onTrip"]);
  });

  it("many old highlights of the same file do not crowd out the one that is still shown", async () => {
    w.tables.highlights = [...Array.from({ length: 60 }, (_, i) => highlight({ expires_at: inHours(-i - 1) })), highlight({ visibility: "circle_only" })];
    assert.equal(await opens("inCircle"), true);
    assert.equal(await opens("stranger"), false);
  });

  it("nor do many that last longer crowd out one that never ends", async () => {
    w.tables.highlights = [...Array.from({ length: 60 }, (_, i) => highlight({ visibility: "private", expires_at: inHours(i + 1) })), highlight({ visibility: "circle_only", expires_at: null })];
    assert.equal(await opens("inCircle"), true);
    assert.equal(await opens("stranger"), false);
  });

  it("the app is told to keep the address for as long as one of the highlights of a saved story lasts", async () => {
    w.tables.stories = [{ id: randomUUID(), owner_id: OWNER, media_url: FILE, state: "saved", visibility: "circle_only", close_friends_only: false, expires_at: inHours(-1) }];
    const over = highlight({ visibility: "private", expires_at: inHours(-1) }), live = highlight({ visibility: "circle_only", expires_at: inHours(2) });
    const until = () => mediaAccessDeadline(w.client, PEOPLE.inCircle, "post-media", PATH);
    for (const rows of [[over, live], [live, over], [highlight({ archived_at: inHours(-1), expires_at: null }), live]]) {
      w.tables.highlights = rows;
      assert.equal(await until(), Date.parse(live.expires_at as string));
    }
    w.tables.highlights = [live, highlight({ visibility: "circle_only", expires_at: null })];
    assert.equal(await until(), null, "one of them never ends");
    w.tables.highlights = [over];
    assert.ok((await until())! <= Date.now(), "none is left");
  });

  it("another person's highlight neither opens the file nor hides it", async () => {
    w.tables.highlights = [highlight({ owner_id: PEOPLE.stranger, visibility: "travelers_nearby" })];
    assert.deepEqual(await whoOpens(), ["owner"]);
    w.tables.highlights.push(highlight({ visibility: "circle_only" }));
    assert.deepEqual(await whoOpens(), ["owner", "inCircle"]);
  });

  it("a trip's crew keeps its cover when the same photo is a highlight they may not see", async () => {
    w.tables.trips![0]!.cover_url = FILE;
    assert.deepEqual(await whoOpens(), ["owner", "onTrip"], "control: the cover alone");
    for (const over of [{ visibility: "private" }, { visibility: "circle_only" }, { archived_at: inHours(-1) }, { expires_at: inHours(-1) }]) {
      w.tables.highlights = [highlight(over)];
      assert.equal(await opens("onTrip"), true, JSON.stringify(over));
      assert.equal(await opens("stranger"), false, JSON.stringify(over));
    }
  });

  it("the highlight of a saved story follows the highlight, also for the circle", async () => {
    w.tables.stories = [{ id: randomUUID(), owner_id: OWNER, media_url: FILE, state: "saved", visibility: "circle_only", close_friends_only: false, expires_at: inHours(-1) }];
    assert.deepEqual(await whoOpens(), ["owner"], "a saved story alone shows nothing");
    w.tables.highlights = [highlight({ visibility: "circle_only" })];
    assert.deepEqual(await whoOpens(), ["owner", "inCircle"]);
  });

  it("the still picture of a highlight's video has the audience of the video", async () => {
    const video = `${OWNER}/evening.mp4`;
    w.tables.highlights = [highlight({ media_url: `post-media/${video}`, media_type: "video/mp4", visibility: "trip_only" })];
    assert.deepEqual(await whoOpens(video), ["owner", "onTrip"]);
    assert.deepEqual(await whoOpens(`${video}.poster.jpg`), ["owner", "onTrip"]);
  });

  it("both stored forms of the address count", async () => {
    w.tables.highlights = [highlight({ visibility: "trip_only", media_url: publicUrlFor("post-media", PATH) })];
    assert.deepEqual(await whoOpens(), ["owner", "onTrip"]);
  });
});

describe("a story that was saved as a highlight", () => {
  const story = (over: Record<string, unknown> = {}) => ({
    id: randomUUID(), owner_id: OWNER, media_url: FILE, media_type: "image/jpeg", caption: null, state: "active", visibility: "circle_only", close_friends_only: false,
    allowed_user_ids: [], hidden_user_ids: [], trip_id: null, saved_to_highlight_id: null, created_at: inHours(-2), expires_at: inHours(22), deleted_at: null, ...over,
  });

  it("the owner saves it, deletes it, restores it and posts it again: the highlight keeps its photo and its audience", async () => {
    const s: Record<string, any> = story();
    // The trigger of migration 2998: the clock runs while the story is deleted, and only then.
    Object.defineProperty(s, "deleted_at", { enumerable: true, get: () => (s.state === "deleted" ? inHours(-1) : null), set() {} });
    w.tables.stories = [s];
    const saved = await call("owner", "POST", `/stories/${s.id}/save-to-highlight`, {});
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    const id = saved.body.highlightId as string;
    const steps: Array<[state: string, method: string, path: string]> = [
      ["saved", "GET", "/stories/archive"],
      ["deleted", "DELETE", `/stories/${s.id}`],
      ["expired", "POST", `/stories/${s.id}/recover`],
      ["active", "POST", `/stories/${s.id}/repost`],
    ];
    for (const [state, method, path] of steps) {
      const r = await call("owner", method, path);
      assert.ok(r.status < 300, `${method} ${path}: ${r.status} ${JSON.stringify(r.body)}`);
      assert.equal(s.state, state);
      assert.deepEqual((await whoSees(id)).profile, ["owner", "inCircle"], `${state}: the list`);
      assert.deepEqual(await whoOpens(), ["owner", "inCircle"], `${state}: the file`);
    }
    s.expires_at = inHours(-1);
    assert.deepEqual(await whoOpens(), ["owner", "inCircle"], "posted again, and over: the file");
  });

  it("the story alone opens nothing in any of those states, and the highlight opens nothing once it is gone", async () => {
    for (const over of [{ state: "deleted", deleted_at: inHours(-1) }, { state: "expired", expires_at: inHours(-1) }, { state: "saved" }, { expires_at: inHours(-1) }]) {
      w.tables.stories = [story({ visibility: "public", saved_to_highlight_id: "h", ...over })];
      w.tables.highlights = [];
      assert.deepEqual(await whoOpens(), ["owner"], `${JSON.stringify(over)}: no highlight`);
      for (const gone of [{ deleted_at: inHours(-1) }, { archived_at: inHours(-1) }, { expires_at: inHours(-1) }, { visibility: "private" }]) {
        w.tables.highlights = [highlight(gone)];
        assert.deepEqual(await whoOpens(), ["owner"], `${JSON.stringify(over)}: ${JSON.stringify(gone)}`);
      }
    }
  });

  it("a story that is up for a few does not close the highlight for the others", async () => {
    w.tables.stories = [story({ visibility: "circle_only" })];
    w.tables.highlights = [highlight({ visibility: "trip_only" })];
    assert.deepEqual(await whoOpens(), ["owner", "inCircle", "onTrip"], "each opens it for its own people");
  });

  it("neither a highlight nor a trip cover opens the file of a story a moderator removed, whatever other story names it", async () => {
    w.tables.highlights = [highlight()];
    w.tables.trips![0]!.cover_url = FILE;
    const removed = story({ state: "removed", visibility: "public" });
    for (const other of [null, story({ visibility: "public" }), story({ state: "deleted", deleted_at: inHours(-1) }), story({ state: "expired" }), story({ state: "saved" })]) {
      for (const rows of other ? [[removed, other], [other, removed]] : [[removed]]) {
        w.tables.stories = rows;
        assert.deepEqual(await whoOpens(), ["owner"], rows.map((r) => r.state).join(", "));
      }
    }
  });

  it("its owner cannot delete it and so bring it back", async () => {
    const s: Record<string, any> = story({ state: "removed", visibility: "public" });
    w.tables.stories = [s];
    w.tables.highlights = [highlight()];
    const refused = await call("owner", "DELETE", `/stories/${s.id}`);
    assert.equal(refused.status, 403, JSON.stringify(refused.body));
    assert.equal(s.state, "removed");
    s.state = "expired";
    w.beforeWrite = (table) => { if (table === "stories") s.state = "removed"; }; // a moderator, between the question and the write
    const late = await call("owner", "DELETE", `/stories/${s.id}`);
    assert.ok(late.status >= 400, JSON.stringify(late));
    assert.equal(s.state, "removed");
    assert.deepEqual(await whoOpens(), ["owner"]);
  });

  it("nor save it as a highlight, also when it is taken down or deleted in between", async () => {
    for (const gone of ["removed", "deleted"]) {
      const s: Record<string, any> = story({ state: gone, visibility: "public", deleted_at: gone === "deleted" ? inHours(-1) : null });
      w.tables.stories = [s];
      w.tables.highlights = [];
      const refused = await call("owner", "POST", `/stories/${s.id}/save-to-highlight`, {});
      assert.deepEqual([refused.status, w.tables.highlights.length], [404, 0], gone);
      s.state = "active";
      w.beforeWrite = (table) => { if (table === "stories") s.state = gone; };
      const late = await call("owner", "POST", `/stories/${s.id}/save-to-highlight`, {});
      assert.deepEqual([late.body.linked, s.state, s.saved_to_highlight_id], [false, gone, null], JSON.stringify(late));
      w.beforeWrite = () => {};
      // By then the highlight is there. It shows the photo of a story its owner deleted, and not of one that was taken down.
      assert.deepEqual([w.tables.highlights.length, await whoOpens()], [1, gone === "removed" ? ["owner"] : NOT_BLOCKED], gone);
    }
  });

  it("a story that is over leaves the file to its highlight, and to nothing else", async () => {
    w.tables.trips![0]!.cover_url = FILE;
    for (const over of [{ state: "deleted", deleted_at: inHours(-1) }, { state: "expired", expires_at: inHours(-1) }]) {
      w.tables.stories = [story({ visibility: "public", ...over })];
      w.tables.highlights = [];
      assert.deepEqual(await whoOpens(), ["owner"], `${over.state}: a cover does not bring it back`);
      w.tables.highlights = [highlight({ visibility: "circle_only" })];
      assert.deepEqual(await whoOpens(), ["owner", "inCircle"], over.state);
    }
    w.tables.stories = [story({ state: "saved" })];
    w.tables.highlights = [];
    assert.deepEqual(await whoOpens(), ["owner", "onTrip"], "a saved story leaves it to the cover too, as before");
  });

  it("of two stories on one file, one that is up shows it", async () => {
    const up = story({ visibility: "public" }), gone = story({ state: "deleted", deleted_at: inHours(-1) });
    for (const rows of [[up, gone], [gone, up]]) {
      w.tables.stories = rows;
      assert.deepEqual(await whoOpens(), NOT_BLOCKED, rows.map((r) => r.state).join(", "));
    }
  });

  it("when the time to restore the story is over, the owner keeps the photo for as long as they have the highlight", async () => {
    w.tables.stories = [story({ state: "deleted", saved_to_highlight_id: "h", expires_at: inHours(-24 * 41), deleted_at: inHours(-24 * 40) })];
    assert.deepEqual(await whoOpens(), [], "the story alone is gone, for its owner too");
    const never = { expires_at: null };
    w.tables.highlights = [highlight({ ...never, visibility: "trip_only" })];
    assert.deepEqual(await whoOpens(), ["owner", "onTrip"]);
    w.tables.highlights = [highlight({ ...never, visibility: "private" })];
    assert.deepEqual(await whoOpens(), ["owner"]);
    w.tables.highlights = [highlight({ expires_at: inHours(-1), archived_at: inHours(-2) })];
    assert.deepEqual(await whoOpens(), ["owner"], "in their archive of highlights");
    for (const gone of [{ deleted_at: inHours(-1) }, { expires_at: inHours(-1) }, { owner_id: PEOPLE.stranger }]) {
      w.tables.highlights = [highlight(gone)];
      assert.deepEqual(await whoOpens(), [], JSON.stringify(gone));
    }
    w.tables.highlights = [highlight(never)];
    w.readErrors.highlights = { code: "57014", message: "statement timeout" };
    assert.deepEqual(await whoOpens(), [], "not known is not kept");
  });

  it("the address is kept for as long as the highlight lasts, not until the story ended", async () => {
    const live = highlight({ visibility: "circle_only", expires_at: inHours(2) });
    for (const over of [{ state: "deleted" }, { state: "expired" }, { state: "active" }]) {
      w.tables.stories = [story({ saved_to_highlight_id: live.id, ...over, expires_at: inHours(-1) })];
      w.tables.highlights = [live];
      assert.equal(await mediaAccessDeadline(w.client, PEOPLE.inCircle, "post-media", PATH), Date.parse(live.expires_at as string), JSON.stringify(over));
      w.tables.highlights = [];
      assert.ok((await mediaAccessDeadline(w.client, PEOPLE.inCircle, "post-media", PATH))! <= Date.now(), JSON.stringify(over));
    }
  });
});

describe("a decision that breaks", () => {
  it("opens nothing, and says so", async () => {
    w.tables.highlights = [highlight({ visibility: "travelers_nearby" })];
    const said: string[] = [], warn = console.warn, from = w.client.from.bind(w.client);
    console.warn = (...parts: unknown[]) => { said.push(JSON.stringify(parts)); };
    (w.client as any).from = (table: string) => {
      const query: any = from(table);
      if (table === "highlights") query.select = () => { throw Object.assign(new Error("the decision broke"), { code: "57014" }); };
      return query;
    };
    try { assert.equal(await opens("stranger"), false); } finally { console.warn = warn; (w.client as any).from = from; }
    assert.ok(said.some((line) => line.includes("3e highlight decision") && line.includes("57014") && !line.includes("the decision broke")), said.join("\n"));
  });
});

describe("what the app asks for", () => {
  it("the address of the picture is given to whoever has the highlight in the list, and to nobody else", async () => {
    for (const [visibility, audience] of Object.entries(AUDIENCE)) {
      w.tables.highlights = [highlight({ visibility })];
      const given = await filter(async (who) => {
        const r = await call(who, "POST", "/media/sign", { urls: [FILE] });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.ok(FILE in r.body.signed);
        return r.body.signed[FILE] !== null;
      });
      assert.deepEqual(given, audience, visibility);
    }
  });
});
