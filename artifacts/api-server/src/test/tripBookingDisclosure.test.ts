/**
 * What of a booking leaves the server, and for whom (server/trips/bookingAnswer.ts): the pasted confirmation stays here,
 * the booking code goes to its owner alone, a booking that waits for confirmation or was dismissed is its owner's, and
 * across a block nobody reads whose booking it is, when or where.
 *
 * Run: node --import tsx/esm --test src/test/tripBookingDisclosure.test.ts
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import express from "express";

import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import offlineRouter from "../routes/tripOffline.js";
import readinessRouter from "../routes/tripReadiness.js";
import reservationsRouter from "../routes/tripReservations.js";
import projectionsRouter from "../server/trips/readRoutes/tripProjections.js";
import { toolReplanDay, toolSimulatePlan } from "../compass/CompassTools.js";
import { bookingAnswer, sideEffectsForCrew } from "../server/trips/bookingAnswer.js";
import { resolveShareProjections } from "../services/telegraph/shareables.js";
import type { BookingSideEffects } from "../domain/trips/services/TripImpactPreview.js";

type Row = Record<string, any>;
const id = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const [OWNER, ANA, BEN, HOST, TRIP, STAY, FLIGHT] = [id(1), id(2), id(3), id(4), id(5), id(6), id(7)];
const PEOPLE: Record<string, string> = { owner: OWNER, ana: ANA, ben: BEN, host: HOST };
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

let db: Record<string, Row[]>; let broken: Set<string>; let links: () => Row | null = () => null; let rpcs: Record<string, (args: Row) => unknown> = {};
function client(): any {
  return {
    auth: { getUser: async (token: string) => ({ data: { user: { id: PEOPLE[token] } }, error: null }) },
    rpc: async (name: string, args: Row) => ({ data: name === "trip_reservation_links_for" ? links() : rpcs[name]?.(args) ?? null, error: null }),
    from(table: string) {
      const tests: Array<(r: Row) => boolean> = [];
      let write: { op: "insert" | "update" | "delete"; value: Row } | null = null;
      const run = () => {
        if (broken.has(table)) return { data: null, error: { code: "57014", message: `${table} unreadable` } };
        const all = (db[table] ??= []), hit = all.filter((r) => tests.every((t) => t(r)));
        if (write?.op === "insert") { const added = [write.value].flat().map((r, i) => ({ id: id(800 + all.length + i), created_at: inHours(0), ...r })); all.push(...added); return { data: added, error: null }; }
        if (write?.op === "update") for (const r of hit) Object.assign(r, write.value);
        if (write?.op === "delete") db[table] = all.filter((r) => !hit.includes(r));
        return { data: hit.map((r) => ({ ...r })), error: null, count: hit.length };
      };
      const one = async () => { const r = run(); return { ...r, data: r.data?.[0] ?? null }; };
      const b: any = {
        eq: (c: string, v: unknown) => (tests.push((r) => r[c] === v), b), neq: (c: string, v: unknown) => (tests.push((r) => r[c] !== v), b),
        is: (c: string, v: unknown) => (tests.push((r) => (r[c] ?? null) === v), b), in: (c: string, v: unknown[]) => (tests.push((r) => v.includes(r[c])), b),
        insert: (value: Row) => ((write = { op: "insert", value }), b), upsert: (value: Row) => { const keys = [value].flat().map((r) => r.dedupe_key); db[table] = (db[table] ?? []).filter((r) => !r.dedupe_key || !keys.includes(r.dedupe_key)); write = { op: "insert", value }; return b; },
        update: (value: Row) => ((write = { op: "update", value }), b), delete: () => ((write = { op: "delete", value: {} }), b),
        maybeSingle: one, single: one, then: (ok: any, no: any) => Promise.resolve().then(run).then(ok, no),
      };
      for (const same of ["select", "order", "limit", "or", "not", "gte", "lte", "gt", "lt", "range"]) b[same] = () => b;
      return b;
    },
  };
}

/** Ana's hotel, with what must stay with her in every column that can hold it. */
const stay = (o: Row = {}): Row => ({
  id: STAY, trip_id: TRIP, user_id: ANA, type: "stay", title: "Hotel Azul", location_name: "Rua do Sol 5", starts_at: "2031-05-10T15:00:00+00:00", ends_at: "2031-05-12T11:00:00+00:00",
  confirmation_ref: "CODE77", raw_text: "Dear Ana Silva, card ending 4242", cancellation_deadline_at: null, extraction_confidence: 0.9, status: "confirmed", created_from: "paste", version: 1,
  extraction: { type: "stay", title: "Hotel Azul", confirmationRef: "CODE77", guest: "Ana Silva", startsAt: "2031-05-10T15:00", endsAt: "2031-05-12, ask for Ana Silva", cancellationDeadlineAt: null },
  guest_phone: "+351 4242", ...o,
});
const SECRETS = /CODE77|Ana Silva|4242/;
const flight = (o: Row = {}): Row => stay({ id: FLIGHT, type: "flight", title: "TP 123", location_name: "Lisbon", confirmation_ref: null, raw_text: null, extraction: { type: "flight", startsAt: "2031-05-10T07:00Z", endsAt: "2031-05-10T10:00Z" }, starts_at: "2031-05-10T07:00:00+00:00", ends_at: "2031-05-10T10:00:00+00:00", ...o });

let server: Server; let base = "";
async function call(who: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any; text: string }> {
  const res = await fetch(`${base}/api/trips/${TRIP}${path}`, { method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json", connection: "close", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text(); return { status: res.status, body: text ? JSON.parse(text) : null, text };
}
const list = async (who: string, query = "") => { const r = await call(who, "GET", `/reservations${query}`); assert.equal(r.status, 200, r.text); return r; };
const flag = (name: string) => { db.feature_flags!.push({ flag: name, enabled: true }); };
const block = (from: string, to: string) => { db.blocks = [{ id: id(90), blocker_id: from, blocked_id: to }]; };
/** Ana and Ben across a block in either direction, and with blocks that cannot be read. */
async function acrossBlocks(check: (state: "more" | "unchecked", name: string) => Promise<void>) {
  for (const [from, to] of [[ANA, BEN], [BEN, ANA]] as const) { block(from, to); await check("more", from === ANA ? "Ana blocked Ben" : "Ben blocked Ana"); }
  db.blocks = []; broken.add("blocks"); await check("unchecked", "blocks unreadable"); broken.delete("blocks");
}

before(async () => {
  process.env.TRIP_OFFLINE_BUNDLE_SECRET ??= "booking-disclosure-test-secret";
  const app = express(); app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { error() {}, info() {}, warn() {} }; next(); });
  for (const r of [reservationsRouter, offlineRouter, readinessRouter, projectionsRouter]) app.use("/api", r);
  server = createServer(app); await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => { _setTestClient(null, false); _setTestServiceClient(null); server.close(); });
beforeEach(() => {
  broken = new Set(); rpcs = {};
  db = {
    trips: [{ id: TRIP, owner_id: OWNER, title: "Portugal", start_date: "2031-05-09", end_date: "2031-05-14", timezone: "Europe/Lisbon", status: "planning", version: 1, destination_city: "Lisbon", destination_country: "PT" }],
    trip_members: Object.entries(PEOPLE).map(([name, user_id]) => ({ trip_id: TRIP, user_id, role: name === "owner" ? "owner" : name === "host" ? "co_host" : "member", status: "accepted" })),
    feature_flags: ["reservation_import_enabled", "trip_readiness_enabled", "trip_operational_projections_enabled"].map((flag) => ({ flag, enabled: true })),
    trip_reservations: [stay()], trip_plan_items: [], blocks: [],
  };
  const c = client(); _setTestClient(c, true); _setTestServiceClient(c);
});

describe("the answer with a booking", () => {
  it("has named columns, the texts of its times, and the code for its owner alone", () => {
    const { guest_phone: _phone, raw_text: _text, confirmation_ref, extraction: _read, ...rest } = stay();
    const extraction = { type: "stay", startsAt: "2031-05-10T15:00", endsAt: "?", cancellationDeadlineAt: null };
    assert.deepEqual(bookingAnswer(ANA, stay()), { ...rest, extraction, confirmation_ref });
    assert.deepEqual(bookingAnswer(BEN, stay()), { ...rest, extraction, confirmation_ref: null });
    assert.equal(bookingAnswer(ANA, stay({ extraction: null })).extraction, null, "the app has to know that no text is left");
    assert.equal("type" in bookingAnswer(ANA, stay({ extraction: { type: "for Ana Silva" } })).extraction, false);
  });

  it("holds none of it for the others in the list, and the code for its owner", async () => {
    for (const who of ["ben", "owner", "host"]) { const r = await list(who); assert.equal(r.body.reservations.length, 1); assert.doesNotMatch(r.text, SECRETS, who); }
    const own = await list("ana");
    assert.equal(own.body.reservations[0].confirmation_ref, "CODE77");
    assert.doesNotMatch(own.text, /Ana Silva|4242/);
    assert.deepEqual([own.body.notShown, (await list("ben")).body.notShown], [null, null]);
  });

  it("holds none of it after a change by the trip's owner or a co-host", async () => {
    const HISTORY = ["trip_operational_projections_enabled"], KERNEL = [...HISTORY, "trip_kernel_enabled"];
    const reviewed = { version: 1, title: "Hotel", type: "stay", startsAt: "2031-05-10T15:00:00.000Z", endsAt: "2031-05-12T11:00:00.000Z" };
    const inPlan = { id: id(70), trip_id: TRIP, creator_id: ANA, title: "Hotel Azul", category: "accommodation", source_type: "manual", source_id: STAY, status: "confirmed", version: 1, day_date: "2031-05-10", starts_at: null, ends_at: null, notes: null, removed_at: null, location_is_private: false, privacy_scope: "crew" }; // as a confirmation stores it
    const changes: Array<{ name: string; flags?: string[]; row?: Row; plan?: Row; who?: string[]; method: string; path?: string; body?: Row; headers?: Record<string, string>; status?: string }> = [
      { name: "a change", method: "PATCH", body: { title: "Hotel" } },
      { name: "a change of the version that was read", flags: HISTORY, method: "PATCH", body: { title: "Hotel" }, headers: { "if-match": "1" } },
      { name: "a change with the history on", flags: HISTORY, method: "PATCH", body: { title: "Hotel" } },
      { name: "a confirmation that adds it to the plan", method: "POST", path: "/confirm", body: { addToPlan: true } },
      { name: "a confirmation through the kernel", flags: KERNEL, method: "POST", path: "/confirm", body: { addToPlan: true } },
      { name: "a reviewed confirmation through the kernel", flags: KERNEL, method: "POST", path: "/confirm", body: { addToPlan: true, reviewed } },
      { name: "a dismissal", method: "POST", path: "/dismiss", body: {}, status: "dismissed" },
      { name: "a cancellation", flags: HISTORY, method: "DELETE", who: ["owner"], status: "cancelled" },
      { name: "a cancellation with its plan item", flags: HISTORY, plan: inPlan, method: "DELETE", who: ["owner"], status: "cancelled" },
      { name: "a second cancellation", flags: HISTORY, row: { status: "cancelled", cancelled_at: inHours(-1) }, method: "DELETE", who: ["owner"], status: "cancelled" },
      { name: "a deletion that got no reply, sent again", flags: HISTORY, row: { status: "dismissed", version: 2 }, method: "DELETE", who: [], headers: { "if-match": "1" }, status: "dismissed" },
    ];
    rpcs = {
      trip_confirm_reviewed_reservation: () => ({ reservation: db.trip_reservations![0], planItem: { id: id(70) }, tripVersion: 2 }),
      trip_kernel_execute: () => ({ ok: true, version: 2, event_id: 71, result: { id: id(70) } }),
      trip_cancel_reviewed_reservation: () => ({ reservation: Object.assign(db.trip_reservations![0]!, { status: "cancelled", cancelled_at: inHours(0) }), tripVersion: 2 }),
    };
    for (const { name, flags = [], row = {}, plan, who = ["owner", "host"], method, path = "", body, headers, status = "confirmed" } of changes) for (const person of [...who, "ana"]) {
      db.feature_flags = []; ["reservation_import_enabled", ...flags].forEach(flag);
      db.trip_reservations = [stay(row)]; db.trip_plan_items = plan ? [{ ...plan }] : [];
      const r = await call(person, method, `/reservations/${STAY}${path}`, body, headers);
      assert.equal(r.status, 200, `${name} ${person}: ${r.text}`);
      assert.deepEqual([r.body.reservation.id, r.body.reservation.status], [STAY, status], `${name} ${person}`);
      assert.doesNotMatch(r.text, person === "ana" ? /Ana Silva|4242/ : SECRETS, `${name} ${person}`);
      if (person === "ana") assert.equal(r.body.reservation.confirmation_ref, "CODE77", name);
      assert.equal(db.trip_reservations[0].confirmation_ref, "CODE77", "it stays with the booking");
    }
  });

  it("holds none of the pasted text of a booking that was typed in, also for the one who did", async () => {
    const r = await call("ben", "POST", "/reservations", { type: "stay", title: "Hotel", confirmationRef: "MINE1" });
    assert.equal(r.status, 201, r.text);
    assert.deepEqual([r.body.reservation.confirmation_ref, "raw_text" in r.body.reservation, "raw_text" in db.trip_reservations!.at(-1)!], ["MINE1", false, true]);
  });

  it("the code is changed by the one whose booking it is, and by nobody who cannot see it", async () => {
    for (const who of ["owner", "host"]) for (const confirmationRef of ["WRONG1", null]) {
      const r = await call(who, "PATCH", `/reservations/${STAY}`, { title: "Hotel", confirmationRef });
      assert.deepEqual([r.status, db.trip_reservations![0]!.confirmation_ref, db.trip_reservations![0]!.title], [403, "CODE77", "Hotel Azul"], who);
    }
    assert.equal((await call("ana", "PATCH", `/reservations/${STAY}`, { confirmationRef: "NEW88" })).body.reservation.confirmation_ref, "NEW88");
  });

  it("does not bring the code to the crew in the notes of the plan", async () => {
    db.trip_reservations = [stay({ status: "pending_confirm" })];
    const r = await call("ana", "POST", `/reservations/${STAY}/confirm`, { addToPlan: true });
    assert.equal(r.status, 200, r.text);
    assert.equal(db.trip_plan_items.length, 1, "CONTROL: it is in the plan");
    assert.doesNotMatch(JSON.stringify(db.trip_plan_items), SECRETS);
  });
});

describe("a booking that waits for its owner's confirmation, or was dismissed", () => {
  it("is in the list of its owner alone", async () => {
    for (const status of ["pending_confirm", "dismissed"]) {
      db.trip_reservations = [stay({ status }), flight()];
      assert.deepEqual((await list("ana")).body.reservations.map((b: Row) => b.id), [STAY, FLIGHT]);
      assert.equal((await list("ana", `?status=${status}`)).body.reservations.length, 1);
      for (const who of ["ben", "owner", "host"]) {
        const r = await list(who);
        assert.deepEqual([r.body.reservations.map((b: Row) => b.id), r.body.notShown], [[FLIGHT], null], `${status} ${who}`);
        assert.equal((await list(who, `?status=${status}`)).body.reservations.length, 0);
      }
    }
  });

  it("does not open by its id for anybody else, also not for the trip's owner or a co-host", async () => {
    db.trip_reservation_events = [];
    for (const status of ["pending_confirm", "dismissed"]) {
      const row = stay({ status }); db.trip_reservations = [row]; const before = { ...row };
      for (const who of ["ben", "owner", "host"]) for (const [method, path, body] of [["PATCH", "", {}], ["POST", "/confirm", {}], ["POST", "/dismiss", {}], ["DELETE", ""], ["GET", "/history"], ["POST", "/compensation", {}]] as const) {
        const r = await call(who, method, `/reservations/${STAY}${path}`, body);
        assert.equal(r.status, 404, `${status} ${who} ${method} ${path}`); assert.doesNotMatch(r.text, /Hotel Azul|Rua do Sol|2031/);
      }
      assert.deepEqual(db.trip_reservations, [before], "and nothing is changed");
      assert.equal((await call("ana", "GET", `/reservations/${STAY}/history`)).status, 200, "CONTROL");
    }
    assert.equal((await call("ana", "POST", `/reservations/${STAY}/confirm`, {})).body.reservation.status, "confirmed", "CONTROL");
  });

  it("stays its owner's when they delete it; a confirmed one that is cancelled stays in everybody's list", async () => {
    for (const [status, after, others] of [["pending_confirm", "dismissed", []], ["dismissed", "dismissed", []], ["confirmed", "cancelled", [STAY]]] as const) {
      db.trip_reservations = [stay({ status })];
      const r = await call("ana", "DELETE", `/reservations/${STAY}`);
      assert.deepEqual([r.status, r.body.reservation.status, r.body.idempotent ?? false, "cancelled_at" in db.trip_reservations[0]!], [200, after, status === "dismissed", after === "cancelled"], status);
      for (const who of ["ben", "owner"]) assert.deepEqual((await list(who)).body.reservations.map((b: Row) => b.id), others, `${status} ${who}`);
      assert.equal((await list("ana")).body.reservations.length, 1, status);
    }
  });

  it("opens as a card in a chat for its owner alone, and a dismissed one for nobody", async () => {
    const card = async (who: string) => { const [r]: any[] = await resolveShareProjections(client(), PEOPLE[who]!, id(95), [{ objectType: "RESERVATION", objectId: STAY }]); return r.available ? r.projection.title : r.reason; };
    for (const [status, own, others] of [["pending_confirm", "Hotel Azul", "not_found"], ["dismissed", "deleted", "not_found"], ["confirmed", "Hotel Azul", "Hotel Azul"], ["cancelled", "Hotel Azul", "Hotel Azul"]] as const) {
      db.trip_reservations = [stay({ status })];
      for (const who of ["ana", "ben", "owner", "host"]) assert.equal(await card(who), who === "ana" ? own : others, `${status} ${who}`);
    }
  });

  it("is no arrival, and a dismissed or cancelled one is none for its owner either", async () => {
    const arrives = async (who: string) => (await call(who, "GET", "/arrival-board")).body.board.find((b: Row) => b.userId === ANA).arrival?.label ?? null;
    for (const [status, own, others] of [["confirmed", "TP 123", "TP 123"], ["pending_confirm", "TP 123", null], ["dismissed", null, null], ["cancelled", null, null]] as const) {
      db.trip_reservations = [flight({ status })];
      assert.deepEqual([await arrives("ana"), await arrives("ben")], [own, others], status);
    }
  });
});

describe("a booking across a block", () => {
  beforeEach(() => { db.trip_reservations = [stay(), flight({ user_id: BEN, title: "Ben's flight", location_name: "Porto" })]; });
  const HERS = /Hotel Azul|Rua do Sol|2031-05-12|00000006-|CODE77/;

  it("is left out of the list, which says so", async () => {
    await acrossBlocks(async (state, name) => {
      const [ben, ana] = [await list("ben"), await list("ana")];
      assert.deepEqual([ben.body.reservations.map((b: Row) => b.title), ben.body.notShown], [["Ben's flight"], state], name);
      assert.doesNotMatch(ben.text, HERS, name);
      assert.deepEqual([ana.body.reservations.map((b: Row) => b.title), ana.body.notShown], [["Hotel Azul"], state], name);
      assert.equal((await list("owner")).body.reservations.length, state === "more" ? 2 : 0, `CONTROL: ${name}`);
    });
  });

  it("does not open by its id, also not for the trip's owner", async () => {
    for (const [from, to] of [[OWNER, ANA], [ANA, OWNER]]) {
      block(from!, to!);
      for (const [method, path] of [["PATCH", ""], ["POST", "/confirm"], ["POST", "/dismiss"], ["DELETE", ""], ["GET", "/history"], ["POST", "/compensation"]] as const) assert.equal((await call("owner", method, `/reservations/${STAY}${path}`, method === "GET" ? undefined : { title: "x" })).status, 404, `${method} ${path}`);
    }
    db.blocks = []; broken.add("blocks");
    assert.equal((await call("owner", "PATCH", `/reservations/${STAY}`, { title: "x" })).status, 503);
    assert.equal(db.trip_reservations[0].title, "Hotel Azul");
    assert.equal((await call("ana", "PATCH", `/reservations/${STAY}`, { title: "Mine" })).status, 200, "her own opens without the blocks");
  });

  it("is left out of the offline copy, which says so", async () => {
    const copy = async (who: string) => { const r = await call(who, "GET", "/offline-bundle"); assert.equal(r.status, 200, r.text); const { contents, notCarried } = r.body.bundle; return { places: contents.criticalAddresses.map((a: Row) => a.address), notCarried, text: r.text }; };
    await acrossBlocks(async (state, name) => {
      const ben = await copy("ben");
      assert.deepEqual(ben.places, ["Porto"], name); assert.doesNotMatch(ben.text, HERS, name);
      assert.deepEqual((await copy("ana")).places, ["Rua do Sol 5"], name);
      assert.deepEqual([typeof ben.notCarried.reservations, typeof ben.notCarried.moreReservations], state === "more" ? ["undefined", "string"] : ["string", "undefined"], name);
    });
    const all = await copy("owner");
    assert.deepEqual([all.places, "reservations" in all.notCarried, "moreReservations" in all.notCarried], [["Rua do Sol 5", "Porto"], false, false], "CONTROL");
  });

  it("is left out of the bookings linked from another trip, which are shown with the hours as they were booked", async () => {
    const link = (b: Row) => ({ id: b.id, title: b.title, type: b.type, status: b.status, start: b.starts_at, end: b.ends_at, note: "" });
    const origin = id(8); db.trips.push({ ...db.trips[0], id: origin, timezone: "Asia/Bangkok" }); db.trip_reservations = [stay({ trip_id: origin, starts_at: "2031-05-10T15:00:00+00:00", ends_at: "2031-05-12T00:00:00+00:00", extraction: { type: "stay", startsAt: "2031-05-10T15:00", endsAt: "2031-05-12" } }), flight({ user_id: BEN, trip_id: origin })];
    links = () => ({ links: db.trip_reservations.map(link) });
    const read = async (who: string) => { const r = await call(who, "GET", "/linked-reservations"); assert.equal(r.status, 200, r.text); return r; };
    await acrossBlocks(async (state, name) => { const r = await read("ben"); assert.deepEqual([r.body.links.map((l: Row) => l.title), r.body.notShown], [["TP 123"], state], name); assert.doesNotMatch(r.text, HERS, name); });
    const { links: all, notShown } = (await read("owner")).body;
    assert.deepEqual([all.map((l: Row) => [l.title, l.shownStart, l.shownEnd]), notShown], [[["Hotel Azul", "2031-05-10T15:00:00", "2031-05-12"], ["TP 123", null, null]], null], "an exact time stays the instant that it is");
    broken.add("trip_reservations"); assert.equal((await call("owner", "GET", "/linked-reservations")).status, 503);
    links = () => ({ trips: [{ id: origin, title: "Other", linked: false, note: null }] });
    assert.equal((await call("ana", "GET", `/reservations/${STAY}/links`)).body.trips.length, 1, "CONTROL: the trips that a booking can be linked to");
  });

  it("is not named by the change of a plan at its hour", async () => {
    db.trip_plan_items = [{ id: id(70), trip_id: TRIP, creator_id: BEN, title: "Lunch", category: "dining", source_type: "event", source_id: id(71), status: "confirmed", day_date: "2031-05-11", starts_at: "2031-05-11T12:00:00+00:00", ends_at: "2031-05-11T13:00:00+00:00", privacy_scope: "crew", plan_scope: "ALL_CREW", location_is_private: false, removed_at: null }];
    const preview = async () => { const r = await call("ben", "POST", "/proposals/preview", { change: { kind: "cancel_plan", targetId: id(70) } }); assert.equal(r.status, 200, r.text); return r; };
    db.trip_reservations = [stay({ title: "Lunch hotel", extraction: { type: "stay", startsAt: "2031-05-10T15:00Z", endsAt: "2031-05-12T11:00Z" } })];
    const open = await preview(); assert.match(open.text, /Lunch hotel/, "CONTROL"); assert.equal(open.body.unread.includes("trip_reservations"), false, "CONTROL");
    await acrossBlocks(async (state, name) => {
      const r = await preview(); assert.doesNotMatch(r.text, /Lunch hotel|2031-05-12|00000006-/, name); assert.equal(r.body.unread.includes("trip_reservations"), state === "unchecked", name);
    });
  });

  it("is said to be missing where the change of a plan is judged, without a word on whose it is", async () => {
    const lunch = { id: id(70), trip_id: TRIP, creator_id: BEN, title: "Lunch", category: "dining", source_type: "place", source_id: id(71), status: "confirmed", day_date: "2031-05-11", starts_at: "2031-05-11T12:00:00+00:00", ends_at: "2031-05-11T13:00:00+00:00", privacy_scope: "crew", plan_scope: "ALL_CREW", location_is_private: false, removed_at: null, version: 1 };
    db.trip_plan_items = [lunch];
    const own = flight({ user_id: BEN, title: "Lunch" });
    const ask = async (path: string, body: Row) => { const r = await call("ben", "POST", path, body); assert.equal(r.status, 200, r.text); return r.body; };
    const cancel = { change: { kind: "cancel_plan", targetId: id(70) } }, add = { change: { kind: "add_plan", title: "Tea", startsAt: "2031-05-11T16:00:00.000Z" } };
    const MISSING = "not every booking was looked at";
    const effects = async () => [
      (await ask("/proposals/preview", cancel)).preview, (await ask("/simulate", cancel)).simulation.impact,
      (await ask("/replan", { day: "2031-05-11", dropPlanIds: [id(70)] })).diff.entries.find((e: Row) => e.planId === id(70) && e.impact).impact,
    ];
    for (const bookings of [[stay()], [stay(), own]]) {
      db.trip_reservations = bookings; db.blocks = [];
      for (const { summary, bookingSideEffects: { explanation } } of await effects()) assert.equal(`${summary} ${explanation}`.includes(MISSING), false, "CONTROL: nothing is missing");
      block(ANA, BEN);
      for (const { summary, crewSummary, bookingSideEffects: { explanation, bookingsAtRisk } } of await effects()) {
        assert.deepEqual([summary.includes(MISSING), crewSummary.includes(MISSING), explanation.at(-1)], [true, true, MISSING]);
        assert.deepEqual([bookingsAtRisk.length, explanation[0]], bookings.length === 1 ? [0, "no booking that was looked at is at risk"] : [1, "1 booking(s) at risk"]);
      }
      assert.ok((await ask("/simulate", cancel)).simulation.explanation.includes(MISSING));
      for (const table of ["blocks", "trip_reservations"]) {
        broken.add(table);
        for (const { summary, bookingSideEffects: { explanation } } of await effects()) assert.deepEqual([summary.includes(MISSING), explanation.at(-1)], [true, MISSING], `${table} unreadable`);
        broken.delete(table);
      }
      assert.deepEqual((await ask("/proposals/preview", add)).preview.bookingSideEffects.explanation, ["no booking is at risk"], "an addition puts none at risk");
    }
  });
});

describe("a free cancellation that ends soon", () => {
  const soon = () => stay({ cancellation_deadline_at: inHours(24) });
  const deadlines = async (who: string, path = "/readiness?refresh=1") => { const r = await call(who, "GET", path); assert.equal(r.status, 200, r.text); return { items: r.body.items?.filter((i: Row) => i.category === "reservations" && i.status === "action_needed") as Row[], text: r.text }; };

  it("names the booking to those who may know of it", async () => {
    db.trip_reservations = [soon()];
    for (const who of ["ana", "ben"]) { const { items } = await deadlines(who); assert.deepEqual([items.length, items[0]!.title, items[0]!.actionRef], [1, "Cancellation deadline soon: Hotel Azul", { reservationId: STAY }], who); }
  });

  const UNREAD = "Reservation deadlines could not be checked";
  const about = async (who: string, path: string) => { const r = await call(who, "GET", path); assert.equal(r.status, 200, r.text); return { titles: (r.body.items as Row[]).filter((i) => i.category === "reservations").map((i) => i.title), text: r.text }; };
  const nextStep = async (who: string) => { const r = await call(who, "GET", "/next-best-action"); assert.equal(r.status, 200, r.text); return r; };

  it("is not told to those who may not know of the booking, and could do nothing about it, also not from the stored items", async () => {
    const check = async (name: string, instead: string[]) => {
      for (const path of ["/readiness?refresh=1", "/readiness"]) {
        const ben = await about("ben", path);
        assert.deepEqual(ben.titles, instead, `${name} ${path}`); assert.doesNotMatch(ben.text, /Hotel Azul|TP 123|00000006-|00000007-/, `${name} ${path}`);
        assert.deepEqual((await about("ana", path)).titles, ["Cancellation deadline soon: Hotel Azul", "Cancellation deadline soon: TP 123"], `CONTROL: ${name} ${path}`);
      }
      const next = await nextStep("ben");
      assert.doesNotMatch(next.text, /Hotel Azul|TP 123|00000006-|Cancellation deadline/, name); assert.equal(next.body.primary.title === UNREAD, instead.length > 0, name);
      assert.match((await nextStep("ana")).body.primary.title, /^Cancellation deadline soon: Hotel Azul/, `CONTROL: ${name}`);
    };
    db.trip_reservations = [soon(), flight({ cancellation_deadline_at: inHours(30) })];
    await acrossBlocks((state, name) => check(name, state === "unchecked" ? [UNREAD] : []));
    db.trip_reservations = [{ ...soon(), status: "pending_confirm" }, flight({ cancellation_deadline_at: inHours(30), status: "pending_confirm" })];
    await check("not confirmed", []);
  });

  it("ends for its owner too with the booking; and one that cannot be read now is not called somebody else's", async () => {
    for (const gone of [[], [{ ...soon(), status: "cancelled" }], [{ ...soon(), status: "dismissed" }]]) {
      db.trip_reservations = [soon()]; assert.equal((await about("ana", "/readiness?refresh=1")).titles.length, 1, "CONTROL");
      db.trip_reservations = gone; assert.deepEqual((await about("ana", "/readiness")).titles, []);
    }
    db.trip_reservations = [soon(), flight({ cancellation_deadline_at: inHours(30) })]; await about("ana", "/readiness?refresh=1"); broken.add("trip_reservations");
    const { titles, text } = await about("ana", "/readiness"); assert.deepEqual(titles, [UNREAD]); assert.doesNotMatch(text, /Hotel Azul|TP 123/);
    assert.equal((await nextStep("ana")).body.primary.title, UNREAD);
  });

  it("counts, as a stay and a way to travel do, only with a booking that stands", async () => {
    for (const [status, stands] of [["confirmed", true], ["pending_confirm", true], ["dismissed", false], ["cancelled", false]] as const) {
      db.trip_reservations = [stay({ status, cancellation_deadline_at: inHours(24) }), flight({ status })];
      const r = await call("ana", "GET", "/readiness?refresh=1"), has = (title: string) => (r.body.items as Row[]).some((i) => i.title.startsWith(title));
      assert.deepEqual([has("No accommodation planned"), has("No transport planned"), has("Cancellation deadline soon")], [!stands, !stands, stands], status);
    }
  });
});

describe("Compass, whose verdict becomes the reason of a proposal that the crew reads", () => {
  it("does not learn of the booking that waits, and names none that is at risk", async () => {
    const lunch = { id: id(70), trip_id: TRIP, creator_id: ANA, title: "Lunch", category: "dining", source_type: "place", source_id: id(71), status: "confirmed", day_date: "2031-05-11", starts_at: "2031-05-11T12:00:00+00:00", ends_at: "2031-05-11T13:00:00+00:00", privacy_scope: "crew", plan_scope: "ALL_CREW", location_is_private: false, removed_at: null, version: 1 };
    db.trip_plan_items = [lunch];
    const deadline = "2031-05-09T10:00:00.000Z", sc = client();
    const read = async () => {
      const simulated: any = await toolSimulatePlan(sc, ANA, { tripId: TRIP, kind: "cancel_plan", targetId: id(70) }); assert.ok(simulated.simulation, JSON.stringify(simulated));
      const replanned: any = await toolReplanDay(sc, ANA, { tripId: TRIP, day: "2031-05-11", dropPlanIds: [id(70)] }); assert.ok(replanned.replan, JSON.stringify(replanned));
      const entry = replanned.replan.entries.find((e: Row) => e.planId === id(70) && e.bookingSideEffects);
      return [[simulated, simulated.simulation.bookingSideEffects], [replanned, entry.bookingSideEffects]] as const;
    };
    db.trip_reservations = [stay({ user_id: BEN })]; block(BEN, ANA);
    for (const [, effects] of await read()) assert.ok(effects.explanation.includes("not every booking was looked at"), "one across a block is still said to be missing");
    db.blocks = [];
    for (const [status, atRisk, said] of [["confirmed", 1, ["1 booking(s) at risk"]], ["dismissed", 0, ["no booking is at risk"]], ["pending_confirm", 0, ["no booking that was looked at is at risk", "not every booking was looked at"]]] as const) {
      db.trip_reservations = [stay({ status, cancellation_deadline_at: deadline, extraction: { type: "stay", startsAt: "2031-05-10T15:00Z", endsAt: "2031-05-12T11:00Z" } })];
      for (const [answer, effects] of await read()) {
        assert.equal(effects.bookingsAtRisk.length, atRisk, `${status}: ${JSON.stringify(effects)}`);
        assert.deepEqual(effects.explanation.filter((line: string) => /at risk|looked at/.test(line)), said, status);
        assert.doesNotMatch(JSON.stringify(answer), atRisk ? /Hotel Azul|2031-05-09/ : /Hotel Azul|2031-05-09|1 reservation|00000006-/, status);
      }
    }
    assert.equal((await call("ana", "POST", "/proposals/preview", { change: { kind: "cancel_plan", targetId: id(70) } })).body.preview.bookingSideEffects.bookingsAtRisk[0].title, "Hotel Azul", "CONTROL: she reads it herself");
  });
});

it("a stored proposal, which the whole crew reads, names no booking that it puts at risk", () => {
  const hour = "2031-05-09T12:00:00.000Z";
  const effects: BookingSideEffects = {
    costsByCurrency: [], potentialCostMinor: null, currency: null, affectedParticipants: [BEN], requiresUserConfirmation: true, cancellationDeadline: hour,
    explanation: ["1 booking(s) at risk", `soonest cancellation deadline ${hour}`],
    bookingsAtRisk: [{ reservationId: STAY, title: "Hotel Azul", cancellationDeadlineAt: hour, deadlinePassed: false, potentialCostMinor: null, currency: null, why: "the plan it is booked for would move" }],
  };
  const told = sideEffectsForCrew(effects);
  assert.doesNotMatch(JSON.stringify(told), /Hotel Azul|2031/);
  assert.deepEqual([told.bookingsAtRisk, told.requiresUserConfirmation, told.explanation], [[{ reservationId: STAY, why: "the plan it is booked for would move" }], true, ["1 booking(s) at risk"]]);
});
