/**
 * census-telegraph §45d.3 — "Recorded, not fixed here — the same identity reaches
 * the same blocked viewer elsewhere." Fixed here.
 *
 * The conversation header withholds the other person's handle, name and avatar
 * across a block in either direction (re-verification 4). `GET /me/threads` and
 * `GET /threads/:threadId/messages` did not: both build identities with the
 * service client, which bypasses `profiles_select`, so inside the very DM whose
 * header hid the blocker, the inbox row and every message row still carried
 * their handle and current avatar — and a reply quoting them, their name.
 *
 * WHAT IS EXERCISED: the real messaging router over the certification harness.
 * A DM between ALICE (the viewer) and BOB, a group thread with BOB and CARL, a
 * message from each, and a reply by ALICE quoting BOB. Each direction of a
 * block, an unreadable block read (both halves), and the controls.
 *
 * Run: node --import tsx/esm --test src/test/telegraphIdentityAcrossBlocks.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { _setTestClient } from "../lib/http.js";
import messagingRouter from "../routes/messaging.js"; import groupChatRouter from "../routes/groupChat.js";
import { identityWithheldAcrossBlocks, IDENTITY_BLOCK_CHUNK } from "../services/telegraph/identityAcrossBlocks.js";
import { makeFakeClient, startRouter, call, resetFakeIds, type InjectedError, type RouterHarness } from "./telegraphCertificationHarness.js";

const ALICE = "aaaaaaaa-0000-4000-8000-000000000001"; // the viewer
const BOB = "bbbbbbbb-0000-4000-8000-000000000002";
const CARL = "cccccccc-0000-4000-8000-000000000003";
const DM = "00000000-0000-4000-8000-00000000000a";
const GROUP = "00000000-0000-4000-8000-00000000000b";
const M_BOB = "11111111-0000-4000-8000-000000000001";
const M_ALICE_REPLY = "11111111-0000-4000-8000-000000000002";
const M_CARL = "11111111-0000-4000-8000-000000000003";
const BOB_AVATAR = "https://cdn.example/bob-new-avatar.jpg";

type Block = { blocker_id: string; blocked_id: string };

const PROFILES: Record<string, { id: string; handle: string; name: string; avatar_url: string | null; show_name: boolean }> = {
  [ALICE]: { id: ALICE, handle: "alice", name: "Alice", avatar_url: null, show_name: true },
  [BOB]: { id: BOB, handle: "bob", name: "Bob", avatar_url: BOB_AVATAR, show_name: true },
  [CARL]: { id: CARL, handle: "carl", name: "Carl", avatar_url: null, show_name: true },
};

// `profile` on a message row models PostgREST's embed (`profile:profiles!messages_sender_id_fkey(…)`),
// which the harness's fake does not resolve: it returns the stored row whole.
const msg = (id: string, thread: string, sender: string, at: string, body: string, replyTo: string | null = null) => ({
  id, thread_id: thread, sender_id: sender, body, created_at: at, deleted_at: null, edited_at: null,
  original_language: "en", msg_type: "text", subtype: null, media_url: null, media_type: null,
  media_thumbnail_url: null, media_duration_seconds: null, reply_to_id: replyTo, profile: { ...PROFILES[sender] },
});

function seed(blocks: Block[] = []): Record<string, any[]> {
  const member = (thread: string, user: string) => ({
    thread_id: thread, user_id: user, role: "member", joined_at: "2026-01-01T00:00:00.000Z", left_at: null,
    last_read_at: null, muted_at: null, archived_at: null, visible_from_at: null,
  });
  const thread = (id: string, type: string, at: string) => ({
    id, thread_type: type, trip_id: null, circle_owner_id: null, title: null, status: "active", is_e2ee: false,
    created_at: "2026-01-01T00:00:00.000Z", updated_at: at, last_message_at: at,
  });
  return {
    feature_flags: [],
    profiles: Object.values(PROFILES).map((p) => ({ ...p })),
    // Every name is opted in, so a withheld name is the block's doing, not the display-name rule's.
    profile_privacy_settings: [ALICE, BOB, CARL].map((user_id) => ({ user_id, show_real_name: true })),
    user_privacy_settings: [],
    blocks,
    message_threads: [thread(DM, "direct", "2026-03-11T00:02:00.000Z"), thread(GROUP, "circle", "2026-03-11T00:03:00.000Z")],
    message_thread_members: [member(DM, ALICE), member(DM, BOB), member(GROUP, ALICE), member(GROUP, BOB), member(GROUP, CARL)],
    messages: [
      msg(M_BOB, DM, BOB, "2026-03-11T00:01:00.000Z", "see you at nine"),
      msg(M_ALICE_REPLY, DM, ALICE, "2026-03-11T00:02:00.000Z", "ok!", M_BOB),
      msg(M_CARL, GROUP, CARL, "2026-03-11T00:03:00.000Z", "hello group"),
    ],
    message_translations: [],
    message_requests: [],
    message_reactions: [],
    trips: [],
    trip_members: [],
  };
}

const BLOCKS_DOWN: InjectedError = { message: "blocks: permission denied", code: "42501" };

let harness: RouterHarness;
function use(state: Record<string, any[]>, errors?: Record<string, InjectedError>) {
  _setTestClient(makeFakeClient(state, errors ? { errors } : undefined), true);
}
before(async () => { harness = await startRouter(messagingRouter); });
after(async () => { _setTestClient(null, false); await harness.close(); });
beforeEach(() => resetFakeIds());

async function inbox(): Promise<{ members: (thread: string) => any[]; wire: string }> {
  const r = await call(harness.base, "GET", "/me/threads", ALICE);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const threads = r.body.threads as any[];
  return { members: (t) => (threads.find((x) => x.id === t)?.otherMembers ?? []) as any[], wire: JSON.stringify(r.body) };
}

async function thread(t: string, query = ""): Promise<{ byId: (id: string) => any; wire: string }> {
  const r = await call(harness.base, "GET", `/threads/${t}/messages${query}`, ALICE);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const rows = (r.body.messages ?? r.body) as any[];
  return { byId: (id) => rows.find((m) => m.id === id), wire: JSON.stringify(r.body) };
}

const BLOCKED_EITHER_WAY: Array<[string, Block[]]> = [
  ["BOB blocked ALICE", [{ blocker_id: BOB, blocked_id: ALICE }]],
  ["ALICE blocked BOB", [{ blocker_id: ALICE, blocked_id: BOB }]],
];

describe("§45d.3 — GET /me/threads: no member identity across a block", () => {
  it("CONTROL: no block — BOB's handle and avatar are shown (the case is live)", async () => {
    use(seed());
    const { members } = await inbox();
    const bob = members(DM).find((m) => m.id === BOB);
    assert.ok(bob, "BOB is listed in the DM");
    assert.equal(bob.handle, "bob");
    assert.equal(bob.avatarUrl, BOB_AVATAR);
  });

  for (const [why, blocks] of BLOCKED_EITHER_WAY) {
    it(`${why}: BOB stays listed by id, with no handle, name or avatar — in every thread`, async () => {
      use(seed(blocks));
      const { members, wire } = await inbox();
      for (const t of [DM, GROUP]) {
        const bob = members(t).find((m) => m.id === BOB);
        assert.ok(bob, `${t}: BOB's id was dropped (the id stays; the identity does not)`);
        assert.equal(bob.handle, null, `${t}: handle crossed the block`);
        assert.equal(bob.name, null, `${t}: name crossed the block`);
        assert.equal(bob.avatarUrl, null, `${t}: avatar crossed the block`);
      }
      assert.ok(!wire.includes(BOB_AVATAR), "BOB's avatar URL is on the wire");
      // Scoped: CARL, who is in no block, keeps his identity in the same response.
      assert.equal(members(GROUP).find((m) => m.id === CARL)?.handle, "carl");
    });
  }

  it("an unreadable block read: the inbox is still served, and nobody's identity is (could not check ≠ no block)", async () => {
    use(seed(), { blocks: BLOCKS_DOWN });
    const { members, wire } = await inbox();
    assert.ok(members(DM).length > 0, "the conversations themselves are not block-scoped and stay");
    for (const t of [DM, GROUP]) for (const m of members(t)) assert.equal(m.handle, null, `${t}/${m.id}`);
    assert.ok(!wire.includes(BOB_AVATAR));
  });
});

describe("§45d.3 — GET /threads/:threadId/messages: no sender identity across a block", () => {
  it("CONTROL: no block — BOB's row carries his handle, name and avatar", async () => {
    use(seed());
    const { byId } = await thread(DM);
    assert.equal(byId(M_BOB).senderHandle, "bob");
    assert.equal(byId(M_BOB).senderName, "Bob");
    assert.equal(byId(M_BOB).senderAvatarUrl, BOB_AVATAR);
  });

  // The quote is read by its own query. `?limit=1` keeps BOB's quoted message OFF the page, so
  // the quote path is exercised on its own and not through the page's already-withheld row (the
  // harness hands back stored rows by reference).
  it("CONTROL: no block — ALICE's reply quotes BOB by name", async () => {
    use(seed());
    const { byId } = await thread(DM, "?limit=1");
    assert.equal(byId(M_BOB), undefined, "the quoted message must be off the page for this case to test the quote read");
    assert.equal(byId(M_ALICE_REPLY).replyToSenderName, "Bob");
  });

  for (const [why, blocks] of BLOCKED_EITHER_WAY) {
    it(`${why}: the quote of BOB's message does not name him (neither name nor @handle)`, async () => {
      use(seed(blocks));
      const { byId } = await thread(DM, "?limit=1");
      assert.equal(byId(M_BOB), undefined);
      assert.equal(byId(M_ALICE_REPLY).replyToSenderName, null);
      assert.ok(byId(M_ALICE_REPLY).replyToBody, "the quoted text itself is not block-scoped");
    });
  }

  for (const [why, blocks] of BLOCKED_EITHER_WAY) {
    it(`${why}: BOB's rows keep senderId but lose handle, name and avatar; the quote loses his name`, async () => {
      use(seed(blocks));
      const { byId, wire } = await thread(DM);
      const row = byId(M_BOB);
      assert.equal(row.senderId, BOB);
      assert.equal(row.senderHandle, null, "handle crossed the block");
      assert.equal(row.senderName, null, "name crossed the block");
      assert.equal(row.senderAvatarUrl, null, "avatar crossed the block");
      assert.equal(byId(M_ALICE_REPLY).replyToSenderName, null, "the quoted sender's name crossed the block");
      assert.ok(!wire.includes(BOB_AVATAR), "BOB's avatar URL is on the wire");
      // The viewer's own identity is never withheld from her.
      assert.equal(byId(M_ALICE_REPLY).senderHandle, "alice");
    });
  }

  it("an unreadable block read withholds every other sender's identity and still serves the thread", async () => {
    use(seed(), { blocks: BLOCKS_DOWN });
    const { byId, wire } = await thread(DM);
    assert.equal(byId(M_BOB).body ?? byId(M_BOB).displayBody, "see you at nine", "the messages are not block-scoped");
    assert.equal(byId(M_BOB).senderHandle, null);
    assert.equal(byId(M_ALICE_REPLY).replyToSenderName, null);
    assert.equal(byId(M_ALICE_REPLY).senderHandle, "alice");
    assert.ok(!wire.includes(BOB_AVATAR));
  });
});

// the trip chat and the circle chat have a second reader of the same rows (routes/groupChat.ts).
describe("routes/groupChat.ts: no sender identity across a block in the trip chat and the circle chat", () => {
  const TRIP = "00000000-0000-4000-8000-00000000000c";
  let chats: RouterHarness;
  before(async () => { chats = await startRouter(groupChatRouter); });
  after(async () => { await chats.close(); });

  /** ALICE, BOB and CARL share the trip and `owner`'s circle; each chat holds one message from every one of them. */
  function groupSeed(owner: string, blocks: Block[] = []): Record<string, any[]> {
    const state = seed(blocks);
    const rows = (threadId: string, n: number) => [ALICE, BOB, CARL].map((sender, i) =>
      msg(`22222222-0000-4000-8000-0000000000${n}${i}`, threadId, sender, `2026-03-11T00:0${i}:00.000Z`, `from ${PROFILES[sender].handle}`));
    const base = { status: "active", is_e2ee: false, title: "Chat", created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z", last_message_at: null };
    return {
      ...state,
      trips: [{ id: TRIP, title: "Trip", destination_city: "Lisbon", owner_id: ALICE }],
      trip_members: [ALICE, BOB, CARL].map((user_id) => ({ trip_id: TRIP, user_id, role: user_id === ALICE ? "owner" : "member", status: "accepted" })),
      circle_memberships: [ALICE, BOB, CARL].filter((id) => id !== owner).map((other_id) => ({ user_id: owner, other_id })),
      circle_invites: [],
      message_threads: [
        { ...base, id: DM, thread_type: "trip", trip_id: TRIP, circle_owner_id: null },
        { ...base, id: GROUP, thread_type: "circle", trip_id: null, circle_owner_id: owner },
      ],
      message_thread_members: [DM, GROUP].flatMap((thread_id) => [ALICE, BOB, CARL].map((user_id) => ({
        thread_id, user_id, role: "member", joined_at: "2026-01-01T00:00:00.000Z", left_at: null, last_read_at: null, muted_at: null, archived_at: null, visible_from_at: null,
      }))),
      messages: [...rows(DM, 1), ...rows(GROUP, 2)],
    };
  }

  async function senders(path: string): Promise<{ of: (id: string) => any; wire: string }> {
    const r = await call(chats.base, "GET", path, ALICE);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return { of: (id) => (r.body.messages as any[]).find((m) => m.senderId === id), wire: JSON.stringify(r.body) };
  }

  const CHATS: Array<[string, string, string]> = [
    ["trip chat", CARL, `/trips/${TRIP}/chat`],
    ["circle chat of a third person", CARL, `/circles/${CARL}/chat`],
    ["the viewer's own circle chat", ALICE, `/circles/${ALICE}/chat`],
  ];
  for (const [name, owner, path] of CHATS) {
    it(`${name}: CONTROL, no block: every sender is named`, async () => {
      use(groupSeed(owner));
      const { of } = await senders(path);
      assert.deepEqual([of(BOB).senderHandle, of(BOB).senderName, of(BOB).senderAvatarUrl], ["bob", "Bob", BOB_AVATAR]);
      assert.equal(of(CARL).senderHandle, "carl");
    });
    for (const [why, blocks] of BLOCKED_EITHER_WAY) {
      it(`${name}: ${why}: BOB's message stays, with his id and without his handle, name or photo`, async () => {
        use(groupSeed(owner, blocks));
        const { of, wire } = await senders(path);
        assert.equal(of(BOB).body, "from bob", "the message itself is not block-scoped");
        assert.deepEqual([of(BOB).senderHandle, of(BOB).senderName, of(BOB).senderAvatarUrl], [null, null, null]);
        assert.ok(!wire.includes(BOB_AVATAR), "BOB's photo is on the wire");
        assert.deepEqual([of(CARL).senderHandle, of(CARL).senderName], ["carl", "Carl"], "a third person keeps their name");
        assert.equal(of(ALICE).senderHandle, "alice");
      });
    }
  }
  for (const [name, owner, path] of CHATS.filter(([, owner, path]) => path.startsWith("/trips") || owner === ALICE)) {
    it(`${name}: blocks that cannot be read: nobody but the viewer is named`, async () => {
      use(groupSeed(owner), { blocks: BLOCKS_DOWN });
      const { of, wire } = await senders(path);
      for (const id of [BOB, CARL]) assert.deepEqual([of(id).senderHandle, of(id).senderName, of(id).senderAvatarUrl], [null, null, null], id);
      assert.equal(of(ALICE).senderHandle, "alice");
      assert.ok(!wire.includes(BOB_AVATAR));
    });
  }
  // The line that a crew call started carries its starter's name in its TEXT (lib/calls/callSignaling.ts).
  it("the line that BOB started a crew call does not name him across a block, on the page, in the inbox or in the trip chat", async () => {
    const line = (id: string, sender: string, at: string) => ({ ...msg(id, DM, sender, at, `@${PROFILES[sender].handle} started a Crew Call.`), msg_type: "system", subtype: "call_started" });
    const NAMELESS = "A crew member started a Crew Call.";
    const read = async (blocks: Block[], down = false) => {
      const state = groupSeed(CARL, blocks);
      state.messages = [line(M_CARL, CARL, "2026-03-11T00:04:00.000Z"), line(M_BOB, BOB, "2026-03-11T00:05:00.000Z")];
      use(state, down ? { blocks: BLOCKS_DOWN } : undefined);
      const page = await thread(DM), trip = await senders(`/trips/${TRIP}/chat`), all = await call(harness.base, "GET", "/me/threads", ALICE);
      assert.deepEqual([page.byId(M_BOB).subtype, page.byId(M_CARL).subtype], ["call_started", "call_started"], "it stays the line of a call");
      return {
        bob: [page.byId(M_BOB).body, trip.of(BOB).body, all.body.threads.find((t: any) => t.id === DM).lastMessagePreview.displayBody],
        carl: [page.byId(M_CARL).body, trip.of(CARL).body],
      };
    };
    const carl = Array(2).fill("@carl started a Crew Call.");
    assert.deepEqual(await read([]), { bob: Array(3).fill("@bob started a Crew Call."), carl }, "control: no block");
    for (const [why, blocks] of BLOCKED_EITHER_WAY) assert.deepEqual(await read(blocks), { bob: Array(3).fill(NAMELESS), carl }, why);
    assert.deepEqual(await read([], true), { bob: Array(3).fill(NAMELESS), carl: Array(2).fill(NAMELESS) }, "unread blocks");
  });
  it("the edits of that line: the same words, not the text of a withheld place", async () => {
    const NAMELESS = "A crew member started a Crew Call.", NAMED = "@bob started a Crew Call.";
    const read = async (blocks: Block[], down = false) => {
      const state = seed(blocks);
      state.messages = [{ ...msg(M_BOB, DM, BOB, "2026-03-11T00:05:00.000Z", NAMED), msg_type: "system", subtype: "call_started" }];
      state.message_edits = [{ id: "e1", message_id: M_BOB, editor_id: BOB, previous_body: "@bob started a call.", edited_at: "2026-03-11T00:06:00.000Z" }];
      use(state, down ? { blocks: BLOCKS_DOWN } : undefined);
      const r = await call(harness.base, "GET", `/threads/${DM}/messages/${M_BOB}/edits`, ALICE);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.doesNotMatch(JSON.stringify(r.body), blocks.length || down ? /@bob|LOCATION/ : /LOCATION/);
      return [r.body.currentBody, r.body.versions.length, r.body.versions.map((v: any) => Object.values(v).includes(NAMELESS))];
    };
    assert.deepEqual(await read([]), [NAMED, 1, [false]], "control: no block");
    for (const [why, blocks] of BLOCKED_EITHER_WAY) assert.deepEqual(await read(blocks), [NAMELESS, 1, [true]], why);
    assert.deepEqual(await read([], true), [NAMELESS, 1, [true]], "unread blocks");
  });
  it("circle chat of a third person: blocks that cannot be read: the door does not open, so nobody is named", async () => {
    use(groupSeed(CARL), { blocks: BLOCKS_DOWN });
    const r = await call(chats.base, "GET", `/circles/${CARL}/chat`, ALICE);
    assert.equal(r.status, 503, JSON.stringify(r.body));
    assert.ok(!JSON.stringify(r.body).includes("bob"));
  });
});

describe("identityWithheldAcrossBlocks — the shared reader", () => {
  it("asks in chunks, and one unreadable chunk makes the whole answer unreadable", async () => {
    const ids = Array.from({ length: IDENTITY_BLOCK_CHUNK + 5 }, (_, i) => `dddddddd-0000-4000-8000-${String(i).padStart(12, "0")}`);
    const ok = await identityWithheldAcrossBlocks(makeFakeClient({ blocks: [{ blocker_id: ids[IDENTITY_BLOCK_CHUNK + 1], blocked_id: ALICE }] }), ALICE, ids);
    assert.equal(ok.unreadable, false);
    assert.equal(ok.withhold(ids[IDENTITY_BLOCK_CHUNK + 1]), true, "a block in the SECOND chunk was missed");
    assert.equal(ok.withhold(ids[0]), false);
    assert.equal(ok.withhold(ALICE), false, "the viewer's own identity is never withheld");
    const down = await identityWithheldAcrossBlocks(
      makeFakeClient({ blocks: [] }, { errors: { blocks: { ...BLOCKS_DOWN, afterOps: 2 } } }), ALICE, ids);
    assert.equal(down.unreadable, true, "a failure in the second chunk was ignored");
    assert.equal(down.withhold(ids[0]), true);
  });
});
