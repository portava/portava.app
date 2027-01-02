/**
 * A private plan is changed and taken out by the person who added it, and by nobody else (the owner's decision of
 * 2026-12-24), against the REAL MIGRATED SCHEMA, through the real supabase-js client and the real routers. Every case
 * reads the row back: a reply says that a handler ran, a row says what is true now (CONTRIBUTING.md, "Testing rule").
 *
 *   A  every door, for the trip's owner, a co-host, a member and a person it was shared with: one answer, nothing written
 *   B  its creator can do everything with it
 *   C  a plan that is not private is as before for everybody
 *   D  what somebody left behind who is no longer on the trip: the trip's owner clears it away or finishes it
 *   E  what cannot be read is refused, never let through; ids are ids however they are written
 *   F  what stays open: the order of the list, and everything a command does that is not the plan's
 *   G  autopilot suggests nothing about it
 *   H  a booking: one's own keeps its plan in step, somebody else's does not change a plan that is private
 *   I  what an app is told of it: `mayChange` beside somebody else's private plan, and beside nothing else
 *
 * Each with the trip kernel on, as production writes a plan, and off.
 *
 * Run (loopback; unsandboxed): LOCAL_DB_URL=... node --import tsx/esm --test src/test/db/privatePlanIsItsCreators.db.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { _setTestClient } from "../../lib/http.js";
import { applyProposal, buildRepairProposals, defaultAutopilotSettings, fetchPlanItems, type TripIssue } from "../../compass/CompassAutopilotEngine.js";
import { OFFLINE_BUNDLE_SCHEMA_VERSION, bundleSigningSecret, verifyOfflineBundle } from "../../domain/trips/services/TripOfflineBundle.js";
import { canModifyPlan } from "../../domain/trips/policies/tripPolicy.js";
import { planItemRefusalOfCommand } from "../../server/trips/planItemCommands.js";
import { PRESSED_SKIP_REASON, openPressedLayoverDb, type PressedDb, type PressedUser } from "./pressedLayoverDb.js";
import { productionBaseFlags, startPressedLayoverApp, type PressedApp, type Reply } from "./pressedLayoverApp.js";

const H = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const NOT_THEIRS = "Only the person who added this private plan can change it.";
const UNREAD = "We could not check this plan item right now. Please try again shortly.";
const FLAGS_ON = {
  trip_kernel_enabled: true, trip_plan_selected_participants_enabled: true, trip_private_anchor_sharing_enabled: true,
  airport_mode_enabled: true, layover_flight_connections_enabled: true, reservation_import_enabled: true,
};
const KINDS = ["a private place", "a plan of her own", "a plan for chosen people", "a layover"] as const;
type Kind = (typeof KINDS)[number];

interface World { host: PressedUser; cohost: PressedUser; cy: PressedUser; guest: PressedUser; ana: PressedUser; tripId: string }

describe("a private plan is its creator's alone to change", { skip: PRESSED_SKIP_REASON }, () => {
  let db: PressedDb;
  let app: PressedApp;
  const t0 = Math.floor(Date.now() / 60_000) * 60_000 + 2 * H;

  before(async () => {
    db = await openPressedLayoverDb();
    await productionBaseFlags(db);
    await db.setFlags(FLAGS_ON);
    const routers = await Promise.all([
      import("../../routes/trips.js"), import("../../server/trips/commandRoute.js"), import("../../routes/tripOffline.js"), import("../../routes/tripReservations.js"), import("../../routes/layoverConnections.js"),
    ]);
    app = await startPressedLayoverApp(db, { extraRouters: routers.map((m) => (m as any).default) });
  });
  after(async () => { await app?.close(); await db?.close(); });

  // ── the world ──────────────────────────────────────────────────────────────

  const one = async (sql: string) => (await db.query<any>(sql))[0];
  const byId = (id: string) => one(`SELECT * FROM public.trip_plan_items WHERE id = '${id}'`);
  /** Everything that a refused change could have left: the row, who may see it, what the trip has recorded. */
  const everything = async (tripId: string, id: string) => ({
    row: await byId(id),
    sharedWith: await db.query(`SELECT member_id FROM public.trip_private_anchor_shares WHERE plan_item_id = '${id}' ORDER BY 1`),
    chosen: await db.query(`SELECT member_id FROM public.trip_plan_item_audience WHERE plan_item_id = '${id}' ORDER BY 1`),
    trip: await one(`SELECT version, (SELECT count(*)::int FROM public.trip_events WHERE trip_id = t.id) AS events, (SELECT count(*)::int FROM public.trip_proposals WHERE trip_id = t.id AND status = 'pending') AS open FROM public.trips t WHERE id = '${tripId}'`),
  });
  async function kernel(tripId: string, actor: PressedUser, type: string, payload: Record<string, unknown>): Promise<any> {
    const command = { trip_id: tripId, actor_user_id: actor.id, command_id: randomUUID(), idempotency_key: randomUUID(), type, payload };
    const r = (await one(`SELECT public.trip_kernel_execute($cmd$${JSON.stringify(command)}$cmd$::jsonb) AS r`)).r;
    assert.equal(r.ok, true, `${type}: ${JSON.stringify(r)}`);
    return r.result;
  }
  /** A trip of the host's with a co-host and three members. */
  async function world(): Promise<World> {
    const [host, cohost, cy, guest, ana] = await Promise.all(["host", "cohost", "cy", "guest", "ana"].map((n) => db.seedUser(n)));
    const tripId = randomUUID();
    await kernel(tripId, host!, "CREATE_TRIP", { title: "Tokyo", destination_city: "Tokyo", destination_country: "JP" });
    for (const [who, role] of [[cohost, "co_host"], [cy, "member"], [guest, "member"], [ana, "member"]] as const) await db.exec(`INSERT INTO public.trip_members (trip_id, user_id, role, status) VALUES ('${tripId}', '${who!.id}', '${role}', 'accepted')`);
    return { host: host!, cohost: cohost!, cy: cy!, guest: guest!, ana: ana!, tripId };
  }
  const PLAN = { title: "Dinner in Ginza", category: "dining", status: "confirmed", location_name: "Ginza", notes: "by the window", starts_at: iso(t0), ends_at: iso(t0 + 2 * H), day_date: iso(t0).slice(0, 10), override_conflicts: true };
  /** Ana's plan of this kind, as stored. The guest is somebody she lets see it, where it is a kind that can be shared. */
  async function plan(w: World, kind: Kind | "a public plan", over: Record<string, unknown> = {}): Promise<any> {
    if (kind === "a layover") {
      const r = await app.call("POST", "/api/airport/sessions", w.ana, { iata: "SIN", tripId: w.tripId, arrivalTime: iso(t0), departureTime: iso(t0 + 6 * H), flightType: "international" });
      assert.equal(r.status, 201, r.raw);
      return one(`SELECT * FROM public.trip_plan_items WHERE source_type = 'layover_session' AND source_id = '${r.body.session.id}'`);
    }
    const scope = kind === "a plan of her own" ? "private" : kind === "a plan for chosen people" ? "selected_participants" : "crew";
    const { id } = await kernel(w.tripId, w.ana, "ADD_PLAN", { ...PLAN, privacy_scope: scope, location_is_private: kind === "a private place", ...over });
    if (kind === "a private place") await db.exec(`INSERT INTO public.trip_private_anchor_shares (plan_item_id, trip_id, owner_id, member_id) VALUES ('${id}', '${w.tripId}', '${w.ana.id}', '${w.guest.id}')`);
    if (kind === "a plan for chosen people") await one(`SELECT public.trip_plan_item_audience_replace('${id}', '${w.ana.id}', ARRAY['${w.guest.id}']::uuid[])`);
    return byId(id);
  }
  const proposal = async (w: World, planId: string, type: "move_plan" | "cancel_plan"): Promise<string> =>
    (await one(`INSERT INTO public.trip_proposals (trip_id, proposal_type, decision_rule, proposed_by, payload_json) VALUES ('${w.tripId}', '${type}', 'anyone', '${w.cy.id}', '${JSON.stringify({ plan_id: planId, ...(type === "move_plan" ? { starts_at: iso(t0 + H), ends_at: iso(t0 + 3 * H) } : {}) })}'::jsonb) RETURNING id`)).id;

  // ── the doors ──────────────────────────────────────────────────────────────

  const change = (who: PressedUser, tripId: string, id: string, body: unknown) => app.call("PATCH", `/api/trips/${tripId}/plan/items/${id}`, who, body);
  const command = (who: PressedUser, tripId: string, type: string, payload: unknown) => app.call("POST", `/api/trips/${tripId}/commands`, who, { type, payload, idempotency_key: randomUUID() });
  const queued = async (who: PressedUser, tripId: string, type: string, id: string): Promise<any> => {
    const operation = { operationId: randomUUID(), tripId, type, payload: type === "COMPLETE_ACTIVITY" ? { item_id: id, patch: { status: "done" } } : { item_id: id }, clientOccurredAt: new Date().toISOString(), idempotencyKey: randomUUID() };
    const r = await app.call("POST", `/api/trips/${tripId}/operations`, who, { operations: [operation] });
    assert.equal(r.status, 200, r.raw);
    return r.body.results[0];
  };
  const autopilot = (who: PressedUser, tripId: string, id: string, after: Record<string, unknown>, now = { starts_at: iso(t0), ends_at: iso(t0 + 2 * H) }) =>
    applyProposal(db.client, { id: randomUUID(), trip_id: tripId, user_id: who.id, changes: [{ itemId: id, title: "Private plan", lockType: "flexible", before: { startsAt: now.starts_at, endsAt: now.ends_at }, after }] });

  /** Every field of the form, valid, not valid, changed, as it is, and as it is shown to others. */
  const bodies = (row: any): Array<Record<string, unknown>> => [
    { title: "Lunch" }, { title: row.title }, { notes: "x" }, { locationName: "Elsewhere" }, { lat: 1.3, lng: 103.9 }, { locationIsPrivate: false }, { locationIsPrivate: true },
    { status: "done" }, { status: "cancelled" }, { status: "tentative" }, { status: "confirmed" }, { category: "activity" }, { category: "layover" }, { lockType: "fixed" },
    { startsAt: iso(t0 + H) }, { startsAt: iso(t0) }, { endsAt: iso(t0 + H) }, { startsAt: null }, { startsAt: "noon" }, { endsAt: iso(t0 - H) }, { dayDate: iso(t0 + 48 * H).slice(0, 10) }, { dayDate: null }, { dayDate: "some day" },
    { privacyScope: "private" }, { privacyScope: "crew" }, { privacyScope: "public" }, { selectedMemberIds: [row.creator_id] }, { privacyScope: "selected_participants", selectedMemberIds: [row.creator_id] },
    { sortOrder: 4, status: "done" }, { status: "done", expectedUpdatedAt: "2020-01-01T00:00:00Z" }, {},
    { title: "Private plan", category: "other", status: "confirmed", startsAt: iso(t0), endsAt: iso(t0 + 2 * H), locationName: null, notes: null, lockType: "flexible" },
  ];
  interface Door { name: string; go: () => Promise<unknown>; says: (code: 403 | 503, sentence: string) => unknown }
  const reply = async (r: Promise<Reply>) => { const { status, body } = await r; return [status, body]; };
  const spoken = (code: 403 | 503) => (code === 403 ? "forbidden" : "degraded_unavailable");
  const reason = (code: 403 | 503) => (code === 403 ? "TRIP_AUTH_NOT_CREATOR" : "TRIP_KERNEL_UNAVAILABLE");
  /** Every way to change this plan or to take it out. */
  async function doors(w: World, who: PressedUser, row: any, kernelOn: boolean): Promise<Door[]> {
    const { tripId } = w, id = row.id;
    const said = (code: 403 | 503, message: string) => [code, { error: spoken(code), message, ...(code === 503 && { retryable: true }) }];
    const toCommand = (code: 403 | 503, message: string) => [code, { ok: false, error: spoken(code), reason: reason(code), message, detail: message }];
    const [move, cancel] = [await proposal(w, id, "move_plan"), await proposal(w, id, "cancel_plan")];
    return [
      ...bodies(row).map((body) => ({ name: `PATCH ${JSON.stringify(body)}`, go: () => reply(change(who, tripId, id, body)), says: said })),
      { name: "PATCH …/remove", go: () => reply(app.call("PATCH", `/api/trips/${tripId}/plan/items/${id}/remove`, who, {})), says: said },
      { name: "DELETE", go: () => reply(app.call("DELETE", `/api/trips/${tripId}/plan/items/${id}`, who)), says: said },
      ...["START_PLAN", "SKIP_PLAN"].map((type) => ({ name: type, go: () => reply(command(who, tripId, type, { item_id: id })), says: toCommand })),
      ...[move, cancel].map((proposal_id, i) => ({ name: `ACCEPT_PROPOSAL, ${i ? "cancel" : "move"}`, go: () => reply(command(who, tripId, "ACCEPT_PROPOSAL", { proposal_id })), says: toCommand })),
      ...(kernelOn ? ["START_PLAN", "SKIP_PLAN", "COMPLETE_ACTIVITY"] : []).map((type) => ({
        name: `queued ${type}`, go: async () => { const { ok, reasonCode, detail } = await queued(who, tripId, type, id); return [ok, reasonCode, detail]; }, says: (code: 403 | 503, sentence: string) => [false, reason(code), sentence],
      })),
      ...[{ startsAt: iso(t0 + H), endsAt: iso(t0 + 3 * H) }, { status: "cancelled" }].map((after) => ({
        name: `autopilot ${Object.keys(after)}`, go: async () => { const { applied, blocked } = await autopilot(who, tripId, id, after); return [applied, blocked]; }, says: (_code: 403 | 503, sentence: string) => [0, [`Private plan: ${sentence}`]],
      })),
    ];
  }
  function bothWays(name: string, work: (kernelOn: boolean) => Promise<void>): void {
    for (const kernelOn of [true, false]) it(`${name}${kernelOn ? "" : " (with the trip kernel off)"}`, async () => {
      await db.setFlags({ trip_kernel_enabled: kernelOn });
      try { await work(kernelOn); } finally { await db.setFlags(FLAGS_ON); }
    });
  }

  /** The service client, on which reads of this table that ask with this value do not succeed. */
  function unreadable(table: string, value?: string): any {
    const down = { data: null, error: { message: `${table} is down`, code: "XX000" } };
    const dead: any = new Proxy(function dead() {}, { get: (_t, k) => (k === "then" ? (ok: any) => Promise.resolve(down).then(ok) : () => dead) });
    const watch = (query: any): any => new Proxy(query, {
      get(target, key) {
        const v = Reflect.get(target, key, target);
        if (typeof v !== "function") return v;
        return key === "then" ? v.bind(target) : (...args: any[]) => { if (args.includes(value)) return dead; const next = v.apply(target, args); return next && typeof next === "object" ? watch(next) : next; };
      },
    });
    return new Proxy(db.client, {
      get(target, key) {
        if (key === "from") return (name: string) => (name !== table ? target.from(name) : value === undefined ? dead : watch(target.from(name)));
        const v = Reflect.get(target, key, target);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
  }
  async function withClient<T>(client: any, work: () => Promise<T>): Promise<T> {
    _setTestClient(client, true);
    try { return await work(); } finally { _setTestClient(db.client, true); }
  }

  // ── A: every door, one answer ──────────────────────────────────────────────

  for (const kind of KINDS) bothWays(`A1 ${kind}: whoever did not add it hears one sentence at every door, and nothing is written`, async (kernelOn) => {
    const w = await world();
    const row = await plan(w, kind);
    for (const [name, who] of [["the trip's owner", w.host], ["a co-host", w.cohost], ["a member", w.cy], ["the person it was shared with", w.guest]] as const) {
      const all = await doors(w, who, row, kernelOn);
      const was = await everything(w.tripId, row.id);
      for (const door of all) {
        assert.deepEqual(await door.go(), door.says(403, NOT_THEIRS), `${name}, ${door.name}`);
        assert.deepEqual(await everything(w.tripId, row.id), was, `${name}, ${door.name}: nothing was written`);
      }
    }
  });

  it("A2 every command that names a plan is asked about, also those that have a door of their own today", async () => {
    const w = await world();
    const types = ["UPDATE_PLAN", "MOVE_PLAN", "CONFIRM_PLAN", "CANCEL_PLAN", "COMPLETE_ACTIVITY", "REMOVE_PLAN", "START_PLAN", "SKIP_PLAN", "A_COMMAND_OF_TOMORROW"];
    const asked = async (who: PressedUser, id: string, type: string, patch?: Record<string, unknown>) => (await planItemRefusalOfCommand(db.client, { tripId: w.tripId, userId: who.id, type, payload: { item_id: id, ...(patch && { patch }) } }))?.message ?? null;
    const [hers, open] = [await plan(w, "a private place"), await plan(w, "a public plan")];
    for (const type of types) {
      assert.deepEqual([await asked(w.host, hers.id, type), await asked(w.guest, hers.id, type, { status: "done" })], [NOT_THEIRS, NOT_THEIRS], type);
      assert.deepEqual([await asked(w.ana, hers.id, type), await asked(w.host, open.id, type), await asked(w.cy, open.id, type)], [null, null, null], type);
    }
    for (const type of ["REORDER_PLAN", "LINK_PLAN_ROUTE_STOP"]) assert.equal(await asked(w.host, hers.id, type), null, `${type} changes nothing of the plan`);
    assert.equal((await canModifyPlan(db.client, { userId: w.host.id }, w.tripId, hers.id)).allowed, false, "and the trip's policy says the same");
    assert.equal((await canModifyPlan(db.client, { userId: w.host.id }, w.tripId, open.id)).allowed, true);
    assert.equal((await canModifyPlan(db.client, { userId: w.ana.id }, w.tripId, hers.id)).allowed, true);
  });

  it("A3 a place that is public or not marked, and a scope that is unknown or not the crew's: private unless both say otherwise", async () => {
    const w = await world();
    for (const [location_is_private, privacy_scope, free] of [[false, "crew", true], [false, "trip", true], [false, "friends_nearby", true], [false, "public", true], [true, "crew", false], [true, "public", false], [false, "private", false], [false, "selected_participants", false], [undefined, "crew", false]] as const) {
      const row = await plan(w, "a public plan", { location_is_private, privacy_scope });
      const r = await change(w.host, w.tripId, row.id, { status: "tentative" });
      assert.deepEqual([r.status, (await byId(row.id)).status], free ? [200, "tentative"] : [403, "confirmed"], `${location_is_private}, ${privacy_scope}: ${r.raw}`);
    }
  });

  // ── B: its creator ─────────────────────────────────────────────────────────

  for (const kind of KINDS.slice(0, 3)) bothWays(`B1 ${kind}: the person who added it changes it, finishes it and takes it out`, async (kernelOn) => {
    const w = await world();
    const row = await plan(w, kind);
    for (const [body, column, now] of [
      [{ title: "Lunch" }, "title", "Lunch"], [{ notes: "x" }, "notes", "x"], [{ locationName: "Shibuya" }, "location_name", "Shibuya"], [{ category: "activity" }, "category", "activity"], [{ lockType: "fixed" }, "lock_type", "fixed"],
      [{ sortOrder: 3 }, "sort_order", 3], [{ status: "tentative" }, "status", "tentative"], [{ dayDate: null, startsAt: null, endsAt: null }, "starts_at", null], [{ status: "confirmed" }, "status", "confirmed"],
    ] as const) {
      const r = await change(w.ana, w.tripId, row.id, body);
      assert.deepEqual([r.status, (await byId(row.id))[column]], [200, now], `${JSON.stringify(body)}: ${r.raw}`);
    }
    if (kernelOn) {
      assert.equal((await command(w.ana, w.tripId, "START_PLAN", { item_id: row.id })).status, 200);
      assert.equal((await byId(row.id)).status, "in_progress");
      assert.equal((await queued(w.ana, w.tripId, "COMPLETE_ACTIVITY", row.id)).ok, true);
      assert.equal((await byId(row.id)).status, "done");
      const other = await plan(w, kind);
      assert.equal((await command(w.ana, w.tripId, "ACCEPT_PROPOSAL", { proposal_id: await proposal(w, other.id, "move_plan") })).status, 200);
      assert.equal(Date.parse((await byId(other.id)).starts_at), t0 + H);
      assert.deepEqual((await autopilot(w.ana, w.tripId, other.id, { status: "cancelled" })).applied, 1);
      assert.equal((await byId(other.id)).status, "cancelled");
    }
    assert.equal((await change(w.ana, w.tripId, row.id, { privacyScope: "crew", locationIsPrivate: false })).status, 200);
    assert.deepEqual([(await byId(row.id)).privacy_scope, (await byId(row.id)).location_is_private], ["crew", false]);
    for (const [name, go] of [["remove", (id: string) => app.call("PATCH", `/api/trips/${w.tripId}/plan/items/${id}/remove`, w.ana, {})], ["DELETE", (id: string) => app.call("DELETE", `/api/trips/${w.tripId}/plan/items/${id}`, w.ana)]] as const) {
      const { id } = await plan(w, kind);
      const r = await go(id);
      assert.ok(r.status === 200 || r.status === 204, `${name}: ${r.raw}`);
      assert.notEqual((await byId(id)).removed_at, null, name);
    }
  });

  // ── C: a plan that is not private ──────────────────────────────────────────

  bothWays("C1 a public plan is as before: the trip's owner edits it and takes it out, a member edits their own alone, and anybody on the trip starts and skips it", async (kernelOn) => {
    const w = await world();
    const row = await plan(w, "a public plan");
    const edited = await change(w.host, w.tripId, row.id, { title: "Lunch", notes: "x", status: "tentative", lockType: "fixed", startsAt: iso(t0 + H) });
    const now = await byId(row.id);
    assert.deepEqual([edited.status, now.title, now.notes, now.lock_type, Date.parse(now.starts_at)], [200, "Lunch", "x", "fixed", t0 + H], edited.raw);
    for (const who of [w.cohost, w.cy, w.guest]) for (const r of [await change(who, w.tripId, row.id, { status: "done" }), await app.call("DELETE", `/api/trips/${w.tripId}/plan/items/${row.id}`, who)]) {
      assert.deepEqual([r.status, r.body], [403, { error: "forbidden", message: "You can only edit your own plan items" }]);
    }
    if (kernelOn) {
      assert.equal((await command(w.cy, w.tripId, "START_PLAN", { item_id: row.id })).status, 200);
      assert.equal((await byId(row.id)).status, "in_progress");
      const [skipped, moved] = [await plan(w, "a public plan"), await plan(w, "a public plan")];
      assert.equal((await queued(w.guest, w.tripId, "SKIP_PLAN", skipped.id)).ok, true);
      assert.equal((await byId(skipped.id)).status, "skipped");
      assert.equal((await command(w.cy, w.tripId, "ACCEPT_PROPOSAL", { proposal_id: await proposal(w, moved.id, "move_plan") })).status, 200);
      assert.equal(Date.parse((await byId(moved.id)).starts_at), t0 + H);
      assert.equal((await autopilot(w.host, w.tripId, moved.id, { status: "cancelled" })).applied, 1);
      assert.equal((await byId(moved.id)).status, "cancelled");
    }
    assert.equal((await app.call("DELETE", `/api/trips/${w.tripId}/plan/items/${row.id}`, w.host)).status, 204);
    assert.notEqual((await byId(row.id)).removed_at, null);
  });

  // ── D: its creator has left ────────────────────────────────────────────────

  const LEFT: Array<[string, (w: World, id: string) => Promise<unknown>]> = [
    ["is off the trip", (w) => db.exec(`DELETE FROM public.trip_members WHERE trip_id = '${w.tripId}' AND user_id = '${w.ana.id}'`)],
    ["was removed", (w) => db.exec(`UPDATE public.trip_members SET status = 'removed' WHERE trip_id = '${w.tripId}' AND user_id = '${w.ana.id}'`)],
    ["only keeps the record", (w) => db.exec(`UPDATE public.trip_members SET permissions = '{"access":"retained_record_only"}'::jsonb WHERE trip_id = '${w.tripId}' AND user_id = '${w.ana.id}'`)],
    ["has no account any more", (w, id) => db.exec(`DELETE FROM public.trip_members WHERE trip_id = '${w.tripId}' AND user_id = '${w.ana.id}'; UPDATE public.trip_plan_items SET creator_id = NULL WHERE id = '${id}'`)],
  ];
  for (const kind of KINDS) bothWays(`D1 ${kind}, left behind: the trip's owner finishes it and clears it away, and nobody else does; what names or locates it stays as it was`, async (kernelOn) => {
    for (const [how, leaves] of LEFT) {
      const w = await world();
      const row = await plan(w, kind);
      await leaves(w, row.id);
      const what = (r: Reply) => `${how}: ${r.raw}`;
      for (const body of [{ title: "Lunch" }, { notes: "x" }, { locationName: "Elsewhere" }, { lat: 1, lng: 1 }, { locationIsPrivate: false }, { privacyScope: "public" }, { privacyScope: "private" }, { selectedMemberIds: [w.host.id] }, { title: "Lunch", status: "done" }]) {
        const was = await everything(w.tripId, row.id), r = await change(w.host, w.tripId, row.id, body);
        assert.deepEqual([r.status, r.body], [403, { error: "forbidden", message: NOT_THEIRS }], `${JSON.stringify(body)}, ${what(r)}`);
        assert.deepEqual(await everything(w.tripId, row.id), was);
      }
      for (const who of [w.cohost, w.cy]) for (const r of [await change(who, w.tripId, row.id, { status: "done" }), await command(who, w.tripId, "SKIP_PLAN", { item_id: row.id }), await app.call("DELETE", `/api/trips/${w.tripId}/plan/items/${row.id}`, who)]) {
        assert.deepEqual([r.status, r.body.message], [403, NOT_THEIRS], what(r));
      }
      const kept = ["title", "notes", "location_name", "location_is_private", "privacy_scope", "source_id"], named = (r: any) => kept.map((k) => r[k]);
      const moved = await change(w.host, w.tripId, row.id, { status: "tentative", startsAt: iso(t0 + H) });
      assert.equal(moved.status, 200, what(moved));
      for (const word of [row.title, "Singapore", "Ginza", "window"]) assert.ok(!moved.raw.includes(word), `the answer says "${word}": ${moved.raw}`);
      const then = await byId(row.id);
      assert.deepEqual([then.status, Date.parse(then.starts_at), named(then)], ["tentative", t0 + H, named(row)], how);
      if (kernelOn) {
        if (kind === "a private place") {
          const shifted = await autopilot(w.host, w.tripId, row.id, { startsAt: iso(t0 + 2 * H), endsAt: iso(t0 + 3 * H) }, then); // suggested for the plan as it stands
          assert.deepEqual([shifted.applied, shifted.blocked, Date.parse((await byId(row.id)).ends_at)], [1, [], Date.parse(then.ends_at) + H], `${how}: an hour later than it was`);
        }
        assert.equal((await command(w.host, w.tripId, "SKIP_PLAN", { item_id: row.id })).status, 200);
        assert.equal((await byId(row.id)).status, "skipped");
      }
      const gone = await app.call("DELETE", `/api/trips/${w.tripId}/plan/items/${row.id}`, w.host);
      assert.deepEqual([gone.status, (await byId(row.id)).removed_at === null], [204, false], what(gone));
    }
  });

  // ── E: what cannot be read, and how it is named ────────────────────────────

  bothWays("E1 a plan that cannot be read, and a membership that cannot be read, is refused at every door and never let through", async (kernelOn) => {
    const w = await world();
    const row = await plan(w, "a private place");
    const all = await doors(w, w.host, row, kernelOn), was = await everything(w.tripId, row.id);
    const read = "creator_id, location_is_private, privacy_scope, source_type";
    for (const [what, client] of [["the plan", unreadable("trip_plan_items", read)], ["whether its creator is on the trip", unreadable("trip_members", w.ana.id)]] as const) await withClient(client, async () => {
      for (const door of all) {
        if (door.name.startsWith("autopilot")) continue; // it is given its client: below
        // What nobody but its creator may change whoever has left is refused without asking who has.
        const certain = what !== "the plan" && /privacyScope|selectedMemberIds/.test(door.name);
        assert.deepEqual(await door.go(), certain ? door.says(403, NOT_THEIRS) : door.says(503, UNREAD), `${what}, ${door.name}`);
      }
      const blocked = await applyProposal(client, { id: randomUUID(), trip_id: w.tripId, user_id: w.host.id, changes: [{ itemId: row.id, title: "Private plan", lockType: "flexible", before: {}, after: { status: "cancelled" } }] });
      assert.deepEqual([blocked.applied, blocked.blocked, blocked.unread], [0, [`Private plan: ${UNREAD}`], true], what);
    });
    assert.deepEqual(await everything(w.tripId, row.id), was);
    const r = await withClient(unreadable("trip_proposals"), () => command(w.host, w.tripId, "SKIP_PLAN", { item_id: row.id }));
    assert.equal(r.status, 403, "a command that names the plan itself asks nothing of the proposals");
  });

  bothWays("E2 an id in capitals is the same id; one that is none, or of another trip, names no plan", async () => {
    const [w, elsewhere] = [await world(), await world()];
    const [row, other] = [await plan(w, "a private place"), await plan(elsewhere, "a private place")];
    const was = await everything(w.tripId, row.id);
    for (const [tripId, id] of [[w.tripId.toUpperCase(), row.id], [w.tripId, row.id.toUpperCase()]]) {
      for (const r of [await change(w.host, tripId, id, { status: "done" }), await app.call("DELETE", `/api/trips/${tripId}/plan/items/${id}`, w.host), await command(w.host, tripId, "SKIP_PLAN", { item_id: id })]) assert.deepEqual([r.status, r.body.message], [403, NOT_THEIRS], r.raw);
    }
    assert.deepEqual(await everything(w.tripId, row.id), was);
    assert.equal((await change(w.host, w.tripId, other.id, { status: "done" })).status, 404);
    for (const who of [w.host, w.cy]) assert.equal((await command(who, w.tripId, "SKIP_PLAN", { item_id: other.id })).status, 404);
    const none = await command(w.host, w.tripId, "SKIP_PLAN", { item_id: "no id" });
    assert.ok(none.status !== 403 && none.body.reason !== "TRIP_AUTH_NOT_CREATOR" && !none.raw.includes(UNREAD), `the kernel names what is wrong with it: ${none.raw}`);
    assert.equal((await byId(other.id)).status, "confirmed");
    assert.equal((await app.call("DELETE", `/api/trips/${w.tripId}/plan/items/${row.id}`, w.ana)).status, 204);
    for (const r of [await change(w.host, w.tripId, row.id, { status: "done" }), await command(w.host, w.tripId, "SKIP_PLAN", { item_id: row.id })]) assert.equal(r.status, 404, `one that was taken out is not there: ${r.raw}`);
  });

  // ── F: what stays open ─────────────────────────────────────────────────────

  bothWays("F1 the order of the list is the trip's: its owner changes it, also of a private plan, and nothing else of that", async (kernelOn) => {
    const w = await world();
    for (const kind of KINDS) {
      const row = await plan(w, kind);
      const same = ({ sort_order: _s, updated_at: _u, version: _v, ...others }: any) => others;
      const edited = await change(w.host, w.tripId, row.id, { sortOrder: 7 });
      assert.deepEqual([edited.status, (await byId(row.id)).sort_order], [200, 7], `${kind}: ${edited.raw}`);
      for (const word of [row.title, "Ginza", "Singapore"]) assert.ok(!edited.raw.includes(word), `${kind}: the answer says "${word}"`);
      const moved = await app.call("POST", `/api/trips/${w.tripId}/plan/items/${row.id}/reorder`, w.host, { sortOrder: 9 });
      assert.deepEqual([moved.status, (await byId(row.id)).sort_order], [200, 9], moved.raw);
      assert.deepEqual(same(await byId(row.id)), same(row), kind);
      if (kernelOn && kind !== "a layover") {
        const joined = await command(w.cy, w.tripId, "JOIN_PLAN", { plan_id: row.id, attendance_state: "going" });
        assert.equal(joined.status, 200, `that somebody comes along is theirs to say: ${joined.raw}`);
        assert.deepEqual(same(await byId(row.id)), same(row), kind);
      }
    }
  });

  // ── G: autopilot ───────────────────────────────────────────────────────────

  it("G1 autopilot suggests to move or to cancel one's own plans and public ones, never somebody's private plan", async () => {
    const w = await world();
    const mine = await kernel(w.tripId, w.host, "ADD_PLAN", { ...PLAN, title: "A walk" });
    const [open, shared, chosen] = [await plan(w, "a public plan"), await plan(w, "a private place"), await plan(w, "a plan for chosen people")];
    const issue = (type: TripIssue["type"], meta: Record<string, unknown>): TripIssue => ({ type, severity: "attention", itemIds: [], reason: "", dedupeKey: type, meta });
    const suggested = async (who: PressedUser, id: string) => {
      const read = await fetchPlanItems(db.client, w.tripId, who.id);
      assert.ok(read.status === "ok" && read.items.some((i) => i.id === id), "it is among the plans that autopilot sees");
      const issues = [issue("transport_delay", { itemId: id, delayMinutes: 30 }), issue("item_cancelled", { itemId: id }), issue("social_change", { itemId: id })];
      return buildRepairProposals(read.items, issues, defaultAutopilotSettings()).filter((p) => p.changes[0]!.itemId === id).length;
    };
    assert.deepEqual([await suggested(w.host, mine.id), await suggested(w.host, open.id), await suggested(w.ana, shared.id)], [3, 3, 3]);
    assert.deepEqual([await suggested(w.host, shared.id), await suggested(w.guest, shared.id), await suggested(w.guest, chosen.id)], [0, 0, 0]);
  });

  // ── H: a booking and its plan ──────────────────────────────────────────────

  bothWays("H1 somebody else's booking does not change or cancel a plan that is private; one's own does, and so does the host where the plan is not private", async (kernelOn) => {
    const w = await world();
    /** Ana's booking, on the plan by the hand of `by`, as private as `over` says. */
    const booked = async (by: PressedUser, over: Record<string, unknown>) => {
      const booking = await one(`INSERT INTO public.trip_reservations (trip_id, user_id, type, title, starts_at, ends_at, status) VALUES ('${w.tripId}', '${w.ana.id}', 'activity', 'Kabuki', '${iso(t0)}', '${iso(t0 + 2 * H)}', 'confirmed') RETURNING *`);
      const item = await kernel(w.tripId, by, "ADD_PLAN", { ...PLAN, category: "activity", source_type: "manual", source_id: booking.id, privacy_scope: "crew", location_is_private: false, ...over });
      return { booking, item };
    };
    const door = (id: string) => `/api/trips/${w.tripId}/reservations/${id}`;
    const booking = (id: string) => one(`SELECT * FROM public.trip_reservations WHERE id = '${id}'`);
    const later = (version: number) => ({ addToPlan: true, reviewed: { version: Number(version), title: "Kabuki", type: "activity", startsAt: iso(t0 + 4 * H), endsAt: iso(t0 + 6 * H) } });
    for (const over of [{ location_is_private: true }, { privacy_scope: "private" }]) {
      const hers = await booked(w.ana, over);
      const was = [await booking(hers.booking.id), await everything(w.tripId, hers.item.id)];
      for (const [name, r] of [["confirm", await app.call("POST", `${door(hers.booking.id)}/confirm`, w.host, later(hers.booking.version))], ["confirm, by a co-host", await app.call("POST", `${door(hers.booking.id)}/confirm`, w.cohost, { addToPlan: true })], ["cancel", await app.call("DELETE", door(hers.booking.id), w.host)]] as const) {
        assert.deepEqual([r.status, r.body], [403, { error: "forbidden", message: NOT_THEIRS }], `${name}: ${r.raw}`);
        assert.deepEqual([await booking(hers.booking.id), await everything(w.tripId, hers.item.id)], was, `${name}: neither the booking nor its plan`);
      }
      const cancelled = await app.call("DELETE", door(hers.booking.id), w.ana);
      assert.ok([200, 204].includes(cancelled.status), cancelled.raw);
      assert.deepEqual([(await booking(hers.booking.id)).status, (await byId(hers.item.id)).status], ["cancelled", "cancelled"], "her own booking takes its plan along");
    }
    const byTheHost = await booked(w.host, { privacy_scope: "private" });
    if (kernelOn) {
      const moved = await app.call("POST", `${door(byTheHost.booking.id)}/confirm`, w.ana, later(byTheHost.booking.version));
      assert.deepEqual([moved.status, Date.parse((await byId(byTheHost.item.id)).starts_at)], [200, t0 + 4 * H], moved.raw);
    }
    assert.ok([200, 204].includes((await app.call("DELETE", door(byTheHost.booking.id), w.ana)).status), "also when somebody else had made that private");
    assert.equal((await byId(byTheHost.item.id)).status, "cancelled");
    const open = await booked(w.ana, {});
    const r = await app.call("DELETE", door(open.booking.id), w.host);
    assert.ok([200, 204].includes(r.status), r.raw);
    assert.deepEqual([(await booking(open.booking.id)).status, (await byId(open.item.id)).status], ["cancelled", "cancelled"]);
  });

  // ── I: what an app is told ─────────────────────────────────────────────────

  /** `mayChange` of each of these plans, as this person's plan and their offline copy say it. "not there": not shown at all. */
  async function toldOf(w: World, who: PressedUser, ids: string[]): Promise<{ plan: unknown[]; copy: unknown[]; raw: string; signed: any }> {
    const [list, bundle] = [await app.call("GET", `/api/trips/${w.tripId}/plan`, who), await app.call("GET", `/api/trips/${w.tripId}/offline-bundle`, who)];
    assert.deepEqual([list.status, bundle.status], [200, 200], `${list.raw} ${bundle.raw}`);
    const said = (plans: any[]) => ids.map((id) => { const p = plans.find((x) => x.id === id); return p ? p.mayChange : "not there"; });
    return { plan: said(list.body.items), copy: said(bundle.body.bundle.contents.plans), raw: list.raw + bundle.raw, signed: bundle.body };
  }

  it("I1 an app is told of somebody else's private plan whether it may be changed: a yes to the trip's owner alone, once its creator has left", async () => {
    for (const [how, leaves] of LEFT) {
      const w = await world();
      const [place, chosen, stop, open] = [await plan(w, "a private place"), await plan(w, "a plan for chosen people"), await plan(w, "a layover"), await plan(w, "a public plan")];
      const mine = await kernel(w.tripId, w.host, "ADD_PLAN", { ...PLAN, title: "A walk", location_is_private: true });
      const ids = [place.id, chosen.id, stop.id, open.id, mine.id];
      const expect = async (when: string, who: PressedUser, said: unknown[]) => { const t = await toldOf(w, who, ids); assert.deepEqual([t.plan, t.copy], [said, said], `${how}, ${when}, ${who.handle}`); return t; };
      await expect("on the trip", w.host, [false, "not there", false, undefined, undefined]);
      await expect("on the trip", w.cy, [false, "not there", false, undefined, false]);
      await expect("on the trip", w.guest, [false, false, false, undefined, false]);
      await expect("on the trip", w.ana, [undefined, undefined, undefined, undefined, false]);
      for (const id of [place.id, stop.id]) await leaves(w, id);
      const t = await withClient(unreadable("trip_members", w.ana.id), () => toldOf(w, w.host, ids));
      if (how !== "has no account any more") assert.deepEqual([t.plan, t.copy], [[false, "not there", false, undefined, undefined], [false, "not there", false, undefined, undefined]], `${how}: a membership that cannot be read is a no`);
      await expect("left", w.host, [true, "not there", true, undefined, undefined]);
      for (const who of [w.cohost, w.cy]) await expect("left", who, [false, "not there", false, undefined, false]);
      // It is true: the owner finishes it, and the answer to that says it again.
      for (const id of [place.id, stop.id]) {
        const done = await change(w.host, w.tripId, id, { status: "done" });
        assert.deepEqual([done.status, done.body.mayChange, (await byId(id)).status], [200, true, "done"], done.raw);
      }
      const other = await change(w.host, w.tripId, open.id, { status: "tentative" });
      assert.deepEqual([other.status, "mayChange" in other.body], [200, false], other.raw);
    }
  });

  bothWays("I2 the answer to the one change that others may make, of its place in the list, says that the rest is not theirs", async () => {
    const w = await world();
    const row = await plan(w, "a private place");
    const moved = await change(w.host, w.tripId, row.id, { sortOrder: 3 });
    assert.deepEqual([moved.status, moved.body.sortOrder, moved.body.mayChange], [200, 3, false], moved.raw);
    const hers = await change(w.ana, w.tripId, row.id, { sortOrder: 4 });
    assert.deepEqual([hers.status, "mayChange" in hers.body], [200, false], hers.raw);
  });

  it("I3 without a private plan of somebody else's nothing is added; and an offline copy that says more is signed, read and taken back as before", async () => {
    const w = await world();
    const [open, mine] = [await plan(w, "a public plan"), await kernel(w.tripId, w.host, "ADD_PLAN", { ...PLAN, location_is_private: true })];
    const before = await toldOf(w, w.host, [open.id, mine.id]);
    assert.ok(!before.raw.includes("mayChange"), before.raw);
    assert.deepEqual(Object.keys(before.signed.bundle.contents.plans[0]), ["id", "title", "status", "dayDate", "startsAt", "endsAt", "locationName"]);
    await plan(w, "a private place");
    const { signed } = await toldOf(w, w.host, []);
    assert.ok(signed.bundle.contents.plans.some((p: any) => p.mayChange === false));
    assert.deepEqual([signed.bundle.bundleSchemaVersion, OFFLINE_BUNDLE_SCHEMA_VERSION], [1, 1], "an older app knows this version, and does not look at what it does not know");
    assert.equal(verifyOfflineBundle(signed.bundle, signed.signature, bundleSigningSecret()!), true);
    const edited = { ...signed.bundle, contents: { ...signed.bundle.contents, plans: signed.bundle.contents.plans.map((p: any) => ({ ...p, ...("mayChange" in p && { mayChange: true }) })) } };
    assert.equal(verifyOfflineBundle(edited, signed.signature, bundleSigningSecret()!), false, "the word is signed like the rest");
    const back = await app.call("POST", `/api/trips/${w.tripId}/operations`, w.host, {
      operations: [{ operationId: randomUUID(), tripId: w.tripId, type: "SKIP_PLAN", payload: { item_id: open.id }, clientOccurredAt: new Date().toISOString(), idempotencyKey: randomUUID() }],
      bundle: { bundle: signed.bundle, signature: signed.signature },
    });
    assert.deepEqual([back.status, back.body.bundle.verified, back.body.results[0].ok], [200, true, true], back.raw);
  });
});
