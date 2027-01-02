/**
 * An approved appeal about an EVENT that could not be put back stands in the
 * operator's list, until the event is restored.
 * (services/appeals/eventRestoration.ts; resolveAppeal.ts `event`;
 *  routes/appeals.ts PATCH /appeals/:id and GET /appeals/restorations/pending)
 *
 * THE DEFECT. The approval answered `restored: false` and pointed to
 * GET /api/appeals/restorations/pending. That list read memberships only, so the
 * event was never in it, and after a reload nobody could see that it was owed.
 * And an event that no moderator holds (restored by hand before the appeal was
 * decided, or never moderated) was answered as owed all the same: "A moderator
 * still needs to restore this by hand", with nothing to restore.
 *
 * WHAT IS PROVEN, through the two real routes: what the approval says is owed is
 * exactly what the list then holds; it leaves the list when a moderator restores
 * the event, and not before; what this appeal restored never comes back into it;
 * what a moderator or the host decides after the approval changes neither answer;
 * a read that fails is an error and never a shorter list; and the person is not
 * told that anything was reversed, or still will be, when neither is so.
 *
 * DOUBLE: helpers/adminModerationDouble.ts, every column checked against the live
 * schema. The routes listen on 127.0.0.1.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/appealEventRestorationOwed.test.ts
 */
import { describe, it, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { _setTestFetch } from "../lib/push.js";
import { classifyEventRestoration, type EventActivityRow } from "../services/appeals/eventRestoration.js";
import adminRouter from "../routes/admin.js";
import appealsRouter from "../routes/appeals.js";
import { installModerationDouble, isListRead, type InstallOptions } from "./helpers/adminModerationDouble.js";
import type { Seed, Row } from "./helpers/schemaStrictSupabase.js";

const ADMIN = "a1111111-1111-4111-8111-1111111100e0", HOST = "a3333333-3333-4333-8333-3333333300e0";
const EVENT = "b4444444-4444-4444-8444-4444444400e0", OTHER = "b5555555-5555-4555-8555-5555555500e0";
const APPEAL = "c9999999-9999-4999-8999-9999999900e0", APPEAL_2 = "c8888888-8888-4888-8888-8888888800e0";
const FAIL = { message: "simulated failure", code: "57014" };

const at = (n: number) => new Date(Date.UTC(2026, 9, 2, 0, 0, n)).toISOString();
const row = (n: number, action: string, metadata: object = {}, event_id = EVENT): Row =>
  ({ id: `e0000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`, event_id, actor_id: ADMIN, action, metadata: { reason: null, ...metadata }, created_at: at(100 + n) });
const hid = { from_visibility: "public", to_visibility: "invite_only" }, shown = { from_visibility: "invite_only", to_visibility: "public" };

interface Scene { state: string; visibility: string; moderation?: Row[] }
const profile = (id: string, role: string) => ({ id, handle: role, username: role, name: role, display_name: role, role, account_status: "active", created_at: at(0) });
const event = (id: string, { state, visibility }: Scene) => ({ id, host_id: HOST, title: "An event", state, visibility, featured: false, city: "Manila", starts_at: at(15), created_at: at(15), updated_at: at(15) });
const appealOf = (over: Row = {}): Row => ({ id: APPEAL, appellant_id: HOST, target_type: "event", target_id: EVENT, reason: "Nothing was wrong with my event.", state: "under_review",
  evidence_url: null, moderator_id: null, resolution_note: null, created_at: at(200), updated_at: at(200), ...over });
const world = (scene: Scene): Seed => ({
  profiles: [profile(ADMIN, "admin"), profile(HOST, "user")], events: [event(EVENT, scene)], event_activity_log: scene.moderation ?? [], appeals: [appealOf()],
  admin_access_log: [], user_account_states: [], compass_settings: [], moderation_actions: [], reports: [], event_rsvps: [], trip_members: [], notifications: [], feature_flags: [],
});
const install = (s: Seed, o: InstallOptions = {}) => { installModerationDouble(s, { tokens: { "admin-token": ADMIN }, ...o }); return s; };

let server: http.Server, base = "";
before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { error() {}, warn() {}, info() {}, debug() {} }; next(); });
  app.use(adminRouter, appealsRouter);
  server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(async () => { await new Promise<void>((r) => server.close(() => r())); _setTestClient(null, false); _setTestServiceClient(null); });
beforeEach(() => { _resetRateLimit(); _setTestFetch((async () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } })) as any); });
afterEach(() => _setTestFetch(null));

async function send(method: string, path: string, body?: object): Promise<{ status: number; body: any }> {
  const r = await fetch(`${base}${path}`, { method, headers: { authorization: "Bearer admin-token", "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json() };
}
const approve = () => send("PATCH", `/appeals/${APPEAL}`, { state: "approved" });
const moderate = (action: string) => send("PATCH", `/admin/events/${EVENT}/moderate`, { action });
const pending = () => send("GET", "/appeals/restorations/pending");
const listed = async (): Promise<string[]> => { const r = await pending(); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.pending.map((p: Row) => p.appealId); };
const eventIn = (s: Seed) => { const { state, visibility } = s.events![0]!; return { state, visibility }; };

// What stands on the event when the appeal is approved, and could not be reversed.
const OWED: Record<string, Scene & { reason: RegExp }> = {
  "a hide that never recorded what it found": { state: "open", visibility: "invite_only", moderation: [row(1, "admin_hide")], reason: /the admin_hide of a moderator still holds its visibility \('invite_only'\)$/ },
  "a remove that never recorded the visibility it found": { state: "archived", visibility: "invite_only", moderation: [row(1, "admin_remove", { from_state: "open", to_state: "archived" })],
    reason: /the admin_remove of a moderator still holds its visibility \('invite_only'\); it is 'archived', and the newest moderation of its state is an admin_remove$/ },
  "a cancel from before the record": { state: "cancelled", visibility: "public", moderation: [row(1, "admin_cancel")], reason: /it is 'cancelled', and the newest moderation of its state is an admin_cancel$/ },
  "a cancel that its host archived, and a second one that found nothing left": { state: "archived", visibility: "public", reason: /it is 'archived', and the newest moderation of its state is an admin_cancel$/,
    moderation: [row(1, "admin_cancel", { from_state: "open", to_state: "cancelled" }), row(2, "archived"), row(3, "admin_cancel")] },
  "a cancellation that nothing on record explains": { state: "cancelled", visibility: "public", reason: /it is 'cancelled', and nothing on record put it there/ },
  "a hidden event that nothing on record explains": { state: "open", visibility: "invite_only", reason: /its visibility is 'invite_only', and nothing on record hid it/ },
};
// No decision of a moderator holds the event, and none did when the appeal was approved.
const NOT_WITHHELD: Record<string, Scene> = {
  "a moderator restored it before the appeal was decided": { state: "open", visibility: "public", moderation: [row(1, "admin_hide", hid), row(2, "admin_restore", shown)] },
  "its host cancelled it after a moderator had restored it": { state: "cancelled", visibility: "public", moderation: [row(1, "admin_hide", hid), row(2, "admin_restore", shown)] },
  "it was never moderated": { state: "completed", visibility: "public" },
  "its host cancelled it, on record": { state: "cancelled", visibility: "public", moderation: [row(1, "cancelled")] },
  "its host had cancelled it before a moderator did": { state: "cancelled", visibility: "public", moderation: [row(1, "cancelled"), row(2, "admin_cancel")] },
  "its host made it invite-only, on record": { state: "open", visibility: "invite_only", moderation: [row(1, "visibility_changed", hid)] },
};

describe("what the approval of an event appeal says is owed is what the list holds", () => {
  for (const [what, { reason, ...scene }] of Object.entries(OWED)) {
    it(`owed: ${what}`, async () => {
      const s = install(world(scene));
      const { status, body } = await approve();
      assert.deepEqual([status, body.state, body.restored, typeof body.restorationRequired, body.restorationQueue], [200, "approved", false, "string", "/api/appeals/restorations/pending"], JSON.stringify(body));
      assert.match(String(s.notifications![0]!.body), /still needs to restore this by hand/);
      assert.deepEqual(eventIn(s), { state: scene.state, visibility: scene.visibility }, "nothing was put back on a guess");

      const wrote = s.event_activity_log!.length;
      const list = await pending();
      assert.equal(list.status, 200, JSON.stringify(list.body));
      assert.equal(list.body.scanned, 1);
      const [entry, ...more] = list.body.pending;
      assert.deepEqual([entry?.appealId, entry?.targetType, entry?.targetId, entry?.appellantId, entry?.moderatorId, entry?.requiredCommand, entry?.retry, more], [APPEAL, "event", EVENT, HOST, ADMIN, null, null, []]);
      assert.match(entry.reason, reason);
      assert.equal(s.event_activity_log!.length, wrote, "the list only reads");
    });
  }

  for (const [what, scene] of Object.entries(NOT_WITHHELD)) {
    it(`not owed: ${what}`, async () => {
      const s = install(world(scene));
      const { status, body } = await approve();
      assert.deepEqual([status, body.state, body.reversalAction, body.restored, body.restorationRequired, body.restorationQueue], [200, "approved", "event_not_withheld", false, undefined, undefined], JSON.stringify(body));
      assert.equal(s.notifications![0]!.body, "Your appeal was approved. No decision of a moderator is holding your event back, so there was nothing to restore.");
      assert.deepEqual(eventIn(s), { state: scene.state, visibility: scene.visibility });
      assert.deepEqual(await listed(), []);
    });
  }

  it("not owed: this appeal restored it, whatever a moderator decides afterwards", async () => {
    const s = install(world({ state: "open", visibility: "invite_only", moderation: [row(1, "admin_hide", hid)] }));
    const { body } = await approve();
    assert.deepEqual([body.reversalAction, body.restored, eventIn(s)], ["event_restored", true, { state: "open", visibility: "public" }]);
    assert.deepEqual(await listed(), []);
    assert.equal((await moderate("hide")).status, 200);
    assert.deepEqual([eventIn(s).visibility, await listed()], ["invite_only", []], "a new hide is another decision, which this appeal is not about");
  });

  it("not owed: the visibility came back, and the event is still cancelled by its own host", async () => {
    const s = install(world({ state: "cancelled", visibility: "invite_only", moderation: [row(1, "admin_hide", hid)] }));
    const { body } = await approve();
    assert.deepEqual([body.reversalAction, body.restored, eventIn(s)], ["event_visibility_restored_state_kept", true, { state: "cancelled", visibility: "public" }]);
    assert.deepEqual(await listed(), []);
  });
});

describe("what is decided after the approval is not what the appeal was about", () => {
  const LATER = new Date(Date.now() + 60_000).toISOString();
  const later = (s: Seed, action: string, metadata: object = {}) => { s.event_activity_log!.push({ ...row(50 + s.event_activity_log!.length, action, metadata), created_at: LATER }); };

  it("nothing was owed: neither a new hide nor the host's own cancellation or archiving puts it on the list", async () => {
    for (const [action, metadata, change] of [
      ["admin_hide", hid, { visibility: "invite_only" }], ["admin_remove", { ...hid, from_state: "completed", to_state: "archived" }, { visibility: "invite_only", state: "archived" }],
      ["cancelled", {}, { state: "cancelled" }], ["archived", {}, { state: "archived" }],
    ] as const) {
      const s = install(world({ state: "completed", visibility: "public" }));
      assert.equal((await approve()).body.reversalAction, "event_not_withheld");
      later(s, action, metadata);
      Object.assign(s.events![0]!, change);
      assert.deepEqual(await listed(), [], action);
    }
  });

  it("it was owed: a new hide does not settle it, whatever it found, and a restore does", async () => {
    for (const scene of [OWED["a hide that never recorded what it found"]!, OWED["a hidden event that nothing on record explains"]!]) {
      const s = install(world({ ...scene, moderation: [...(scene.moderation ?? [])] }));
      assert.equal((await approve()).body.restored, false);
      later(s, "admin_hide", { from_visibility: "invite_only", to_visibility: "invite_only" });
      assert.deepEqual(await listed(), [APPEAL]);
      later(s, "admin_restore", shown);
      assert.deepEqual(await listed(), []);
    }
  });
});

it("an owed event leaves the list when a moderator restores it, and not before", async () => {
  const s = install(world({ state: "open", visibility: "invite_only" }));
  await approve();
  assert.deepEqual(await listed(), [APPEAL]);
  assert.equal((await moderate("feature")).status, 200);
  assert.deepEqual(await listed(), [APPEAL], "any other decision restores nothing");
  assert.equal((await moderate("restore")).status, 200);
  assert.equal(s.event_activity_log!.at(-1)!.action, "admin_restore");
  assert.deepEqual(await listed(), []);
});

it("each event is judged by its own record, and an appeal that is not approved owes nothing yet", async () => {
  const s = world({ state: "open", visibility: "invite_only", moderation: [row(1, "admin_hide"), row(2, "admin_hide", {}, OTHER), row(3, "admin_restore", { ...shown, appeal_id: APPEAL_2 }, OTHER)] });
  s.events!.push(event(OTHER, { state: "open", visibility: "invite_only" }));
  s.appeals = [appealOf({ state: "approved" }), appealOf({ id: APPEAL_2, target_id: OTHER, state: "approved" })];
  install(s);
  assert.deepEqual(await listed(), [APPEAL]);
  s.appeals![0]!.state = "under_review";
  assert.deepEqual(await listed(), []);
});

it("an approval that was not stored the first time says the second time what this appeal did", async () => {
  for (const [state, action] of [["open", "event_restored"], ["cancelled", "event_visibility_restored_state_kept"]] as const) {
    const s = install(world({ state, visibility: "invite_only", moderation: [row(1, "admin_hide", hid)] }), { strict: { writeError: { table: "appeals", error: FAIL } } });
    assert.equal((await approve()).status, 500);
    assert.deepEqual([s.appeals![0]!.state, eventIn(s).visibility], ["under_review", "public"], "the event is back, the appeal is not closed");
    install(s); // the database takes it now
    const { status, body } = await approve();
    assert.deepEqual([status, body.state, body.reversalAction, body.restored], [200, "approved", action, true], JSON.stringify(body));
    assert.doesNotMatch(String(s.notifications![0]!.body), /by hand|nothing to restore/);
    assert.equal(s.event_activity_log!.length, 2, "and nothing is restored twice");
  }
});

describe("a read that fails", () => {
  for (const table of ["events", "event_activity_log"]) {
    it(`of ${table} is an error for the whole list, never a shorter one`, async () => {
      const s = world({ state: "open", visibility: "invite_only", moderation: [row(1, "admin_hide")] });
      s.appeals = [appealOf({ state: "approved" })];
      install(s, { overrides: { [table]: (calls) => (isListRead(calls) ? { data: null, error: FAIL } : null) } });
      const { status, body } = await pending();
      assert.deepEqual([status, body.error, "pending" in body], [500, "db_error", false]);
    });
  }

  it("holds the appeal under review: nobody is told that nothing had to be restored", async () => {
    const s = install(world({ state: "completed", visibility: "public" }), { overrides: { event_activity_log: (calls) => (isListRead(calls) ? { data: null, error: FAIL } : null) } });
    const { status, body } = await approve();
    assert.deepEqual([status, body.error, s.appeals![0]!.state, s.notifications!.length], [422, "reversal_failed", "under_review", 0]);
    assert.match(body.message, /moderation of the events \(event_activity_log\) could not be read: simulated failure/);
  });
});

describe("classifyEventRestoration", () => {
  const judge = (event: Scene | null, ...activity: EventActivityRow[]) => classifyEventRestoration({ event, activity }, APPEAL);
  it("an event that no longer exists stays listed, and says so: the promise cannot be kept, and somebody has to know", () => {
    const verdict = judge(null);
    assert.equal(verdict.owed && verdict.reason, "the event no longer exists, so it cannot be restored");
  });
  it("a hide holds the event although its visibility reads otherwise, as it does for the host; a cancel holds only an event that is still cancelled", () => {
    const open: Scene = { state: "open", visibility: "public" };
    assert.equal(judge(open, { action: "admin_hide" }).owed, true);
    assert.equal(judge(open, { action: "admin_cancel" }).owed, false);
  });
  it("the restore of another appeal releases the event, and is not taken for this one's", () => {
    assert.deepEqual(judge({ state: "open", visibility: "public" }, { action: "admin_restore", metadata: { appeal_id: APPEAL_2 } }), { owed: false, by: "nobody_holds_it" });
  });
});

it("the newest moderation is the latest one, not the one with the highest id", async () => {
  const s = world({ state: "open", visibility: "invite_only", moderation: [{ ...row(9, "admin_restore", shown), created_at: at(101) }, { ...row(1, "admin_hide"), created_at: at(102) }] });
  s.appeals = [appealOf({ state: "approved" })];
  install(s);
  assert.deepEqual(await listed(), [APPEAL]);
});
