/**
 * Sensing §12 through the REAL routes — POST /api/telegraph/threads/:id/
 * live-references and GET /api/telegraph/live-references/:messageId behind
 * `telegraph_live_references_enabled` (migration 2802, seeded FALSE), over
 * the fake PostgREST double the Map gateway suites use.
 *
 * OFF is the load-bearing case: with the flag absent or false both routes
 * answer feature_disabled and read nothing. ON: a non-member is refused
 * before anything is read; a share writes ONE card whose body is the
 * reference and whose human line carries no value; nothing to point at is a
 * named refusal and no card; a shared reference resolves against the current
 * state with changedSinceShare true / false, and NULL when live intelligence
 * is not servable; a card in a thread the viewer is not in reads as absent.
 *
 * fakeMapDb refuses writes by design; the POST cases wrap its client so the
 * `messages` table records the insert and answers RETURNING like PostgREST.
 */
import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import telegraphLiveReferencesRouter from "../routes/telegraphLiveReferences.js";
import { _clearPromotedScopeCache } from "../lib/liveClaimRead.js";
import { _setTestClient } from "../lib/http.js";
import { LIVE_REFERENCE_MSG_SUBTYPE, LIVE_REFERENCE_MSG_TYPE, parseLiveReference, type LiveReference } from "../lib/liveReference.js";
import { startRouterApp, type FakeState, type ProjectionApp } from "./helpers/fakeMapDb.js";

const VIEWER = "77777777-aaaa-4aaa-8aaa-777777777777";
const STRANGER = "66666666-aaaa-4aaa-8aaa-666666666666";
const TOKEN = "live-ref-token";
const THREAD = "55555555-dddd-4ddd-8ddd-555555555555";
const OTHER_THREAD = "44444444-dddd-4ddd-8ddd-444444444444";
const PLACE_ID = "88888888-bbbb-4bbb-8bbb-888888888888";
const MESSAGE_ID = "33333333-eeee-4eee-8eee-333333333333";
const NOW = Date.now();
const iso = (offsetMinutes: number) => new Date(NOW + offsetMinutes * 60_000).toISOString();

const LIVE_GATES_OPEN = [
  { flag: "intel_live_label_crowd", enabled: true },
  { flag: "intel_claim_projection_crowd", enabled: true },
  { flag: "intel_capture_quick_signal", enabled: true },
  { flag: "intel_limited_live", enabled: true },
];
const ON = { flag: "telegraph_live_references_enabled", enabled: true };
/** The receipt of 4324, which keeps members from reading a reference body directly. */
const PROTECTED = {
  filename: "4324_telegraph_live_reference_visibility.sql",
  checksum: createHash("sha256").update(readFileSync(new URL("../migrations/4324_telegraph_live_reference_visibility.sql", import.meta.url))).digest("hex"),
};
const OFF = { flag: "telegraph_live_references_enabled", enabled: false };

function snapshot(over: Record<string, unknown> = {}) {
  return {
    id: `snap-${Math.random().toString(36).slice(2, 8)}`,
    subject_id: PLACE_ID,
    zone_id: null,
    claim_type: "crowd.level",
    value: { level: "packed" },
    confidence: 0.85,
    source_count: 30,
    observed_at: iso(-3),
    expires_at: iso(27),
    privacy_eligible: true,
    conflict_state: "none",
    source_class: "firsthand_unverified",
    computed_at: iso(-3),
    ...over,
  };
}

function world(flags: { flag: string; enabled: boolean }[] = [], over: FakeState = {}): FakeState {
  return {
    feature_flags: [...LIVE_GATES_OPEN, ...flags],
    places: [{ id: PLACE_ID, name: "Han Market", status: "active", moderation_status: "visible", merged_into_place_id: null }],
    intel_live_promoted_scopes: [{ scope_key: "|crowd.level" }, { scope_key: "|crowd.trajectory" }, { scope_key: "|vibe.state" }, { scope_key: "|queue.wait" }],
    intel_state_snapshots: [snapshot({ id: "snap-crowd" })],
    intel_state_snapshot_versions: [
      { id: "ver-old", subject_id: PLACE_ID, zone_id: "", claim_type: "crowd.level", value: { level: "busy" }, privacy_eligible: true, observed_at: iso(-41), generated_at: iso(-40) },
      { id: "ver-now", subject_id: PLACE_ID, zone_id: "", claim_type: "crowd.level", value: { level: "packed" }, privacy_eligible: true, observed_at: iso(-4), generated_at: iso(-3) },
    ],
    message_thread_members: [{ thread_id: THREAD, user_id: VIEWER, left_at: null }],
    messages: [],
    schema_migration_ledger: [PROTECTED],
    ...over,
  };
}

/** A stored card, as the route would have written it. */
function storedCard(reference: LiveReference, over: Record<string, unknown> = {}) {
  return {
    id: MESSAGE_ID,
    thread_id: THREAD,
    sender_id: VIEWER,
    body: JSON.stringify(reference),
    msg_type: LIVE_REFERENCE_MSG_TYPE,
    subtype: LIVE_REFERENCE_MSG_SUBTYPE,
    created_at: iso(-10),
    deleted_at: null,
    ...over,
  };
}

function sharedReference(over: Partial<LiveReference> = {}): LiveReference {
  return {
    type: "live_reference",
    schemaVersion: 1,
    kind: "experience_state",
    subject: { type: "place", id: PLACE_ID, name: "Han Market" },
    claims: [
      {
        claimType: "crowd.level",
        snapshotId: "snap-crowd",
        versionId: "ver-now",
        value: "packed",
        observedAt: iso(-12),
        validUntil: iso(18),
        state: "live",
        band: "live",
        sourceClass: "firsthand_unverified",
        conflictState: "none",
      },
    ],
    moment: null,
    truth: { truthClass: "corroborated", confidence: "live", freshness: "live", coverage: "many", provenance: ["sensing_live_v1"] },
    sharedAt: iso(-10),
    note: null,
    text: "Live state of Han Market",
    ...over,
  };
}

interface Inserted {
  rows: Array<Record<string, unknown>>;
}

/** Wrap the fake so `messages` records inserts and answers RETURNING; every other table is the fake's. */
function writableMessages(app: ProjectionApp, inserted: Inserted, opts: { failInsert?: boolean } = {}) {
  const base = app.client;
  const wrapped = {
    ...base,
    from(table: string) {
      const q = base.from(table);
      if (table !== "messages") return q;
      return {
        ...q,
        insert(row: Record<string, unknown>) {
          return {
            select() {
              return {
                single: async () => {
                  if (opts.failInsert) return { data: null, error: { code: "42501", message: "denied" } };
                  const stored = { id: MESSAGE_ID, created_at: iso(0), ...row };
                  inserted.rows.push(stored);
                  return { data: { id: stored.id, created_at: stored.created_at }, error: null };
                },
              };
            },
          };
        },
      };
    },
  };
  _setTestClient(wrapped, true);
}

interface ShareBody {
  ok?: boolean;
  error?: string;
  refusal?: string;
  messageId?: string;
  reference?: LiveReference;
  versionsPinned?: boolean;
}
interface ResolveBody {
  ok?: boolean;
  error?: string;
  refusal?: string;
  reference?: LiveReference;
  current?: { claims: Array<{ claimType: string; value: unknown }> } | null;
  comparison?: { readable: boolean; changedSinceShare: boolean | null; refusal: string | null; claims: Array<{ claimType: string; change: string }>; momentStillCurrent: boolean | null };
}

describe("Telegraph live references — the routes", () => {
  let app: ProjectionApp | null = null;
  afterEach(async () => {
    _clearPromotedScopeCache();
    if (app) await app.close();
    app = null;
  });

  async function post(thread: string, body: unknown, token = TOKEN) {
    const r = await fetch(`${app!.baseUrl}/api/telegraph/threads/${thread}/live-references`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: r.status, body: (await r.json()) as ShareBody };
  }
  async function get(messageId: string, token = TOKEN) {
    const r = await fetch(`${app!.baseUrl}/api/telegraph/live-references/${messageId}`, { headers: { Authorization: `Bearer ${token}` } });
    assert.match(r.headers.get("cache-control") ?? "", /no-store/);
    return { status: r.status, body: (await r.json()) as ResolveBody };
  }

  it("OFF: flag absent → both routes answer feature_disabled and write nothing", async () => {
    const inserted: Inserted = { rows: [] };
    app = await startRouterApp(telegraphLiveReferencesRouter, world([]), { token: TOKEN, userId: VIEWER });
    writableMessages(app, inserted);
    const p = await post(THREAD, { subjectId: PLACE_ID, kind: "experience_state" });
    assert.equal(p.status, 404);
    assert.equal(p.body.error, "feature_disabled");
    const g = await get(MESSAGE_ID);
    assert.equal(g.status, 404);
    assert.equal(g.body.error, "feature_disabled");
    assert.equal(inserted.rows.length, 0);
  });

  it("OFF: flag false → the same", async () => {
    app = await startRouterApp(telegraphLiveReferencesRouter, world([OFF]), { token: TOKEN, userId: VIEWER });
    const p = await post(THREAD, { subjectId: PLACE_ID, kind: "experience_state" });
    assert.equal(p.body.error, "feature_disabled");
  });

  it("unauthenticated is refused before the flag is read", async () => {
    app = await startRouterApp(telegraphLiveReferencesRouter, world([ON]), { token: TOKEN, userId: VIEWER });
    const p = await post(THREAD, { subjectId: PLACE_ID, kind: "experience_state" }, "wrong");
    assert.equal(p.status, 401);
  });

  it("ON: a non-member of the thread is forbidden and nothing is written", async () => {
    const inserted: Inserted = { rows: [] };
    app = await startRouterApp(telegraphLiveReferencesRouter, world([ON]), { token: TOKEN, userId: STRANGER });
    writableMessages(app, inserted);
    const p = await post(THREAD, { subjectId: PLACE_ID, kind: "experience_state" });
    assert.equal(p.status, 403);
    assert.equal(p.body.error, "forbidden");
    assert.equal(inserted.rows.length, 0);
  });

  it("ON: a member who LEFT the thread is not a member", async () => {
    const inserted: Inserted = { rows: [] };
    app = await startRouterApp(
      telegraphLiveReferencesRouter,
      world([ON], { message_thread_members: [{ thread_id: THREAD, user_id: VIEWER, left_at: iso(-60) }] }),
      { token: TOKEN, userId: VIEWER },
    );
    writableMessages(app, inserted);
    const p = await post(THREAD, { subjectId: PLACE_ID, kind: "experience_state" });
    assert.equal(p.status, 403);
    assert.equal(inserted.rows.length, 0);
  });

  it("ON: a share writes ONE card whose body is the reference, pinned to the version, and its line carries no value", async () => {
    const inserted: Inserted = { rows: [] };
    app = await startRouterApp(telegraphLiveReferencesRouter, world([ON]), { token: TOKEN, userId: VIEWER });
    writableMessages(app, inserted);
    const p = await post(THREAD, { subjectId: PLACE_ID, kind: "experience_state", note: "meet here?" });
    assert.equal(p.status, 201, JSON.stringify(p.body));
    assert.equal(p.body.ok, true);
    assert.equal(p.body.messageId, MESSAGE_ID);
    assert.equal(p.body.versionsPinned, true);
    assert.equal(inserted.rows.length, 1);
    const row = inserted.rows[0]!;
    assert.equal(row.thread_id, THREAD);
    assert.equal(row.sender_id, VIEWER);
    assert.equal(row.msg_type, "card");
    assert.equal(row.subtype, "live_reference");
    const stored = parseLiveReference(String(row.body));
    assert.ok(stored, "the body is a reference this module can read back");
    assert.equal(stored.kind, "experience_state");
    assert.equal(stored.subject.id, PLACE_ID);
    assert.equal(stored.subject.name, "Han Market");
    assert.equal(stored.claims.length, 1);
    assert.equal(stored.claims[0]!.snapshotId, "snap-crowd");
    assert.equal(stored.claims[0]!.versionId, "ver-now");
    assert.equal(stored.claims[0]!.value, "packed");
    assert.equal(stored.note, "meet here?");
    assert.equal(stored.text, "Live state of Han Market");
    assert.equal(stored.text.includes("packed"), false);
    assert.deepEqual(p.body.reference, stored);
  });

  for (const [name, over] of [
    ["the 4324 receipt is missing", { schema_migration_ledger: [{ filename: "4323_roam_coordinator_expiry.sql", checksum: PROTECTED.checksum }] }],
    ["4324 was applied with other contents", { schema_migration_ledger: [{ ...PROTECTED, checksum: "0".repeat(64) }] }],
    ["the ledger cannot be read", { schema_migration_ledger: { rows: [PROTECTED], error: { message: "permission denied" } } }],
  ] as const) {
    it(`ON: ${name} → the share is refused and no card is written (D11-1)`, async () => {
      const inserted: Inserted = { rows: [] };
      app = await startRouterApp(telegraphLiveReferencesRouter, world([ON], over as unknown as FakeState), { token: TOKEN, userId: VIEWER });
      writableMessages(app, inserted);
      const p = await post(THREAD, { subjectId: PLACE_ID, kind: "experience_state" });
      assert.deepEqual([p.status, p.body.error, inserted.rows.length], [503, "degraded_unavailable", 0]);
    });
  }

  it("ON: the card carries nothing person-shaped and no count — S89, no longer vacuous", async () => {
    const inserted: Inserted = { rows: [] };
    app = await startRouterApp(telegraphLiveReferencesRouter, world([ON]), { token: TOKEN, userId: VIEWER });
    writableMessages(app, inserted);
    const p = await post(THREAD, { subjectId: PLACE_ID, kind: "experience_state" });
    assert.equal(p.status, 201);
    const body = String(inserted.rows[0]!.body);
    for (const forbidden of ["distinct_actors", "distinctActors", "source_count", "sourceCount", "sourceCountBucket", "contributor", "actor", "device", "user_id", "userId", "count"]) {
      assert.equal(body.includes(`"${forbidden}"`), false, `body must not carry ${forbidden}`);
    }
    assert.equal(body.includes(VIEWER), false, "the sender is the row's sender_id, never inside the reference");
  });

  it("ON: nothing to point at is a named refusal, and no card", async () => {
    const inserted: Inserted = { rows: [] };
    app = await startRouterApp(telegraphLiveReferencesRouter, world([ON]), { token: TOKEN, userId: VIEWER });
    writableMessages(app, inserted);
    const p = await post(THREAD, { subjectId: PLACE_ID, kind: "safety_notice" });
    assert.equal(p.status, 200);
    assert.equal(p.body.ok, false);
    assert.equal(p.body.refusal, "nothing_to_reference");
    assert.equal(inserted.rows.length, 0);
  });

  it("ON: a world_moment share carries the transition the record evidences", async () => {
    const inserted: Inserted = { rows: [] };
    app = await startRouterApp(telegraphLiveReferencesRouter, world([ON]), { token: TOKEN, userId: VIEWER });
    writableMessages(app, inserted);
    const p = await post(THREAD, { subjectId: PLACE_ID, kind: "world_moment" });
    assert.equal(p.status, 201, JSON.stringify(p.body));
    assert.deepEqual(p.body.reference?.moment && { kind: p.body.reference.moment.kind, from: p.body.reference.moment.from, to: p.body.reference.moment.to }, {
      kind: "crowd_shift",
      from: "busy",
      to: "packed",
    });
    assert.equal(p.body.reference?.text, "Live moment of Han Market");
  });

  it("ON: a world_moment with no change on record is nothing_to_reference", async () => {
    const inserted: Inserted = { rows: [] };
    app = await startRouterApp(telegraphLiveReferencesRouter, world([ON], { intel_state_snapshot_versions: [] }), { token: TOKEN, userId: VIEWER });
    writableMessages(app, inserted);
    const p = await post(THREAD, { subjectId: PLACE_ID, kind: "world_moment" });
    assert.equal(p.body.refusal, "nothing_to_reference");
    assert.equal(inserted.rows.length, 0);
  });

  it("ON: live intelligence not servable → a refusal, not a card of stale prose", async () => {
    const inserted: Inserted = { rows: [] };
    const closed = world([ON]);
    closed.feature_flags = [ON, { flag: "intel_live_label_crowd", enabled: false }];
    app = await startRouterApp(telegraphLiveReferencesRouter, closed, { token: TOKEN, userId: VIEWER });
    writableMessages(app, inserted);
    const p = await post(THREAD, { subjectId: PLACE_ID, kind: "experience_state" });
    assert.equal(p.status, 200);
    assert.equal(p.body.refusal, "live_intelligence_unavailable");
    assert.equal(inserted.rows.length, 0);
  });

  it("ON: an unknown or inactive place is not_found; a bad kind is invalid_payload", async () => {
    app = await startRouterApp(telegraphLiveReferencesRouter, world([ON], { places: [{ id: PLACE_ID, name: "Han Market", status: "archived", moderation_status: "visible", merged_into_place_id: null }] }), {
      token: TOKEN,
      userId: VIEWER,
    });
    const p = await post(THREAD, { subjectId: PLACE_ID, kind: "experience_state" });
    assert.equal(p.status, 404);
    const q = await post(THREAD, { subjectId: PLACE_ID, kind: "opportunity" });
    assert.equal(q.status, 400);
    assert.equal(q.body.error, "invalid_payload");
  });

  it("ON: a refused write is db_error, never a success with no card", async () => {
    const inserted: Inserted = { rows: [] };
    app = await startRouterApp(telegraphLiveReferencesRouter, world([ON]), { token: TOKEN, userId: VIEWER });
    writableMessages(app, inserted, { failInsert: true });
    const p = await post(THREAD, { subjectId: PLACE_ID, kind: "experience_state" });
    assert.equal(p.status, 500);
    assert.equal(p.body.error, "db_error");
  });

  for (const [flag, outside, inside] of [
    ["telegraph_history_bound_enabled", { visible_from_at: iso(-9) }, { visible_from_at: iso(-10) }],
    ["telegraph_sequence_state_enabled", { visible_from_sequence: 13 }, { visible_from_sequence: 12 }],
    ["telegraph_sequence_state_enabled", { visible_until_sequence: 11 }, { visible_until_sequence: 12 }],
  ] as const) {
    it("uses the thread history window for "+Object.keys(outside)[0]+" on every read", async () => {
      const member = { thread_id: THREAD, user_id: VIEWER, left_at: null as string | null, ...inside };
      const row = storedCard(sharedReference(), { sender_id: STRANGER, sequence: 12 });
      const state = world([ON, { flag, enabled: true }], { messages: [row], message_thread_members: [member] });
      app = await startRouterApp(telegraphLiveReferencesRouter, state, { token: TOKEN, userId: VIEWER });
      assert.equal((await get(MESSAGE_ID)).status, 200);
      member.left_at = iso(-2);
      assert.equal((await get(MESSAGE_ID)).status, 404);
      Object.assign(member, outside, { left_at: null });
      const restricted = await get(MESSAGE_ID);
      assert.equal(restricted.status, 404);
      assert.deepEqual(restricted.body, (await get(OTHER_THREAD)).body);
      row.sender_id = VIEWER;
      assert.equal((await get(MESSAGE_ID)).status, 200, "same own-message rule as the thread");
    });
  }

  for (const change of ["membership", "moderation", "deletion", "replacement"] as const) {
    it("rechecks "+change+" after waiting for live claims", async () => {
      const row = storedCard(sharedReference());
      const member = { thread_id: THREAD, user_id: VIEWER, left_at: null as string | null };
      const place = { id: PLACE_ID, name: "Han Market", status: "active", moderation_status: "visible", merged_into_place_id: null };
      const state = world([ON], { places:[place], messages: [row], message_thread_members: [member] });
      const snapshots = state.intel_state_snapshots;
      let interrupted = false;
      Object.defineProperty(state, "intel_state_snapshots", { get() {
        interrupted = true;
        if (change === "membership") member.left_at = iso(0);
        if (change === "moderation") place.moderation_status = "withheld";
        if (change === "deletion") Object.assign(row, {deleted_at:iso(0)});
        if (change === "replacement") row.body = JSON.stringify(sharedReference({ note: "changed" }));
        return snapshots;
      }});
      app = await startRouterApp(telegraphLiveReferencesRouter, state, { token: TOKEN, userId: VIEWER });
      const denied = await get(MESSAGE_ID);
      assert.ok(interrupted);
      assert.equal(denied.status, 404);
      assert.doesNotMatch(JSON.stringify(denied.body), /Han Market|packed|changed/);
    });
  }

  for (const change of ["membership", "moderation"] as const) {
    it("does not create a live card after "+change+" changed during resolution", async () => {
      const member = { thread_id: THREAD, user_id: VIEWER, left_at: null as string | null };
      const place = { id: PLACE_ID, name: "Han Market", status: "active", moderation_status: "visible", merged_into_place_id: null };
      const state = world([ON], { places:[place], message_thread_members:[member] });
      const versions = state.intel_state_snapshot_versions;
      let interrupted = false;
      Object.defineProperty(state,"intel_state_snapshot_versions",{get(){
        interrupted=true;
        if(change==="membership") member.left_at=iso(0);
        else place.moderation_status="withheld";
        return versions;
      }});
      app = await startRouterApp(telegraphLiveReferencesRouter, state, { token: TOKEN, userId: VIEWER });
      const inserted: Inserted = { rows: [] };
      writableMessages(app, inserted);
      const result = await post(THREAD,{subjectId:PLACE_ID,kind:"experience_state"});
      assert.ok(interrupted);
      assert.equal(inserted.rows.length,0);
      assert.equal(result.status,change==="membership"?403:404);
    });
  }

  it("GET: an unchanged state resolves with changedSinceShare false and the current claims", async () => {
    app = await startRouterApp(telegraphLiveReferencesRouter, world([ON], { messages: [storedCard(sharedReference())] }), { token: TOKEN, userId: VIEWER });
    const g = await get(MESSAGE_ID);
    assert.equal(g.status, 200, JSON.stringify(g.body));
    assert.equal(g.body.ok, true);
    assert.equal(g.body.reference?.subject.id, PLACE_ID);
    assert.equal(g.body.comparison?.readable, true);
    assert.equal(g.body.comparison?.changedSinceShare, false);
    assert.equal(g.body.comparison?.claims[0]?.change, "reaffirmed");
    assert.equal(g.body.current?.claims[0]?.claimType, "crowd.level");
  });

  it("withheld places cannot be shared or read through a previously stored live reference", async () => {
    app = await startRouterApp(telegraphLiveReferencesRouter, world([ON], {
      places: [{ id: PLACE_ID, name: "Withdrawn venue", status: "active", moderation_status: "withheld", merged_into_place_id: null }],
      messages: [storedCard(sharedReference())],
    }), { token: TOKEN, userId: VIEWER });
    assert.equal((await post(THREAD, { subjectId: PLACE_ID, kind: "experience_state" })).status, 404);
    const read = await get(MESSAGE_ID);
    assert.equal(read.status, 404);
    assert.equal(read.body.reference, undefined);
    assert.equal(read.body.current, undefined);
    assert.equal(JSON.stringify(read.body).includes("Han Market"), false);
  });

  it("a repeated share says as little of a withdrawn place as reading its card, and all of it again once the place is back", async () => {
    const clientId = "0b9a5c0e-1111-4111-8111-0b9a5c0e1111";
    const place = { id: PLACE_ID, name: "Han Market", status: "active", moderation_status: "visible", merged_into_place_id: null as string | null };
    const row = storedCard(sharedReference(), { idempotency_key: clientId });
    const state = world([ON], { places: [place], messages: [row] });
    app = await startRouterApp(telegraphLiveReferencesRouter, state, { token: TOKEN, userId: VIEWER });
    const inserted: Inserted = { rows: [] };
    writableMessages(app, inserted);
    const again = () => post(THREAD, { subjectId: PLACE_ID, kind: "experience_state", clientId });
    const is = async (status: number, error: string | undefined, name: string | undefined) => {
      const [repeat, read] = [await again(), await get(MESSAGE_ID)];
      assert.deepEqual([repeat.status, repeat.body.error, repeat.body.reference?.subject.name], [status, error, name], JSON.stringify(repeat.body));
      assert.deepEqual([read.status, read.body.reference], [status, repeat.body.reference]);
      if (!name) assert.doesNotMatch(JSON.stringify(repeat.body), /Han Market|packed/);
    };
    await is(200, undefined, "Han Market");
    for (const gone of [{ moderation_status: "withheld" }, { status: "archived" }, { merged_into_place_id: OTHER_THREAD }]) {
      const before = { ...place };
      Object.assign(place, gone);
      await is(404, "not_found", undefined);
      Object.assign(place, before);
      await is(200, undefined, "Han Market");
    }
    // Withdrawn after the earlier card was found.
    const places = state.places;
    Object.defineProperty(state, "places", { get() { place.moderation_status = "withheld"; return places; } });
    const late = await again();
    assert.equal(late.status, 404, JSON.stringify(late.body));
    // A card that its author deleted is answered as that, wherever the place is.
    Object.assign(row, { deleted_at: iso(0), body: "" });
    const deleted = await again();
    assert.deepEqual([deleted.status, deleted.body.messageId, deleted.body.reference], [200, MESSAGE_ID, null]);
    assert.equal(inserted.rows.length, 0);
  });

  it("GET: a changed state resolves with changedSinceShare true", async () => {
    app = await startRouterApp(
      telegraphLiveReferencesRouter,
      world([ON], { messages: [storedCard(sharedReference())], intel_state_snapshots: [snapshot({ id: "snap-crowd", value: { level: "quiet" } })] }),
      { token: TOKEN, userId: VIEWER },
    );
    const g = await get(MESSAGE_ID);
    assert.equal(g.body.comparison?.changedSinceShare, true);
    assert.equal(g.body.comparison?.claims[0]?.change, "changed");
  });

  it("GET: live intelligence not servable → changedSinceShare NULL with the refusal, never false", async () => {
    const closed = world([ON], { messages: [storedCard(sharedReference())] });
    closed.feature_flags = [ON, { flag: "intel_live_label_crowd", enabled: false }];
    app = await startRouterApp(telegraphLiveReferencesRouter, closed, { token: TOKEN, userId: VIEWER });
    const g = await get(MESSAGE_ID);
    assert.equal(g.status, 200);
    assert.equal(g.body.ok, true);
    assert.equal(g.body.comparison?.readable, false);
    assert.equal(g.body.comparison?.changedSinceShare, null);
    assert.equal(g.body.comparison?.refusal, "live_intelligence_unavailable");
    assert.equal(g.body.current, null);
  });

  it("GET: a card in a thread the viewer is not in reads as absent, like a deleted or foreign card", async () => {
    app = await startRouterApp(
      telegraphLiveReferencesRouter,
      world([ON], {
        messages: [
          storedCard(sharedReference(), { thread_id: OTHER_THREAD }),
          storedCard(sharedReference(), { id: "22222222-eeee-4eee-8eee-222222222222", deleted_at: iso(-1) }),
          storedCard(sharedReference(), { id: "11111111-eeee-4eee-8eee-111111111111", subtype: "hidden_gem" }),
        ],
      }),
      { token: TOKEN, userId: VIEWER },
    );
    assert.equal((await get(MESSAGE_ID)).status, 404);
    assert.equal((await get("22222222-eeee-4eee-8eee-222222222222")).status, 404);
    assert.equal((await get("11111111-eeee-4eee-8eee-111111111111")).status, 404);
    assert.equal((await get("00000000-eeee-4eee-8eee-000000000000")).status, 404);
  });

  for (const reverse of [false,true]) {
    it("refuses a live update across a "+(reverse?"sender":"recipient")+" block, including mid-read", async () => {
      const state = world([ON],{ messages:[storedCard(sharedReference(),{sender_id:STRANGER})] });
      const snapshots = state.intel_state_snapshots;
      const block = {blocker_id:reverse?STRANGER:VIEWER,blocked_id:reverse?VIEWER:STRANGER};
      Object.defineProperty(state,"intel_state_snapshots",{get(){state.blocks=[block];return snapshots;}});
      app = await startRouterApp(telegraphLiveReferencesRouter,state,{token:TOKEN,userId:VIEWER});
      const first=await get(MESSAGE_ID);
      assert.deepEqual(state.blocks,[block]);
      assert.equal(first.status,404);
      assert.equal((await get(MESSAGE_ID)).status,404);
      assert.doesNotMatch(JSON.stringify(first.body), /Han Market|packed/);
    });
  }

  it("withholds claims on an unreadable block check and recovers on a fresh read", async () => {
    const state=world([ON],{messages:[storedCard(sharedReference(),{sender_id:STRANGER})],
      blocks:{error:{message:"temporary failure"}}});
    app=await startRouterApp(telegraphLiveReferencesRouter,state,{token:TOKEN,userId:VIEWER});
    const refused=await get(MESSAGE_ID);
    assert.equal(refused.status,500);
    assert.doesNotMatch(JSON.stringify(refused.body),/Han Market|packed/);
    state.blocks=[];
    assert.equal((await get(MESSAGE_ID)).status,200);
  });

  it("refuses a copied subtype on another message kind", async () => {
    app = await startRouterApp(telegraphLiveReferencesRouter,world([ON],{
      messages:[storedCard(sharedReference(),{msg_type:"text"})],
    }), {token:TOKEN,userId:VIEWER});
    assert.equal((await get(MESSAGE_ID)).status,404);
  });

  it("GET: a card whose body is not a reference is a named refusal", async () => {
    app = await startRouterApp(telegraphLiveReferencesRouter, world([ON], { messages: [storedCard(sharedReference(), { body: "{\"type\":\"junk\"}" })] }), {
      token: TOKEN,
      userId: VIEWER,
    });
    const g = await get(MESSAGE_ID);
    assert.equal(g.status, 200);
    assert.equal(g.body.ok, false);
    assert.equal(g.body.refusal, "malformed_reference");
  });

  for (const [name, scopes] of [
    ["was withdrawn", [{ scope_key: "|crowd.level", expires_at: null, withdrawn_at: iso(0) }]],
    ["can no longer be read", { error: { message: "unavailable" } }],
  ] as const) {
    it(`after a release that this server remembers ${name}, no further card is stored as live`, async () => {
      const inserted: Inserted = { rows: [] }, state = world([ON]);
      app = await startRouterApp(telegraphLiveReferencesRouter, state, { token: TOKEN, userId: VIEWER });
      writableMessages(app, inserted);
      assert.equal((await post(THREAD, { subjectId: PLACE_ID, kind: "experience_state" })).status, 201);
      state.intel_live_promoted_scopes = scopes as unknown as FakeState[string];
      const late = await post(THREAD, { subjectId: PLACE_ID, kind: "experience_state" });
      assert.deepEqual([late.status, late.body.refusal, inserted.rows.length], [200, "nothing_to_reference", 1]);
    });
  }
});
