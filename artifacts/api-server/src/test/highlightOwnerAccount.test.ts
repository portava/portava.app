/**
 * A highlight follows the account of its owner, at every door.
 *
 * The page of a highlight refused what somebody published who is now banned,
 * suspended, deactivated or on the way out. The lists, the actions, the preview
 * in a collection and the card in a chat did not ask, and went on showing it.
 *
 * Every door is the real route over a real supabase-js client. What stands in
 * is the database behind it (helpers/ownedFilesWorld.ts), which answers the
 * requests that client sends, so a column or an embed that a query forgets is
 * missing here too.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/highlightOwnerAccount.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";
import express from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { _setTestClient, _clearTestClient } from "../lib/http.js";
import { _markPostgrestBackedForTest } from "../lib/supabase.js";
import { logger } from "../lib/logger.js";
import { decideHighlightViewAccess, decideHighlightViewAccessMany } from "../routes/highlights.js";
import { ownedFilesWorld, type OwnedFilesWorld } from "./helpers/ownedFilesWorld.js";

const person = (n: number) => `a3000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
const OWNER = person(1), VIEWER = person(2), NEIGHBOUR = person(3);
const THREAD = "a3000000-0000-4000-b000-000000000001";
const COLLECTION = "a3000000-0000-4000-b000-000000000002";
const CAPTION = "Evening on the pier";
const hour = 3_600_000;
const inHours = (n: number) => new Date(Date.now() + n * hour).toISOString();

type Row = Record<string, any>;
let w: OwnedFilesWorld;
let client: SupabaseClient;
let server: http.Server;
let base = "";
let logged: string[] = [];
/** Every request that asks for the account of somebody other than the caller. */
let ownerReads: URL[] = [];
let caller = "";
let ownersUnreadable = false;
/** Every request that asks whose circle the caller is in. */
let circleReads: URL[] = [];
let circlesUnreadable = false;
/** Every table that was asked, in order. */
let tablesAsked: string[] = [];

/**
 * The wire between the client and the stand-in. Two things PostgREST does and
 * the stand-in does not: a row of `profiles` holds only what was asked for, and
 * a counted HEAD says how many rows there are.
 */
const wireTo = (database: typeof fetch): typeof fetch => async (input, init = {}) => {
  const url = new URL(String(input));
  tablesAsked.push(url.pathname.slice("/rest/v1/".length));
  const select = url.searchParams.get("select") ?? "*";
  const isProfiles = url.pathname === "/rest/v1/profiles" && (init.method ?? "GET") === "GET";
  if (isProfiles && select.includes("account_status") && url.searchParams.get("id") !== `eq.${caller}`) {
    ownerReads.push(url);
    if (ownersUnreadable) return new Response(JSON.stringify({ code: "57014", message: "statement timeout" }), { status: 500 });
  }
  if (url.pathname === "/rest/v1/circle_memberships" && url.searchParams.get("other_id") === `eq.${caller}`) {
    circleReads.push(url);
    if (circlesUnreadable) return new Response(JSON.stringify({ code: "57014", message: "statement timeout" }), { status: 500 });
  }
  if (init.method === "HEAD") {
    const rows = await (await database(url, { ...init, method: "GET" })).json() as unknown[];
    return new Response(null, { status: 200, headers: { "content-range": `*/${rows.length}` } });
  }
  const answer = await database(url, init);
  if (!isProfiles || answer.status !== 200 || select === "*") return answer;
  const asked = new Set(select.replace(/!\w+\([^)]*\)/g, "").split(",").map((c) => c.trim()));
  const only = (r: Row) => Object.fromEntries(Object.entries(r).filter(([c]) => asked.has(c)));
  const body = await answer.json() as Row | Row[];
  return new Response(JSON.stringify(Array.isArray(body) ? body.map(only) : only(body)), { status: 200, headers: { "content-type": "application/json" } });
};

const profile = (id: string, over: Row = {}): Row => ({
  id, account_status: "active", role: "user", is_private: false, handle: id.slice(-4), name: "N", avatar_url: null, user_account_states: [], ...over,
});
const highlight = (owner: string, over: Row = {}): Row => ({
  id: randomUUID(), owner_id: owner, media_url: `post-media/${owner}/evening.jpg`, media_type: "image/jpeg", caption: CAPTION, visibility: "public",
  created_at: inHours(-1), expires_at: inHours(5), deleted_at: null, archived_at: null, pinned_at: null, updated_at: inHours(-1), ...over,
});

/** The owner's highlight, the one all doors below are asked about. */
let H: Row;

beforeEach(() => {
  w = ownedFilesWorld();
  client = w.client;
  const rest = (client as unknown as { rest: { fetch: typeof fetch } }).rest;
  rest.fetch = wireTo(rest.fetch);
  _markPostgrestBackedForTest(client);
  for (const id of [OWNER, VIEWER, NEIGHBOUR]) w.tokens[id] = id;
  w.tables.profiles = [OWNER, VIEWER, NEIGHBOUR].map((id) => profile(id));
  w.tables.user_follows = [OWNER, NEIGHBOUR].map((id) => ({ follower_id: VIEWER, following_id: id }));
  w.tables.message_threads = [{ id: THREAD }];
  w.tables.message_thread_members = [{ thread_id: THREAD, user_id: VIEWER, joined_at: inHours(-9), left_at: null, trip_return_from_at: null }];
  w.tables.collections = [{ id: COLLECTION, owner_id: VIEWER }];
  H = highlight(OWNER);
  w.tables.highlights = [H];
  w.tables.collection_items = [{ id: randomUUID(), collection_id: COLLECTION, entity_type: "highlight", entity_id: H.id, saved_at: inHours(-1) }];
  logged = []; ownerReads = []; ownersUnreadable = false; circleReads = []; circlesUnreadable = false; tablesAsked = [];
  _setTestClient(client, true);
});

before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    const say = (...parts: unknown[]) => { logged.push(JSON.stringify(parts)); };
    req.log = { info() {}, debug() {}, warn: say, error: say };
    next();
  });
  for (const name of ["highlights", "collections", "telegraphShare", "engagement", "messaging"]) app.use("/api", (await import(`../routes/${name}.js`)).default);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((done) => server.once("listening", () => done()));
  base = `http://127.0.0.1:${(server.address() as any).port}/api`;
});
after(() => { server.closeAllConnections(); server.close(); _clearTestClient(); });

async function call(who: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  caller = who;
  const r = await fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${who}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}

/** The ids a list serves. A list always answers 200: what it withholds is simply not in it. */
async function listed(who: string, path: string): Promise<string[]> {
  const r = await call(who, "GET", path);
  assert.equal(r.status, 200, `${path}: ${JSON.stringify(r.body)}`);
  const rows = r.body.highlights ?? r.body.users.flatMap((u: any) => u.highlights);
  return rows.map((h: any) => h.id as string);
}
const card = async (who: string, id: string) =>
  (await call(who, "POST", `/threads/${THREAD}/share-projections`, { refs: [{ objectType: "HIGHLIGHT", objectId: id }] })).body.projections[0];
const previews = async (who: string): Promise<Array<{ entityId: string; title: string | null; coverUrl: string | null }>> =>
  (await call(who, "GET", `/users/me/collections/${COLLECTION}/items?limit=100`)).body.items;

/** A door that acts on one highlight: open when it did what it is for, shut when it says there is no such highlight. */
const acts = (method: string, path: () => string, body?: () => unknown) => async (who: string): Promise<boolean> => {
  const r = await call(who, method, path(), body?.());
  assert.ok([200, 204, 404].includes(r.status), `${method} ${path()}: ${r.status} ${JSON.stringify(r.body)}`);
  if (r.status === 404) assert.ok(!JSON.stringify(r.body).includes(CAPTION));
  return r.status !== 404;
};

const LISTS: Record<string, (who: string) => Promise<boolean>> = {
  "the list on the profile": async (who) => (await listed(who, `/users/${OWNER}/highlights`)).includes(H.id),
  "the feed": async (who) => (await listed(who, "/highlights/active")).includes(H.id),
  "the following feed": async (who) => (await listed(who, "/highlights/following-feed")).includes(H.id),
  "the preview in a collection": async (who) => {
    const items = await previews(who);
    assert.deepEqual(items.map((i) => i.entityId), [H.id], "the saved item itself stays");
    assert.equal(items[0]!.title === null, items[0]!.coverUrl === null, "text and picture go together");
    return items[0]!.title === CAPTION;
  },
};
const ACTIONS: Record<string, (who: string) => Promise<boolean>> = {
  "the page": acts("GET", () => `/highlights/${H.id}`),
  "the actions": acts("GET", () => `/highlights/${H.id}/actions`),
  "a view": acts("POST", () => `/highlights/${H.id}/view`),
  "a like": acts("POST", () => `/highlights/${H.id}/like`),
  "who liked it": acts("GET", () => `/engagement/likes?targetType=highlight_like&targetId=${H.id}`),
  "a like taken back": acts("DELETE", () => `/highlights/${H.id}/like`),
  "a reply": acts("POST", () => `/highlights/${H.id}/reply`, () => ({ message: "Where is this?" })),
  "a report": acts("POST", () => `/highlights/${H.id}/report`, () => ({ reason: "spam" })),
  "the card in a chat": async (who) => {
    const c = await card(who, H.id);
    assert.equal(c.available, c.projection !== null, JSON.stringify(c));
    if (!c.available) assert.equal(c.reason, "not_found", "neither the reason nor the state of the account is told");
    return c.available;
  },
};
const DOORS = { ...LISTS, ...ACTIONS };
const openDoors = async (who: string, doors: typeof DOORS = DOORS): Promise<string[]> => {
  const open: string[] = [];
  for (const [name, door] of Object.entries(doors)) if (await door(who)) open.push(name);
  return open;
};
/** What the actions leave behind. */
const traces = () => Object.fromEntries(["highlight_views", "highlight_likes", "highlight_replies", "moderation_reports", "messages"]
  .map((t) => [t, (w.tables[t] ?? []).length]));

const ownerRow = () => w.tables.profiles!.find((p) => p.id === OWNER)!;
const moderated = (state: string, until: string | null, ended: string) => ({
  begin: () => { ownerRow().user_account_states = [{ state, expires_at: until }]; },
  // An end that has passed, or an unban: the row stays and its end is in the past (lib/accountStateGate.ts).
  end: () => { ownerRow().user_account_states = [{ state, expires_at: ended }]; },
});
const status = (value: string) => ({
  begin: () => { ownerRow().account_status = value; },
  end: () => { ownerRow().account_status = "active"; },
});
const RESTRICTIONS = {
  banned: moderated("banned", null, inHours(-0.01)),
  suspended: moderated("suspended", inHours(24), inHours(-0.01)),
  deactivated: status("deactivated"),
  pending_deletion: status("pending_deletion"),
};

describe("the highlight of a restricted owner", () => {
  for (const [name, restriction] of Object.entries(RESTRICTIONS)) {
    it(`${name}: in nobody's list and behind no action, and back when it ends`, async () => {
      restriction.begin();
      assert.deepEqual(await openDoors(VIEWER), [], `doors that still open while the owner is ${name}`);
      assert.deepEqual(traces(), { highlight_views: 0, highlight_likes: 0, highlight_replies: 0, moderation_reports: 0, messages: 0 }, "nothing was written");

      restriction.end();
      assert.deepEqual(await openDoors(VIEWER), Object.keys(DOORS), `doors that open again when the owner is no longer ${name}`);
      const left = traces();
      assert.deepEqual({ ...left, messages: left.messages! > 0 }, { highlight_views: 1, highlight_likes: 0, highlight_replies: 1, moderation_reports: 1, messages: true }, "and each action did its work");
    });

    it(`${name}: the audience of the highlight does not matter`, async () => {
      w.tables.circle_memberships = [{ user_id: OWNER, other_id: VIEWER }];
      w.tables.trips = [{ id: person(90), owner_id: OWNER }];
      w.tables.trip_members = [OWNER, VIEWER].map((id) => ({ trip_id: person(90), user_id: id, role: "member", status: "accepted" }));
      for (const visibility of ["travelers_nearby", "circle_only", "trip_only"]) {
        H.visibility = visibility;
        restriction.end();
        assert.deepEqual(await openDoors(VIEWER, LISTS), Object.keys(LISTS), `${visibility}: control`);
        restriction.begin();
        assert.deepEqual(await openDoors(VIEWER, LISTS), [], visibility);
      }
    });
  }

  it("a suspension that had already ended withholds nothing", async () => {
    RESTRICTIONS.suspended.end();
    assert.deepEqual(await openDoors(VIEWER), Object.keys(DOORS));
  });

  it("the owner keeps their own", async () => {
    // A banned or suspended person is refused at sign-in, before any of these doors, so for them the gate is asked directly.
    for (const [name, restriction] of Object.entries(RESTRICTIONS)) {
      restriction.begin();
      assert.equal((await decideHighlightViewAccess(client, OWNER, H.id)).ok, true, name);
      assert.equal((await decideHighlightViewAccessMany(client, OWNER, [H.id])).get(H.id)?.ok, true, name);
      restriction.end();
    }
    w.tables.user_follows!.push({ follower_id: OWNER, following_id: OWNER });
    w.tables.collections![0]!.owner_id = OWNER;
    w.tables.message_thread_members!.push({ thread_id: THREAD, user_id: OWNER, joined_at: inHours(-9), left_at: null, trip_return_from_at: null });
    const own = { ...LISTS, ...Object.fromEntries(["the page", "the actions", "who liked it", "the card in a chat"].map((d) => [d, ACTIONS[d]!])) };
    for (const name of ["deactivated", "pending_deletion"] as const) {
      RESTRICTIONS[name].begin();
      assert.deepEqual(await openDoors(OWNER, own), Object.keys(own), name);
    }
    assert.deepEqual(ownerReads.map(String), [], "and nobody's account is read for it");
  });

  it("the highlights of everybody else stay, and take the place in the page", async () => {
    const theirs = highlight(NEIGHBOUR, { created_at: inHours(-2) });
    w.tables.highlights!.push(theirs);
    RESTRICTIONS.banned.begin();
    // One place on the page, and the newest highlight is the withheld one.
    assert.deepEqual(await listed(VIEWER, "/highlights/active?limit=1"), [theirs.id]);
    assert.deepEqual(await listed(VIEWER, "/highlights/following-feed"), [theirs.id]);
    RESTRICTIONS.banned.end();
    assert.deepEqual(await listed(VIEWER, "/highlights/active?limit=1"), [H.id], "control: the newest comes first");
  });
});

describe("one read for all owners of a page", () => {
  it("however many highlights and owners the page has", async () => {
    const owners = Array.from({ length: 6 }, (_, i) => person(20 + i));
    w.tables.profiles!.push(...owners.map((id) => profile(id)));
    w.tables.profiles!.find((p) => p.id === owners[2])!.user_account_states = [{ state: "suspended", expires_at: inHours(1) }];
    w.tables.profiles!.find((p) => p.id === owners[4])!.account_status = "deactivated";
    w.tables.user_follows = owners.map((id) => ({ follower_id: VIEWER, following_id: id }));
    w.tables.highlights = owners.flatMap((id) => [highlight(id), highlight(id), highlight(id)]);
    w.tables.collection_items = w.tables.highlights.map((h) => ({ id: randomUUID(), collection_id: COLLECTION, entity_type: "highlight", entity_id: h.id, saved_at: inHours(-1) }));
    const expected = w.tables.highlights.filter((h) => h.owner_id !== owners[2] && h.owner_id !== owners[4]).map((h) => h.id).sort();
    assert.equal(expected.length, 12);

    const pages: Record<string, () => Promise<string[]>> = {
      "the feed": () => listed(VIEWER, "/highlights/active"),
      "the following feed": () => listed(VIEWER, "/highlights/following-feed"),
      "the preview in a collection": async () => (await previews(VIEWER)).filter((i) => i.title !== null).map((i) => i.entityId),
    };
    for (const [name, page] of Object.entries(pages)) {
      ownerReads = [];
      assert.deepEqual((await page()).sort(), expected, name);
      assert.equal(ownerReads.length, 1, `${name}: ${ownerReads.map(String).join("\n")}`);
    }
    ownerReads = [];
    assert.equal((await listed(VIEWER, `/users/${owners[0]}/highlights`)).length, 3);
    assert.equal(ownerReads.length, 1, "the list on a profile has one owner");
  });

  it("a very long page is asked in parts that no server cuts short", async () => {
    const owners = Array.from({ length: 151 }, (_, i) => person(1000 + i));
    w.tables.profiles!.push(...owners.map((id) => profile(id)));
    w.tables.profiles!.find((p) => p.id === owners[150])!.user_account_states = [{ state: "banned", expires_at: null }];
    w.tables.user_follows = owners.map((id) => ({ follower_id: VIEWER, following_id: id }));
    w.tables.highlights = owners.map((id) => highlight(id));
    const ids = await listed(VIEWER, "/highlights/following-feed");
    assert.deepEqual(ids, w.tables.highlights.slice(0, 150).map((h) => h.id));
    assert.deepEqual(ownerReads.map((u) => u.searchParams.get("id")!.split(",").length).sort((a, b) => a - b), [1, 150]);
  });
});

describe("an account that cannot be read", () => {
  const says = () => logged.filter((l) => l.includes("account") && l.includes("withheld"));

  it("withholds the highlights it decides, says so, and leaves the caller's own", async () => {
    const mine = highlight(VIEWER);
    w.tables.highlights!.push(mine);
    w.tables.user_follows!.push({ follower_id: VIEWER, following_id: VIEWER });
    ownersUnreadable = true;
    for (const [name, page] of Object.entries({ "the feed": "/highlights/active", "the following feed": "/highlights/following-feed" })) {
      logged = [];
      assert.deepEqual(await listed(VIEWER, page), [mine.id], name);
      assert.equal(says().length, 1, `${name}: ${logged.join("\n")}`);
    }
    const askedApart = ["the feed", "the following feed", "the page", "the card in a chat"]; // above and below
    for (const [name, door] of Object.entries(DOORS)) {
      if (askedApart.includes(name)) continue;
      logged = [];
      // The likers route hands the gate no logger, so there the line goes to the server's own.
      const serverLog = logger.error;
      logger.error = ((...parts: unknown[]) => { logged.push(JSON.stringify(parts)); }) as typeof logger.error;
      try { assert.equal(await door(VIEWER), false, name); } finally { logger.error = serverLog; }
      assert.equal(says().length, 1, `${name}: ${logged.join("\n")}`);
    }
    assert.deepEqual(traces(), { highlight_views: 0, highlight_likes: 0, highlight_replies: 0, moderation_reports: 0, messages: 0 });

    // Where a door can tell "could not check" from "no such highlight", it does.
    logged = [];
    assert.equal((await call(VIEWER, "GET", `/highlights/${H.id}`)).status, 503);
    assert.equal((await card(VIEWER, H.id)).reason, "unknown");
    assert.equal(says().length, 2, logged.join("\n"));

    ownersUnreadable = false;
    assert.deepEqual(await openDoors(VIEWER), Object.keys(DOORS), "control: the same doors open when it can be read");
  });

  it("is only that account: the other owners on the page stay", async () => {
    const theirs = highlight(NEIGHBOUR);
    w.tables.highlights!.push(theirs);
    const answers: Record<string, () => void> = {
      "the restrictions are not a list": () => { ownerRow().user_account_states = null; },
      "the restrictions are missing": () => { delete ownerRow().user_account_states; },
      // The foreign key makes this impossible, so it is no answer rather than "active".
      "there is no such account": () => { w.tables.profiles = w.tables.profiles!.filter((p) => p.id !== OWNER); },
    };
    assert.deepEqual((await listed(VIEWER, "/highlights/active")).sort(), [H.id, theirs.id].sort(), "control");
    for (const [name, broken] of Object.entries(answers)) {
      broken();
      for (const page of ["/highlights/active", "/highlights/following-feed"]) {
        logged = [];
        assert.deepEqual(await listed(VIEWER, page), [theirs.id], `${name}: ${page}`);
        assert.equal(says().length, 1, `${name}: ${logged.join("\n")}`);
      }
      assert.deepEqual(await listed(VIEWER, `/users/${OWNER}/highlights`), [], name);
      assert.equal((await call(VIEWER, "POST", `/highlights/${H.id}/like`)).status, 404, name);
    }
  });
});

describe("the number of new highlights on the inbox badge", () => {
  const badge = async (): Promise<{ newHighlights: number; degraded: string[] }> => {
    const r = await call(VIEWER, "GET", "/me/unread-counts");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return { newHighlights: r.body.newHighlights, degraded: r.body.degraded ?? [] };
  };
  const counts = (n: number) => ({ newHighlights: n, degraded: [] as string[] });
  let theirs: Row;
  beforeEach(() => {
    w.tables.circle_memberships = [OWNER, NEIGHBOUR].map((id) => ({ user_id: VIEWER, other_id: id }));
    theirs = highlight(NEIGHBOUR);
    w.tables.highlights!.push(theirs);
  });

  for (const [name, restriction] of Object.entries(RESTRICTIONS)) {
    it(`${name}: is the number the feed shows, during the restriction and after it`, async () => {
      restriction.begin();
      assert.deepEqual(await listed(VIEWER, "/highlights/active"), [theirs.id]);
      assert.deepEqual(await badge(), counts(1), `while the owner is ${name}`);
      restriction.end();
      assert.equal((await listed(VIEWER, "/highlights/active")).length, 2);
      assert.deepEqual(await badge(), counts(2), `when the owner is no longer ${name}`);
    });
  }

  it("leaves an archived highlight out, and counts it when it is back", async () => {
    H.archived_at = inHours(-0.5);
    assert.deepEqual(await listed(VIEWER, "/highlights/active"), [theirs.id]);
    assert.deepEqual(await badge(), counts(1));
    H.archived_at = null;
    assert.deepEqual(await badge(), counts(2));
  });

  it("is nothing when everybody with a new highlight is restricted", async () => {
    w.tables.highlights = [H];
    RESTRICTIONS.banned.begin();
    assert.deepEqual(await badge(), counts(0));
    w.tables.circle_memberships = [{ user_id: VIEWER, other_id: OWNER }];
    assert.deepEqual(await badge(), counts(0), "nor when nobody else is in the circle");
  });

  it("still counts only what came after the last visit and has not ended", async () => {
    w.tables.profiles!.find((p) => p.id === VIEWER)!.highlights_last_viewed_at = inHours(-3);
    w.tables.highlights!.push(
      highlight(NEIGHBOUR, { created_at: inHours(-5) }),
      highlight(NEIGHBOUR, { created_at: inHours(-2), expires_at: inHours(-1) }),
      highlight(NEIGHBOUR, { created_at: inHours(-2), expires_at: null }),
      highlight(NEIGHBOUR, { created_at: inHours(-2), deleted_at: inHours(-1) }),
      highlight(NEIGHBOUR, { created_at: inHours(-2), visibility: "private" }),
    );
    assert.deepEqual(await badge(), counts(3), "control: nobody is restricted");
    RESTRICTIONS.deactivated.begin();
    assert.deepEqual(await badge(), counts(2));
  });

  it("one broken account is left out alone; the number says that it is not whole only when the accounts cannot be read", async () => {
    ownerRow().user_account_states = null;
    assert.deepEqual(await badge(), counts(1), "the app keeps an old number while this one is incomplete, so one account must not hold it back");
    assert.equal(logged.filter((l) => l.includes("account") && l.includes("withheld")).length, 1, logged.join("\n"));
    ownersUnreadable = true;
    assert.deepEqual(await badge(), { newHighlights: 0, degraded: ["newHighlights"] });
    ownersUnreadable = false;
    ownerRow().user_account_states = [];
    assert.deepEqual(await badge(), counts(2), "control");
  });

  it("reads the accounts once for the whole circle, and not at all when there is nothing new", async () => {
    await badge();
    assert.equal(ownerReads.length, 1, ownerReads.map(String).join("\n"));
    assert.deepEqual(ownerReads[0]!.searchParams.get("id")!.slice(4, -1).split(",").sort(), [OWNER, NEIGHBOUR].sort());
    ownerReads = [];
    w.tables.profiles!.find((p) => p.id === VIEWER)!.highlights_last_viewed_at = new Date().toISOString();
    assert.deepEqual(await badge(), counts(0));
    assert.deepEqual(ownerReads.map(String), [], "the app asks this route again and again");
  });

  /** OWNER's row says who is in the circle of OWNER. The caller's own circle is the other direction, and is set above. */
  const letIn = (owner: string) => w.tables.circle_memberships!.push({ user_id: owner, other_id: VIEWER });

  it("a highlight for the circle counts for who is in the circle of its owner, not for who has the owner in theirs", async () => {
    H.visibility = "circle_only";
    assert.deepEqual(await listed(VIEWER, "/highlights/active"), [theirs.id]);
    assert.equal(await ACTIONS["the page"]!(VIEWER), false);
    assert.deepEqual(await badge(), counts(1));
    letIn(OWNER);
    assert.equal((await listed(VIEWER, "/highlights/active")).length, 2);
    assert.equal(await ACTIONS["the page"]!(VIEWER), true);
    assert.deepEqual(await badge(), counts(2));
  });

  it("the owner's other highlights count as before, whichever circle they are in", async () => {
    const forAll = [highlight(OWNER), highlight(OWNER, { visibility: "travelers_nearby" })];
    H.visibility = "circle_only";
    w.tables.highlights!.push(...forAll);
    assert.deepEqual(await badge(), counts(3));
    letIn(NEIGHBOUR);
    assert.deepEqual(await badge(), counts(3), "being let in by one owner opens nothing of another");
    letIn(OWNER);
    assert.deepEqual(await badge(), counts(4));
    RESTRICTIONS.suspended.begin();
    assert.deepEqual(await badge(), counts(1), "and a restricted owner has nothing to count, for the circle or for all");
  });

  it("a circle that cannot be read counts what is for everybody, and the number says that it is not whole", async () => {
    H.visibility = "circle_only";
    letIn(OWNER);
    assert.deepEqual(await badge(), counts(2), "control");
    logged = [];
    circlesUnreadable = true;
    assert.deepEqual(await badge(), { newHighlights: 1, degraded: ["newHighlights"] });
    assert.equal(logged.filter((l) => l.includes("circle")).length, 1, logged.join("\n"));
  });

  it("asks whose circle the caller is in once, and only when a new highlight is for a circle", async () => {
    await badge();
    assert.deepEqual(circleReads.map(String), []);
    H.visibility = "circle_only";
    await badge();
    assert.equal(circleReads.length, 1, circleReads.map(String).join("\n"));
  });

  /** What somebody decided, as the app stores it. Each is taken back by deleting the row. */
  const control = (owner: string, name: string, subject: string, type: string) => () => {
    w.tables.highlight_resurfacing_preferences = [{ id: randomUUID(), owner_id: owner, control: name, subject_type: type, subject_id: subject }];
  };
  const consent = (column: string) => () => { w.tables.highlight_projection_policies = [{ highlight_id: H.id, owner_id: OWNER, [column]: false }]; };
  const CHOICES: Record<string, () => void> = {
    "the owner keeps it private for ever": () => control(OWNER, "KEEP_PRIVATE_FOREVER", H.id as string, "highlight")(),
    "the owner does not want it shared": consent("consent_share"),
    "the owner does not want it brought up": () => control(OWNER, "DO_NOT_RESURFACE", H.id as string, "highlight")(),
    "the owner refused that it is brought up": consent("consent_resurface"),
    "the caller does not want to see its owner": control(VIEWER, "HIDE_PERSON_FROM_RESURFACING", OWNER, "person"),
  };
  for (const [name, decide] of Object.entries(CHOICES)) {
    it(`${name}: is the number the feed shows, with the choice and without it`, async () => {
      decide();
      assert.deepEqual(await listed(VIEWER, "/highlights/active"), [theirs.id]);
      assert.deepEqual(await badge(), counts(1));
      w.tables.highlight_resurfacing_preferences = [];
      w.tables.highlight_projection_policies = [];
      assert.equal((await listed(VIEWER, "/highlights/active")).length, 2);
      assert.deepEqual(await badge(), counts(2));
    });
  }

  for (const table of ["highlight_resurfacing_preferences", "highlight_projection_policies"]) {
    it(`${table} cannot be read: nothing is counted that somebody may have closed, and the number says so`, async () => {
      assert.deepEqual(await badge(), counts(2), "control");
      logged = [];
      w.readErrors[table] = { code: "57014", message: "statement timeout" };
      assert.deepEqual(await badge(), { newHighlights: 0, degraded: ["newHighlights"] });
      assert.ok(logged.some((l) => l.includes("UNREADABLE")), logged.join("\n"));
    });
  }

  it("asks one thing while there is nothing new, however often the app comes back", async () => {
    w.tables.profiles!.find((p) => p.id === VIEWER)!.highlights_last_viewed_at = new Date().toISOString();
    tablesAsked = [];
    assert.deepEqual(await badge(), counts(0));
    assert.deepEqual(tablesAsked.filter((t) => t.startsWith("highlight")), ["highlights"]);
    assert.deepEqual([ownerReads, circleReads], [[], []]);
  });

  it("looks at the newest hundred, and counts what lies beyond them unseen", async () => {
    RESTRICTIONS.banned.begin();
    w.tables.highlights = [
      highlight(OWNER, { created_at: inHours(-1) }),
      ...Array.from({ length: 100 }, (_, i) => highlight(NEIGHBOUR, { created_at: inHours(-2 - i / 100) })),
      highlight(OWNER, { created_at: inHours(-8) }),
      highlight(OWNER, { created_at: inHours(-9) }),
    ];
    assert.deepEqual(await badge(), counts(102), "103 new ones, of which the newest is withheld and the two oldest are not looked at");
    w.tables.highlights.splice(5, 60);
    assert.deepEqual(await badge(), counts(40), "43 new ones: all three of the restricted owner are seen");
  });
});
