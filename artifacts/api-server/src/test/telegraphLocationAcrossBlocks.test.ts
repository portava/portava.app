/**
 * PR-TREL-5 (census-telegraph §76) — a LOCATION message never crosses a block on
 * the READ path. Every surface that serialises a message body is driven over the
 * real routers with the certification harness's fake, for three viewers:
 *
 *   BOB    in a block with the sender ALICE (each direction), and with block
 *          state UNREADABLE — must see only the placeholder;
 *   CARL   unblocked member — full content;
 *   ALICE  the sender — full content.
 *
 * The trip and circle chat doors (routes/groupChat.ts) read the same `messages`
 * rows: SHARE_LOCATION lands in trip/circle threads, so they are surfaces too.
 *
 * The fixture's location is EXACT precision with coordinates, a label, an
 * approximate label and a place id; "leaked" means any one of them appears
 * anywhere in the response.
 *
 * Run: node --import tsx/esm --test src/test/telegraphLocationAcrossBlocks.test.ts
 */
import { attachTelegraphMemoryDraftFixture } from './helpers/telegraphMemoryDraftFixture.js';
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import messagingRouter from "../routes/messaging.js";
import kindsRouter from "../routes/telegraphKinds.js";
import coordinationRouter from "../routes/telegraphCoordination.js";
import memoryRouter from "../routes/telegraphMemory.js";
import groupChatRouter from "../routes/groupChat.js";
import { withholdLocationAcrossBlocks, LOCATION_UNCHECKED_BODY, LOCATION_WITHHELD_BODY } from "../services/telegraph/locationAcrossBlocks.js";
import { searchConversations } from "../services/telegraphSearch.js";
import { makeFakeClient, startRouter, call, type FakeDbOptions, type RouterHarness } from "./telegraphCertificationHarness.js";

const ALICE = "aaaaaaaa-0000-4000-8000-0000000000a1";
const BOB = "bbbbbbbb-0000-4000-8000-0000000000b2";
const CARL = "cccccccc-0000-4000-8000-0000000000c3"; const DORA = "dddddddd-0000-4000-8000-0000000000d4"; // DORA owns the circle: across a block with its OWNER nobody sits in a circle chat (CB111, circleBlocks.test.ts)
const GROUP = "00000000-0000-4000-8000-0000000000e1";
const LOC = "11111111-0000-4000-8000-0000000000f1";
const REPLY = "11111111-0000-4000-8000-0000000000f2";
const TRIP = "00000000-0000-4000-8000-0000000000d1";
const CIRCLE_T = "00000000-0000-4000-8000-0000000000e2";
const TRIP_T = "00000000-0000-4000-8000-0000000000e3";
const LOC_CIRCLE = "11111111-0000-4000-8000-0000000000f3";
const LOC_TRIP = "11111111-0000-4000-8000-0000000000f4";
const NOW = Date.now();
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString();

const SECRETS = ["Café Secret", "Old Quarter", "place-secret-123", "16.0611", "108.2208"];
const LOC_BODY = JSON.stringify({ kind: "LOCATION", envelopeVersion: "1", payload: {
  label: "Café Secret", approximateLabel: "Old Quarter", placeId: "place-secret-123", precision: "exact",
  lat: 16.0611, lng: 108.2208, caption: null, expiresAt: at(-60), purpose: "presence_in_context",
} });
type Block = { blocker_id: string; blocked_id: string };

function world(blocks: Block[]): Record<string, unknown[]> {
  const m = (user_id: string, thread_id = GROUP) => ({ thread_id, user_id, role: "member", left_at: null, last_read_at: null, muted_at: null, archived_at: null, visible_from_at: null, joined_at: at(600) });
  const msg = (id: string, sender_id: string, body: string, msg_type: string, subtype: string | null, minAgo: number, extra: Record<string, unknown> = {}) => ({
    id, thread_id: GROUP, sender_id, body, msg_type, subtype, created_at: at(minAgo), deleted_at: null, edited_at: null,
    original_language: null, media_url: null, media_type: null, media_thumbnail_url: null, media_duration_seconds: null, reply_to_id: null, ciphertext: null, ...extra,
  });
  return {
    feature_flags: [], blocks,
    // The trip and circle chat doors: ALICE owns the trip, DORA the circle; the others are accepted members.
    trips: [{ id: TRIP, title: "Trip", destination_city: "Da Nang", owner_id: ALICE, status: "active" }],
    trip_members: [ALICE, BOB, CARL].map((user_id) => ({ trip_id: TRIP, user_id, role: user_id === ALICE ? "owner" : "member", status: "accepted" })),
    circle_memberships: [ALICE, BOB, CARL].map((other_id) => ({ user_id: DORA, other_id })),
    circle_invites: [],
    message_threads: [
      { id: GROUP, thread_type: "group", status: "active", title: "Crew", trip_id: null, circle_owner_id: null, is_e2ee: false, created_at: at(600), updated_at: at(1), last_message_at: at(1) },
      { id: CIRCLE_T, thread_type: "circle", status: "active", title: "Circle", trip_id: null, circle_owner_id: DORA, is_e2ee: false, created_at: at(600), updated_at: at(1), last_message_at: at(1) },
      { id: TRIP_T, thread_type: "trip", status: "active", title: "Trip", trip_id: TRIP, circle_owner_id: null, is_e2ee: false, created_at: at(600), updated_at: at(1), last_message_at: at(1) },
    ],
    message_thread_members: [m(ALICE), m(BOB), m(CARL), m(DORA, CIRCLE_T), ...[ALICE, BOB, CARL].flatMap((u) => [m(u, CIRCLE_T), m(u, TRIP_T)])],
    messages: [
      msg(REPLY, CARL, "see you there", "text", null, 2, { reply_to_id: LOC }),
      msg(LOC, ALICE, LOC_BODY, "location", "exact", 1),
      msg(LOC_CIRCLE, ALICE, LOC_BODY, "location", "exact", 1, { thread_id: CIRCLE_T }),
      msg(LOC_TRIP, ALICE, LOC_BODY, "location", "exact", 1, { thread_id: TRIP_T }),
    ],
    message_edits: [{ message_id: LOC, version: 1, previous_body: LOC_BODY, editor_id: ALICE, edited_at: at(1) }],
    saved_messages: [{ user_id: BOB, message_id: LOC, saved_at: at(1) }, { user_id: CARL, message_id: LOC, saved_at: at(1) }],
    profiles: [ALICE, BOB, CARL, DORA].map((id) => ({ id, handle: id.slice(0, 5), name: id.slice(0, 5), avatar_url: null, is_private: false, account_status: "active" })),
    message_translations: [], user_friendships: [], memories: [],
  };
}

const VIEWS: Array<[string, Block[], FakeDbOptions]> = [
  ["BOB blocked ALICE", [{ blocker_id: BOB, blocked_id: ALICE }], {}],
  ["ALICE blocked BOB", [{ blocker_id: ALICE, blocked_id: BOB }], {}],
  ["block state UNREADABLE", [], { errors: { blocks: { message: "blocks: timeout" } } }],
];

/**
 * `shows`: the surface serialises the location's text today (CARL must see it — the control that makes BOB's case
 * non-vacuous). The others carry ids, kinds and counts only; for them BOB's case pins that it stays that way.
 */
const SURFACES: Array<{ name: string; router: () => express.Router; method: "GET" | "POST"; path: string; body?: unknown; shows: boolean }> = [
  { name: "thread page (body + quoted reply)", router: () => messagingRouter, method: "GET", path: `/threads/${GROUP}/messages`, shows: true },
  { name: "inbox preview", router: () => messagingRouter, method: "GET", path: `/me/threads`, shows: true },
  { name: "saved messages", router: () => messagingRouter, method: "GET", path: `/me/saved-messages`, shows: true },
  { name: "edit history", router: () => messagingRouter, method: "GET", path: `/threads/${GROUP}/messages/${LOC}/edits`, shows: true },
  { name: "content drawer", router: () => kindsRouter, method: "GET", path: `/threads/${GROUP}/drawer`, shows: true },
  { name: "in-thread search", router: () => kindsRouter, method: "GET", path: `/threads/${GROUP}/search?q=Secret`, shows: true },
  { name: "layers", router: () => coordinationRouter, method: "GET", path: `/threads/${GROUP}/layers`, shows: true },
  { name: "catch-up", router: () => coordinationRouter, method: "GET", path: `/threads/${GROUP}/catch-up`, shows: false },
  { name: "safety mode", router: () => coordinationRouter, method: "GET", path: `/threads/${GROUP}/safety-mode`, shows: false },
  { name: "memory draft", router: () => memoryRouter, method: "POST", path: `/me/memory-drafts`, body: { messageId: LOC }, shows: false },
  { name: "trip chat (GET /trips/:tripId/chat)", router: () => groupChatRouter, method: "GET", path: `/trips/${TRIP}/chat`, shows: true },
  { name: "circle chat (GET /circles/:circleId/chat)", router: () => groupChatRouter, method: "GET", path: `/circles/${DORA}/chat`, shows: true },
];

it("the sender loses expired and malformed shares while untimed pins remain", async () => {
  const row = { id: LOC, sender_id: ALICE, msg_type: "location" };
  for (const deadline of [at(1), "invalid", null]) {
    const value = JSON.parse(LOC_BODY);
    value.payload.expiresAt = deadline;
    const body = JSON.stringify(value);
    const { rows } = await withholdLocationAcrossBlocks({}, ALICE, [{ ...row, body }]);
    if (deadline == null) assert.equal(rows[0].body, body);
    else {
      assert.deepEqual(leaks(rows[0].body), []);
      assert.match(rows[0].body, /Location shared, ended/);
    }
  }
});

const harnesses = new Map<express.Router, RouterHarness>();
before(async () => {
  for (const s of SURFACES) { const r = s.router(); if (!harnesses.has(r)) harnesses.set(r, await startRouter(r)); }
});
after(async () => { _setTestClient(null as any, false); for (const h of harnesses.values()) await h.close(); });

async function view(s: (typeof SURFACES)[number], viewer: string, blocks: Block[], opts: FakeDbOptions, kernelEnabled = true, expired = false) {
  const data = world(blocks);
  if (expired) {
    const body = LOC_BODY.replace(at(-60), at(1));
    for (const msg of data.messages as any[]) if (msg.msg_type === "location") msg.body = body;
    (data.message_edits[0] as any).previous_body = body;
  }
  data.feature_flags = [{ flag: 'memory_kernel_enabled', enabled: kernelEnabled }];
  const client = makeFakeClient(data, opts);
  attachTelegraphMemoryDraftFixture(client, client._store);
  _setTestClient(client as any, true);
  const r = await call(harnesses.get(s.router())!.base, s.method, s.path, viewer, s.body);
  // The memory draft's TITLE is written to the store, not only answered: read both.
  const stored = JSON.stringify((client as any)._store.memories ?? []);
  return { status: r.status, text: JSON.stringify(r.body) + stored, memories: client._store.memories ?? [] };
}
const refusesUnread = (s: (typeof SURFACES)[number], opts: FakeDbOptions) => s.path === `/circles/${DORA}/chat` && Boolean(opts.errors?.blocks); // who may sit in the circle chat is not known then; the inbox leaves that chat out and says so (circleChatDoors.test.ts)
const leaks = (text: string) => SECRETS.filter((x) => text.includes(x));

for (const s of SURFACES) {
  describe(`PR-TREL-5 — ${s.name}`, () => {
    it("expired shares retain no place for an unblocked viewer", async () => {
      const r = await view(s, CARL, [], {}, true, true);
      assert.ok(r.status < 300 || r.status === 404 || (s.name === "memory draft" && r.status === 503));
      assert.deepEqual(leaks(r.text), []);
      if (s.name.startsWith("thread page")) assert.match(r.text, /Location shared, ended/);
    });
    it(s.shows ? "CONTROL: an unblocked member (CARL) sees the location's text" : "CONTROL: the surface answers CARL (it carries no place text for anyone)", async () => {
      const r = await view(s, CARL, [{ blocker_id: BOB, blocked_id: ALICE }], {});
      assert.ok(r.status < 300, `${r.status} ${r.text.slice(0, 300)}`);
      if (s.shows) assert.ok(leaks(r.text).length > 0, `CARL should see it: ${r.text.slice(0, 400)}`);
    });
    for (const [why, blocks, opts] of VIEWS) {
      it(`${why}: BOB sees no label, approximate label, place id or coordinates`, async () => {
        const r = await view(s, BOB, blocks, opts);
        if (s.name === 'memory draft') {
          assert.equal(r.status, 503, 'an unavailable source refuses the transactional draft');
          assert.deepEqual(r.memories, [], 'a refused source leaves no durable private snapshot');
        } else if (refusesUnread(s, opts)) assert.equal(r.status, 503, r.text.slice(0, 300)); else assert.ok(r.status < 300 || r.status === 404, `${r.status} ${r.text.slice(0, 300)}`);
        assert.deepEqual(leaks(r.text), [], `${s.name} leaked to BOB (${why}): ${r.text.slice(0, 600)}`);
      });
    }
  });
}

describe('Memory draft on a deployment without the source writer', () => {
  it('refuses retryably and never falls back to an unlinked Memory', async () => {
    const surface = SURFACES.find(s => s.name === 'memory draft')!;
    const result = await view(surface, CARL, [], {}, false);
    assert.equal(result.status, 503);
    assert.deepEqual(result.memories, []);
    assert.deepEqual(leaks(result.text), []);
  });
});

describe("PR-TREL-5 — the sender and unblocked members keep full content on the thread page", () => {
  for (const viewer of [ALICE, CARL]) {
    it(`${viewer === ALICE ? "ALICE (sender)" : "CARL"} reads the exact coordinates`, async () => {
      const r = await view(SURFACES[0]!, viewer, [{ blocker_id: BOB, blocked_id: ALICE }], {});
      assert.deepEqual(leaks(r.text).sort(), [...SECRETS].sort());
    });
  }
  it("BOB's page shows the placeholder in place of the location, and the reply's quote is the placeholder too", async () => {
    const r = await view(SURFACES[0]!, BOB, [{ blocker_id: BOB, blocked_id: ALICE }], {});
    assert.ok(r.text.includes("Location shared, ended"));
    const body = JSON.parse(r.text.slice(0, r.text.lastIndexOf("[]")));
    const loc = body.messages.find((m: any) => m.id === LOC);
    assert.ok(loc, "the message is still there (the kind is kept)");
    assert.match(String(loc.body), /Location shared/);
  });
});

describe("PR-TREL-5 — cross-conversation search drops the row (the match was against the withheld place)", () => {
  for (const [why, blocks, opts] of VIEWS) {
    it(`${why}: no hit for BOB`, async () => {
      const r = await searchConversations(makeFakeClient(world(blocks), opts) as any, BOB, "Secret");
      assert.deepEqual(leaks(JSON.stringify(r)), []);
      assert.equal(JSON.stringify(r).includes(LOC), false);
    });
  }
  it("an expired place cannot be discovered by matching its previous label", async () => {
    const data = world([]);
    for (const message of data.messages as any[]) {
      if (message.msg_type === "location") message.body = LOC_BODY.replace(at(-60), at(1));
    }
    for (const viewer of [ALICE, CARL]) {
      const matches = await searchConversations(makeFakeClient(data) as any, viewer, "Secret");
      assert.deepEqual(leaks(JSON.stringify(matches)), []);
      assert.equal(JSON.stringify(matches).includes(LOC), false);
    }
  });
  it("CONTROL: CARL finds it", async () => {
    const r = await searchConversations(makeFakeClient(world([{ blocker_id: BOB, blocked_id: ALICE }])) as any, CARL, "Secret");
    assert.ok(JSON.stringify(r).includes(LOC), JSON.stringify(r).slice(0, 400));
  });
});

describe("PR-TREL-5 — the surfaces that carry NO body, pinned so they stay that way", () => {
  it("stream replay frames and the typed-message realtime event never select or publish a body", async () => {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const { dirname, join } = await import("node:path");
    const src = join(dirname(fileURLToPath(import.meta.url)), "..");
    const stream = readFileSync(join(src, "routes/telegraphStream.ts"), "utf8");
    for (const m of stream.matchAll(/\.from\("messages"\)\s*\.select\("([^"]*)"\)/g)) {
      assert.equal(/\bbody\b/.test(m[1]!), false, `stream replay selects a body: ${m[1]}`);
    }
    const env = readFileSync(join(src, "services/telegraph/threadEnvelopeWrites.ts"), "utf8");
    const ev = env.slice(env.indexOf('type: "message.created"'), env.indexOf('type: "message.created"') + 200);
    assert.equal(/\bbody\b/.test(ev), false, `the LOCATION write's realtime event carries a body: ${ev}`);
  });
});

describe("PR-TREL-5 — trip and circle chat doors: the placeholder for BOB, full content for the sender and unblocked members", () => {
  const doors = SURFACES.filter((s) => s.router() === groupChatRouter);
  const ids: Record<string, string> = { [`/trips/${TRIP}/chat`]: LOC_TRIP, [`/circles/${DORA}/chat`]: LOC_CIRCLE };
  it("blocks cannot be read: DORA still opens the chat of her own circle, where every coordinate is withheld", async () => {
    const r = await view(doors.find((s) => s.path === `/circles/${DORA}/chat`)!, DORA, [], { errors: { blocks: { code: "57014", message: "canceling statement due to statement timeout" } } });
    assert.equal(r.status, 200, r.text.slice(0, 300));
    assert.ok(r.text.includes(LOC_CIRCLE));
    assert.deepEqual(leaks(r.text), []);
  });
  for (const s of doors) {
    for (const viewer of [ALICE, CARL]) {
      it(`${s.name}: ${viewer === ALICE ? "ALICE (sender)" : "CARL"} reads the exact coordinates`, async () => {
        const r = await view(s, viewer, [{ blocker_id: BOB, blocked_id: ALICE }], {});
        assert.equal(r.status, 200, r.text.slice(0, 300));
        assert.deepEqual(leaks(r.text).sort(), [...SECRETS].sort());
      });
    }
    for (const [why, blocks, opts] of VIEWS.filter(([, , o]) => !refusesUnread(s, o))) {
      it(`${s.name}, ${why}: BOB answers 200 and the message is the placeholder (kind kept, no translation claim)`, async () => {
        const r = await view(s, BOB, blocks, opts);
        assert.equal(r.status, 200, r.text.slice(0, 300));
        const body = JSON.parse(r.text.slice(0, r.text.lastIndexOf("[]")));
        const loc = body.messages.find((m: any) => m.id === ids[s.path]);
        assert.ok(loc, "the message is still there");
        const placeholder = opts.errors?.blocks ? LOCATION_UNCHECKED_BODY : LOCATION_WITHHELD_BODY;
        assert.equal(loc.body, placeholder);
        assert.equal(loc.displayBody, placeholder);
        assert.equal(loc.translationStatus, null, "no translation read or claim for a withheld location");
      });
    }
    it(`${s.name}: a withheld location is not counted among the incoming rows a failed translation read is claimed for`, async () => {
      const r = await view(s, BOB, [{ blocker_id: BOB, blocked_id: ALICE }], { errors: { message_translations: { message: "translations: timeout" } } });
      assert.equal(r.status, 200, r.text.slice(0, 300));
      const body = JSON.parse(r.text.slice(0, r.text.lastIndexOf("[]")));
      const loc = body.messages.find((m: any) => m.id === ids[s.path]);
      assert.equal(loc.body, LOCATION_WITHHELD_BODY);
      assert.equal(loc.translationStatus, null, JSON.stringify(loc));
    });
  }
});

describe("PR-TREL-5 — the placeholder's precision word is withheld too", () => {
  for (const [path, pick] of [
    [`/threads/${GROUP}/messages`, (b: any) => b.messages.find((m: any) => m.id === LOC)],
    [`/me/threads`, (b: any) => b.threads.find((t: any) => t.id === GROUP)?.lastMessagePreview],
  ] as const) {
    it(`${path}: BOB's row says "area", CARL's says "exact"`, async () => {
      const s = SURFACES.find((x) => x.path === path)!;
      const bob = await view(s, BOB, [{ blocker_id: BOB, blocked_id: ALICE }], {});
      const carl = await view(s, CARL, [{ blocker_id: BOB, blocked_id: ALICE }], {});
      const rowOf = (t: string) => pick(JSON.parse(t.slice(0, t.lastIndexOf("[]"))));
      assert.equal(rowOf(carl.text)?.subtype, "exact", `control: ${carl.text.slice(0, 400)}`);
      assert.equal(rowOf(bob.text)?.subtype, "area", bob.text.slice(0, 400));
    });
  }
});

describe("PR-TREL-5 — a block read that THROWS withholds (fail closed), not only one that resolves with an error", () => {
  it("withholdLocationAcrossBlocks: every other sender's location becomes the placeholder", async () => {
    const throwing = { from() { throw new Error("blocks: connection reset"); } };
    const rows = [
      { id: LOC, sender_id: ALICE, msg_type: "location", subtype: "exact", body: LOC_BODY },
      { id: REPLY, sender_id: BOB, msg_type: "location", subtype: "exact", body: LOC_BODY },
    ];
    const r = await withholdLocationAcrossBlocks(throwing, BOB, rows);
    assert.deepEqual([...r.withheld], [LOC]);
    assert.equal(r.rows[0]!.body, LOCATION_UNCHECKED_BODY);
    assert.equal(r.rows[0]!.subtype, "area");
    assert.equal(r.rows[1]!.body, LOC_BODY, "the viewer's own location is never withheld");
  });
  it("says that a share has ended only when that is known, and is no destination for a map either way", async () => {
    const unread = { from() { throw new Error("blocks: connection reset"); } };
    const over = LOC_BODY.replace(at(-60), at(1)), lasting = LOC_BODY.replace(JSON.stringify(at(-60)), "null");
    const shown = async (body: string) => JSON.parse(String((await withholdLocationAcrossBlocks(unread, BOB, [{ id: LOC, sender_id: ALICE, msg_type: "location", body }])).rows[0]!.body)).payload;
    for (const body of [LOC_BODY, lasting]) assert.equal((await shown(body)).label, "Location shared");
    assert.equal((await shown(over)).label, "Location shared, ended");
    for (const body of [LOC_BODY, lasting, over]) assert.ok(Date.parse((await shown(body)).expiresAt) < NOW);
  });
});
