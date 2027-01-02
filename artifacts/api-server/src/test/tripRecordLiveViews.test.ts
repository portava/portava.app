/**
 * Somebody who was given back only the record of an ended trip is in none of the
 * trip's live views: its crew call, its circle, the availability of its crew and
 * a Locate My Friends group made from it.
 *
 * After a successful appeal about a trip that has ended, a place comes back as
 * `trip_members.status = 'accepted'` with `permissions.access =
 * 'retained_record_only'`. These views counted such a place as a full one, and
 * some of them counted the organizer once more through `trips.owner_id`.
 *
 * Every door is asked by the organizer, by somebody who left, by the restored
 * person, by the restored person with a full place, by the organizer with only a
 * record, and by one of the crew while the places cannot be read. The answer
 * with a full place is what every door gave before the repair, so a door that
 * forgets the rule fails here. Where two people are needed, both sides are asked.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/tripRecordLiveViews.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";
import express from "express";
import { _setTestClient, _clearTestClient } from "../lib/http.js";
import { _markPostgrestBackedForTest } from "../lib/supabase.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { globalErrorHandler } from "../lib/errorEnvelope.js";
import { RETAINED_RECORD_ONLY_MESSAGE } from "../lib/tripTrustGate.js";
import { subscribe } from "../lib/telegraphEvents.js";
import { makeCallStore } from "../lib/calls/callStoreAdapter.js";
import { reconcileWebhookEvent, sweepOpenSessions } from "../lib/calls/callReconciler.js";
import { canBeSeenByViewersBatch, canViewCirclePresence, canViewCirclePresenceBatch, CURRENT_CONSENT_VERSION } from "../lib/circleAccessGuard.js";
import { GATE_SENDER_BLOCKED, gateRefusesNow } from "../lib/pushRetrySafety.js";
import { CREW_LIVE_SHARE_PURPOSE } from "../lib/locationSharePurpose.js";
import { telegraphGetParticipantAvailability } from "../compass/TelegraphConversationTools.js";
import { toolGetCrewState } from "../compass/CompassTools.js";
import { readCrewPresenceForPulse } from "../domain/trips/projections/TripPulseCrewPresence.js";
import { readCrewSummary } from "../domain/trips/projections/TripTodayProjection.js";
import { endStrandedShares } from "../domain/trips/services/TripCrewSharingStanding.js";
import { buildTripHealthProjection } from "../domain/trips/projections/TripHealthProjection.js";
import { loadImpactState } from "../domain/trips/services/TripImpactState.js";
import { readTripLifecycleFacts } from "../routes/trips-expansion.js";
import { mapSession } from "../services/safeReturn/SafeReturnService.js";
import { notifyHost, notifyTripCrew, safeReturnAlertWithoutPlace } from "../services/safeReturn/SafeReturnNotificationService.js";
import { openPointsToldTo } from "../domain/trips/services/TripOpenMeetingPoints.js";
import { runTripCloseout } from "../domain/trips/services/TripCloseoutService.js";
import { ownedFilesWorld, type OwnedFilesWorld } from "./helpers/ownedFilesWorld.js";

type Row = Record<string, any>;
type Answer = { status: number; body: any };

const person = (n: number) => `ab000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
const PEOPLE = { organizer: person(1), crew: person(2), restored: person(3), left: person(4) } as const;
type Person = keyof typeof PEOPLE;
const EVERYONE = Object.keys(PEOPLE) as Person[];

const TRIP = "ab000000-0000-4000-b000-000000000001";
const id = (n: number) => `ab000000-0000-4000-c000-${String(n).padStart(12, "0")}`;
const CALL = id(1), ROOM = "room-1", THREAD = id(2), GROUP = id(3);
const DOWN = { code: "57014", message: "canceling statement due to statement timeout" };
const inHours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();
const day = (n: number) => inHours(24 * n).slice(0, 10);

let w: OwnedFilesWorld;
let server: http.Server;
let base = "";

const seatOf = (who: Person): Row => w.tables.trip_members!.find((m) => m.user_id === PEOPLE[who])!;
const RECORD = { access: "retained_record_only", restored_by_appeal: "appeal-1" };
const onlyTheRecord = (who: Person = "restored") => { seatOf(who).permissions = { ...RECORD }; };
/** The place this person would have if they had never been removed. */
const fullPlace = (who: Person = "restored") => { seatOf(who).permissions = {}; };

const session = (over: Row = {}): Row => ({
  id: CALL, call_type: "group_voice", context_type: "trip_crew", context_id: TRIP, thread_id: null, room_name: ROOM,
  started_by: PEOPLE.crew, status: "active", started_at: inHours(-0.2), connected_at: inHours(-0.2), ended_at: null, ...over,
});
const inTheCall = (who: Person, role = "participant"): Row => ({
  id: id(100 + EVERYONE.indexOf(who)), call_id: CALL, user_id: PEOPLE[who], role, status: "joined", invited_at: null, joined_at: inHours(-0.1),
  left_at: null, hand_raised_at: null, join_id: null, join_id_required: false,
});

const everybodyFree = (): Row[] => EVERYONE.map((who) => ({ trip_id: TRIP, user_id: PEOPLE[who], open_days: { [day(2)]: ["morning"] } }));

/** The database functions of 4339 (a group call) and 4362 (a notice), as far as these tests need them. */
function databaseFunctions(name: string, a: any): { data: unknown; error: null } | null {
  if (name === "notification_insert_unless_duplicate") {
    const row = { id: randomUUID(), created_at: inHours(0), read_at: null, dismissed_at: null, ...a.p_row };
    w.tables.notifications!.push(row);
    return { data: { outcome: "created", row }, error: null };
  }
  const seats = (w.tables.call_participants ??= []);
  if (name === "admit_group_call") {
    const seat = seats.find((p) => p.call_id === a.p_call && p.user_id === a.p_user);
    const now = { status: "joined", role: a.p_role, join_id: a.p_join, join_id_required: a.p_versioned, joined_at: inHours(0), left_at: null };
    if (seat) Object.assign(seat, now); else seats.push({ call_id: a.p_call, user_id: a.p_user, ...now });
    return { data: "joined", error: null };
  }
  if (name === "end_empty_group_call") {
    if (seats.some((p) => p.call_id === a.p_call && p.status === "joined")) return { data: false, error: null };
    Object.assign(w.tables.call_sessions!.find((s) => s.id === a.p_call)!, { status: "ended", ended_at: a.p_ended });
    return { data: true, error: null };
  }
  return null;
}

beforeEach(() => {
  _resetRateLimit();
  w = ownedFilesWorld();
  _markPostgrestBackedForTest(w.client);
  const rpc = w.client.rpc.bind(w.client);
  (w.client as any).rpc = (name: string, args: any) => {
    const answered = databaseFunctions(name, args);
    return answered ? Promise.resolve(answered) : rpc(name as never, args);
  };
  for (const who of EVERYONE) w.tokens[who] = PEOPLE[who];
  const each = (row: (userId: string, who: Person, n: number) => Row) => EVERYONE.map((who, n) => row(PEOPLE[who], who, n));
  w.tables.feature_flags = ["find_your_circle_enabled", "locate_friends_enabled", "open_to_plans_windows_enabled"].map((flag) => ({ flag, enabled: true }));
  w.tables.profiles = each((userId, who) => ({
    id: userId, account_status: "active", role: "user", is_private: false, handle: who, username: who, name: who, display_name: who,
    avatar_url: null, user_account_states: [], created_at: "2026-01-01T00:00:00Z", expo_push_token: null,
  }));
  // The trip has ended; its record stays. The dates are ahead so that the lists that only look forward have something to show.
  w.tables.trips = [{ id: TRIP, owner_id: PEOPLE.organizer, status: "completed", title: "Lisbon", destination_city: "Lisbon", start_date: day(1), end_date: day(5), timezone: null, visibility: "private" }];
  const seat = (who: Person, role: string, status: string): Row => ({ trip_id: TRIP, user_id: PEOPLE[who], role, status, permissions: {} });
  w.tables.trip_members = [seat("organizer", "owner", "accepted"), seat("crew", "member", "accepted"), seat("restored", "member", "accepted"), seat("left", "member", "left")];
  onlyTheRecord();

  w.tables.call_sessions = [];
  w.tables.call_participants = [];
  w.tables.notifications = [];
  w.tables.messages = [];

  w.tables.message_threads = [{ id: THREAD, thread_type: "trip", trip_id: TRIP, circle_owner_id: null, title: "Lisbon", archived_at: null, is_e2ee: false }];
  w.tables.message_thread_members = each((userId) => ({ thread_id: THREAD, user_id: userId, left_at: null, role: "member" }));

  w.tables.circle_visibility_settings = each((userId) => ({
    user_id: userId, global_enabled: true, visibility_mode: "status_only", trip_sharing_default: "status_only", event_sharing_default: "status_only",
    is_paused: false, consent_version: CURRENT_CONSENT_VERSION, consented_at: inHours(-100),
  }));
  w.tables.circle_context_settings = [];
  w.tables.circle_presence = each((userId, who, n) => ({
    id: id(200 + n), user_id: userId, context_type: "trip", context_id: TRIP, status: "active", status_label: `${who} is near`, approximate_label: null,
    venue_label: null, checked_in: false, last_seen_at: inHours(-0.1), expires_at: null, stale_after_secs: 14_400, is_stale: false, needs_help: false, updated_at: inHours(-0.1),
  }));
  w.tables.circle_meeting_points = [{ id: id(210), context_type: "trip", context_id: TRIP, host_user_id: PEOPLE.organizer, venue_label: "By the fountain", approximate_label: null, description: null, is_active: true, created_at: inHours(-1), updated_at: inHours(-1) }];
  w.tables.circle_checkins = [];

  // Everybody is free on the same day, and says so now.
  w.tables.trip_availability = everybodyFree();
  w.tables.user_availability = each((userId) => ({ user_id: userId, weekly_days: {}, open_to_meet: true }));
  w.tables.quick_availability_status = each((userId) => ({ user_id: userId, status: "free_now", expires_at: inHours(3) }));
  w.tables.availability_windows = each((userId, _who, n) => ({
    id: id(220 + n), user_id: userId, type: "free", start_at: inHours(-1), end_at: inHours(3), trip_id: null, open_to_plans: true, intents: ["food"],
    group_preference: null, max_travel_minutes: null, visibility: "crew", source: "explicit", social_availability: "open", expires_at: inHours(3),
    created_at: inHours(-1), updated_at: inHours(-1), confidence: null,
  }));
  w.tables.availability_nudges = [];

  w.tables.locate_friends_sessions = [];
  w.tables.locate_friends_members = [];
  w.tables.locate_friends_positions = [];
  _setTestClient(w.client, true);
});

/** The room at the media provider: who is connected, and who was taken out. */
const room = { present: new Set<string>(), takenOut: [] as string[] };
const roomAdmin = {
  endRoom: async () => { room.present.clear(); },
  listParticipantIds: async () => [...room.present],
  removeParticipant: async (_room: string, userId: string) => { room.present.delete(userId); room.takenOut.push(userId); },
};

before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { info() {}, debug() {}, warn() {}, error() {} }; next(); });
  // The trip routers stand first, as in routes/index.ts: they bring the guard that refuses a record's writes on the trip.
  for (const name of ["routes/trips", "routes/trips-expansion", "server/trips/readRoutes/tripMapProjection", "server/trips/readRoutes/tripProjections", "routes/tripMeetingCheckpoints", "routes/tripOffline", "routes/telegraphSharedContext", "routes/availability", "routes/geofence", "routes/tripCrewLocation", "routes/circle", "routes/calls", "routes/locateFriends"]) {
    app.use("/api", (await import(`../${name}.js`)).default);
  }
  app.use(globalErrorHandler);
  const { _setTestCallDeps } = await import("../routes/calls.js");
  _setTestCallDeps({ roomAdmin: () => roomAdmin as any, mintToken: async (o) => `token-for-${o.userId}`, livekitUrl: () => "wss://calls.invalid" });
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((done) => server.once("listening", () => done()));
  base = `http://127.0.0.1:${(server.address() as any).port}/api`;
});
after(async () => {
  (await import("../routes/calls.js"))._setTestCallDeps(null);
  server.closeAllConnections(); server.close(); _clearTestClient();
});

async function call(who: Person, method: string, path: string, body?: unknown): Promise<Answer> {
  const r = await fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${who}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const get = (who: Person, path: string) => call(who, "GET", path);
const said = (label: string, r: Answer) => `${label}: ${r.status} ${JSON.stringify(r.body)?.slice(0, 200)}`;
/** The notices go out after the answer. */
const settled = () => new Promise<void>((done) => setTimeout(done, 60));

/**
 * What each of them gets from one door: the crew in; somebody who left, a restored record, and an organizer with only a
 * record out; and nobody in while the places cannot be read.
 */
async function onlyForWhoIsOnTheTripNow(label: string, opens: (who: Person) => Promise<boolean>, { unread = true } = {}): Promise<void> {
  assert.equal(await opens("organizer"), true, `${label}: the organizer`);
  assert.equal(await opens("crew"), true, `${label}: one of the crew`);
  assert.equal(await opens("left"), false, `${label}: somebody who left`);
  onlyTheRecord();
  assert.equal(await opens("restored"), false, `${label}: only a restored record`);
  fullPlace();
  assert.equal(await opens("restored"), true, `${label}: control, the same person with a full place`);
  onlyTheRecord();
  onlyTheRecord("organizer");
  assert.equal(await opens("organizer"), false, `${label}: an organizer with only a record does not come back in through owning the trip`);
  fullPlace("organizer");
  if (!unread) return;
  w.readErrors.trip_members = DOWN;
  assert.equal(await opens("crew"), false, `${label}: nobody while the places cannot be read`);
  delete w.readErrors.trip_members;
}
const rowsOf = (table: string, who: Person, match: Row = {}): Row[] =>
  (w.tables[table] ?? []).filter((r) => r.user_id === PEOPLE[who] && Object.entries(match).every(([k, v]) => r[k] === v));
const names = (ids: readonly string[]): string[] => ids.map((userId) => EVERYONE.find((who) => PEOPLE[who] === userId) ?? userId).sort();

describe("the crew call of a trip", () => {
  const openCall = (...people: Person[]) => {
    w.tables.call_sessions = [session()];
    w.tables.call_participants = people.map((who) => inTheCall(who));
  };

  it("is seen, joined and started by who is on the trip now", async () => {
    await onlyForWhoIsOnTheTripNow("the room that is open", async (who) => {
      openCall("crew");
      const r = await get(who, `/calls/group/trip_crew/${TRIP}`);
      assert.equal(r.status === 200, r.body?.session?.id === CALL, said(who, r));
      return r.status === 200;
    });
    await onlyForWhoIsOnTheTripNow("joining", async (who) => {
      openCall();
      const r = await call(who, "POST", `/calls/${CALL}/join`, { joinVersion: 1 });
      const inside = rowsOf("call_participants", who, { status: "joined" }).length === 1;
      assert.equal(inside, r.status === 200, said(who, r));
      assert.equal(Boolean(r.body?.token), inside, "the token is the way into the room");
      return inside;
    });
    await onlyForWhoIsOnTheTripNow("starting", async (who) => {
      w.tables.call_sessions = []; w.tables.call_participants = [];
      const r = await call(who, "POST", "/calls", { contextType: "trip_crew", callType: "group_voice", contextId: TRIP });
      const started = w.tables.call_sessions!.some((s) => s.started_by === PEOPLE[who] && s.status === "active");
      assert.equal(started, r.status === 201, said(who, r));
      await settled();
      return started;
    });
  });

  it("shows who is in it, and is ended for everybody, only with a current place", async () => {
    await onlyForWhoIsOnTheTripNow("the call they are in", async (who) => {
      openCall(who);
      return (await get(who, "/calls/active")).body.session?.id === CALL;
    });
    await onlyForWhoIsOnTheTripNow("who is in the call", async (who) => {
      openCall(who, who === "crew" ? "organizer" : "crew");
      const r = await get(who, `/calls/${CALL}`);
      assert.equal(r.status === 200, r.body?.participants?.length === 2, said(who, r));
      return r.status === 200;
    });
    await onlyForWhoIsOnTheTripNow("ending it for everybody", async (who) => {
      openCall(who, who === "crew" ? "organizer" : "crew");
      await call(who, "POST", `/calls/${CALL}/end`);
      return w.tables.call_sessions![0]!.status === "ended";
    });
  });

  it("is announced to who is on the trip now: at once, and as a notice", async () => {
    const heard: Array<[string, string]> = [];
    const stop = EVERYONE.map((who) => subscribe(PEOPLE[who], (e) => heard.push([who, e.type])));
    try {
      const announce = async (who: Person) => {
        w.tables.call_sessions = []; w.tables.call_participants = []; w.tables.notifications = []; heard.length = 0;
        const starter: Person = who === "crew" ? "organizer" : "crew";
        const r = await call(starter, "POST", "/calls", { contextType: "trip_crew", callType: "group_voice", contextId: TRIP });
        await settled();
        return { r, starter };
      };
      await onlyForWhoIsOnTheTripNow("the call began", async (who) => {
        await announce(who);
        const now = heard.some(([to, type]) => to === who && type === "call.group_started");
        assert.equal(rowsOf("notifications", who, { event_type: "call.crew_started" }).length, now ? 1 : 0, `${who}: the notice goes to the same people`);
        return now;
      });
      await onlyForWhoIsOnTheTripNow("the call is over", async (who) => {
        const { r, starter } = await announce(who);
        if (r.status !== 201) return false;
        heard.length = 0;
        assert.equal((await call(starter, "POST", `/calls/${r.body.session.id}/leave`, { joinId: r.body.joinId })).status, 200);
        await settled();
        return heard.some(([to, type]) => to === who && type === "call.group_ended");
      });
    } finally { for (const s of stop) s(); }
  });

  it("keeps nobody connected whose place is only a record, whatever token they still hold", async () => {
    const store = makeCallStore(w.client);
    const connects = async (who: Person) => {
      openCall(...EVERYONE); room.present = new Set([PEOPLE[who]]); room.takenOut = [];
      await reconcileWebhookEvent(store, roomAdmin as any, { event: "participant_joined", room: { name: ROOM }, participant: { identity: PEOPLE[who] } }, inHours(0));
      return room.present.has(PEOPLE[who]);
    };
    await onlyForWhoIsOnTheTripNow("connecting", connects, { unread: false });
    const swept = async (who: Person) => {
      openCall(...EVERYONE); room.present = new Set(EVERYONE.map((p) => PEOPLE[p])); room.takenOut = [];
      await sweepOpenSessions(store, roomAdmin as any, Date.now());
      return room.present.has(PEOPLE[who]);
    };
    await onlyForWhoIsOnTheTripNow("staying connected", swept, { unread: false });
    // Unread is not "not on the trip": the signal is asked for again, and nobody is cut off.
    w.readErrors.trip_members = DOWN;
    await assert.rejects(connects("crew"), { status: 503 });
    assert.equal(await swept("crew"), true);
    assert.deepEqual(room.takenOut, []);
  });

  it("can always be left", async () => {
    openCall("restored", "crew");
    const r = await call("restored", "POST", `/calls/${CALL}/leave`, {});
    assert.equal(r.status, 200, said("leaving", r));
    assert.deepEqual(w.tables.call_participants!.map((p) => [names([p.user_id])[0], p.status]), [["restored", "left"], ["crew", "joined"]]);
    assert.equal(w.tables.call_sessions![0]!.status, "active", "the others keep talking");
  });
});

describe("the circle of a trip", () => {
  const CIRCLE = `/circle/contexts/trip/${TRIP}`;
  const seenBy = async (viewer: Person) => {
    const r = await get(viewer, `${CIRCLE}/members`);
    return r.status === 200 ? names(r.body.members.map((m: Row) => m.userId)) : [];
  };
  const other = (who: Person): Person => (who === "crew" ? "organizer" : "crew");

  it("opens for who is on the trip now", async () => {
    const reads: Array<[string, string]> = [["who is there", "members"], ["who sees me", "who-can-see-me"], ["the meeting point", "meeting-point"]];
    for (const [label, path] of reads) await onlyForWhoIsOnTheTripNow(label, async (who) => {
      const r = await get(who, `${CIRCLE}/${path}`);
      if (r.status === 200) assert.ok(JSON.stringify(r.body).includes(path === "meeting-point" ? "By the fountain" : PEOPLE[other(who)]), said(label, r));
      return r.status === 200;
    });
    await onlyForWhoIsOnTheTripNow("am I in it", async (who) => (await get(who, `${CIRCLE}/is-member`)).body.isMember === true);
    await onlyForWhoIsOnTheTripNow("the cards about it", async (who) => (await get(who, "/circle/compass-suggestions")).body.cards.some((c: Row) => c.contextId === TRIP));
  });

  it("the other side: shows who is on the trip now, and says that they are the ones who see you", async () => {
    await onlyForWhoIsOnTheTripNow("being in the list", async (who) => (await seenBy(other(who))).includes(who));
    await onlyForWhoIsOnTheTripNow("being named as somebody who sees them", async (who) => {
      const r = await get(other(who), `${CIRCLE}/who-can-see-me`);
      return r.status === 200 && names(r.body.members.map((m: Row) => m.userId)).includes(who);
    });
    await onlyForWhoIsOnTheTripNow("beside their name in the trip's chat", async (who) => {
      const r = await get(other(who), `/threads/${THREAD}/conversation-header`);
      assert.equal(r.status, 200, said("the chat's header", r));
      return r.body.participants.find((p: Row) => p.userId === PEOPLE[who]).safePresence !== null;
    });
  });

  it("the guard answers the same for one person and for many, on both sides", async () => {
    const sc = w.client;
    await onlyForWhoIsOnTheTripNow("sees somebody", async (who) => {
      const o = PEOPLE[other(who)], me = PEOPLE[who];
      const answers = [
        await canViewCirclePresence(sc, me, o, "trip", TRIP),
        (await canViewCirclePresenceBatch(sc, me, [o], "trip", TRIP)).get(o)!,
        (await canBeSeenByViewersBatch(sc, o, [me], "trip", TRIP)).get(me)!,
      ];
      assert.equal(new Set(answers.map((a) => a.allowed)).size, 1, `${who}: ${JSON.stringify(answers)}`);
      if (!answers[0]!.allowed) assert.deepEqual(answers.map((a) => a.reason), Array(3).fill(w.readErrors.trip_members ? "unavailable" : "viewer_not_member"));
      return answers[0]!.allowed;
    });
    await onlyForWhoIsOnTheTripNow("is seen by somebody", async (who) => {
      const o = PEOPLE[other(who)], me = PEOPLE[who];
      const answers = [
        await canViewCirclePresence(sc, o, me, "trip", TRIP),
        (await canViewCirclePresenceBatch(sc, o, [me], "trip", TRIP)).get(me)!,
        (await canBeSeenByViewersBatch(sc, me, [o], "trip", TRIP)).get(o)!,
      ];
      assert.equal(new Set(answers.map((a) => a.allowed)).size, 1, `${who}: ${JSON.stringify(answers)}`);
      if (!answers[0]!.allowed) assert.deepEqual(answers.map((a) => a.reason), Array(3).fill(w.readErrors.trip_members ? "unavailable" : "target_not_member"));
      return answers[0]!.allowed;
    });
  });

  it("stays closed to a record when the organizer has deleted the account", async () => {
    w.tables.trips![0]!.owner_id = null;
    assert.deepEqual(await seenBy("crew"), ["organizer"], "only who is on the trip now is in the list");
    assert.equal((await get("restored", `${CIRCLE}/members`)).status, 403);
    fullPlace();
    assert.deepEqual(await seenBy("crew"), ["organizer", "restored"]);
    assert.deepEqual(await seenBy("restored"), ["crew", "organizer"]);
  });

  it("takes a status and a check-in from who is on the trip now", async () => {
    await onlyForWhoIsOnTheTripNow("a status", async (who) => {
      rowsOf("circle_presence", who)[0]!.status_label = "before";
      const r = await call(who, "POST", `${CIRCLE}/presence`, { status: "active", statusLabel: "At the harbour" });
      const stored = rowsOf("circle_presence", who)[0]!.status_label === "At the harbour";
      assert.equal(stored, r.status === 200, said(who, r));
      await settled();
      return stored;
    });
    await onlyForWhoIsOnTheTripNow("a check-in", async (who) => {
      w.tables.circle_checkins = [];
      const r = await call(who, "POST", `${CIRCLE}/check-in`, { checkinType: "arrived" });
      const stored = rowsOf("circle_checkins", who).length === 1;
      assert.equal(stored, r.status === 201, said(who, r));
      await settled();
      return stored;
    });
  });

  it("tells who is on the trip now, also when a push is tried again later, and only about them", async () => {
    await onlyForWhoIsOnTheTripNow("hearing of a check-in", async (who) => {
      w.tables.notifications = [];
      await call(other(who), "POST", `${CIRCLE}/check-in`, { checkinType: "arrived" });
      await settled();
      return rowsOf("notifications", who, { event_type: "circle.checkin" }).length === 1;
    });
    await onlyForWhoIsOnTheTripNow("the others hearing that they paused", async (who) => {
      w.tables.notifications = [];
      const r = await call(who, "POST", "/circle/pause-all");
      assert.equal(r.status, 200, said("pausing is always possible", r));
      assert.equal(rowsOf("circle_visibility_settings", who)[0]!.is_paused, true);
      await settled();
      for (const s of w.tables.circle_visibility_settings!) s.is_paused = false;
      return rowsOf("notifications", other(who), { event_type: "circle.sharing_paused" }).length === 1;
    });
    const retry = (who: Person) => gateRefusesNow(w.client, PEOPLE[who], {
      event_type: "circle.checkin", category: "trips", actor_id: PEOPLE[other(who)], metadata: { context_type: "trip", context_id: TRIP },
    } as any, { title: "Lisbon", body: "arrived", data: {} });
    for (const who of ["restored", "organizer"] as const) {
      onlyTheRecord(who);
      assert.equal(await retry(who), GATE_SENDER_BLOCKED, `${who}: a late push does not go to a record`);
      fullPlace(who);
      assert.notEqual(await retry(who), GATE_SENDER_BLOCKED, `${who}: control, with a full place`);
    }
    w.readErrors.trip_members = DOWN;
    await assert.rejects(retry("crew"), /could not be read/);
  });

  it("gets its meeting point from an organizer who is on the trip now; taking it away stays possible", async () => {
    const points = () => w.tables.circle_meeting_points!.filter((p) => p.is_active).map((p) => p.venue_label);
    for (const [method, body] of [["POST", { venueLabel: "At the station" }], ["PATCH", { venueLabel: "At the station" }]] as const) {
      w.tables.circle_meeting_points = w.tables.circle_meeting_points!.slice(0, 1);
      Object.assign(w.tables.circle_meeting_points![0]!, { is_active: true, venue_label: "By the fountain" });
      onlyTheRecord("organizer");
      const refused = await call("organizer", method, `${CIRCLE}/meeting-point`, body);
      assert.equal(refused.status, 403, said(method, refused));
      assert.deepEqual(refused.body, { error: "trip_record_read_only", message: RETAINED_RECORD_ONLY_MESSAGE });
      assert.deepEqual(points(), ["By the fountain"], "nothing was stored");
      fullPlace("organizer");
      w.readErrors.trip_members = DOWN;
      const unread = await call("organizer", method, `${CIRCLE}/meeting-point`, body);
      assert.equal(unread.status, 503, said(method, unread));
      assert.deepEqual(points(), ["By the fountain"]);
      delete w.readErrors.trip_members;
      const stored = await call("organizer", method, `${CIRCLE}/meeting-point`, body);
      assert.ok(stored.status < 300, said("control", stored));
      assert.deepEqual(points(), ["At the station"]);
      await settled();
    }
    onlyTheRecord("organizer");
    assert.equal((await call("organizer", "DELETE", `${CIRCLE}/meeting-point`)).status, 200);
    assert.deepEqual(points(), []);
  });

  it("their own switches and the call for help work with only a record", async () => {
    const own = await get("restored", `${CIRCLE}/my-presence`);
    assert.equal(own.status, 200, said("their own row", own));
    const off = await call("restored", "PATCH", `${CIRCLE}/settings`, { enabled: false });
    assert.equal(off.status, 200, said("switching it off", off));
    assert.equal(rowsOf("circle_context_settings", "restored")[0]!.enabled, false);
    assert.equal((await call("restored", "POST", `${CIRCLE}/pause`, {})).status, 200);
    assert.equal(rowsOf("circle_context_settings", "restored")[0]!.paused, true);
    const help = await call("restored", "POST", `${CIRCLE}/need-help`, {});
    assert.equal(help.status, 200, said("asking for help", help));
    assert.equal(rowsOf("circle_presence", "restored")[0]!.needs_help, true);
    await settled();
    assert.equal(rowsOf("notifications", "organizer").length, 1, "the organizer is told");
  });
});

describe("the availability of a trip's crew", () => {
  const AVAILABILITY = `/trips/${TRIP}/availability`;
  const other = (who: Person): Person => (who === "crew" ? "organizer" : "crew");

  it("opens for who is on the trip now, and lists them", async () => {
    await onlyForWhoIsOnTheTripNow("the list", async (who) => {
      const r = await get(who, AVAILABILITY);
      // Somebody with only the record may open the trip's page. An empty list leaves the section out there; a refusal would say that it could not be loaded.
      if (who !== "left" && !w.readErrors.trip_members) assert.equal(r.status, 200, said(who, r));
      if (r.status === 200) assert.equal(r.body.bestDays.length > 0, r.body.members.length > 0, said(who, r));
      return r.status === 200 && r.body.members.length > 0;
    });
    await onlyForWhoIsOnTheTripNow("being in the list", async (who) => {
      const r = await get(other(who), AVAILABILITY);
      const listed = r.status === 200 && names(r.body.members.map((m: Row) => m.userId)).includes(who);
      // The best days count the same people.
      if (r.status === 200) assert.equal(r.body.bestDays[0]?.count ?? 1, r.body.members.length, said("best days", r));
      return listed;
    });
  });

  it("a nudge goes to who is on the trip now", async () => {
    await onlyForWhoIsOnTheTripNow("a nudge", async (who) => {
      w.tables.availability_nudges = []; w.tables.trip_availability = everybodyFree();
      await call(other(who), "PATCH", AVAILABILITY, { openDays: { [day(3)]: ["evening"] } });
      await settled();
      return w.tables.availability_nudges!.some((n) => n.recipient_id === PEOPLE[who]);
    });
  });

  it("somebody with only a record enters no days", async () => {
    const before = structuredClone(rowsOf("trip_availability", "restored"));
    const r = await call("restored", "PATCH", AVAILABILITY, { openDays: { [day(3)]: ["evening"] } });
    assert.equal(r.status, 403, said("entering days", r));
    assert.equal(r.body.error, "trip_record_read_only");
    assert.deepEqual(rowsOf("trip_availability", "restored"), before);
    assert.deepEqual(w.tables.availability_nudges, []);
  });

  it("is the same in the trip's chat: what we could do together, the header, and what the assistant answers", async () => {
    const together = async (viewer: Person) => {
      const r = await get(viewer, `/threads/${THREAD}/discover-together`);
      if (viewer === "left" || (viewer !== "organizer" && w.readErrors.trip_members)) {
        assert.deepEqual([r.status, r.body.inputs], [viewer === "left" ? 403 : 503, undefined]);
        return { entitled: false, availableParticipantIds: [] };
      }
      assert.equal(r.status, 200, said("discover together", r));
      return r.body.inputs.availability as { entitled: boolean; availableParticipantIds: string[] };
    };
    await onlyForWhoIsOnTheTripNow("who is free, asked by them", async (who) => {
      const a = await together(who);
      assert.equal(a.availableParticipantIds.length > 0, a.entitled);
      return a.entitled;
    });
    await onlyForWhoIsOnTheTripNow("being one of those who are free", async (who) => names((await together(other(who))).availableParticipantIds).includes(who));

    const windowOf = async (viewer: Person, owner: Person) => {
      const r = await get(viewer, `/threads/${THREAD}/conversation-header`);
      if (viewer === "left" || (viewer !== "organizer" && w.readErrors.trip_members)) {
        assert.deepEqual([r.status, r.body.participants], [viewer === "left" ? 403 : 503, undefined]);
        return false;
      }
      assert.equal(r.status, 200, said("the chat's header", r));
      return r.body.participants.find((p: Row) => p.userId === PEOPLE[owner]).availability.state !== null;
    };
    await onlyForWhoIsOnTheTripNow("a window for the crew, read by them in the header", (who) => windowOf(who, other(who)));
    await onlyForWhoIsOnTheTripNow("their own window for the crew, read by somebody else", (who) => windowOf(other(who), who));

    const answered = async (viewer: Person, owner: Person) => {
      const r = await telegraphGetParticipantAvailability(w.client, PEOPLE[viewer], { conversationId: THREAD }) as Row;
      return (r.availability ?? []).some((a: Row) => a.userId === PEOPLE[owner]);
    };
    await onlyForWhoIsOnTheTripNow("the same window, asked of the assistant", (who) => answered(who, other(who)));
    await onlyForWhoIsOnTheTripNow("their own window, asked of the assistant by somebody else", (who) => answered(other(who), who));

    // What anybody may see stays, for a record too, and in both directions.
    for (const row of w.tables.availability_windows!) row.visibility = "public";
    for (const [viewer, owner] of [["restored", "crew"], ["crew", "restored"]] as const) {
      assert.equal(await windowOf(viewer, owner), true, `a public window of ${owner} in the header`);
      assert.equal(await answered(viewer, owner), true, `a public window of ${owner}, asked of the assistant`);
    }
  });
});

describe("a Locate My Friends group made from a trip", () => {
  const ask = { groupScopeKind: "trip", groupScopeId: TRIP, ttlMinutes: 60, ceiling: "venue" };
  const here = () => ({ rung: "manual_checkpoint", precision: "venue", checkpointLabel: "By the fountain", observedAt: Date.now() });
  const openGroup = (...people: Person[]) => {
    w.tables.circle_presence = []; // what the circle knows about them would stand in for the place they sent
    w.tables.locate_friends_sessions = [{ id: GROUP, group_scope_kind: "trip", group_scope_id: TRIP, created_by: PEOPLE.crew, started_at: inHours(-0.5), expires_at: inHours(1), ended_at: null, ceiling: "venue", label: null }];
    w.tables.locate_friends_members = people.map((who) => ({ session_id: GROUP, user_id: PEOPLE[who], opted_in_at: inHours(-0.5), consent_source: "group_join", left_at: null }));
    w.tables.locate_friends_positions = people.map((who) => ({
      session_id: GROUP, user_id: PEOPLE[who], rung: "manual_checkpoint", precision: "venue", lat: null, lng: null, proximity_bucket: null,
      checkpoint_label: `${who} is here`, observed_at: inHours(-0.01), expires_at: inHours(0.5), written_at: inHours(-0.01),
    }));
  };
  const other = (who: Person): Person => (who === "crew" ? "organizer" : "crew");

  it("is started and joined by who is on the trip now", async () => {
    await onlyForWhoIsOnTheTripNow("starting one", async (who) => {
      openGroup(); w.tables.locate_friends_sessions = [];
      const r = await call(who, "POST", "/locate-friends/sessions", ask);
      const stored = w.tables.locate_friends_sessions!.length === 1 && rowsOf("locate_friends_members", who).length === 1;
      assert.equal(stored, r.status === 200, said(who, r));
      return stored;
    });
    await onlyForWhoIsOnTheTripNow("joining one", async (who) => {
      openGroup(other(who));
      const r = await call(who, "POST", "/locate-friends/sessions", ask);
      const stored = rowsOf("locate_friends_members", who).length === 1;
      assert.equal(stored, r.status === 200, said(who, r));
      return stored;
    });
  });

  it("shows places to, and of, who is on the trip now", async () => {
    await onlyForWhoIsOnTheTripNow("seeing where the others are", async (who) => {
      openGroup(who, other(who));
      const r = await get(who, `/locate-friends/sessions/${GROUP}`);
      const seen = r.body.members.find((m: Row) => m.memberId === PEOPLE[other(who)])?.checkpointLabel;
      assert.equal(seen === `${other(who)} is here`, r.body.status === "ok", said(who, r));
      return r.body.status === "ok";
    });
    await onlyForWhoIsOnTheTripNow("being shown", async (who) => {
      openGroup(who, other(who));
      const r = await get(other(who), `/locate-friends/sessions/${GROUP}`);
      return JSON.stringify(r.body).includes(`${who} is here`);
    });
    await onlyForWhoIsOnTheTripNow("sending a place", async (who) => {
      openGroup(who); w.tables.locate_friends_positions = [];
      const r = await call(who, "POST", `/locate-friends/sessions/${GROUP}/position`, here());
      const stored = rowsOf("locate_friends_positions", who).length === 1;
      assert.equal(stored, r.status === 200, said(who, r));
      return stored;
    });
  });

  it("is still not for somebody who only watches the trip", async () => {
    openGroup();
    seatOf("crew").role = "viewer";
    assert.equal((await call("crew", "POST", "/locate-friends/sessions", ask)).status, 403);
    assert.deepEqual(w.tables.locate_friends_members, []);
    seatOf("crew").role = "co_host";
    assert.equal((await call("crew", "POST", "/locate-friends/sessions", ask)).status, 200, "control");
  });

  it("nobody while the trip itself cannot be read and there is no place to go by", async () => {
    w.tables.trip_members = w.tables.trip_members!.filter((m) => m.user_id !== PEOPLE.organizer);
    openGroup();
    assert.equal((await call("organizer", "POST", "/locate-friends/sessions", ask)).status, 200, "an organizer without a row of their own");
    openGroup();
    w.readErrors.trips = DOWN;
    assert.equal((await call("organizer", "POST", "/locate-friends/sessions", ask)).status, 403);
    assert.deepEqual(w.tables.locate_friends_members, []);
  });

  it("can always be left, and the place goes with it", async () => {
    openGroup("restored", "crew");
    const r = await call("restored", "DELETE", `/locate-friends/sessions/${GROUP}/membership`);
    assert.equal(r.status, 200, said("leaving", r));
    assert.notEqual(rowsOf("locate_friends_members", "restored")[0]!.left_at, null);
    assert.deepEqual(names(w.tables.locate_friends_positions!.map((p) => p.user_id)), ["crew"]);
  });
});

/** A record is one of a trip that is over. While the trip goes on again, its holder reads the trip as any visitor does. */
const endedByHand = () => { w.tables.trips![0]!.status = "completed"; };

describe("the crew map of a trip, its live shares and who has arrived", () => {
  const other = (who: Person): Person => (who === "crew" ? "organizer" : "crew");
  const SHARE = (n: number) => id(300 + n);
  /** The trip was opened again, or ended by hand while its days still run: then positions are there to be seen. */
  beforeEach(() => {
    Object.assign(w.tables.trips![0]!, { status: "active", start_date: day(-1), end_date: day(2) });
    w.tables.feature_flags!.push(...["trip_crew_map_enabled", "trip_crew_live_share_enabled", "trip_crew_ghost_mode_enabled", "plan_geofence_enabled"].map((flag) => ({ flag, enabled: true })));
    w.tables.trip_crew_location_preferences = EVERYONE.map((who) => ({
      trip_id: TRIP, user_id: PEOPLE[who], default_visibility: "city_only", ghost_mode_enabled: false, share_arrival_status: true, share_safe_return_status: true, updated_at: inHours(-5),
    }));
    w.tables.user_location_state = EVERYONE.map((who) => ({
      user_id: PEOPLE[who], city: `where ${who} is`, district: null, country: "Portugal", lat: 38.7, lng: -9.1, updated_at: inHours(-0.02), last_known_at: inHours(-0.02), source: "gps", accuracy_meters: 20,
    }));
    w.tables.location_preferences = []; w.tables.user_privacy_settings = []; w.tables.trip_crew_location_events = [];
    w.tables.safe_return_sessions = []; w.tables.plan_checkins = [];
    everybodyShares();
  });
  /** Everybody shares with everybody. */
  function everybodyShares() {
    w.tables.trip_crew_location_sessions = EVERYONE.map((who, n) => ({
      id: SHARE(n), trip_id: TRIP, user_id: PEOPLE[who], visibility_level: "nearby", status: "active", started_at: inHours(-0.5), stopped_at: null, created_at: inHours(-0.5),
      expires_at: inHours(1), allowed_member_ids: EVERYONE.filter((o) => o !== who).map((o) => PEOPLE[o]), purpose: CREW_LIVE_SHARE_PURPOSE, subgroup_id: null,
    }));
  }
  const shareOf = (who: Person): Row => w.tables.trip_crew_location_sessions!.find((r) => r.user_id === PEOPLE[who])!;

  it("the map opens for who is on the trip now, wherever it is read", async () => {
    for (const [label, path] of [["the crew map", "crew/map"], ["the crew of the trip's own page", "crew"]] as const) {
      await onlyForWhoIsOnTheTripNow(label, async (who) => {
        const r = await get(who, `/trips/${TRIP}/${path}`);
        const card = r.body?.members?.find((m: Row) => m.userId === PEOPLE[other(who)]);
        if (r.status === 403 && path === "crew/map") assert.match(r.body.message, who === "left" ? /^Only trip members/ : /^You have the record of this trip/, "the app shows this sentence");
        assert.equal(r.status === 200, card?.liveShareActive === true && card.areaLabel !== null, said(`${label}, ${who}`, r));
        return r.status === 200;
      });
      await onlyForWhoIsOnTheTripNow(`${label}: being on it`, async (who) => {
        const r = await get(other(who), `/trips/${TRIP}/${path}`);
        return r.status === 200 && names(r.body.members.map((m: Row) => m.userId)).includes(who);
      });
    }
  });

  it("somebody who only watches the trip is not on the map, and a record of such a place shows none of it", async () => {
    seatOf("crew").role = "viewer";
    const r = await get("organizer", `/trips/${TRIP}/crew/map`);
    assert.deepEqual([r.status, r.body.members], [200, []], said("the map", r));
    seatOf("restored").role = "viewer";
    assert.equal((await get("restored", `/trips/${TRIP}/map`)).status, 403, "the trip goes on again");
    endedByHand();
    const reading = async () => (await get("restored", `/trips/${TRIP}/map`)).body.crewPresenceReading as string;
    assert.match(await reading(), /^not shown/);
    fullPlace();
    assert.match(await reading(), /1 crew member\(s\) read/, "control, with a full place");
  });

  it("the same map in the trip's map, in the Pulse, in today's numbers and from the assistant", async () => {
    endedByHand();
    await onlyForWhoIsOnTheTripNow("the crew in the trip's map", async (who) => {
      const r = await get(who, `/trips/${TRIP}/map`);
      if (who !== "left" && !w.readErrors.trip_members) assert.equal(r.status, 200, said("the map itself is the trip's record", r));
      return /[1-9]\d* crew member\(s\) read/.test(r.body?.crewPresenceReading ?? "");
    });
    w.tables.trips![0]!.status = "active";
    await onlyForWhoIsOnTheTripNow("the crew in the Pulse", async (who) => {
      if (who === "left") return false; // the Pulse asks for a place on the trip before it looks at the crew
      return /area only/.test((await readCrewPresenceForPulse(w.client, TRIP, PEOPLE[who], Date.now())).source.detail ?? "");
    });
    await onlyForWhoIsOnTheTripNow("who shares, in today's numbers", async (who) => {
      if (who === "left") return false;
      return ((await readCrewSummary(w.client, TRIP, PEOPLE[who], w.tables.trip_members!, Date.now())).liveSharing ?? 0) > 0;
    });
    for (const args of [{ tripId: TRIP }, {}]) await onlyForWhoIsOnTheTripNow(`the crew, asked of the assistant (${JSON.stringify(args)})`, async (who) => {
      const r = await toolGetCrewState(w.client, PEOPLE[who], args).catch((e: Error & { status?: number }) => { assert.equal(e.status, 503); return { crew: null }; }) as Row;
      return (r.crew?.members ?? []).some((m: Row) => m.userId === PEOPLE[other(who)]);
    });
  });

  it("a record is told that the crew is not shown, and never that nobody shares", async () => {
    endedByHand();
    const [today, pulse, assistant] = [
      await readCrewSummary(w.client, TRIP, PEOPLE.restored, w.tables.trip_members!, Date.now()),
      await readCrewPresenceForPulse(w.client, TRIP, PEOPLE.restored, Date.now()),
      await toolGetCrewState(w.client, PEOPLE.restored, { tripId: TRIP }) as Row,
    ];
    assert.deepEqual([today.liveSharing, today.safeReturnActive, today.withLocation], [null, null, null], "not read, not zero");
    assert.match(today.detail ?? "", /who is on the trip now/);
    assert.match(pulse.source.detail ?? "", /only the record/);
    assert.notEqual(pulse.viewerPoint, null, "their own position is theirs");
    assert.equal(assistant.crew, null);
    assert.match(assistant.info, /only the record/);
  });

  it("the live shares are listed for, and of, who is on the trip now", async () => {
    const listed = async (viewer: Person) => {
      const r = await get(viewer, `/trips/${TRIP}/crew/live-shares`);
      return r.status === 200 ? names(r.body.liveShares.map((s: Row) => s.userId)) : [];
    };
    await onlyForWhoIsOnTheTripNow("the list", async (who) => (await listed(who)).includes(other(who)));
    await onlyForWhoIsOnTheTripNow("being in the list", async (who) => (await listed(other(who))).includes(who));
  });

  it("nobody can be chosen for a share whose place is only a record", async () => {
    await onlyForWhoIsOnTheTripNow("a share for them", async (who) => {
      w.tables.trip_crew_location_sessions = [];
      const starter = other(who);
      const r = await call(starter, "POST", `/trips/${TRIP}/crew/live-share/start`, { duration: "30m", allowedMemberIds: [PEOPLE[who]] });
      const stored = w.tables.trip_crew_location_sessions!.some((s) => s.user_id === PEOPLE[starter] && s.status === "active" && s.allowed_member_ids.includes(PEOPLE[who]));
      assert.equal(stored, r.status === 201, said(`${who}`, r));
      if (!stored && !w.readErrors.trip_members) assert.equal(r.status, 400, said("refused as somebody who is not on the trip", r));
      return stored;
    });
    // Between the first look and the switching-on somebody's place became a record.
    w.tables.trip_crew_location_sessions = []; fullPlace();
    w.beforeWrite = (table) => { if (table === "trip_crew_location_sessions") onlyTheRecord(); };
    const r = await call("crew", "POST", `/trips/${TRIP}/crew/live-share/start`, { duration: "30m", allowedMemberIds: [PEOPLE.restored, PEOPLE.organizer] });
    w.beforeWrite = () => {};
    assert.equal(r.status, 201, said("the share for who is left", r));
    assert.deepEqual(names(shareOf("crew").allowed_member_ids), ["organizer"]);
  });

  it("the sweep ends the shares of a record, and takes it off the others", async () => {
    await onlyForWhoIsOnTheTripNow("sharing on", async (who) => {
      everybodyShares();
      await endStrandedShares(w.client);
      const runs = shareOf(who).status === "active";
      assert.equal(shareOf(other(who)).allowed_member_ids.includes(PEOPLE[who]), runs, `${who}: the others' shares name the same people`);
      return runs;
    }, { unread: false });
    everybodyShares();
    w.readErrors.trip_members = DOWN;
    await endStrandedShares(w.client);
    assert.ok(w.tables.trip_crew_location_sessions!.every((s) => s.status === "active"), "unread ends nothing");
  });

  it("with only a record: hiding, stopping and seeing one's own choices work; showing more does not", async () => {
    for (const who of ["restored", "organizer"] as const) {
      onlyTheRecord(who);
      const own = await get(who, `/trips/${TRIP}/crew/live-shares`);
      assert.equal(own.status, 403, said("the list", own));
      assert.equal(own.body.ownShare?.sessionId, shareOf(who).id, "their own share is named, so that they can stop it");
      const prefs = await get(who, `/trips/${TRIP}/crew/location-preferences`);
      assert.equal(prefs.status, 200, said("their own choices", prefs));
      assert.equal(prefs.body.defaultVisibility, "city_only");
      const start = await call(who, "POST", `/trips/${TRIP}/crew/live-share/start`, { duration: "30m", allowedMemberIds: [PEOPLE.crew] });
      assert.deepEqual([start.status, start.body.error], [403, "trip_record_read_only"]);
      const more = await call(who, "PUT", `/trips/${TRIP}/crew/location-preferences`, { defaultVisibility: "nearby" });
      assert.deepEqual([more.status, more.body.error], [403, "trip_record_read_only"]);
      const stop = await call(who, "POST", `/trips/${TRIP}/crew/live-share/stop`);
      assert.equal(stop.status, 200, said("stopping", stop));
      assert.equal(shareOf(who).status, "stopped");
      const noted = () => w.tables.trip_crew_location_events!.filter((e) => e.user_id === PEOPLE[who] && e.event_type === "live_share_stopped").length;
      assert.equal(noted(), 1);
      assert.equal((await call(who, "POST", `/trips/${TRIP}/crew/live-share/stop`)).status, 200);
      assert.equal(noted(), 1, "a second stop has nothing to end, and no start of theirs can be on its way");
      const hide = await call(who, "POST", `/trips/${TRIP}/crew/ghost-mode/enable`);
      assert.equal(hide.status, 200, said("hiding", hide));
      const row = w.tables.trip_crew_location_preferences!.find((p) => p.user_id === PEOPLE[who])!;
      assert.deepEqual([row.ghost_mode_enabled, row.default_visibility], [true, "city_only"]);
      fullPlace(who);
    }
    onlyTheRecord();
  });

  it("hiding does not wait for the places to be read", async () => {
    w.readErrors.trip_members = DOWN;
    const hide = await call("organizer", "POST", `/trips/${TRIP}/crew/ghost-mode/enable`);
    assert.equal(hide.status, 200, said("hiding", hide));
    assert.equal(w.tables.trip_crew_location_preferences!.find((p) => p.user_id === PEOPLE.organizer)!.ghost_mode_enabled, true);
  });

  it("who has arrived is shown to the organizer on the trip now, about who is on it now", async () => {
    const POINT = id(320), ATTENDANCE = `/trips/${TRIP}/geofence/attendance`;
    w.tables.plan_geofences = [{ id: POINT, trip_id: TRIP, lat: 38.7, lng: -9.1, check_in_radius_m: 150, check_in_window_start: null, check_in_window_end: null, host_enabled: true, location_name: "The pier" }];
    w.tables.plan_checkins = (["crew", "restored", "left"] as const).map((who) => ({ geofence_id: POINT, trip_id: TRIP, user_id: PEOPLE[who], status: "arrived", checked_in_at: inHours(-1), updated_at: inHours(-1) }));
    const attendance = async () => {
      const r = await get("organizer", ATTENDANCE);
      if (r.status === 200) assert.equal(r.body.totals.accepted, r.body.attendees.length);
      return { status: r.status, who: r.status === 200 ? names(r.body.attendees.map((a: Row) => a.userId)) : [] };
    };
    assert.deepEqual(await attendance(), { status: 200, who: ["crew"] });
    fullPlace();
    assert.deepEqual(await attendance(), { status: 200, who: ["crew", "restored"] }, "control, with a full place");
    onlyTheRecord();
    assert.equal((await get("crew", ATTENDANCE)).status, 403, "only the organizer, as before");
    onlyTheRecord("organizer");
    assert.deepEqual(await attendance(), { status: 403, who: [] }, "an organizer with only a record");
    fullPlace("organizer");
    w.readErrors.trip_members = DOWN;
    assert.deepEqual(await attendance(), { status: 503, who: [] });
  });

  it("the meeting place itself stays readable: it is part of the trip's record", async () => {
    w.tables.plan_geofences = [{ id: id(320), trip_id: TRIP, lat: 38.7, lng: -9.1, check_in_radius_m: 150, exact_visibility: "exact_after_acceptance", host_enabled: true, location_name: "The pier" }];
    w.tables.plan_checkins = [];
    const again = await get("restored", `/trips/${TRIP}/geofence`);
    assert.deepEqual([again.status, JSON.stringify(again.body).includes("The pier")], [404, false], said("a trip that was opened again: its record is no place on it", again));
    Object.assign(w.tables.trips![0]!, { status: "completed", start_date: day(-9), end_date: day(-3) });
    const r = await get("restored", `/trips/${TRIP}/geofence`);
    assert.equal(r.status, 200, said("the meeting place", r));
    assert.equal(r.body.geofence.locationLabel, "The pier");
    const checkIn = await call("restored", "POST", `/trips/${TRIP}/geofence/check-in`, { lat: 38.7, lng: -9.1 });
    assert.deepEqual([checkIn.status, checkIn.body.error], [403, "trip_record_read_only"]);
    assert.deepEqual(w.tables.plan_checkins, []);
  });
});

describe("a Safe Return on the trip", () => {
  const other = (who: Person): Person => (who === "crew" ? "organizer" : "crew");
  const PIER = id(420);
  beforeEach(() => {
    Object.assign(w.tables.trips![0]!, { status: "active", start_date: day(-1), end_date: day(2), version: 3 });
    w.tables.feature_flags!.push({ flag: "trip_operational_projections_enabled", enabled: true });
    w.tables.trip_crew_location_preferences = []; w.tables.location_preferences = []; w.tables.user_privacy_settings = [];
    w.tables.trip_plan_items = [{ id: PIER, trip_id: TRIP, title: "The pier", category: "activity", status: "confirmed", day_date: day(0), starts_at: inHours(-2), ends_at: inHours(3), lat: 38.7, lng: -9.1, location_name: "The pier", location_is_private: false, creator_id: PEOPLE.organizer, removed_at: null, plan_scope: null, privacy_scope: "crew", source_type: null, source_id: null }];
    w.tables.safe_return_events = [];
  });
  type State = "on the way" | "needs help";
  /** Everybody named is on the way home, or missed the time they gave; each of them lets the crew know. */
  const out = (state: State, ...people: Person[]) => {
    w.tables.safe_return_sessions = people.map((who) => ({
      id: id(430 + EVERYONE.indexOf(who)), user_id: PEOPLE[who], trip_id: TRIP, plan_item_id: PIER, subgroup_id: null, status: state === "on the way" ? "active" : "missed", escalation_level: state === "on the way" ? 0 : 3,
      timer_start_at: inHours(-2), timer_end_at: inHours(state === "on the way" ? 1 : -0.5), notify_trip_crew_enabled: true, closed_at: null, updated_at: inHours(-0.1), created_at: inHours(-2), last_prompt_at: null,
    }));
  };
  const safety = async (viewer: Person) => {
    const r = await get(viewer, `/trips/${TRIP}/safety`);
    return { status: r.status, body: r.body, who: r.status === 200 ? names(r.body.members.map((m: Row) => m.userId)) : [] };
  };

  it("who is on the way home is told to, and of, who is on the trip now", async () => {
    await onlyForWhoIsOnTheTripNow("reading of the others", async (who) => { out("on the way", other(who)); return (await safety(who)).who.includes(other(who)); });
    await onlyForWhoIsOnTheTripNow("being read of", async (who) => { out("on the way", who); return (await safety(other(who))).who.includes(who); });
    await onlyForWhoIsOnTheTripNow("reading that somebody else needs help", async (who) => { out("needs help", other(who)); return (await safety(who)).who.includes(other(who)); });
  });

  it("with only a record: their own is there, nothing is said of the others, not even a number, and the page says so", async () => {
    assert.equal((await safety("restored")).status, 403, "the trip goes on again");
    endedByHand();
    for (const who of ["restored", "organizer"] as const) {
      onlyTheRecord(who);
      out("on the way", ...EVERYONE);
      for (const s of w.tables.safe_return_sessions!) if (s.user_id !== PEOPLE[who]) s.notify_trip_crew_enabled = s.user_id === PEOPLE.crew; // one of the others does not share it either
      const r = await safety(who);
      assert.equal(r.status, 200, "the page stays open for their own");
      assert.deepEqual([r.who, r.body.withheld, r.body.needsHelpCount], [[who], 0, 0]);
      assert.match(r.body.reading, /does not mean that nobody is/);
      fullPlace(who);
    }
    onlyTheRecord();
  });

  it("the call for help of somebody with only a record still reaches the crew, on the page and as an alert", async () => {
    for (const who of ["restored", "organizer"] as const) {
      onlyTheRecord(who);
      out("needs help", who);
      const r = await safety("crew");
      assert.deepEqual([r.who, r.body.needsHelpCount], [[who], 1], `${who}: on the page`);
      w.tables.notifications = [];
      const outcome = await notifyTripCrew(w.client, mapSession(w.tables.safe_return_sessions![0]));
      assert.ok(outcome.delivered > 0, JSON.stringify(outcome));
      assert.equal(rowsOf("notifications", "crew", { event_type: "safe_return.trusted_circle_alert" }).length, 1, `${who}: the alert`);
      fullPlace(who);
    }
    onlyTheRecord();
    out("needs help", "left");
    assert.deepEqual((await safety("crew")).who, [], "somebody who left is not on this page, as before");
  });

  it("the same on the trip's map, in its health, in what a change would touch, and in how the trip is doing", async () => {
    const point = async (viewer: Person, owner: Person) => {
      const r = await get(viewer, `/trips/${TRIP}/map`);
      return (r.body?.safetyPoints?.items ?? []).some((p: Row) => p.kind === "safe_return" && p.id === id(430 + EVERYONE.indexOf(owner)));
    };
    await onlyForWhoIsOnTheTripNow("the points on the map", async (who) => { out("on the way", other(who)); return point(who, other(who)); });
    await onlyForWhoIsOnTheTripNow("being a point on the map", async (who) => { out("on the way", who); return point(other(who), who); });

    const inHealth = async (viewer: Person, owner: Person) => {
      const built = await buildTripHealthProjection(w.client, TRIP, PEOPLE[viewer]);
      if (!built.ok) { assert.equal(built.reason, "TRIP_PROJECTION_UNAVAILABLE", built.message); return false; }
      return JSON.stringify(built.projection.reasons).includes(PEOPLE[owner]);
    };
    await onlyForWhoIsOnTheTripNow("who needs help, in the trip's health", async (who) => { if (who === "left") return false; out("needs help", other(who)); return inHealth(who, other(who)); });

    const touched = async (viewer: Person, owner: Person) => {
      const loaded = await loadImpactState(w.client, TRIP, { viewerId: PEOPLE[viewer] });
      assert.ok(loaded.ok);
      return !loaded.unread.includes("trip_members") && loaded.state.safeReturnActiveFor.includes(PEOPLE[owner]);
    };
    await onlyForWhoIsOnTheTripNow("who a change would touch on the way home", async (who) => { if (who === "left") return false; out("on the way", other(who)); return touched(who, other(who)); });

    const disrupted = async (viewer: Person) => (await readTripLifecycleFacts(w.client, TRIP, PEOPLE[viewer], new Date(), PEOPLE.organizer)).activeDisruptions;
    await onlyForWhoIsOnTheTripNow("that something is wrong", async (who) => { if (who === "left") return false; out("needs help", other(who)); return (await disrupted(who)) === 1; });
    w.readErrors.trip_members = DOWN;
    out("needs help", "organizer");
    assert.equal(await disrupted("crew"), null, "not known, and not zero");
  });

  it("their own, and their call for help, count there too", async () => {
    endedByHand();
    out("needs help", "restored");
    const health = async (viewer: Person) => {
      const built = await buildTripHealthProjection(w.client, TRIP, PEOPLE[viewer]);
      assert.ok(built.ok, JSON.stringify(built));
      return JSON.stringify(built.projection.reasons).includes(PEOPLE.restored);
    };
    assert.deepEqual([await health("restored"), await health("crew")], [true, true]);
    const own = await get("restored", `/trips/${TRIP}/map`);
    out("on the way", "restored");
    const map = await get("restored", `/trips/${TRIP}/map`);
    assert.equal(own.status, 200);
    assert.ok(map.body.safetyPoints.items.some((p: Row) => p.kind === "safe_return" && p.meta.own === true), "their own point on the map");
    assert.equal((await readTripLifecycleFacts(w.client, TRIP, PEOPLE.restored, new Date(), PEOPLE.organizer)).activeDisruptions, 0);
    out("needs help", "restored");
    assert.equal((await readTripLifecycleFacts(w.client, TRIP, PEOPLE.restored, new Date(), PEOPLE.organizer)).activeDisruptions, 1);
  });
});

describe("the meeting points, the closing and the missed check-in of a trip", () => {
  const other = (who: Person): Person => (who === "crew" ? "organizer" : "crew");
  const POINT = id(440), SHARE = id(450), SUBGROUP = id(460), SESSION = id(470);
  const SECRET = process.env.TRIP_OFFLINE_BUNDLE_SECRET;
  before(() => { process.env.TRIP_OFFLINE_BUNDLE_SECRET = "a secret of at least thirty-two characters"; });
  after(() => { if (SECRET === undefined) delete process.env.TRIP_OFFLINE_BUNDLE_SECRET; else process.env.TRIP_OFFLINE_BUNDLE_SECRET = SECRET; });
  beforeEach(() => {
    Object.assign(w.tables.trips![0]!, { status: "active", start_date: day(-1), end_date: day(2), version: 3 });
    w.tables.feature_flags!.push({ flag: "trip_operational_projections_enabled", enabled: true });
    w.tables.trip_crew_location_preferences = []; w.tables.location_preferences = []; w.tables.user_privacy_settings = [];
    w.tables.trip_plan_items = []; w.tables.safe_return_events = []; w.tables.safe_return_contacts = []; w.tables.user_blocks = [];
  });

  /** One meeting point: who is expected there, and what each of them has said. */
  const point = (arrivals: Partial<Record<Person, string>>, over: Row = {}) => {
    w.tables.trip_meeting_checkpoints = [{
      id: POINT, trip_id: TRIP, subgroup_id: null, created_by: PEOPLE.organizer, label: "The fountain", lat: 38.7, lng: -9.1, place_id: null, meet_at: inHours(0.5),
      purpose: "regroup", status: "open", explanation: { unplaced: [{ userId: PEOPLE.crew, reason: "no shared position" }] }, created_at: inHours(-1), closed_at: null, ...over,
    }];
    w.tables.trip_meeting_checkpoint_participants = Object.entries(arrivals).map(([who, state]) => ({
      checkpoint_id: POINT, user_id: PEOPLE[who as Person], arrival_state: state, arrived_at: state === "arrived" ? inHours(-0.1) : null, updated_at: inHours(-0.1),
    }));
  };
  const points = (viewer: Person, query = "") => get(viewer, `/trips/${TRIP}/meeting-checkpoints${query}`);
  const onMap = async (viewer: Person) => ((await get(viewer, `/trips/${TRIP}/map`)).body?.meetupPoints?.items ?? []).filter((p: Row) => p.id === POINT);
  const inBundle = async (viewer: Person) => {
    const r = await get(viewer, `/trips/${TRIP}/offline-bundle`);
    assert.ok([200, 403, 503].includes(r.status), said(viewer, r));
    return r.status === 200 ? (r.body.bundle.contents.meetingPoints as Row[]) : [];
  };
  const regroupIn = async (viewer: Person): Promise<Row | undefined> => {
    const built = await buildTripHealthProjection(w.client, TRIP, PEOPLE[viewer]);
    if (!built.ok) { assert.equal(built.reason, "TRIP_PROJECTION_UNAVAILABLE", built.message); return undefined; }
    return built.projection.reasons.find((reason) => reason.code === "REGROUP_OPEN");
  };

  it("where the crew is about to meet, and who is on the way there, is told to who is on the trip now", async () => {
    const without = (who: Person) => point({ [other(who)]: "en_route" });
    await onlyForWhoIsOnTheTripNow("the list", async (who) => { without(who); const r = await points(who); if (r.status !== 200) return false; assert.deepEqual(names(r.body.checkpoints.flatMap((c: Row) => c.participants.map((p: Row) => p.userId))), r.body.checkpoints.length === 1 ? [other(who)] : [], who); return r.body.checkpoints.length === 1; });
    await onlyForWhoIsOnTheTripNow("the trip's map", async (who) => { without(who); return (await onMap(who)).length === 1; });
    await onlyForWhoIsOnTheTripNow("the bundle for reading without a connection", async (who) => { without(who); return (await inBundle(who)).length === 1; });
    await onlyForWhoIsOnTheTripNow("the trip's health", async (who) => { if (who === "left") return false; without(who); return Boolean(await regroupIn(who)); });
    without("crew");
    w.readErrors.trip_members = DOWN;
    assert.equal(await openPointsToldTo(w.client, TRIP, PEOPLE.crew, [POINT]), null, "not known who is on the trip: no point is told");
  });

  it("with only a record: the point where they are expected, with their own arrival and nothing of the others", async () => {
    endedByHand();
    for (const who of ["restored", "organizer"] as const) {
      onlyTheRecord(who);
      point({ organizer: "late", crew: "en_route", restored: "late" });
      const r = await points(who);
      assert.equal(r.status, 200, said(who, r));
      const [told] = r.body.checkpoints;
      assert.deepEqual([names(told.participants.map((p: Row) => p.userId)), told.participants[0].arrivalState, told.pendingCount, told.arrivedCount], [[who], "late", 1, 0]);
      assert.deepEqual([told.label, told.explanation], ["The fountain", null]);
      assert.equal(JSON.stringify([r.body, await onMap(who), await inBundle(who)]).includes(PEOPLE.crew), false, "not a word of the others");
      assert.deepEqual([(await onMap(who)).length, (await inBundle(who)).map((p) => p.myArrivalState)], [1, ["late"]]);
      assert.deepEqual((await regroupIn(who))?.subjectIds, [PEOPLE[who]]);
      const today = await get(who, `/trips/${TRIP}/today`);
      assert.equal(today.status, 200, said(who, today));
      assert.equal(JSON.stringify(today.body.health ?? today.body).includes(PEOPLE.crew), false, "nor in today");
      w.readErrors.trip_meeting_checkpoint_participants = DOWN;
      assert.equal(await openPointsToldTo(w.client, TRIP, PEOPLE[who], [POINT]), null, "not known whether they are expected");
      delete w.readErrors.trip_meeting_checkpoint_participants;
      fullPlace(who);
    }
  });

  it("a point that was met stays in the record, with everybody who came", async () => {
    endedByHand();
    point({ organizer: "arrived", crew: "arrived" }, { status: "met", closed_at: inHours(-0.1) });
    const r = await points("restored", "?status=all");
    assert.deepEqual(names(r.body.checkpoints[0].participants.map((p: Row) => p.userId)), ["crew", "organizer"]);
    assert.ok(r.body.checkpoints[0].explanation);
  });

  it("the crew waits for nobody who has only a record, and hears of them once they say something", async () => {
    for (const who of ["restored", "organizer"] as const) {
      onlyTheRecord(who);
      point({ crew: "arrived", [who]: "pending" });
      let told = (await points("crew")).body.checkpoints[0];
      assert.deepEqual([names(told.participants.map((p: Row) => p.userId)), told.pendingCount, told.arrivedCount], [["crew"], 0, 1], who);
      assert.equal(await regroupIn("crew"), undefined, "nobody is waited for");
      point({ crew: "arrived", [who]: "en_route" });
      told = (await points("crew")).body.checkpoints[0];
      assert.deepEqual([names(told.participants.map((p: Row) => p.userId)), told.pendingCount], [["crew", who].sort(), 1], who);
      assert.ok((await regroupIn("crew"))!.subjectIds.includes(PEOPLE[who]));
      fullPlace(who);
    }
    point({ crew: "arrived", restored: "pending" });
    assert.equal((await points("crew")).body.checkpoints[0].pendingCount, 1, "control: with a full place they are waited for");
  });

  it("the closing of the trip says that somebody shares their location now to who is on the trip now, and ends it whoever closes", async () => {
    const sharing = () => { w.tables.trip_crew_location_sessions = [{ id: SHARE, trip_id: TRIP, user_id: PEOPLE.crew, visibility_level: "nearby", status: "active", started_at: inHours(-0.5), stopped_at: null, created_at: inHours(-0.5), expires_at: inHours(1), allowed_member_ids: Object.values(PEOPLE), purpose: CREW_LIVE_SHARE_PURPOSE, subgroup_id: null }]; };
    const step = (body: any) => (body?.steps ?? []).find((s: Row) => s.step === "stop_temporary_presence");
    await onlyForWhoIsOnTheTripNow("the page", async (who) => { sharing(); const r = await get(who, `/trips/${TRIP}/closeout`); return step(r.body?.closeout ?? r.body)?.ids?.includes(SHARE) === true; });
    endedByHand();
    const r = await get("restored", `/trips/${TRIP}/closeout`);
    assert.equal(r.status, 200, "the rest of the page stays");
    assert.equal(JSON.stringify(r.body).includes(SHARE), false);
    const kept = step(r.body?.closeout ?? r.body);
    assert.deepEqual([kept.status, /^not told/.test(kept.detail)], ["deferred", true], "it does not say that nobody shares");

    w.readErrors.trip_members = DOWN;
    const unread = await runTripCloseout(w.client, TRIP, { dryRun: true, viewerUserId: PEOPLE.crew });
    assert.deepEqual([step(unread).status, unread.unread.includes("trip_members")], ["deferred", true]);
    delete w.readErrors.trip_members;

    onlyTheRecord("organizer");
    await runTripCloseout(w.client, TRIP, { actorUserId: PEOPLE.organizer, viewerUserId: PEOPLE.organizer });
    assert.equal(w.tables.trip_crew_location_sessions![0]!.status, "stopped", "ending a share is never withheld");
  });

  /** Somebody missed the time they gave. */
  const missed = (who: Person, over: Row = {}) => {
    w.tables.notifications = [];
    w.tables.user_location_state = EVERYONE.map((p) => ({ user_id: PEOPLE[p], city: "Porto", country: "Portugal" }));
    const row = {
      id: SESSION, user_id: PEOPLE[who], trip_id: TRIP, plan_item_id: null, subgroup_id: null, status: "missed", escalation_level: 3, timer_start_at: inHours(-2), timer_end_at: inHours(-0.5),
      notify_trip_crew_enabled: true, notify_host_enabled: true, trusted_circle_enabled: false, closed_at: null, updated_at: inHours(-0.1), created_at: inHours(-2), last_prompt_at: null, ...over,
    };
    w.tables.safe_return_sessions = [row];
    return mapSession(row);
  };
  const alertOf = (who: Person): string | null => {
    const got = rowsOf("notifications", who, { event_type: "safe_return.trusted_circle_alert" });
    assert.ok(got.length <= 1, "told once");
    return got[0] ? String(got[0].body) : null;
  };

  it("the alert of a missed check-in goes to the crew that is on the trip now, with the place", async () => {
    const told = (over: Row) => async (who: Person) => {
      await notifyTripCrew(w.client, missed(other(who), over));
      const said = alertOf(who);
      if (said !== null) assert.match(said, /Porto/);
      return said !== null;
    };
    await onlyForWhoIsOnTheTripNow("the whole crew", told({}));
    w.tables.trip_subgroups = [{ id: SUBGROUP, trip_id: TRIP, state: "active" }];
    w.tables.trip_subgroup_members = EVERYONE.map((who) => ({ subgroup_id: SUBGROUP, user_id: PEOPLE[who], left_at: who === "left" ? inHours(-5) : null }));
    await onlyForWhoIsOnTheTripNow("a smaller group of it", told({ subgroup_id: SUBGROUP }), { unread: false });

    // Who has only a record cannot be read: the call for help still goes out, to everybody it would have reached, and names no place.
    w.readErrors.trip_members = DOWN;
    const outcome = await notifyTripCrew(w.client, missed("organizer", { subgroup_id: SUBGROUP }));
    assert.equal(outcome.delivered, 2, JSON.stringify(outcome));
    for (const who of ["crew", "restored"] as const) { assert.match(alertOf(who)!, /an unknown area/); assert.doesNotMatch(alertOf(who)!, /Porto/); }
  });

  it("every role on the trip is told that somebody did not check in, and is told of, with the place", async () => {
    const seat = w.tables.trip_members!.find((m) => m.user_id === PEOPLE.crew)!;
    const keepsPlace = async (who: Person) => (await safeReturnAlertWithoutPlace(w.client, SESSION, PEOPLE[who])) === null;
    for (const role of ["member", "co_host", "viewer"]) {
      seat.role = role;
      const outcome = await notifyTripCrew(w.client, missed("organizer"));
      assert.equal(outcome.delivered, 1, `${role}: is told, ${JSON.stringify(outcome)}`);
      assert.match(alertOf("crew")!, /Porto/, `${role}: with the place`);
      assert.equal(await keepsPlace("crew"), true, `${role}: also when the alert is sent again later`);
      await notifyTripCrew(w.client, missed("crew"));
      assert.match(alertOf("organizer")!, /Porto/, `${role}: the crew is told where they were last`);
      await notifyHost(w.client, missed("crew"));
      assert.match(alertOf("organizer")!, /Porto/, `${role}: and so is the host`);
      assert.equal(await keepsPlace("organizer"), true, `${role}: also when that alert is sent again later`);
    }
    seat.role = "invited"; // stored as accepted
    assert.equal((await notifyTripCrew(w.client, missed("organizer"))).attempted, 0, "an unanswered invitation is no place on the trip");
    await notifyHost(w.client, missed("crew"));
    assert.doesNotMatch(alertOf("organizer")!, /Porto/, "nor does the trip's host learn where somebody is who was only invited");
  });

  it("somebody with only a record who does not check in is still looked for: the crew gets the place, as before", async () => {
    await notifyTripCrew(w.client, missed("restored"));
    assert.match(alertOf("crew")!, /Porto/);
    assert.equal(await safeReturnAlertWithoutPlace(w.client, SESSION, PEOPLE.crew), null);
  });

  it("a host with only a record is still told that somebody did not check in, and not where they were last", async () => {
    const host = async () => { const outcome = await notifyHost(w.client, missed("crew")); assert.equal(outcome.delivered, 1, JSON.stringify(outcome)); return alertOf("organizer")!; };
    assert.match(await host(), /Porto/);
    onlyTheRecord("organizer");
    const said = await host();
    assert.match(said, /an unknown area/); assert.doesNotMatch(said, /Porto/);
  });

  it("an alert that is sent again later follows the same rule, and a contact the traveller chose keeps theirs", async () => {
    const keepsPlace = async (who: Person) => (await safeReturnAlertWithoutPlace(w.client, SESSION, PEOPLE[who])) === null;
    missed("crew");
    assert.deepEqual([await keepsPlace("organizer"), await keepsPlace("restored")], [true, false]);
    onlyTheRecord("organizer"); fullPlace();
    assert.deepEqual([await keepsPlace("organizer"), await keepsPlace("restored")], [false, true]);
    onlyTheRecord();
    missed("crew", { trusted_circle_enabled: true });
    w.tables.safe_return_contacts = [{ id: id(480), session_id: SESSION, contact_user_id: PEOPLE.restored, contact_method: "in_app" }];
    assert.equal(await keepsPlace("restored"), true, "the traveller named them, so it is not the trip that tells them");
  });
});
