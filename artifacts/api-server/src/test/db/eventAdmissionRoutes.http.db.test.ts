/**
 * Event admission as a phone meets it: the mounted Events routes, over PostgREST and the installed guards. The SQL
 * races themselves are in eventAdmission.db.test.ts; here each one is what a request is answered, and what the answer
 * leaves behind. A held lock makes the requests that are meant to meet do so.
 */
import { after, afterEach, before, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";

import { _clearTestClient, _setTestClient } from "../../lib/http.js";
import events from "../../routes/events.js";
import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { gatewayClient, localGateway, type Gateway } from "./roamLocalGateway.ts";

type Json = Record<string, any>;

describe("event admission through the routes", { skip: !HAVE_DB }, () => {
  let w: World, gateway: Gateway, server: Server, base = "";
  const people = new Set<string>();
  before(async () => {
    w = await bookingOwnerWorld("event_routes");
    await w.root.all("INSERT INTO public.feature_flags(flag,enabled) VALUES ('events_waitlist_enabled',true) ON CONFLICT(flag) DO UPDATE SET enabled=true");
    gateway = await localGateway(w.url);
    _setTestClient(gatewayClient(gateway.origin, gateway.service, (token) => people.has(token) ? token : null), true);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { Object.assign(req, { log: { warn() {}, error() {}, debug() {}, info() {} } }); next(); });
    app.use("/api", events);
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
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
    await w.root.all("INSERT INTO public.profiles(id,handle,name) VALUES ($1,$2,$3) ON CONFLICT(id) DO NOTHING", [id, `${label}_${id.slice(0, 8)}`, label]);
    people.add(id);
    return id;
  }
  async function call(who: string, method: string, path: string, body?: Json) {
    const res = await fetch(`${base}${path}`, { method, headers: { Authorization: `Bearer ${who}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, data: await res.json() as Json };
  }
  /** An open event with one seat, close enough to its start to check in. */
  async function scene() {
    const host = await person("host"), id = await w.root.one<string>(`INSERT INTO public.events(host_id,title,state,visibility,waitlist_enabled,max_attendees,starts_at,ends_at)
      VALUES ($1,'Quiz','open','public',true,1,now()+interval '20 minutes',now()+interval '2 hours') RETURNING id`, [host]);
    const count = (table: string, who: string, more = "") => w.root.one<number>(`SELECT count(*)::int FROM public.${table} WHERE event_id=$1 AND user_id=$2 ${more}`, [id, who]);
    return { id, going: (who: string) => call(who, "POST", `/events/${id}/rsvp`, { status: "going" }), leave: (who: string) => call(who, "DELETE", `/events/${id}/rsvp`),
      accept: (who: string) => call(who, "POST", `/events/${id}/waitlist/accept`), checkIn: (who: string) => call(who, "POST", `/events/${id}/checkin`),
      offered: (who: string) => count("event_waitlist", who, "AND offer_expires_at>now()"), queued: (who: string) => count("event_waitlist", who),
      seats: async () => (await w.root.all<{ user_id: string }>("SELECT user_id FROM public.event_rsvps WHERE event_id=$1 AND status='going'", [id])).map((r) => r.user_id),
      counted: () => w.root.one<number>("SELECT going_count FROM public.events WHERE id=$1", [id]),
      /** What says somebody is going, beside the seat: any RSVP, the attendee list, an arrival. */
      marks: async (who: string) => [await count("event_rsvps", who), await count("event_attendees", who), await count("event_attendee_states", who)] };
  }
  /** `during` runs in the transaction that holds this event, once `waiting` requests are seen waiting for it. */
  async function whileHeld<T>(event: string, waiting: number, requests: () => Promise<T>, during?: (sql: (q: string, args?: unknown[]) => Promise<unknown>) => Promise<unknown>): Promise<T> {
    const holder = await w.session();
    await holder.all("BEGIN");
    await holder.all("SELECT 1 FROM public.events WHERE id=$1 FOR UPDATE", [event]);
    const answers = requests();
    answers.catch(() => {});
    for (let n = 0; ; n++) {
      const seen = await w.root.one<number>("SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'");
      if (seen >= waiting) break;
      assert.ok(n < 1500, `only ${seen} of ${waiting} requests waited for the event`);
      await new Promise((r) => setTimeout(r, 10));
    }
    await during?.(holder.all);
    await holder.all("COMMIT");
    return answers;
  }

  it("two requests for the last seat seat one person; the other is told so, and asking again is a queue place that is no RSVP", async () => {
    const s = await scene(), a = await person("guest"), b = await person("guest");
    const [one, two] = await whileHeld(s.id, 2, () => Promise.all([s.going(a), s.going(b)]));
    assert.deepEqual([one.status, two.status].sort(), [200, 409]);
    const [seated, other] = one.status === 200 ? [a, b] : [b, a];
    assert.deepEqual([await s.seats(), await s.counted()], [[seated], 1]);
    assert.deepEqual([await s.marks(other), await s.queued(other)], [[0, 0, 0], 0]);

    const place = await s.going(other);
    assert.deepEqual([place.status, place.data.status], [202, "waitlisted"]);
    assert.equal(await s.queued(other), 1);
    assert.equal((await s.checkIn(other)).status, 403);
    assert.deepEqual([await s.marks(other), await s.seats(), await s.counted()], [[0, 0, 0], [seated], 1]);
    // The seated guest asking again is still seated, not queued behind themselves.
    assert.deepEqual([(await s.going(seated)).data.status, await s.queued(seated)], ["going", 0]);
  });

  it("a freed seat is offered to the queue, a direct request cannot take it, and accepting twice at once is one seat", async () => {
    const s = await scene(), first = await person("guest"), queued = await person("guest"), walkIn = await person("guest");
    assert.equal((await s.going(first)).status, 200);
    assert.equal((await s.going(queued)).status, 202);
    assert.equal((await s.leave(first)).status, 200);
    assert.deepEqual([await s.offered(queued), await s.marks(queued), await s.seats()], [1, [0, 0, 0], []]);
    // The walk-in read the event while it was open.
    await w.root.all("UPDATE public.events SET state='open' WHERE id=$1", [s.id]);
    const direct = await s.going(walkIn);
    assert.equal(direct.status, 409);
    assert.deepEqual([await s.marks(walkIn), await s.offered(queued)], [[0, 0, 0], 1]);
    const accepted = await whileHeld(s.id, 2, () => Promise.all([s.accept(queued), s.accept(queued)]));
    assert.deepEqual(accepted.map((r) => [r.status, r.data.status]), [[200, "going"], [200, "going"]]);
    assert.deepEqual([await s.seats(), await s.counted(), await s.queued(queued)], [[queued], 1, 0]);
  });

  it("a check-in that was on its way when the guest withdrew is refused, and one that arrived first is kept", async () => {
    const s = await scene(), guest = await person("guest");
    assert.equal((await s.going(guest)).status, 200);
    // The check-in has read the Going RSVP and waits. The withdrawal is the statement DELETE /rsvp sends.
    const late = await whileHeld(s.id, 1, () => s.checkIn(guest), (sql) => sql("DELETE FROM public.event_rsvps WHERE event_id=$1 AND user_id=$2", [s.id, guest]));
    assert.equal(late.status, 409);
    assert.deepEqual([(await s.marks(guest))[0], (await s.marks(guest))[2]], [0, 0]);
    assert.equal((await s.checkIn(guest)).status, 403);

    const kept = await scene();
    assert.equal((await kept.going(guest)).status, 200);
    const arrived = await kept.checkIn(guest);
    assert.equal(arrived.status, 200);
    assert.deepEqual(await kept.checkIn(guest), arrived, "asked again, the first arrival is the answer");
    assert.equal((await kept.leave(guest)).status, 200);
    assert.deepEqual([(await kept.marks(guest))[2], await kept.seats()], [1, []]);
  });

  describe("one guest checks in from eight sessions at the same moment", () => {
    // One gateway has six database sessions, so that eight requests need two. Each request stays with its own.
    const PHONES = 8, client = new AsyncLocalStorage<ReturnType<typeof gatewayClient>>();
    let second: Gateway, api: Server, origin = "";
    const usual = () => gatewayClient(gateway.origin, gateway.service, (token) => people.has(token) ? token : null);
    before(async () => {
      second = await localGateway(w.url);
      const clients = [usual(), gatewayClient(second.origin, second.service, (token) => people.has(token) ? token : null)];
      _setTestClient(new Proxy(clients[0]!, { get(_first, key) {
        const own = client.getStore() ?? clients[0]!, value = Reflect.get(own, key, own);
        return typeof value === "function" ? value.bind(own) : value;
      } }), true);
      const app = express();
      app.use((req, _res, next) => { Object.assign(req, { log: { warn() {}, error() {}, debug() {}, info() {} } }); client.run(clients[Number(req.headers["x-phone"]) % 2]!, next); });
      app.use("/api", events);
      api = app.listen(0, "127.0.0.1");
      await once(api, "listening");
      origin = `http://127.0.0.1:${(api.address() as AddressInfo).port}/api`;
    });
    after(async () => {
      api?.closeAllConnections();
      if (api) await new Promise((r) => api.close(r));
      _setTestClient(usual(), true);
      await second?.stop();
    });

    const checkIn = async (id: string, guest: string, phone: number) => {
      const res = await fetch(`${origin}/events/${id}/checkin`, { method: "POST", headers: { Authorization: `Bearer ${guest}`, "x-phone": String(phone) } });
      return { status: res.status, data: await res.json() as Json };
    };
    /**
     * The eight check in while another session holds `lock`, each a second after the one before by the clock of the API,
     * so that no two bring the same time. The lock goes only when one reading has shown all eight in the database, each
     * in a session of its own and waiting in `statement`. Says what they were answered and the time each one brought.
     */
    async function together(id: string, guest: string, lock: string, statement: RegExp) {
      const holder = await w.session();
      await holder.all("BEGIN");
      await holder.all(lock, [id]);
      const brought: number[] = [], answers: ReturnType<typeof checkIn>[] = [];
      mock.timers.enable({ apis: ["Date"], now: Date.now() });
      try {
        for (let phone = 0; phone < PHONES; phone++) {
          brought.push(Date.now());
          const answer = checkIn(id, guest, phone);
          answer.catch(() => {});
          answers.push(answer);
          for (let n = 0; ; n++) {
            const waiting = await w.root.all<{ pid: number; query: string }>("SELECT pid,query FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'");
            if (waiting.length === phone + 1) { for (const { query } of waiting) assert.match(query, statement); break; }
            assert.ok(n < 1500, `${waiting.length} of ${phone + 1} check-ins waited in the database`);
            await new Promise((r) => setTimeout(r, 10));
          }
          mock.timers.tick(1000);
        }
      } finally { mock.timers.reset(); }
      await holder.all("COMMIT");
      return { brought, answers: await Promise.all(answers) };
    }
    /** The attendance rows of an event, as PostgREST writes them. */
    const rows = async (id: string) => (await w.root.all<{ row: Json }>("SELECT to_jsonb(s) AS row FROM public.event_attendee_states s WHERE event_id=$1", [id])).map(({ row }) => row);

    for (const [what, marked, lock, statement] of [
      ["nobody has a row yet", false, "SELECT 1 FROM public.events WHERE id=$1 FOR UPDATE", /INSERT INTO "public"\."event_attendee_states"/],
      ["the host confirmed the guest before", true, "SELECT 1 FROM public.event_attendee_states WHERE event_id=$1 FOR UPDATE", /UPDATE "public"\."event_attendee_states"/],
    ] as const) it(`${what}: one row with the first time, and all eight are told that time, also when they ask again`, async () => {
      const s = await scene(), guest = await person("guest");
      assert.equal((await s.going(guest)).status, 200);
      if (marked) {
        await w.root.all("UPDATE public.events SET state='started',starts_at=now()-interval '5 minutes' WHERE id=$1", [s.id]);
        await w.root.all("INSERT INTO public.event_attendee_states(event_id,user_id,confirmed_by,confirmed_at) SELECT id,$2,host_id,now() FROM public.events WHERE id=$1", [s.id, guest]);
      }
      const confirmed = (await rows(s.id))[0]?.confirmed_at ?? null;
      assert.equal(confirmed !== null, marked);
      const { brought, answers } = await together(s.id, guest, lock, statement);
      assert.equal(new Set(brought).size, PHONES);
      const stored = await rows(s.id);
      assert.deepEqual(stored.map((r) => [r.user_id, Date.parse(r.checked_in_at), r.confirmed_at]), [[guest, brought[0], confirmed]]);
      assert.deepEqual(answers, Array(PHONES).fill({ status: 200, data: { ok: true, checkedInAt: stored[0]!.checked_in_at } }));
      assert.deepEqual(await Promise.all(answers.map((_, phone) => checkIn(s.id, guest, phone))), answers);
      assert.deepEqual(await rows(s.id), stored, "asking again changes nothing");
    });
  });
});
