import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { selectReturnVisits, summarizeReturnVisitShadow, type ReturnVisitCandidate, type ReturnVisitContext } from "../lib/returnVisitSelector.js";
import { inspectSavedEventReturnVisits, observeSavedEventReturnVisits, readShadowInterruptionCount, shadowAvailableNow, MAX_RETURN_VISIT_SHADOW_INFLIGHT } from "../compass/CompassReturnVisitShadow.js";

const NOW = Date.parse("2027-01-02T03:00:00Z");
const candidate = (patch: Partial<ReturnVisitCandidate> = {}): ReturnVisitCandidate => ({
  id: "event-a", intentKey: "review-event-a", category: "events", relation: "saved", evidence: "host_listing", recordReadAtMs: NOW,
  validFromMs: NOW, expiresAtMs: NOW + 5 * 60_000, deadlineMs: NOW + 60 * 60_000,
  eligible: true, permission: true, completed: false, alreadySeen: false, alreadyNotified: false, outcome: "review_saved_event_reminder", ...patch,
});
const context = (patch: Partial<ReturnVisitContext> = {}): ReturnVisitContext => ({ enabled: true, nowMs: NOW, available: true, consent: true, deliveredInWindow: 0, budgetPerWindow: 3, ...patch });
const reason = (item: Partial<ReturnVisitCandidate> = {}, ctx: Partial<ReturnVisitContext> = {}) => selectReturnVisits([candidate(item)], context(ctx)).rejected[0]?.reason;

describe("return-visit shortlist eligibility", () => {
  it("does not inspect candidates when disabled", () => {
    const list = new Proxy([] as ReturnVisitCandidate[], { get() { throw new Error("must not inspect"); } });
    assert.deepEqual(selectReturnVisits(list, context({ enabled: false })).selected, []);
  });
  it("uses the existing Attention Engine without authorizing a send", () => {
    const result = selectReturnVisits([candidate()], context());
    assert.equal(result.mode, "shadow");
    assert.equal(result.selected[0]?.attention.route, "NOTIFY");
    assert.equal(result.selected[0]?.evidence, "host_listing");
    assert.ok(result.selected[0]?.reasonCodes.includes("source_deadline"));
  });
  it("fails closed for missing consent, availability, eligibility and permission", () => {
    assert.equal(reason({}, { consent: null }), "consent_unknown_or_off");
    assert.equal(reason({}, { consent: false }), "consent_unknown_or_off");
    assert.equal(reason({}, { available: null }), "unavailable");
    assert.equal(reason({}, { available: false }), "unavailable");
    assert.equal(reason({ eligible: null }), "eligibility_unknown_or_denied");
    assert.equal(reason({ permission: null }), "permission_unknown_or_off");
  });
  it("rejects completed, viewed, previously notified and unknown history", () => {
    assert.equal(reason({ completed: true }), "completed");
    assert.equal(reason({ completed: null }), "completion_unknown");
    assert.equal(reason({ alreadySeen: true }), "already_seen");
    assert.equal(reason({ alreadySeen: null }), "seen_unknown");
    assert.equal(reason({ alreadyNotified: true }), "already_notified");
    assert.equal(reason({ alreadyNotified: null }), "notification_history_unknown");
  });
  it("rejects unsupported, stale and future source reads", () => {
    assert.equal(reason({ evidence: null }), "evidence_missing");
    assert.equal(reason({ recordReadAtMs: NOW - 300_001 }), "source_read_stale");
    assert.equal(reason({ recordReadAtMs: NOW + 1 }), "source_read_stale");
  });
  it("enforces the actual validity window and deadline", () => {
    assert.equal(reason({ validFromMs: NOW + 1 }), "not_yet_valid");
    assert.equal(reason({ expiresAtMs: NOW, validFromMs: NOW - 1 }), "expired");
    assert.equal(reason({ deadlineMs: NOW - 1 }), "invalid_candidate");
    assert.equal(reason({ deadlineMs: NaN }), "invalid_candidate");
    assert.equal(reason({ deadlineMs: 1e30 }), "invalid_candidate");
    assert.equal(reason({}, { nowMs: 1e30 }), "invalid_context");
    assert.equal(reason({ validFromMs: NOW - 100, expiresAtMs: NOW + 1 }), "attention_not_surfaceable");
  });
  it("honors the observed attention budget without claiming to reserve it", () => {
    const result = selectReturnVisits([candidate()], context({ deliveredInWindow: 3 }));
    assert.equal(result.selected[0]?.attention.route, "WALL");
    assert.equal(reason({}, { deliveredInWindow: null }), "invalid_context");
    assert.equal(reason({}, { deliveredInWindow: NaN }), "invalid_context");
  });
  it("bounds choices, deduplicates intents and limits each category", () => {
    const data = [
      candidate({ id: "a", intentKey: "shared", category: "events" }),
      candidate({ id: "b", intentKey: "shared", category: "plans" }),
      candidate({ id: "c", intentKey: "other", category: "events" }),
      candidate({ id: "d", intentKey: "d", category: "plans" }),
      candidate({ id: "e", intentKey: "e", category: "places" }),
      candidate({ id: "f", intentKey: "f", category: "circles" }),
    ];
    const result = selectReturnVisits(data, context({ maxSelected: 99 }));
    assert.deepEqual(result.selected.map((s) => s.id), ["a", "d", "e"]);
    assert.deepEqual(result.rejected.map((r) => r.reason), ["duplicate_intent", "category_limit", "selection_limit"]);
  });
  it("does not mutate inputs and makes tie-breaking independent of input order", () => {
    const a = Object.freeze(candidate({ id: "a" }));
    const z = Object.freeze(candidate({ id: "z", intentKey: "z" }));
    assert.deepEqual(selectReturnVisits(Object.freeze([a, z]), context()).selected, selectReturnVisits(Object.freeze([z, a]), context()).selected);
  });
  it("rejects all conflicting duplicate candidate IDs independent of order", () => {
    const a = candidate({ id: "same", intentKey: "one", category: "events" });
    const b = candidate({ id: "same", intentKey: "two", category: "plans" });
    for (const list of [[a, b], [b, a]]) {
      const result = selectReturnVisits(list, context());
      assert.equal(result.selected.length, 0);
      assert.deepEqual(result.rejected.map((r) => r.reason), ["duplicate_candidate_id", "duplicate_candidate_id"]);
    }
  });
  it("exports aggregate diagnostics without identifiers or source copy", () => {
    const summary = summarizeReturnVisitShadow(selectReturnVisits([candidate({ id: "PRIVATE_ID", intentKey: "PRIVATE_INTENT" })], context()));
    assert.equal(summary.selectedCount, 1);
    assert.doesNotMatch(JSON.stringify(summary), /PRIVATE/);
    assert.deepEqual(Object.keys(summary).sort(), ["mode", "policyVersion", "proposedNotifyCount", "proposedWallCount", "rejectionCounts", "selectedCount"]);
  });
});

describe("shadow local quiet hours", () => {
  const prefs = { push_enabled: true, quiet_hours_enabled: true, quiet_start: "22:00", quiet_end: "08:00", timezone: "Asia/Ho_Chi_Minh" };
  it("uses the person's timezone and overnight boundaries", () => {
    assert.equal(shadowAvailableNow(prefs, Date.parse("2027-01-02T15:00:00Z")), false);
    assert.equal(shadowAvailableNow(prefs, Date.parse("2027-01-02T00:59:59Z")), false);
    assert.equal(shadowAvailableNow(prefs, Date.parse("2027-01-02T01:00:00Z")), true);
  });
  it("handles daylight-saving repeated local hours", () => {
    const p = { ...prefs, timezone: "America/New_York", quiet_start: "01:00", quiet_end: "03:00" };
    assert.equal(shadowAvailableNow(p, Date.parse("2026-11-01T05:30:00Z")), false);
    assert.equal(shadowAvailableNow(p, Date.parse("2026-11-01T06:30:00Z")), false);
  });
  it("never treats missing timezone or malformed quiet hours as permission", () => {
    assert.equal(shadowAvailableNow({ ...prefs, timezone: null }, NOW), null);
    assert.equal(shadowAvailableNow({ ...prefs, timezone: "not/a-zone" }, NOW), null);
    assert.equal(shadowAvailableNow({ ...prefs, quiet_start: "99:00" }, NOW), null);
    assert.equal(shadowAvailableNow({ ...prefs, quiet_start: "08:00" }, NOW), null);
    assert.equal(shadowAvailableNow({ ...prefs, quiet_hours_enabled: false }, NOW), true);
  });
});

const USER = "11111111-1111-4111-8111-111111111111";
const HOST = "22222222-2222-4222-8222-222222222222";
const EVENT = "33333333-3333-4333-8333-333333333333";
const NUDGE = { type: "saved_event_starting", dedupeKey: `event_start:${EVENT}` };
function dbFixture(patches: Record<string, unknown> = {}) {
  const values: Record<string, unknown> = {
    notification_preferences: { push_enabled: true, quiet_hours_enabled: false },
    notification_category_preferences: { push_enabled: true },
    compass_sense_settings: { presence_level: "aware", categories: { events: true } },
    event_saves: [{ event_id: EVENT }],
    events: [{ id: EVENT, host_id: HOST, starts_at: new Date(NOW + 60 * 60_000).toISOString(), state: "open", visibility: "public" }],
    notifications: [], ...patches,
  };
  const reads: string[] = [];
  const db = { from(table: string) {
    reads.push(table);
    const value = values[table];
    const result = value instanceof Error ? { data: null, error: value } : value && typeof value === "object" && "__result" in value ? (value as any).__result : { data: value, error: null, count: Array.isArray(value) ? value.length : null };
    const query: any = { then: (resolve: any, reject: any) => Promise.resolve(result).then(resolve, reject) };
    for (const method of ["select", "eq", "in", "gte", "lt", "maybeSingle"]) query[method] = () => query;
    return query;
  } };
  return { db, reads };
}
const deps = (patch: Record<string, any> = {}) => ({ flagEnabled: async () => true, readNowMs: () => NOW, hostAllowed: async () => true, deliveredInWindow: async () => 0, ...patch });

describe("saved-event shadow adapter", () => {
  it("bounds the interruption proxy before the original run cutoff", async () => {
    const operations: unknown[][] = [];
    const query: any = { then: (resolve: any) => Promise.resolve({ count: 2, error: null }).then(resolve) };
    for (const method of ["select", "eq", "gte", "lt"]) query[method] = (...args: unknown[]) => { operations.push([method, ...args]); return query; };
    const db = { from: (table: string) => { operations.push(["from", table]); return query; } };
    assert.equal(await readShadowInterruptionCount(db, USER, NOW), 2);
    assert.ok(operations.some((operation) => JSON.stringify(operation) === JSON.stringify(["gte", "created_at", new Date(NOW - 60 * 60_000).toISOString()])));
    assert.ok(operations.some((operation) => JSON.stringify(operation) === JSON.stringify(["lt", "created_at", new Date(NOW).toISOString()])));
    assert.ok(operations.some((operation) => JSON.stringify(operation) === JSON.stringify(["eq", "user_id", USER])));
  });
  it("returns immediately and coalesces repeated observation while a dependency is pending", async () => {
    let finish!: (value: boolean) => void;
    let calls = 0;
    const pending = new Promise<boolean>((resolve) => { finish = resolve; });
    const dependencies = deps({ flagEnabled: () => { calls += 1; return pending; } });
    const result = observeSavedEventReturnVisits(dbFixture().db, USER, [NUDGE], NOW, dependencies, () => { throw new Error("must not report"); });
    observeSavedEventReturnVisits(dbFixture().db, USER, [NUDGE], NOW, dependencies, () => { throw new Error("must not report"); });
    assert.equal(result, undefined);
    assert.equal(calls, 1);
    finish(false);
    await pending;
    await new Promise<void>((resolve) => setImmediate(resolve));
  });
  it("ages the source read while authorization work is in flight", async () => {
    let clockReads = 0;
    const summary = await inspectSavedEventReturnVisits(dbFixture().db, USER, [NUDGE], NOW, deps({ readNowMs: () => clockReads++ < 2 ? NOW : NOW + 300_001 }));
    assert.equal(summary?.selectedCount, 0);
    assert.equal(summary?.rejectionCounts.source_read_stale, 1);
  });
  it("bounds outstanding shadow jobs across users", async () => {
    let finish!: (value: boolean) => void;
    let calls = 0;
    const pending = new Promise<boolean>((resolve) => { finish = resolve; });
    const dependencies = deps({ flagEnabled: () => { calls += 1; return pending; } });
    for (let index = 0; index < MAX_RETURN_VISIT_SHADOW_INFLIGHT + 5; index += 1) {
      const user = `11111111-1111-4111-8111-${String(index).padStart(12, "0")}`;
      observeSavedEventReturnVisits(dbFixture().db, user, [NUDGE], NOW, dependencies, () => {});
    }
    assert.equal(calls, MAX_RETURN_VISIT_SHADOW_INFLIGHT);
    finish(false);
    await pending;
    await new Promise<void>((resolve) => setImmediate(resolve));
  });
  it("performs zero source reads when the flag is off or throws", async () => {
    const { db, reads } = dbFixture();
    assert.equal(await inspectSavedEventReturnVisits(db, USER, [NUDGE], NOW, deps({ flagEnabled: async () => false })), null);
    assert.equal(await inspectSavedEventReturnVisits(db, USER, [NUDGE], NOW, deps({ flagEnabled: async () => { throw new Error("offline"); } })), null);
    assert.deepEqual(reads, []);
  });
  it("uses only current public/open saved event evidence and returns counts", async () => {
    const { db } = dbFixture();
    const summary = await inspectSavedEventReturnVisits(db, USER, [NUDGE], NOW, deps());
    assert.equal(summary?.selectedCount, 1);
    assert.doesNotMatch(JSON.stringify(summary), new RegExp([USER, HOST, EVENT].join("|")));
  });
  it("rejects a revoked save, private/cancelled event, blocked host and unknown authorization", async () => {
    for (const patch of [
      { event_saves: [] },
      { events: [{ id: EVENT, host_id: HOST, starts_at: new Date(NOW + 60 * 60_000).toISOString(), state: "open", visibility: "private" }] },
      { events: [{ id: EVENT, host_id: HOST, starts_at: new Date(NOW + 60 * 60_000).toISOString(), state: "cancelled", visibility: "public" }] },
    ]) assert.equal((await inspectSavedEventReturnVisits(dbFixture(patch).db, USER, [NUDGE], NOW, deps()))?.selectedCount, 0);
    for (const allowed of [false, null]) assert.equal((await inspectSavedEventReturnVisits(dbFixture().db, USER, [NUDGE], NOW, deps({ hostAllowed: async () => allowed })))?.selectedCount, 0);
  });
  it("does not infer consent from absent preferences or disabled categories", async () => {
    for (const patch of [
      { notification_preferences: null },
      { notification_category_preferences: null },
      { compass_sense_settings: { presence_level: "passive", categories: { events: true } } },
      { compass_sense_settings: { presence_level: "active", categories: { events: false } } },
    ]) assert.equal((await inspectSavedEventReturnVisits(dbFixture(patch).db, USER, [NUDGE], NOW, deps()))?.selectedCount, 0);
  });
  it("performs no personal source, host or count reads after denied consent", async () => {
    const fixture = dbFixture({ notification_preferences: { push_enabled: false, quiet_hours_enabled: false } });
    const summary = await inspectSavedEventReturnVisits(fixture.db, USER, [NUDGE], NOW, deps({ hostAllowed: () => { throw new Error("no host read"); }, deliveredInWindow: () => { throw new Error("no count read"); } }));
    assert.equal(summary?.selectedCount, 0);
    assert.deepEqual(fixture.reads.sort(), ["compass_sense_settings", "notification_category_preferences", "notification_preferences"]);
  });
  it("withholds the observation when a source fails or history is incomplete", async () => {
    assert.equal(await inspectSavedEventReturnVisits(dbFixture({ events: new Error("unavailable") }).db, USER, [NUDGE], NOW, deps()), null);
    assert.equal(await inspectSavedEventReturnVisits(dbFixture({ notifications: { __result: { data: [], count: 10, error: null } } }).db, USER, [NUDGE], NOW, deps()), null);
  });
  it("suppresses a previous notification even without proof that it was viewed", async () => {
    const summary = await inspectSavedEventReturnVisits(dbFixture({ notifications: [{ source_id: NUDGE.dedupeKey, read_at: null }] }).db, USER, [NUDGE], NOW, deps());
    assert.equal(summary?.selectedCount, 0);
    assert.equal(summary?.rejectionCounts.already_notified, 1);
  });
  it("rejects a future eligibility window and expired real deadline", async () => {
    for (const offset of [3 * 60 * 60_000, -1]) {
      const { db } = dbFixture({ events: [{ id: EVENT, host_id: HOST, starts_at: new Date(NOW + offset).toISOString(), state: "open", visibility: "public" }] });
      assert.equal((await inspectSavedEventReturnVisits(db, USER, [NUDGE], NOW, deps()))?.selectedCount, 0);
    }
  });
});
