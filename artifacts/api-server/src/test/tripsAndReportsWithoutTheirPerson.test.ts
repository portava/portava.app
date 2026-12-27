/**
 * Trips and reports that stay when their person deletes the account (migrations 2135, 2138, 2139): the organizer of a trip,
 * the creator of a plan entry and the people of a report become null, and the number that is left in a report is nobody's.
 * Such a row must cost the others nothing, and the team can close such a report. Beside each case stands the same row with
 * its person, which behaves as before.
 *
 * supabase-js sends a missing id as the text null (rowsWithoutTheirPerson.test.ts shows it), and no uuid column accepts that:
 * the database refuses the whole statement (22P02). The small databases here refuse it too (`strict`), and they keep the two
 * rules of moderation_actions: the person has to exist (23503), and an ordinary measure that names nobody is refused (23514,
 * migration 4043).
 *
 * Run: LOG_LEVEL=silent node --import tsx/esm --test src/test/tripsAndReportsWithoutTheirPerson.test.ts
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import express from "express";
import { invalidateFlagsCache } from "../compass/flags.js";
import { declineHost } from "../domain/trips/commands/tripInviteResponse.js";
import { projectTripForDiscovery, readTripDiscoveryProjections } from "../domain/trips/contracts/tripDiscoveryProjection.js";
import { canViewTrip } from "../domain/trips/policies/tripPolicy.js";
import { _resetTripPushBudget } from "../domain/trips/policies/tripPush.js";
import { listMeetingCheckpoints } from "../domain/trips/services/TripMeetingCheckpoints.js";
import { whoIsStillInCircle } from "../lib/circleAccessGuard.js";
import { reportedAccountIsGone } from "../lib/contentOwner.js";
import { assessTripEntry } from "../lib/entryRequirements.js";
import { _clearTestClient, _setTestClient, canEditPlan, canEditPlanItem } from "../lib/http.js";
import { _setTestFetch } from "../lib/push.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { awardTripCompletionStamps } from "../routes/trips.js";
import { planItemAccessFor, readAcceptedTripMembers } from "../server/trips/privateAnchorShares.js";
import { clearReminderDedup, runOnce } from "../server/trips/projectionWorkers/tripReminderScheduler.js";
import { ANA, BEN, CAM, DAN, JOINED, world, type Row, type World } from "./helpers/circleWorld.js";

const uuid = (n: number) => `${String(n).padStart(8, "0")}-4444-4444-8444-444444444444`;
const [TRIP, OTHER, THING, NOBODY] = [uuid(1), uuid(2), uuid(3), uuid(99)];
const MISSING: ReadonlySet<unknown> = new Set([null, undefined, "null", "undefined"]);
const refusal = (code: string, message: string): Row => ({ data: null, error: { code, message } });

/** Why the database refuses this row of moderation_actions, or null. */
const aboutNobody = (w: World, row: Row): Row | null =>
  row.target_user_id === null ? refusal("23514", 'new row for relation "moderation_actions" violates check constraint "moderation_actions_terminal_target"')
  : w.tables.profiles!.some((p) => p.id === row.target_user_id) ? null
  : refusal("23503", 'insert or update on table "moderation_actions" violates foreign key constraint "moderation_actions_target_user_id_fkey"');

/** The database of `w` with these rules. `refused` names the tables of the statements that it refused for a missing id. */
function strict(w: World): any {
  const refused: string[] = [];
  const from = (table: string) => {
    const query = w.sc.from(table);
    let no: Row | null = null;
    const q: any = new Proxy(query, { get: (t, k) => {
      if (no && k === "then") return (done: any, failed: any) => Promise.resolve(no).then(done, failed);
      if (no && (k === "maybeSingle" || k === "single")) return async () => no;
      if (typeof t[k] !== "function") return t[k];
      return (...a: any[]) => {
        const missing = k === "or" ? /\.(eq|neq)\.(null|undefined)\b/.test(String(a[0])) : ["eq", "neq", "in"].includes(String(k)) && [a[1]].flat().some((v) => MISSING.has(v));
        if (missing) { no ??= refusal("22P02", 'invalid input syntax for type uuid: "null"'); refused.push(table); }
        if (k === "insert" && table === "moderation_actions") no ??= aboutNobody(w, a[0]);
        const r = k === "insert" ? t[k]([a[0]].flat().map((row) => ({ id: randomUUID(), ...row }))) : t[k](...a);
        return r === query ? q : r;
      };
    } });
    return q;
  };
  return Object.assign(Object.create(w.sc), { from, refused });
}

let server: http.Server, base = "";
before(async () => {
  const app = express(), log = { error() {}, warn() {}, info() {}, debug() {} };
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = log; next(); });
  for (const name of ["admin", "trips-expansion", "hashtags", "contentTranslation", "memories"]) app.use((await import(`../routes/${name}.js`)).default);
  app.use((err: any, _req: any, res: any, _next: any) => { res.status(err.status ?? 500).json({ error: err.code ?? "internal", message: err.message }); });
  await new Promise<void>((done) => { server = app.listen(0, "127.0.0.1", () => done()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => { server.close(); _clearTestClient(); _setTestServiceClient(null); });

/** One request; `refused` names the tables of the statements that the database refused for a missing id. */
async function call(w: World, who: string, method: string, path: string, body?: Row) {
  const sc = strict(w);
  w.as(who); _setTestClient(sc as never, true); _setTestServiceClient(sc as never); invalidateFlagsCache();
  const r = await fetch(`${base}${path}`, { method, headers: { authorization: "Bearer t", "content-type": "application/json" }, body: body && JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, body: (text ? JSON.parse(text) : null) as any, refused: sc.refused as string[] };
}

// ── Reports ───────────────────────────────────────────────────────────────────

/** Ana is the administrator. */
function reports(tables: Record<string, Row[]>, over: Parameters<typeof world>[0] = {}): World {
  const w = world(over);
  w.tables.profiles!.find((p) => p.id === ANA)!.role = "admin";
  Object.assign(w.tables, { moderation_actions: [], admin_access_log: [] }, tables);
  return w;
}
const REPORT = uuid(50), NOTE = "looked at twice";
/** What the database keeps of a report that was sent in the app. */
const report = (subject_type: string, subject_id: string, over: Row = {}): Row => ({
  id: REPORT, reporter_id: BEN, subject_type, subject_id, subject_user_id: null, thread_id: null, category: "harassment", details: "-", image_url: null,
  status: "open", created_at: JOINED, resolved_at: null, resolver_id: null, resolver_note: null, ...over,
});
const review = (w: World, decision: string) => call(w, ANA, "POST", `/admin/moderation/reports/${REPORT}/review`, { decision, note: NOTE });

describe("a report about somebody who deleted the account", () => {
  const GONE: Array<[string, Row, Record<string, Row[]>]> = [
    ["the person", report("user", NOBODY), {}],
    ["the person, whose report nobody can send any more", report("user", NOBODY, { reporter_id: null }), {}],
    ["a trip that stayed", report("trip", THING), { trips: [{ id: THING, owner_id: null }] }],
    ["a message that stayed", report("message", THING), { messages: [{ id: THING, thread_id: "another chat", sender_id: null }] }],
    ["a post that went with its author", report("post", THING), { posts: [] }],
  ];
  for (const decision of ["actioned", "dismissed"]) for (const [what, row, tables] of GONE) {
    it(`can be closed as ${decision}: ${what}`, async () => {
      const w = reports({ moderation_reports: [{ ...row }], ...tables });
      const r = await review(w, decision);
      assert.deepEqual([r.status, r.body.audit, r.body.auditId], [200, "skipped_no_owner", null], JSON.stringify(r.body));
      assert.match(r.body.message, /no measure was taken against anybody/);
      const [stored] = w.tables.moderation_reports!;
      assert.equal(stored!.status, decision);
      assert.ok(stored!.resolved_at);
      assert.deepEqual([stored!.resolver_id, stored!.resolver_note], [null, null], "the person who reported it can read this row");
      assert.deepEqual(w.tables.moderation_actions, [], "no measure is written about nobody");
      const kept = w.tables.admin_access_log!.filter((r) => r.record_id === `moderation_report:${REPORT}`);
      assert.deepEqual(kept.map((r) => [r.admin_id, r.record_type, r.action_taken, r.reason]), [[ANA, "profile", "expand", `closed as ${decision}: ${NOTE}`]]);
    });
  }

  it("is opened again when it cannot be kept who closed it", async () => {
    const w = reports({ moderation_reports: [report("user", NOBODY)] }, { fail: (op) => op.table === "admin_access_log" });
    const r = await review(w, "dismissed");
    assert.equal(r.status, 500);
    assert.match(r.body.message, /restored to 'open'/);
    assert.deepEqual([w.tables.moderation_reports![0]!.status, w.tables.moderation_reports![0]!.resolved_at], ["open", null]);
  });

  it("with its person, the decision is noted about them, as before", async () => {
    for (const row of [report("user", DAN, { subject_user_id: DAN }), report("user", DAN), report("trip", THING)]) {
      const w = reports({ moderation_reports: [row], trips: [{ id: THING, owner_id: DAN }] });
      const r = await review(w, "actioned");
      assert.deepEqual(w.tables.moderation_actions!.map((a) => [a.target_user_id, a.performed_by, a.action_type, a.reason]), [[DAN, ANA, "report_actioned", NOTE]]);
      assert.deepEqual([r.status, r.body.audit, r.body.auditId, "message" in r.body], [200, "recorded", w.tables.moderation_actions![0]!.id, false], JSON.stringify(r.body));
      assert.deepEqual(w.tables.admin_access_log, []);
    }
  });

  it("a place belongs to nobody, and is refused as before", async () => {
    const w = reports({ moderation_reports: [report("place", THING)] });
    const r = await review(w, "dismissed");
    assert.deepEqual([r.status, w.tables.moderation_reports![0]!.status], [409, "open"]);
  });

  it("only an answer of the database says that an account is gone", async () => {
    const there = world(), down = world({ fail: (op) => op.table === "profiles" });
    assert.equal(await reportedAccountIsGone(there.sc, "user", NOBODY), true);
    assert.equal(await reportedAccountIsGone(there.sc, "profile", NOBODY), true);
    assert.equal(await reportedAccountIsGone(there.sc, "user", DAN), false);
    assert.equal(await reportedAccountIsGone(down.sc, "user", NOBODY), false, "a failed read is no answer");
    assert.equal(await reportedAccountIsGone({ from: () => { throw new Error("no client"); } }, "user", NOBODY), false);
    assert.equal(await reportedAccountIsGone(there.sc, "trip", NOBODY), false, "the owner of a thing comes from the thing");
  });
});

describe("a report of the older queue about somebody who deleted the account", () => {
  const older = (target_type: string, target_id: string): Row => ({
    id: REPORT, reporter_id: BEN, target_type, target_id, reason_code: "spam", reason_detail: null, severity: "low", status: "open", created_at: JOINED,
    updated_at: JOINED, reviewed_by: null, reviewed_at: null, moderation_notes: null,
  });
  const close = (w: World, how: string) => call(w, ANA, "POST", `/admin/reports/${REPORT}/${how}`, { action: "handled", notes: NOTE });

  for (const [how, status] of [["resolve", "resolved"], ["dismiss", "dismissed"]] as const) {
    it(`can be closed: ${how}. The report itself keeps who closed it and why`, async () => {
      for (const row of [older("user", NOBODY), older("trip", THING)]) {
        const w = reports({ reports: [row], trips: [{ id: THING, owner_id: null }] });
        const r = await close(w, how);
        assert.deepEqual([r.status, r.body.audit], [200, "skipped_no_owner"], JSON.stringify(r.body));
        const [stored] = w.tables.reports!;
        assert.deepEqual([stored!.status, stored!.reviewed_by, stored!.moderation_notes], [status, ANA, NOTE]);
        assert.deepEqual(w.tables.moderation_actions, []);
      }
    });
    it(`with its person, the decision is noted about them, as before: ${how}`, async () => {
      const w = reports({ reports: [older("user", DAN)] });
      const r = await close(w, how);
      assert.deepEqual([r.status, r.body.audit], [200, "recorded"], JSON.stringify(r.body));
      assert.deepEqual(w.tables.moderation_actions!.map((a) => [a.target_user_id, a.performed_by, a.reason]), [[DAN, ANA, NOTE]]);
    });
  }
});

describe("what the team does to an event", () => {
  const event = (host_id: string | null): Row => ({ id: THING, host_id, title: "Dinner", state: "open", visibility: "public", featured: false, city: "Lisbon", starts_at: new Date(Date.now() + 86_400_000).toISOString(), created_at: JOINED, updated_at: JOINED });
  const events = (host_id: string | null) => reports({ events: [event(host_id)], event_activity_log: [], reports: [], event_attendees: [], event_rsvps: [] });
  const moderate = (w: World, action: string) => call(w, ANA, "PATCH", `/admin/events/${THING}/moderate`, { action, reason: NOTE });
  const stands = (w: World) => { const { state, visibility, featured } = w.tables.events![0]!; return [state, visibility, featured]; };
  for (const [action, after] of [["hide", ["open", "invite_only", false]], ["cancel", ["cancelled", "public", false]], ["remove", ["archived", "invite_only", false]], ["feature", ["open", "public", true]]] as const) {
    it(`without its organizer it can be changed as before (${action}), and who did it is kept without naming anybody else`, async () => {
      const w = events(null), r = await moderate(w, action);
      assert.deepEqual([r.status, r.body.ok, r.body.audit, stands(w)], [200, true, "skipped_no_owner", after], JSON.stringify(r.body));
      assert.deepEqual(w.tables.moderation_actions, []);
      assert.deepEqual(w.tables.admin_access_log!.map((a) => [a.admin_id, a.record_type, a.record_id, a.reason]), [[ANA, "event", THING, `event_${action}: ${NOTE}`]]);
      assert.deepEqual(w.tables.event_activity_log!.map((a) => a.action), [`admin_${action}`]);
    });
    it(`with its organizer the note is about them (${action})`, async () => {
      const w = events(DAN), r = await moderate(w, action);
      assert.deepEqual([r.status, r.body.ok, "audit" in r.body, stands(w)], [200, true, false, after], JSON.stringify(r.body));
      assert.deepEqual(w.tables.moderation_actions!.map((a) => [a.target_user_id, a.action_type, a.performed_by]), [[DAN, `event_${action}`, ANA]]);
      assert.deepEqual(w.tables.admin_access_log, []);
    });
  }
  it("hidden without its organizer, it can be put back", async () => {
    const w = events(null); assert.equal((await moderate(w, "hide")).status, 200);
    const r = await moderate(w, "restore");
    assert.deepEqual([r.status, r.body.audit, stands(w)], [200, "skipped_no_owner", ["open", "public", false]], JSON.stringify(r.body));
  });
  it("nobody can be warned who is gone, and nothing is written", async () => {
    const w = events(null), r = await moderate(w, "warn_host");
    assert.equal(r.status, 409); assert.match(r.body.message, /nobody to warn/);
    assert.deepEqual([w.tables.moderation_actions, w.tables.admin_access_log, w.tables.event_activity_log], [[], [], []]);
    const warned = events(DAN); assert.equal((await moderate(warned, "warn_host")).status, 200);
    assert.deepEqual(warned.tables.moderation_actions!.map((a) => [a.target_user_id, a.action_type]), [[DAN, "event_warn_host"]]);
  });
});

describe("what the team does to a trip", () => {
  const hide = (w: World) => call(w, ANA, "POST", `/admin/trips/${TRIP}/hide`, { reason: NOTE });
  it("without its organizer it can be hidden, and who did it is kept without naming anybody else", async () => {
    const w = reports({ trips: [{ id: TRIP, owner_id: null, visibility: "public" }] });
    const r = await hide(w);
    assert.deepEqual([r.status, r.body], [200, { tripId: TRIP, visibility: "private", hidden: true, audit: "skipped_no_owner" }]);
    assert.equal(w.tables.trips![0]!.visibility, "private");
    assert.deepEqual(w.tables.moderation_actions, []);
    assert.deepEqual(w.tables.admin_access_log!.map((a) => [a.admin_id, a.record_type, a.record_id, a.reason]), [[ANA, "trip", TRIP, `trip_hidden: ${NOTE}`]]);
  });
  it("with its organizer it is hidden as before", async () => {
    const w = reports({ trips: [{ id: TRIP, owner_id: DAN, visibility: "public" }] });
    const r = await hide(w);
    assert.deepEqual([r.status, r.body], [200, { tripId: TRIP, visibility: "private", hidden: true }]);
    assert.deepEqual(w.tables.moderation_actions!.map((a) => [a.target_user_id, a.action_type]), [[DAN, "trip_hidden"]]);
    assert.deepEqual(w.tables.admin_access_log, []);
  });
  it("who had its reminder sent again is kept, with or without its organizer", async () => {
    for (const owner_id of [null, DAN]) {
      const w = reports({ trips: [{ id: TRIP, owner_id, reminder_retry_count: 3 }] });
      const r = await call(w, ANA, "POST", `/admin/trips/${TRIP}/reset-reminder`);
      assert.deepEqual([r.status, w.tables.trips![0]!.reminder_retry_count], [200, 0]);
      assert.deepEqual(w.tables.moderation_actions!.map((a) => [a.target_user_id, a.action_type, a.performed_by]), owner_id ? [[DAN, "trip_reminder_reset", ANA]] : []);
      assert.deepEqual(w.tables.admin_access_log!.map((a) => [a.admin_id, a.record_id, a.reason]), owner_id ? [] : [[ANA, TRIP, "trip_reminder_reset"]]);
    }
  });
});

// ── Trips ─────────────────────────────────────────────────────────────────────

const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
/** Cam organized the trip. A trip that Cam left with the account has `owner_id: null`. */
const trip = (id: string, over: Row = {}): Row => ({
  id, owner_id: CAM, title: `Trip ${id.slice(0, 8)}`, destination_city: "Lisbon", destination_country: "Portugal", start_date: inDays(30), end_date: inDays(35),
  timezone: null, status: "planning", visibility: "private", show_in_discovery: false, original_language: "en", trip_notes: null, plan_edit_permission: "all_members",
  created_at: JOINED, updated_at: JOINED, version: 1, ...over,
});
const seat = (user_id: string, role = "member", trip_id = TRIP, status = role === "invited" ? "invited" : "accepted"): Row => ({ trip_id, user_id, role, status, created_at: JOINED });
const on = (...flags: string[]): Row[] => flags.map((flag) => ({ flag, enabled: true }));
/** Ben and Dan are on the trip; Cam's place on it went with the account, or is still there. */
function trips(owner_id: string | null, tables: Record<string, Row[]> = {}, over: Row = {}): World {
  const w = world();
  Object.assign(w.tables, { feature_flags: [], trips: [trip(TRIP, { owner_id, ...over })], trip_members: [...(owner_id ? [seat(owner_id, "owner")] : []), seat(BEN), seat(DAN)] }, tables);
  return w;
}

describe("a trip without its organizer", () => {
  it("costs the other invitations nothing, and is offered to nobody new", async () => {
    const asked = [seat(BEN, "invited", TRIP), seat(BEN, "invited", OTHER)];
    const list = async (owner_id: string | null) => {
      const r = await call(trips(owner_id, { trips: [trip(TRIP, { owner_id }), trip(OTHER, { owner_id: DAN })], trip_members: asked }), BEN, "GET", "/trips/invites");
      return [r.status, r.body.invites.map((i: Row) => [i.tripId, i.inviter?.id ?? null]), r.refused];
    };
    assert.deepEqual(await list(null), [200, [[OTHER, DAN]], []]);
    assert.deepEqual(await list(CAM), [200, [[TRIP, CAM], [OTHER, DAN]], []]);
  });

  it("has no owner in what the search reads, not one with the name null", async () => {
    assert.equal(projectTripForDiscovery(trip(TRIP, { owner_id: null })).ownerId, null);
    assert.equal(projectTripForDiscovery(trip(TRIP)).ownerId, CAM);
    const sc = strict(trips(null, { trips: [trip(TRIP, { owner_id: null }), trip(OTHER, { owner_id: DAN })] }));
    const read = await readTripDiscoveryProjections(sc, [TRIP, OTHER]);
    const owners = read.ok ? read.projections.map((p) => p.ownerId).filter(Boolean) : null;
    assert.deepEqual([owners, (await sc.from("profiles").select("id").in("id", owners)).data.map((p: Row) => p.id)], [[DAN], [DAN]]);
  });

  it("still has its members, and whoever was chosen for an entry still sees it", async () => {
    const chosen = { feature_flags: on("trip_plan_selected_participants_enabled"), trip_plan_items: [{ id: THING, trip_id: TRIP, creator_id: DAN, privacy_scope: "selected_participants", removed_at: null }],
      trip_plan_item_audience: [{ plan_item_id: THING, trip_id: TRIP, member_id: BEN, added_by: DAN }] };
    for (const owner_id of [null, CAM]) {
      const sc = strict(trips(owner_id, chosen));
      assert.deepEqual([...(await readAcceptedTripMembers(sc, TRIP))!].sort(), [BEN, ...(owner_id ? [CAM] : []), DAN].sort());
      const access = await planItemAccessFor(sc, TRIP, BEN);
      assert.deepEqual([[...access.selected ?? []], access.selectionUnread], [[THING], undefined], `organizer: ${owner_id}`);
    }
    for (const owner_id of [undefined, "", "not an id"]) assert.equal(await readAcceptedTripMembers(trips(null, {}, { owner_id }).sc, TRIP), null, "an organizer that was not read is not one that is gone");
  });

  it("a meeting point without the person who made it names nobody", async () => {
    const point = (created_by: string | null) => ({ trip_meeting_checkpoints: [{ id: THING, trip_id: TRIP, created_by, label: "Fountain", lat: 1, lng: 2, status: "open", created_at: JOINED }] });
    for (const who of [null, DAN]) {
      const r = await listMeetingCheckpoints(strict(trips(CAM, point(who))), TRIP, { viewerId: BEN });
      assert.deepEqual(r.ok && r.checkpoints.map((c) => [c.label, c.createdBy]), [["Fountain", who]]);
    }
  });

  it("keeps its circle open to the people on it", async () => {
    assert.deepEqual([...await whoIsStillInCircle(strict(trips(null)), "trip", TRIP, [BEN, DAN])], [BEN, DAN]);
    const w = trips(CAM); w.block(CAM, DAN);
    assert.deepEqual([...await whoIsStillInCircle(strict(w), "trip", TRIP, [BEN, DAN])], [BEN], "a block with the organizer closes it, as before");
    for (const tables of [{ trips: [] }, { trips: [trip(TRIP, { owner_id: undefined })] }]) await assert.rejects(whoIsStillInCircle(strict(trips(null, tables)), "trip", TRIP, [BEN]), { status: 503 });
  });

  it("asks nobody but its people for a passport", async () => {
    const travellers = async (owner_id: string | null) => (await assessTripEntry(strict(trips(owner_id)), TRIP)).travelers.map((t) => t.userId).sort();
    assert.deepEqual(await travellers(null), [BEN, DAN]);
    assert.deepEqual(await travellers(CAM), [BEN, CAM, DAN]);
  });

  it("does not hide the circles of a hashtag from whoever is in them", async () => {
    const circles = async (owner_id: string | null) => {
      const w = world();
      Object.assign(w.tables, { hashtags: [{ id: THING, slug: "lisbon", is_blocked: false }], circles: [{ id: TRIP, name: "Of Cam", owner_id, visibility: "private" }, { id: OTHER, name: "Of Ana", owner_id: ANA, visibility: "private" }],
        hashtag_usage: [TRIP, OTHER].map((source_id) => ({ hashtag_id: THING, source_type: "circle", source_id, created_at: JOINED })) });
      w.join(BEN); w.tables.circle_memberships!.push({ user_id: CAM, other_id: BEN });
      const r = await call(w, BEN, "GET", "/hashtags/lisbon/feed?tab=circles");
      return [r.status, r.body.items.map((c: Row) => c.name), r.refused];
    };
    assert.deepEqual(await circles(null), [200, ["Of Ana"], []]);
    assert.deepEqual(await circles(CAM), [200, ["Of Cam", "Of Ana"], []]);
  });

  it("can still be read in another language by the people on it, and by nobody else", async () => {
    const translated = async (w: World, who: string) => (await call(w, who, "GET", `/content/trip/${TRIP}/translation?lang=en`)).status;
    for (const visibility of ["private", "public"]) {
      assert.deepEqual([await translated(trips(null, {}, { visibility }), BEN), await translated(trips(null, {}, { visibility }), ANA)], [200, 404], visibility);
      const blocked = trips(CAM, {}, { visibility }); blocked.block(CAM, BEN);
      assert.deepEqual([await translated(trips(CAM, {}, { visibility }), BEN), await translated(trips(CAM, {}, { visibility }), ANA), await translated(blocked, BEN)], [200, visibility === "public" ? 200 : 404, 404], visibility);
    }
  });

  it("has no Memory of its organizer and no recap: said as for a trip that has none", async () => {
    const memory = { id: THING, owner_id: CAM, trip_id: TRIP, title: "Five days", visibility: "trip_crew", state: "published", created_at: JOINED };
    for (const path of ["memory", "memories/recap"]) {
      const gone = await call(trips(null, { memories: [] }), BEN, "GET", `/trips/${TRIP}/${path}`);
      assert.deepEqual([gone.status, gone.body.error, gone.refused], [404, "not_found", []], path);
      const there = await call(trips(CAM, { memories: [memory] }), BEN, "GET", `/trips/${TRIP}/${path}`);
      assert.equal(there.status, 200, JSON.stringify(there.body));
    }
  });

  it("its page opens to the people on it. A visitor hears that there is no such trip, not that the server is down", async () => {
    const page = async (owner_id: string | null, who: string, visibility: string) => { const r = await call(trips(owner_id, {}, { visibility }), who, "GET", `/trips/${TRIP}`); return [r.status, r.refused]; };
    for (const visibility of ["public", "buddies", "private"]) assert.deepEqual(await page(null, BEN, visibility), [200, []], visibility);
    assert.deepEqual(await page(null, ANA, "public"), [404, []]);
    assert.deepEqual(await page(CAM, ANA, "public"), [200, []]);
  });

  it("has no buddies any more", async () => {
    const mutual = { user_follows: [{ follower_id: ANA, following_id: CAM }, { follower_id: CAM, following_id: ANA }] };
    const view = async (owner_id: string | null) => { const v = await canViewTrip(strict(trips(owner_id, mutual, { visibility: "buddies" })), { userId: ANA }, TRIP); return v.allowed ? v.via : v.reason; };
    assert.deepEqual([await view(null), await view(CAM)], ["TRIP_PRIVACY_BUDDIES_ONLY", "buddies:mutual"]);
  });

  it("an answer to its invitation is refused as one that changed, not with 'try again'", async () => {
    const declined = async (owner_id: string | null | undefined) => {
      const answer: Row = { status(code: number) { answer.code = code; return answer; }, json(body: Row) { answer.error = body.error; return answer; } };
      return [await declineHost(strict(trips(null, {}, { owner_id })), answer as never, TRIP), answer.code, answer.error];
    };
    assert.deepEqual(await declined(null), [null, 409, "invitation_changed"]);
    assert.deepEqual(await declined(CAM), [CAM, undefined, undefined]);
    assert.deepEqual(await declined(undefined), [null, 503, "degraded_unavailable"], "an organizer that was not read is not one that is gone");
  });

  it("the others are reminded the day before it starts", async () => {
    let told: string[] = [];
    _setTestFetch((async (_url: unknown, init: { body: string }) => {
      const sent = [JSON.parse(init.body)].flat() as Row[];
      told.push(...sent.map((m) => m.to));
      return { ok: true, status: 200, json: async () => ({ data: sent.map(() => ({ status: "ok", id: "t" })) }) };
    }) as never);
    try {
      for (const owner_id of [null, CAM]) {
        const w = trips(owner_id, { feature_flags: on("push_notifications_enabled") }, { status: "upcoming", start_date: inDays(1), reminder_sent_at: null, reminder_delivered_at: null, reminder_retry_count: 0 });
        for (const p of w.tables.profiles!) p.expo_push_token = `ExponentPushToken[${p.id}]`;
        const sc = strict(w);
        told = []; clearReminderDedup(TRIP); _resetTripPushBudget(); invalidateFlagsCache(); _setTestServiceClient(sc as never);
        await runOnce();
        assert.deepEqual(told.sort(), [BEN, ...(owner_id ? [CAM] : []), DAN].map((id) => `ExponentPushToken[${id}]`), `organizer: ${owner_id}`);
        assert.ok(w.tables.trips![0]!.reminder_delivered_at);
        assert.deepEqual(sc.refused, []);
      }
    } finally { _setTestFetch(null); _setTestServiceClient(null); }
  });

  it("the others still get their stamps when it is over", async () => {
    const slugs = ["first_trip_completed", "long_haul", "weekend_wanderer", "international_voyager", "solo_traveler", "group_tripper", "good_host"];
    for (const owner_id of [null, CAM]) {
      const w = trips(owner_id, {
        feature_flags: on("stamp_system_v2_enabled"),
        stamp_definitions: slugs.map((slug) => ({ id: slug, slug, name: slug, stamp_type: "trip", is_active: true, is_repeatable: false, max_awards_per_user: null, visibility_default: "public", criteria: null })),
        universal_stamp_catalog: [{ id: "lisbon", canonical_location_key: "trip:pt:lisbon", stamp_type: "trip", status: "approved" }],
        plan_checkins: [BEN, DAN, CAM].map((user_id) => ({ trip_id: TRIP, user_id, status: "arrived", checked_in_at: JOINED })),
      }, { status: "completed", start_date: "2026-11-02", end_date: "2026-11-04" });
      for (const p of w.tables.profiles!) p.home_country = "CA";
      const sc = strict(w); invalidateFlagsCache();
      const settled = await awardTripCompletionStamps(sc, TRIP, owner_id, w.tables.trips![0]!);
      const got = (who: string | null) => (w.tables.user_stamps ?? []).filter((r) => r.user_id === who).map((r) => r.stamp_definition_id).sort();
      const each = ["first_trip_completed", "international_voyager"];
      assert.deepEqual([settled, got(BEN), got(DAN), sc.refused], [true, each, each, []], `organizer: ${owner_id}`);
      assert.deepEqual([got(CAM), got(null)], [owner_id ? [...each, "good_host", "group_tripper"].sort() : [], []]);
    }
  });

  it("nobody takes the organizer's place in the plan: its people add to it if the trip said so, and change what is their own", async () => {
    const [OWN, OF_NOBODY] = [uuid(10), uuid(11)];
    const entry = (id: string, creator_id: string | null): Row => ({ id, trip_id: TRIP, creator_id, status: "planned", removed_at: null });
    const may = async (plan_edit_permission: string, who: string) => {
      const sc = strict(trips(null, { trip_plan_items: [entry(OWN, BEN), entry(OF_NOBODY, null)], plan_editors: [{ trip_id: TRIP, user_id: DAN }] }, { plan_edit_permission }));
      const change = async (id: string, onlyOrganizer = false) => (await canEditPlanItem(sc, TRIP, id, who, onlyOrganizer)).permitted;
      return { add: await canEditPlan(sc, TRIP, who), own: await change(OWN), ofNobody: await change(OF_NOBODY), order: await change(OWN, true), refused: sc.refused };
    };
    const nothing = { own: false, ofNobody: false, order: false, refused: [] };
    assert.deepEqual(await may("all_members", BEN), { ...nothing, add: true, own: true });
    assert.deepEqual(await may("all_members", ANA), { ...nothing, add: false }, "nobody who is not on the trip");
    assert.deepEqual(await may("owner_only", BEN), { ...nothing, add: false, own: true }, "the routes ask for both, so this one changes nothing");
    assert.deepEqual([(await may("specific_members", BEN)).add, (await may("specific_members", DAN)).add], [false, true]);
  });
});
