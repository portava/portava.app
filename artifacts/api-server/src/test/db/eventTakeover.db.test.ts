/**
 * PROPOSED: an event whose host deleted the account is taken over by somebody who is part of it
 * (fixtures/eventTakeoverProposal.sql), through the routes the app calls, on a real PostgreSQL built from the migration
 * chain. The twin of tripTakeover.db.test.ts. What the new host may do, and who can still open the event, is asked of
 * the event routes themselves.
 *
 * EVERY ASSERTION READS THE TABLES (CONTRIBUTING.md, "verify the resulting STATE"). A refusal has to leave the event, the
 * people on it, its log and the open question exactly as they were. The control asks before the proposal is installed.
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
import { adminEventTakeover, eventTakeover } from "../../routes/eventTakeover.js";
import eventsRouter from "../../routes/events.js";
import { openPressedLayoverDb, PRESSED_SKIP_REASON, type PressedDb, type PressedUser } from "./pressedLayoverDb.js";
import { lit } from "./postgrestSqlBridge.js";
import { fixture } from "./proposalFixtures.js";

type Json = Record<string, any>;
const LAYER = fixture("eventTakeoverProposal"), UNDO = fixture("eventTakeoverRollbackProposal");
const WHY = "their host has left";

describe("PROPOSED: an event without a host is taken over", { skip: PRESSED_SKIP_REASON }, () => {
  let db: PressedDb, server: Server, base: string, admin: PressedUser, other: PressedUser, stranger: PressedUser;

  before(async () => {
    db = await openPressedLayoverDb();
    [admin, other, stranger] = [await db.seedUser("host-takeover-admin"), await db.seedUser("host-takeover-second"), await db.seedUser("host-takeover-stranger")];
    await db.exec(`UPDATE public.profiles SET role = 'admin' WHERE id IN (${lit(admin.id)}, ${lit(other.id)})`);
    await db.setFlag("events_enabled", true); await db.setFlag("trust_engine_enabled", true);
    _setTestClient(db.client, true); _setTestServiceClient(db.client);
    const app = express();
    app.use((req, _res, next) => { (req as any).log = logger; next(); });
    app.use(express.json());
    app.use("/events/:eventId/takeover", eventTakeover);
    app.use(adminEventTakeover); app.use(eventsRouter);
    app.use((_err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => { res.status(503).json({ error: "thrown" }); });
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  after(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    _setTestClient(null, false); _setTestServiceClient(null);
    await db?.close();
  });
  beforeEach(() => db.exec("UPDATE public.events SET state = 'archived' WHERE host_id IS NULL"));

  // ── the world ──────────────────────────────────────────────────────────────

  async function send(method: string, path: string, as: PressedUser, body?: unknown): Promise<{ status: number; body: Json }> {
    const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${as.token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as Json };
  }
  interface Left { event: string; host: PressedUser; ben: PressedUser; cam: PressedUser; dee: PressedUser }
  const answers = (event: string, who: PressedUser, status: string) => `INSERT INTO public.event_rsvps(event_id, user_id, status) VALUES (${lit(event)}, ${lit(who.id)}, ${lit(status)})`;
  const helps = (event: string, who: PressedUser, role: string) => `INSERT INTO public.event_roles(event_id, user_id, role) VALUES (${lit(event)}, ${lit(who.id)}, ${lit(role)})`;
  /** A public event tomorrow. Ben is going, Cam helps as co-host, Dee may come. Its host then deletes the account. */
  async function deserted({ leaves = true, state = "open" } = {}): Promise<Left> {
    const [host, ben, cam, dee] = [await db.seedUser("event-host"), await db.seedUser("event-ben"), await db.seedUser("event-cam"), await db.seedUser("event-dee")], event = randomUUID();
    await db.exec(`INSERT INTO public.events(id, host_id, title, description, city, starts_at, visibility, state, circle_id) VALUES (${lit(event)}, ${lit(host.id)}, 'Synthetic walk', 'Meet at the synthetic door', 'Testhaven', now() + interval '1 day', 'public', 'open', ${lit(host.id)});
      ${helps(event, host, "host")}; ${answers(event, ben, "going")}; ${answers(event, dee, "maybe")}; ${helps(event, cam, "co_host")};
      INSERT INTO public.event_cohosts(event_id, user_id, added_by) VALUES (${lit(event)}, ${lit(cam.id)}, ${lit(host.id)}); UPDATE public.events SET state = ${lit(state)} WHERE id = ${lit(event)}`);
    if (leaves) {
      await db.exec(`DELETE FROM auth.users WHERE id = ${lit(host.id)}`);
      assert.deepEqual(await db.query(`SELECT host_id, visibility, (SELECT count(*)::int FROM public.event_roles r WHERE r.event_id = e.id AND r.role = 'host') AS hosts FROM public.events e WHERE id = ${lit(event)}`), [{ host_id: null, visibility: "public", hosts: 0 }], "CONTROL: the event is still there, and nobody hosts it");
    }
    return { event, host, ben, cam, dee };
  }
  const rows = (table: string, event: string, column = "event_id") => `(SELECT jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text) FROM public.${table} x WHERE ${column} = ${lit(event)})`;
  /** Everything about an event that a refusal must leave alone. */
  const world = async (event: string, installed = true) => JSON.stringify(await db.query(`SELECT ${rows("events", event, "id")} AS event, ${rows("event_roles", event)} AS roles, ${rows("event_cohosts", event)} AS cohosts,
    ${rows("event_rsvps", event)} AS answers, ${rows("event_activity_log", event)} AS log${installed ? `, ${rows("event_host_offers", event, "event")} AS offers` : ""}`));
  const state = async (event: string) => (await db.query<Json>(`SELECT host_id AS host, visibility, circle_id AS circle, (SELECT jsonb_object_agg(user_id, role) FROM public.event_roles WHERE event_id = e.id) AS roles,
    (SELECT count(*)::int FROM public.event_cohosts WHERE event_id = e.id) AS cohosts FROM public.events e WHERE id = ${lit(event)}`))[0]!;
  const log = async (event: string) => db.query<{ action: string; actor_id: string | null; metadata: Json }>(`SELECT action, actor_id, metadata FROM public.event_activity_log WHERE event_id = ${lit(event)} AND (action LIKE 'host_%' OR action = 'visibility_changed') ORDER BY created_at, action`);
  const notices = async (who: PressedUser) => db.query<Json>(`SELECT action_url, body FROM public.notifications WHERE user_id = ${lit(who.id)} AND event_type = 'event.takeover_offered'`);

  const offer = (event: string, successor: string, over: object = {}, as = admin) => send("POST", `/admin/events/${event}/host-offer`, as, { successor, reason: WHY, command: randomUUID(), ...over });
  const takeBack = (event: string, successor: string, offered: string) => send("POST", `/admin/events/${event}/host-offer/withdraw`, admin, { successor, offer: offered, reason: WHY });
  const asked = async (event: string, who: PressedUser) => { const { status, body } = await send("GET", `/events/${event}/takeover`, who); assert.equal(status, 200, JSON.stringify(body)); return body.offer as string | null; };
  const reply = (event: string, who: PressedUser, offered: string, action: "accept" | "decline") => send("POST", `/events/${event}/takeover`, who, { offer: offered, action });
  async function ask(t: Left, who = t.ben): Promise<string> {
    const { status, body } = await offer(t.event, who.id);
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(await asked(t.event, who), body.offer, "CONTROL: they are asked");
    return body.offer;
  }
  const listed = async (as = admin) => (await send("GET", "/admin/events/without-host", as)).body;
  const suggested = async (event: string) => (await listed()).events.find((row: Json) => row.id === event)?.people.map((p: Json) => p.id);

  // ── before it is installed ─────────────────────────────────────────────────

  it("CONTROL: without the proposal nobody is asked, the answers say so, and nothing is written", async () => {
    const t = await deserted(), was = await world(t.event, false);
    assert.deepEqual(await listed(), { available: false, deserted: 0, events: [], next: null });
    for (const { status, body } of [await offer(t.event, t.ben.id), await takeBack(t.event, t.ben.id, randomUUID()), await reply(t.event, t.ben, randomUUID(), "accept")]) assert.deepEqual([status, body.error], [404, "feature_disabled"]);
    assert.equal(await asked(t.event, t.ben), null);
    assert.equal(await world(t.event, false), was);
    assert.deepEqual(await notices(t.ben), []);
  });

  // ── and after ──────────────────────────────────────────────────────────────

  describe("installed", () => {
    before(() => db.exec(LAYER));
    after(async () => {
      const t = await deserted();
      assert.equal((await reply(t.event, t.ben, await ask(t), "accept")).status, 200);
      const was = await world(t.event, false);
      await db.exec(UNDO);
      assert.deepEqual(await db.query("SELECT proname FROM pg_proc WHERE proname IN ('event_lacks_host', 'event_takeover_candidate', 'event_takeover_offer', 'events_without_host', 'event_offer_host', 'event_take_over')"), []);
      assert.deepEqual(await db.query("SELECT to_regclass('public.event_host_offers') IS NULL AS gone"), [{ gone: true }]);
      assert.equal(await world(t.event, false), was, "and who took an event over stays its host");
    });

    it("somebody who is going is asked, says yes, and can do what only a host can", async () => {
      const t = await deserted();
      assert.equal((await send("PATCH", `/events/${t.event}`, t.ben, { title: "Mine" })).status, 403, "CONTROL: before that they cannot");
      assert.equal((await send("POST", `/events/${t.event}/cancel`, t.cam, {})).status, 403, "CONTROL: nor can the co-host cancel it");
      assert.deepEqual((await listed()).events.map((row: Json) => [row.id, row.people.map((p: Json) => [p.id, p.role]), row.others, row.asked]), [[t.event, [[t.cam.id, "co_host"], [t.ben.id, "guest"]], 0, null]], "who helps is named first, and who only may come is not");

      const offered = await ask(t);
      assert.deepEqual([await asked(t.event, t.cam), await asked(t.event, stranger)], [null, null], "nobody else is told that he is asked");
      const { offer: open, successor } = (await listed()).events[0].asked;
      assert.deepEqual([open, successor], [offered, t.ben.id]);
      const [notice, ...more] = await notices(t.ben);
      assert.deepEqual([notice!.action_url, more.length], [`/event/${t.event}`, 0]);
      assert.doesNotMatch(notice!.body, /Synthetic|walk/);
      assert.deepEqual(await state(t.event), { host: null, visibility: "public", circle: t.host.id, roles: { [t.cam.id]: "co_host" }, cohosts: 1 }, "being asked changes nothing yet");

      const { status, body } = await reply(t.event, t.ben, offered, "accept");
      assert.deepEqual([status, body], [200, { organizer: true }]);
      assert.deepEqual(await state(t.event), { host: t.ben.id, visibility: "invite_only", circle: null, roles: { [t.cam.id]: "co_host", [t.ben.id]: "host" }, cohosts: 1 });
      assert.deepEqual([await asked(t.event, t.ben), (await listed()).events], [null, []]);
      assert.equal((await send("PATCH", `/events/${t.event}`, t.ben, { title: "Mine now" })).status, 200);
      assert.deepEqual(await db.query(`SELECT title FROM public.events WHERE id = ${lit(t.event)}`), [{ title: "Mine now" }]);
      const entries = await log(t.event);
      assert.deepEqual(entries.map(({ action, actor_id }) => [action, actor_id]), [["host_takeover_offered", null], ["host_taken_over", t.ben.id], ["visibility_changed", t.ben.id]]);
      assert.deepEqual(entries[2]!.metadata, { from_visibility: "public", to_visibility: "invite_only", via: "takeover" });
      assert.doesNotMatch(JSON.stringify(entries), new RegExp(`${WHY}|${admin.id}`), "who helps can read these, and neither why nor by whom somebody was asked");
      assert.deepEqual((await db.query<{ reason: string }>(`SELECT reason FROM public.admin_access_log WHERE record_type = 'event' AND record_id = ${lit(t.event)} AND admin_id = ${lit(admin.id)}`)).map((r) => r.reason), [`asked somebody on the event to take it over: ${WHY}`]);
    });

    it("after that whoever is part of it opens it as before, and strangers only when the new host says so", async () => {
      const t = await deserted(), opens = async (who: PressedUser) => { const { status, body } = await send("GET", `/events/${t.event}`, who); return status === 200 && body.description === "Meet at the synthetic door"; };
      const all = async () => Promise.all([t.ben, t.cam, t.dee, stranger].map(opens));
      assert.deepEqual(await all(), [true, true, true, false], "CONTROL: without a host");
      assert.equal((await reply(t.event, t.ben, await ask(t), "accept")).status, 200);
      assert.deepEqual(await all(), [true, true, true, false]);
      assert.equal((await send("PATCH", `/events/${t.event}`, t.ben, { visibility: "public" })).status, 200);
      assert.deepEqual(await all(), [true, true, true, true]);
    });

    it("an event that a moderator has hidden stays hidden", async () => {
      const t = await deserted(), opened = async (e: Left) => (await send("PATCH", `/events/${e.event}`, e.ben, { visibility: "public" })).status, free = await deserted();
      await db.exec(`UPDATE public.events SET visibility = 'invite_only' WHERE id = ${lit(t.event)}; INSERT INTO public.event_activity_log(event_id, actor_id, action, metadata, created_at)
        VALUES (${lit(t.event)}, ${lit(admin.id)}, 'admin_hide', '{"from_visibility":"public","to_visibility":"invite_only"}', now() - interval '1 hour')`);
      for (const e of [t, free]) assert.equal((await reply(e.event, e.ben, await ask(e), "accept")).status, 200);
      assert.deepEqual([await opened(free), await opened(t)], [200, 409], "the new host opens one, and not the hidden one");
      assert.equal((await state(t.event)).visibility, "invite_only");
      assert.deepEqual((await log(t.event)).map(({ action }) => action), ["host_takeover_offered", "host_taken_over"]);
    });

    it("a co-host who takes over is host, and not a co-host as well", async () => {
      const t = await deserted();
      assert.equal((await reply(t.event, t.cam, await ask(t, t.cam), "accept")).status, 200);
      const { host, roles, cohosts } = await state(t.event);
      assert.deepEqual([host, roles, cohosts], [t.cam.id, { [t.cam.id]: "host" }, 0]);
    });

    it("whoever took it over can cancel it without a mark on their record, and any other host gets one", async () => {
      const marks = async (event: string) => db.query(`SELECT user_id FROM public.trust_events WHERE source_id = ${lit(event)} AND event_type = 'event_host_cancelled'`);
      const usual = await deserted({ leaves: false }), t = await deserted();
      assert.equal((await reply(t.event, t.ben, await ask(t), "accept")).status, 200);
      await db.exec(answers(t.event, stranger, "going"));
      assert.equal((await send("POST", `/events/${t.event}/cancel`, t.ben, {})).status, 200);
      assert.equal((await send("POST", `/events/${usual.event}/cancel`, usual.host, {})).status, 200);
      for (let n = 0; n < 40 && !(await marks(usual.event)).length; n++) await new Promise((resolve) => setTimeout(resolve, 50)); // written after the answer
      assert.deepEqual(await marks(usual.event), [{ user_id: usual.host.id }], "CONTROL");
      assert.deepEqual([await marks(t.event), await db.query(`SELECT state FROM public.events WHERE id = ${lit(t.event)}`)], [[], [{ state: "cancelled" }]]);
    });

    it("whoever says no keeps their place, and somebody else can be asked", async () => {
      const t = await deserted(), before = await state(t.event), offered = await ask(t);
      assert.deepEqual((await reply(t.event, t.ben, offered, "decline")).body, { organizer: false });
      assert.deepEqual([await state(t.event), await db.query(`SELECT status FROM public.event_rsvps WHERE event_id = ${lit(t.event)} AND user_id = ${lit(t.ben.id)}`)], [before, [{ status: "going" }]]);
      assert.doesNotMatch(JSON.stringify(await log(t.event)), new RegExp(t.ben.id), "the log does not say who said no");
      const was = await world(t.event);
      assert.equal((await reply(t.event, t.ben, offered, "accept")).body.reason, "EVENT_TAKEOVER_OFFER_GONE", "a no cannot be turned into a yes");
      assert.equal(await world(t.event), was);
      assert.equal((await reply(t.event, t.cam, await ask(t, t.cam), "accept")).status, 200);
      assert.equal((await state(t.event)).host, t.cam.id);
    });

    it("a question that was taken back, or put to somebody else, cannot be answered any more", async () => {
      const t = await deserted(), first = await ask(t);
      assert.deepEqual((await takeBack(t.event, t.ben.id, first)).body, { withdrawn: true });
      const second = await ask(t), between = await world(t.event);
      assert.equal((await reply(t.event, t.ben, first, "accept")).body.reason, "EVENT_TAKEOVER_OFFER_GONE", "not even while he is asked again");
      assert.equal(await world(t.event), between);
      assert.equal((await offer(t.event, t.cam.id)).status, 200);
      const was = await world(t.event);
      assert.equal((await reply(t.event, t.ben, second, "accept")).body.reason, "EVENT_TAKEOVER_OFFER_GONE");
      assert.equal((await takeBack(t.event, t.ben.id, second)).body.reason, "EVENT_TAKEOVER_OFFER_GONE");
      assert.equal(await world(t.event), was);
    });

    it("only the person who was asked can answer", async () => {
      const t = await deserted(), offered = await ask(t), was = await world(t.event);
      for (const who of [t.cam, t.dee, stranger, admin]) assert.equal((await reply(t.event, who, offered, "accept")).body.reason, "EVENT_TAKEOVER_OFFER_GONE");
      assert.equal(await world(t.event), was);
    });

    it("the same request sent twice asks once and answers once", async () => {
      const t = await deserted(), command = randomUUID(), names = async () => (await log(t.event)).map(({ action }) => action);
      for (let n = 0; n < 2; n++) assert.deepEqual((await offer(t.event, t.ben.id, { command })).body, { offer: command, successor: t.ben.id, told: true });
      assert.deepEqual([await names(), (await notices(t.ben)).length], [["host_takeover_offered"], 1]);
      for (let n = 0; n < 2; n++) assert.deepEqual((await reply(t.event, t.ben, command, "accept")).body, { organizer: true });
      assert.deepEqual(await names(), ["host_takeover_offered", "host_taken_over", "visibility_changed"]);
      const no = await deserted(), offered = await ask(no);
      for (let n = 0; n < 2; n++) assert.deepEqual((await reply(no.event, no.ben, offered, "decline")).body, { organizer: false });
      assert.deepEqual((await offer(no.event, no.ben.id, { command: offered })).status, 200, "the late copy of a question that was answered");
      assert.equal(await asked(no.event, no.ben), null, "does not ask again");
    });

    const block = (from: PressedUser, to: PressedUser) => `INSERT INTO public.blocks(blocker_id, blocked_id) VALUES (${lit(from.id)}, ${lit(to.id)})`;
    const MAY_NOT: Array<[string, (t: Left) => string]> = [
      ["is not sure any more", (t) => `UPDATE public.event_rsvps SET status = 'maybe' WHERE event_id = ${lit(t.event)} AND user_id = ${lit(t.ben.id)}`],
      ["is not going any more", (t) => `DELETE FROM public.event_rsvps WHERE event_id = ${lit(t.event)} AND user_id = ${lit(t.ben.id)}`],
      ["is banned from it", (t) => helps(t.event, t.ben, "banned")],
      ["has paused the account", (t) => `UPDATE public.profiles SET account_status = 'deactivated' WHERE id = ${lit(t.ben.id)}`],
      ["is suspended", (t) => `INSERT INTO public.user_account_states(user_id, state) VALUES (${lit(t.ben.id)}, 'suspended')`],
      ["may not host", (t) => `INSERT INTO public.trust_restrictions(user_id, restriction_type, reason) VALUES (${lit(t.ben.id)}, 'hosting', 'synthetic')`],
      ["has blocked somebody who may come", (t) => block(t.ben, t.dee)],
      ["is blocked by somebody who may come", (t) => block(t.dee, t.ben)],
    ];
    it("nobody is asked who could not host it, and a question ends when that becomes so", async () => {
      for (const [what, sql] of MAY_NOT) {
        const before = await deserted();
        await db.exec(sql(before));
        const was = await world(before.event), { status, body } = await offer(before.event, before.ben.id);
        assert.deepEqual([status, body.reason], [409, "EVENT_TAKEOVER_NOT_ELIGIBLE"], what);
        assert.equal(await world(before.event), was, what);
        assert.deepEqual(await suggested(before.event), [before.cam.id], `${what}: not suggested`);

        const later = await deserted(), offered = await ask(later);
        await db.exec(sql(later));
        const then = await world(later.event);
        assert.notEqual((await reply(later.event, later.ben, offered, "accept")).status, 200, what);
        assert.equal(await world(later.event), then, what);
        assert.equal((await listed()).events.find((row: Json) => row.id === later.event).asked, null, `${what}: the list does not call it open`);
      }
    });

    it("a block counts with everybody on it, and with nobody else", async () => {
      const t = await deserted(), queued = await db.seedUser("event-queued");
      await db.exec(`${block(t.ben, stranger)}; ${helps(t.event, stranger, "banned")}; INSERT INTO public.event_waitlist(event_id, user_id, position) VALUES (${lit(t.event)}, ${lit(queued.id)}, 1)`);
      assert.deepEqual(await suggested(t.event), [t.cam.id, t.ben.id], "a stranger, or somebody who is banned, loses nothing");
      await db.exec(block(queued, t.ben));
      assert.deepEqual(await suggested(t.event), [t.cam.id], "somebody in the queue would");
      await db.exec(`DELETE FROM public.blocks WHERE blocker_id = ${lit(queued.id)}; ${block(t.cam, t.ben)}`);
      assert.equal(await suggested(t.event), undefined, "two who blocked each other: neither");
    });

    it("a question also ends when the event is over or called off, and with the office of who asked", async () => {
      const set = (what: string) => (t: Left) => `UPDATE public.events SET ${what} WHERE id = ${lit(t.event)}`;
      const ends: Array<[string, (t: Left) => string, string]> = [
        ["it is over", set("starts_at = now() - interval '13 hours'"), "EVENT_HAS_HOST"], ["its end has come", set("starts_at = now() - interval '2 hours', ends_at = now() - interval '1 hour'"), "EVENT_HAS_HOST"],
        ["it was called off", set("state = 'cancelled'"), "EVENT_HAS_HOST"], ["who asked is no administrator any more", () => `UPDATE public.profiles SET role = 'user' WHERE id = ${lit(admin.id)}`, "EVENT_TAKEOVER_OFFER_GONE"],
      ];
      for (const [what, sql, why] of ends) {
        const t = await deserted(), offered = await ask(t);
        await db.exec(sql(t));
        try {
          const was = await world(t.event);
          assert.equal(await asked(t.event, t.ben), null, what);
          assert.equal((await reply(t.event, t.ben, offered, "accept")).body.reason, why, what);
          assert.equal(await world(t.event), was, what);
        } finally { await db.exec(`UPDATE public.profiles SET role = 'admin' WHERE id = ${lit(admin.id)}`); }
      }
      const running = await deserted();
      await db.exec(set("starts_at = now() - interval '2 hours'")(running));
      assert.deepEqual(await suggested(running.event), [running.cam.id, running.ben.id], "one that is going on is not over");
    });

    it("a postponed event can be taken over by who helps with it, because nobody else can open it", async () => {
      const t = await deserted({ state: "draft" });
      await db.exec(`UPDATE public.events SET starts_at = now() - interval '3 days' WHERE id = ${lit(t.event)}`);
      assert.deepEqual(await suggested(t.event), [t.cam.id]);
      assert.equal((await offer(t.event, t.ben.id)).body.reason, "EVENT_TAKEOVER_NOT_ELIGIBLE");
      assert.equal((await reply(t.event, t.cam, await ask(t, t.cam), "accept")).status, 200);
      assert.equal((await state(t.event)).host, t.cam.id);
    });

    it("an event that has a host is not up for this", async () => {
      const t = await deserted({ leaves: false }), was = await world(t.event);
      assert.equal((await offer(t.event, t.ben.id)).body.reason, "EVENT_HAS_HOST");
      assert.equal((await offer(randomUUID(), t.ben.id)).status, 404);
      assert.equal(await world(t.event), was);
      assert.deepEqual((await listed()).events, []);
    });

    it("only an administrator can ask, and not themselves", async () => {
      const t = await deserted();
      await db.exec(answers(t.event, admin, "going"));
      const was = await world(t.event);
      assert.equal((await offer(t.event, t.cam.id, {}, t.ben)).status, 403);
      assert.equal((await send("GET", "/admin/events/without-host", t.ben)).status, 403);
      assert.equal((await offer(t.event, admin.id)).body.reason, "EVENT_TAKEOVER_OWN_CASE");
      const direct = await db.client.rpc("event_offer_host" as any, { p_event: t.event, p_admin: t.cam.id, p_successor: t.ben.id, p_offer: randomUUID(), p_action: "offer" } as any);
      assert.equal((direct.data as Json).reason, "EVENT_TAKEOVER_NOT_ADMIN", "the database asks for itself");
      assert.equal(await world(t.event), was);
      assert.equal((await offer(t.event, admin.id, {}, other)).status, 200, "another administrator can");
    });

    it("what cannot be put on record is not carried out, and what cannot be read is not called none", async () => {
      const t = await deserted(), was = await world(t.event);
      await db.exec("ALTER TABLE public.admin_access_log RENAME TO admin_access_log_away");
      try { assert.equal((await offer(t.event, t.ben.id)).status, 503); }
      finally { await db.exec("ALTER TABLE public.admin_access_log_away RENAME TO admin_access_log"); }
      assert.deepEqual([await world(t.event), await notices(t.ben)], [was, []]);
      const read = (await db.query<{ text: string }>("SELECT pg_get_functiondef('public.event_takeover_offer(uuid,uuid)'::regprocedure) AS text"))[0]!.text, offered = await ask(t), then = await world(t.event);
      await db.exec("CREATE OR REPLACE FUNCTION public.event_takeover_offer(p_event uuid, p_person uuid) RETURNS uuid LANGUAGE plpgsql STABLE AS $$ BEGIN RAISE EXCEPTION 'synthetic outage'; END $$");
      try { assert.deepEqual([(await send("GET", `/events/${t.event}/takeover`, t.ben)).status, (await listed()).error, (await reply(t.event, t.ben, offered, "accept")).status], [503, "degraded_unavailable", 500]); }
      finally { await db.exec(read); }
      assert.equal(await world(t.event), then);
    });

    it("a question goes with the account of either person", async () => {
      const t = await deserted(), open = async () => (await db.query(`SELECT successor FROM public.event_host_offers WHERE event = ${lit(t.event)}`)).length, second = await db.seedUser("host-takeover-third");
      await db.exec(`UPDATE public.profiles SET role = 'admin' WHERE id = ${lit(second.id)}`);
      assert.equal((await offer(t.event, t.ben.id, {}, second)).status, 200); assert.equal(await open(), 1);
      await db.exec(`DELETE FROM auth.users WHERE id = ${lit(second.id)}`); assert.equal(await open(), 0);
      await ask(t); await db.exec(`DELETE FROM auth.users WHERE id = ${lit(t.ben.id)}`); assert.equal(await open(), 0);
    });

    it("an administrator sees fifty events at a time and twenty people of each", async () => {
      const t = await deserted(), many = await db.seedUser("event-many"), nobody = await deserted(), over = await deserted();
      const crowd = await Promise.all(Array.from({ length: 21 }, () => db.seedUser("event-crowd")));
      await db.exec(`${crowd.map((who) => answers(t.event, who, "going")).join(";")}; UPDATE public.events SET starts_at = now() - interval '2 days' WHERE id = ${lit(over.event)};
        DELETE FROM public.event_roles WHERE event_id = ${lit(nobody.event)}; DELETE FROM public.event_rsvps WHERE event_id = ${lit(nobody.event)} AND status = 'going';
        INSERT INTO public.events(host_id, title, state, starts_at) SELECT ${lit(many.id)}, 'Synthetic ' || n, 'open', now() + interval '1 day' FROM generate_series(1, 60) n;
        INSERT INTO public.event_rsvps(event_id, user_id, status) SELECT id, ${lit(t.ben.id)}, 'going' FROM public.events WHERE host_id = ${lit(many.id)}; DELETE FROM auth.users WHERE id = ${lit(many.id)}`);
      const last = crowd.find((who) => who)!, seen: Json[] = [];
      let after: string | null = null;
      do {
        const { body }: { body: Json } = await send("GET", `/admin/events/without-host${after ? `?after=${after}` : ""}`, admin);
        assert.equal(body.deserted, 1);
        assert.ok(body.events.length <= 50);
        seen.push(...body.events); after = body.next;
      } while (after);
      assert.deepEqual([seen.length, new Set(seen.map((row) => row.id)).size, seen.some((row) => [nobody.event, over.event].includes(row.id))], [61, 61, false]);
      const crowded = seen.find((row) => row.id === t.event)!;
      assert.deepEqual([crowded.people.length, crowded.others, crowded.people[0].id], [20, 3, t.cam.id]);
      const hidden = crowd.find((who) => !crowded.people.some((p: Json) => p.id === who.id)) ?? last;
      const offered = await ask(t, hidden);
      assert.equal((await listed()).events.concat((await send("GET", `/admin/events/without-host?after=${seen[49]!.id}`, admin)).body.events).find((row: Json) => row.id === t.event).asked.offer, offered);
    });
  });
});
