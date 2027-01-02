/**
 * No list of Media shows the pictures of somebody who is suspended or banned.
 *
 * A suspension or a ban stands in user_account_states and never in
 * profiles.account_status. The gate that every list of Media goes through
 * (lib/mediaEligibility) read the second alone, so the pictures stayed in the
 * lists while the post's own page answered that there is nothing.
 *
 * Every list is asked with the pictures of six people the viewer follows. The
 * one whose suspension is over is the control: they are shown again.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/mediaFeedsClosedAuthor.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient, _clearTestClient } from "../lib/http.js";
import { _markPostgrestBackedForTest } from "../lib/supabase.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { filterEligibleMediaCandidates } from "../lib/mediaEligibility.js";
import { loadVideoMediaCandidates } from "../services/wall/WallCandidateLoaders.js";
import { ownedFilesWorld, type OwnedFilesWorld } from "./helpers/ownedFilesWorld.js";
import mediaFeedRouter from "../routes/mediaFeed.js";
import mediaWorldRouter from "../routes/mediaWorld.js";
import hiddenGemsRouter from "../routes/hiddenGems.js";
import mapSearchRouter from "../routes/mapSearch.js";
import mapProjectionRouter from "../routes/mapProjection.js";

type Row = Record<string, any>;
const id = (kind: string, n: number) => `ab100000-0000-4000-${kind}-00000000000${n}`;
const VIEWER = id("a000", 9), TRIP = id("c000", 1), EVENT = id("c000", 2);
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const state = (name: string, expires_at: string | null = null) => ({ user_account_states: [{ state: name, expires_at }] });
const AUTHORS: Record<string, Row> = {
  open: {},
  suspended: state("suspended"),
  banned: state("banned"),
  "suspended until tomorrow": state("suspended", ago(-1440)),
  deactivated: { account_status: "deactivated" },
  "suspended until yesterday": state("suspended", ago(1440)),
};
const NAMES = Object.keys(AUTHORS), SHOWN = ["open", "suspended until yesterday"];
const author = (who: string) => id("a000", NAMES.indexOf(who)), post = (who: string) => id("b000", NAMES.indexOf(who)), place = (who: string) => id("d000", NAMES.indexOf(who)), NOBODYS_GEM = id("b000", 8);

let w: OwnedFilesWorld, server: http.Server, base = "";
const reads: string[] = [];

function world(flags: string[] = []): void {
  _resetRateLimit();
  w = ownedFilesWorld();
  _markPostgrestBackedForTest(w.client);
  _setTestClient(w.client, true);
  w.tokens.viewer = VIEWER;
  const t = w.tables as Record<string, Row[]>;
  const person = (who: string, key: string, more: Row = {}): Row => ({ id: key, username: who, name: who, account_status: "active", role: "user", is_admin: false, is_private: false, user_account_states: [], ...more });
  t.feature_flags = ["MEDIA_FOR_YOU_ENABLED", "MEDIA_FOLLOWING_ENABLED", "MEDIA_VIEW_MODE_GRID_ENABLED", ...flags].map((flag) => ({ flag, enabled: true }));
  t.profiles = [person("viewer", VIEWER), ...NAMES.map((who) => person(who, author(who), AUTHORS[who]))];
  t.user_follows = NAMES.map((who) => ({ follower_id: VIEWER, following_id: author(who) }));
  t.post_saves = NAMES.map((who) => ({ user_id: VIEWER, post_id: post(who) }));
  t.places = NAMES.map((who) => ({ id: place(who), name: `Cafe ${who}`, city: "Lisbon", moderation_status: "visible", merged_into_place_id: null, status: "active" }));
  t.trips = [{ id: TRIP, owner_id: VIEWER, title: "Trip", status: "upcoming", visibility: "private" }];
  t.trip_members = [{ trip_id: TRIP, user_id: VIEWER, role: "owner", status: "accepted" }];
  t.events = [{ id: EVENT, host_id: VIEWER, creator_id: VIEWER, title: "Event", status: "active", state: "published", visibility: "public", starts_at: ago(-60), ends_at: ago(-120) }];
  t.post_event_links = NAMES.map((who) => ({ post_id: post(who), event_id: EVENT }));
  t.posts = NAMES.map((who, n) => ({
    id: post(who), author_id: author(who), content: "harbour", visibility: "public", status: "active", post_status: "published", trip_id: TRIP, canonical_place_id: place(who), location_name: `Cafe ${who}`, location_city: "Lisbon",
    location_privacy_mode: "none", has_video: true, media_urls: [], media_count: 1, created_at: ago(10 + n), deleted_at: null, tombstoned_at: null, post_reference_id: null, profiles: t.profiles!.find((p) => p.id === author(who)),
    post_media: [{ id: id("e000", n), post_id: post(who), media_type: "video", public_url: `https://x.test/${n}.mp4`, thumbnail_url: null, processing_status: "ready", moderation_status: "approved", sort_order: 0, deleted_at: null, created_at: ago(10 + n) }],
  }));
  // A gem has the number of its submitter's post here, so the one page the catalog froze serves both. Nobody added the last one.
  t.hidden_gems = [...NAMES.map((who) => [post(who), author(who)] as const), [NOBODYS_GEM, null] as const].map(([gem, submitted_by], n) => ({
    id: gem, name: `Gem ${n}`, category: "nature", city: "Lisbon", country: "Portugal", latitude: 38.7, longitude: -9.1, approx_latitude: 38.7, approx_longitude: -9.1, vibe_tags: [], visibility: "public", sensitivity_level: "public",
    status: "active", moderation_status: "approved", submitted_by, image_url: null, canonical_place_id: place("open"), roam_gem_place_key: place("open"), source_type: null, created_at: ago(10 + n),
  }));
  // The catalog functions name candidates only; none of them asks whether somebody is suspended or banned.
  const all = [...NAMES.map(post), NOBODYS_GEM], answers: Record<string, unknown> = { roam_gem_ids: all, roam_discovery_ids: all, roam_world_ids: all, roam_media_parents: all, roam_viewer_trips: [TRIP], roam_people_peers: { trips: [], moments: [] }, roam_watch_slate: { id: id("f000", 1), ids: all, key: "k" } };
  const rpc = w.client.rpc.bind(w.client);
  (w.client as any).rpc = (name: string, ...rest: any[]) => name in answers ? Promise.resolve({ data: answers[name], error: null }) : (rpc as any)(name, ...rest);
  const from = w.client.from.bind(w.client);
  reads.length = 0;
  (w.client as any).from = (table: string) => { reads.push(table); return from(table); };
}

before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {} }; next(); });
  app.use(mediaWorldRouter); app.use(mediaFeedRouter); app.use(hiddenGemsRouter); app.use(mapSearchRouter); app.use(mapProjectionRouter);
  await new Promise<void>((ready) => { server = app.listen(0, "127.0.0.1", () => ready()); });
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(() => { _clearTestClient(); server.close(); });

const ask = async (path: string): Promise<string> => {
  const r = await fetch(`${base}${path}`, { headers: { authorization: "Bearer viewer" } }), text = await r.text();
  assert.equal(r.status, 200, `${path}: ${text}`);
  return text;
};
const named = (text: string, key = post) => NAMES.filter((who) => text.includes(key(who)));

const LISTS: Record<string, () => Promise<string[]>> = {
  "Watch, for you": async () => named(await ask("/media/feed?mode=fullscreen&feedType=for_you")),
  "Watch, following": async () => named(await ask("/media/feed?mode=fullscreen&feedType=following")),
  "the grid": async () => named(await ask("/media/feed?mode=grid&filter=all")),
  "the grid, following": async () => named(await ask("/media/feed?mode=grid&filter=following")),
  "the grid, saved": async () => named(await ask("/media/feed?mode=grid&filter=saved")),
};
const WORLD: Record<string, () => Promise<string[]>> = {
  "the World": async () => named(await ask("/media/world"), place),
  "a place": async () => (await Promise.all(NAMES.map(async (who) => named(await ask(`/media/places/${place(who)}`))))).flat(),
  "the people": async () => named(await ask("/media/people")),
  "the timeline": async () => named(await ask("/media/timeline")),
  "the map": async () => named(await ask("/media/map"), place),
  "the search": async () => named(await ask("/media/search?q=harbour")),
  "a trip": async () => named(await ask(`/media/experiences/${TRIP}`)),
  "an event": async () => named(await ask(`/media/experiences/${EVENT}`)),
  "the videos of the Wall": async () => named(JSON.stringify(await loadVideoMediaCandidates(w.client, VIEWER))),
};

for (const [what, flags, lists] of [
  ["Media", [], { ...LISTS, ...WORLD }],
  ["Media, from the catalog", ["roam_v2_for_you_enabled"], { ...LISTS, "the World": WORLD["the World"]!, "the people": WORLD["the people"]!, "the timeline": WORLD["the timeline"]! }],
] as Array<[string, string[], typeof LISTS]>) {
  describe(what, () => {
    for (const [list, go] of Object.entries(lists)) {
      it(`${list}: nothing of an account that is suspended, banned or deactivated`, async () => {
        world(flags);
        assert.deepEqual(await go(), SHOWN);
      });
    }
  });
}

/** The hidden gems do not go through the gate below: they are asked by who submitted them. */
for (const [what, flags] of [["the gems of Media", []], ["the gems of Media, from the catalog", ["roam_v2_for_you_enabled"]]] as Array<[string, string[]]>) {
  describe(what, () => {
    const gems = async () => { const r = await fetch(`${base}/media/gems-feed`, { headers: { authorization: "Bearer viewer" } }); return { status: r.status, body: await r.json() as any }; };
    const on = [...flags, "MEDIA_VIEW_MODE_HIDDEN_GEMS_ENABLED"];

    it("nothing of an account that is suspended, banned or deactivated; one that nobody is named on stays", async () => {
      world(on);
      const { status, body } = await gems();
      assert.equal(status, 200, JSON.stringify(body));
      assert.deepEqual(body.items.map((g: Row) => g.id), [...SHOWN.map(post), NOBODYS_GEM]);
      assert.equal(body.failedSources, undefined);
    });
    it("one's own stays, as everywhere", async () => {
      world(on);
      w.tables.hidden_gems!.find((g) => g.id === NOBODYS_GEM)!.submitted_by = VIEWER;
      assert.ok((await gems()).body.items.some((g: Row) => g.id === NOBODYS_GEM));
    });
    it("shows nothing, and says so, when the accounts cannot be read", async () => {
      world(on);
      const from = w.client.from.bind(w.client);
      (w.client as any).from = (table: string) => {
        const read: any = from(table), select = read.select?.bind(read);
        if (table === "profiles") read.select = (columns: string, ...rest: any[]) => {
          const asked = select(columns, ...rest), among = asked.in.bind(asked);
          asked.in = (...args: any[]) => columns.includes("user_account_states") ? Promise.resolve({ data: null, error: { code: "57014", message: "statement timeout" } }) : among(...args);
          return asked;
        };
        return read;
      };
      const { status, body } = await gems();
      if (flags.length) assert.deepEqual([status, body.error], [503, "degraded_unavailable"]);
      else assert.deepEqual([status, body.items, body.failedSources], [200, [], ["profiles"]]);
    });
  });
}

/** The accounts of a page cannot be read; the viewer's own account, asked for alone, can. */
function accountsUnreadable(which: (ids: string[]) => boolean = () => true): void {
  const from = w.client.from.bind(w.client);
  (w.client as any).from = (table: string) => {
    const read: any = from(table), select = read.select?.bind(read);
    if (table === "profiles") read.select = (columns: string, ...rest: any[]) => {
      const asked = select(columns, ...rest), among = asked.in.bind(asked);
      asked.in = (...args: any[]) => columns.includes("user_account_states") && which(args[1]) ? Promise.resolve({ data: null, error: { code: "57014", message: "statement timeout" } }) : among(...args);
      return asked;
    };
    return read;
  };
}

/** The catalog function asks both by itself. The older list, while the catalog is off, asked neither. */
describe("the gems of Media while the catalog is off", () => {
  const gems = async () => { const body = JSON.parse(await ask("/media/gems-feed")); return { ids: body.items.map((g: Row) => g.id), failed: body.failedSources }; };
  const gemWorld = () => { world(["MEDIA_VIEW_MODE_HIDDEN_GEMS_ENABLED"]); w.tables.user_mutes = []; };
  const all = [...SHOWN.map(post), NOBODYS_GEM], without = (who: string) => all.filter((gem) => gem !== post(who));
  const makePrivate = (who: string) => { w.tables.profiles!.find((p) => p.id === author(who))!.is_private = true; };

  it("nothing of somebody the viewer muted; a mute of somebody else changes nothing", async () => {
    gemWorld();
    w.tables.user_mutes = [{ muter_id: VIEWER, muted_id: author("open") }, { muter_id: author("open"), muted_id: VIEWER }, { muter_id: id("a000", 7), muted_id: author("suspended until yesterday") }];
    assert.deepEqual(await gems(), { ids: without("open"), failed: undefined });
  });
  it("nothing of a private account the viewer does not follow; one they follow stays", async () => {
    gemWorld();
    makePrivate("open"); makePrivate("suspended until yesterday");
    w.tables.user_follows = w.tables.user_follows!.filter((f) => f.following_id !== author("open"));
    assert.deepEqual(await gems(), { ids: without("open"), failed: undefined });
  });
  it("the viewer's own stays when their account is private", async () => {
    gemWorld();
    w.tables.profiles!.find((p) => p.id === VIEWER)!.is_private = true;
    w.tables.hidden_gems!.find((g) => g.id === NOBODYS_GEM)!.submitted_by = VIEWER;
    assert.deepEqual(await gems(), { ids: all, failed: undefined });
  });
  for (const [table, left, what] of [
    ["user_mutes", [NOBODYS_GEM], "every gem somebody is named on"],
    ["user_follows", without("open"), "the gem of a private account"],
  ] as const) it(`leaves out ${what}, and says so, when ${table} cannot be read`, async () => {
    gemWorld();
    makePrivate("open");
    w.readErrors[table] = { code: "57014", message: "statement timeout" };
    const { ids, failed } = await gems();
    assert.deepEqual(ids, [...left]);
    assert.ok(failed.includes(table), JSON.stringify(failed));
  });
});

describe("the gems beside a search of Media", () => {
  const gems = async () => { const body = JSON.parse(await ask("/media/search?q=harbour")); return { ids: (body.hiddenGems ?? []).map((g: Row) => g.gemId).sort(), body }; };
  it("nothing of an account that is suspended, banned or deactivated; one that nobody is named on stays", async () => {
    world();
    assert.deepEqual((await gems()).ids, [...SHOWN.map(post), NOBODYS_GEM]);
  });
  it("one's own stays, as everywhere", async () => {
    world();
    w.tables.hidden_gems!.find((g) => g.id === NOBODYS_GEM)!.submitted_by = VIEWER;
    assert.ok((await gems()).ids.includes(NOBODYS_GEM));
  });
  it("names no gem, and says that it could not look, when the accounts of who added them cannot be read", async () => {
    world();
    const other = id("a000", 7);
    w.tables.hidden_gems!.find((g) => g.id === NOBODYS_GEM)!.submitted_by = other; // nobody's picture is theirs, so the pictures are found
    accountsUnreadable((ids) => ids.includes(other));
    const { ids, body } = await gems();
    assert.deepEqual([ids, body.undetermined], [[], ["hiddenGems"]]);
    assert.ok(named(JSON.stringify(body)).includes("open"));
  });
});

/** The lists of gems themselves, outside Media. */
describe("the lists of gems", () => {
  const gemWorld = () => {
    world(["hidden_gems_enabled", "hidden_gems_layover_enabled"]);
    const t = w.tables as Record<string, Row[]>;
    Object.assign(t.trips![0]!, { destination_city: "Lisbon" });
    for (const gem of t.hidden_gems!) Object.assign(gem, { layover_safe: true, minimum_layover_minutes: 30, verification_level: "community", save_count: 0, visit_count: 0, report_count: 0 });
    t.hidden_gem_saves = t.hidden_gems!.map((gem, n) => ({ gem_id: gem.id, user_id: VIEWER, saved_at: ago(n) }));
    t.trip_plan_items = t.hidden_gems!.map((gem, n) => ({ id: id("9000", n), trip_id: TRIP, source_type: "hidden_gem", source_id: gem.id, removed_at: null, creator_id: VIEWER, location_is_private: false, privacy_scope: "members" }));
    for (const table of ["blocks", "user_mutes", "circle_memberships", "gem_reviews", "hidden_gem_contributions", "layover_sessions", "recommendation_hides"]) t[table] ??= [];
  };
  const gemsOf = async (path: string) => {
    const r = await fetch(`${base}${path}`, { headers: { authorization: "Bearer viewer" } }), body = await r.json() as any;
    return { status: r.status, body, ids: ((body.gems ?? []) as Row[]).map((g) => g.id).sort() };
  };
  const PATHS: Record<string, string> = {
    "to discover": "/hidden-gems?city=Lisbon",
    "of a trip's plan": `/hidden-gems?tripId=${TRIP}`,
    "one has saved": "/hidden-gems/saved",
    "for a layover": "/hidden-gems/layover-safe?availableMinutes=90",
    "in the city of a trip": `/hidden-gems/trip-city/${TRIP}`,
    "near a point": "/hidden-gems/nearby?lat=38.7&lng=-9.1",
  };
  for (const [what, path] of Object.entries(PATHS)) {
    it(`${what}: nothing of an account that is suspended, banned or deactivated; one that nobody is named on stays`, async () => {
      gemWorld();
      const { status, body, ids } = await gemsOf(path);
      assert.equal(status, 200, JSON.stringify(body));
      assert.deepEqual(ids, [...SHOWN.map(post), NOBODYS_GEM]);
    });
    it(`${what}: asks to try again when the accounts cannot be read`, async () => {
      gemWorld(); accountsUnreadable();
      const { status, body } = await gemsOf(path);
      assert.deepEqual([status, body.error], [503, "degraded_unavailable"], JSON.stringify(body));
    });
  }
  it("of one person: none of somebody who is banned, and the viewer's own always", async () => {
    gemWorld();
    assert.deepEqual((await gemsOf(`/hidden-gems?submittedBy=${author("open")}`)).ids, [post("open")]);
    assert.deepEqual((await gemsOf(`/hidden-gems?submittedBy=${author("banned")}`)).ids, []);
    w.tables.hidden_gems!.find((g) => g.id === NOBODYS_GEM)!.submitted_by = VIEWER;
    assert.deepEqual((await gemsOf(`/hidden-gems?submittedBy=${VIEWER}`)).ids, [NOBODYS_GEM]);
  });
});

/** What the lists leave out does not open by its id, and does not stand on the map either. */
describe("a gem by its id, and the gems on the map", () => {
  const STAY = [...SHOWN.map(post), NOBODYS_GEM];
  const gemWorld = () => {
    world(["hidden_gems_enabled", "map_search_enabled", "map_projection_enabled"]);
    const t = w.tables as Record<string, Row[]>;
    t.profiles!.push({ id: id("a000", 8), username: "admin", name: "admin", account_status: "active", role: "admin", is_admin: true, is_private: false, user_account_states: [] });
    w.tokens.admin = id("a000", 8);
    for (const gem of t.hidden_gems!) Object.assign(gem, { verification_level: "community", save_count: 0, visit_count: 0, report_count: 0 });
    for (const table of ["blocks", "user_mutes", "circle_memberships", "gem_reviews", "hidden_gem_contributions", "hidden_gem_saves", "layover_sessions", "recommendation_hides", "trip_plan_items"]) t[table] ??= [];
  };
  const page = async (gem: string, who: string | null = "viewer") => {
    const r = await fetch(`${base}/hidden-gems/${gem}`, { headers: who ? { authorization: `Bearer ${who}` } : {} });
    return { status: r.status, body: await r.json() as any };
  };
  const all = () => [...NAMES.map(post), NOBODYS_GEM];
  const opened = async (who: string | null) => { const out: string[] = []; for (const gem of all()) { const { status, body } = await page(gem, who); if (status === 200) out.push(gem); else assert.equal(status, 404, JSON.stringify(body)); } return out; };

  it("the page: not there when the account is suspended, banned or deactivated, signed in or not; an administrator still reads it", async () => {
    gemWorld();
    assert.deepEqual(await opened("viewer"), STAY);
    assert.deepEqual(await opened(null), STAY);
    assert.deepEqual(await opened("admin"), all());
  });
  it("what one does from the page is closed with it", async () => {
    gemWorld();
    const save = async (who: string) => (await fetch(`${base}/hidden-gems/${post(who)}/save`, { method: "POST", headers: { authorization: "Bearer viewer", "content-type": "application/json" }, body: "{}" })).status;
    assert.equal(await save("banned"), 404);
    assert.equal(await save("open"), 200);
  });
  it("one's own opens, as everywhere", async () => {
    gemWorld();
    w.tables.hidden_gems!.find((g) => g.id === NOBODYS_GEM)!.submitted_by = VIEWER;
    assert.equal((await page(NOBODYS_GEM)).status, 200);
  });
  it("asks to try again when the account cannot be read; a gem nobody is named on opens", async () => {
    gemWorld(); accountsUnreadable();
    const { status, body } = await page(post("open"));
    assert.deepEqual([status, body.error], [503, "degraded_unavailable"], JSON.stringify(body));
    assert.match(body.message, /who shared this gem/);
    assert.equal((await page(NOBODYS_GEM)).status, 200);
  });

  const MAPS: Record<string, { path: string; ids: (body: any) => string[]; refused: (body: any) => unknown; says: unknown; fine: unknown }> = {
    "the search on the map": { path: "/map/search?lat=38.7&lng=-9.1&types=gem", ids: (b) => b.results.map((r: Row) => r.id), refused: (b) => b.sources.gem.refusal, says: "accounts_unreadable", fine: null },
    "the map": { path: "/map/projection?bbox=-9.3,38.5,-8.9,38.9&kinds=hidden_gem", ids: (b) => b.objects.map((o: Row) => String(o.id).replace("gem:", "")), refused: (b) => b.sources.includes("gems"), says: false, fine: true },
  };
  for (const [what, at] of Object.entries(MAPS)) {
    it(`${what}: nothing of an account that is suspended, banned or deactivated; one that nobody is named on stays`, async () => {
      gemWorld();
      const body = JSON.parse(await ask(at.path));
      assert.deepEqual([at.ids(body).sort(), at.refused(body)], [STAY, at.fine], JSON.stringify(body));
    });
    it(`${what}: names no gem, and does not claim that there is none, when the accounts cannot be read`, async () => {
      gemWorld(); accountsUnreadable();
      const body = JSON.parse(await ask(at.path));
      assert.deepEqual([at.ids(body), at.refused(body)], [[], at.says], JSON.stringify(body));
    });
  }
});

describe("the gate behind the lists", () => {
  const gate = () => filterEligibleMediaCandidates(w.tables.posts as any, { viewerUserId: VIEWER, feedType: "for_you", followedCreatorIds: new Set() }, w.client, new Set());

  it("reads the accounts of a page once, however many people are on it", async () => {
    world(["roam_v2_for_you_enabled"]);
    await gate();
    assert.equal(reads.filter((table) => table === "profiles").length, 1);
  });
  it("shows nothing and names the read when the accounts cannot be read", async () => {
    world(["roam_v2_for_you_enabled"]);
    w.readErrors.profiles = { code: "57014", message: "statement timeout" };
    const { eligible, blockFetchFailed, failedSource } = await gate();
    assert.deepEqual([eligible.length, blockFetchFailed, failedSource], [0, true, "profiles"]);
  });
  it("an account that comes back without its restrictions closes itself and nobody else", async () => {
    world(["roam_v2_for_you_enabled"]);
    w.tables.profiles!.find((p) => p.id === author("open"))!.user_account_states = null;
    assert.deepEqual((await gate()).eligible.map((row) => row.id), [post("suspended until yesterday")]);
  });
});
