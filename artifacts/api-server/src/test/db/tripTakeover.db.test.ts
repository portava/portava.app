/**
 * PROPOSED: a trip whose organizer deleted the account is taken over by somebody on it
 * (fixtures/tripTakeoverProposal.sql), through the routes the app calls, on a real PostgreSQL built from the migration
 * chain. The organizer really goes: the identity is deleted, and the database does the rest.
 *
 * EVERY ASSERTION READS THE TABLES (CONTRIBUTING.md, "verify the resulting STATE"). A refusal has to leave the trip, its
 * members, its events and the open question exactly as they were. The control asks before the proposal is installed.
 *
 * All names are invented.
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import express from "express";
import { _setTestClient } from "../../lib/http.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { logger } from "../../lib/logger.js";
import { adminTripTakeover, tripTakeover } from "../../routes/tripTakeover.js";
import { openPressedLayoverDb, PRESSED_SKIP_REASON, type PressedDb, type PressedUser } from "./pressedLayoverDb.js";
import { lit } from "./postgrestSqlBridge.js";
import { fixture } from "./proposalFixtures.js";

type Json = Record<string, any>;
const LAYER = fixture("tripTakeoverProposal"), UNDO = fixture("tripTakeoverRollbackProposal");
const KERNEL = "SELECT md5(pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure)) AS text";
const WHY = "their organizer has left";

describe("PROPOSED: a trip without an organizer is taken over", { skip: PRESSED_SKIP_REASON }, () => {
  let db: PressedDb, server: Server, base: string, admin: PressedUser, other: PressedUser, stranger: PressedUser, kernelBefore: string;

  before(async () => {
    db = await openPressedLayoverDb();
    [admin, other, stranger] = [await db.seedUser("takeover-admin"), await db.seedUser("takeover-second-admin"), await db.seedUser("takeover-stranger")];
    await db.exec(`UPDATE public.profiles SET role = 'admin' WHERE id IN (${lit(admin.id)}, ${lit(other.id)})`);
    await db.setFlag("trip_kernel_enabled", true);
    kernelBefore = (await db.query<{ text: string }>(KERNEL))[0]!.text;
    _setTestClient(db.client, true); _setTestServiceClient(db.client);
    const app = express();
    app.use((req, _res, next) => { (req as any).log = logger; next(); });
    app.use(express.json());
    app.use("/trips/:tripId/takeover", tripTakeover);
    app.use(adminTripTakeover);
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  after(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    _setTestClient(null, false); _setTestServiceClient(null);
    await db?.close();
  });
  beforeEach(() => db.exec("DELETE FROM public.trip_organizer_offers; UPDATE public.trips SET status = 'archived' WHERE owner_id IS NULL"));

  // ── the world ──────────────────────────────────────────────────────────────

  async function send(method: string, path: string, as: PressedUser, body?: unknown): Promise<{ status: number; body: Json }> {
    const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${as.token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as Json };
  }
  async function kernel(trip: string, actor: string, type: string, payload: object): Promise<Json> {
    const { data, error } = await db.client.rpc("trip_kernel_execute" as any, { p_command: { command_id: randomUUID(), idempotency_key: randomUUID(), trip_id: trip, actor_user_id: actor, actor_role: "user", type, payload } } as any);
    assert.equal(error, null, JSON.stringify(error));
    return data as Json;
  }
  interface Left { trip: string; ben: PressedUser; cam: PressedUser }
  /** A trip with Ben and Cam on it, made through the ordinary commands. Its organizer then deletes the account. */
  async function deserted({ leaves = true, crew = true } = {}): Promise<Left & { host: string }> {
    const [host, ben, cam] = [await db.seedUser("takeover-host"), await db.seedUser("takeover-ben"), await db.seedUser("takeover-cam")], trip = randomUUID();
    assert.equal((await kernel(trip, host.id, "CREATE_TRIP", { title: "Synthetic crossing", destination_city: "Testhaven", visibility: "private" })).ok, true);
    if (crew) await db.exec([ben, cam].map((p) => `INSERT INTO public.trip_members(trip_id, user_id, role, status) VALUES (${lit(trip)}, ${lit(p.id)}, 'member', 'accepted')`).join(";"));
    if (leaves) {
      await db.exec(`DELETE FROM auth.users WHERE id = ${lit(host.id)}`);
      assert.deepEqual(await db.query(`SELECT t.owner_id, (SELECT count(*)::int FROM public.trip_members m WHERE m.trip_id = t.id AND m.role = 'owner') AS owners FROM public.trips t WHERE id = ${lit(trip)}`), [{ owner_id: null, owners: 0 }], "CONTROL: the trip is still there, and nobody organizes it");
    }
    return { trip, ben, cam, host: host.id };
  }
  /** Everything about a trip that a refusal must leave alone. */
  const world = async (trip: string) => JSON.stringify(await db.query(`SELECT (SELECT to_jsonb(t) FROM public.trips t WHERE id = ${lit(trip)}) AS trip,
    (SELECT jsonb_agg(to_jsonb(m) ORDER BY user_id) FROM public.trip_members m WHERE trip_id = ${lit(trip)}) AS members, (SELECT jsonb_agg(to_jsonb(o)) FROM public.trip_organizer_offers o WHERE trip = ${lit(trip)}) AS offers,
    (SELECT count(*)::int FROM public.trip_events WHERE trip_id = ${lit(trip)}) AS events`));
  const organizer = async (trip: string) => db.query(`SELECT t.owner_id AS owner, (SELECT jsonb_object_agg(m.user_id, m.role) FROM public.trip_members m WHERE m.trip_id = t.id) AS crew FROM public.trips t WHERE id = ${lit(trip)}`);
  const events = async (trip: string) => (await db.query<{ type: string; actor: string; payload: Json }>(`SELECT type, actor_user_id AS actor, payload_json AS payload FROM public.trip_events WHERE trip_id = ${lit(trip)} AND type LIKE 'trip.take%' ORDER BY sequence`));
  const notices = async (who: PressedUser) => db.query<Json>(`SELECT event_type, action_url, body FROM public.notifications WHERE user_id = ${lit(who.id)} AND event_type = 'trip.takeover_offered'`);
  const recorded = async (trip: string) => (await db.query<{ reason: string }>(`SELECT reason FROM public.admin_access_log WHERE record_id = ${lit(trip)} AND admin_id = ${lit(admin.id)} ORDER BY timestamp`)).map((r) => r.reason);

  const offer = (trip: string, successor: string, over: object = {}, as = admin) => send("POST", `/admin/trips/${trip}/organizer-offer`, as, { successor, reason: WHY, command: randomUUID(), ...over });
  const takeBack = (trip: string, successor: string, offered: string) => send("POST", `/admin/trips/${trip}/organizer-offer/withdraw`, admin, { successor, offer: offered, reason: WHY, command: randomUUID() });
  const asked = async (trip: string, who: PressedUser) => { const { status, body } = await send("GET", `/trips/${trip}/takeover`, who); assert.equal(status, 200, JSON.stringify(body)); return body.offer as string | null; };
  const reply = (trip: string, who: PressedUser, offered: string, action: "accept" | "decline", command = randomUUID()) => send("POST", `/trips/${trip}/takeover`, who, { offer: offered, action, command });
  async function askBen(t: Left): Promise<string> {
    const { status, body } = await offer(t.trip, t.ben.id);
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(await asked(t.trip, t.ben), body.offer, "CONTROL: he is asked");
    return body.offer;
  }
  const listed = async (as = admin) => (await send("GET", "/admin/trips/without-organizer", as)).body;

  // ── before it is installed ─────────────────────────────────────────────────

  it("CONTROL: without the proposal nobody is asked, the answers say so, and nothing is written", async () => {
    const t = await deserted(), was = await world(t.trip);
    assert.deepEqual(await listed(), { available: false, deserted: 0, trips: [], next: null });
    const { status, body } = await offer(t.trip, t.ben.id);
    assert.deepEqual([status, body.error], [404, "feature_disabled"]);
    assert.equal(await asked(t.trip, t.ben), null);
    assert.equal((await reply(t.trip, t.ben, randomUUID(), "accept")).status, 404);
    assert.equal(await world(t.trip), was);
    assert.deepEqual(await notices(t.ben), []);
  });

  // ── and after ──────────────────────────────────────────────────────────────

  describe("installed", () => {
    before(() => db.exec(LAYER));
    after(async () => {
      const t = await deserted(), offered = await askBen(t);
      assert.equal((await reply(t.trip, t.ben, offered, "accept")).status, 200);
      const was = await world(t.trip);
      await db.exec(UNDO);
      assert.equal((await db.query<{ text: string }>(KERNEL))[0]!.text, kernelBefore, "the rollback gives the kernel back to the letter");
      assert.deepEqual(await db.query("SELECT proname FROM pg_proc WHERE proname IN ('trip_lacks_organizer', 'trip_takeover_candidate', 'trip_takeover_offer', 'trips_without_organizer')"), []);
      assert.equal(await world(t.trip), was, "and who took a trip over stays its organizer");
    });

    it("somebody on the trip is asked, says yes, and can do what only an organizer can", async () => {
      const t = await deserted();
      await db.exec(`UPDATE public.trip_members SET role = 'co_host' WHERE trip_id = ${lit(t.trip)} AND user_id = ${lit(t.cam.id)}`);
      assert.equal((await kernel(t.trip, t.ben.id, "UPDATE_TRIP", { patch: { title: "Mine" } })).reason, "TRIP_AUTH_NOT_OWNER", "CONTROL: before that nobody can");
      const { available, trips } = await listed();
      assert.deepEqual([available, trips.map((row: Json) => [row.id, row.people.map((p: Json) => p.id), row.asked])], [true, [[t.trip, [t.cam.id, t.ben.id], null]]], "the co-host is named first");

      const offered = await askBen(t);
      assert.deepEqual([await asked(t.trip, t.cam), await asked(t.trip, stranger)], [null, null], "nobody else is told that he is asked");
      assert.deepEqual((await listed()).trips[0].asked, { offer: offered, successor: t.ben.id });
      const [notice, ...more] = await notices(t.ben);
      assert.deepEqual([notice!.action_url, more.length], [`/trip/${t.trip}`, 0]);
      assert.doesNotMatch(notice!.body, /Synthetic|crossing/);
      assert.deepEqual((await organizer(t.trip))[0], { owner: null, crew: { [t.ben.id]: "member", [t.cam.id]: "co_host" } }, "being asked changes nothing yet");

      const { status, body } = await reply(t.trip, t.ben, offered, "accept");
      assert.deepEqual([status, body.organizer], [200, true]);
      assert.deepEqual(await organizer(t.trip), [{ owner: t.ben.id, crew: { [t.ben.id]: "owner", [t.cam.id]: "co_host" } }]);
      assert.deepEqual([await asked(t.trip, t.ben), (await listed()).trips], [null, []]);
      assert.equal((await kernel(t.trip, t.ben.id, "UPDATE_TRIP", { patch: { title: "Mine now" } })).ok, true);
      assert.deepEqual(await db.query(`SELECT title FROM public.trips WHERE id = ${lit(t.trip)}`), [{ title: "Mine now" }]);
      const log = await events(t.trip);
      assert.deepEqual(log.map(({ type, actor }) => [type, actor]), [["trip.takeover_offered", admin.id], ["trip.taken_over", t.ben.id]]);
      assert.doesNotMatch(JSON.stringify(log), new RegExp(WHY), "the crew can read these, and not why the administrator asked");
      assert.deepEqual(await recorded(t.trip), [`asked somebody on the trip to take it over: ${WHY}`]);
    });

    it("a snapshot of the trip names the new organizer as well", async () => {
      const t = await deserted(), offered = await askBen(t);
      assert.equal((await reply(t.trip, t.ben, offered, "accept")).status, 200);
      const folded = await db.query<{ state: Json }>(`WITH RECURSIVE e AS (SELECT to_jsonb(v) AS event, row_number() OVER (ORDER BY sequence) AS n FROM public.trip_events v WHERE trip_id = ${lit(t.trip)} AND type LIKE 'trip.take%'),
        f AS (SELECT 0::bigint AS n, ${lit(JSON.stringify({ crew_summary: { [t.ben.id]: { role: "member", status: "accepted" }, [t.cam.id]: { role: "member", status: "accepted" } } }))}::jsonb AS state
          UNION ALL SELECT e.n, public.trip_snapshot_fold(f.state, e.event) FROM f JOIN e ON e.n = f.n + 1) SELECT state FROM f ORDER BY n DESC LIMIT 1`);
      assert.deepEqual([folded[0]!.state.crew_summary, folded[0]!.state.unfolded], [{ [t.ben.id]: { role: "owner", status: "accepted" }, [t.cam.id]: { role: "member", status: "accepted" } }, undefined]);
    });

    it("whoever says no keeps their place, and somebody else can be asked", async () => {
      const t = await deserted(), offered = await askBen(t);
      assert.equal((await reply(t.trip, t.ben, offered, "decline")).status, 200);
      assert.deepEqual(await organizer(t.trip), [{ owner: null, crew: { [t.ben.id]: "member", [t.cam.id]: "member" } }]);
      const was = await world(t.trip);
      assert.deepEqual((await reply(t.trip, t.ben, offered, "accept")).body.reason, "TRIP_TAKEOVER_OFFER_GONE", "a no cannot be turned into a yes");
      assert.equal(await world(t.trip), was);
      const second = (await offer(t.trip, t.cam.id)).body.offer;
      assert.equal((await reply(t.trip, t.cam, second, "accept")).status, 200);
      assert.equal(((await organizer(t.trip))[0] as Json).owner, t.cam.id);
    });

    it("a question that was taken back, or put to somebody else, cannot be answered any more", async () => {
      const t = await deserted(), first = await askBen(t);
      assert.deepEqual((await takeBack(t.trip, t.ben.id, first)).body, { withdrawn: true });
      const second = await askBen(t), between = await world(t.trip);
      assert.equal((await reply(t.trip, t.ben, first, "accept")).body.reason, "TRIP_TAKEOVER_OFFER_GONE", "not even while he is asked again");
      assert.equal(await world(t.trip), between);
      assert.equal((await offer(t.trip, t.cam.id)).status, 200);
      const was = await world(t.trip);
      for (const old of [first, second]) assert.equal((await reply(t.trip, t.ben, old, "accept")).body.reason, "TRIP_TAKEOVER_OFFER_GONE");
      assert.equal((await takeBack(t.trip, t.ben.id, second)).body.reason, "TRIP_TAKEOVER_OFFER_GONE");
      assert.equal(await world(t.trip), was);
    });

    it("only the person who was asked can answer", async () => {
      const t = await deserted(), offered = await askBen(t), was = await world(t.trip);
      assert.equal((await reply(t.trip, t.cam, offered, "accept")).body.reason, "TRIP_TAKEOVER_OFFER_GONE");
      assert.equal((await reply(t.trip, stranger, offered, "accept")).status, 403);
      assert.equal((await reply(t.trip, admin, offered, "accept")).status, 403);
      assert.equal(await world(t.trip), was);
    });

    it("the same request sent twice asks once and answers once", async () => {
      const t = await deserted(), command = randomUUID();
      for (let n = 0; n < 2; n++) assert.deepEqual((await offer(t.trip, t.ben.id, { command })).body, { offer: command, successor: t.ben.id, told: true });
      assert.deepEqual([(await events(t.trip)).length, (await notices(t.ben)).length], [1, 1]);
      const answered = randomUUID();
      for (let n = 0; n < 2; n++) assert.equal((await reply(t.trip, t.ben, command, "accept", answered)).status, 200);
      assert.deepEqual((await events(t.trip)).map(({ type }) => type), ["trip.takeover_offered", "trip.taken_over"]);
    });

    const set = (what: string) => (t: Left) => `UPDATE public.trip_members SET ${what} WHERE trip_id = ${lit(t.trip)} AND user_id = ${lit(t.ben.id)}`;
    const MAY_NOT: Array<[string, (t: Left) => string]> = [
      ["has only been invited", set("role = 'invited', status = 'invited'")],
      ["only looks on", set("role = 'viewer'")],
      ["has left", set("status = 'left'")],
      ["is kept only as a record", set(`permissions = '{"access":"retained_record_only"}'`)],
      ["is not on it any more", (t) => `DELETE FROM public.trip_members WHERE trip_id = ${lit(t.trip)} AND user_id = ${lit(t.ben.id)}`],
      ["has paused the account", (t) => `UPDATE public.profiles SET account_status = 'deactivated' WHERE id = ${lit(t.ben.id)}`],
      ["is suspended", (t) => `INSERT INTO public.user_account_states(user_id, state) VALUES (${lit(t.ben.id)}, 'suspended')`],
      ["may not host", (t) => `INSERT INTO public.trust_restrictions(user_id, restriction_type, reason) VALUES (${lit(t.ben.id)}, 'hosting', 'synthetic')`],
    ];
    it("nobody is asked who could not organize it, and a question ends when that becomes so", async () => {
      for (const [what, sql] of MAY_NOT) {
        const before = await deserted();
        await db.exec(sql(before));
        const was = await world(before.trip), { status, body } = await offer(before.trip, before.ben.id);
        assert.deepEqual([status, body.reason], [409, "TRIP_TAKEOVER_NOT_ELIGIBLE"], what);
        assert.equal(await world(before.trip), was, what);
        assert.deepEqual((await listed()).trips.find((row: Json) => row.id === before.trip).people.map((p: Json) => p.id), [before.cam.id], `${what}: not suggested`);

        const later = await deserted(), offered = await askBen(later);
        await db.exec(sql(later));
        const then = await world(later.trip);
        assert.notEqual((await reply(later.trip, later.ben, offered, "accept")).status, 200, what);
        assert.equal(await world(later.trip), then, what);
        assert.equal((await listed()).trips.find((row: Json) => row.id === later.trip).asked, null, `${what}: the list does not call it open`);
      }
    });

    it("a block with somebody else on the trip rules out both, because the other one would lose the trip", async () => {
      const block = (from: string, to: string) => `INSERT INTO public.blocks(blocker_id, blocked_id) VALUES (${lit(from)}, ${lit(to)})`;
      const suggested = async (trip: string) => (await listed()).trips.find((row: Json) => row.id === trip)?.people.map((p: Json) => p.id).sort();
      for (const back of [false, true]) {
        const t = await deserted(), dee = await db.seedUser("takeover-dee"), [from, to] = back ? [t.cam.id, t.ben.id] : [t.ben.id, t.cam.id];
        await db.exec(`INSERT INTO public.trip_members(trip_id, user_id, role, status) VALUES (${lit(t.trip)}, ${lit(dee.id)}, 'member', 'accepted'); ${block(t.ben.id, stranger.id)} ON CONFLICT DO NOTHING`);
        const offered = await askBen(t);
        assert.deepEqual(await suggested(t.trip), [t.ben.id, t.cam.id, dee.id].sort(), "CONTROL: a block with somebody who is not on it does not count");
        await db.exec(block(from, to));
        const was = await world(t.trip);
        assert.equal((await reply(t.trip, t.ben, offered, "accept")).body.reason, "TRIP_TAKEOVER_OFFER_GONE");
        assert.equal((await offer(t.trip, t.cam.id)).body.reason, "TRIP_TAKEOVER_NOT_ELIGIBLE");
        assert.equal(await world(t.trip), was);
        assert.deepEqual(await suggested(t.trip), [dee.id]);
      }
    });

    it("a question also ends with a new place on the trip, with the end of the trip, and with the office of who asked", async () => {
      const ends: Array<[string, (t: Left) => string, string]> = [
        ["they were off the trip in between", (t) => `DELETE FROM public.trip_members WHERE trip_id = ${lit(t.trip)} AND user_id = ${lit(t.ben.id)}; INSERT INTO public.trip_members(trip_id, user_id, role, status, created_at) VALUES (${lit(t.trip)}, ${lit(t.ben.id)}, 'member', 'accepted', now() + interval '1 second')`, "TRIP_TAKEOVER_OFFER_GONE"],
        ["the trip is over", (t) => `UPDATE public.trips SET status = 'completed' WHERE id = ${lit(t.trip)}`, "TRIP_HAS_ORGANIZER"],
        ["who asked is no administrator any more", () => `UPDATE public.profiles SET role = 'user' WHERE id = ${lit(admin.id)}`, "TRIP_TAKEOVER_OFFER_GONE"],
      ];
      for (const [what, sql, reason] of ends) {
        const t = await deserted(), offered = await askBen(t);
        await db.exec(sql(t));
        try {
          const was = await world(t.trip);
          assert.equal(await asked(t.trip, t.ben), null, what);
          assert.equal((await reply(t.trip, t.ben, offered, "accept")).body.reason, reason, what);
          assert.equal(await world(t.trip), was, what);
        } finally { await db.exec(`UPDATE public.profiles SET role = 'admin' WHERE id = ${lit(admin.id)}`); }
      }
    });

    it("a change of the plan does not end it", async () => {
      const t = await deserted(), offered = await askBen(t);
      assert.equal((await kernel(t.trip, t.cam.id, "ADD_PLAN", { title: "synthetic" })).ok, true);
      assert.equal(await asked(t.trip, t.ben), offered);
      assert.equal((await reply(t.trip, t.ben, offered, "accept")).status, 200);
      assert.equal(((await organizer(t.trip))[0] as Json).owner, t.ben.id);
    });

    it("a trip that has an organizer, or is over, is not up for this", async () => {
      const has = await deserted({ leaves: false }), over = await deserted();
      await db.exec(`UPDATE public.trips SET status = 'cancelled' WHERE id = ${lit(over.trip)}`);
      for (const t of [has, over]) {
        const was = await world(t.trip);
        assert.equal((await offer(t.trip, t.ben.id)).body.reason, "TRIP_HAS_ORGANIZER");
        assert.equal(await world(t.trip), was);
      }
      assert.deepEqual((await listed()).trips, []);
      // What an organizer offered before they left was theirs to offer, and is no administrator's question.
      const t = await deserted({ leaves: false }), version = (await db.query<Json>(`SELECT version FROM public.trips WHERE id = ${lit(t.trip)}`))[0]!.version, old = randomUUID();
      const handover = await db.client.rpc("trip_kernel_execute" as any, { p_command: { command_id: randomUUID(), idempotency_key: randomUUID(), trip_id: t.trip, actor_user_id: t.host, actor_role: "user", expected_trip_version: version, type: "ORGANIZER_HANDOVER", payload: { action: "offer", offer: old, successor: t.ben.id } } } as any);
      assert.equal((handover.data as Json).ok, true, JSON.stringify(handover));
      await db.exec(`DELETE FROM auth.users WHERE id = ${lit(t.host)}`);
      assert.equal(await asked(t.trip, t.ben), null);
      assert.equal((await reply(t.trip, t.ben, old, "accept")).body.reason, "TRIP_TAKEOVER_OFFER_GONE");
      assert.equal(((await organizer(t.trip))[0] as Json).owner, null);
    });

    it("only an administrator can ask, and not themselves", async () => {
      const t = await deserted();
      await db.exec(`INSERT INTO public.trip_members(trip_id, user_id, role, status) VALUES (${lit(t.trip)}, ${lit(admin.id)}, 'member', 'accepted')`);
      const was = await world(t.trip);
      assert.equal((await offer(t.trip, t.cam.id, {}, t.ben)).status, 403);
      assert.equal((await send("GET", "/admin/trips/without-organizer", t.ben)).status, 403);
      assert.equal((await offer(t.trip, admin.id)).body.reason, "TRIP_TAKEOVER_OWN_CASE");
      assert.equal(await world(t.trip), was);
      assert.equal((await offer(t.trip, admin.id, {}, other)).status, 200, "another administrator can");
    });

    it("what cannot be put on record is not carried out", async () => {
      const t = await deserted(), was = await world(t.trip);
      await db.exec("ALTER TABLE public.admin_access_log RENAME TO admin_access_log_away");
      try { assert.equal((await offer(t.trip, t.ben.id)).status, 503); }
      finally { await db.exec("ALTER TABLE public.admin_access_log_away RENAME TO admin_access_log"); }
      assert.equal(await world(t.trip), was);
      assert.deepEqual(await notices(t.ben), []);
    });

    it("nothing happens while the Trips kernel is switched off, and a question that cannot be read is not called none", async () => {
      const t = await deserted(), offered = await askBen(t), was = await world(t.trip);
      await db.setFlag("trip_kernel_enabled", false);
      try {
        for (const { status, body } of [await offer(t.trip, t.cam.id), await takeBack(t.trip, t.ben.id, offered), await reply(t.trip, t.ben, offered, "accept")]) assert.deepEqual([status, body.error], [404, "feature_disabled"]);
      } finally { await db.setFlag("trip_kernel_enabled", true); }
      const read = (await db.query<{ text: string }>("SELECT pg_get_functiondef('public.trip_takeover_offer(uuid,uuid)'::regprocedure) AS text"))[0]!.text;
      await db.exec("CREATE OR REPLACE FUNCTION public.trip_takeover_offer(p_trip uuid, p_person uuid) RETURNS uuid LANGUAGE plpgsql STABLE AS $$ BEGIN RAISE EXCEPTION 'synthetic outage'; END $$");
      try { assert.equal((await send("GET", `/trips/${t.trip}/takeover`, t.ben)).status, 503); assert.equal((await listed()).error, "degraded_unavailable"); }
      finally { await db.exec(read); }
      assert.equal(await world(t.trip), was);
    });

    it("an administrator sees fifty at a time, and how many trips nobody is left on", async () => {
      const t = await deserted(), empty = await deserted({ crew: false });
      const many = await db.seedUser("takeover-many");
      await db.exec(`INSERT INTO public.trips(owner_id, title, destination_city, destination_country, status) SELECT ${lit(many.id)}, 'Synthetic ' || n, 'Testhaven', 'Nowhere', 'planning' FROM generate_series(1, 60) n;
        INSERT INTO public.trip_members(trip_id, user_id, role, status) SELECT id, ${lit(t.ben.id)}, 'member', 'accepted' FROM public.trips WHERE owner_id = ${lit(many.id)}; DELETE FROM auth.users WHERE id = ${lit(many.id)}`);
      const seen: string[] = [];
      let after: string | null = null;
      do {
        const { body }: { body: Json } = await send("GET", `/admin/trips/without-organizer${after ? `?after=${after}` : ""}`, admin);
        assert.equal(body.deserted, 1);
        assert.ok(body.trips.length <= 50);
        seen.push(...body.trips.map((row: Json) => row.id)); after = body.next;
      } while (after);
      assert.deepEqual([seen.length, new Set(seen).size, seen.includes(t.trip), seen.includes(empty.trip)], [61, 61, true, false]);
    });
  });
});
