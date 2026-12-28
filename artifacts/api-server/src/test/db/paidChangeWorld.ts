/**
 * paidChangeWorld: a paid booking that changes, on the real migrated schema.
 * Not a test file.
 *
 *   database   a clone of the harness database. Every write is committed. The
 *              itinerary is made by the production commands themselves
 *              (publish_event_menu … trail_review_action), never by inserting
 *              requests, quotes, approvals or payments.
 *   worker     paidChangeWorker.ts in its own process. `stop()` or a lost reply
 *              kills it; `worker()` starts a fresh one with nothing in memory.
 *   processor  the local FakePaymentProvider, held HERE, so it outlives every
 *              worker the way a card processor does. A suite may bring its own,
 *              e.g. one kept on disk (helpers/persistentPaymentProcessor.ts).
 *   carrier    a booking desk, also held here. It confirms what the fixture
 *              told it, from the fixture's own numbers: it never reads back what
 *              the payment code expects.
 *
 * Synthetic people and integer minor units throughout. A fixture amount is not
 * a policy: the one refund exists because the desk states it.
 */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import pg from "pg";

import { createFakePaymentProvider, type FakePaymentProvider } from "../../services/payments/FakePaymentProvider.ts";
import type { WebhookDelivery } from "../../services/payments/PaymentProvider.ts";
import { buildCharge } from "../helpers/paymentFixtures.ts";
import { LOCAL_DB_URL, exec, useDatabase } from "./localDb.ts";
import { noticesOff, rollback as rollbackOf } from "./proposalFixtures.ts";

export type Person = "ana" | "ben" | "cam";
export type Shares = Partial<Record<Person, number>>;
/** What a person may spend on the day, and the part of it they keep back. */
export type Limit = number | { budget: number; reserve: number };
export interface Scope { actor: string; target: string; request_id: string }
type Json = Record<string, any>;

const WORKER = fileURLToPath(new URL("./paidChangeWorker.ts", import.meta.url));
export const DESK = "synthetic-desk";
const WALK = 600;

/** A charge the fake tax provider prices at exactly `total`; the split between service and tax is arithmetic, not policy. */
async function priced(total: number, currency: string) {
  for (let service = total; service > 0; service--) {
    const c = await buildCharge({ key: "unused", recipientRef: null, serviceMinor: service, currency, chargeModel: "platform" });
    if (c.amount.amountMinor === total) {
      const { idempotencyKey: _k, reference: _r, payerProfileId: _p, capture: _c, ...pricing } = c;
      return pricing;
    }
    if (c.amount.amountMinor < total) break;
  }
  throw new Error(`no service amount is priced at ${total} ${currency}`);
}

/** A worker process. `call` rejects with WorkerGone when it dies before answering. */
export class WorkerGone extends Error {}
/** What becomes of a request that was held up: it is answered, its worker dies before sending it, or after it took effect. */
export type Release = "answer" | "never sent" | "reply lost";
/**
 * What writing to a worker says once it is dead, when this process has not heard of the death yet. Nothing
 * else counts as a worker that is gone: any other failure to send is a failure of the test.
 */
const CHANNEL_BROKE = new Set(["EPIPE", "ERR_IPC_CHANNEL_CLOSED"]);
class Worker {
  private calls = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private n = 0;
  private stderr = "";
  readonly exited: Promise<void>;
  private constructor(readonly child: ChildProcess) {
    child.stderr?.on("data", (d) => { this.stderr += String(d); });
    this.exited = new Promise((done) => child.once("exit", () => {
      for (const c of this.calls.values()) c.reject(new WorkerGone(`worker ${child.pid} stopped\n${this.stderr}`));
      this.calls.clear();
      done();
    }));
  }
  static async start(databaseUrl: string, answer: (target: string, method: string, args: any[], child: ChildProcess) => Promise<unknown>, script: string, env: Record<string, string>): Promise<Worker> {
    const child = fork(script, [databaseUrl, DESK], { execArgv: ["--import", "tsx/esm"], stdio: ["ignore", "ignore", "pipe", "ipc"], env: { ...process.env, ...env } });
    const w = new Worker(child);
    await new Promise<void>((ready, failed) => {
      void w.exited.then(() => failed(new WorkerGone(`the worker did not start\n${w.stderr}`)));
      child.on("message", async (m: any) => {
        if (m.ready) return ready();
        if (m.result !== undefined) {
          const c = w.calls.get(m.result);
          w.calls.delete(m.result);
          if (m.error !== undefined) c?.reject(new Error(m.error)); else c?.resolve(m.value);
          return;
        }
        try {
          const value = await answer(m.target, m.method, m.args, child);
          w.post({ answer: m.ask, value: value ?? null });
        } catch (e) { w.post({ answer: m.ask, error: String(e) }); }
      });
    });
    return w;
  }
  call(command: string, ...args: unknown[]): Promise<any> { return this.send({ command, args }); }
  /** Run a command to its end, then die before acknowledging it. */
  async lose(command: string, ...args: unknown[]): Promise<void> {
    await assert.rejects(this.send({ command, args, lose: true }), WorkerGone);
  }
  private send(m: Json): Promise<any> {
    return new Promise((resolve, reject) => {
      this.calls.set(++this.n, { resolve, reject });
      const call = this.n;
      this.post({ call, ...m }, (gone) => { if (this.calls.delete(call)) reject(gone); });
    });
  }
  /** Without `lost`, nobody waits for this message: whoever waits for the worker itself hears of its end from `exited`. */
  private post(m: Json, lost?: (gone: WorkerGone) => void): void {
    this.child.send(m, (e) => {
      if (!e) return;
      if (CHANNEL_BROKE.has((e as NodeJS.ErrnoException).code ?? "")) lost?.(new WorkerGone(`worker ${this.child.pid} was gone before the message reached it: ${e.message}`));
      else this.child.emit("error", e);
    });
  }
  async stop(): Promise<void> { this.child.kill("SIGKILL"); await this.exited; }
}

// A long suite can outlive the first departure. Keep one origin per trip
// so later days and reschedules stay relative to the same point in time.
export function tripTimeOrigin(now: () => number) {
  const origins = new Map<string, number>();
  return (trip: string) => {
    const existing = origins.get(trip);
    if (existing !== undefined) return existing;
    const origin = now();
    origins.set(trip, origin);
    return origin;
  };
}

export async function paidChangeWorld(opts: { processor?: FakePaymentProvider; payoutsOff?: boolean } = {}) {
  const name = `paid_change_${process.pid}_${randomUUID().slice(0, 8)}`;
  const urlFor = (db: string) => LOCAL_DB_URL.replace(/\/[^/?]*(\?.*)?$/, `/${db}$1`);
  const template = new URL(LOCAL_DB_URL).pathname.slice(1);
  const admin = (sql: string, timeoutMs = 60_000) => { useDatabase(urlFor("postgres")); try { exec(sql, { timeoutMs }); } finally { useDatabase(urlFor(name)); } };
  // A template cannot be copied while another suite is connected to it. Those connections are short.
  for (let n = 0; ; n++) {
    // Copying a full template on a busy disk can outlast an ordinary query.
    // Match the booking fixtures without extending timeouts for test SQL.
    try { admin(`CREATE DATABASE ${name} TEMPLATE ${template}`, 180_000); break; }
    catch (e) { if (n === 100 || !/being accessed by other users/.test(String(e))) throw e; await new Promise((r) => setTimeout(r, 100)); }
  }
  const db = new pg.Client({ connectionString: urlFor(name) });
  const workers: Worker[] = [];
  const close = async () => {
    for (const w of workers) if (w.child.exitCode === null && w.child.signalCode === null) await w.stop();
    await db.end();
    admin(`DROP DATABASE ${name} WITH (FORCE)`);
    useDatabase(null);
  };
  // A world that could not be set up leaves an open connection and its database behind, and the run would wait for it for ever.
  try { return await setUp(opts, { name, urlFor, db, workers, close }); } catch (e) { await close(); throw e; }
}

interface Base { name: string; urlFor: (db: string) => string; db: pg.Client; workers: Worker[]; close: () => Promise<void> }
async function setUp(opts: { processor?: FakePaymentProvider; payoutsOff?: boolean }, { name, urlFor, db, workers, close }: Base) {
  await db.connect();
  await db.query("SET TIME ZONE 'UTC'");
  // As the database owner does once, before any worker may send a payout (4394).
  if (!opts.payoutsOff) await db.query("SELECT public.rab_enable_payouts('paidChangeWorld', 'A synthetic world of its own')");
  const all = async <T = Json>(sql: string, args: unknown[] = []) => (await db.query(sql, args)).rows as T[];
  const one = async <T = any>(sql: string, args: unknown[] = []) => Object.values((await all(sql, args))[0] as object)[0] as T;
  /** A production command, as the service role, answering anything but an error. */
  const command = async (call: string, args: unknown[]) => {
    const r = await all<{ v: any }>(`SELECT public.${call} AS v`, args.map((a) => (a !== null && typeof a === "object" && !Array.isArray(a) ? JSON.stringify(a) : a)));
    return r[0]!.v;
  };
  const must = async (call: string, args: unknown[]) => {
    const v = await command(call, args);
    assert.ok(v !== null && (typeof v === "string" ? v === "published" : !v.error), `${call.split("(")[0]}: ${JSON.stringify(v)}`);
    return v;
  };

  // ── people, trip ─────────────────────────────────────────────────────────
  const id: Record<Person | "host" | "admin", string> = { ana: "", ben: "", cam: "", host: "", admin: "" };
  for (const who of Object.keys(id) as Array<keyof typeof id>) {
    id[who] = randomUUID();
    await db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)", [id[who], `${who}.${id[who].slice(0, 8)}@local.test`]);
    await db.query("INSERT INTO public.profiles(id,handle,name,role) VALUES($1,$2,$3,$4)", [id[who], `${who}_${id[who].slice(0, 8)}`, who, who === "admin" ? "admin" : "user"]);
  }
  const trips: string[] = [];
  const person = (uuid: string) => (Object.keys(id) as Array<keyof typeof id>).find((k) => id[k] === uuid) ?? uuid;
  await db.query("INSERT INTO public.feature_flags(flag,enabled) VALUES('external_places_enabled',true) ON CONFLICT(flag) DO UPDATE SET enabled=true");
  /** A trip Ana owns, with Ben and Cam on it. */
  const newTrip = async () => {
    const made = await one<string>("INSERT INTO public.trips(owner_id,title,destination_city,status) VALUES($1,'Synthetic paid change','Lisbon','planning') RETURNING id", [id.ana]);
    for (const who of ["ben", "cam"] as const) {
      await db.query("INSERT INTO public.trip_members(trip_id,user_id,role,status) VALUES($1,$2,'member','accepted')", [made, id[who]]);
    }
    return made;
  };
  const shared = await newTrip();
  const place = async (title: string) => one<string>(
    "INSERT INTO public.places(name,normalized_name,city) VALUES($1,lower($1),'Lisbon') RETURNING id", [title]);
  const home = await place("Synthetic lodging");
  const clock = () => Math.floor(Date.now() / 1000);
  const originFor = tripTimeOrigin(clock);

  // ── the outside world ────────────────────────────────────────────────────
  const processor: FakePaymentProvider = opts.processor ?? createFakePaymentProvider();
  /** Every operation that reached the processor and can move money, as it saw it. */
  const operations: Array<{ method: string; key: string; intent: string | null; outcome: string }> = [];
  const MONEY = new Set(["createPaymentIntent", "confirmPaymentIntent", "capturePaymentIntent", "cancelPaymentIntent", "refundPayment", "returnPlatformFee"]);
  /** The reply to the next `method` is lost: the worker is killed before the operation, or after it took effect. */
  let stalled: { method: string; key?: string; arrived: () => void; released: Promise<Release> } | null = null;
  let distorted: ((method: string, real: any) => any) | null = null;
  /** The processor answers this instead of doing it. `distort` changes what it says about something it did. */
  let refused: { method: string; answer: any } | null = null;
  let lost: { method: string; when: "before" | "after" } | null = null;
  const desk = { bookings: new Map<string, Json>(), credits: new Map<string, Json>(), cancellations: new Map<string, Json>() };
  const keyOf = (ref: Json) => JSON.stringify([ref.trip, ref.request, ref.quote, ref.line, ref.receipt]);
  const answer = async (target: string, method: string, args: any[], child: ChildProcess): Promise<unknown> => {
    if (target === "carrier") {
      if (method === "checkout") return { pricing: await priced(args[2].amount_minor, args[2].currency), paymentMethodRef: `pm_${person(args[0].actor)}` };
      const [issuer, ref, payer] = args;
      if (issuer !== DESK) return null;
      if (method === "lookup") return desk.bookings.get(keyOf(ref)) ?? null;
      if (method === "readCancellation") return desk.cancellations.get(keyOf(ref)) ?? null;
      return desk.credits.get(keyOf(ref) + payer) ?? null;
    }
    const interrupt = lost?.method === method ? lost : null;
    if (interrupt) lost = null;
    const wait = stalled?.method === method && (stalled.key === undefined || stalled.key === args[0]?.idempotencyKey) ? stalled : null;
    let how: Release = "answer";
    if (wait) { stalled = null; wait.arrived(); how = await wait.released; }
    if (interrupt?.when === "before" || how === "never sent") { child.kill("SIGKILL"); return null; }
    const real = refused?.method === method ? refused.answer : await (processor as any)[method](...args), result = distorted ? distorted(method, real) : real;
    if (MONEY.has(method)) operations.push({ method, key: args[0].idempotencyKey, intent: args[0].intent?.intentRef ?? result.value?.intentRef ?? null, outcome: result.status === "ok" ? `ok:${result.value.state}` : `${result.status}:${result.reason ?? ""}` });
    if (interrupt || how === "reply lost") { child.kill("SIGKILL"); return null; }
    return result;
  };
  const worker = async (script = WORKER, env: Record<string, string> = {}) => { const w = await Worker.start(urlFor(name), answer, script, env); workers.push(w); return w; };

  // ── itineraries ──────────────────────────────────────────────────────────
  /** One day: its own trail, places, route and device session. `offer` replaces whatever is current on it. */
  async function day(title: string, opts: { currency: string; hour: number; budget: number; crew: readonly Person[]; trip?: string }) {
    const trip = opts.trip ?? shared;
    const t0 = originFor(trip);
    if (!trips.includes(trip)) trips.push(trip);
    const stopPlaces = [await place(`${title} activity`), await place(`${title} viewpoint`)];
    const trail = await one<string>(
      "INSERT INTO public.trails(slug,title,lifecycle_status,review_state,created_by) VALUES($1,$2,'active','approved',$3) RETURNING id",
      [`synthetic-${randomUUID().slice(0, 12)}`, title, id.host]);
    const layout = randomUUID();
    await must("publish_trail_layout($1,$2,$3)", [id.host, trail, { id: layout, replaces: null, trail_version: await one("SELECT updated_at::text FROM public.trails WHERE id=$1", [trail]), places: stopPlaces }]);
    let ready = t0 + opts.hour * 3600, deadline = ready + 4 * 3600, currency = opts.currency, budget = opts.budget;
    let start = ready + 1800;
    const plan = await one<string>("INSERT INTO public.route_plans(owner_user_id,trip_id,title,status,is_approximated) VALUES($1,$2,$3,'draft',false) RETURNING id", [id.ana, trip, title]);
    const at = (s: number) => new Date(s * 1000).toISOString();
    const second = () => start + 3600 + 1800;
    const stops: string[] = [];
    for (const [i, [source, when]] of ([[home, ready], [stopPlaces[0]!, start], [stopPlaces[1]!, second()], [home, deadline]] as Array<[string, number]>).entries()) {
      stops.push(await one<string>(
        "INSERT INTO public.route_stops(route_plan_id,source_type,source_id,title,order_index,planned_arrival_time) VALUES($1,'place',$2,$3,$4,$5) RETURNING id",
        [plan, source, `${title} ${i}`, i, at(when)]));
    }
    const device = randomUUID(), sessionId = randomUUID();
    let context: string | null = null, terms = "", request: string | null = null, revision = 0;
    async function session(members: readonly Person[]) {
      const next = randomUUID();
      await must("publish_event_menu('session',$1,$2,$3,$4)", [id.ana, device, next, { session: sessionId, replaces: context, city: "Lisbon", surface: "trip_planning", trip, origin: home,
        starts_s: ready, ends_s: deadline, until_s: deadline, budget_minor: budget, currency, party: members.length, menu_size: 4, interests: {}, requirements: [], hidden_ids: [] }]);
      if (context) request = null; // a new session is a new context; its old requests go with it
      context = next;
    }
    async function visit(index: number, p: { price: number; party: number; service?: Json }) {
      const target = stopPlaces[index]!, version = await one<string>("SELECT updated_at::text FROM public.places WHERE id=$1", [target]);
      const receipt = `visit-${index}-${randomUUID().slice(0, 8)}`;
      await must("publish_discovery_menu_visit($1,'place',$2,$3,$4)", [id.admin, target, randomUUID(), { receipt, revision, place: target, object_revision: version, place_revision: version,
        observed_s: clock(), until_s: deadline, categories: ["food"], channels: [], capacity: 16, party: p.party, currency, cost_minor: p.price,
        available_from_s: ready, available_until_s: deadline, duration_s: index === 0 ? 3600 : 900, availability: "PASS", safety: "PASS", requirements: [],
        quality_bp: 8000, exposures: 0, successes: 0, trend_bp: 0, ...(p.service ? { booking_service: p.service } : {}) }]);
      return receipt;
    }

    /** Price, request, quote and split one selection, replacing the day's current one. Nobody has approved anything yet. */
    async function offer(p: { shares: Shares; crew?: readonly Person[]; hour?: number; start?: number; currency?: string; budget?: number; occurrence?: string; ride?: { who: Person; shares: Shares }; booked?: boolean }) {
      const members = p.crew ?? opts.crew, price = Object.values(p.shares).reduce((n, v) => n + v, 0);
      if (p.hour !== undefined) { ready = t0 + p.hour * 3600; deadline = ready + 4 * 3600; start = ready + 1800; }
      start = p.start ?? start; currency = p.currency ?? currency; budget = p.budget ?? budget;
      // The session states the party size, the day, the currency and the budget. Anything else changes inside it.
      const stated = JSON.stringify([members.length, ready, currency, budget]);
      if (stated !== terms) { await session(members); terms = stated; }
      for (const [i, when] of [ready, start, second(), deadline].entries()) {
        await db.query("UPDATE public.route_stops SET planned_arrival_time=$2 WHERE id=$1 AND planned_arrival_time IS DISTINCT FROM $2", [stops[i], at(when)]);
      }
      revision++;
      const service = { kind: "activity", issuer: DESK, occurrence: p.occurrence ?? `${title}-occurrence` };
      // A personal ride: after the activity one traveler goes home alone, on a leg with its own price and receipt.
      const ride = p.ride, staying = members.filter((m) => m !== ride?.who);
      const sourceReceipt = await visit(0, { price, party: members.length, service });
      // The second stop is free. `booked` makes it a reservation as well, which a departure needs of every stop.
      const free = { kind: "activity", issuer: DESK, occurrence: `${title}-viewpoint` };
      const freeReceipt = await visit(1, { price: 0, party: staying.length, ...(p.booked ? { service: free } : {}) });
      const uuids = members.map((m) => id[m]), payers = [...new Set([...Object.keys(p.shares), ...Object.keys(ride?.shares ?? {})] as Person[])].map((m) => id[m]);
      const ids = (who: readonly Person[]) => who.map((m) => id[m]).sort();
      const split = ride ? { stop_attendees: [ids(members), ids(staying)], leg_passengers: [ids(members), ids(staying), ids(staying)] } : {};
      const next = randomUUID(), sourceRevision = revision;
      await must("open_trail_itinerary($1,$2,$3,$4)", [id.ana, device, trip, { id: next, replaces: request, context, layout, plan, attendees: uuids, payers, ...split }]);
      const replaced = request;
      request = next;
      return quoted(null);

      /** The request's current fare quote and split. A later quote of the same request retires this one and its approvals. */
      async function quoted(previous: string | null) {
      const money = currency, until = deadline, from = ready, allowance = budget, begins = start;
      const quote = randomUUID(), version = randomUUID();
      const leg = (from: number, to: number, lo: number, hi: number, riders: readonly Person[], own: Json) => ({
        from_stop: stops[from], to_stop: stops[to], party: riders.length, currency, fare: 0, mode: "walk", provider: "synthetic-router", receipt: `leg-${from}-${to}-${quote.slice(0, 8)}`,
        seconds: WALK, walking: WALK, observed: clock(), until: deadline, depart_from: lo, depart_until: hi, access: {},
        ...(ride ? { passengers: ids(riders), capacity: riders.length } : {}), ...own });
      const legs: Json[] = [leg(0, 1, ready, start - WALK, members, {}), leg(1, 2, start + 3600, second() - WALK, staying, {}), leg(2, 3, second() + 900, deadline - WALK, staying, {})];
      const rideLine = legs.length;
      if (ride) legs.push(leg(1, 3, start + 3600, deadline - WALK, [ride.who], { fare: Object.values(ride.shares).reduce((n, v) => n + v, 0), mode: "rideshare", provider: DESK, walking: 0 }));
      await must("publish_trail_fares($1,$2)", [plan, { id: quote, replaces: previous, request: next, legs }]);
      const named = (split: Shares) => Object.fromEntries((Object.entries(split) as Array<[Person, number]>).map(([m, v]) => [id[m], v]));
      const shares = named(p.shares);
      await must("trail_review_action($1,$2,$3,$4,'allocate',$5)", [id.ana, device, trip, next, { id: version, quote, replaces: null, allocations: [shares, {}, {}, {}, {}, ...(ride ? [named(ride.shares)] : [])] }]);

      const read = (who: Person) => must("trail_review_action($1,NULL,$2,$3,'read','{}')", [id[who], trip, next]);
      const locator = { trip, request: next, quote, line: legs.length, receipt: sourceReceipt };
      const booking = { request: next, replaced, requote: () => quoted(quote), version, quote, locator, price, start, hour: (ready - t0) / 3600, service, sourceReceipt, sourceRevision, crew: members,
        /** The same quote, divided differently. Nobody has agreed to that yet. */
        resplit: (split: Shares) => must("trail_review_action($1,$2,$3,$4,'allocate',$5)", [id.ana, device, trip, next, { id: randomUUID(), quote, replaces: version, allocations: [named(split), {}, {}, {}, {}] }]),
        scope: (who: Person): Scope => ({ actor: id[who], target: trip, request_id: next }),
        /** The whole visit as Trips reviewed it and linked it to this booking, for `who` to pay `minor` of it. */
        visit: (name: string, ref: string, who: Person, minor: number) => ({
          id: name, source_key: name, source_revision: sourceRevision, source_receipt: sourceReceipt, quote, starts: [begins], costs: { [id[who]]: { [money]: minor } },
          place: stopPlaces[0]!, duration: 3600, attendees: [...uuids], price: { [money]: price }, stop: stops[1]!, booking_service: service,
          prior: { request: next, version, quote, line: locator.line, booking: `${ref}-booking`, receipt: `${ref}-receipt`, stop: stops[1]!, service },
        }),
        read,
        /** Each person states their own limits. A payer with no stated limit may spend the day's budget. */
        async share(limits: Partial<Record<Person, Limit>> = {}) {
          for (const who of new Set([...members, ...(Object.keys({ ...p.shares, ...ride?.shares }) as Person[])])) {
            const mine = await read(who), said = limits[who] ?? allowance, limit = typeof said === "number" ? { budget: said, reserve: 0 } : said;
            await must("trail_review_action($1,NULL,$2,$3,'share',$4)", [id[who], trip, next, { version, expected: mine.revision, facts: {
              calendar_complete: true, recurrence_complete: true, commitments: [], origin_confirmed: true, ready_at: from, deadline: until, endpoint_prep: 0, endpoint_access: {},
              budget_minor: limit.budget, reserve_minor: limit.reserve, walk_limit: 7200, modes: ride ? ["walk", "rideshare"] : ["walk"], requirements: [], goals: { food: { target: 1, weight: 1 } },
              use_group_route: true, stop_coverage: [{ food: 1 }, { food: 1 }] } }]);
          }
        },
        attend: async (who: Person) => { const mine = await read(who); return command("trail_review_action($1,NULL,$2,$3,'approve_attendance',$4)", [id[who], trip, next, { version, quote, generation: mine.generation, expected: mine.revision }]); },
        pay: async (who: Person, amount: number, unit = money) => { const mine = await read(who); return command("trail_review_action($1,NULL,$2,$3,'approve_payment',$4)", [id[who], trip, next, { version, quote, generation: mine.generation, expected: mine.revision, amount, currency: unit }]); },
        /** The payer takes the approval back. */
        unpay: async (who: Person) => { const mine = await read(who); return must("trail_review_action($1,NULL,$2,$3,'withdraw_payment',$4)", [id[who], trip, next, { version, quote, generation: mine.generation, expected: mine.revision }]); },
        /** The exact terms a reservation must name. */
        terms: async (who: Person) => ({ version, quote, generation: (await read(who)).generation as number, currency: money }),
        /** Everyone attends and every payer names their exact share. */
        async agree() {
          for (const who of members) assert.ok(!(await booking.attend(who)).error);
          const owed: Shares = { ...p.shares };
          for (const [who, v] of Object.entries(ride?.shares ?? {}) as Array<[Person, number]>) owed[who] = (owed[who] ?? 0) + v;
          for (const [who, v] of Object.entries(owed) as Array<[Person, number]>) { const r = await booking.pay(who, v); assert.ok(!r.error, JSON.stringify(r)); }
        },
        /** The desk confirms the booking it was asked for. `over` makes it confirm something else. */
        confirm(ref: string, over: Json = {}) {
          desk.bookings.set(keyOf(locator), { locator, issuer: DESK, booking: `${ref}-booking`, receipt: `${ref}-receipt`, state: "confirmed", valid_until: until,
            terms: { service, stop: stops[1], place: stopPlaces[0], start: begins, end: begins + 3600, currency: money, price, passengers: [...uuids].sort(), source_revision: sourceRevision, source_receipt: sourceReceipt },
            settlement: { processor: "fake", chargeModel: "platform", recipientRef: null, recipientCountry: null },
            billing: { currency: money, amount_minor: price, shares }, ...over });
        },
        /** The desk confirms the personal ride, which is booked and paid for on its own. */
        confirmRide(ref: string) {
          const l = legs[rideLine]!, at = { trip, request: next, quote, line: rideLine, receipt: l.receipt };
          desk.bookings.set(keyOf(at), { locator: at, issuer: DESK, booking: `${ref}-booking`, receipt: `${ref}-receipt`, state: "confirmed", valid_until: until,
            terms: { leg: l, passengers: l.passengers, origin_stop: stops[0], return_stop: stops[3], origin: home, from_place: stopPlaces[0], to_place: home },
            settlement: { processor: "fake", chargeModel: "platform", recipientRef: null, recipientCountry: null },
            billing: { currency: money, amount_minor: l.fare, shares: named(ride!.shares) } });
          return rideLine;
        },
        /** The desk confirms the free second stop. */
        confirmFree(ref: string) {
          const at = { trip, request: next, quote, line: legs.length + 1, receipt: freeReceipt }, opens = begins + 3600 + 1800;
          desk.bookings.set(keyOf(at), { locator: at, issuer: DESK, booking: `${ref}-booking`, receipt: `${ref}-receipt`, state: "confirmed", valid_until: until,
            terms: { service: free, stop: stops[2], place: stopPlaces[1], start: opens, end: opens + 900, currency: money, price: 0, passengers: ids(staying), source_revision: sourceRevision, source_receipt: freeReceipt },
            settlement: { processor: "fake", chargeModel: "platform", recipientRef: null, recipientCountry: null }, billing: { currency: money, amount_minor: 0, shares: {} } });
        },
        /** The desk lets the personal ride go, unpaid. */
        cancelRide(ref: string) {
          const at = { trip, request: next, quote, line: rideLine, receipt: legs[rideLine]!.receipt }, b = desk.bookings.get(keyOf(at))!;
          desk.cancellations.set(keyOf(at), { locator: at, issuer: DESK, booking: b.booking, native_receipt: b.receipt, void_receipt: ref, state: "canceled", billing: "void_uncaptured", retained_minor: 0 });
        },
        /** The desk states one credit it authorized for one payer. */
        credit(ref: string, who: Person, minor: number) {
          const b = desk.bookings.get(keyOf(locator))!;
          desk.credits.set(keyOf(locator) + id[who], { locator, issuer: DESK, booking: b.booking, native_receipt: b.receipt, credit: ref, payer: id[who], currency: money, amount_minor: minor, state: "refund_authorized" });
        },
        /** What the desk states as this payer's credit now. */
        credited: (who: Person) => desk.credits.get(keyOf(locator) + id[who]),
        /** The desk releases the booking without charge. */
        cancel(ref: string) {
          const b = desk.bookings.get(keyOf(locator))!;
          desk.cancellations.set(keyOf(locator), { locator, issuer: DESK, booking: b.booking, native_receipt: b.receipt, void_receipt: ref, state: "canceled", billing: "void_uncaptured", retained_minor: 0 });
        },
      };
      return booking;
      }
    }
    return { title, offer, trail, plan, stops, get request() { return request; } };
  }
  type Booking = Awaited<ReturnType<Awaited<ReturnType<typeof day>>["offer"]>>;

  /**
   * A Buddy with a payable account, and a booking they have accepted. The booking row is seeded: how it was
   * agreed is not under test. Everything about its money goes through the commands the routes call.
   */
  async function buddyBooking(w: Worker, name: string, traveler: Person, p: { service: number; trip?: string }) {
    const user = randomUUID();
    await db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)", [user, `${name}.${user.slice(0, 8)}@local.test`]);
    await db.query("INSERT INTO public.profiles(id,handle,name,role) VALUES($1,$2,$3,'user')", [user, `${name}_${user.slice(0, 8)}`, name]);
    const buddy = await one<string>("INSERT INTO public.rent_buddy_profiles(user_id,city,status,buddy_level) VALUES($1,'Lisbon','active','standard') RETURNING id", [user]);
    const booking = await one<string>(`INSERT INTO public.rent_buddy_bookings(buddy_id,traveler_id,trip_id,city,country_code,category,booking_date,start_time,duration_h,total_usd,deposit_usd,status,payment_mode)
      VALUES($1,$2,$3,'Lisbon','US','synthetic-service',(now()+interval '2 days')::date,'10:00',2,$4::numeric/100,$4::numeric/100,'confirmed','full_in_app') RETURNING id`, [buddy, id[traveler], p.trip ?? shared, p.service]);
    const onboarding = await w.call("buddy", "onboard", [{ userId: user, country: "US", settlementCurrency: "USD", returnUrl: "app://ok", refreshUrl: "app://again" }]);
    assert.equal(onboarding.httpStatus, 200, JSON.stringify(onboarding));
    const recipient = String(onboarding.body.recipientRef);
    processor.control.setRecipientOnboarding(recipient, "verified");
    await deliver(w);
    const as = { bookingId: booking, actorUserId: id[traveler] };
    return {
      booking, user, recipient, as,
      checkout: (by: Worker, expectedTotalMinor: number, tipMinor?: number) => by.call("buddy", "checkout", [{ ...as, expectedTotalMinor, tipMinor }]),
      confirm: (by: Worker) => by.call("buddy", "confirm", [{ ...as, paymentMethodRef: "fake_pm_card", returnUrl: null }]),
      /** `at` is the time the worker believes it is: past REFUND_LEASE_MS, a refund whose sender went quiet is sent again. */
      refund: (by: Worker, request: Json, at?: string) => by.call("buddy", "refund", [{ ...as, actorIsAdmin: false, ...request }], at),
      /** Seeded: the Buddy handed over after `agreedMinor` of the service and Finance holds the booking. Returns the Finance person. */
      async handedOver(agreedMinor: number, tipMinor = 0, milestones: Array<{ id: string; label: string; amountMinor: number }> = []) {
        await db.query("UPDATE public.rent_buddy_profiles SET hourly_rate_usd=$2::numeric/200 WHERE user_id=$1", [user, p.service]);
        await db.query("UPDATE public.rent_buddy_bookings SET reviewed_total_minor=$2, rab_settlement_hold=true WHERE id=$1", [booking, p.service]);
        await db.query(`INSERT INTO public.rab_accepted_segment_terms SELECT b.id,b.buddy_id,1,'timed',7200,$2::int,'USD',now()-interval '1 day',
          jsonb_build_object('currency','USD','buddyId',b.buddy_id,'serviceMinor',$2::int,'tipMinor',$3::int,'milestones',$4::jsonb) FROM public.rent_buddy_bookings b WHERE b.id=$1`, [booking, p.service, tipMinor, JSON.stringify(milestones)]);
        await db.query("INSERT INTO public.rab_rescue_meetups(offer_id,generation,case_revision,seconds,total_minor,code_hash,expires_at,verified_at) VALUES($1,0,1,7200,$2,'\\x00',now(),date_trunc('hour',now())-interval '2 hours')", [booking, p.service]);
        await db.query("INSERT INTO public.rab_served_segments SELECT b.id,b.buddy_id,date_trunc('hour',now())-interval '2 hours',date_trunc('hour',now()),$2,'USD','handoff' FROM public.rent_buddy_bookings b WHERE b.id=$1", [booking, agreedMinor]);
        const finance = randomUUID();
        await db.query("INSERT INTO auth.users(id,email) VALUES($1,'finance@local.test')", [finance]);
        await db.query("INSERT INTO public.profiles(id,handle,name,role) VALUES($1,'finance_local','Finance','admin')", [finance]);
        return finance;
      },
      /** The booking and every payment attempt on it, as stored. */
      stored: async () => ({
        booking: (await all("SELECT status::text, payment_status::text FROM public.rent_buddy_bookings WHERE id=$1", [booking]))[0],
        payments: await all("SELECT attempt_no, state, currency, amount_captured_minor::int AS captured, amount_refunded_minor::int AS refunded, platform_fee_collected_minor::int AS fee, platform_fee_refunded_minor::int AS fee_refunded FROM public.rent_buddy_booking_payments WHERE booking_id=$1 ORDER BY attempt_no", [booking]),
      }),
    };
  }
  /** Net per account, owner and currency of the Buddy books. Zero-sum per transaction is asserted on the way. */
  async function buddyBooks() {
    const net: Record<string, number> = {};
    for (const t of await all<{ currency: string; entries: Array<{ account: string; owner: string; minor: number }> }>(`
      SELECT t.currency::text AS currency, json_agg(json_build_object('account',a.account_type,'owner',coalesce(pr.name,pp.label),'minor',e.amount_minor::int)) AS entries
      FROM public.payment_transactions t JOIN public.payment_ledger_entries e ON e.transaction_id=t.id JOIN public.payment_accounts a ON a.id=e.account_id
      LEFT JOIN public.payment_parties pp ON pp.id=a.owner_id LEFT JOIN public.profiles pr ON pr.id=pp.profile_id
      WHERE t.scope='rab_payments' AND t.cause_kind='booking' AND t.cause_id IN (SELECT id::text FROM public.rent_buddy_bookings WHERE trip_id=ANY($1::uuid[])) GROUP BY t.id`, [[shared, ...trips]])) {
      assert.equal(t.entries.reduce((n, e) => n + e.minor, 0), 0, "every transaction balances");
      for (const e of t.entries) { const k = `${e.account} ${e.owner} ${t.currency}`; net[k] = (net[k] ?? 0) + e.minor; }
    }
    return net;
  }

  /** Review, authorize and hold one payer's share through a worker. */
  async function authorize(w: Worker, b: Booking, who: Person, line = b.locator.line) {
    const scope = b.scope(who), offer = (await w.call("review", scope)).offers.find((o: Json) => o.line === line);
    return (await w.call("decide", scope, { action: "authorize", line: offer.line, token: offer.token })).instruction as string;
  }
  async function hold(w: Worker, b: Booking, who: Person, line = b.locator.line) {
    const instruction = await authorize(w, b, who, line);
    assert.deepEqual(await w.call("decide", b.scope(who), { action: "place_hold", instruction }), { state: "held" });
    return instruction;
  }
  /** Hold, capture and book one payer's share. */
  async function buy(w: Worker, b: Booking, who: Person, line?: number) {
    const instruction = await hold(w, b, who, line);
    assert.deepEqual(await w.call("decide", b.scope(who), { action: "capture", instruction }), { state: "captured" });
    await deliver(w);
    return instruction;
  }
  /** The same for a fare that several people share. Nobody is charged before everybody's share is held (4395). */
  async function buyShared(w: Worker, b: Booking, who: readonly Person[]) {
    const instructions: string[] = [];
    for (const each of who) instructions.push(await hold(w, b, each));
    for (const [i, each] of who.entries()) assert.deepEqual(await w.call("decide", b.scope(each), { action: "capture", instruction: instructions[i] }), { state: "captured" });
    await deliver(w);
    return instructions;
  }
  /** The desk gives back what it took for a booking that is over, and the payer asks for it. */
  async function refund(w: Worker, b: Booking, who: Person, instruction: string, minor: number) {
    b.credit(`back-${instruction}`, who, minor);
    const row = (await w.call("history", id[who], b.locator.trip)).find((r: Json) => r.id === instruction);
    const done = await w.call("decide", b.scope(who), { action: "request_refund", instruction, token: row.refund_offer.token });
    await deliver(w);
    return done as { state: string };
  }
  /**
   * Start calls that end in a claim, in this order, so that every one of them has measured the
   * same funds before any of them claims: the trip's claim lock is held until they all wait on it.
   * The lock is granted in the order it was asked for, so `calls[0]` claims first.
   * Anything that takes this lock, such as a withdrawal, must be one of the calls.
   */
  async function race<T>(calls: Array<() => Promise<T>>, target = shared): Promise<T[]> {
    const gate = new pg.Client({ connectionString: urlFor(name) });
    await gate.connect();
    try {
      const key = "hashtextextended($1::text,4104)";
      await gate.query(`SELECT pg_advisory_lock(${key})`, [target]);
      const running: Array<Promise<T>> = [];
      for (const [i, start] of calls.entries()) {
        const run = start();
        run.catch(() => {});
        running.push(run);
        // Asked on the gate's own connection: a call that runs on this world's connection blocks it while it waits.
        const waiting = async () => Number((await gate.query("SELECT count(*) AS n FROM pg_locks WHERE locktype='advisory' AND NOT granted AND database=(SELECT oid FROM pg_database WHERE datname=current_database())")).rows[0].n);
        for (let n = 0; await waiting() < i + 1; n++) {
          assert.ok(n < 400, "every call reaches the claim");
          await new Promise((r) => setTimeout(r, 25));
        }
      }
      await gate.query(`SELECT pg_advisory_unlock(${key})`, [target]);
      return await Promise.all(running);
    } finally { await gate.end(); }
  }
  /** The reservations that currently use somebody's limit. */
  const reservations = async () => (await all<{ request: string; payer: string; currency: string; planned: string; uncovered: string }>(
    "SELECT request, payer, currency, planned, uncovered FROM public.trail_party_funding WHERE closed_at IS NULL ORDER BY payer, request"))
    .map((r) => ({ request: r.request, payer: person(r.payer), currency: r.currency, planned: Number(r.planned), uncovered: Number(r.uncovered) }));
  /** A command to the trip itself, as one of its people, through the trip kernel. */
  async function kernel(who: Person, type: string, payload: Json, target = shared) {
    await db.query("INSERT INTO public.feature_flags(flag,enabled) VALUES('trip_kernel_enabled',true) ON CONFLICT(flag) DO UPDATE SET enabled=true");
    const version = Number(await one("SELECT version FROM public.trips WHERE id=$1", [target]));
    const r = await command("trip_kernel_execute($1)", [{ command_id: randomUUID(), trip_id: target, actor_user_id: id[who], type, expected_trip_version: version, idempotency_key: randomUUID(), payload }]);
    assert.equal(r.ok, true, JSON.stringify(r));
    return r;
  }
  /** Hand the processor's queued webhooks to a worker, each once unless told otherwise. */
  async function deliver(w: Worker, plan?: Parameters<FakePaymentProvider["control"]["webhooks"]["deliver"]>[0], exactFee = true) {
    const answers: Json[] = [];
    for (const d of processor.control.webhooks.deliver(plan) as WebhookDelivery[]) answers.push(await w.call("webhook", d, exactFee));
    return answers;
  }

  // ── what is true ─────────────────────────────────────────────────────────
  /** What the PROCESSOR holds, per payer and currency, from its own movements. */
  async function processed() {
    const totals: Record<string, { captured: number; refunded: number; captures: number }> = {};
    for (const l of await all<{ payer: string; intent: string; charge_model: "platform"; recipient: string | null }>(
      "SELECT i.payer, k.* FROM public.trail_fare_intent_links k JOIN public.trail_fare_instructions i ON i.id=k.instruction WHERE i.trip_id=ANY($1::uuid[])", [trips])) {
      for (const m of (await processor.readFareMovements!({ intentRef: l.intent, chargeModel: l.charge_model, recipientRef: l.recipient })) ?? []) {
        const t = (totals[`${person(l.payer)} ${m.amount.currency}`] ??= { captured: 0, refunded: 0, captures: 0 });
        if (m.kind === "capture") { t.captured += m.amount.amountMinor; t.captures++; } else t.refunded += m.amount.amountMinor;
      }
    }
    return totals;
  }
  /** One charge as the processor holds it now. */
  async function standing(instruction: string) {
    const [l] = await all<{ intent: string; recipient: string | null }>("SELECT intent, recipient FROM public.trail_fare_intent_links WHERE instruction=$1", [instruction]);
    const r = l && await processor.getPaymentIntent({ intentRef: l.intent, recipientRef: l.recipient, chargeModel: "platform" });
    return r?.status === "ok" ? { state: r.value.state, capturable: r.value.amountCapturableMinor, captured: r.value.amountCapturedMinor, refunded: r.value.amountRefundedMinor } : null;
  }
  /** One selection as its payer approved it: the approval, the limits, the quoted line and the desk's receipt. */
  async function choice(b: Booking, who: Person, instruction?: string) {
    const r = await b.read(who), desked = desk.bookings.get(keyOf(b.locator));
    return { payer: who, approval: { payment: r.payment_approved, attendance: r.attendance_approved, amount: Number(r.my_amount), currency: r.currency, generation: r.generation },
      limit: { budget: r.my_facts?.budget_minor, reserve: r.my_facts?.reserve_minor }, quoted: { line: b.locator.line, price: b.price, start: b.start - originFor(b.locator.trip), occurrence: b.service.occurrence, passengers: b.crew },
      receipt: desked ? { booking: desked.booking, receipt: desked.receipt, billing: { ...desked.billing, shares: Object.fromEntries(Object.entries(desked.billing.shares).map(([k, v]) => [person(k), v])) } } : null,
      processor: instruction ? await standing(instruction) : null };
  }
  /** Every fare transaction of this world's trips in the journal with its entries, oldest first. Another suite's rows may have come with the clone. */
  const journal = () => all<{ instruction: string; kind: string; currency: string; entries: Array<{ account: string; owner: string; minor: number }> }>(`
    SELECT t.cause_id AS instruction, t.kind, t.currency::text AS currency, json_agg(json_build_object('account',a.account_type,
      'owner',coalesce(pr.name,pp.label),'minor',e.amount_minor::int) ORDER BY a.account_type) AS entries
    FROM public.payment_transactions t JOIN public.payment_ledger_entries e ON e.transaction_id=t.id JOIN public.payment_accounts a ON a.id=e.account_id
    LEFT JOIN public.payment_parties pp ON pp.id=a.owner_id LEFT JOIN public.profiles pr ON pr.id=pp.profile_id
    WHERE t.scope='trail_fare' AND t.cause_id IN (SELECT id::text FROM public.trail_fare_instructions WHERE trip_id=ANY($1::uuid[])) GROUP BY t.id ORDER BY t.created_at,t.id`, [trips]);
  /** Net paid by each payer in each currency, from the journal alone. Zero-sum per currency is asserted on the way. */
  async function balances() {
    const net: Record<string, number> = {}, sums: Record<string, number> = {};
    for (const t of await journal()) for (const e of t.entries) {
      sums[t.currency] = (sums[t.currency] ?? 0) + e.minor;
      if (e.account === "user_receivable") net[`${e.owner} ${t.currency}`] = (net[`${e.owner} ${t.currency}`] ?? 0) + e.minor;
    }
    for (const [c, v] of Object.entries(sums)) assert.equal(v, 0, `the ${c} journal balances`);
    return net;
  }
  /** Every stored row one instruction owns, complete: the proof that a sibling did not change. */
  const receipts = async (instruction: string) => ({
    instruction: await all("SELECT to_jsonb(i) AS r FROM public.trail_fare_instructions i WHERE id=$1", [instruction]),
    booking: await all("SELECT to_jsonb(b) AS r FROM public.trail_fare_bookings b JOIN public.trail_fare_instructions i USING(issuer,booking) WHERE i.id=$1", [instruction]),
    journal: (await journal()).filter((t) => t.instruction === instruction),
  });

  /** The fare instructions and journal with people and bookings named, so two runs can be compared. */
  async function books() {
    const rows = await all<{ id: string; payer: string; booking: string; minor: number; currency: string; withdrawn: boolean; claimed: boolean }>(`SELECT id, payer, booking,
      (material->>'amount_minor')::int AS minor, material->>'currency' AS currency, withdrawn_at IS NOT NULL AS withdrawn, claimed_at IS NOT NULL AS claimed
      FROM public.trail_fare_instructions WHERE trip_id=ANY($1::uuid[]) ORDER BY created_at, id`, [trips]);
    const named = new Map(rows.map((r) => [r.id, r.booking]));
    return { instructions: rows.map(({ id: _, ...r }) => ({ ...r, payer: person(r.payer) })),
      journal: (await journal()).map((t) => ({ ...t, instruction: named.get(t.instruction) ?? t.instruction })), processor: await processed(), balances: await balances() };
  }
  /** Written only when PAID_CHANGE_EVIDENCE names a directory. */
  function evidence(label: string, data: unknown) {
    const dir = process.env["PAID_CHANGE_EVIDENCE"];
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}/${label}.json`, JSON.stringify(data, null, 2) + "\n");
  }

  /** Another session on this world's own database. Whoever opens it ends it. */
  const session = async () => { const c = new pg.Client({ connectionString: urlFor(name) }); await c.connect(); return c; };
  /**
   * A copy of this world's database as it is now, and its address. Whoever asks for it drops it. PostgreSQL copies only
   * a database that nobody is connected to, so no worker may run, and this world connects again afterwards.
   */
  const copy = async (label: string) => {
    const url = urlFor(`${name}_${label}`);
    await db.end();
    useDatabase(urlFor("postgres"));
    try { exec(`CREATE DATABASE ${name}_${label} TEMPLATE ${name}`, { timeoutMs: 180_000 }); } finally { useDatabase(urlFor(name)); }
    db = await session();
    await db.query("SET TIME ZONE 'UTC'");
    return { url, drop: () => { useDatabase(urlFor("postgres")); try { exec(`DROP DATABASE ${name}_${label} WITH (FORCE)`); } finally { useDatabase(urlFor(name)); } } };
  };
  const end = close;
  close = async () => { await db.end(); await end(); };

  return { id, trip: shared, newTrip, session, copy, get db() { return db; }, all, one, command, kernel, place, person, day, worker, race, reservations, deliver, buddyBooking, buddyBooks, authorize, hold, buy, buyShared, refund, standing, choice, processor, operations, processed, journal, balances, books, evidence, receipts, desk,
    /** What a worker is told by the processor, when that is not what the processor did. `null` ends it. */
    distort: (f: typeof distorted) => { distorted = f; },
    refuse: (r: typeof refused) => { refused = r; },
    /**
     * The next `method` matching the optional idempotency key leaves the worker but reaches the processor only after `release()`. `arrived` says it has left.
     * `release` may also end the worker: before the request reached the processor, or after it took effect. `cancel`
     * gives up waiting for a request that never came.
     */
    stall(method: string, key?: string) {
      let arrived!: () => void, release!: (how?: Release) => void;
      // Nothing may come: the call can be refused before it is made. That has to fail here and say so, not wait for the end of the run.
      const left = new Promise<void>((r, never) => {
        const limit = setTimeout(() => never(new Error(`${method} was not called within two minutes`)), 120_000);
        arrived = () => { clearTimeout(limit); r(); };
      });
      left.catch(() => {});
      const mine = { method, key, arrived, released: new Promise<Release>((r) => { release = (how = "answer") => r(how); }) };
      stalled = mine;
      return { arrived: left, release, cancel: () => { if (stalled === mine) stalled = null; arrived(); } };
    },
    /** Returns a way to take it back, for a `method` that was never called. Says whether it still had to be. */
    loseReply: (method: string, when: "before" | "after") => { const mine = { method, when }; lost = mine; return () => { const unused = lost === mine; if (unused) lost = null; return unused; }; },
    close };
}
export type World = Awaited<ReturnType<typeof paidChangeWorld>>;

// The shared template includes 4403. Payment-only templates stop earlier.
// Exercise the real dependency guard before testing 4395's own rollback rules.
export async function removeDeletionDependency(w: World, preflight: string, rollback: string) {
  const installed = (name: string) => w.one<boolean>(`SELECT to_regprocedure('public.${name}(uuid)') IS NOT NULL`);
  const original = "account_trail_payment_open", operator = "account_trail_payment_needs_operator";
  const hadOriginal = await installed(original);
  const probe = (name: string) => w.one<boolean>(`SELECT public.${name}('00000000-0000-4000-8000-000000000001')`);
  const before = hadOriginal ? await probe(original) : null;
  const mustRefuse = async (reason: RegExp, checkOperator: boolean) => {
    const priorHold = checkOperator ? await probe(operator) : null;
    for (const script of [preflight, rollback]) {
      try { await assert.rejects(w.db.query(script), reason); }
      finally { await w.db.query("ROLLBACK"); }
      if (hadOriginal) assert.equal(await probe(original), before);
      if (checkOperator) assert.equal(await probe(operator), priorHold);
    }
  };
  // 4411 has its own triggers. An older rollback can leave them behind without 4403.
  if (await installed(operator)) {
    await mustRefuse(/4411 is installed/, true);
    await w.db.query(readFileSync(new URL("../../../../../db/rollback/2026-12-22-4411-trail-payment-operator-hold-rollback.sql", import.meta.url), "utf8"));
    assert.equal(await installed(operator), false);
    if (hadOriginal) assert.equal(await probe(original), before);
  }
  if (hadOriginal) {
    await mustRefuse(/4403 is installed/, false);
    await w.db.query(readFileSync(new URL("../../../../../db/rollback/2026-12-19-4403-account-deletion-open-ends-rollback.sql", import.meta.url), "utf8"));
  }
  // 4440 changed trail_fare_over, so it comes off before 4395 too. These worlds have nobody who left a trip.
  if (await w.one<boolean>("SELECT to_regprocedure('public.trip_apply_departure(uuid,uuid,timestamptz)') IS NOT NULL")) {
    for (const script of [preflight, rollback]) {
      try { await assert.rejects(w.db.query(script), /4440 is installed/); }
      finally { await w.db.query("ROLLBACK"); }
    }
    if (await w.one<boolean>("SELECT to_regclass('public.trip_departure_notices') IS NOT NULL")) await w.db.query(noticesOff());
    await w.db.query(rollbackOf(4440));
  }
  return hadOriginal;
}
