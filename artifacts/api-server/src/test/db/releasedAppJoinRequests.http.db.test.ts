/**
 * releasedAppJoinRequests: what the released app sends to ask, accept, decline and cancel, on today's routes and SQL.
 *
 * A phone that has not been updated goes on asking in the form it was built with. `released` below is that form, taken
 * from the app at 9cb623a50e, the last state of `main` before these routes changed. The same addresses, headers and
 * bodies, and the same reading of an answer. That app sends no X-Trip-Invitation-Revision and no key with an
 * invitation, and it does not know `invitation_changed`.
 *
 * Covered:
 *   src/services/requests.ts                     the inbox: friend requests, circle invitations and trip invitations
 *   src/services/friends.ts                      accept, decline and cancel a friend request; accept and decline a circle
 *                                                invitation; accept-invite and decline-invite of a trip
 *   src/services/trips.ts                        accept-invite and decline-invite, which it reads in its own way
 *   features/trips/joinRequests/tripJoinRequests.ts with features/trips/shared/tripApi.ts
 *   src/services/events.ts                       join requests, answers to an invitation, and accepting a waiting-list offer
 * Not covered: sending an invitation or a friend request (only what an answer needs, and sending one again), leaving, removing, invite links,
 * RSVP and joining the waiting list, invitations to be a co-host, and Rent a Buddy.
 *
 * Real: the mounted routes, supabase-js, PostgREST and the installed SQL, with the trip kernel off and on.
 * Synthetic: the people, and a bearer token is a person's id.
 * Chat requests are in messagingReleasedAppRequests.test.ts. Today's app and an older server are in the app:
 * joinRequestsOlderServer.component.test.tsx.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";

import { migrationContracts } from "../../lib/capability/v2MigrationContracts.js";
import { _clearTestClient, _setTestClient } from "../../lib/http.js";
import events from "../../routes/events.js";
import friends from "../../routes/friends.js";
import requests from "../../routes/requests.js";
import trips from "../../routes/trips.js";
import tripsExpansion from "../../routes/trips-expansion.js";
import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { gatewayClient, localGateway, stopped, type Gateway } from "./roamLocalGateway.ts";

type Json = Record<string, any>;
interface Answer { status: number; body: any }

// ── how that app reads an answer ─────────────────────────────────────────────

const KNOWN = ["unauthenticated", "forbidden", "not_found", "invalid_payload", "db_error"];
/** mapApiError of src/services/requests.ts: a code it does not know is `db_error`. */
const inbox = ({ status, body }: Answer) => status < 300 ? { ok: true as const, data: body }
  : { ok: false as const, errorKind: KNOWN.includes(body?.error) ? body.error as string : "db_error", message: String(body?.message ?? `API ${status}`) };
/** sendTripWrite of features/trips/shared/tripApi.ts. */
const trip = ({ status, body }: Answer) => status < 300 ? { state: "done" as const, data: body }
  : status === 503 || !body || (typeof body.reason !== "string" && typeof body.error !== "string") ? { state: "unavailable" as const }
  : { state: "refused" as const, reason: String(body.reason ?? body.error), detail: String(body.message ?? body.detail ?? `HTTP ${status}`) };
/** acceptTripInvite and declineTripInvite of src/services/trips.ts: nothing, or the text of the error the screen shows. */
const place = ({ status, body }: Answer) => status < 300 ? "done" : status === 410 && body?.error === "gone" ? "gone" : String(body?.message ?? `HTTP ${status}`);
/** apiCall of src/services/events.ts. */
const event = ({ status, body }: Answer) => status < 300 && body && typeof body === "object" ? { ok: true as const, data: body }
  : { ok: false as const, message: String(body?.message ?? body?.error ?? `HTTP ${status}`) };

describe("the released app's join requests and invitations, answered by today's server", { skip: !HAVE_DB }, () => {
  let w: World, gateway: Gateway, server: Server, base = "";
  const people = new Set<string>();
  before(async () => {
    w = await bookingOwnerWorld("released_join");
    // The notice writer works only with the receipts that the migration runner writes (4387).
    for (const [filename, checksum] of migrationContracts) if (/^43(62|87)_/.test(filename)) await w.root.all(`INSERT INTO public.schema_migration_ledger(filename,checksum,applied_by)
      VALUES ($1,$2,'ci') ON CONFLICT(filename) DO UPDATE SET checksum=excluded.checksum, applied_by='ci'`, [filename, checksum]);
    gateway = await localGateway(w.url);
    _setTestClient(gatewayClient(gateway.origin, gateway.service, (token) => people.has(token) ? token : null), true);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { Object.assign(req, { log: { warn() {}, error() {}, debug() {}, info() {} } }); next(); });
    app.use("/api", requests, friends, trips, tripsExpansion, events);
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => { await w?.sweep(); });
  after(async () => {
    server?.closeAllConnections();
    if (server) await new Promise((r) => server.close(r));
    _clearTestClient();
    await gateway?.stop();
    await w?.close();
  });

  async function person(label: string) {
    const id = randomUUID();
    await w.root.all("INSERT INTO auth.users(id,email) VALUES ($1,$2)", [id, `${id}@example.invalid`]);
    await w.root.all(`INSERT INTO public.profiles(id,handle,name,date_of_birth) VALUES ($1,$2,$3,'1990-01-01')
      ON CONFLICT(id) DO UPDATE SET date_of_birth=excluded.date_of_birth`, [id, `${label}_${id.slice(0, 8)}`, label]);
    people.add(id);
    return id;
  }
  async function send(who: string, method: string, path: string, body?: Json, headers: Record<string, string> = {}): Promise<Answer> {
    const res = await fetch(`${base}${path}`, { method, headers: { Authorization: `Bearer ${who}`, ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: await res.json().catch(() => null) };
  }
  /** The requests of that app, for one signed-in person. */
  const released = (who: string) => {
    const json = { "Content-Type": "application/json" };
    const social = (type: string, id: string, action: string, body?: Json) => send(who, "POST", `/api/me/requests/${type}/${id}/${action}`, body, json).then(inbox);
    const write = (path: string, body?: Json, key?: string) => send(who, "POST", path, body, { ...(body ? json : {}), ...(key ? { "Idempotency-Key": key } : {}) }).then(trip);
    return {
      requests: async () => { const r = inbox(await send(who, "GET", "/api/me/requests")); assert.ok(r.ok, JSON.stringify(r)); return r.data.items as Json[]; },
      count: async () => { const r = inbox(await send(who, "GET", "/api/me/requests/count")); assert.ok(r.ok, JSON.stringify(r)); return r.data.count as number; },
      accept: (type: string, id: string) => social(type, id, "accept"),
      decline: (type: string, id: string) => social(type, id, "decline"),
      cancel: (type: string, id: string, inviteeId?: string) => social(type, id, "cancel", type === "trip_invite" ? { inviteeId } : undefined),
      // src/services/friends.ts, behind the buttons on a profile (useFriends.ts): the same answers by another address, read the same way.
      friend: (id: string, action: "accept" | "decline" | "cancel") => send(who, "POST", `/api/friend-requests/${id}/${action}`, undefined, json).then(inbox),
      circle: (id: string, action: "accept" | "decline") => send(who, "POST", `/api/circle-invites/${id}/${action}`, undefined, json).then(inbox),
      invitation: (id: string, action: "accept" | "decline") => send(who, "POST", `/api/trips/${id}/${action}-invite`, undefined, json),
      queue: async () => { const r = await send(who, "GET", "/api/trips/join-requests"); assert.equal(r.status, 200, JSON.stringify(r)); return r.body.requests as Json[]; },
      ask: (id: string) => write(`/api/trips/${id}/join-request`, {}),
      // intentKey("join-approve:<request>") as that app makes it; the same key again after a reply that never came.
      approve: (id: string, request: string, key = `join-approve:${request}:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 10)}`) => write(`/api/trips/${id}/join-requests/${request}/approve`, undefined, key),
      refuse: (id: string, request: string) => write(`/api/trips/${id}/join-requests/${request}/decline`),
      withdraw: (id: string, request: string) => write(`/api/trips/${id}/join-requests/${request}/cancel`),
      askEvent: (id: string, message?: string) => send(who, "POST", `/api/events/${id}/requests`, { message }, json).then(event),
      eventQueue: async (id: string) => { const r = event(await send(who, "GET", `/api/events/${id}/requests`, undefined, json)); assert.ok(r.ok, JSON.stringify(r)); return r.data.requests as Json[]; },
      inviteTo: (id: string, guest: string) => send(who, "POST", `/api/events/${id}/invite`, { userId: guest }, json).then(event),
      answerInvite: (id: string, invite: string, action: "accept" | "decline") => send(who, "POST", `/api/events/${id}/invites/${invite}/${action}`, undefined, json).then(event),
      takeOffer: (id: string) => send(who, "POST", `/api/events/${id}/waitlist/accept`, undefined, json).then(event),
      review: (id: string, guest: string, action: "approve" | "deny") => send(who, "PATCH", `/api/events/${id}/requests/${guest}`, { action }, json).then(event),
    };
  };
  const newTrip = (owner: string) => w.root.one<string>(`INSERT INTO public.trips(owner_id,title,destination_city,visibility,allow_join_requests,status)
    VALUES ($1,'Night market','Lisbon','public',true,'planning') RETURNING id`, [owner]);
  const seat = (id: string, who: string) => w.root.all<{ role: string; status: string }>("SELECT role, status FROM public.trip_members WHERE trip_id=$1 AND user_id=$2", [id, who]);
  const asked = (id: string, who: string) => w.root.all<{ id: string; status: string }>("SELECT id, status FROM public.trip_join_requests WHERE trip_id=$1 AND user_id=$2", [id, who]);
  /** Since when an approval holds this open request, or null. */
  const mark = (request: string) => w.root.one<Date | null>("SELECT reviewed_at FROM public.trip_join_requests WHERE id=$1", [request]);
  /** The notices of one person. The routes store them after they answered, so the first one is waited for. */
  async function told(who: string) {
    for (let n = 0; ; n++) {
      const seen = await w.root.all<{ event_type: string }>("SELECT event_type FROM public.notifications WHERE user_id=$1 ORDER BY created_at", [who]);
      if (seen.length > 0 || n === 200) return seen.map((r) => r.event_type);
      await new Promise((r) => setTimeout(r, 25));
    }
  }
  /** Until this many answers wait for a held row: each of them has read the request, and none has answered it. */
  async function waiting(n: number) {
    for (let i = 0; i < 400; i++) {
      if (await w.root.one<number>("SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'") === n) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.fail(`${n} answers never waited for the held row`);
  }
  const kernel = (on: boolean) => w.root.all("INSERT INTO public.feature_flags(flag,enabled) VALUES ('trip_kernel_enabled',$1) ON CONFLICT(flag) DO UPDATE SET enabled=excluded.enabled", [on]);

  for (const on of [false, true]) describe(`trip kernel ${on ? "on" : "off"}`, () => {
    before(async () => { await kernel(on); });

    async function pending() {
      const owner = await person("owner"), guest = await person("guest"), id = await newTrip(owner);
      const sent = await released(guest).ask(id);
      assert.ok(sent.state === "done" && sent.data.status === "pending" && typeof sent.data.requestId === "string", JSON.stringify(sent));
      return { owner, guest, id, request: sent.data.requestId as string };
    }
    type Pending = Awaited<ReturnType<typeof pending>>;

    it("a join request is asked once, listed, and approved once, also when the approval is sent again with its key", async () => {
      const { owner, guest, id, request } = await pending();
      // That app has no other way to learn the id of its own request: it asks again.
      const again = await released(guest).ask(id);
      assert.ok(again.state === "done" && again.data.requestId === request, JSON.stringify(again));
      const [row, ...more] = await released(owner).queue();
      assert.equal(more.length, 0);
      assert.deepEqual([row!.id, row!.tripId, row!.status, row!.user?.id, typeof row!.createdAt], [request, id, "pending", guest, "string"]);

      const key = `join-approve:${request}:first`;
      const approved = await released(owner).approve(id, request, key);
      assert.equal(approved.state, "done", JSON.stringify(approved));
      assert.deepEqual(await seat(id, guest), [{ role: "member", status: "accepted" }]);
      assert.deepEqual(await released(owner).approve(id, request, key), { state: "refused", reason: "invalid_state_transition", detail: "Request is already approved" });
      assert.deepEqual([await seat(id, guest), await asked(id, guest), await released(owner).queue()], [[{ role: "member", status: "accepted" }], [{ id: request, status: "approved" }], []]);
      const member = await released(guest).ask(id);
      assert.ok(member.state === "done" && member.data.status === "already_member", JSON.stringify(member));
      assert.deepEqual(await told(guest), ["trip.join_approved"]);
    });

    it("a decline and a withdrawal are confirmed, seat nobody, and a withdrawn request can be asked again", async () => {
      const no = await pending();
      assert.equal((await released(no.owner).refuse(no.id, no.request)).state, "done");
      assert.deepEqual([await seat(no.id, no.guest), await asked(no.id, no.guest)], [[], [{ id: no.request, status: "declined" }]]);
      assert.deepEqual(await told(no.guest), ["trip.join_declined"]);

      const off = await pending();
      assert.equal((await released(off.guest).withdraw(off.id, off.request)).state, "done");
      assert.deepEqual([await seat(off.id, off.guest), await released(off.owner).queue()], [[], []]);
      const back = await released(off.guest).ask(off.id);
      assert.ok(back.state === "done" && back.data.status === "pending", JSON.stringify(back));
      assert.equal((await released(off.owner).approve(off.id, back.data.requestId)).state, "done");
      assert.equal((await seat(off.id, off.guest)).length, 1);
    });

    it("an answer that comes too late, or from somebody else, is a refusal that app can show, and changes nothing", async () => {
      type Act = (p: Pending) => Promise<ReturnType<typeof trip>>;
      const approve: Act = (p) => released(p.owner).approve(p.id, p.request);
      const refuse: Act = (p) => released(p.owner).refuse(p.id, p.request);
      const withdraw: Act = (p) => released(p.guest).withdraw(p.id, p.request);
      const cases: Array<[string, Act, Act[]]> = [["approved", approve, [refuse, withdraw]], ["declined", refuse, [approve, withdraw]], ["cancelled", withdraw, [approve, refuse]]];
      for (const [status, first, late] of cases) {
        const p = await pending(), done = await first(p);
        assert.equal(done.state, "done", JSON.stringify(done));
        const left = [await seat(p.id, p.guest), await asked(p.id, p.guest)];
        for (const then of late) assert.deepEqual(await then(p), { state: "refused", reason: "invalid_state_transition", detail: `Request is already ${status}` });
        assert.deepEqual([await seat(p.id, p.guest), await asked(p.id, p.guest)], left, status);
      }
      const p = await pending(), stranger = released(await person("stranger"));
      for (const act of [stranger.approve, stranger.refuse, stranger.withdraw]) {
        for (const request of [p.request, randomUUID()]) {
          const r = await act(p.id, request);
          assert.equal(r.state, "refused", JSON.stringify(r));
        }
      }
      assert.deepEqual([await seat(p.id, p.guest), await asked(p.id, p.guest)], [[], [{ id: p.request, status: "pending" }]]);
    });

    for (const late of ["refuse", "withdraw"] as const) it(`an approval that is stored first is not undone by a ${late === "refuse" ? "decline" : "withdrawal"} that read the request before it`, async () => {
      const p = await pending();
      const lock = await w.hold("SELECT 1 FROM public.trip_join_requests WHERE id=$1 FOR UPDATE", [p.request]);
      const first = released(p.owner).approve(p.id, p.request);
      let then: ReturnType<ReturnType<typeof released>["refuse"]>;
      try {
        await waiting(1);
        then = released(late === "refuse" ? p.owner : p.guest)[late](p.id, p.request);
        await waiting(2);
      } finally { await lock.release(); }
      const approved = await first;
      assert.equal(approved.state, "done", JSON.stringify(approved));
      assert.deepEqual(await then, { state: "refused", reason: "invalid_state_transition", detail: "Request is already approved" });
      assert.deepEqual([(await seat(p.id, p.guest)).length, await asked(p.id, p.guest), await told(p.guest)], [1, [{ id: p.request, status: "approved" }], ["trip.join_approved"]]);
    });

    for (const late of ["refuse", "withdraw"] as const) it(`a ${late === "refuse" ? "decline" : "withdrawal"} that comes while an approval is giving the seat is refused, and everybody is told the same`, async () => {
      const p = await pending();
      const lock = await w.hold("SELECT 1 FROM public.trips WHERE id=$1 FOR UPDATE", [p.id]); // the seat needs the trip
      let first: ReturnType<ReturnType<typeof released>["approve"]>;
      try {
        first = released(p.owner).approve(p.id, p.request);
        await waiting(1);
        // A decline that is confirmed notes that on the trip, and would wait for it here.
        const then = released(late === "refuse" ? p.owner : p.guest)[late](p.id, p.request), waits = new Promise((r) => setTimeout(r, 5_000, "it is not refused"));
        assert.deepEqual(await Promise.race([then, waits]),
          { state: "refused", reason: "invalid_state_transition", detail: "Request is already being approved" });
      } finally { await lock.release(); }
      const approved = await first;
      assert.equal(approved.state, "done", JSON.stringify(approved));
      assert.deepEqual([(await seat(p.id, p.guest)).length, await asked(p.id, p.guest), await told(p.guest)], [1, [{ id: p.request, status: "approved" }], ["trip.join_approved"]]);
    });

    it("an approval that comes while another one is giving the seat ends in one seat and one notice", async () => {
      const p = await pending(), second = await person("second");
      await w.root.all("INSERT INTO public.trip_members(trip_id,user_id,role,status) VALUES ($1,$2,'co_host','accepted')", [p.id, second]);
      const lock = await w.hold("SELECT 1 FROM public.trips WHERE id=$1 FOR UPDATE", [p.id]);
      let both: Array<ReturnType<ReturnType<typeof released>["approve"]>>;
      try {
        both = [released(p.owner).approve(p.id, p.request)];
        await waiting(1);
        both.push(released(second).approve(p.id, p.request));
        await waiting(2);
      } finally { await lock.release(); }
      const answers = await Promise.all(both);
      assert.ok(answers.some((a) => a.state === "done"), JSON.stringify(answers));
      // With the kernel the later one hears that the person is on the trip already.
      for (const a of answers) assert.ok(a.state === "done" || (on && a.state === "refused" && a.reason === "TRIP_PARTICIPANT_ALREADY_EXISTS"), JSON.stringify(answers));
      assert.deepEqual([await seat(p.id, p.guest), await asked(p.id, p.guest), await told(p.guest)], [[{ role: "member", status: "accepted" }], [{ id: p.request, status: "approved" }], ["trip.join_approved"]]);
    });

    it("a seat that is refused opens the request again: it can be withdrawn, and approved when there is room", async () => {
      for (const then of ["withdraw", "approve"] as const) {
        const p = await pending();
        await w.root.all("UPDATE public.trips SET max_members=1 WHERE id=$1", [p.id]);
        if (await w.root.one("SELECT count(*)::int FROM public.trip_members WHERE trip_id=$1", [p.id]) === 0) await w.root.all("INSERT INTO public.trip_members(trip_id,user_id,role,status) VALUES ($1,$2,'owner','accepted')", [p.id, p.owner]);
        const full = await released(p.owner).approve(p.id, p.request);
        assert.equal(full.state, "refused", JSON.stringify(full));
        assert.deepEqual([await seat(p.id, p.guest), await asked(p.id, p.guest), await mark(p.request)], [[], [{ id: p.request, status: "pending" }], null]);
        await w.root.all("UPDATE public.trips SET max_members=NULL WHERE id=$1", [p.id]);
        const done = then === "withdraw" ? await released(p.guest).withdraw(p.id, p.request) : await released(p.owner).approve(p.id, p.request);
        assert.equal(done.state, "done", JSON.stringify(done));
        assert.equal((await seat(p.id, p.guest)).length, then === "approve" ? 1 : 0);
      }
    });

    /** The trip has no seat left. */
    const noRoom = async (p: Pending) => {
      if (await w.root.one("SELECT count(*)::int FROM public.trip_members WHERE trip_id=$1 AND user_id=$2", [p.id, p.owner]) === 0) await w.root.all("INSERT INTO public.trip_members(trip_id,user_id,role,status) VALUES ($1,$2,'owner','accepted')", [p.id, p.owner]);
      await w.root.all("UPDATE public.trips SET max_members=(SELECT count(*) FROM public.trip_members WHERE trip_id=$1) WHERE id=$1", [p.id]);
    };
    const coHost = async (p: Pending) => {
      const second = await person("second");
      await w.root.all("INSERT INTO public.trip_members(trip_id,user_id,role,status) VALUES ($1,$2,'co_host','accepted')", [p.id, second]);
      return second;
    };

    for (const [then, number] of [["withdraw", 2], ["refuse", 3]] as const) it(`${number} approvals at once whose seats are all refused open the request again: it can be ${then === "withdraw" ? "withdrawn" : "declined"}`, async () => {
      const p = await pending(), hosts = [p.owner];
      while (hosts.length < number) hosts.push(await coHost(p));
      await noRoom(p);
      const lock = await w.hold("SELECT 1 FROM public.trips WHERE id=$1 FOR UPDATE", [p.id]);
      const all: Array<ReturnType<ReturnType<typeof released>["approve"]>> = [];
      try {
        for (const host of hosts) {
          all.push(released(host).approve(p.id, p.request));
          await waiting(all.length);
        }
      } finally { await lock.release(); }
      const answers = await Promise.all(all);
      assert.ok(answers.every((a) => a.state === "refused"), JSON.stringify(answers));
      assert.deepEqual([await seat(p.id, p.guest), await asked(p.id, p.guest), await mark(p.request)], [[], [{ id: p.request, status: "pending" }], null]);
      assert.equal((await released(then === "refuse" ? p.owner : p.guest)[then](p.id, p.request)).state, "done");
    });

    it("a seat that the database refuses for another reason than a full trip opens the request again", async () => {
      const p = await pending();
      await w.root.all(`CREATE FUNCTION public.no_seat_${on ? "on" : "off"}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no seat' USING ERRCODE='55000'; END $$`);
      await w.root.all(`CREATE TRIGGER no_seat BEFORE INSERT ON public.trip_members FOR EACH ROW WHEN (NEW.user_id='${p.guest}') EXECUTE FUNCTION public.no_seat_${on ? "on" : "off"}()`);
      try {
        const no = await released(p.owner).approve(p.id, p.request);
        assert.equal(no.state === "refused" && no.reason, on ? "TRIP_KERNEL_UNAVAILABLE" : "db_error", JSON.stringify(no));
      } finally { await w.root.all("DROP TRIGGER no_seat ON public.trip_members"); }
      assert.deepEqual([await seat(p.id, p.guest), await asked(p.id, p.guest), await mark(p.request)], [[], [{ id: p.request, status: "pending" }], null]);
      assert.equal((await released(p.guest).withdraw(p.id, p.request)).state, "done");
    });

    it("an approval that read the mark of another one, which is gone when it wants to go on from it, is not told that there is no request", async () => {
      for (const left of ["open", "marked again", "cancelled", "removed"] as const) {
        const p = await pending();
        const marked = "date_trunc('milliseconds',now())+interval '1 microsecond'"; // by one approval
        await w.root.all(`UPDATE public.trip_join_requests SET reviewed_at=${marked} WHERE id=$1`, [p.request]);
        const other = await w.session("owner");
        await other.all("BEGIN");
        await other.all(left === "removed" ? "DELETE FROM public.trip_join_requests WHERE id=$1"
          : `UPDATE public.trip_join_requests SET ${{ open: "reviewed_at=NULL", "marked again": `reviewed_at=${marked}+interval '5 milliseconds'`, cancelled: "status='cancelled'" }[left]} WHERE id=$1`, [p.request]);
        const approval = released(p.owner).approve(p.id, p.request);
        await waiting(1);
        await other.all("COMMIT");
        const answer = await approval;
        if (left === "open" || left === "marked again") assert.equal(answer.state, "done", JSON.stringify(answer));
        else assert.deepEqual(answer, left === "removed" ? { state: "refused", reason: "not_found", detail: "Join request not found" }
          : { state: "refused", reason: "invalid_state_transition", detail: "Request is already cancelled" });
        assert.equal((await seat(p.id, p.guest)).length, left === "open" || left === "marked again" ? 1 : 0, left);
      }
    });

    /** The host's approval runs in an API process of its own, which is killed at the seat: before the database hears of it, or after it was stored. */
    async function killedAtTheSeat(p: Pending, when: "before" | "after", key: string) {
      let reached!: () => void;
      const at = new Promise<void>((r) => { reached = r; });
      const between = http.createServer((req, res) => void (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const path = new URL(req.url!, "http://127.0.0.1").pathname;
        const isSeat = req.method === "POST" && (path === "/rpc/trip_kernel_execute" || path === "/trip_members");
        if (isSeat && when === "before") return reached();
        const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !["host", "connection", "content-length", "accept-encoding"].includes(k))) as Record<string, string>;
        const answer = await fetch(`${gateway.origin}${req.url}`, { method: req.method, headers, redirect: "error", ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) });
        const body = Buffer.from(await answer.arrayBuffer());
        if (isSeat) return reached();
        const type = answer.headers.get("content-type"), range = answer.headers.get("content-range");
        res.writeHead(answer.status, { ...(type ? { "content-type": type } : {}), ...(range ? { "content-range": range } : {}) });
        res.end(body);
      })().catch(() => res.destroy()));
      between.listen(0, "127.0.0.1");
      await once(between, "listening");
      const origin = `http://127.0.0.1:${(between.address() as AddressInfo).port}`;
      const child = fork(new URL("./tripInvitationApiProcess.ts", import.meta.url), [], { execArgv: ["--import", "tsx/esm"], stdio: ["ignore", "ignore", "inherit", "ipc"],
        env: { PATH: process.env["PATH"], HOME: process.env["HOME"], TMPDIR: process.env["TMPDIR"], NODE_ENV: "test", LOG_LEVEL: "silent", SUPABASE_URL: "http://127.0.0.1:9", SUPABASE_SERVICE_ROLE_KEY: "dummy", TRIP_INVITATION_LOCAL_ORIGIN: origin } });
      try {
        const ready = once(child, "message"), gone = once(child, "exit").then(() => assert.fail("the API process ended on its own"));
        gone.catch(() => {});
        child.send({ origin, service: gateway.service, actor: p.owner, drop: false });
        const { port } = ((await Promise.race([ready, gone])) as [{ port: number }])[0];
        const lost = assert.rejects(fetch(`http://127.0.0.1:${port}/api/trips/${p.id}/join-requests/${p.request}/approve`, { method: "POST", headers: { Authorization: `Bearer ${p.owner}`, "Idempotency-Key": key } }), "no answer reached the host");
        await Promise.race([at, gone]);
        await stopped(child, "SIGKILL");
        await lost;
      } finally {
        await stopped(child, "SIGKILL");
        between.closeAllConnections();
        await new Promise((r) => between.close(r));
      }
    }
    const longAgo = (request: string) => w.root.all("UPDATE public.trip_join_requests SET reviewed_at=now()-interval '11 minutes' WHERE id=$1", [request]);

    for (const when of ["before", "after"] as const) it(`an approval whose process is killed ${when} the seat is stored is finished by the next one, with the same key or another`, async () => {
      for (const again of ["the same key", "another key"]) {
        const p = await pending(), key = `join-approve:${p.request}:killed`;
        await killedAtTheSeat(p, when, key);
        assert.deepEqual([(await seat(p.id, p.guest)).length, await asked(p.id, p.guest)], [when === "after" ? 1 : 0, [{ id: p.request, status: "pending" }]]);
        assert.deepEqual((await released(p.owner).queue()).map((r) => r.id), [p.request], "the host still sees it");
        const detail = when === "after" ? "Request is already approved" : "Request is already being approved";
        assert.deepEqual(await released(p.guest).withdraw(p.id, p.request), { state: "refused", reason: "invalid_state_transition", detail });
        assert.deepEqual(await released(p.owner).refuse(p.id, p.request), { state: "refused", reason: "invalid_state_transition", detail });
        const done = again === "the same key" ? await released(p.owner).approve(p.id, p.request, key) : await released(p.owner).approve(p.id, p.request);
        assert.equal(done.state, "done", JSON.stringify(done));
        assert.deepEqual([await seat(p.id, p.guest), await asked(p.id, p.guest), await told(p.guest), await released(p.owner).queue()],
          [[{ role: "member", status: "accepted" }], [{ id: p.request, status: "approved" }], ["trip.join_approved"], []]);
      }
    });

    it("a refused approval does not make the hold of a killed one longer, however often and by whomever it is sent", async () => {
      const p = await pending(), second = await coHost(p);
      await killedAtTheSeat(p, "before", `join-approve:${p.request}:killed`);
      await noRoom(p);
      const since = await mark(p.request);
      assert.ok(since);
      for (const by of [[p.owner], [second], [p.owner, second]]) {
        const answers = await Promise.all(by.map((who) => released(who).approve(p.id, p.request)));
        assert.ok(answers.every((a) => a.state === "refused"), JSON.stringify(answers));
        assert.deepEqual([await mark(p.request), await asked(p.id, p.guest)], [since, [{ id: p.request, status: "pending" }]]);
      }
      assert.deepEqual(await released(p.guest).withdraw(p.id, p.request), { state: "refused", reason: "invalid_state_transition", detail: "Request is already being approved" });
      await longAgo(p.request);
      const full = await released(p.owner).approve(p.id, p.request);
      assert.deepEqual([full.state, await mark(p.request)], ["refused", null], "the killed one is over, and this one was refused");
      assert.equal((await released(p.guest).withdraw(p.id, p.request)).state, "done");
    });

    it("an approval that was killed long ago holds nobody: without a seat the request can be withdrawn or declined, with one it is approved", async () => {
      for (const act of ["withdraw", "refuse"] as const) {
        const none = await pending();
        await killedAtTheSeat(none, "before", `join-approve:${none.request}:killed`);
        await longAgo(none.request);
        assert.equal((await released(act === "refuse" ? none.owner : none.guest)[act](none.id, none.request)).state, "done");
        assert.deepEqual([await seat(none.id, none.guest), (await asked(none.id, none.guest))[0]!.status], [[], act === "refuse" ? "declined" : "cancelled"]);
        const seated = await pending();
        await killedAtTheSeat(seated, "after", `join-approve:${seated.request}:killed`);
        await longAgo(seated.request);
        assert.deepEqual(await released(act === "refuse" ? seated.owner : seated.guest)[act](seated.id, seated.request), { state: "refused", reason: "invalid_state_transition", detail: "Request is already approved" });
        assert.equal((await seat(seated.id, seated.guest)).length, 1);
      }
    });

    /** One request of the route to the database goes wrong: the nth that `is` this one. `stored`: the database carries it out, and only the reply is lost. Otherwise the database gives up. */
    async function goingWrong<T>(nth: number, is: (method: string, path: string) => boolean, stored: boolean, act: () => Promise<T>): Promise<T> {
      const real = globalThis.fetch;
      let seen = 0;
      globalThis.fetch = (async (url: any, init?: any) => {
        if (!String(url).startsWith(gateway.origin) || !is(init?.method ?? "GET", new URL(String(url)).pathname) || ++seen !== nth) return real(url, init);
        if (!stored) return Response.json({ code: "57014", message: "canceling statement due to statement timeout", details: null, hint: null }, { status: 500 });
        await (await real(url, init)).text();
        throw new TypeError("fetch failed");
      }) as typeof fetch;
      try { return await act(); } finally { globalThis.fetch = real; assert.ok(seen >= nth, "the request that goes wrong was sent"); }
    }

    it("an approval that cannot see if there is a seat keeps the sign that a killed one may have given it", async () => {
      for (const act of ["withdraw", "refuse"] as const) {
        const p = await pending();
        await killedAtTheSeat(p, "after", `join-approve:${p.request}:killed`);
        await longAgo(p.request);
        const since = await mark(p.request);
        let marked = false; // the seat is read once more after the approval has marked the request
        const answer = await goingWrong(1, (method, path) => { marked ||= method === "PATCH" && path === "/trip_join_requests"; return marked && method === "GET" && path === "/trip_members"; }, false, () => released(p.owner).approve(p.id, p.request));
        assert.notEqual(answer.state, "done", JSON.stringify(answer));
        assert.deepEqual([(await seat(p.id, p.guest)).length, await mark(p.request)], [1, since]);
        assert.deepEqual(await released(act === "refuse" ? p.owner : p.guest)[act](p.id, p.request), { state: "refused", reason: "invalid_state_transition", detail: "Request is already approved" });
        assert.equal((await released(p.owner).approve(p.id, p.request)).state, "done");
      }
    });

    it("an approval whose own mark was stored without a reply does not go on holding the request", async () => {
      for (const found of ["no mark", "an old mark", "a mark"] as const) {
        const p = await pending();
        if (found !== "no mark") await w.root.all(`UPDATE public.trip_join_requests SET reviewed_at=date_trunc('milliseconds',now())+interval '1 microsecond'-interval '${found === "a mark" ? 1 : 11} minutes' WHERE id=$1`, [p.request]);
        const since = await mark(p.request);
        const answer = await goingWrong(1, (method, path) => method === "PATCH" && path === "/trip_join_requests", true, () => released(p.owner).approve(p.id, p.request));
        assert.equal(answer.state === "refused" && answer.reason, "db_error", JSON.stringify(answer));
        assert.deepEqual([await seat(p.id, p.guest), await mark(p.request)], [[], since], found);
        const withdrawn = await released(p.guest).withdraw(p.id, p.request);
        if (found === "a mark") assert.deepEqual(withdrawn, { state: "refused", reason: "invalid_state_transition", detail: "Request is already being approved" });
        else assert.equal(withdrawn.state, "done", JSON.stringify(withdrawn));
      }
    });

    it("a trip invitation is accepted, declined or cancelled without a revision or a key", async () => {
      async function invited() {
        const owner = await person("owner"), guest = await person("guest"), id = await newTrip(owner);
        await w.root.all("INSERT INTO public.trip_members(trip_id,user_id,role,status) VALUES ($1,$2,'invited','invited')", [id, guest]);
        const [item, ...more] = await released(guest).requests();
        assert.equal(more.length, 0);
        assert.deepEqual([item!.id, item!.type, item!.direction, item!.status, item!.actor?.id, item!.targetName], [id, "trip_invite", "incoming", "invited", owner, "Night market"]);
        assert.equal(await released(guest).count(), 1);
        return { owner, guest, id };
      }
      const kind = (r: ReturnType<typeof inbox>) => r.ok ? r.data : r.errorKind;
      const yes = await invited();
      assert.deepEqual(await released(yes.guest).accept("trip_invite", yes.id), { ok: true, data: { status: "member", tripId: yes.id } });
      const member = await seat(yes.id, yes.guest);
      assert.deepEqual(member.map((m) => m.role), ["member"]);
      for (const late of [await released(yes.guest).accept("trip_invite", yes.id), await released(yes.guest).decline("trip_invite", yes.id)]) {
        assert.deepEqual(late, { ok: false, errorKind: "invalid_payload", message: "Trip membership is already 'member'" });
      }
      assert.deepEqual([await seat(yes.id, yes.guest), await released(yes.guest).count()], [member, 0]);

      const no = await invited();
      assert.deepEqual(await released(no.guest).decline("trip_invite", no.id), { ok: true, data: { status: "declined", tripId: no.id } });
      assert.deepEqual([await seat(no.id, no.guest), await released(no.guest).requests()], [[], []]);
      assert.deepEqual(await released(no.guest).accept("trip_invite", no.id), { ok: false, errorKind: "not_found", message: "Trip invite not found" });

      const off = await invited();
      assert.deepEqual((await released(off.owner).requests()).map((r) => [r.id, r.direction]), [[`${off.id}|${off.guest}`, "outgoing"]]);
      assert.equal(kind(await released(off.guest).cancel("trip_invite", off.id, off.guest)), "forbidden");
      assert.deepEqual(await released(off.owner).cancel("trip_invite", off.id, off.guest), { ok: true, data: { status: "cancelled", tripId: off.id, inviteeId: off.guest } });
      assert.deepEqual([await seat(off.id, off.guest), kind(await released(off.guest).accept("trip_invite", off.id))], [[], "not_found"]);
    });
  });

  for (const on of [false, true]) it(`a trip invitation is accepted or declined on the trip's own page, trip kernel ${on ? "on" : "off"}`, async () => {
    await kernel(on);
    async function invited() {
      const owner = await person("owner"), guest = await person("guest"), id = await newTrip(owner);
      await w.root.all("INSERT INTO public.trip_members(trip_id,user_id,role,status) VALUES ($1,$2,'invited','invited')", [id, guest]);
      return { guest, id };
    }
    const yes = await invited(), accepted = await released(yes.guest).invitation(yes.id, "accept");
    assert.deepEqual([place(accepted), inbox(accepted)], ["done", { ok: true, data: { status: "accepted", tripId: yes.id, role: "member" } }]);
    const member = await seat(yes.id, yes.guest);
    assert.deepEqual(member.map((m) => m.role), ["member"]);
    assert.equal(place(await released(yes.guest).invitation(yes.id, "accept")), "Already a member");
    const late = await released(yes.guest).invitation(yes.id, "decline");
    assert.deepEqual([place(late), inbox(late)], ["Cannot decline — you are already a member", { ok: false, errorKind: "invalid_payload", message: "Cannot decline — you are already a member" }]);
    assert.deepEqual(await seat(yes.id, yes.guest), member);

    const no = await invited(), declined = await released(no.guest).invitation(no.id, "decline");
    assert.deepEqual([place(declined), inbox(declined)], ["done", { ok: true, data: { status: "declined", tripId: no.id } }]);
    for (const action of ["accept", "decline"] as const) {
      const none = await released(no.guest).invitation(no.id, action);
      assert.deepEqual([place(none), inbox(none)], ["No invitation found for this trip", { ok: false, errorKind: "not_found", message: "No invitation found for this trip" }]);
    }
    assert.deepEqual(await seat(no.id, no.guest), []);
  });

  it("friend requests and circle invitations on a profile: each answer is confirmed, and the other person's is refused", async () => {
    const say = (r: ReturnType<typeof inbox>) => r.ok ? r.data.status : r.errorKind;
    for (const [action, said, stored] of [["accept", "friends", "accepted"], ["decline", "declined", "declined"], ["cancel", "cancelled", "cancelled"]] as const) {
      const from = await person("from"), to = await person("to");
      const id = await w.root.one<string>("INSERT INTO public.friend_requests(requester_id,recipient_id,status) VALUES ($1,$2,'pending') RETURNING id", [from, to]);
      const status = () => w.root.one("SELECT status FROM public.friend_requests WHERE id=$1", [id]);
      const [mine, other] = action === "cancel" ? [from, to] : [to, from];
      assert.deepEqual([say(await released(other).friend(id, action)), await status()], ["forbidden", "pending"], action);
      assert.deepEqual([say(await released(mine).friend(id, action)), await status()], [said, stored], action);
      // The same answer again (the first reply was lost) is confirmed again; another one is refused.
      for (const [who, late] of [[to, "accept"], [to, "decline"], [from, "cancel"]] as const) {
        const repeat = await released(who).friend(id, late);
        if (late === action) assert.equal(say(repeat), said, `${action} again`);
        else assert.deepEqual(repeat, { ok: false, errorKind: "invalid_payload", message: `Request is already ${stored}` });
      }
      assert.deepEqual([await status(), await w.root.one("SELECT count(*)::int FROM public.user_friendships WHERE user_a IN ($1,$2) AND user_b IN ($1,$2)", [from, to])], [stored, action === "accept" ? 1 : 0]);
    }
    for (const [action, stored] of [["accept", "accepted"], ["decline", "declined"]] as const) {
      const owner = await person("owner"), to = await person("to");
      const id = await w.root.one<string>("INSERT INTO public.circle_invites(owner_id,recipient_id,status) VALUES ($1,$2,'pending') RETURNING id", [owner, to]);
      const left = async () => [await w.root.one("SELECT status FROM public.circle_invites WHERE id=$1", [id]), await w.root.one("SELECT count(*)::int FROM public.circle_memberships WHERE user_id=$1 AND other_id=$2", [owner, to])];
      assert.deepEqual([say(await released(owner).circle(id, action)), await left()], ["forbidden", ["pending", 0]], action);
      assert.equal(say(await released(to).circle(id, action)), stored);
      const after = [stored, action === "accept" ? 1 : 0];
      assert.deepEqual(await left(), after);
      assert.notEqual(say(await released(to).circle(id, action === "accept" ? "decline" : "accept")), action === "accept" ? "declined" : "accepted");
      assert.deepEqual(await left(), after, `after ${action}`);
    }
  });

  it("friend requests and circle invitations: each answer is confirmed, and a later one changes nothing", async () => {
    const kinds = {
      friend_request: { table: "friend_requests", from: "requester_id", said: "friends", joined: "SELECT count(*)::int FROM public.user_friendships WHERE user_a IN ($1,$2) AND user_b IN ($1,$2)" },
      circle_invite: { table: "circle_invites", from: "owner_id", said: "accepted", joined: "SELECT count(*)::int FROM public.circle_memberships WHERE user_id=$1 AND other_id=$2" },
    } as const;
    const stored = { accept: "accepted", decline: "declined", cancel: "cancelled" } as const;
    for (const type of ["friend_request", "circle_invite"] as const) {
      const k = kinds[type];
      const status = (id: string) => w.root.one<string>(`SELECT status FROM public.${k.table} WHERE id=$1`, [id]);
      for (const action of ["accept", "decline", "cancel"] as const) {
        const what = `${type} ${action}`, from = await person("from"), to = await person("to"), joined = action === "accept" ? 1 : 0;
        const id = await w.root.one<string>(`INSERT INTO public.${k.table}(${k.from},recipient_id,status) VALUES ($1,$2,'pending') RETURNING id`, [from, to]);
        assert.deepEqual((await released(to).requests()).map((r) => [r.id, r.type, r.direction, r.status, r.actor?.id]), [[id, type, "incoming", "pending", from]]);
        const [mine, other] = action === "cancel" ? [from, to] : [to, from];
        const wrong = await released(other)[action](type, id);
        assert.deepEqual([wrong.ok ? "ok" : wrong.errorKind, await status(id)], ["forbidden", "pending"], `${what} by the other person`);
        const answer = await released(mine)[action](type, id);
        assert.deepEqual([answer.ok, answer.ok ? answer.data.status : answer], [true, action === "accept" ? k.said : stored[action]], what);
        const left = [stored[action], joined];
        assert.deepEqual([await status(id), await w.root.one(k.joined, [from, to])], left, what);
        // The same answer again is confirmed again. The owner's cancel of a circle invitation does not learn of a decline
        // (lib/circleStanding.ts, closeCircleInvite). Everything else is refused as already answered.
        const closed = action !== "accept" && (type === "circle_invite" || action === "cancel"), said = (r: ReturnType<typeof inbox>) => r.ok ? r.data.status : r.errorKind;
        assert.deepEqual([said(await released(to).decline(type, id)), said(await released(from).cancel(type, id))],
          [action === "decline" ? "declined" : "invalid_payload", closed ? "cancelled" : "invalid_payload"], `after ${what}`);
        assert.deepEqual([await status(id), await w.root.one(k.joined, [from, to])], left, `after ${what}`);
      }
    }
  });

  for (const door of ["inbox", "profile"] as const) for (const [first, then] of [["accept", "cancel"], ["accept", "decline"], ["cancel", "accept"], ["decline", "accept"], ["cancel", "decline"], ["decline", "cancel"]] as const) {
    it(`a friend request on the ${door}: ${first} is stored first, and ${then}, which had read it as open, changes nothing`, async () => {
      const stored = { accept: "accepted", decline: "declined", cancel: "cancelled" } as const;
      const from = await person("from"), to = await person("to");
      const id = await w.root.one<string>("INSERT INTO public.friend_requests(requester_id,recipient_id,status) VALUES ($1,$2,'pending') RETURNING id", [from, to]);
      const answer = (action: keyof typeof stored) => {
        const app = released(action === "cancel" ? from : to);
        return door === "inbox" ? app[action]("friend_request", id) : app.friend(id, action);
      };
      const lock = await w.hold("SELECT 1 FROM public.friend_requests WHERE id=$1 FOR UPDATE", [id]);
      let one: ReturnType<typeof answer>, two: ReturnType<typeof answer>;
      try {
        one = answer(first);
        await waiting(1);
        two = answer(then);
        await waiting(2);
      } finally { await lock.release(); }
      const confirmed = await one;
      assert.deepEqual([confirmed.ok, confirmed.ok ? confirmed.data.status : confirmed], [true, first === "accept" ? "friends" : stored[first]]);
      assert.deepEqual(await two, { ok: false, errorKind: "invalid_payload", message: `Request is already ${stored[first]}` });
      assert.deepEqual([
        await w.root.one("SELECT status FROM public.friend_requests WHERE id=$1", [id]),
        await w.root.one("SELECT count(*)::int FROM public.user_friendships WHERE $1 IN (user_a,user_b) AND $2 IN (user_a,user_b)", [from, to]),
        await w.root.one("SELECT count(*)::int FROM public.user_interaction_cooldowns WHERE user_id=$1 AND target_user_id=$2 AND cooldown_type='friend_request'", [from, to]),
      ], [stored[first], first === "accept" ? 1 : 0, first === "decline" ? 1 : 0]);
    });
  }

  for (const before of ["declined", "cancelled"] as const) for (const between of ["accepted", "declined", "cancelled", "pending"] as const) {
    it(`a friend request that was ${before} is sent again: an answer that is stored meanwhile (${between}) stands`, async () => {
      const from = await person("from"), to = await person("to");
      const id = await w.root.one<string>("INSERT INTO public.friend_requests(requester_id,recipient_id,status,updated_at) VALUES ($1,$2,$3,now()-interval '1 day') RETURNING id", [from, to, before]);
      const other = await w.session("owner");
      await other.all("BEGIN");
      await other.all("UPDATE public.friend_requests SET status=$2, updated_at=now() WHERE id=$1", [id, between]);
      if (between === "accepted") await other.all("INSERT INTO public.user_friendships(user_a,user_b,accepted_request_id) VALUES (least($1::uuid,$2::uuid),greatest($1::uuid,$2::uuid),$3)", [from, to, id]); // an accept stores both
      const again = send(from, "POST", `/api/users/${to}/friend-request`, undefined, { "Content-Type": "application/json" });
      await waiting(1);
      await other.all("COMMIT");
      const answer = await again;
      assert.equal(await w.root.one("SELECT status FROM public.friend_requests WHERE id=$1", [id]), between, JSON.stringify(answer));
      assert.deepEqual([answer.status, answer.body.requestId ?? answer.body.error, answer.body.status ?? answer.body.message], between === "accepted" ? [200, id, "friends"]
        : between === "pending" ? [200, id, "outgoing_pending"] : [400, "invalid_payload", `Request is already ${between}`]);
    });
  }

  it("a declined or withdrawn friend request that nobody answered meanwhile is sent again", async () => {
    for (const before of ["declined", "cancelled"]) for (const updated of ["now()", "NULL"]) {
      const from = await person("from"), to = await person("to");
      const id = await w.root.one<string>(`INSERT INTO public.friend_requests(requester_id,recipient_id,status,updated_at) VALUES ($1,$2,$3,${updated}) RETURNING id`, [from, to, before]);
      const answer = await send(from, "POST", `/api/users/${to}/friend-request`, undefined, { "Content-Type": "application/json" });
      assert.deepEqual([answer.status, answer.body.status, answer.body.reactivated], [200, "outgoing_pending", true], JSON.stringify(answer));
      assert.equal(await w.root.one("SELECT status FROM public.friend_requests WHERE id=$1", [id]), "pending");
    }
  });

  it("two people who ask each other: a request that is withdrawn meanwhile makes nobody friends, and the new one waits for its answer", async () => {
    const from = await person("from"), to = await person("to");
    const id = await w.root.one<string>("INSERT INTO public.friend_requests(requester_id,recipient_id,status) VALUES ($1,$2,'pending') RETURNING id", [from, to]);
    const lock = await w.hold("SELECT 1 FROM public.friend_requests WHERE id=$1 FOR UPDATE", [id]);
    let cancelled: ReturnType<ReturnType<typeof released>["friend"]>, asked: Promise<Answer>;
    try {
      cancelled = released(from).friend(id, "cancel");
      await waiting(1);
      asked = send(to, "POST", `/api/users/${from}/friend-request`, undefined, { "Content-Type": "application/json" });
      await waiting(2);
    } finally { await lock.release(); }
    assert.equal((await cancelled).ok, true);
    const answer = await asked;
    assert.deepEqual([answer.status, answer.body.status], [201, "outgoing_pending"], JSON.stringify(answer));
    assert.deepEqual([
      await w.root.all("SELECT requester_id, status FROM public.friend_requests WHERE $1 IN (requester_id,recipient_id) ORDER BY status", [from]),
      await w.root.one("SELECT count(*)::int FROM public.user_friendships WHERE $1 IN (user_a,user_b)", [from]),
    ], [[{ requester_id: from, status: "cancelled" }, { requester_id: to, status: "pending" }], 0]);
  });

  it("a host of the released app approves and denies who asked to come to an event", async () => {
    const host = await person("host"), yes = await person("yes"), no = await person("no"), nobody = await person("nobody"), late = await person("late");
    const id = await w.root.one<string>(`INSERT INTO public.events(host_id,title,state,visibility,waitlist_enabled,max_attendees,starts_at,ends_at)
      VALUES ($1,'Quiz','open','invite_only',false,1,now()+interval '1 day',now()+interval '26 hours') RETURNING id`, [host]);
    for (const guest of [yes, no, late]) {
      assert.deepEqual(await released(guest).askEvent(id, guest === yes ? "May I come?" : undefined), { ok: true, data: { ok: true, status: "pending" } });
    }
    const queued = (await released(host).eventQueue(id)).map((r) => [r.userId, r.status, r.message, r.user?.id].join()).sort();
    assert.deepEqual(queued, [[yes, "pending", "May I come?", yes].join(), [no, "pending", null, no].join(), [late, "pending", null, late].join()].sort());
    const going = async () => (await w.root.all<{ user_id: string }>("SELECT user_id FROM public.event_rsvps WHERE event_id=$1 AND status='going'", [id])).map((r) => r.user_id);
    const request = (guest: string) => w.root.one<string | null>("SELECT status FROM public.event_join_requests WHERE event_id=$1 AND user_id=$2", [id, guest]);

    assert.equal((await released(yes).review(id, no, "approve")).ok, false, "a guest is no host");
    const approved = await released(host).review(id, yes, "approve");
    assert.deepEqual([approved.ok, approved.ok ? [approved.data.ok, approved.data.action] : approved], [true, [true, "approve"]]);
    const denied = await released(host).review(id, no, "deny");
    assert.deepEqual([denied.ok, denied.ok ? [denied.data.ok, denied.data.action] : denied], [true, [true, "deny"]]);
    // A second host with an older list, or the same one on another phone, denies who was approved: the answer stands, and so does the seat.
    const second = await person("second");
    await w.root.all("INSERT INTO public.event_roles(event_id,user_id,role) VALUES ($1,$2,'moderator')", [id, second]);
    for (const late of [second, host]) assert.deepEqual(await released(late).review(id, yes, "deny"), { ok: false, message: "Request is already approved" });
    assert.deepEqual([await going(), await request(yes)], [[yes], "approved"]);
    // A denial that is sent again, after a reply that never came, is confirmed again.
    assert.equal((await released(second).review(id, no, "deny")).ok, true);
    assert.deepEqual(await w.root.all("SELECT reviewed_by FROM public.event_join_requests WHERE event_id=$1 AND user_id=$2", [id, no]), [{ reviewed_by: host }]);
    assert.deepEqual(await released(host).review(id, nobody, "deny"), { ok: false, message: "No pending join request from this user" });
    assert.deepEqual(await released(host).review(id, nobody, "approve"), { ok: false, message: "No pending join request from this user" });
    // The one seat is taken: the request is approved, and nobody is seated over the limit.
    const full = await released(host).review(id, late, "approve");
    assert.deepEqual([full.ok, full.ok ? full.data.status : full], [true, "approved_pending_capacity"]);
    assert.deepEqual([await going(), await request(yes), await request(no), await request(late), await released(host).eventQueue(id)], [[yes], "approved", "denied", "approved", []]);
  });

  it("an invitation to an event is accepted or declined, and an offer from the waiting list is taken", async () => {
    const host = await person("host"), yes = await person("yes"), no = await person("no"), stranger = await person("stranger");
    const newEvent = (seats: number) => w.root.one<string>(`INSERT INTO public.events(host_id,title,state,visibility,waitlist_enabled,max_attendees,starts_at,ends_at)
      VALUES ($1,'Quiz','open',$2,true,$3,now()+interval '1 day',now()+interval '26 hours') RETURNING id`, [host, seats === 5 ? "invite_only" : "public", seats]);
    const id = await newEvent(5);
    const rsvp = (event: string, who: string) => w.root.one<string | null>("SELECT max(status) FROM public.event_rsvps WHERE event_id=$1 AND user_id=$2", [event, who]);
    const invited = async (guest: string) => {
      const sent = await released(host).inviteTo(id, guest);
      assert.ok(sent.ok && typeof sent.data.inviteId === "string", JSON.stringify(sent));
      return sent.data.inviteId as string;
    };
    const closed = { ok: false, message: "Invite is no longer pending" };

    const first = await invited(yes);
    assert.deepEqual(await released(stranger).answerInvite(id, first, "accept"), { ok: false, message: "This invite is not for you" });
    const accepted = await released(yes).answerInvite(id, first, "accept");
    assert.deepEqual([accepted.ok, accepted.ok ? accepted.data.ok : accepted, await rsvp(id, yes)], [true, true, "going"]);
    assert.deepEqual(await released(yes).answerInvite(id, first, "accept"), accepted); // the same answer again after a lost reply
    assert.deepEqual(await released(yes).answerInvite(id, first, "decline"), closed);
    const second = await invited(no);
    const declined = await released(no).answerInvite(id, second, "decline");
    assert.deepEqual([declined.ok, declined.ok ? declined.data.ok : declined], [true, true]);
    assert.deepEqual(await released(no).answerInvite(id, second, "accept"), closed);
    assert.deepEqual([await rsvp(id, yes), await rsvp(id, no)], ["going", null]);

    const small = await newEvent(1), next = await person("next"), waits = await person("waits");
    await w.root.all("INSERT INTO public.event_waitlist(event_id,user_id,position,offer_expires_at) VALUES ($1,$2,1,now()+interval '1 hour'), ($1,$3,2,NULL)", [small, next, waits]);
    assert.deepEqual(await released(waits).takeOffer(small), { ok: false, message: "No spot offer is pending for you" });
    assert.deepEqual(await released(stranger).takeOffer(small), { ok: false, message: "Not on waitlist for this event" });
    for (const again of [1, 2]) assert.deepEqual(await released(next).takeOffer(small), { ok: true, data: { status: "going", eventId: small } }, `answer ${again}`);
    assert.deepEqual([await rsvp(small, next), await rsvp(small, waits)], ["going", null]);
  });
});
