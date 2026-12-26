/**
 * What is for a trip's people is not for somebody who holds only the trip's record.
 *
 * After an appeal about a trip that has ended, a person's place comes back only as
 * a record (`permissions.access = 'retained_record_only'`). Such a place opens the
 * trip's own pages. It does not make the person one of the trip's people now: posts
 * for them, events for them, the crew's view of a passport, the messages that a
 * shared trip allows, and what the trip's people see of each other right now (its
 * presence circle, its group call, who is free) stay closed, in both directions.
 *
 * Every door is asked for the same people over the real routes: somebody on the
 * trip, somebody with only the record, and a stranger. Then the record becomes a
 * full place, and the same door has to open.
 *
 * Highlights, stories and memories: highlightFileAudience.test.ts,
 * storyMemoryFileAudience.test.ts and the tests they name. Finding friends:
 * locateFriendsScopeRecheck.test.ts. What such a person may
 * not write: tripRetainedRecordOutsideDoors.test.ts.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/tripRetainedRecordAudience.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient, _clearTestClient } from "../lib/http.js";
import { _markPostgrestBackedForTest } from "../lib/supabase.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { whoMayHearOfEvent } from "../lib/eventViewAccess.js";
import { canMessage } from "../lib/messagingPermissions.js";
import { whoIsSeenThere, whoIsStillInCircle } from "../lib/circleAccessGuard.js";
import { getCrewMemberIds } from "../lib/calls/callSignaling.js";
import { makeCallStore } from "../lib/calls/callStoreAdapter.js";
import { sweepOpenSessions } from "../lib/calls/callReconciler.js";
import { sendAvailabilityNudges } from "../routes/availability.js";
import { _setTestCallDeps } from "../routes/calls.js";
import { resolveInteractionPermissions } from "../services/interactionPermissions.js";
import { resolvePassportViewerContext } from "../services/passport/PassportProjectionService.js";
import { processTagging } from "../services/tagging/TaggingService.js";
import { loadReachablePeople } from "../services/telegraph/reachablePeopleQuery.js";
import { ownedFilesWorld, type OwnedFilesWorld } from "./helpers/ownedFilesWorld.js";

const id = (n: number) => `a9000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
const PEOPLE = { organizer: id(1), author: id(2), onTrip: id(3), onlyTheRecord: id(4), stranger: id(5) } as const;
type Person = keyof typeof PEOPLE;
type Row = Record<string, any>;
/** Who asks. The author and the organizer are on the trip too, and the things below are the author's. */
const ASKING: Person[] = ["onTrip", "onlyTheRecord", "stranger"];
const TRIP = id(100), POST = id(200), EVENT = id(300), MEMORY = id(400), COLLECTION = id(500), COMMENT = id(600);
const RECORD = { access: "retained_record_only" };
const inHours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();

let w: OwnedFilesWorld;
let server: http.Server;
let base = "";

const seat = (who: Person, role = "member", permissions: Row = {}): Row =>
  ({ trip_id: TRIP, user_id: PEOPLE[who], role, status: "accepted", permissions, created_at: inHours(-900) });
const post = (over: Row = {}): Row => ({
  id: POST, author_id: PEOPLE.author, trip_id: TRIP, content: "The last evening", visibility: "trip_only", status: "active", post_status: "published",
  deleted_at: null, media_urls: [], comments_setting: "everyone", original_language: "en", created_at: inHours(-30), updated_at: inHours(-30),
  postcard_draft_state: null, ...over,
});

beforeEach(() => {
  w = ownedFilesWorld();
  _markPostgrestBackedForTest(w.client);
  _resetRateLimit();
  for (const [name, person] of Object.entries(PEOPLE)) w.tokens[name] = person;
  const ids = Object.values(PEOPLE);
  Object.assign(w.tables, {
    profiles: ids.map((person) => ({
      id: person, account_status: "active", role: "user", is_private: false, passport_visibility: "public", handle: `p${person.slice(-1)}`, name: "N",
      username: `p${person.slice(-1)}`, avatar_url: null, cover_photo_url: null, user_account_states: [], created_at: "2026-01-01T00:00:00Z", verified: false,
    })),
    trips: [{ id: TRIP, owner_id: PEOPLE.organizer, title: "Lisbon", visibility: "private", status: "completed", start_date: "2026-05-01", end_date: "2026-05-09", created_at: inHours(-999) }],
    trip_members: [seat("organizer", "owner"), seat("author"), seat("onTrip"), seat("onlyTheRecord", "member", RECORD)],
    feature_flags: ["wall_enabled", "find_your_circle_enabled"].map((flag) => ({ flag, enabled: true })),
    posts: [post()],
    events: [{
      id: EVENT, host_id: PEOPLE.author, title: "Reunion", visibility: "trip", trip_id: TRIP, circle_id: null, state: "open",
      starts_at: inHours(48), ends_at: inHours(50), created_at: inHours(-20), updated_at: inHours(-20), capacity: null, city: "Lisbon",
    }],
  });
  _setTestClient(w.client, true);
});

before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { info() {}, debug() {}, warn() {}, error() {} }; next(); });
  for (const name of ["posts", "postcards", "events", "wall", "collections", "contentStamps", "contentTranslation", "engagement", "recordingCaptureStamps", "passport", "trips", "circle", "calls", "availability", "pulse", "tripPresence"]) {
    app.use("/api", (await import(`../routes/${name}.js`)).default);
  }
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((done) => server.once("listening", () => done()));
  base = `http://127.0.0.1:${(server.address() as any).port}/api`;
});
after(() => { server.closeAllConnections(); server.close(); _clearTestClient(); });

async function call(who: Person, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const r = await fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${who}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const okOr = (r: { status: number; body: any }, refusals: number[]): boolean => {
  assert.ok((r.status >= 200 && r.status < 300) || refusals.includes(r.status), `${r.status} ${JSON.stringify(r.body)}`);
  return r.status < 300;
};

/** A door for a trip's people: it opens for somebody on the trip, and not for the other two until the record becomes a place. */
async function forTheCrew(open: (who: Person) => Promise<boolean>): Promise<void> {
  const answers: Record<string, boolean> = {};
  for (const who of ASKING) answers[who] = await open(who);
  assert.deepEqual(answers, { onTrip: true, onlyTheRecord: false, stranger: false });
  w.tables.trip_members!.find((r) => r.user_id === PEOPLE.onlyTheRecord)!.permissions = {};
  assert.equal(await open("onlyTheRecord"), true, "with a full place again");
}

describe("a post for a trip's people", () => {
  it("its page", () => forTheCrew(async (who) => okOr(await call(who, "GET", `/posts/${POST}`), [404])));

  it("the list of the trip's posts, where the public ones stay", async () => {
    w.tables.posts!.push(post({ id: id(201), visibility: "public" }));
    await forTheCrew(async (who) => {
      const r = await call(who, "GET", `/trips/${TRIP}/posts`);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const ids = (r.body.posts ?? r.body).map((p: Row) => p.id);
      assert.ok(ids.includes(id(201)), "the public one");
      return ids.includes(POST);
    });
  });

  it("a like", () => forTheCrew(async (who) => okOr(await call(who, "POST", `/posts/${POST}/like`), [403, 404])));
  it("a comment", () => forTheCrew(async (who) => okOr(await call(who, "POST", `/posts/${POST}/comments`, { body: "Nice" }), [403, 404])));
  it("its comments", () => forTheCrew(async (who) => okOr(await call(who, "GET", `/posts/${POST}/comments`), [403, 404])));
  it("saving it", () => forTheCrew(async (who) => okOr(await call(who, "POST", `/posts/${POST}/save`), [403, 404])));
  it("a stamp on it", () => forTheCrew(async (who) => okOr(await call(who, "POST", "/stamps", { entityType: "post", entityId: POST }), [403, 404])));
  it("a stamp on its picture", () => forTheCrew(async (who) => okOr(await call(who, "POST", "/stamps", { entityType: "media", entityId: POST }), [403, 404])));

  it("the notice for somebody who is named in it", async () => {
    await forTheCrew(async (who) => {
      w.tables.tags = [];
      const told = await processTagging({ db: w.client, authorId: PEOPLE.author, sourceType: "post", sourceId: POST, content: `With @p${PEOPLE[who].slice(-1)}` });
      return told.includes(PEOPLE[who]);
    });
  });

  it("its translation", () => forTheCrew(async (who) => (await call(who, "GET", `/content/post/${POST}/translation?lang=en`)).status !== 404));
  it("who liked it", () => forTheCrew(async (who) => okOr(await call(who, "GET", `/engagement/likes?targetType=post_like&targetId=${POST}`), [403, 404])));

  it("a public post that only the trip's crew may comment on", async () => {
    w.tables.posts = [post({ visibility: "public", comments_setting: "trip_crew" })];
    await forTheCrew(async (who) => okOr(await call(who, "POST", `/posts/${POST}/comments`, { body: "Nice" }), [403]));
  });

  it("a reply there, and the sign that somebody writes", async () => {
    w.tables.posts = [post({ visibility: "public", comments_setting: "trip_crew" })];
    w.tables.posts_comments = [{ id: COMMENT, post_id: POST, user_id: PEOPLE.author, body: "Come", parent_comment_id: null, deleted_at: null, created_at: inHours(-2) }];
    await forTheCrew(async (who) => okOr(await call(who, "POST", `/posts/${POST}/comments/${COMMENT}/replies`, { body: "Yes" }), [403]));
    w.tables.trip_members!.find((r) => r.user_id === PEOPLE.onlyTheRecord)!.permissions = RECORD;
    await forTheCrew(async (who) => okOr(await call(who, "POST", `/posts/${POST}/comments/typing`, { typing: true }), [403]));
  });

  it("its preview in a collection", async () => {
    w.tables.collections = ASKING.map((who, i) => ({ id: id(501 + i), owner_id: PEOPLE[who], user_id: PEOPLE[who], title: "Saved", name: "Saved", created_at: inHours(-9) }));
    w.tables.collection_items = ASKING.map((_, i) => ({ id: id(511 + i), collection_id: id(501 + i), item_type: "post", item_id: POST, entity_type: "post", entity_id: POST, position: 0, created_at: inHours(-8) }));
    await forTheCrew(async (who) => {
      const r = await call(who, "GET", `/users/me/collections/${id(501 + ASKING.indexOf(who))}/items`);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return JSON.stringify(r.body).includes("The last evening");
    });
  });

  it("the Wall", async () => {
    w.tables.user_follows = ASKING.map((who) => ({ follower_id: PEOPLE[who], following_id: PEOPLE.author, created_at: inHours(-99) }));
    await forTheCrew(async (who) => {
      const r = await call(who, "GET", "/wall");
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return JSON.stringify(r.body).includes(POST);
    });
  });

  it("the author keeps their own post, also with only the record", async () => {
    const mayShare = async () => (await call("author", "GET", `/posts/${POST}?check=share`)).body.canShare;
    assert.equal(await mayShare(), true);
    w.tables.trip_members!.find((r) => r.user_id === PEOPLE.author)!.permissions = RECORD;
    assert.equal((await call("author", "GET", `/posts/${POST}`)).status, 200);
    assert.equal(await mayShare(), false, "but they no longer send what is for the trip's people around");
  });

  it("nobody with only the record puts a new post on the trip", async () => {
    const made = w.tables.posts!.length;
    for (const [path, body] of [["/posts", { content: "One more", tripId: TRIP, visibility: "trip_only" }], ["/postcards", { caption: "One more", tripId: TRIP, visibility: "trip_only" }]] as const) {
      const r = await call("onlyTheRecord", "POST", path, body);
      assert.equal(r.status, 403, `${path}: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.error, "trip_record_read_only", path);
    }
    assert.equal(w.tables.posts!.length, made, "nothing written");
  });

  it("an unread membership opens nothing", async () => {
    w.readErrors.trip_members = { code: "57014", message: "timeout" };
    for (const who of ASKING) assert.notEqual((await call(who, "GET", `/posts/${POST}`)).status, 200, who);
  });
});

describe("a memory for a trip's people", () => {
  it("a stamp on it", async () => {
    w.tables.memories = [{ id: MEMORY, owner_id: PEOPLE.author, state: "published", visibility: "trip_crew", trip_id: TRIP, allowed_user_ids: [], hidden_user_ids: [] }];
    const stamp = async (who: Person) => okOr(await call(who, "POST", "/stamps", { entityType: "memory", entityId: MEMORY }), [403, 404]);
    await forTheCrew(stamp);
    w.tables.trip_members!.find((r) => r.user_id === PEOPLE.author)!.permissions = RECORD;
    assert.equal(await stamp("onTrip"), false, "its owner has only the record: nobody on the trip opens it");
  });
});

describe("an event for a trip's people", () => {
  /** The page of an event tells everybody else only that it is locked. */
  const pageOpens = async (who: Person): Promise<boolean> => {
    const r = await call(who, "GET", `/events/${EVENT}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    if (r.body.locked) assert.deepEqual(r.body, { locked: true, eventId: EVENT });
    return r.body.title === "Reunion";
  };

  it("its page", () => forTheCrew(pageOpens));
  it("an answer to it", () => forTheCrew(async (who) => okOr(await call(who, "POST", `/events/${EVENT}/rsvp`, { status: "going" }), [403, 404])));
  it("joining it", () => forTheCrew(async (who) => okOr(await call(who, "POST", `/events/${EVENT}/join`, {}), [403, 404])));
  it("a stamp on it", () => forTheCrew(async (who) => okOr(await call(who, "POST", "/stamps", { entityType: "event", entityId: EVENT }), [403, 404])));
  it("its translation", () => forTheCrew(async (who) => (await call(who, "GET", `/content/event/${EVENT}/translation?lang=en`)).status !== 404));

  it("the list of saved events", async () => {
    w.tables.event_saves = ASKING.map((who) => ({ user_id: PEOPLE[who], event_id: EVENT, created_at: inHours(-3) }));
    await forTheCrew(async (who) => {
      const r = await call(who, "GET", "/events/saved");
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return JSON.stringify(r.body).includes(EVENT);
    });
  });

  it("the notices about it", async () => {
    await forTheCrew(async (who) => (await whoMayHearOfEvent(w.client, EVENT, Object.values(PEOPLE))).has(PEOPLE[who]));
  });

  it("whoever helps with it keeps it, whatever their place on the trip", async () => {
    w.tables.event_roles = [{ event_id: EVENT, user_id: PEOPLE.onlyTheRecord, role: "co_host" }];
    assert.equal(await pageOpens("onlyTheRecord"), true);
    assert.ok((await whoMayHearOfEvent(w.client, EVENT, [PEOPLE.onlyTheRecord])).has(PEOPLE.onlyTheRecord));
  });
});

/** Between two people: closed when either of them holds only the record. */
async function betweenTwo(open: (one: Person, other: Person) => Promise<boolean>): Promise<void> {
  const record = w.tables.trip_members!.find((r) => r.user_id === PEOPLE.onlyTheRecord)!;
  assert.equal(await open("onTrip", "author"), true, "two people on the trip");
  assert.equal(await open("onlyTheRecord", "author"), false, "the one who asks has only the record");
  assert.equal(await open("author", "onlyTheRecord"), false, "the other one has only the record");
  assert.equal(await open("stranger", "author"), false, "a stranger");
  record.permissions = {};
  assert.equal(await open("onlyTheRecord", "author"), true, "with a full place again");
  assert.equal(await open("author", "onlyTheRecord"), true, "with a full place again, the other way");
}

describe("what a shared trip opens between two people", () => {
  it("the crew's view of a passport", () => betweenTwo(async (viewer, owner) =>
    ["trip_crew", "trip_host"].includes((await resolvePassportViewerContext(w.client, PEOPLE[owner], PEOPLE[viewer])).context)));

  it("the organizer's passport is a host's for the crew alone", async () => {
    const context = async (viewer: Person) => (await resolvePassportViewerContext(w.client, PEOPLE.organizer, PEOPLE[viewer])).context;
    assert.equal(await context("onTrip"), "trip_host");
    assert.notEqual(await context("onlyTheRecord"), "trip_host");

    // Together on another trip, which somebody else organizes: crew, and not guests of this one's organizer.
    const other = id(101);
    w.tables.trips!.push({ id: other, owner_id: PEOPLE.author, title: "Porto", visibility: "private", status: "planning" });
    w.tables.trip_members!.push(...(["organizer", "onTrip", "onlyTheRecord"] as const).map((who) => ({ ...seat(who), trip_id: other })));
    assert.equal(await context("onlyTheRecord"), "trip_crew", "the viewer has only the record of the organizer's trip");
    w.tables.trip_members!.find((r) => r.user_id === PEOPLE.organizer)!.permissions = RECORD;
    assert.equal(await context("onTrip"), "trip_crew", "the organizer's own row is only a record");
  });

  it("a message, when only people on a trip together may write", async () => {
    w.tables.user_message_settings = Object.values(PEOPLE).map((user_id) =>
      ({ user_id, message_privacy: "nobody", allow_message_requests: false, allow_trip_member_messages: true, allow_circle_member_messages: false }));
    await betweenTwo(async (from, to) => (await canMessage(w.client, PEOPLE[from], PEOPLE[to])).allowed);
  });

  it("a shared trip among several still counts, wherever the record stands in the list", async () => {
    const other = id(101);
    w.tables.trips!.push({ id: other, owner_id: PEOPLE.organizer, title: "Porto", visibility: "private", status: "planning" });
    const both = [{ ...seat("author"), trip_id: other }, { ...seat("onlyTheRecord"), trip_id: other }];
    w.tables.user_message_settings = Object.values(PEOPLE).map((user_id) =>
      ({ user_id, message_privacy: "nobody", allow_message_requests: false, allow_trip_member_messages: true, allow_circle_member_messages: false }));
    const first = w.tables.trip_members!;
    for (const rows of [[...first, ...both], [...both, ...first]]) {
      w.tables.trip_members = rows;
      assert.equal((await canMessage(w.client, PEOPLE.onlyTheRecord, PEOPLE.author)).allowed, true);
      assert.equal((await canMessage(w.client, PEOPLE.author, PEOPLE.onlyTheRecord)).allowed, true);
    }
  });

  it("what one may do on the other's page", async () => {
    w.tables.user_message_settings = Object.values(PEOPLE).map((user_id) =>
      ({ user_id, message_privacy: "nobody", allow_message_requests: false, allow_trip_member_messages: true, allow_circle_member_messages: false }));
    await betweenTwo(async (viewer, target) => (await resolveInteractionPermissions(w.client, PEOPLE[viewer], PEOPLE[target])).canMessage);
  });

  it("the people somebody can reach now", async () => {
    await betweenTwo(async (viewer, target) => {
      const asked: string[] = [];
      const seen = await loadReachablePeople(w.client, {
        viewerId: PEOPLE[viewer], nowMs: Date.now(),
        resolveRelationship: (db, from, to) => { asked.push(to); return canMessage(db, from, to); },
      });
      assert.ok(seen.ok, JSON.stringify(seen));
      return asked.includes(PEOPLE[target]);
    });
  });
});

describe("the presence circle of a trip", () => {
  const presence = (who: Person, over: Row = {}): Row => ({
    id: id(700 + Object.keys(PEOPLE).indexOf(who)), user_id: PEOPLE[who], context_type: "trip", context_id: TRIP, status: "active", status_label: `${who} is here`,
    needs_help: false, is_stale: false, last_seen_at: new Date().toISOString(), expires_at: null, stale_after_secs: 3600, updated_at: new Date().toISOString(), ...over,
  });
  const at = (path: string) => `/circle/contexts/trip/${TRIP}/${path}`;
  beforeEach(() => {
    w.tables.circle_visibility_settings = Object.values(PEOPLE).map((user_id) => ({
      user_id, global_enabled: true, visibility_mode: "status_only", trip_sharing_default: null, event_sharing_default: null, is_paused: false, consent_version: "v1", consented_at: inHours(-100),
    }));
    w.tables.circle_presence = (Object.keys(PEOPLE) as Person[]).map((who) => presence(who));
  });

  it("whether it is there for somebody", () => forTheCrew(async (who) => {
    const r = await call(who, "GET", at("is-member"));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.isMember;
  }));

  it("who is in it, for each of the two", () => betweenTwo(async (viewer, target) => {
    const r = await call(viewer, "GET", at("members"));
    assert.ok([200, 403].includes(r.status), JSON.stringify(r.body));
    return r.status === 200 && r.body.members.some((m: Row) => m.userId === PEOPLE[target]);
  }));

  it("the list of who can see somebody", () => betweenTwo(async (viewer, target) => {
    const r = await call(target, "GET", at("who-can-see-me"));
    assert.ok([200, 403].includes(r.status), JSON.stringify(r.body));
    return r.status === 200 && r.body.members.some((m: Row) => m.userId === PEOPLE[viewer]);
  }));

  it("the number of people who are there", () => betweenTwo(async (viewer, target) =>
    (await whoIsSeenThere(w.client, PEOPLE[viewer], [PEOPLE[target]], "trip", TRIP)).length === 1));

  it("saying that one is there, and checking in", async () => {
    await forTheCrew(async (who) => okOr(await call(who, "POST", at("presence"), { status: "active" }), [403]));
    w.tables.trip_members!.find((r) => r.user_id === PEOPLE.onlyTheRecord)!.permissions = RECORD;
    await forTheCrew(async (who) => okOr(await call(who, "POST", at("check-in"), { checkinType: "arrived" }), [403]));
  });

  it("its meeting point", () => forTheCrew(async (who) => okOr(await call(who, "GET", at("meeting-point")), [403])));

  it("the card that suggests it", () => forTheCrew(async (who) => {
    const r = await call(who, "GET", "/circle/compass-suggestions");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.cards.some((c: Row) => c.contextId === TRIP);
  }));

  it("its notices, also those of a trip whose organizer deleted the account", async () => {
    const told = async (who: Person) => (await whoIsStillInCircle(w.client, "trip", TRIP, [PEOPLE.onTrip, PEOPLE.onlyTheRecord])).has(PEOPLE[who]);
    for (const owner_id of [PEOPLE.organizer, null]) {
      w.tables.trips![0]!.owner_id = owner_id;
      assert.equal(await told("onTrip"), true, `${owner_id}`);
      assert.equal(await told("onlyTheRecord"), false, `${owner_id}`);
    }
  });

  it("when the places on the trip cannot be read, nobody is told and nothing is shown", async () => {
    w.readErrors.trip_members = { code: "57014", message: "timeout" };
    await assert.rejects(whoIsStillInCircle(w.client, "trip", TRIP, [PEOPLE.onTrip]), (err: any) => err.status === 503);
    assert.deepEqual(await whoIsSeenThere(w.client, PEOPLE.onTrip, [PEOPLE.author], "trip", TRIP), []);
  });

  it("asking for help still reaches the organizer", async () => {
    // The database function that stores a notice, for this case only.
    const rpc = w.client.rpc.bind(w.client);
    const stored: Row[] = [];
    (w.client as any).rpc = (name: string, args: Row) => {
      if (name !== "notification_insert_unless_duplicate") return rpc(name as never, args as never);
      stored.push(args.p_row);
      return Promise.resolve({ data: { outcome: "created", row: { created_at: new Date().toISOString(), ...args.p_row } }, error: null });
    };
    const r = await call("onlyTheRecord", "POST", at("need-help"), {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(stored.map((n) => [n.user_id, n.event_type]), [[PEOPLE.organizer, "circle.need_help_host_alert"]]);
  });
});

describe("where a trip's people are, on the trip's page", () => {
  const seen = (who: Person): Row => ({
    trip_id: TRIP, user_id: PEOPLE[who], presence_state: "here", visibility: "crew", source: "self_reported", confidence: 0.9,
    observed_at: inHours(-0.1), expires_at: inHours(1), freshness: "live", expired: false, observed_seconds_ago: 360,
  });
  const board = async (who: Person) => {
    const r = await call(who, "GET", `/trips/${TRIP}/presence`);
    assert.ok([200, 403].includes(r.status), JSON.stringify(r.body));
    return r;
  };
  const shown = (r: Row, who: Person) => r.status === 200 && r.body.presence.some((p: Row) => p.userId === PEOPLE[who]);

  it("what somebody reported, for each of the two", async () => {
    w.tables.trip_presence_current = (["organizer", "author", "onTrip", "onlyTheRecord"] as Person[]).map(seen);
    await betweenTwo(async (viewer, target) => shown(await board(viewer), target));
  });

  it("the list of who has not reported anything, for each of the two", async () => {
    w.tables.trip_presence_current = [];
    await betweenTwo(async (viewer, target) => {
      const r = await board(viewer);
      return r.status === 200 && r.body.noPresence.includes(PEOPLE[target]);
    });
  });

  it("with only the record somebody still reads what they reported themselves, and nothing else", async () => {
    w.tables.trip_presence_current = (["organizer", "author", "onTrip", "onlyTheRecord"] as Person[]).map(seen);
    const r = await board("onlyTheRecord");
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.presence.map((p: Row) => p.userId), [PEOPLE.onlyTheRecord]);
    assert.deepEqual(r.body.noPresence, []);
    assert.equal((await board("stranger")).status, 403, "a stranger is still refused");
  });
});

describe("the group call of a trip", () => {
  const ROOM = id(800);
  const room = (over: Row = {}): Row => ({
    id: ROOM, call_type: "group_voice", context_type: "trip_crew", context_id: TRIP, thread_id: null, room_name: "room-1", status: "active", started_by: PEOPLE.author,
    started_at: inHours(-0.1), connected_at: inHours(-0.1), ended_at: null, end_reason: null, created_at: inHours(-0.1), updated_at: inHours(-0.1), ...over,
  });
  const inCall = (who: Person): Row => ({ id: id(810 + Object.keys(PEOPLE).indexOf(who)), call_id: ROOM, user_id: PEOPLE[who], role: "speaker", status: "joined", joined_at: inHours(-0.1), left_at: null, join_id: null, created_at: inHours(-0.1) });
  let thrownOut: string[] = [];
  const rooms = {
    endRoom: async () => {}, listParticipantIds: async () => Object.values(PEOPLE) as string[],
    removeParticipant: async (_room: string, who: string) => { thrownOut.push(who); },
  };
  beforeEach(() => {
    thrownOut = [];
    // The seat itself is one database function; the question here is who gets as far as asking for it.
    _setTestCallDeps({ makeStore: (sc) => ({ ...makeCallStore(sc), admitGroup: async () => "joined" as const }), roomAdmin: () => rooms as any, mintToken: async () => "token", livekitUrl: () => "wss://calls.example.test" });
    w.tables.call_sessions = [room()];
    w.tables.call_participants = [inCall("author")];
  });
  after(() => _setTestCallDeps(null));

  it("whether one runs, and how many are in it", () => forTheCrew(async (who) => okOr(await call(who, "GET", `/calls/group/trip_crew/${TRIP}`), [403])));

  it("joining it", () => forTheCrew(async (who) => okOr(await call(who, "POST", `/calls/${ROOM}/join`, {}), [403])));

  it("starting one", () => forTheCrew(async (who) => {
    Object.assign(w.tables, { call_sessions: [], call_participants: [] });
    return okOr(await call(who, "POST", "/calls", { contextType: "trip_crew", callType: "group_voice", contextId: TRIP }), [403]);
  }));

  it("who is rung", () => forTheCrew(async (who) => (await getCrewMemberIds(w.client, TRIP)).includes(PEOPLE[who])));

  it("somebody who is in it while their place becomes only a record is taken out, and nobody else", async () => {
    w.tables.call_participants = [inCall("author"), inCall("onTrip"), inCall("onlyTheRecord"), inCall("organizer")];
    await sweepOpenSessions(makeCallStore(w.client), rooms as any, Date.now());
    assert.deepEqual(thrownOut, [PEOPLE.onlyTheRecord]);
    thrownOut = [];
    w.tables.trip_members!.find((r) => r.user_id === PEOPLE.onlyTheRecord)!.permissions = {};
    await sweepOpenSessions(makeCallStore(w.client), rooms as any, Date.now());
    assert.deepEqual(thrownOut, [], "control: a full place");
  });
});

describe("who is free, on the trip's page", () => {
  beforeEach(() => {
    w.tables.quick_availability_status = Object.values(PEOPLE).map((user_id) => ({ user_id, status: "free_now", expires_at: inHours(3) }));
    w.tables.user_availability = Object.values(PEOPLE).map((user_id) => ({ user_id, weekly_days: { mon: ["evening"] }, open_to_meet: true }));
  });
  const list = (who: Person) => call(who, "GET", `/trips/${TRIP}/availability`);

  it("for each of the two", () => betweenTwo(async (viewer, target) => {
    const r = await list(viewer);
    assert.ok([200, 403].includes(r.status), JSON.stringify(r.body));
    return r.status === 200 && r.body.members.some((m: Row) => m.userId === PEOPLE[target] && m.quickStatus?.status === "free_now");
  }));

  it("with only the record the answer is an empty list, so the app leaves the section out and shows no error", async () => {
    const r = await list("onlyTheRecord");
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { members: [], tripId: TRIP, bestDays: [] });
    assert.equal((await list("stranger")).status, 403, "a stranger is still refused");
  });

  it("the nudge to say when one is free", async () => {
    const nudged = async (who: Person) => {
      Object.assign(w.tables, { availability_nudges: [], notifications: [] });
      await sendAvailabilityNudges(TRIP, PEOPLE.author, ["2099-01-01"], { warn() {}, error() {}, info() {} });
      return [...w.tables.availability_nudges!, ...w.tables.notifications!].some((n) => [n.recipient_id, n.user_id].includes(PEOPLE[who]));
    };
    await forTheCrew(nudged);
  });
});
