/**
 * Telegraph §10 — Memory Notes, save-to-Memory, and the end-of-night recap.
 *
 * Spec (v1 and v1_1, byte-identical shared body):
 *   §10.1 the `MemoryNoteShare` contract, and "shareable, saveable and
 *          actionable WITHOUT exposing the sender's canonical private Memory
 *          graph"
 *   §10.2 "A user may explicitly save a message, voice note, place share or
 *          media item as a private Memory draft. Telegraph NEVER automatically
 *          converts whole conversations into Memories."
 *   §10.3 the recap — "derived from confirmed session context and shared
 *          content references. It is an invitation to curate, not automatic
 *          historical truth."
 *
 * THE TWO PROHIBITIONS ARE THE POINT, and each is tested as a REFUSAL rather
 * than as an absence:
 *   - a Memory Note carrying a memory id is refused by name (§10.1);
 *   - a draft request naming a thread, a list or "all" is refused by name, and
 *     one call writes exactly one row (§10.2).
 *
 * SHOWN RED before commit (24 pass green), each mutation reverted:
 *   • `assertNoMemoryGraphLeak` returning ok for everything
 *       -> pass 22 / fail 2 ("REFUSES a note that would expose the sender's
 *          Memory graph", "the leak check is a refusal, not a strip")
 *   • the forbidden-key loop removed from the draft route
 *       -> pass 23 / fail 1 ("REFUSES a threadId, a list, or 'all' — by name")
 *   • `memoryDraftRow` writing `state: "published"`
 *       -> pass 22 / fail 2 ("the row is a draft and only-me, as literals",
 *          "promotes ONE message into a private draft")
 *   • `buildRecap` dropping the plan-window filter
 *       -> pass 22 / fail 2 ("counts only what happened inside the plan's own
 *          window", "recaps a completed plan and writes nothing")
 *
 * Run: node --import tsx/esm --test src/test/telegraphMemory.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js"; import { applyProjection, projectionKeys } from "./helpers/selectProjection.js"; // RECAP-HOST (census-telegraph §93): the fake answers with the SELECTED columns only, as PostgREST does
import telegraphMemoryRouter from "../routes/telegraphMemory.js";
import {
  MEMORY_GRAPH_FIELDS,
  RECAP_CURATE_ACTIONS,
  assertNoMemoryGraphLeak,
  buildRecap,
  draftTitleFor,
  memoryDraftRow,
  parseMemoryNoteShare,
  recapHeadline,
} from "../services/telegraph/memoryNotes.js";

const ALICE = "aaaaaaaa-0000-4000-8000-000000000001";
const BOB = "bbbbbbbb-0000-4000-8000-000000000002";
const CAROL = "cccccccc-0000-4000-8000-000000000003";

const THREAD = "dddddddd-0000-4000-8000-00000000000d";
const THREAD_NONE = "dddddddd-0000-4000-8000-00000000000f";
const MEETUP = "20000000-0000-4000-8000-000000000001";

const M_TEXT = "11110000-0000-4000-8000-000000000001";
const M_PHOTO = "11110000-0000-4000-8000-000000000002";
const M_DELETED = "11110000-0000-4000-8000-000000000003";
const M_OTHER_THREAD = "11110000-0000-4000-8000-000000000004";

const NOW = Date.now();
const hrs = (n: number) => new Date(NOW + n * 3600_000).toISOString();

interface State {
  kernelDisabled?: boolean;
  errorTable?: string;
  planEndsAt?: string;
  planStatus?: string;
  noPlan?: boolean;
}

function msg(id: string, over: Record<string, any> = {}) {
  return {
    id,
    thread_id: THREAD,
    sender_id: BOB,
    body: "",
    created_at: hrs(-4),
    deleted_at: null,
    msg_type: "text",
    subtype: null,
    media_type: null,
    media_url: null,
    ...over,
  };
}

function fixture(state: State): Record<string, any[]> {
  return {
    feature_flags: [{ flag: "telegraph_history_bound_enabled", enabled: false }, { flag: 'memory_kernel_enabled', enabled: !state.kernelDisabled }],
    message_thread_members: [
      { thread_id: THREAD, user_id: ALICE, left_at: null, visible_from_at: null },
      { thread_id: THREAD, user_id: BOB, left_at: null, visible_from_at: null },
      { thread_id: THREAD_NONE, user_id: CAROL, left_at: null, visible_from_at: null },
    ], trips: [{ id: "70000000-0000-4000-8000-000000000001", owner_id: ALICE }], trip_members: [ALICE, BOB, CAROL, "eeeeeeee-0000-4000-8000-000000000004", "eeeeeeee-0000-4000-8000-000000000005", "eeeeeeee-0000-4000-8000-000000000006"].map((user_id) => ({ trip_id: "70000000-0000-4000-8000-000000000001", user_id, role: "member", status: "accepted" })), // the crew dinner as the app makes it: open to everybody on the trip, invited or not
    meetups: state.noPlan
      ? []
      : [{
          id: MEETUP,
          title: "Dinner",
          starts_at: hrs(-6),
          ends_at: state.planEndsAt ?? hrs(-2),
          status: state.planStatus ?? "confirmed",
          chat_thread_id: THREAD,
          creator_id: BOB, trip_id: "70000000-0000-4000-8000-000000000001", visibility: "trip",
        }],
    meetup_invites: [
      { meetup_id: MEETUP, user_id: ALICE, status: "going" },
      { meetup_id: MEETUP, user_id: BOB, status: "going" },
      { meetup_id: MEETUP, user_id: CAROL, status: "declined" },
    ],
    messages: [
      msg(M_TEXT, { body: "what a night", created_at: hrs(-4) }),
      msg(M_PHOTO, { media_url: "https://x/1.jpg", media_type: "image", created_at: hrs(-3) }),
      msg("m-vid", { media_url: "https://x/1.mp4", media_type: "video", created_at: hrs(-3) }),
      msg("m-loc", { msg_type: "location", body: JSON.stringify({ kind: "LOCATION", envelopeVersion: "1", payload: { label: "An Thuong", precision: "area" } }), created_at: hrs(-3) }),
      msg("m-gem", { msg_type: "portava_object", subtype: "hidden_gem", body: JSON.stringify({ kind: "PORTAVA_OBJECT", objectType: "HIDDEN_GEM", objectId: "g1", shareProjectionVersion: "1" }), created_at: hrs(-3) }),
      msg("m-album", { msg_type: "media_album", body: JSON.stringify({ kind: "MEDIA_ALBUM", envelopeVersion: "1", payload: { assets: [{ url: "a", mediaType: "image" }, { url: "b", mediaType: "image" }, { url: "c", mediaType: "video" }] } }), created_at: hrs(-3) }),
      // OUTSIDE the plan window — the morning after.
      msg("m-after", { media_url: "https://x/9.jpg", media_type: "image", created_at: hrs(-1) }),
      msg(M_DELETED, { media_url: "https://x/8.jpg", media_type: "image", created_at: hrs(-3), deleted_at: hrs(-2) }),
      msg(M_OTHER_THREAD, { thread_id: THREAD_NONE, body: "not yours", created_at: hrs(-4) }),
    ],
    memories: [],
    saved_messages: [],
  };
}

function makeClient(state: State) {
  const db = fixture(state);
  const inserted: Array<{ table: string; row: any }> = [];

  function from(table: string) {
    const filters: Array<(r: any) => boolean> = [];
    let _limit: number | null = null, offset = 0;
    const orders: { col: string; asc: boolean }[] = [];
    let pendingInsert: any = null; let _proj: Array<[string, string]> | null = null; // RECAP-HOST: the select list, honoured

    const rowsNow = () => {
      let rows = (db[table] ?? []).filter((r) => filters.every((f) => f(r)));
      for (const { col, asc } of [...orders].reverse()) {
        rows = [...rows].sort((a, b) => {
          if (col === "id") return (asc ? 1 : -1) * String(a.id).localeCompare(String(b.id));
          const x = Date.parse(a[col]) || 0;
          const y = Date.parse(b[col]) || 0;
          return asc ? x - y : y - x;
        });
      }
      return applyProjection(_limit !== null ? rows.slice(offset, offset + _limit) : rows, _proj) as any[]; // RECAP-HOST: filter on the full row, project on the way out
    };
    const err = () =>
      state.errorTable === table ? { message: `injected failure on ${table}`, code: "XX000" } : null;

    const target: any = {
      select(cols?: string) { _proj = projectionKeys(cols); return proxy; },
      insert(row: any) {
        pendingInsert = { id: `new-${inserted.length + 1}`, ...row };
        inserted.push({ table, row: pendingInsert });
        (db[table] ??= []).push(pendingInsert);
        return proxy;
      },
      eq(col: string, val: any) { filters.push((r) => r[col] === val); return proxy; },
      neq(col: string, val: any) { filters.push((r) => r[col] !== val); return proxy; },
      in(col: string, vals: any[]) { filters.push((r) => vals.map(String).includes(String(r[col]))); return proxy; },
      is(col: string, val: any) { filters.push((r) => (val === null ? r[col] == null : r[col] === val)); return proxy; },
      lte(col: string, val: any) { filters.push((r) => Date.parse(r[col]) <= Date.parse(val)); return proxy; },
      or(clause: string) { if (clause.startsWith("ends_at.is.null,ends_at.lte.")) { const limit=Date.parse(clause.slice("ends_at.is.null,ends_at.lte.".length)); filters.push(r=>r.ends_at==null||Date.parse(r.ends_at)<=limit); } return proxy; },
      gte(col: string, val: any) { filters.push((r) => Date.parse(r[col]) >= Date.parse(val)); return proxy; },
      order(col: string, opts?: any) { orders.push({ col, asc: opts?.ascending !== false }); return proxy; },
      range(from: number, to: number) { offset = from; _limit = to - from + 1; return proxy; },
      limit(n: number) { _limit = n; return proxy; },
      maybeSingle() {
        const e = err();
        if (e) return Promise.resolve({ data: null, error: e });
        return Promise.resolve({ data: (pendingInsert ? applyProjection([pendingInsert], _proj)[0] : rowsNow()[0]) ?? null, error: null });
      },
      single() {
        const e = err();
        if (e) return Promise.resolve({ data: null, error: e });
        return Promise.resolve({ data: (pendingInsert ? applyProjection([pendingInsert], _proj)[0] : rowsNow()[0]) ?? null, error: null });
      },
      then(resolve: (v: any) => void, reject?: (e: any) => void) {
        const e = err();
        if (e) return Promise.resolve({ data: null, error: e, count: null }).then(resolve, reject);
        return Promise.resolve({ data: pendingInsert ? applyProjection([pendingInsert], _proj) : rowsNow(), error: null }).then(resolve, reject);
      },
    };
    const proxy: any = new Proxy(target, {
      get(t, prop) {
        if (prop in t) return t[prop as string];
        if (prop === "catch" || prop === "finally") return undefined;
        return () => proxy;
      },
    });
    return proxy;
  }

  return {
    _db: db,
    _inserted: inserted,
    from,
    rpc: async (name: string, args: { p_command?: { payload?: { write?: Record<string, unknown>; telegraph_source_message_id?: string } } }) => {
      if (name !== 'telegraph_memory_draft_execute' || !args.p_command?.payload?.telegraph_source_message_id) return { data: null, error: { message: 'unexpected Memory writer' } };
      const row = { id: 'eeeeeeee-0000-4000-8000-000000000001', ...args.p_command.payload.write };
      inserted.push({ table: 'memories', row });
      return { data: { ok: true, memory_id: row.id, event_id: 'event', event_type: 'memory.created', result: row, contract_version: 1 }, error: null };
    },
    auth: { getUser: async (token: string) => ({ data: { user: { id: token } }, error: null }) },
  };
}

let server: ReturnType<typeof createServer>;
let base = "";

function useState(state: State) {
  const c = makeClient(state);
  _setTestClient(c, true);
  return c;
}

async function get(path: string, asUser: string) {
  const r = await fetch(`${base}${path}`, { headers: { authorization: `Bearer ${asUser}` } });
  const text = await r.text();
  let body: any = null;
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: r.status, body };
}

async function post(path: string, asUser: string, body: unknown) {
  const r = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${asUser}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  let parsed: any = null;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: r.status, body: parsed };
}

before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as any).log = { error() {}, warn() {}, info() {}, debug() {} }; next(); });
  app.use("/api", telegraphMemoryRouter);
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

// ── §10.1 the contract ───────────────────────────────────────────────────────

describe("§10.1 — MemoryNoteShare", () => {
  it("carries §10.1's eight fields and nothing else", () => {
    const r = parseMemoryNoteShare({
      memoryNoteId: "n1",
      authorId: BOB,
      text: "the bridge at midnight",
      voiceAssetId: null,
      placeId: "p1",
      occurredAt: hrs(-4),
      mediaAssetIds: ["a1", "a2"],
    });
    assert.equal(r.ok, true);
    const note = r.ok === true ? r.note : null;
    assert.deepEqual(Object.keys(note!).sort(), [
      "authorId", "mediaAssetIds", "memoryNoteId", "occurredAt", "placeId",
      "shareProjectionVersion", "text", "voiceAssetId",
    ]);
    assert.equal(note!.shareProjectionVersion, "1");
  });

  it("REFUSES a note that would expose the sender's Memory graph", () => {
    for (const field of MEMORY_GRAPH_FIELDS) {
      const r = parseMemoryNoteShare({ memoryNoteId: "n1", authorId: BOB, [field]: "x" });
      assert.equal(r.ok, false, `${field} must be refused`);
      assert.ok(String(r.ok === false && r.error).includes(field));
    }
  });

  it("the leak check is a refusal, not a strip", () => {
    assert.deepEqual(assertNoMemoryGraphLeak({ memoryId: "m1" }), { ok: false, field: "memoryId" });
    assert.deepEqual(assertNoMemoryGraphLeak({ text: "fine" }), { ok: true });
    assert.deepEqual(assertNoMemoryGraphLeak(null), { ok: true });
  });

  it("refuses a note with no id or no author", () => {
    assert.equal(parseMemoryNoteShare({ authorId: BOB }).ok, false);
    assert.equal(parseMemoryNoteShare({ memoryNoteId: "n1" }).ok, false);
  });
});

// ── §10.2 the draft ──────────────────────────────────────────────────────────

describe("§10.2 — a PRIVATE draft, one message at a time", () => {
  it("the row is a draft and only-me, as literals", () => {
    const row = memoryDraftRow({
      messageId: M_TEXT, ownerId: ALICE, title: "t", caption: null, occurredAt: hrs(-4), source: "message",
    });
    assert.equal(row.state, "draft");
    assert.equal(row.visibility, "only_me");
    assert.equal(row.owner_id, ALICE);
    assert.deepEqual(row.allowed_user_ids, []);
  });

  it("titles a draft from the message, or from what kind it was", () => {
    assert.equal(draftTitleFor("message", "  what a   night "), "what a night");
    assert.equal(draftTitleFor("media", ""), "Saved photo");
    assert.equal(draftTitleFor("place_share", null), "Saved place");
  });

  it("promotes ONE message into a private draft", async () => {
    const c = useState({});
    const r = await post("/me/memory-drafts", ALICE, { messageId: M_TEXT });
    assert.equal(r.status, 201);
    assert.equal(r.body.draft.state, "draft");
    assert.equal(r.body.draft.visibility, "only_me");
    assert.equal(r.body.draft.fromMessageId, M_TEXT);
    const memories = (c as any)._inserted.filter((i: any) => i.table === "memories");
    assert.equal(memories.length, 1, "exactly one row per call");
    assert.equal(memories[0].row.owner_id, ALICE);
  });

  it("a media message becomes a media-sourced draft", async () => {
    useState({});
    const r = await post("/me/memory-drafts", ALICE, { messageId: M_PHOTO });
    assert.equal(r.status, 201);
    assert.equal(r.body.draft.source, "media");
  });

  it('a disabled kernel cannot report a saved message after creating only an empty draft', async () => {
    const c = useState({ kernelDisabled: true });
    const r = await post('/me/memory-drafts', ALICE, { messageId: M_PHOTO });
    assert.equal(r.status, 503);
    assert.equal(c._inserted.length, 0);
  });

  it("REFUSES a threadId, a list, or 'all' — by name", async () => {
    const c = useState({});
    for (const body of [
      { threadId: THREAD },
      { messageIds: [M_TEXT, M_PHOTO] },
      { conversationId: THREAD },
      { all: true },
    ]) {
      const r = await post("/me/memory-drafts", ALICE, body);
      assert.equal(r.status, 400, `${JSON.stringify(body)} must be refused`);
      assert.ok(String(r.body.message).includes("whole conversations"));
    }
    assert.equal((c as any)._inserted.filter((i: any) => i.table === "memories").length, 0);
  });

  it("a deleted message cannot be promoted", async () => {
    const c = useState({});
    const r = await post("/me/memory-drafts", ALICE, { messageId: M_DELETED });
    assert.equal(r.status, 404);
    assert.equal((c as any)._inserted.filter((i: any) => i.table === "memories").length, 0);
  });

  it("a message in a thread you are not in cannot be promoted", async () => {
    const c = useState({});
    const r = await post("/me/memory-drafts", ALICE, { messageId: M_OTHER_THREAD });
    assert.equal(r.status, 403);
    assert.equal((c as any)._inserted.filter((i: any) => i.table === "memories").length, 0);
  });

  it("an unreadable messages table is a 500, never a silent success", async () => {
    useState({ errorTable: "messages" });
    assert.equal((await post("/me/memory-drafts", ALICE, { messageId: M_TEXT })).status, 500);
  });
});

// ── §10.3 the recap ──────────────────────────────────────────────────────────

describe("§10.3 — the recap is derived from CONFIRMED session context", () => {
  it("counts only what happened inside the plan's own window", () => {
    const recap = buildRecap({
      threadId: THREAD,
      planId: MEETUP,
      windowStartsAt: hrs(-6),
      windowEndsAt: hrs(-2),
      participantIds: [ALICE, BOB],
      rows: [
        { id: "a", sender_id: BOB, created_at: hrs(-3), media_type: "image", media_url: "u" },
        { id: "b", sender_id: BOB, created_at: hrs(-1), media_type: "image", media_url: "u" },
      ],
    });
    assert.equal(recap.counts.photos, 1, "the morning-after photo is not part of the night");
    assert.deepEqual(recap.sourceMessageIds, ["a"]);
  });

  it("people are the plan's CONFIRMED participants, not everyone who typed", () => {
    const recap = buildRecap({
      threadId: THREAD, planId: MEETUP, windowStartsAt: hrs(-6), windowEndsAt: hrs(-2),
      participantIds: [ALICE, BOB],
      rows: [{ id: "a", sender_id: CAROL, created_at: hrs(-3), body: "hi" }],
    });
    assert.equal(recap.counts.people, 2);
  });

  it("a deleted message is not part of the night (§7.4)", () => {
    const recap = buildRecap({
      threadId: THREAD, planId: MEETUP, windowStartsAt: hrs(-6), windowEndsAt: hrs(-2),
      participantIds: [],
      rows: [{ id: "a", sender_id: BOB, created_at: hrs(-3), media_type: "image", media_url: "u", deleted_at: hrs(-2) }],
    });
    assert.equal(recap.counts.photos, 0);
  });

  it("counts album assets, locations and shared places", () => {
    const recap = buildRecap({
      threadId: THREAD, planId: MEETUP, windowStartsAt: hrs(-6), windowEndsAt: hrs(-2),
      participantIds: [ALICE],
      rows: [
        { id: "al", sender_id: BOB, created_at: hrs(-3), msg_type: "media_album", body: JSON.stringify({ kind: "MEDIA_ALBUM", envelopeVersion: "1", payload: { assets: [{ url: "a", mediaType: "image" }, { url: "b", mediaType: "video" }] } }) },
        { id: "lo", sender_id: BOB, created_at: hrs(-3), msg_type: "location", body: JSON.stringify({ kind: "LOCATION", envelopeVersion: "1", payload: { label: "An Thuong", precision: "area" } }) },
        { id: "ge", sender_id: BOB, created_at: hrs(-3), msg_type: "portava_object", subtype: "hidden_gem", body: JSON.stringify({ objectId: "g1" }) },
      ],
    });
    assert.equal(recap.counts.photos, 1);
    assert.equal(recap.counts.videos, 1);
    assert.equal(recap.counts.places, 2);
  });

  it("is an INVITATION: it offers §10.3's four actions and says it wrote nothing", () => {
    const recap = buildRecap({
      threadId: THREAD, planId: MEETUP, windowStartsAt: hrs(-6), windowEndsAt: hrs(-2),
      participantIds: [ALICE], rows: [],
    });
    assert.deepEqual([...recap.curateActions], ["CREATE_MEMORY", "SHARE_PHOTOS", "FOLLOW_PEOPLE_YOU_MET", "DONE"]);
    assert.equal(recap.invitation, true);
    assert.equal(recap.empty, true);
  });

  it("renders §10.3's headline", () => {
    assert.equal(recapHeadline({ places: 4, people: 6, photos: 18, videos: 2 }), "4 places · 6 people · 18 photos · 2 videos");
    assert.equal(recapHeadline({ places: 1, people: 1, photos: 0, videos: 0 }), "1 place · 1 person");
  });
});

describe("GET /threads/:id/recap", () => {
  it('availability reads no messages or participants and still requires a finished confirmed plan', async()=>{
    for(const errorTable of ['messages','meetup_invites']){useState({errorTable});const r=await get(`/threads/${THREAD}/recap?availability=1`,ALICE);assert.equal(r.status,200);assert.deepEqual(r.body,{available:true,planId:MEETUP});}
    useState({planStatus:'draft'});assert.equal((await get(`/threads/${THREAD}/recap?availability=1`,ALICE)).body.available,false);
  });
  it('latest completed plan is chosen before the bounded result cap', async()=>{
    const c=useState({});const plan=c._db.meetups[0];
    c._db.meetups=[...Array.from({length:25},(_,i)=>({...plan,id:`old-${i}`,starts_at:hrs(-100-i)})),plan];
    assert.equal((await get(`/threads/${THREAD}/recap?availability=1`,ALICE)).body.planId,MEETUP);
  });

  it("recaps a completed plan and writes nothing", async () => {
    const c = useState({});
    const r = await get(`/threads/${THREAD}/recap`, ALICE);
    assert.equal(r.status, 200);
    assert.equal(r.body.wrote, "nothing");
    assert.equal(r.body.recap.planId, MEETUP);
    assert.equal(r.body.recap.counts.people, 2, "going only — Carol declined");
    assert.equal(r.body.recap.counts.photos, 3, "one photo, two album images");
    assert.equal(r.body.recap.counts.videos, 2);
    assert.equal(r.body.recap.counts.places, 2);
    assert.ok(String(r.body.headline).includes("places"));
    assert.equal((c as any)._inserted.length, 0, "a recap is a READ");
  });

  it("a thread with no completed plan gets no recap, not an invented one", async () => {
    useState({ noPlan: true });
    const r = await get(`/threads/${THREAD}/recap`, ALICE);
    assert.equal(r.status, 200);
    assert.equal(r.body.recap, null);
    assert.equal(r.body.reason, "no_completed_plan");
  });

  it("a plan still running is not recapped", async () => {
    useState({ planEndsAt: hrs(+2) });
    const r = await get(`/threads/${THREAD}/recap`, ALICE);
    assert.equal(r.body.recap, null);
  });

  it("a cancelled plan is not recapped", async () => {
    useState({ planStatus: "cancelled" });
    const r = await get(`/threads/${THREAD}/recap`, ALICE);
    assert.equal(r.body.recap, null);
  });

  it("a non-member cannot read a recap", async () => {
    useState({});
    assert.equal((await get(`/threads/${THREAD_NONE}/recap`, ALICE)).status, 403);
  });

  it("an unreadable messages table is a 500, never an empty recap", async () => {
    useState({ errorTable: "messages" });
    assert.equal((await get(`/threads/${THREAD}/recap`, ALICE)).status, 500);
  });
});

// ── RECAP-HOST (census-telegraph §93): the plan's HOST is one of its people ──
//
// The defect: the recap read `meetups` without `creator_id` and then read
// `plan.creator_id`, which real PostgREST never returns for an unselected
// column. Creators get NO `meetup_invites` row (routes/meetups.ts drops the
// creator from every invite list), so a host who did not RSVP to their own
// plan was missing from the night's people. The fake above used to answer with
// the whole seeded row, so this suite passed on a row production never returns;
// it now answers with the selected columns only (the shared projector).
//
// Who counts (fix round 1): every `going`/`maybe` invitee, plus the host when
// the host has NO invite row or a `going`/`maybe` one — a host who RSVP'd
// `declined` to their own plan (the app offers it, app/meetup/[id].tsx) is
// not counted. The viewer counts only when they were on the plan. NO block
// filter (lead ruling LR-B58-6): the count is the audience GET /meetups/:id
// already shows, unfiltered, so the recap adds no "someone here blocked you"
// signal; filtering both surfaces or neither is owner question Q-RH1.
//
// SHOWN RED on main 51c3f30b4 with this fake (30 pass / 5 fail): every case
// whose host has no invite row (5) — main never counted that host. With the OLD
// whole-row fake, main's route passes them (the blind spot) and counts the
// `declined` host instead. On this branch's first head f83aad3d5: the
// `declined` host case and the LR-B58-6 case are red (33 / 2). The `maybe`
// invitee and not-on-the-plan cases kill their mutants (census-telegraph §93.8).
describe("RECAP-HOST — the host is counted from the plan row the route actually selected", () => {
  const DAVE = "eeeeeeee-0000-4000-8000-000000000004";
  const ERIN = "eeeeeeee-0000-4000-8000-000000000005";
  const EVE = "eeeeeeee-0000-4000-8000-000000000006";

  /** Bob hosts with NO invite row — the shape routes/meetups.ts writes. Alice is going. */
  function hostWithoutInvite(state: State = {}) {
    const c = useState(state);
    c._db.meetup_invites = c._db.meetup_invites.filter((i: any) => i.user_id !== BOB);
    c._db.blocks = [];
    return c;
  }
  /** The host's OWN invite row, as POST /meetups/:id/rsvp upserts it. */
  function hostRsvp(status: string) {
    const c = hostWithoutInvite();
    c._db.meetup_invites.push({ meetup_id: MEETUP, user_id: BOB, status });
    return c;
  }
  const people = async (viewer: string) => (await get(`/threads/${THREAD}/recap`, viewer)).body.recap.counts.people;

  it("the fake answers with the selected columns only, as PostgREST does", async () => {
    const c = makeClient({});
    const { data } = await c.from("meetups").select("id, title").eq("id", MEETUP);
    assert.deepEqual(Object.keys((data as any[])[0]).sort(), ["id", "title"], "creator_id was not selected, so it is not returned");
  });

  it("a host with no invite row is one of the night's people", async () => {
    hostWithoutInvite();
    const r = await get(`/threads/${THREAD}/recap`, ALICE);
    assert.equal(r.status, 200);
    assert.equal(r.body.recap.counts.people, 2, "Alice (going) and Bob (the host, no invite row)");
    assert.ok(String(r.body.headline).includes("2 people"));
  });

  it("the host's own recap counts the host", async () => {
    hostWithoutInvite();
    assert.equal(await people(BOB), 2);
  });

  it("a host who RSVP'd going is counted once", async () => {
    hostRsvp("going");
    assert.equal(await people(ALICE), 2);
  });

  it("a host who RSVP'd maybe is counted once", async () => {
    hostRsvp("maybe");
    assert.equal(await people(ALICE), 2);
  });

  it("a host who RSVP'd DECLINED to their own plan is not counted", async () => {
    hostRsvp("declined");
    assert.equal(await people(ALICE), 1, "Alice only — the host said they were not going");
    assert.equal(await people(BOB), 1, "the host's own recap does not count them either");
  });

  it("a maybe invitee is counted; a pending or declined one is not", async () => {
    const c = hostWithoutInvite();
    c._db.meetup_invites.push(
      { meetup_id: MEETUP, user_id: DAVE, status: "maybe" },
      { meetup_id: MEETUP, user_id: ERIN, status: "pending" },
    );
    assert.equal(await people(ALICE), 3, "Alice (going), Bob (host), Dave (maybe); not Erin (pending), not Carol (declined)");
  });

  it("a member who was not on the plan is not counted, even in their own recap", async () => {
    const c = hostWithoutInvite();
    c._db.message_thread_members.push({ thread_id: THREAD, user_id: EVE, left_at: null, visible_from_at: null });
    const r = await get(`/threads/${THREAD}/recap`, EVE);
    assert.equal(r.status, 200);
    assert.equal(r.body.recap.counts.people, 2, "Alice and Bob; Eve is a member of the thread but was not on the plan");
  });

  it("LR-B58-6: the count is the meetup page's audience — a block, either way or unreadable, does not change it", async () => {
    const c = hostWithoutInvite();
    c._db.meetup_invites.push({ meetup_id: MEETUP, user_id: DAVE, status: "going" });
    assert.equal(await people(ALICE), 3, "control: Alice, Bob and Dave");
    c._db.blocks = [{ blocker_id: ALICE, blocked_id: BOB }, { blocker_id: DAVE, blocked_id: ALICE }];
    assert.equal(await people(ALICE), 3, "no recap-only block filter: GET /meetups/:id shows these people unfiltered");
    const u = hostWithoutInvite({ errorTable: "blocks" });
    u._db.meetup_invites.push({ meetup_id: MEETUP, user_id: DAVE, status: "going" });
    assert.equal(await people(ALICE), 3, "an unreadable blocks table changes nothing in the count");
  });

  it("membership still gates: the host who LEFT the thread cannot read its recap", async () => {
    const c = hostWithoutInvite();
    c._db.message_thread_members = c._db.message_thread_members.map((m: any) =>
      m.user_id === BOB ? { ...m, left_at: hrs(-1) } : m);
    assert.equal((await get(`/threads/${THREAD}/recap`, BOB)).status, 403);
  });

  it("membership still gates: hosting the plan does not open the recap to a non-member", async () => {
    const c = hostWithoutInvite();
    c._db.meetups = c._db.meetups.map((p: any) => ({ ...p, creator_id: CAROL }));
    assert.equal((await get(`/threads/${THREAD}/recap`, CAROL)).status, 403, "Carol hosts but is not a member of the thread");
  });
});

// ── An album asset is counted as what its OWN type says ──
//
// `albumAssets` called every album asset that was not `mediaType: "video"` a photo, so an asset of any other
// or missing type reached the headline as "N photos". The album writer (MediaAlbumPayload) only stores
// "image" and "video" today, so this was latent; it now reads the type the way the single-media branch of the
// same loop does, and an asset of any other type is no photo and no video.
describe("the recap counts album assets by their own type", () => {
  type RecapRow = Parameters<typeof buildRecap>[0]["rows"][number];
  const album = (id: string, assets: unknown[]): RecapRow => ({
    id, sender_id: BOB, created_at: hrs(-3), msg_type: "media_album",
    body: JSON.stringify({ kind: "MEDIA_ALBUM", envelopeVersion: "1", payload: { assets } }),
  });
  const recapOf = (rows: RecapRow[]) => buildRecap({
    threadId: THREAD, planId: MEETUP, windowStartsAt: hrs(-6), windowEndsAt: hrs(-2), participantIds: [], rows,
  });

  it("a mixed album: two photos and a video, and the headline says both", () => {
    const r = recapOf([album("mx", [{ url: "a", mediaType: "image" }, { url: "b", mediaType: "video" }, { url: "c", mediaType: "image" }])]);
    assert.deepEqual([r.counts.photos, r.counts.videos], [2, 1]);
    assert.equal(recapHeadline(r.counts), "2 photos · 1 video");
  });

  it("an all-photo album still says photos", () => {
    const r = recapOf([album("ph", [{ url: "a", mediaType: "image" }, { url: "b", mediaType: "image" }])]);
    assert.deepEqual([r.counts.photos, r.counts.videos], [2, 0]);
    assert.equal(recapHeadline(r.counts), "2 photos");
  });

  it("an all-video album says videos, never photos", () => {
    const r = recapOf([album("vi", [{ url: "a", mediaType: "video" }, { url: "b", mediaType: "video" }])]);
    assert.deepEqual([r.counts.photos, r.counts.videos], [0, 2]);
    assert.equal(recapHeadline(r.counts), "2 videos");
  });

  it("an asset of another or missing type is not called a photo", () => {
    const r = recapOf([album("un", [{ url: "a", mediaType: "image" }, { url: "b", mediaType: "audio" }, { url: "c" }, { url: "d", mediaType: null }])]);
    assert.deepEqual([r.counts.photos, r.counts.videos], [1, 0], "one image; audio, a missing type and null are no photo");
    assert.equal(recapHeadline(r.counts), "1 photo");
  });

  it("an album with no asset of a known type adds nothing: no photo, no source message, an empty recap", () => {
    const r = recapOf([album("nk", [{ url: "a", mediaType: "audio" }, { url: "b" }])]);
    assert.deepEqual([r.counts.photos, r.counts.videos], [0, 0]);
    assert.deepEqual(r.sourceMessageIds, []);
    assert.equal(r.empty, true);
  });
});
