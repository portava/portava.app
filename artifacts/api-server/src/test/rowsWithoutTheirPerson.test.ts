/**
 * Rows that stay when their person deletes the account: an event without its host, a circle or a trip without its owner, a
 * review without its writer, an itinerary of a traveller who is gone, a warning about nobody. One such row must not cost the
 * others anything, and beside each case stands the same row with its person, which behaves as before.
 *
 * supabase-js sends a missing id as the text null, and no uuid column accepts that: the database refuses the whole read
 * (22P02). The small databases here refuse it too (`strict`). An event without its host is offered to nobody new: it is there
 * for whoever has a role on it or answered it (whoIsPartOf in lib/eventViewAccess.ts).
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *   node --import tsx/esm --test src/test/rowsWithoutTheirPerson.test.ts
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { buildFrontLoadPayload } from "../compass/CompassFrontLoadEngine.js";
import { hydrateCompassItems } from "../compass/CompassItemHydrator.js";
import { executeCompassTool } from "../compass/CompassTools.js";
import { invalidateFlagsCache } from "../compass/flags.js";
import { makeCallGateway } from "../lib/calls/callGatewayAdapter.js";
import { whoIsStillInCircle } from "../lib/circleAccessGuard.js";
import { readEventViewAccess, whoMayHearOfEvent } from "../lib/eventViewAccess.js";
import { _clearTestClient, _setTestClient } from "../lib/http.js";
import { findDuplicateEvents } from "../lib/inputAssistance/duplicateDetection.js";
import { dispatchSearch } from "../lib/inputAssistance/searchCandidates.js";
import { repairTripProjections } from "../lib/rentBuddyRequestSweeper.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { buildCompassHomeProjection } from "../routes/compassHome.js";
import { eligibleWaitlisted } from "../routes/events.js";
import { loadNearbyEvents } from "../routes/mapSearch.js";
import { enrichPostSpans } from "../routes/postEntityMentions.js";
import { deliverReleasedReviewEffect, type ReleasedReviewClaim } from "../routes/rentABuddy.js";
import { readEventCancellation } from "../services/telegraph/eventAttendance.js";
import { servableMembers, type MemberRow } from "../services/trails/TrailService.js";
import { emptyCalls, emptyState, makeKitClient, VIEWER } from "./discoverySearchTestKit.js";
import { ANA, BEN, CAM, DAN, JOINED, world, type Row, type World } from "./helpers/circleWorld.js";
import { makeOracle } from "./helpers/postgrestOracle.js";

const REFUSED = { data: null, error: { code: "22P02", message: 'invalid input syntax for type uuid: "null"' } };
type Db = { from: (table: string) => any };

/**
 * The same database, but a read or a write that names a missing id is refused whole. `refused` lists the tables where that
 * happened. It also knows `.not(column, "is", null)`, which the world of circleWorld.ts lets pass.
 */
function strict<T extends Db>(sc: T): T & { refused: string[] } {
  const refused: string[] = [];
  const from = (table: string) => {
    const query = sc.from(table), filled: string[] = [];
    let bad = false;
    const q: any = new Proxy(query, { get: (t, k) => {
      if (bad && k === "then") return (done: any, failed: any) => Promise.resolve(REFUSED).then(done, failed);
      if (bad && (k === "maybeSingle" || k === "single")) return async () => REFUSED;
      if (k === "then" && filled.length > 0) return (done: any, failed: any) => t.then((r: any) => done({ ...r, data: r.data?.filter((row: Row) => filled.every((c) => row[c] !== null)) ?? null }), failed);
      if (typeof t[k] !== "function") return t[k];
      return (...a: unknown[]) => {
        if (k === "not" && a[1] === "is" && a[2] === null) filled.push(String(a[0]));
        const missing = k === "or" ? /\.(eq|neq)\.null\b/.test(String(a[0])) : ["eq", "neq", "in"].includes(String(k)) && [a[1]].flat().includes(null);
        if (missing && !bad) { bad = true; refused.push(table); }
        const r = t[k](...a);
        return r === query ? q : r;
      };
    } });
    return q;
  };
  return Object.assign(Object.create(sc), { from, refused });
}

it("a missing id is sent as the text null", async () => {
  const real = makeOracle({ tables: { profiles: [] } });
  await real.client.from("profiles").select("id").in("id", [ANA, null]);
  await real.client.from("profiles").select("id").eq("id", null);
  const [many, one] = real.log.map((request) => decodeURIComponent(request.url));
  assert.match(many!, new RegExp(`id=in\\.\\(${ANA},null\\)$`));
  assert.match(one!, /id=eq\.null$/);
});

// ── Events ────────────────────────────────────────────────────────────────────

const HOUR = 3_600_000, at = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();
const uuid = (n: number) => `${String(n).padStart(8, "0")}-3333-4333-8333-333333333333`;
const [HOSTED, LEFT, OTHER, TRIP] = [uuid(1), uuid(2), uuid(3), uuid(4)];

let server: http.Server, base = "";
before(async () => {
  const app = express(), log = { error() {}, warn() {}, info() {}, debug() {} };
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = log; next(); });
  for (const name of ["events", "rentABuddy", "hashtags", "pulse", "profileTabs", "og", "wellKnownShare", "contentTranslation", "contentStamps"]) app.use((await import(`../routes/${name}.js`)).default);
  app.use((err: any, _req: any, res: any, _next: any) => { res.status(err.status ?? 500).json({ error: err.code ?? "internal", message: err.message }); });
  await new Promise<void>((done) => { server = app.listen(0, "127.0.0.1", () => done()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => { server.close(); _clearTestClient(); _setTestServiceClient(null); });

/** One request, signed in as `who` or not at all; `refused` names the tables of the reads that the database refused for a missing id. */
async function call(w: World, who: string | null, method: string, path: string, body?: Row) {
  const sc = strict(w.sc as Db);
  if (who) w.as(who);
  _setTestClient(sc as never, true); _setTestServiceClient(sc as never); invalidateFlagsCache();
  const r = await fetch(`${base}${path}`, { method, headers: { ...(who ? { authorization: "Bearer t" } : {}), "content-type": "application/json" }, body: body && JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, body: (/^[[{]/.test(text) ? JSON.parse(text) : text) as any, refused: sc.refused };
}

/** An event that Cam hosts. One that Cam had hosted has `host_id: null`. */
const event = (id: string, over: Row = {}): Row => ({
  id, host_id: CAM, title: `Dinner ${id.slice(0, 8)}`, visibility: "public", state: "open", circle_id: null, trip_id: null, city: "Lisbon",
  location_lat: 38.71, location_lng: -9.14, starts_at: at(24), ends_at: null, created_at: JOINED, updated_at: JOINED, chat_enabled: true, ...over,
});
const answer = (event_id: string, user_id = BEN, status = "going"): Row => ({ event_id, user_id, status });
const helper = (event_id: string, user_id: string, role: string): Row => ({ event_id, user_id, role });

function events(rows: Row[], tables: Record<string, Row[]> = {}): World {
  const w = world({ eventAudiences: "proposed" });
  Object.assign(w.tables, { feature_flags: [{ flag: "events_enabled", enabled: true }], events: rows, event_rsvps: [], event_roles: [] }, tables);
  return w;
}
const ids = (rows: Row[]) => rows.map((e) => e.id).sort();

describe("an event without its host", () => {
  it("is not in the lists that offer events, and costs the others nothing", async () => {
    const trip = { trip_members: [{ trip_id: TRIP, user_id: BEN, role: "member", status: "accepted" }], trips: [{ id: TRIP, destination_city: "Lisbon" }] };
    for (const path of ["/events", "/events/city/Lisbon", "/events/nearby?lat=38.71&lng=-9.14", "/events/search?q=Dinner", `/events/near-trip/${TRIP}`]) for (const visibility of ["public", "friends_only"]) {
      // Ben is a friend of Dan and not of Ana. He goes to the event that Cam left, and its page stays open to him: it is still offered to nobody.
      const rows = [event(LEFT, { host_id: null, visibility }), event(HOSTED), event(OTHER, { host_id: DAN, visibility: "friends_only" }), event(uuid(9), { host_id: ANA, visibility: "friends_only" })];
      const w = events(rows, { ...trip, user_friendships: [{ user_a: BEN, user_b: DAN }], event_rsvps: [answer(LEFT)] });
      const r = await call(w, BEN, "GET", path);
      assert.deepEqual([r.status, r.body.events && ids(r.body.events), r.refused], [200, [HOSTED, OTHER], []], `${path}, ${visibility}`);
    }
  });

  it("stays in the lists of whoever goes to it, without a host, and no other event loses its host there", async () => {
    for (const path of ["/events/me", "/events/joined", "/events/saved", "/events/circles", "/events/requests"]) for (const visibility of ["public", "friends_only", "circle"]) {
      const w = events([event(LEFT, { host_id: null, visibility, circle_id: ANA }), event(HOSTED, { circle_id: ANA }), event(OTHER, { host_id: null, visibility, circle_id: ANA })], {
        event_rsvps: [answer(LEFT), answer(HOSTED)], circle_memberships: [{ user_id: ANA, other_id: BEN }],
        // The third one is only saved, or asked for and not answered: nobody attends by that.
        event_saves: [LEFT, HOSTED, OTHER].map((event_id) => ({ event_id, user_id: BEN, saved_at: JOINED })),
        event_join_requests: [LEFT, HOSTED, OTHER].map((event_id) => ({ id: `r-${event_id}`, event_id, user_id: BEN, status: "approved", created_at: JOINED })),
      });
      const r = await call(w, BEN, "GET", path);
      assert.deepEqual([r.status, r.refused], [200, []], `${path}, ${visibility}: ${JSON.stringify(r.body)}`);
      const shown: Row[] = path === "/events/requests" ? r.body.requests.map((q: Row) => q.event) : r.body.events;
      assert.deepEqual(ids(shown), [HOSTED, LEFT], `${path}, ${visibility}`);
      const [hosted, left] = [HOSTED, LEFT].map((id) => shown.find((e) => e.id === id)!);
      assert.deepEqual([left!.hostId, left!.hostName, left!.hostHandle, left!.isHost], [null, null, null, false], path);
      assert.equal(hosted!.hostId, CAM);
      if (path === "/events/circles") assert.equal(hosted!.hostHandle, "n", "the hosts are read for the cards of this list");
    }
  });

  it("a request that waits stays in the list and says nothing of the event, and an invitation to it is no offer any more", async () => {
    const w = events([event(LEFT, { host_id: null, visibility: "invite_only" }), event(HOSTED, { visibility: "invite_only" })], {
      event_join_requests: [LEFT, HOSTED].map((event_id) => ({ id: `r-${event_id}`, event_id, user_id: BEN, status: "pending", created_at: JOINED })),
      event_invites: [LEFT, HOSTED].map((event_id) => ({ id: `i-${event_id}`, event_id, inviter_id: DAN, invitee_id: BEN, status: "pending", created_at: JOINED })),
      event_activity_log: [LEFT, HOSTED].map((event_id) => ({ id: `l-${event_id}`, event_id, actor_id: DAN, action: "user_invited" })),
    });
    const asked = await call(w, BEN, "GET", "/events/requests"), invited = await call(w, BEN, "GET", "/events/invites");
    assert.deepEqual([asked.status, asked.refused, asked.body.requests.map((q: Row) => [q.eventId, q.event])], [200, [], [[LEFT, null], [HOSTED, null]]]);
    assert.deepEqual([invited.status, invited.refused, invited.body.invites.map((i: Row) => i.eventId)], [200, [], [HOSTED]]);
  });

  /** Ben, and what he has to do with the event. `opens`: whether the page of an event without a host opens to him. */
  const TIES: Array<[string, Record<string, Row[]>, boolean]> = [
    ["goes to it", { event_rsvps: [answer(LEFT)] }, true],
    ["answered maybe", { event_rsvps: [answer(LEFT, BEN, "maybe")] }, true],
    ["is a co-host", { event_roles: [helper(LEFT, BEN, "co_host")] }, true],
    ["is a moderator", { event_roles: [helper(LEFT, BEN, "moderator")] }, true],
    ["is banned", { event_roles: [helper(LEFT, BEN, "banned")] }, false],
    ["is banned, and his answer is still there", { event_roles: [helper(LEFT, BEN, "banned")], event_rsvps: [answer(LEFT)] }, false],
    ["has nothing to do with it but the circle or the trip it was for", {}, false],
  ];
  const AUDIENCES = ["public", "friends_only", "invite_only", "circle", "trip"];
  const audience = (visibility: string) => ({ visibility, circle_id: ANA, trip_id: TRIP });
  const members = { circle_memberships: [{ user_id: ANA, other_id: BEN }], trip_members: [{ trip_id: TRIP, user_id: BEN, role: "member", status: "accepted" }] };

  it("its page opens to whoever has a role on it or answered it, and shows no host; to nobody else, whatever its audience was", async () => {
    for (const visibility of AUDIENCES) for (const [tie, tables, opens] of TIES) {
      const r = await call(events([event(LEFT, { host_id: null, ...audience(visibility) })], { ...members, ...tables }), BEN, "GET", `/events/${LEFT}`);
      const what = `${visibility}, ${tie}: ${JSON.stringify(r.body)}`;
      assert.deepEqual(r.refused, [], what);
      if (opens) assert.deepEqual([r.status, r.body.id, r.body.title, r.body.host, r.body.hostId, r.body.isHost], [200, LEFT, "Dinner 00000002", null, null, false], what);
      else if (visibility === "public") assert.equal(r.status, 404, what);
      else assert.deepEqual([r.status, r.body], [200, { locked: true, eventId: LEFT }], what);
    }
  });

  it("its page stays open to its guests when it was called off, and to nobody else", async () => {
    const guests: Array<[Record<string, Row[]>, number]> = [[{ event_rsvps: [answer(LEFT)] }, 200], [{}, 404]];
    for (const [tables, status] of guests)
      assert.equal((await call(events([event(LEFT, { host_id: null, state: "cancelled" })], tables), BEN, "GET", `/events/${LEFT}`)).status, status);
  });

  it("the page of an event with its host is as before: open by its audience, and with the host", async () => {
    for (const visibility of AUDIENCES) {
      const r = await call(events([event(HOSTED, audience(visibility))], { ...members, user_friendships: [{ user_a: BEN, user_b: CAM }] }), BEN, "GET", `/events/${HOSTED}`);
      if (visibility === "invite_only") assert.deepEqual(r.body, { locked: true, eventId: HOSTED });
      else assert.deepEqual([r.status, r.body.hostId, r.body.host], [200, CAM, { id: CAM, handle: "n", displayName: null, avatarUrl: null }], visibility);
    }
  });

  it("a host that was not read is not a host that is gone: that cannot be answered", async () => {
    const w = events([], { event_rsvps: [answer(LEFT)], event_roles: [helper(LEFT, BEN, "co_host")] });
    for (const host_id of [undefined, ""]) assert.equal(await readEventViewAccess(w.sc, event(LEFT, { host_id }) as never, BEN), "unavailable", String(host_id));
    const down = world({ fail: (op) => op.table === "event_rsvps" });
    assert.equal(await readEventViewAccess(down.sc, event(LEFT, { host_id: null }) as never, BEN), "unavailable", "an answer that cannot be read is no refusal");
  });

  it("a helper keeps the role on it, and a link that a helper made opens it to its guests only", async () => {
    const link = { event_share_links: [LEFT, HOSTED].map((event_id) => ({ id: event_id, token: `token-${event_id}`, event_id, creator_id: DAN, expires_at: null, max_uses: null, use_count: 0 })) };
    const w = events([event(LEFT, { host_id: null }), event(HOSTED)], { ...link, event_roles: [LEFT, HOSTED].map((id) => helper(id, DAN, "co_host")) });
    for (const id of [LEFT, HOSTED]) {
      const r = await call(w, DAN, "GET", `/events/${id}/activity`);
      assert.deepEqual([r.status, r.refused], [200, []], id);
    }
    const preview = async (id: string) => (await call(w, BEN, "GET", `/events/share-link/token-${id}/preview`)).status;
    assert.deepEqual([await preview(LEFT), await preview(HOSTED)], [404, 200]);
    w.tables.event_rsvps!.push(answer(LEFT));
    assert.equal(await preview(LEFT), 200, "a guest");
  });

  it("a guest can still check in", async () => {
    const running = { state: "started", starts_at: at(-0.5), ends_at: at(2) };
    for (const [id, host_id] of [[LEFT, null], [HOSTED, CAM]] as const) {
      const r = await call(events([event(id, { host_id, ...running })], { event_rsvps: [answer(id)] }), BEN, "POST", `/events/${id}/checkin`);
      assert.deepEqual([r.status, r.body.ok, r.refused], [200, true, []], JSON.stringify(r.body));
    }
  });

  it("takes nobody new: whoever has no role on it and did not answer is refused at every door, and with its host nobody is", async () => {
    const full = { state: "full", waitlist_enabled: true }, asked = { visibility: "invite_only" };
    const both = (row: (event_id: string) => Row) => [LEFT, HOSTED].map(row), waiting = {
      event_invites: both((event_id) => ({ id: uuid(8), event_id, inviter_id: DAN, invitee_id: BEN, status: "pending" })), event_activity_log: both((event_id) => ({ event_id, actor_id: DAN, action: "user_invited" })),
      event_waitlist: both((event_id) => ({ event_id, user_id: BEN, position: 1, offer_expires_at: at(1) })),
    };
    const doors: Array<[string, Row, Row, number, string, number]> = [
      ["rsvp", {}, { status: "maybe" }, 404, "Event not found", 200], ["join", {}, {}, 404, "Event not found", 200],
      ["waitlist", full, {}, 403, "Cannot join waitlist for this event", 201], ["waitlist/accept", {}, {}, 404, "Event not found", 200],
      ["requests", asked, {}, 404, "Event not found", 201], ["join-request", asked, {}, 404, "Event not found", 201],
      [`invites/${uuid(8)}/accept`, {}, {}, 404, "Cannot accept invite: Event not found", 200],
    ];
    const stored = (w: World) => structuredClone(["event_rsvps", "event_attendees", "event_waitlist", "event_join_requests"].map((table) => w.tables[table] ?? []));
    for (const [door, over, body, status, words, withHost] of doors) {
      const given = () => structuredClone({ ...members, ...waiting, ...(door === "waitlist" ? { event_waitlist: [] } : {}) });
      for (const visibility of over.visibility ? [over.visibility] : AUDIENCES) {
        const w = events([event(LEFT, { host_id: null, ...audience(visibility), ...over })], given()), before = stored(w);
        const r = await call(w, BEN, "POST", `/events/${LEFT}/${door}`, body);
        assert.deepEqual([r.status, r.body.message, stored(w), r.refused], [status, words, before, []], `${door}, ${visibility}`);
      }
      const r = await call(events([event(HOSTED, over)], given()), BEN, "POST", `/events/${HOSTED}/${door}`, body);
      assert.equal(r.status, withHost, `${door}, with its host: ${JSON.stringify(r.body)}`);
    }
  });

  it("whoever is part of it may answer, change the answer and wait for a seat, whatever its audience was", async () => {
    // Its circle and its trip can be gone with the host, and so can the invitation.
    const doors = [["rsvp", {}, { status: "maybe" }, 200, ["maybe"]], ["join", {}, {}, 200, ["going"]], ["waitlist", { state: "full", waitlist_enabled: true }, {}, 201, null]] as const;
    for (const visibility of AUDIENCES) for (const [tie, tables, opens] of TIES) for (const [door, over, body, status, answers] of doors) {
      const w = events([event(LEFT, { host_id: null, visibility, ...over })], structuredClone(tables)), before = structuredClone([w.tables.event_rsvps, w.tables.event_waitlist ?? []]);
      const r = await call(w, BEN, "POST", `/events/${LEFT}/${door}`, body), what = `${door}, ${visibility}, ${tie}: ${JSON.stringify(r.body)}`;
      if (!opens) assert.deepEqual([r.status === 403 || r.status === 404, w.tables.event_rsvps, w.tables.event_waitlist ?? []], [true, ...before], what);
      else if (door === "waitlist" && tie === "goes to it") assert.deepEqual([r.status, r.body.message], [409, "You already have a place at this event."], what);
      else assert.deepEqual([r.status, answers ? w.tables.event_rsvps!.map((a) => a.status) : (w.tables.event_waitlist ?? []).map((q) => q.user_id)], [status, answers ?? [BEN]], what);
    }
    const down = world({ eventAudiences: "proposed", fail: (op) => op.table === "event_rsvps" });
    Object.assign(down.tables, events([event(LEFT, { host_id: null })]).tables);
    assert.equal((await call(down, BEN, "POST", `/events/${LEFT}/rsvp`, { status: "maybe" })).status, 503, "an answer that cannot be read is no refusal");
  });

  it("stays on the Pulse rail of whoever goes to it, and one that is only saved is no longer offered there", async () => {
    const w = events([event(LEFT, { host_id: null }), event(HOSTED), event(OTHER, { host_id: null }), event(uuid(9)), event(uuid(10), { host_id: BEN })], {
      event_rsvps: [LEFT, HOSTED, uuid(10)].map((id) => answer(id)), event_saves: [OTHER, uuid(9)].map((event_id) => ({ event_id, user_id: BEN })),
    });
    const r = await call(w, BEN, "GET", "/pulse/live");
    const rail = r.body.items.filter((i: Row) => i.item_type === "event").map((i: Row) => [i.item_id, i.user_relationship]).sort();
    assert.deepEqual([r.status, rail, r.refused], [200, [[HOSTED, "joined"], [LEFT, "joined"], [uuid(9), "saved"], [uuid(10), "host"]].sort(), []]);
  });

  it("its voice room, its translation and its stamp are open to whoever is part of it, and to nobody else", async () => {
    for (const visibility of AUDIENCES) for (const [tie, tables, opens] of TIES) {
      const w = () => events([event(LEFT, { host_id: null, ...audience(visibility), original_language: "es" })], structuredClone({ ...members, ...tables })), what = `${visibility}, ${tie}`;
      const room = strict(w().sc as Db);
      assert.deepEqual([await makeCallGateway(room as never).eventRoomIneligibility(LEFT, BEN), room.refused], [opens ? null : "not_event_eligible", []], `voice room: ${what}`);
      const read = await call(w(), BEN, "GET", `/content/event/${LEFT}/translation?lang=es`), stamp = await call(w(), BEN, "POST", "/stamps", { entityType: "event", entityId: LEFT });
      assert.deepEqual([read.status, stamp.status, read.refused, stamp.refused], opens ? [200, 200, [], []] : [404, 404, [], []], `${what}: ${JSON.stringify([read.body, stamp.body])}`);
    }
    const w = events([event(HOSTED, { original_language: "es" })], { event_rsvps: [answer(HOSTED, DAN)] }), room = makeCallGateway(w.sc as never);
    assert.deepEqual([await room.eventRoomIneligibility(HOSTED, DAN), await room.eventRoomIneligibility(HOSTED, BEN)], [null, "not_event_eligible"], "with its host the room is for its guests as well");
    assert.deepEqual([(await call(w, BEN, "GET", `/content/event/${HOSTED}/translation?lang=es`)).status, (await call(w, BEN, "POST", "/stamps", { entityType: "event", entityId: HOSTED })).status], [200, 200], "with its host it is open to everybody");
  });

  it("whoever went to it is told in the chat that it was called off, and nobody else is", async () => {
    for (const [host_id, tables, told] of [[null, { event_rsvps: [answer(LEFT)] }, "cancelled"], [null, {}, "withheld"], [CAM, {}, "cancelled"]] as Array<[string | null, Record<string, Row[]>, string]>) {
      const sc = strict(events([event(LEFT, { host_id, state: "cancelled" })], { ...tables, event_attendees: [{ event_id: LEFT, user_id: BEN }] }).sc as Db);
      assert.deepEqual([await readEventCancellation(sc as never, LEFT, BEN, Date.now()), sc.refused], [told, []]);
    }
  });

  it("whoever is part of it still hears of it, and a seat that gets free is offered to nobody new", async () => {
    for (const visibility of AUDIENCES) {
      const w = events([event(LEFT, { host_id: null, ...audience(visibility) }), event(HOSTED)], {
        ...members, event_rsvps: [answer(LEFT), answer(LEFT, DAN)], event_roles: [helper(LEFT, ANA, "moderator"), helper(LEFT, DAN, "banned")],
      });
      const sc = strict(w.sc as Db);
      assert.deepEqual([...await whoMayHearOfEvent(sc as never, LEFT, [ANA, BEN, CAM, DAN])].sort(), [ANA, BEN], visibility);
      const queue = async (id: string) => eligibleWaitlisted(sc, w.tables.events!.find((e) => e.id === id), [CAM], 1);
      assert.deepEqual(await queue(LEFT), { ids: [], unavailable: false, message: null }, "Cam only waits for a seat");
      assert.deepEqual((await eligibleWaitlisted(sc, w.tables.events!.find((e) => e.id === HOSTED), [DAN], 1)).ids, [DAN], "with its host it is offered");
      assert.deepEqual(sc.refused, []);
    }
    for (const table of ["event_roles", "event_rsvps"]) {
      const down = world({ fail: (op) => op.table === table });
      down.tables.events = [event(LEFT, { host_id: null })];
      await assert.rejects(whoMayHearOfEvent(down.sc, LEFT, [BEN]), /unavailable/, table);
    }
  });
});

// ── Where events are offered ──────────────────────────────────────────────────

describe("an event without its host is offered to nobody new", () => {
  const profile = { userId: BEN, currentCity: "Lisbon", currentCountry: null, blockedUserIds: [], blockerUserIds: [], mutedUserIds: [], preferredCities: [], preferredLanguages: [], travelStyles: [], interests: [], ignoredItemIds: [] } as never;
  const attached = (event_id: string) => ({ id: `m-${event_id}`, content_trail_id: uuid(40), source_type: "event", source_id: event_id, contributor_id: null, confidence: 1, content_state: "approved", created_at: JOINED }) as unknown as MemberRow;
  const OFFERS: Array<[string, (sc: any) => Promise<unknown[]>]> = [
    ["the map", async (sc) => (await loadNearbyEvents(sc, BEN, 38.71, -9.14, 25, new Set()))!.map((e) => e.id)],
    ["the home page of Compass", async (sc) => (await buildCompassHomeProjection(sc, BEN, { localHour: 12 })).startingSoon!.map((e) => e.id)],
    ["the event search of Compass", async (sc) => ((await executeCompassTool(sc, BEN, null, "search_events", {})) as Row).candidates.map((e: Row) => e.id)],
    ["its proposals for a group", async (sc) => ((await executeCompassTool(sc, ANA, null, "get_group_recommendation", { kind: "events", circleName: "Family" })) as Row).candidates.map((e: Row) => e.id)],
    ["the feed of Compass", async (sc) => (await hydrateCompassItems(sc, profile)).filter((i) => i.type === "event").map((i) => i.id)],
    ["what the app loads ahead", async (sc) => ((await buildFrontLoadPayload(sc, BEN, null, profile)).tier2.find((i) => i.type === "top_events")!.data as Row[]).map((e) => e.id)],
    ["a Trail", async (sc) => (await servableMembers(sc, [attached(LEFT), attached(HOSTED)], BEN)).map((m) => m.source_id)],
  ];
  for (const [place, offered] of OFFERS) it(place, async () => {
    const w = events([event(LEFT, { host_id: null, title: "Dinner", starts_at: at(2) }), event(HOSTED, { title: "Dinner", starts_at: at(2) })], {
      circles: [{ id: uuid(41), name: "Family", owner_id: ANA, visibility: "private" }],
    });
    const sc = strict(w.sc as Db);
    assert.deepEqual([await offered(sc), sc.refused], [[HOSTED], []]);
  });

  it("but the map still shows it to whoever goes to it", async () => {
    const sc = strict(events([event(LEFT, { host_id: null }), event(HOSTED)], { event_rsvps: [answer(LEFT)] }).sc as Db);
    assert.deepEqual([ids((await loadNearbyEvents(sc, BEN, 38.71, -9.14, 25, new Set()))!), sc.refused], [[HOSTED, LEFT], []]);
  });

  it("the preview of a link: the same answer as for an event that does not exist", async () => {
    for (const path of ["/og/event", "/event"]) {
      const seen = async (id: string) => {
        const r = await call(events([event(LEFT, { host_id: null }), event(HOSTED)]), null, "GET", `${path}/${id}`);
        return [r.status, String(r.body).replaceAll(id, "ID")];
      };
      assert.deepEqual(await seen(LEFT), await seen(uuid(99)), path);
      assert.match(String((await seen(HOSTED))[1]), /Dinner 00000001/, path);
    }
  });

  it("the events of somebody's profile, for whoever is not signed in", async () => {
    const goes = (id: string, host_id: string | null) => ({ ...answer(id, DAN), "event.visibility": "public", created_at: JOINED, event: event(id, { host_id }) });
    const w = events([], { event_rsvps: [goes(LEFT, null), goes(HOSTED, CAM)] });
    Object.assign(w.tables, { profiles: [{ id: DAN, handle: "dan", username: "dan", is_private: false, passport_visibility: "public", account_status: "active" }] });
    const r = await call(w, null, "GET", "/users/dan/events");
    assert.deepEqual([r.status, r.body.items?.map((i: Row) => i.eventId), r.refused], [200, [HOSTED], []], JSON.stringify(r.body));
  });
});

describe("one row without its person does not hide the others", () => {
  it("the names of the events that a post mentions", async () => {
    const words = "@Dinner 00000001 and @Dinner 00000002", named = [[HOSTED, 0], [LEFT, 21]] as const;
    const post_entity_mentions = named.map(([event_id, start_char]) => ({ post_id: uuid(50), start_char, end_char: start_char + 16, event_id, place_id: null }));
    for (const [event_rsvps, shown] of [[[], [HOSTED]], [[answer(LEFT)], [HOSTED, LEFT]]] as Array<[Row[], string[]]>) {
      const sc = strict(events([event(LEFT, { host_id: null }), event(HOSTED)], { event_rsvps, post_entity_mentions }).sc as Db);
      const spans = await enrichPostSpans(sc as never, { log: { warn() {} } } as never, [{ id: uuid(50), content: words, author_id: BEN }], BEN);
      assert.deepEqual([spans[uuid(50)]!.tags.map((t) => (t as Row).id), sc.refused], [shown, []]);
    }
  });

  it("the circles and the events of a hashtag", async () => {
    const used = (source_type: string, all: string[]) => ({ hashtags: [{ id: "tag", slug: "lisbon", is_blocked: false }], hashtag_usage: all.map((source_id) => ({ hashtag_id: "tag", source_type, source_id, created_at: JOINED })) });
    const w = events([event(LEFT, { host_id: null }), event(HOSTED)], { ...used("event", [LEFT, HOSTED]) });
    const shown = async (from: World, tab: string) => { const r = await call(from, BEN, "GET", `/hashtags/lisbon/feed?tab=${tab}`); return [r.status, r.body.items.map((i: Row) => i.id), r.refused]; };
    assert.deepEqual(await shown(w, "events"), [200, [HOSTED], []]);
    // Ben is in Ana's circle. It is not public, so he sees it only because he is in it.
    Object.assign(w.tables, used("circle", ["left", "hers"]), { circle_memberships: [{ user_id: ANA, other_id: BEN }], circles: [{ id: "left", name: "Left", owner_id: null, visibility: "private" }, { id: "hers", name: "Hers", owner_id: ANA, visibility: "private" }] });
    assert.deepEqual(await shown(w, "circles"), [200, ["hers"], []]);
  });

  it("who is still in the circle of a trip", async () => {
    const w = world(), sc = strict(w.sc as Db), still = async () => [...await whoIsStillInCircle(sc, "trip", TRIP, [BEN, DAN])];
    w.block(CAM, DAN);
    w.tables.trips = [{ id: TRIP, owner_id: null }];
    assert.deepEqual([await still(), sc.refused], [[BEN, DAN], []], "nobody is left to have a block with");
    w.tables.trips = [{ id: TRIP, owner_id: CAM }];
    assert.deepEqual(await still(), [BEN], "as before: the organizer blocked Dan");
    w.tables.trips = [];
    await assert.rejects(still(), /could not be read/, "a trip that is not there is not a trip without its organizer");
  });
});

// ── Search ────────────────────────────────────────────────────────────────────

describe("search", () => {
  const OWNER = "bb000000-0000-4000-a000-000000000002";
  const KINDS: Array<["events" | "circles" | "trips", string, Row]> = [
    ["events", "host_id", { title: "Lisbon", city: "Lisbon", visibility: "public", state: "open", starts_at: at(24) }],
    ["circles", "owner_id", { name: "Lisbon", city: "Lisbon", visibility: "public" }],
    ["trips", "owner_id", { title: "Lisbon", visibility: "public", show_in_discovery: true, status: "planning", start_date: at(24).slice(0, 10), end_date: at(72).slice(0, 10) }],
  ];
  const find = async (table: "events" | "circles" | "trips", rows: Row[], size: number) => {
    const sc = strict(makeKitClient(emptyState({ rows: { profiles: [{ id: OWNER, account_status: "active" }], [table]: rows } }), emptyCalls()) as unknown as Db);
    return { found: (await dispatchSearch(sc, "Lisbon", VIEWER, new Set(), new Set(), table, 0, size)).map((r) => r.id), refused: sc.refused };
  };

  it("an event, a circle or a trip without its person is left out, and the others are still found", async () => {
    for (const [table, person, row] of KINDS) {
      const mine = { ...row, id: "with", [person]: OWNER }, nobodys = { ...row, id: "without", [person]: null };
      assert.deepEqual(await find(table, [nobodys, mine], 20), { found: ["with"], refused: [] }, table);
      assert.deepEqual(await find(table, [nobodys], 20), { found: [], refused: [] }, `${table}: only the one without`);
      assert.deepEqual(await find(table, [mine, { ...mine, id: "of a suspended person", [person]: ANA }], 20), { found: ["with"], refused: [] }, `${table}: as before`);
    }
  });

  it("somebody who makes an event is not told that one without a host looks the same", async () => {
    const row = KINDS[0]![2], sc = strict(makeKitClient(emptyState({ rows: { events: [{ ...row, id: "without", host_id: null }, { ...row, id: "with", host_id: OWNER }] } }), emptyCalls()) as unknown as Db);
    assert.deepEqual([(await findDuplicateEvents(sc as never, { name: "Lisbon", city: "Lisbon" })).map((m) => m.entity.id), sc.refused], [["with"], []]);
  });

  it("events and circles without their person take no place on a page", async () => {
    for (const [table, person, row] of KINDS.slice(0, 2)) {
      const many = Array.from({ length: 12 }, (_, i) => ({ ...row, id: `without ${i}`, [person]: null }));
      assert.deepEqual((await find(table, [...many, { ...row, id: "with", [person]: OWNER }], 2)).found, ["with"], table);
    }
  });
});

// ── Rent a Buddy ──────────────────────────────────────────────────────────────

describe("a released review without its writer", () => {
  const claim = (over: Partial<ReleasedReviewClaim> = {}): ReleasedReviewClaim => ({
    reviewId: uuid(20), bookingId: uuid(21), role: "traveler", reviewerId: BEN, revieweeId: CAM, rating: 5, submittedAt: at(-48), trustDone: false, passportDone: false, ...over,
  });
  /** What one claim does: its stages as they are settled, the credits, and the reads that were refused. */
  async function deliver(given: ReleasedReviewClaim, due = true) {
    const settled: string[] = [];
    const w = world({ rpc: (name, args) => {
      if (name === "rab_settle_review_effect") settled.push(`${args.p_stage}:${args.p_outcome}`);
      return { data: name === "rab_review_effect_due" ? due : name === "rab_passport_service_reviews" ? { averageAsBuddy: 5, asBuddy: 2 } : true, error: null };
    } });
    w.tables.feature_flags = [{ flag: "trust_engine_enabled", enabled: true }];
    const sc = strict(w.sc as Db);
    const outcome = await deliverReleasedReviewEffect(sc as never, given, async () => assert.fail("there is no stamp to tell of"));
    return { outcome, settled, credited: (w.tables.trust_events ?? []).map((e) => e.user_id), refused: sc.refused };
  }

  it("credits nobody, is done with that, and goes on with the stamp of the reviewed Buddy", async () => {
    const r = await deliver(claim({ reviewerId: null }));
    assert.deepEqual(r, { outcome: "settled", settled: ["trust:trust_reviewer_gone", "passport:passport_below_threshold"], credited: [], refused: [] });
    for (const word of r.settled) assert.match(word.split(":")[1]!, /^[a-z_]{1,48}$/, "rab_settle_review_effect takes no other words (4380)");
  });
  it("is not settled while it is withdrawn", async () => {
    assert.deepEqual(await deliver(claim({ reviewerId: null }), false), { outcome: "deferred", settled: ["retry:trust_withdrawn"], credited: [], refused: [] });
  });
  it("with its writer, the writer is credited as before", async () => {
    assert.deepEqual(await deliver(claim()), { outcome: "settled", settled: ["trust:trust_applied", "passport:passport_below_threshold"], credited: [BEN], refused: [] });
  });
});

describe("the itineraries of the Buddy bookings", () => {
  /** The queue as rab_repair_trip_projection keeps it (4209): the oldest that is due, and one that fails is due again in a minute. */
  function queue(rows: Array<"fails" | "works">, broken?: Row) {
    const due = rows.map((kind, i) => ({ id: i, kind, at: i - rows.length, done: false })), calls: Row[] = [];
    const rpc = async (name: string, args: Row) => {
      calls.push([name, args]);
      if (broken) return broken;
      const next = due.filter((r) => !r.done && r.at <= 0).sort((a, b) => a.at - b.at)[0];
      if (!next) return { data: "idle", error: null };
      if (next.kind === "fails") { next.at = 60; return { data: "retry", error: null }; }
      next.done = true;
      return { data: "applied", error: null };
    };
    return { db: { rpc } as never, calls, repaired: () => due.filter((r) => r.done).map((r) => r.id) };
  }
  it("one that can never be repaired does not hold up the others", async () => {
    const q = queue(["fails", "works", "fails", "works"]);
    await repairTripProjections(q.db);
    assert.deepEqual([q.repaired(), q.calls.length], [[1, 3], 5], "both others in the same pass, and nothing twice");
    assert.deepEqual(q.calls[0], ["rab_repair_trip_projection", { p_request: null }]);
  });
  it("a pass ends when nothing is due, when the itineraries are switched off, on an error, and after fifty", async () => {
    for (const answered of [{ data: "idle", error: null }, { data: "owner_disabled", error: null }, { data: null, error: { message: "down" } }]) {
      const q = queue(["works"], answered);
      await repairTripProjections(q.db);
      assert.equal(q.calls.length, 1, JSON.stringify(answered));
    }
    const q = queue(Array.from({ length: 60 }, () => "works" as const));
    await repairTripProjections(q.db);
    assert.equal(q.repaired().length, 50);
  });
});

describe("staff close a warning about a suspicious text", () => {
  const FLAG = uuid(30), closes = [["dismiss", "dismissed", "dismissed"], ["confirm", "resolved", "confirmed"]] as const;
  async function close(how: string, flagged_user_id: string | null) {
    const w = world();
    Object.assign(w.tables, {
      profiles: [{ id: ANA, role: "admin", account_status: "active" }],
      rent_buddy_policy_flags: [{ id: FLAG, booking_id: null, reporter_user_id: DAN, flagged_user_id, category: "off_app_payment", severity: "low", matched_text_excerpt: "my number is", admin_notes: null, status: "open" }],
    });
    const r = await call(w, ANA, "POST", `/rent-a-buddy/admin/safety/flags/${FLAG}/${how}`, { notes: "seen before" });
    const flag = w.tables.rent_buddy_policy_flags![0]!, actions = w.tables.rent_buddy_admin_actions!;
    assert.deepEqual([r.status, r.body.ok, actions.length], [200, true, 1], JSON.stringify(r.body));
    assert.ok(flag.resolved_at);
    return { status: flag.status, words: flag.matched_text_excerpt, note: flag.admin_notes, action: [actions[0]!.action, actions[0]!.target_id, actions[0]!.notes] };
  }
  it("about nobody any more: the quoted words go and the note is not kept, the decision is", async () => {
    for (const [how, status, action] of closes) assert.deepEqual(await close(how, null), { status, words: null, note: null, action: [action, FLAG, null] }, how);
  });
  it("about somebody: the words and the note stay with it, as before", async () => {
    for (const [how, status, action] of closes) assert.deepEqual(await close(how, BEN), { status, words: "my number is", note: "seen before", action: [action, FLAG, "seen before"] }, how);
  });
});
