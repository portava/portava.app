/**
 * CB111 — every door of a circle's chat, for a person who still has an open row in it across a block with the owner.
 *
 * The row is open because a clean-up failed or because the block is older than the clean-up. At each door the person must
 * get the answer of somebody who was never in the chat, and while the blocks cannot be read an answer that may be
 * repeated: never the messages, and never "not a member".
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *   node --import tsx/esm --test src/test/circleChatDoors.test.ts
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _clearTestClient, _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { withoutBlockedSeats } from "../lib/circleSeat.js";
import { makeCallGateway } from "../lib/calls/callGatewayAdapter.js";
import { authorizeMediaAccess } from "../lib/mediaAccess.js";
import { LEFT_CONVERSATION, THREAD_SAFETY_SOURCE, leftTheConversation } from "../lib/pushRetrySafety.js";
import { reporterCanSeeMessage } from "../lib/reportTargetAccess.js";
import { publishToThread, subscribe } from "../lib/telegraphEvents.js";
import { allowTelegraphHeader } from "../services/passport/PassportConsumerAccess.js";
import { notifyCoordinationAct } from "../services/telegraph/coordinationNotifications.js";
import { readLiveMessageSource } from "../services/telegraph/memorySource.js";
import { notifyNewMessage } from "../services/telegraph/messageNotifications.js";
import { notifySafetySignal } from "../services/telegraph/safetyNotifications.js";
import { readThreadNotificationStates } from "../services/telegraph/threadNotificationState.js";
import { configuredStorageOrigin } from "../lib/mediaUrl.js"; import { readSequenceResume } from "../services/telegraphStreamSequenceResume.js";
import { activeMediaAccountRead } from "./helpers/mediaAccountReadFixture.js";
import { ANA, BEN, CAM, DAN, DIRECTIONS, JOINED, world, type Row, type World } from "./helpers/circleWorld.js";
import { databaseReaders, databaseReadersUsed, migrations, readers, namesOf, readsOf, serverCode } from "./helpers/tableReaders.js";

const CHAT = "12345678-1111-4111-8111-111111111111", TRIP_CHAT = "87654321-1111-4111-8111-111111111111";
const MSG = "99999999-1111-4111-8111-111111111111", MINE = "99999999-2222-4222-8222-222222222222";
const PLACE = "99999999-3333-4333-8333-333333333333";
const FILES = `${configuredStorageOrigin()}/storage/v1/object/public/post-media`;
const SECRET = "meet at the red door";

/** Ben has an open row in the chat of Ana's circle, where Cam wrote. */
function chatWorld(over: Parameters<typeof world>[0] = {}) {
  // The database functions know who has an open row, and nothing about blocks.
  const w = world({ rpc: (name, args) => {
    const inside = w.open(BEN), of = (data: Row) => ({ data, error: null });
    if (name === "telegraph_ack_message") return of(inside ? { outcome: "acknowledged", advanced: true, sequence: "1", lastReadAt: null, seenMessageIds: [] } : { outcome: "not_found" });
    if (name === "telegraph_can_read_forward_media") return of(inside as any);
    if (/account/.test(name)) return activeMediaAccountRead(name, args as any) as Row;
    if (/outcome/.test(name)) return inside ? of({ response: null }) : { data: null, error: { code: "P0001", message: "not found" } };
    return { data: null, error: { code: "PGRST202", message: "no function" } };
  }, ...over });
  w.join(BEN);
  w.tables.trips = [{ id: PLACE, owner_id: ANA }];
  w.tables.trip_members = [BEN, CAM, DAN].map(user_id => ({ trip_id: PLACE, user_id, status: "accepted", role: "member" }));
  w.tables.message_threads = [
    { id: CHAT, thread_type: "circle", circle_owner_id: ANA, trip_id: null, is_e2ee: false, status: "active", created_at: JOINED, updated_at: JOINED },
    { id: TRIP_CHAT, thread_type: "trip", circle_owner_id: null, trip_id: PLACE, is_e2ee: false, status: "active", created_at: JOINED, updated_at: JOINED },
  ];
  for (const seat of w.tables.message_thread_members!) Object.assign(seat, { thread_id: CHAT, muted_at: null, muted_until: null, notification_level: "ALL" });
  const at = "2026-12-20T10:00:00.000Z";
  w.tables.messages = [[MSG, CAM, SECRET], [MINE, BEN, "ben was here"]].map(([id, sender_id, body], i) => ({
    id, thread_id: CHAT, sender_id, body, msg_type: "text", subtype: null, created_at: at, deleted_at: null, unsent_at: null, edited_at: null, sequence: i + 1,
  }));
  w.tables.saved_messages = [{ id: "s", user_id: BEN, message_id: MSG, created_at: at }];
  // Every feature is on, and no stop is engaged.
  w.tables.feature_flags = Object.assign([], { filter: (asked: (r: Row) => boolean) => [{ enabled: !["disable_messaging", "disable_media_uploads"].some((flag) => asked({ flag })) }] });
  return w;
}

let server: http.Server, base = "";
const log = { error() {}, warn() {}, info() {}, debug() {}, child: () => log };
before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = log; next(); });
  for (const name of [
    "server/telegraph/commandRoute", "server/telegraph/capabilityRoute", "server/telegraph/searchRoute", "server/telegraph/readReceiptsRoute", "routes/messaging", "routes/groupChat",
    ...["Chat", "Stream", "Lifecycle", "Kinds", "Coordination", "SharedContext", "Forward", "Memory", "LinkPreview", "Share", "Groups", "NotificationPolicy", "Archive"].map((n) => `routes/telegraph${n}`),
  ]) app.use((await import(`../${name}.js`)).default);
  await new Promise<void>((done) => { server = app.listen(0, "127.0.0.1", () => done()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => { server.close(); _clearTestClient(); _setTestServiceClient(null); });

async function call(w: World, who: string, [method, path, body]: readonly [string, string, Row?]) {
  w.as(who); _setTestClient(w.sc, true); _setTestServiceClient(w.sc);
  w.writes.length = 0;
  const r = await fetch(`${base}${path}`, { method, headers: { authorization: "Bearer t", "content-type": "application/json" }, body: body && JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, text };
}
const T = `/threads/${CHAT}`;
const DOORS: ReadonlyArray<readonly [string, string, Row?]> = [
  ["GET", `${T}/messages`], ["POST", `${T}/messages`, { body: "hi" }], ["POST", `${T}/read`, {}], ["POST", `${T}/e2ee`, {}],
  ["POST", `${T}/media`, { mediaUrl: `${FILES}/${BEN}/a.jpg`, mediaType: "image" }],
  ["PATCH", `${T}/messages/${MINE}`, { body: "new" }], ["GET", `${T}/messages/${MSG}/edits`], ["PATCH", `${T}/mute`, { muted: true }],
  ["POST", `${T}/messages/${MSG}/save`], ["POST", `/messages/${MSG}/translate/retry`], ["GET", "/me/threads"], ["GET", "/me/unread-counts"], ["GET", "/me/saved-messages"],
  ["PATCH", `/messages/${MINE}`, { body: "new" }], ["DELETE", `/messages/${MINE}`],
  ["GET", `${T}/telegraph/suggestions`], ["POST", `${T}/typing`, { typing: true }],
  ["GET", `${T}/receipts?messageIds=${MSG}`], ["POST", `${T}/delivered`, { upToMessageId: MSG }], ["POST", `${T}/messages/${MINE}/unsend`], ["POST", `${T}/seen`, { upToMessageId: MSG }],
  ["GET", `${T}/drawer`], ["GET", `${T}/search?q=door`], ["GET", "/telegraph/search?q=door"], ["GET", `${T}/ask?q=door`],
  ["GET", `${T}/coordination`], ["GET", `${T}/announcements`], ["GET", `${T}/layers`], ["GET", `${T}/catch-up`], ["GET", `${T}/safety-mode`], ["GET", "/me/commitments"], ["GET", "/me/coordination-sessions"],
  ["GET", `${T}/shared-context`], ["GET", `${T}/conversation-header`], ["POST", `${T}/share`, { objectType: "PLACE", objectId: PLACE }],
  ["POST", `${T}/share-projections`, { refs: [{ objectType: "PLACE", objectId: PLACE }] }], ["POST", `${T}/forward`, { sourceMessageId: MSG }], ["POST", `/threads/${TRIP_CHAT}/forward`, { sourceMessageId: MSG }],
  ["POST", "/me/memory-drafts", { messageId: MSG }], ["GET", `${T}/recap`], ["GET", `${T}/plans/${PLACE}/outcome`], ["PUT", `${T}/plans/${PLACE}/outcome`, { response: "met" }],
  ["POST", `${T}/messages/${MINE}/link-preview`, { url: "https://x.test" }], ["GET", `${T}/link-previews?ids=${MSG}`],
  ["GET", `${T}/controls`], ["GET", `${T}/notification-policy`], ["PUT", `${T}/notification-policy`, { level: "MUTED" }], ["POST", `${T}/unarchive`],
  ["GET", `${T}/capabilities`], ["GET", `${T}/context-kernel`], ["GET", `${T}/read-receipts`],
  ["POST", "/telegraph/commands", { type: "ADD_REACTION", conversationId: CHAT, params: { messageId: MSG, emoji: "x" } }],
];
/** A stranger has a row nowhere: Ben without his row, so that the two answers differ in nothing else. */
const stranger = (over: Parameters<typeof world>[0] = {}) => { const w = chatWorld(over); w.tables.message_thread_members = w.tables.message_thread_members!.filter((r) => r.user_id !== BEN); return w; };

const down = { fail: (op: { table: string }) => op.table === "blocks" };
/** These say that they could not look by an empty answer that calls itself degraded, as they did before. */
const DEGRADED_INSTEAD_OF_503 = /\/search\?|\/ask\?|\/capabilities$/;

describe("a circle's chat by its thread id, across a block with the circle's owner", () => {
  for (const door of DOORS) {
    it(`${door[0]} ${door[1]}`, async () => {
      const outside = await call(stranger(), BEN, door);
      assert.notDeepEqual(await call(chatWorld(), BEN, door), outside, "control: without a block a member is not answered as a stranger");
      for (const [who, by, whom] of DIRECTIONS) {
        const w = chatWorld();
        w.block(by, whom);
        assert.deepEqual([await call(w, BEN, door), w.writes], [outside, []], who);
      }
      assert.ok(!outside.text.includes(SECRET));
      const w = chatWorld(down), unread = await call(w, BEN, door), body = JSON.parse(unread.text);
      assert.ok(!unread.text.includes(SECRET), "never the messages");
      assert.deepEqual(w.writes, []);
      if (DEGRADED_INSTEAD_OF_503.test(door[1])) assert.deepEqual([unread.status, body.degraded], [200, true]);
      else if (door[1] === "/me/unread-counts") assert.deepEqual([unread.status, body.messages, body.degraded.includes("messages")], [200, 0, true], "the other counts of the badge do not depend on this chat");
      else assert.deepEqual([unread.status, body.error, body.retryable], [503, "degraded_unavailable", true]);
    });
  }

  it("the thread that cannot be read: the same 503, never the messages", async () => {
    const r = await call(chatWorld({ fail: (op) => op.table === "message_threads" }), BEN, ["GET", `${T}/messages`]);
    assert.deepEqual([r.status, JSON.parse(r.text).retryable], [503, true]);
  });

  it("the owner and the other members read and write as before, also when the blocked person is the only other one", async () => {
    for (const alone of [false, true]) for (const who of alone ? [ANA] : [ANA, CAM]) {
      const w = chatWorld();
      if (alone) w.tables.message_thread_members = w.tables.message_thread_members!.filter((r) => r.user_id !== CAM);
      w.block(ANA, BEN);
      assert.ok((await call(w, who, ["GET", `${T}/messages`])).text.includes(SECRET));
      for (const door of [["POST", `${T}/messages`, { body: "hi" }], ["GET", "/me/threads"], ["POST", `${T}/typing`, { typing: true }]] as const) {
        const r = await call(w, who, door);
        assert.ok(r.status < 300, `${door[1]} ${r.status} ${r.text}`);
      }
      const caps = JSON.parse((await call(w, who, ["GET", `${T}/capabilities`])).text);
      assert.equal(caps.capabilities.canSendMessage, true);
    }
  });
});

describe("everything of one person at once, while the blocks cannot be read (one seat in Ana's circle)", () => {
  const THEIRS = "99999999-4444-4444-8444-444444444444", PLAN = "77777777-1111-4111-8111-111111111111";
  const day = (n: number) => new Date(Date.now() - n * 3_600_000).toISOString();
  const said = (body: object, msg_type: string) => ({ msg_type, body: JSON.stringify(body) });
  /** Ben also sits in a trip's chat, where Dan wrote; each of the two chats holds one row of every kind that is listed. */
  function manyChats(over: Parameters<typeof world>[0] = {}) {
    const w = chatWorld(over), seat = w.seat(BEN)!;
    w.tables.message_thread_members!.push(...[BEN, DAN].map((user_id) => ({ ...seat, thread_id: TRIP_CHAT, user_id })));
    for (const t of w.tables.message_threads!) Object.assign(t, { last_message_at: day(1) });
    w.tables.messages!.push({ ...w.tables.messages![0]!, id: THEIRS, thread_id: TRIP_CHAT, sender_id: DAN, body: "the door of the ferry", sequence: 7 });
    w.tables.saved_messages!.push({ id: "s2", user_id: BEN, message_id: THEIRS, created_at: day(1) });
    return w;
  }
  const LISTS: ReadonlyArray<readonly [string, (body: any) => string[]]> = [
    ["/me/threads", (b) => b.threads.map((t: Row) => t.id)],
    ["/me/saved-messages", (b) => b.saved.map((m: Row) => m.threadId)],
    ["/telegraph/search?q=door", (b) => b.hits.map((h: Row) => h.conversationId)],
  ];
  for (const [path, threadsIn] of LISTS) {
    it(`GET ${path}: the other chats are there, the circle's is not, and the answer says that something is missing`, async () => {
      const well = JSON.parse((await call(manyChats(), BEN, ["GET", path])).text);
      assert.deepEqual([threadsIn(well).sort(), well.degraded ?? false], [[CHAT, TRIP_CHAT], false], "control");
      const w = manyChats(down), r = await call(w, BEN, ["GET", path]), body = JSON.parse(r.text);
      assert.deepEqual([r.status, threadsIn(body)], [200, [TRIP_CHAT]], r.text);
      assert.deepEqual(body.degraded, path.includes("search") ? true : ["circle_chats"]);
      assert.ok(!r.text.includes(SECRET) && !r.text.includes(CHAT), "nothing of the circle's chat");
    });
  }

  it("the badge: counts the other chats, and names the messages as not fully counted", async () => {
    const count = async (w: World) => JSON.parse((await call(w, BEN, ["GET", "/me/unread-counts"])).text);
    const well = await count(manyChats()), cut = await count(manyChats(down));
    assert.deepEqual([well.degraded, cut.messages, cut.degraded.includes("messages")], [undefined, 1, true]);
  });

  it("the badge on a database without last_read_at: the second read of the chats is treated the same", async () => {
    const old = (over: Parameters<typeof world>[0]) => {
      const w = manyChats(over), { from } = w.sc;
      let first = true;
      w.sc.from = (table: string) => {
        if (table !== "message_thread_members" || !first) return from(table);
        first = false;
        const none = Promise.resolve({ data: null, error: { code: "42703", message: "no such column" } });
        const q: any = new Proxy({}, { get: (_t, k) => k === "then" ? none.then.bind(none) : () => q });
        return q;
      };
      return w;
    };
    const cut = await call(old(down), BEN, ["GET", "/me/unread-counts"]), body = JSON.parse(cut.text);
    assert.deepEqual([cut.status, body.messages, body.degraded.includes("messages")], [200, 1, true], cut.text);
    const lost = await call(old({ fail: (op) => op.table === "message_threads" && op.n === 1 }), BEN, ["GET", "/me/unread-counts"]);
    assert.deepEqual([lost.status, JSON.parse(lost.text).retryable], [503, true], lost.text);
  });

  for (const path of ["/me/commitments?scope=all", "/me/coordination-sessions"]) {
    it(`GET ${path}: looks through the other chat, and says that the list is not complete`, async () => {
      const looks = async (w: World) => { const r = await call(w, BEN, ["GET", path]), b = JSON.parse(r.text); return [r.status, b.threadsScanned, b.truncated, b.degraded]; };
      assert.deepEqual(await looks(manyChats()), [200, 2, false, undefined], "control");
      assert.deepEqual(await looks(manyChats(down)), [200, 1, true, ["circle_chats"]]);
    });
  }

  it("one seat only, in the circle: a 503 as before, never an empty list", async () => {
    for (const path of ["/me/threads", "/me/saved-messages", "/me/commitments", "/me/coordination-sessions"]) {
      assert.equal((await call(chatWorld(down), BEN, ["GET", path])).status, 503, path);
    }
  });

  it("no save is left to show: a 503, because an app would say that nothing is saved", async () => {
    const w = manyChats(down);
    // Dan's message is from before Ben came: his window does not hold it.
    Object.assign(w.tables.message_thread_members!.find((r) => r.thread_id === TRIP_CHAT && r.user_id === BEN)!, { visible_from_at: day(0), trip_return_from_at: day(0) });
    const r = await call(w, BEN, ["GET", "/me/saved-messages"]);
    assert.deepEqual([r.status, JSON.parse(r.text).retryable], [503, true], r.text);
  });

  it("the owner of the circle loses nothing: their own chat and the others are all there", async () => {
    const w = manyChats(down);
    w.tables.message_thread_members!.push({ ...w.seat(ANA)!, thread_id: TRIP_CHAT });
    const body = JSON.parse((await call(w, ANA, ["GET", "/me/threads"])).text);
    assert.deepEqual([body.threads.map((t: Row) => t.id).sort(), body.degraded], [[CHAT, TRIP_CHAT], undefined]);
  });

  it("whose chat it is cannot be read: a failed read for all of it, retryable, never a shorter list", async () => {
    for (const path of ["/me/threads", "/me/unread-counts", "/me/saved-messages", "/me/commitments", "/me/coordination-sessions"]) {
      const r = await call(manyChats({ fail: (op) => op.table === "message_threads" && op.n === 1 }), BEN, ["GET", path]);
      assert.deepEqual([r.status, JSON.parse(r.text).retryable], [503, true], path);
    }
  });

  it("the resume of the stream: the position in the circle's chat does not move, and it is named as not caught up", async () => {
    const cursors = new Map([[CHAT, 0], [TRIP_CHAT, 0]]);
    const well = await readSequenceResume(manyChats().sc, BEN, cursors);
    assert.ok(well.ok);
    assert.deepEqual(well.threads, { [CHAT]: { nextSequence: 2, hasMore: false }, [TRIP_CHAT]: { nextSequence: 7, hasMore: false } }, "control");
    // Nobody else wrote in the other chat, so that nothing has to be checked against the blocks there.
    const w = manyChats(down);
    w.tables.messages!.find((m) => m.id === THEIRS)!.sender_id = BEN;
    const cut = await readSequenceResume(w.sc, BEN, cursors);
    assert.ok(cut.ok);
    assert.deepEqual([cut.frames, cut.threads], [[], { [CHAT]: { nextSequence: 0, hasMore: true }, [TRIP_CHAT]: { nextSequence: 7, hasMore: false } }]);
  });
});

describe("the owner opens the chat of their own circle while blocks cannot be read", () => {
  const open = ["GET", `/circles/${ANA}/chat`] as const, repair = ["POST", `/circles/${ANA}/chat/sync`, {}] as const;
  const newcomer = (w: World) => { // Ben accepted, and no sync has seated him yet
    w.tables.message_thread_members = w.tables.message_thread_members!.filter((r) => r.user_id !== BEN);
    return w;
  };
  it("the chat opens, and nobody is added or taken out", async () => {
    const w = newcomer(chatWorld(down)), before = structuredClone(w.tables.message_thread_members);
    const r = await call(w, ANA, open);
    assert.deepEqual([r.status, JSON.parse(r.text).threadId, w.writes], [200, CHAT, []], r.text);
    assert.deepEqual(w.tables.message_thread_members, before);
    const well = newcomer(chatWorld());
    assert.deepEqual([(await call(well, ANA, open)).status, well.open(BEN)], [200, true], "control: with blocks readable the newcomer is seated");
  });
  it("no open row of the owner, or something else that fails: a 503 that may be repeated", async () => {
    const left = chatWorld(down);
    left.seat(ANA)!.left_at = JOINED;
    for (const w of [left, chatWorld({ fail: (op) => op.table === "circle_memberships" })]) {
      const r = await call(w, ANA, open);
      assert.deepEqual([r.status, JSON.parse(r.text).error, JSON.parse(r.text).retryable], [503, "degraded_unavailable", true], r.text);
    }
  });
  it("the repair of the chat did not happen: a 503 that may be repeated, not a success", async () => {
    const r = await call(chatWorld(down), ANA, repair);
    assert.deepEqual([r.status, JSON.parse(r.text).error, JSON.parse(r.text).retryable], [503, "degraded_unavailable", true], r.text);
    assert.equal((await call(chatWorld(), ANA, repair)).status, 200, "control");
  });
});

describe("what goes to the members of a circle's chat", () => {
  const audience = async (w: World) => {
    const got: string[] = [], stops = [ANA, BEN, CAM].map((id) => subscribe(id, () => { got.push(id); }));
    const outcome = await publishToThread(w.sc, CHAT, { type: "message.created", payload: { messageId: MSG } } as any);
    for (const stop of stops) stop();
    return [outcome, ...got.sort()];
  };
  const told = (notify: (w: World, deps: any) => Promise<unknown>) => async (w: World) => {
    const got: string[] = [];
    const r = await notify(w, { create: async (n: Row) => { got.push(n.userId ?? n.user_id); return null; }, route: async () => {} }) as Row;
    return [r.status, ...got.sort()];
  };
  const media = (path: string) => async (w: World) => {
    w.tables.feature_flags = []; // the canonical media records have an owner of their own
    Object.assign(w.tables.messages![0]!, { media_url: `${FILES}/${path}` });
    return [await authorizeMediaAccess(w.sc, BEN, "post-media", path)];
  };
  const act = { threadId: CHAT, messageId: MSG, nowMs: Date.parse("2026-12-20T10:00:01Z") };
  const ways: ReadonlyArray<readonly [string, (w: World) => Promise<unknown[]>, unknown[], unknown[], unknown[]]> = [
    ["realtime", audience, ["published", ANA, BEN, CAM], ["published", ANA, CAM], ["audience_unreadable"]],
    ["a message's notification", told((w, deps) => notifyNewMessage(w.sc, { ...act, senderId: CAM, msgType: "text" }, { deps })), ["notified", ANA, BEN], ["notified", ANA], ["refused"]],
    ["a coordination notification", told((w, deps) => notifyCoordinationAct(w.sc, { ...act, actorId: CAM, act: "ARRIVED" }, { deps })), ["notified", ANA, BEN], ["notified", ANA], ["refused"]],
    ["a request for help", told((w, deps) => notifySafetySignal(w.sc, { ...act, senderId: CAM, signal: "need_help" }, { deps, retryDelaysMs: [] })), ["notified", ANA, BEN], ["notified", ANA], ["refused"]],
    ["a call", async (w) => { const there = await makeCallGateway(w.sc).getThreadParticipants(CHAT); return Array.isArray(there) ? there.sort() : [there]; }, [ANA, BEN, CAM], [ANA, CAM], ["unreadable"]],
    ["the choice to be told", async (w) => { const r = await readThreadNotificationStates(w.sc, CHAT, [BEN, CAM]); return r.ok ? [...r.states.keys()].sort() : ["unreadable"]; }, [BEN, CAM], [CAM], ["unreadable"]],
    ["the profile header", async (w) => [(await allowTelegraphHeader(w.sc, CHAT, BEN, CAM) as Row).allowed], [true], [false], [false]],
    ["the missed messages", async (w) => { const r = await readSequenceResume(w.sc, BEN, new Map([[CHAT, 0]])); return r.ok ? r.frames.map((f) => f.id) : [r.reason]; }, [MSG], [], ["read_failed"]],
    ["the check of a repeated push", async (w) => [await leftTheConversation(w.sc, { user_id: BEN, source_type: THREAD_SAFETY_SOURCE, source_id: CHAT, event_type: "telegraph.sos" } as any).catch(() => "unreadable")], [null], [LEFT_CONVERSATION], ["unreadable"]],
    ["a report of a message", async (w) => { const r = await reporterCanSeeMessage(w.sc, BEN, MSG); return [r.ok || r.reason]; }, [true], ["not_visible"], ["unreadable"]],
    ["a message kept as a memory", async (w) => [(await readLiveMessageSource(w.sc, BEN, MINE).catch(() => "unreadable"))].map((r) => r === null || typeof r === "string" ? r : "shown"), ["shown"], [null], ["unreadable"]],
    ["the photo of a message", media(`${CAM}/photo.jpg`), [true], [false], [false]],
    ["the photo of a forwarded message", media(`${CAM}/telegraph-forwards/${MSG}/0`), [true], [false], [false]],
  ];
  for (const [name, ask, free, across, unread] of ways) {
    it(`${name}: not across a block, and to nobody while blocks are unreadable`, async () => {
      assert.deepEqual(await ask(chatWorld()), free, "control");
      for (const [who, by, whom] of DIRECTIONS) {
        const w = chatWorld();
        w.block(by, whom);
        assert.deepEqual(await ask(w), across, who);
      }
      assert.deepEqual(await ask(chatWorld(down)), unread);
    });
  }
});

describe("withoutBlockedSeats", () => {
  const reads = (w: World) => [w.counts.get("message_threads:select") ?? 0, w.counts.get("blocks:select") ?? 0];
  const seats = (w: World, at: Row, over: (q: any) => any = (q) => q): Promise<any> => withoutBlockedSeats(w.sc, at, over(w.sc.from("message_thread_members").select("*")));

  it("a direct thread is read once and remembered, blocks never", async () => {
    const w = chatWorld();
    w.tables.message_threads = [{ id: TRIP_CHAT, thread_type: "direct" }];
    w.tables.message_thread_members = [{ thread_id: TRIP_CHAT, user_id: BEN, left_at: null }];
    w.block(ANA, BEN);
    for (let i = 0; i < 3; i += 1) assert.equal((await seats(w, { userId: BEN })).data.length, 1);
    assert.deepEqual(reads(w), [1, 0]);
  });
  it("an old open chat row cannot outlive a change of trip status, role or owner", async () => {
    const w = chatWorld();
    w.tables.message_thread_members = [{ thread_id: TRIP_CHAT, user_id: BEN, left_at: null }];
    const count = async () => (await seats(w, { userId: BEN })).data.length;
    const member = w.tables.trip_members![0]!;
    for (const role of ["member", "viewer", "co_host"]) {
      Object.assign(member, { role, status: "accepted" });
      assert.equal(await count(), 1);
      for (const status of ["invited", "removed", "declined", "left"]) {
        member.status = status;
        assert.equal(await count(), 0);
      }
    }
    Object.assign(member, { role: "invited", status: "accepted" });
    assert.equal(await count(), 0);
    w.tables.trips![0]!.owner_id = BEN;
    assert.equal(await count(), 1);
    w.tables.trips![0]!.owner_id = ANA;
    assert.equal(await count(), 0);
    Object.assign(member, { role: "viewer", permissions: { access: "retained_record_only" } });
    assert.equal(await count(), 0);
    w.tables.trips![0]!.status = "completed";
    assert.equal(await count(), 1);
    w.tables.message_threads!.find(row => row.id === TRIP_CHAT)!.trip_id = null;
    assert.equal(await count(), 0);
  });

  it("partial inbox cannot bring back an invited seat when a circle check fails", async () => {
    const w = chatWorld(down);
    w.tables.trip_members![0]!.status = "invited";
    w.tables.message_threads!.push({ id: "safe", thread_type: "direct" });
    w.tables.message_thread_members = [CHAT, TRIP_CHAT, "safe"].map(thread_id => ({ thread_id, user_id: BEN, left_at: null }));
    const result = await seats(w, { userId: BEN, partly: true });
    assert.deepEqual(result.data.map((row: Row) => row.thread_id), ["safe"]);
    assert.deepEqual(result.leftOut.sort(), [CHAT, TRIP_CHAT].sort());
  });

  it("a thread id written in capitals names the same thread", async () => {
    const w = chatWorld();
    w.block(ANA, BEN);
    assert.deepEqual((await seats(w, { userId: BEN }, (q) => q.eq("user_id", BEN))).data, []);
    assert.equal((await withoutBlockedSeats(w.sc, { threadId: CHAT.toUpperCase(), userId: BEN }, Promise.resolve({ data: {}, error: null }))).data, null);
  });
  it("somebody without a row, a failed read and the owner cost no read of blocks", async () => {
    const w = chatWorld();
    assert.equal((await seats(w, { threadId: CHAT, userId: DAN }, (q) => q.eq("user_id", DAN).maybeSingle())).data, null);
    const error = { code: "X", message: "x" };
    assert.equal((await withoutBlockedSeats(w.sc, { threadId: CHAT, userId: BEN }, Promise.resolve({ data: null, error }))).error, error);
    assert.deepEqual(reads(w), [0, 0]);
    assert.ok((await seats(w, { threadId: CHAT, userId: ANA }, (q) => q.eq("user_id", ANA).maybeSingle())).data);
    assert.equal(reads(w)[1], 0);
  });
  it("a closed row stays in the answer, so that a former member is still answered as one", async () => {
    const w = chatWorld();
    w.seat(BEN)!.left_at = JOINED;
    w.block(ANA, BEN);
    assert.deepEqual((await seats(w, { threadId: CHAT })).data.map((r: Row) => r.user_id), [ANA, CAM, BEN]);
  });
  it("one person in many conversations: the blocks are read once for all of them, by the owner of each circle", async () => {
    const w = chatWorld();
    const more = [CAM, DAN].map((owner, i) => ({ id: `${i}2222222-1111-4111-8111-111111111111`, thread_type: "circle", circle_owner_id: owner }));
    w.tables.message_threads!.push(...more);
    w.tables.message_thread_members!.push(...[...more, { id: TRIP_CHAT }].map((t) => ({ thread_id: t.id, user_id: BEN, left_at: null })));
    w.block(DAN, BEN);
    assert.deepEqual((await seats(w, { userId: BEN }, (q) => q.eq("user_id", BEN))).data.map((s: Row) => s.thread_id), [CHAT, more[0]!.id, TRIP_CHAT]);
    assert.deepEqual(reads(w), [1, 2], "one read of each direction");
  });
});

describe("the conversations in the Compass fallback feed", () => {
  const OWN = "11112222-1111-4111-8111-111111111111", seat = (thread_id: string, user_id: string, left_at: string | null = null) => ({ thread_id, user_id, left_at, joined_at: JOINED });
  async function listed(w: World) {
    const { buildFallbackFeed } = await import("../compass/CompassFallbackFeedBuilder.js");
    const feed = await buildFallbackFeed(w.sc, BEN, null, "asked");
    return [feed.safeItems.filter((i) => i.category === "telegraph").map((i) => i.id), feed.fallbackReason];
  }
  /** Ben has a chat with Dan, and newer rows of other people stand before everything of his. */
  function feedWorld(over: Parameters<typeof world>[0] = {}) {
    const w = chatWorld(over);
    w.tables.message_threads!.push({ id: OWN, thread_type: "direct", circle_owner_id: null });
    w.tables.message_thread_members!.push(seat(OWN, BEN), seat(OWN, DAN));
    w.tables.message_thread_members!.unshift(...Array.from({ length: 60 }, (_, i) => seat(`ffff0000-1111-4111-8111-${String(i).padStart(12, "0")}`, CAM)));
    w.tables.feature_flags = []; w.tables.user_mutes = []; w.tables.trips = []; w.tables.trip_members = [];
    return w;
  }
  it("a place that was closed is no conversation, nor is a leftover one across a block with the circle's owner; one's own chat is", async () => {
    assert.deepEqual(await listed(feedWorld()), [[CHAT, OWN], "asked"], "control: an open place");
    const closed = feedWorld();
    closed.tables.message_thread_members!.find((r) => r.thread_id === CHAT && r.user_id === BEN)!.left_at = JOINED;
    assert.deepEqual(await listed(closed), [[OWN], "asked"]);
    for (const [by, whom] of [[ANA, BEN], [BEN, ANA]] as const) {
      const w = feedWorld();
      w.block(by, whom);
      assert.deepEqual(await listed(w), [[OWN], "asked"]);
    }
  });
  it("a read that failed is said, not told as no conversation", async () => {
    for (const nth of [1, 2]) {
      let n = 0;
      const w = feedWorld({ fail: (op) => op.table === "message_thread_members" && ++n === nth });
      assert.deepEqual(await listed(w), [[], "asked+conversations_unavailable"], `${nth}`);
    }
    assert.deepEqual(await listed(feedWorld({ fail: (op) => op.table === "message_threads" })), [[], "asked+conversations_unavailable"]);
  });
});

describe("the list of the doors", () => {
  /**
   * Every file that asks for rows of message_thread_members: how often, how many calls of withoutBlockedSeats it has, and
   * why the reads that do not stand directly inside such a call need not. Those are named one by one, by their function
   * or route (helpers/tableReaders.ts). "Two forms of one read" are built first and then given to the gate. A new read
   * changes the list. If it decides what somebody may see, do or be told, pass it through withoutBlockedSeats; otherwise
   * say here why it does not have to.
   */
  const LIST: Record<string, readonly [reads: number, gates: number, why?: string, ...open: string[]]> = {
    "compass/CompassFallbackFeedBuilder.ts": [2, 2, "the second is read page by page and then given to the gate", "fetchTelegraphThreads (2)"],
    "compass/TelegraphConversationTools.ts": [2, 1, "the roster, after the gate", "gateConversation (2)"],
    "domain/telegraph/policies/conversationCapabilityPolicy.ts": [2, 2],
    "domain/telegraph/policies/groupControlsPolicy.ts": [1, 0, "is somebody a host: groups only, asked after the member gate", "isConversationHost"],
    "domain/telegraph/policies/restrictionSendPolicy.ts": [1, 0, "who else is there, after the send gate", "decideRestrictedSendInThread"],
    "domain/telegraph/policies/sendRateLimit.ts": [1, 0, "how many are there, for the allowance", "resolveSendTier"],
    "lib/calls/callGatewayAdapter.ts": [1, 1],
    "lib/chatSync.ts": [7, 0, "writes the rows; seats nobody across a block (circleConsent.ts); and whether a removal from a trip closed a place in the trip's chat", "syncTripChatMembers", "syncTripChatMembers (2)", "syncTripChatMembers (3)", "syncTripChatMembers (4)", "seats", "closeCircleChatSeat", "hasOpenSeat"],
    "lib/circleSeat.ts": [1, 1, "the gate itself, and the owner's own row", "ownCircleChatWithoutSync"],
    "lib/inputAssistance/socialIdentity.ts": [2, 0, "people met in conversations; leaves out blocked people itself", "fetchRecipientCandidateIds", "fetchRecipientCandidateIds (2)"],
    "lib/liveReferenceMessages.ts": [1, 1],
    "lib/mediaAccess.ts": [1, 1],
    "lib/pushRetrySafety.ts": [1, 1],
    "lib/rentBuddyBookingChat.ts": [1, 0, "the chat of a booking", "keptOutByABlock"],
    "lib/rentBuddyEndingNotices.ts": [1, 0, "the chat of a booking", "archive"],
    "lib/reportTargetAccess.ts": [2, 1, "two forms of one read", "readMembership", "readMembership (2)"],
    "lib/reportedPeople.ts": [1, 0, "who is reported with a conversation, for moderators", "chatsWith"],
    "lib/telegraphEvents.ts": [1, 1],
    "lib/telegraphThreadWrite.ts": [3, 2, "who else is there, after the gate", "refuseRestrictedSend"],
    "routes/compass.ts": [2, 1, "the roster, after the gate", "GET /compass/telegraph (2)"],
    "routes/events.ts": [4, 0, "the chat of an event", "POST /events/:id/chat/join", "createEventChatThread", "addUserToChatThread", "removeUserFromChatThread"],
    "routes/follows.ts": [2, 0, "people met in conversations, for the relation shown between two people", "GET /users/suggestions", "GET /users/suggestions (2)"],
    "routes/groupChat.ts": [2, 1, "two forms of one read", "isActiveThreadMember", "isActiveThreadMember (2)"],
    "routes/meetups.ts": [1, 1],
    "routes/messaging.ts": [24, 16, "rosters after the gate, two forms of one read, the direct-message pair, and leaving, which stays possible", "POST /threads/:threadId/read (2)", "POST /messages/:messageId/translate/retry", "GET /threads/:threadId/messages/:messageId/edits", "GET /threads/:threadId/messages/:messageId/edits (2)", "GET /trips/:tripId/chat", "POST /threads/:threadId/leave", "readAcceptProgress", "leaveWithoutTripExitMarker", "unfinishedAccepts", "unfinishedAccepts (2)"], // the last two: which conversations of two people the recipient has
    "routes/telegraphChat.ts": [1, 1],
    "routes/telegraphCoordination.ts": [6, 3, "rosters after the gate, two forms of one read", "GET /threads/:threadId/coordination", "GET /threads/:threadId/announcements", "GET /me/coordination-sessions", "GET /me/coordination-sessions (2)"],
    "routes/telegraphForward.ts": [2, 1, "two forms of one read", "canSeeMessage", "canSeeMessage (2)"],
    "routes/telegraphGroups.ts": [4, 1, "groups with a host only", "moderationTarget", "departedAt", "POST /threads/:threadId/moderation/:userId/remove"],
    "routes/telegraphKinds.ts": [1, 1],
    "routes/telegraphLifecycle.ts": [5, 1, "the roster of a receipt and the own row, after the gate", "readMembers", "readMembers (2)", "POST /threads/:threadId/seen", "POST /threads/:threadId/seen (2)"],
    "routes/telegraphLinkPreview.ts": [3, 2, "two forms of one read", "linkPreviewGetHandler", "linkPreviewGetHandler (2)"],
    "routes/telegraphMemory.ts": [2, 2],
    "routes/telegraphShare.ts": [1, 1, "the query is built first and then given to the gate", "membership"],
    "routes/telegraphSharedContext.ts": [2, 1, "the roster, after the gate", "loadThreadContext (2)"],
    "routes/telegraphStream.ts": [3, 2, "two forms of one read", "readResume", "readResume (2)"],
    "server/telegraph/capabilityRoute.ts": [1, 1],
    "server/telegraph/commandRoute.ts": [1, 1],
    "server/telegraph/conversationFacts.ts": [2, 0, "after the capability policy", "readConversationFacts", "readConversationFacts (2)"],
    "server/telegraph/readReceiptsRoute.ts": [3, 0, "after the capability policy", "GET /threads/:threadId/read-receipts", "GET /threads/:threadId/read-receipts (2)", "GET /threads/:threadId/read-receipts (3)"],
    "services/groupChatSync.ts": [5, 0, "writes the rows; seats nobody across a block (circleConsent.ts)", "syncTripChatMembers", "syncTripChatMembers (2)", "syncTripChatMembers (3)", "syncTripChatMembers (4)", "syncTripChatMembers (5)"],
    "services/memory/memoryReadPolicy.ts": [1, 0, "chats of trips, never of a circle: whether the maker of a memory was on its trip; shows nobody a chat", "hadPlaceInTripChat"],
    "services/messageTranslation.ts": [2, 1, "the recipients, each of whom then passes the gate", "translateMessageForThread", "readTranslationRecipient"],
    "services/passport/PassportConsumerAccess.ts": [1, 1],
    "services/tagging/TaggingService.ts": [3, 1, "have the two ever shared a conversation", "processMentions (2)", "processMentions (3)"],
    "services/telegraph/absentBookingPartner.ts": [1, 0, "the chat of a booking", "absentBookingPartner"],
    "services/telegraph/contextKernel.ts": [2, 1, "the roster, after the gate", "assembleContextKernel (2)"],
    "services/telegraph/coordinationNotifications.ts": [1, 1],
    "services/telegraph/directConversation.ts": [7, 0, "conversations of two people", "findDirectThreadBetween", "findDirectThreadBetween (2)", "pickDirectThread", "rejoin", "ensureDirectPair", "ensureDirectPair (2)", "chatDespiteMessageSetting"],
    "services/telegraph/groupFormation.ts": [4, 0, "starts from a conversation of two people; a circle is refused, the group read again is one the person made, and the chat beside it says only whether its other person is in that group", "formGroupFromDirect", "formGroupFromDirect (2)", "earlierFormation", "earlierFormation (2)"],
    "services/telegraph/inboxReads.ts": [1, 0, "the people in the inbox's threads, after the gate", "readRosterPaged"],
    "services/telegraph/memorySource.ts": [1, 1],
    "services/telegraph/messageNotifications.ts": [1, 1],
    "services/telegraph/replyQuote.ts": [2, 0, "after the send gate", "replyQuoteForSender", "replyQuoteForSender (2)"],
    "services/telegraph/safetyNotifications.ts": [2, 2],
    "services/telegraph/shareables.ts": [1, 1, "the query is built first and then given to the gate", "ownerSharedIntoThread"],
    "services/telegraph/threadArchive.ts": [2, 1, "the write after the gate", "unarchiveOwnMembership (2)"],
    "services/telegraph/threadNotificationState.ts": [3, 1, "two forms of one read, and the write after it", "readThreadNotificationStates", "readThreadNotificationStates (2)", "writeThreadNotificationChoice"],
    "services/telegraphSearch.ts": [2, 1, "two forms of one read", "authorizedConversationScope", "authorizedConversationScope (2)"],
    "services/telegraphStreamSequenceResume.ts": [2, 1, "two forms of one read", "readSequenceResume", "readSequenceResume (2)"],
  };
  /** Where the name of the table stands without a read of it. An embedded read, a helper or a constant would be one of them. */
  const NAMED = {
    "lib/capability/v2SchemaCapability.ts": ["required"], // which columns a request asks for
    "lib/deletionDispositions.ts": ["the file"], // the deletion of an account
    "lib/liveReferenceMessages.ts": ["the file"], // THREAD_MEMBERS_TABLE; its reads are found under its name
    "lib/reportTargetAccess.ts": ["reporterCanSeeThread", "reporterCanSeeMessage"], // which table could not be read
    "routes/messaging.ts": ["GET /me/threads"], // the same
  };
  /** Who calls a database function that asks the table itself. None of them knows blocks with a circle's owner. */
  const CALLED = {
    "domain/telegraph/policies/conversationMemoryBoundary.ts": ["telegraph_memory_draft_execute in the file"], // a list of names
    "lib/mediaAccess.ts": ["telegraph_can_read_forward_media in decide"], // then circleSeatRefusal
    "lib/memoryCommandBus.ts": ["telegraph_memory_draft_execute in executeMemoryCommand"], // after readLiveMessageSource in routes/telegraphMemory.ts
    // The chat of a booking, which is between two people.
    "lib/rentBuddyBookingChat.ts": ["rab_open_booking_chat in openBookingChat"], "lib/rentBuddyRequestSweeper.ts": ["rab_expire_late_rescues in tickOnce"],
    "routes/rentABuddy.ts": ["rab_close_late_rescue in POST /rent-a-buddy/bookings/:bookingId/late-rescue", "rab_elect_replacement in POST /rent-a-buddy/bookings/:bookingId/late-rescue", "rab_owner_action in POST /rent-a-buddy/coordination/:bookingId", "rab_owner_action in POST /rent-a-buddy/coordination/:bookingId (2)", "rab_owner_action in POST /rent-a-buddy/coordination/:bookingId (3)", "rab_plan_accept in POST /rent-a-buddy/service-plans/:planId/decisions", "rab_plan_accept in POST /rent-a-buddy/service-plans/:planId/decisions (2)", "rab_plan_confirm in POST /rent-a-buddy/service-plans/:planId/decisions", "rab_plan_confirm in POST /rent-a-buddy/service-plans/:planId/decisions (2)", "rab_plan_confirm_selection in POST /rent-a-buddy/service-plans/:planId/decisions", "rab_plan_confirm_selection in POST /rent-a-buddy/service-plans/:planId/decisions (2)", "rab_quote_action in POST /rent-a-buddy/bookings/:bookingId/appointment-actions", "rab_reconcile_owner_operation in POST /rent-a-buddy/coordination/:bookingId", "rab_withdraw_unserved in POST /rent-a-buddy/bookings/:bookingId/late-rescue"],
    "routes/rentABuddyMarketplace.ts": ["rab_assignment_unavailable in POST /rent-a-buddy/sources/bookings/:id/:event"], "routes/rentBuddyProducts.ts": ["rab_intro_action in POST /introductions"],
    "routes/messaging.ts": ["telegraph_request_introduction in writeIntroduction"], // a conversation of two people
    "routes/telegraphForward.ts": ["telegraph_set_content_capability in PUT /threads/:threadId/messages/:messageId/content-capability"], // after canSeeMessage
    "routes/telegraphMemory.ts": ["telegraph_outcome_context in the file", "telegraph_record_outcome in the file"], // after circleSeatRefusal
    // The steps of an account deletion: whether somebody else is still in a chat, and whether the change for it is installed. They show nobody anything.
    "services/accountDeletion/approvedHolds.ts": ["account_table_doors_ready in account_table_doors_ready"], "services/accountDeletion/approvedRulings.ts": ["account_table_doors_ready in account_table_doors_ready", "account_table_rulings_ready in approvedRulingsReady", "apply_account_table_ruling in carryOut"],
    "services/telegraph/forwardAttachments.ts": ["telegraph_finish_media_forward in copyForwardAttachments", "telegraph_prepare_media_forward in copyForwardAttachments"], // after canSeeMessage and the send gate in routes/telegraphForward.ts
    "services/telegraph/groupFormation.ts": ["telegraph_form_group in callFormation"], // after the send gate of the conversation of two people, or for a group the person made
    "services/telegraph/sequenceState.ts": ["telegraph_ack_message in acknowledgeMessage"], // after memberGate or circleSeatRefusal in routes/telegraphLifecycle.ts
    "services/telegraph/unsend.ts": ["telegraph_unsend_message_before_seen in unsendBeforeSeen"], // after memberGate there, and the gate in server/telegraph/commandRoute.ts
  };
  const code = serverCode();
  it("is complete, whichever way the table is read", () => {
    const found = readers(code, "message_thread_members", "withoutBlockedSeats");
    assert.ok(code.size > 500);
    assert.deepEqual(readsOf(found), Object.fromEntries(Object.entries(LIST).map(([file, [reads, gates, , ...open]]) => [file, [reads, gates, ...open]])));
    for (const [file, [reads, gates, why]] of Object.entries(LIST)) assert.ok(reads === gates || why, `${file}: why is a read not gated?`);
    assert.deepEqual(namesOf(found), NAMED);
  });
  it("so is the list of who calls a database function that reads it", () => {
    assert.deepEqual(databaseReadersUsed(code, databaseReaders(migrations(), "message_thread_members")), CALLED);
  });
});
