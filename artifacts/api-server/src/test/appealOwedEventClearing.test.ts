/**
 * How an administrator clears an event that an approved appeal still owes
 * (services/appeals/owedEvents.ts; routes/appeals.ts POST /api/appeals/:id/restoration/retry and /close)
 *
 * THE GAP. An approved appeal about an event stood on the list of owed restorations (appealEventRestorationOwed.test.ts
 * holds which do) until a restore of the event was recorded. No page could record one, and for an event that is deleted, or cancelled without a record, nothing
 * could: it stayed for good.
 *
 * WHAT IS PROVEN, for every kind of owed event (OWED below), through the real routes:
 *   - the list offers exactly one way to clear it: a restore where a recorded decision can be taken back, else a record
 *     of what an administrator found;
 *   - after that the entry is gone because of the row that the database then holds, and a failed write leaves it;
 *   - an event that is closed is as it was, and nobody is told that it was restored;
 *   - a moderator's decision from after the appeal is never taken back, neither from the list nor by the approval.
 *
 * DOUBLE: helpers/adminModerationDouble.ts (every column is checked against the live schema). Of the constraints it
 * holds only what `KEYED` below adds: the primary key of moderation_actions.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/appealOwedEventClearing.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { reverseModeratedEventOnAppeal } from "../lib/eventModerationClaim.js";
import { resolveAppeal } from "../services/appeals/resolveAppeal.js";
import appealsRouter from "../routes/appeals.js";
import { installModerationDouble, type Override } from "./helpers/adminModerationDouble.js";
import type { Seed, Row } from "./helpers/schemaStrictSupabase.js";

const ADMIN = "a1111111-1111-4111-8111-11111111e0a0", HOST = "a3333333-3333-4333-8333-33333333e0a0", OTHER = "a4444444-4444-4444-8444-44444444e0a0";
const EVENT = "b4444444-4444-4444-8444-44444444e0a0", EVENT_2 = "b5555555-5555-4555-8555-55555555e0a0", ELSEWHERE = "b6666666-6666-4666-8666-66666666e0a0";
const APPEAL = "c9999999-9999-4999-8999-99999999e0a0", APPEAL_2 = "c8888888-8888-4888-8888-88888888e0a0";
const FOUND = "The organizer cancelled it on the first. Reported by J.";
const TOLD_CLOSED = "After your appeal was approved, a moderator looked at your event again. Nothing more can be restored, so the event stays as it is.";

/** Minutes of one day. The appeal is made at 100 and approved at 120. It contests what a moderator did before it was made, and nothing later. */
const at = (n: number) => new Date(Date.UTC(2026, 9, 3, 0, n)).toISOString();
const BEFORE = 50, APPEALED = 100, LATER = 110, APPROVED = 120, SINCE = 150;
const log = (n: number, action: string, metadata: Row = {}, event_id = EVENT): Row =>
  ({ id: `e0000000-0000-4000-8000-${String(n).padStart(12, "0")}`, event_id, actor_id: ADMIN, action, metadata: { reason: null, ...metadata }, created_at: at(n) });
const hide = (n: number, from = "public") => log(n, "admin_hide", { from_visibility: from, to_visibility: "invite_only" });
const cancel = (n: number) => log(n, "admin_cancel", { from_state: "open", to_state: "cancelled" });
const event = (over: Row = {}): Row => ({ id: EVENT, host_id: HOST, title: "Rooftop", state: "open", visibility: "public", featured: false, city: "Manila", starts_at: at(900), created_at: at(1), updated_at: at(1), ...over });
const appeal = (over: Row = {}): Row => ({
  id: APPEAL, appellant_id: HOST, target_type: "event", target_id: EVENT, state: "approved", reason: "Please look at my event again.", evidence_url: null,
  resolution_note: "Sorry about that.", moderator_id: ADMIN, created_at: at(APPEALED), updated_at: at(APPROVED), ...over,
});
const world = (events: Row[], activity: Row[] = [], appeals: Row[] = [appeal()]): Seed => ({
  profiles: [ADMIN, HOST, OTHER].map((id) => ({ id, handle: id.slice(0, 2), username: id.slice(0, 2), name: "x", display_name: "x", role: id === ADMIN ? "admin" : "user", account_status: "active", created_at: at(0) })),
  admin_access_log: [], user_account_states: [], moderation_actions: [], notifications: [], events, appeals, trip_members: [], event_rsvps: [],
  // The double dates a new row after the newest seeded one, so one event elsewhere sets its clock past everything here.
  event_activity_log: [...activity, log(800, "event_started", {}, ELSEWHERE)],
});

/** Every kind of owed event that nothing can restore. `because`: what the way to close it says. */
const NOTHING_TO_RESTORE: Array<{ kind: string; seed: () => Seed; because: RegExp | null; later?: { action: string; at: string } }> = [
  { kind: "it is cancelled, and nothing on record says by whom", seed: () => world([event({ state: "cancelled" })]), because: /no recorded moderation put it there/ },
  { kind: "it is deleted", seed: () => world([]), because: null },
  { kind: "a moderator hid it, and nobody recorded how it was visible before", seed: () => world([event({ visibility: "invite_only" })], [log(BEFORE, "admin_hide")]), because: /did not record the visibility it found/ },
  { kind: "a moderator cancelled it, and nobody recorded what it was before", seed: () => world([event({ state: "cancelled" })], [log(BEFORE, "admin_cancel")]), because: /no recorded moderation put it there/ },
  { kind: "something else has moved it since", seed: () => world([event({ state: "archived" })], [cancel(BEFORE)]), because: /something else has moved it since/ },
  { kind: "its organizer has chosen its visibility since", because: /No recorded decision of a moderator is in force/,
    seed: () => world([event({ visibility: "invite_only" })], [hide(BEFORE), log(BEFORE + 1, "visibility_changed", { from_visibility: "public", to_visibility: "invite_only" })]) },
  { kind: "somebody else is its organizer now", seed: () => world([event({ host_id: OTHER, visibility: "invite_only" })], [hide(BEFORE)]), because: /not its organizer/ },
  { kind: "a moderator cancelled it between the appeal and its approval", seed: () => world([event({ state: "cancelled" })], [cancel(LATER)]), because: /from after the appeal stands \(admin_cancel/, later: { action: "admin_cancel", at: at(LATER) } },
  { kind: "a moderator removed it between the appeal and its approval", later: { action: "admin_remove", at: at(LATER) }, because: /from after the appeal stands \(admin_remove/,
    seed: () => world([event({ state: "archived", visibility: "invite_only" })], [log(LATER, "admin_remove", { from_state: "open", to_state: "archived", from_visibility: "public", to_visibility: "invite_only" })]) },
  { kind: "a moderator hid it once more after the approval", seed: () => world([event({ visibility: "invite_only" })], [hide(BEFORE), hide(SINCE, "invite_only")]), because: /from after the appeal stands \(admin_hide/, later: { action: "admin_hide", at: at(SINCE) } },
];
/** Approved appeals that owe nothing: no decision of a moderator from before the approval holds the event. */
const NOT_OWED: Array<[string, () => Seed]> = [
  ["it is as it was", () => world([event()])],
  ["a moderator restored it before the appeal", () => world([event()], [hide(BEFORE - 1), log(BEFORE, "admin_restore", { from_visibility: "invite_only", to_visibility: "public" })])],
  ["its organizer cancelled it, on record", () => world([event({ state: "cancelled" })], [log(BEFORE, "cancelled")])],
  ["a moderator cancelled it only after the approval", () => world([event({ state: "cancelled" })], [cancel(SINCE)])],
];
/** Every kind of owed event whose recorded decision a restore takes back, and how it stands then. */
const RESTORABLE: Array<{ kind: string; seed: () => Seed; then: [state: string, visibility: string]; action: string; says: string }> = [
  { kind: "a moderator hid it", seed: () => world([event({ visibility: "invite_only" })], [hide(BEFORE, "friends_only")]), then: ["open", "friends_only"], action: "event_restored", says: "Your event has been restored." },
  { kind: "a moderator hid it twice, and restored it between", then: ["open", "public"], action: "event_restored", says: "Your event has been restored.",
    seed: () => world([event({ visibility: "invite_only" })], [hide(BEFORE - 3, "friends_only"), log(BEFORE - 2, "admin_restore", { from_visibility: "invite_only", to_visibility: "friends_only" }),
      log(BEFORE - 1, "visibility_changed", { from_visibility: "friends_only", to_visibility: "public" }), hide(BEFORE)]) },
  { kind: "a moderator cancelled it", seed: () => world([event({ state: "cancelled" })], [cancel(BEFORE)]), then: ["open", "public"], action: "event_restored", says: "Your event has been restored." },
  { kind: "a moderator removed it", then: ["full", "public"], action: "event_restored", says: "Your event has been restored.",
    seed: () => world([event({ state: "archived", visibility: "invite_only" })], [log(BEFORE, "admin_remove", { from_state: "full", to_state: "archived", from_visibility: "public", to_visibility: "invite_only" })]) },
  { kind: "a moderator hid it and its organizer cancelled it", seed: () => world([event({ state: "cancelled", visibility: "invite_only" })], [hide(BEFORE)]), then: ["cancelled", "public"],
    action: "event_visibility_restored_state_kept", says: "Your event is visible again. Its status was not changed." },
  { kind: "a moderator hid it and then cancelled it", seed: () => world([event({ state: "cancelled", visibility: "invite_only" })], [hide(BEFORE - 1), cancel(BEFORE)]), then: ["open", "public"], action: "event_restored", says: "Your event has been restored." },
  { kind: "a decision made in the same moment as the appeal", seed: () => world([event({ visibility: "invite_only" })], [hide(APPEALED)]), then: ["open", "public"], action: "event_restored", says: "Your event has been restored." },
];

let seed: Seed, server: http.Server, base = "";
before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { error() {}, warn() {}, info() {}, debug() {} }; next(); });
  app.use(appealsRouter);
  server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  _setTestClient(null, false);
  _setTestServiceClient(null);
});
beforeEach(() => _resetRateLimit());

const inserted = (calls: Array<[string, unknown[]]>) => calls.find(([m]) => m === "insert")?.[1][0] as Row | undefined;
/** moderation_actions.id is a primary key: a second row with the same one is refused. */
const KEYED: Override = (calls) => {
  const row = inserted(calls);
  return row?.id && seed.moderation_actions!.some((r) => r.id === row.id) ? { data: null, error: { code: "23505", message: "duplicate key value" } } : null;
};
function install(s: Seed, overrides: Partial<Record<string, Override>> = {}) {
  seed = s;
  installModerationDouble(s, { tokens: { "admin-token": ADMIN, "user-token": HOST, "colleague-token": OTHER }, overrides: { moderation_actions: KEYED, ...overrides } });
  return s;
}
type Entry = { appealId: string; targetId: string; reason: string; retry: unknown; close: unknown; laterDecision: unknown };
/** What a stored record says of itself: moderation_actions, event_activity_log and notifications each have it as jsonb. */
const said = (row: Row) => row.metadata as { appeal_id?: string; event_id?: string; state_kept?: string; restored?: boolean };
type Body = { pending?: Entry[]; error?: string; restored?: boolean; closed?: boolean; notified?: boolean; reversalAction?: string; restorationRequired?: string; restorationClose?: unknown; laterDecision?: unknown };
async function send(method: string, path: string, body?: unknown, token = "admin-token"): Promise<{ status: number; body: Body }> {
  const r = await fetch(`${base}${path}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: (await r.json()) as Body };
}
const retry = (id = APPEAL) => send("POST", `/appeals/${id}/restoration/retry`);
const close = (found: unknown = FOUND, id = APPEAL) => send("POST", `/appeals/${id}/restoration/close`, { found });
async function owed(): Promise<Entry[]> {
  const { status, body } = await send("GET", "/appeals/restorations/pending");
  assert.equal(status, 200, JSON.stringify(body));
  return body.pending!;
}
/** What the server gives as the way to close an entry, and that it says why. */
const closes = (way: unknown, because: RegExp | null) => {
  const { because: why, ...rest } = way as { because?: string };
  assert.deepEqual(rest, CLOSE);
  if (because) assert.match(String(why), because); else assert.equal(why, undefined);
};
const CLOSE = { method: "POST", path: `/api/appeals/${APPEAL}/restoration/close` }, RETRY = { method: "POST", path: `/api/appeals/${APPEAL}/restoration/retry` };
/** What must not change when nothing is done, or when only the entry is closed. */
const untouched = (s: Seed) => structuredClone([s.events, s.event_activity_log, s.appeals]);
const written = (s: Seed) => structuredClone([s.events, s.event_activity_log, s.appeals, s.moderation_actions, s.notifications]);

describe("an owed event that nothing can restore", () => {
  for (const { kind, seed: of, because, later } of NOTHING_TO_RESTORE) {
    it(`${kind}: it is closed with a record of what was found, and that record takes it off the list`, async () => {
      const s = install(of()), was = untouched(s);
      const [entry, ...more] = await owed();
      assert.deepEqual([entry?.appealId, entry?.retry, entry?.laterDecision, more.length], [APPEAL, null, later ?? null, 0]);
      closes(entry!.close, because);

      const { status, body } = await close(`  ${FOUND} `);
      assert.deepEqual([status, body.closed, body.restored, body.notified], [200, true, false, true], JSON.stringify(body));
      assert.deepEqual(untouched(s), was, "the event, its history and the appeal are as they were");
      assert.deepEqual(s.moderation_actions!.map((r) => [r.target_user_id, r.action_type, r.reason, r.performed_by, said(r).appeal_id, said(r).event_id]),
        [[HOST, "appeal_restoration_closed", FOUND, ADMIN, APPEAL, EVENT]]);
      assert.deepEqual(await owed(), []);

      assert.deepEqual(s.notifications!.map((n) => [n.user_id, n.body, said(n).restored]), [[HOST, TOLD_CLOSED, false]]);
      assert.ok(!JSON.stringify(s.notifications).includes("Reported by J."), "what the administrator found stays with the staff");

      s.moderation_actions!.length = 0;
      assert.equal((await owed()).length, 1, "without the record it is owed again: nothing else remembers it");
    });

    it(`${kind}: another attempt restores nothing, writes nothing and says so`, async () => {
      const s = install(of()), was = written(s);
      const { status, body } = await retry();
      assert.deepEqual([status, body.restored, body.reversalAction, body.laterDecision, typeof body.restorationRequired], [200, false, "restore_requires_policy", later ?? null, "string"], JSON.stringify(body));
      closes(body.restorationClose, because);
      assert.deepEqual(written(s), was);
      assert.equal((await owed()).length, 1);
    });
  }
});

for (const [what, of] of NOT_OWED) {
  it(`nothing is owed (${what}): there is no entry, and neither a restore nor a closing is taken`, async () => {
    const s = install(of()), was = written(s);
    assert.deepEqual(await owed(), []);
    assert.deepEqual([(await retry()).status, (await close()).status], [409, 409]);
    assert.deepEqual(written(s), was);
  });
}

describe("an owed event with a recorded decision from before the appeal", () => {
  for (const { kind, seed: of, then, action, says } of RESTORABLE) {
    it(`${kind}: a restore takes it back, and the record of that takes it off the list`, async () => {
      const s = install(of());
      const [entry] = await owed();
      assert.deepEqual([entry?.retry, entry?.close, entry?.laterDecision], [RETRY, null, null]);

      const was = written(s);
      assert.equal((await close()).status, 409, "while a restore is possible it is not closed as if there were none");
      assert.deepEqual(written(s), was);

      const { status, body } = await retry();
      assert.deepEqual([status, body.restored, body.reversalAction, body.notified], [200, true, action, true], JSON.stringify(body));
      assert.deepEqual([s.events![0].state, s.events![0].visibility], then);
      const record = s.event_activity_log!.at(-1)!;
      assert.deepEqual([record.event_id, record.action, record.actor_id, said(record).appeal_id], [EVENT, "admin_restore", ADMIN, APPEAL]);
      assert.deepEqual(s.moderation_actions!.map((r) => [r.target_user_id, r.action_type, r.performed_by, said(r).appeal_id]), [[HOST, "event_restore", ADMIN, APPEAL]]);
      const kept = action === "event_visibility_restored_state_kept";
      assert.deepEqual([record, s.moderation_actions![0]!].map((r) => typeof said(r).state_kept === "string"), [kept, kept], "a status that was kept is on both records");
      assert.deepEqual(s.notifications!.map((n) => [n.user_id, n.body, said(n).restored]), [[HOST, says, true]]);
      assert.deepEqual(await owed(), []);

      const done = written(s);
      assert.deepEqual([(await retry()).status, (await close()).status], [409, 409]);
      assert.deepEqual(written(s), done, "it is restored, recorded and told once");
    });
  }
});

it("the list offers a restore exactly where the reversal of an approval does one (a decision from after the appeal apart)", async () => {
  for (const { kind, seed: of } of [...NOTHING_TO_RESTORE.filter((k) => !k.later), ...NOT_OWED.slice(0, 3).map(([kind, seed]) => ({ kind, seed })), ...RESTORABLE]) {
    install(of());
    const offered = !!(await owed())[0]?.retry;
    const { client } = installModerationDouble(of());
    const r = await reverseModeratedEventOnAppeal(client, { eventId: EVENT, hostId: HOST, actorId: ADMIN, appealId: APPEAL, note: null });
    assert.equal(r.outcome === "restored", offered, `${kind}: ${JSON.stringify(r)}`);
  }
});

it("several owed events on one page do not answer for each other, and one closed entry is one appeal", async () => {
  const again = appeal({ id: APPEAL_2, created_at: at(APPEALED + 1) });
  // Only the second was hidden by a moderator. The first is invite-only because its organizer wants that.
  const s = install(world([event({ visibility: "invite_only" }), event({ id: EVENT_2, visibility: "invite_only" })], [log(BEFORE, "admin_hide", { from_visibility: "public", to_visibility: "invite_only" }, EVENT_2)],
    [appeal(), again, appeal({ id: "c7777777-7777-4777-8777-77777777e0a0", target_id: EVENT_2 })]));
  const ways = async () => (await owed()).map((p) => [p.targetId, p.appealId === APPEAL_2, p.retry !== null, p.close !== null]);
  assert.deepEqual(await ways(), [[EVENT, false, false, true], [EVENT, true, false, true], [EVENT_2, false, true, false]]);
  assert.equal((await close()).status, 200);
  assert.deepEqual(await ways(), [[EVENT, true, false, true], [EVENT_2, false, true, false]], "the other appeal about the same event is still owed");
  assert.equal((await close(FOUND, APPEAL_2)).status, 200);
  assert.deepEqual([(await ways()).length, s.moderation_actions!.length], [1, 2]);
});

it("another record in the moderation log that has the id of the appeal does not clear it", async () => {
  const s = install(world([event({ state: "cancelled" })]));
  s.moderation_actions!.push({ id: APPEAL, target_user_id: HOST, action_type: "warn", reason: null, performed_by: ADMIN, created_at: at(LATER), metadata: null });
  assert.equal((await owed()).length, 1);
});

describe("when something fails, the entry stays and nothing is claimed", () => {
  const cancelled = () => world([event({ state: "cancelled" })]);
  const down = { data: null, error: { code: "57014", message: "simulated failure" } };

  it("the record of what was found cannot be written", async () => {
    const s = install(cancelled(), { moderation_actions: (calls) => (inserted(calls) ? down : null) }), was = written(s);
    const { status, body } = await close();
    assert.deepEqual([status, body.closed, body.restored], [500, undefined, undefined]);
    assert.deepEqual(written(s), was, "and the person is told nothing");
    assert.equal((await owed()).length, 1);
  });

  for (const table of ["event_activity_log", "moderation_actions"]) {
    it(`a record of the restore cannot be written (${table}): the event is as it was`, async () => {
      const s = install(RESTORABLE[0]!.seed(), { [table]: (calls) => (inserted(calls) ? down : null) }), was = written(s);
      const { status, body } = await retry();
      assert.deepEqual([status, body.error, body.restored], [422, "reversal_failed", undefined], JSON.stringify(body));
      s.events![0].updated_at = at(1); // the stamp of the two writes that undid each other
      assert.deepEqual(written(s), was);
      assert.equal((await owed()).length, 1);
    });
  }

  for (const table of ["events", "event_activity_log", "moderation_actions"]) {
    it(`${table} cannot be read: neither the list nor a press takes that for "nothing is owed"`, async () => {
      for (const of of [cancelled, RESTORABLE[0]!.seed]) {
        const s = install(of(), { [table]: (calls) => (inserted(calls) || calls.some(([m]) => m === "update") ? null : down) }), was = written(s);
        const list = await send("GET", "/appeals/restorations/pending");
        assert.deepEqual([list.status, list.body.pending], [500, undefined]);
        assert.deepEqual([(await close()).status, (await retry()).status], [503, 503]);
        assert.deepEqual(written(s), was);
      }
    });
  }

  it("the notice to the person cannot be stored: the entry is cleared, and the administrator learns it", async () => {
    install(cancelled(), { notifications: () => down });
    const { status, body } = await close();
    assert.deepEqual([status, body.closed, body.notified, (await owed()).length], [200, true, false, 0]);
  });

  it("two administrators close it at once: one record, one notice, and the second is told", async () => {
    let waiting = 0, both!: () => void;
    const met = new Promise<void>((r) => { both = r; }), taken = new Set<unknown>();
    const s = install(cancelled(), { moderation_actions: async (calls, run) => {
      const row = inserted(calls);
      if (!row) return run();
      if (++waiting === 2) both();
      await met; // both have read that it is owed before either writes
      if (row.id !== undefined && taken.has(row.id)) return { data: null, error: { code: "23505", message: "duplicate key value" } };
      taken.add(row.id);
      return run();
    } });
    const answers = await Promise.all([close("First."), close("Second.")]);
    assert.deepEqual(answers.map((a) => a.status).sort(), [200, 409]);
    assert.deepEqual([s.moderation_actions!.length, s.notifications!.length], [1, 1]);
  });
});

describe("who may close an entry, and which", () => {
  const cases: Array<[string, () => Promise<{ status: number }>, number, () => Seed]> = [
    ["nobody without an account", () => send("POST", `/appeals/${APPEAL}/restoration/close`, { found: FOUND }, ""), 401, NOTHING_TO_RESTORE[0]!.seed],
    ["not the person who appealed", () => send("POST", `/appeals/${APPEAL}/restoration/close`, { found: FOUND }, "user-token"), 403, NOTHING_TO_RESTORE[0]!.seed],
    ["not without words", () => close("   "), 400, NOTHING_TO_RESTORE[0]!.seed],
    ["not with more than 2000 characters", () => close("x".repeat(2001)), 400, NOTHING_TO_RESTORE[0]!.seed],
    ["not an appeal that does not exist", () => close(FOUND, APPEAL_2), 404, NOTHING_TO_RESTORE[0]!.seed],
    ["not an appeal that is still open", () => close(), 409, () => world([event({ state: "cancelled" })], [], [appeal({ state: "under_review" })])],
    ["not a place at an event", () => close(), 400, () => world([event()], [], [appeal({ target_type: "event_membership" })])],
  ];
  for (const [what, act, status, of] of cases) {
    it(what, async () => {
      const s = install(of()), was = written(s);
      assert.equal((await act()).status, status);
      assert.deepEqual(written(s), was);
    });
  }
});

it("an approval that could restore nothing names the way to close it, and leads there", async () => {
  const s = install(world([event({ state: "cancelled" })], [], [appeal({ state: "under_review", moderator_id: null, resolution_note: null })]));
  const { status, body } = await send("PATCH", `/appeals/${APPEAL}`, { state: "approved" });
  assert.deepEqual([status, body.restored, body.restorationClose], [200, false, CLOSE]);
  assert.equal((await owed()).length, 1);
  assert.equal((await close()).status, 200);
  assert.deepEqual([await owed(), s.events![0].state, s.notifications!.map((n) => n.body)],
    [[], "cancelled", ["Your appeal was approved. A moderator still needs to restore this by hand.", TOLD_CLOSED]]);
});

describe("an approval takes back what the appeal is about, and nothing a moderator decided after it was made", () => {
  const open = () => appeal({ state: "under_review", moderator_id: null, resolution_note: null });
  const approve = () => send("PATCH", `/appeals/${APPEAL}`, { state: "approved" });
  const TOLD_STANDS = "Your appeal was approved. A moderator decided about your event again after you appealed. That decision stands, so your event was not restored.";
  const removed = { from_state: "open", to_state: "archived", from_visibility: "public", to_visibility: "invite_only" };

  const LATER_ONES: Array<[string, Row, Row[], string]> = [
    ["hid it", { visibility: "invite_only" }, [hide(LATER)], "admin_hide"],
    ["cancelled it", { state: "cancelled" }, [cancel(LATER)], "admin_cancel"],
    ["removed it", { state: "archived", visibility: "invite_only" }, [log(LATER, "admin_remove", removed)], "admin_remove"],
    ["cancelled it, and had hidden it before", { state: "cancelled", visibility: "invite_only" }, [hide(BEFORE), cancel(LATER)], "admin_cancel"],
    ["hid it once more, and had hidden it before", { visibility: "invite_only" }, [hide(BEFORE), hide(LATER, "invite_only")], "admin_hide"],
  ];
  for (const [what, now, activity, action] of LATER_ONES) {
    it(`a moderator ${what} after the appeal: that stands, the person and the administrator are told, and the entry can be closed`, async () => {
      const s = install(world([event(now)], activity, [open()])), was = structuredClone([s.events, s.event_activity_log]);
      const { status, body } = await approve();
      assert.deepEqual([status, body.restored, body.reversalAction, body.laterDecision], [200, false, "restore_requires_policy", { action, at: at(LATER) }], JSON.stringify(body));
      closes(body.restorationClose, null);
      assert.deepEqual([s.events, s.event_activity_log], was, "nothing is taken back");
      assert.deepEqual(s.notifications!.map((n) => [n.body, said(n).restored]), [[TOLD_STANDS, false]]);

      assert.deepEqual((await owed()).map((p) => [p.retry, p.laterDecision]), [[null, { action, at: at(LATER) }]], "the list says the same");
      assert.equal((await close()).status, 200);
      assert.deepEqual([await owed(), [s.events, s.event_activity_log]], [[], was]);
    });
  }

  it("a decision from before the appeal is taken back (CONTROL)", async () => {
    const s = install(world([event({ visibility: "invite_only" })], [hide(BEFORE)], [open()]));
    const { body } = await approve();
    assert.deepEqual([body.restored, body.reversalAction, s.events![0].visibility, await owed()], [true, "event_restored", "public", []]);
  });

  it("a later decision that a moderator has taken back since is not said to stand", async () => {
    const s = install(world([event()], [hide(LATER), log(LATER + 1, "admin_restore", { from_visibility: "invite_only", to_visibility: "public" })], [open()]));
    const { body } = await approve();
    assert.deepEqual([body.reversalAction, body.laterDecision, body.restorationRequired, await owed(), s.events![0].visibility], ["event_not_withheld", undefined, undefined, [], "public"]);
  });

  it("an event that is not theirs is refused as before, whatever was decided about it later", async () => {
    const s = install(world([event({ host_id: OTHER, visibility: "invite_only" })], [hide(LATER)], [open()])), was = written(s);
    const { status, body } = await approve();
    assert.deepEqual([status, body.error], [422, "reversal_failed"]);
    assert.deepEqual(written(s), was);
  });

  it("without the time of the appeal nothing is taken back: which came first is not known", async () => {
    const s = world([event({ visibility: "invite_only" })], [hide(BEFORE)]);
    const { client } = installModerationDouble(s);
    const r = await resolveAppeal(client, { id: APPEAL, appellant_id: HOST, target_type: "event", target_id: EVENT, resolution_note: null, moderator_id: ADMIN });
    assert.deepEqual([r.ok, "restored" in r && r.restored, s.events![0].visibility], [true, false, "invite_only"]);
  });
});

// Owner, 2026-12-25: "Block own appeals". It holds for what an approved appeal still owes, not only for the decision.
describe("an event of an administrator, on an approved appeal of their own", () => {
  const theirs = (of: () => Seed): Seed => {
    const s = of();
    for (const e of s.events!) e.host_id = ADMIN;
    s.appeals![0]!.appellant_id = ADMIN;
    s.profiles!.find((p) => p.id === OTHER)!.role = "admin";
    return install(s);
  };
  const byColleague = (path: string, body?: unknown) => send("POST", `/appeals/${APPEAL}/restoration/${path}`, body, "colleague-token");

  it("is not restored by themselves, and a colleague restores it", async () => {
    const s = theirs(RESTORABLE[0]!.seed), was = written(s);
    const { status, body } = await retry();
    assert.deepEqual([status, body.error, written(s)], [403, "own_appeal", was]);
    assert.deepEqual([(await byColleague("retry")).body.restored, s.events![0]!.visibility, await owed()], [true, "friends_only", []]);
  });

  it("is not closed by themselves, and a colleague closes it", async () => {
    const s = theirs(NOTHING_TO_RESTORE[0]!.seed), was = written(s);
    const { status, body } = await close();
    assert.deepEqual([status, body.error, written(s)], [403, "own_appeal", was]);
    assert.deepEqual([(await byColleague("close", { found: FOUND })).body.closed, s.moderation_actions!.map((r) => r.performed_by), await owed()], [true, [OTHER], []]);
  });
});
