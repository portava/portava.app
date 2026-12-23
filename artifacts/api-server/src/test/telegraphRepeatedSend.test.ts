/**
 * A photo, a video or a typed message whose answer was lost, sent again.
 *
 * The app repeats it under the same `clientId`. The chat must hold one message,
 * the second request must be answered with it, and nobody may be told twice. The
 * store below keeps the partial unique index of migration 2810 (thread, sender,
 * key), because the index and not the lookup decides between two requests at once.
 *
 * Run: node --import tsx/esm --test src/test/telegraphRepeatedSend.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { subscribe } from "../lib/telegraphEvents.js";
import { _clearSendTierCache, SEND_LIMITS } from "../domain/telegraph/policies/sendRateLimit.js";
import messagingRouter from "../routes/messaging.js";
import telegraphKindsRouter from "../routes/telegraphKinds.js";
import telegraphCoordinationRouter from "../routes/telegraphCoordination.js";
import { call, makeFakeClient, startRouter, type RouterHarness } from "./telegraphCertificationHarness.js";

const ALICE = "aaaaaaaa-0000-4000-8000-000000000001";
const BOB = "bbbbbbbb-0000-4000-8000-000000000002";
const THREAD = "dddddddd-0000-4000-8000-00000000000d";
const OTHER = "dddddddd-0000-4000-8000-00000000000e";
const KEY = "0f0f0f0f-0000-4000-8000-000000000001";

interface Options {
  /** 2810 is not on this database. */
  noColumn?: boolean;
  /** An earlier message cannot be looked up. */
  unreadable?: boolean;
  /** It cannot be looked up any more once there is one. */
  lostAfterwards?: boolean;
  /** The sender's other shares cannot be read. */
  sharesUnreadable?: boolean;
  /** Every lookup that ran before the first insert found nothing: this many requests at once. */
  together?: number;
}

function store(options: Options = {}): Record<string, any[]> {
  const client = makeFakeClient({
    feature_flags: [], blocks: [], messages: [], notifications: [], profile_privacy_settings: [], user_notification_preferences: [],
    message_threads: [{ id: THREAD, is_e2ee: false }, { id: OTHER, is_e2ee: false }],
    message_thread_members: [THREAD, OTHER].flatMap((t) => [ALICE, BOB].map((u) => ({ thread_id: t, user_id: u, left_at: null, muted_at: null }))),
    profiles: [ALICE, BOB].map((id, i) => ({ id, handle: `user${i}`, account_status: "active" })),
  }, {
    columnDefaults: { messages: { deleted_at: null } },
    onRead: (table, db) => { if (table === "notifications") for (const n of db.notifications ?? []) { n["metadata->>causal_event_id"] = n.metadata?.causal_event_id; n.created_at ??= new Date().toISOString(); } },
  });
  const db = client._store;
  let waiting: Array<() => void> = [];
  const meet = async () => {
    if (!options.together || db.messages!.length > 0) return;
    await new Promise<void>((go) => { waiting.push(go); if (waiting.length === options.together) { for (const w of waiting) w(); waiting = []; } });
  };
  const plain = client.from;
  /** `messages` with the unique index of 2810, or without its column. */
  const messages = () => {
    const inner = plain("messages");
    let row: any = null; let byKey = false; let shares = false;
    const one = async () => {
      if (row) {
        if (options.noColumn && "idempotency_key" in row) return { data: null, error: { code: "PGRST204", message: "Could not find the 'idempotency_key' column of 'messages' in the schema cache" } };
        if (row.idempotency_key != null && db.messages!.some((m) => m.thread_id === row.thread_id && m.sender_id === row.sender_id && m.idempotency_key === row.idempotency_key)) {
          return { data: null, error: { code: "23505", message: 'duplicate key value violates unique constraint "messages_idempotency_uniq"' } };
        }
      } else if (byKey) {
        if (options.noColumn) return { data: null, error: { code: "42703", message: "column messages.idempotency_key does not exist" } };
        if (options.unreadable || (options.lostAfterwards && db.messages!.length > 0)) return { data: null, error: { code: "XX000", message: "injected" } };
        const found = await inner.maybeSingle();
        await meet();
        return found;
      }
      return inner.single();
    };
    const q: any = new Proxy({}, { get: (_t, name) => {
      if (name === "single" || name === "maybeSingle") return one;
      if (name === "then") return shares && options.sharesUnreadable ? (done: (v: unknown) => void) => done({ data: null, error: { code: "XX000", message: "injected" } }) : inner.then;
      return (...args: any[]) => {
        if (name === "insert") row = args[0];
        if (name === "eq" && args[0] === "idempotency_key") byKey = true;
        if (name === "eq" && args[0] === "msg_type") shares = true;
        inner[name](...args);
        return q;
      };
    } });
    return q;
  };
  client.from = (table: string) => (table === "messages" ? messages() : plain(table));
  _setTestClient(client as any, true);
  _resetRateLimit();
  _clearSendTierCache();
  return db;
}

let server: RouterHarness;
before(async () => { server = await startRouter(express.Router().use(messagingRouter, telegraphKindsRouter, telegraphCoordinationRouter)); });
after(() => server.close());

interface Who { as?: string; thread?: string }
const post = (door: string, body: Record<string, unknown>, { as = ALICE, thread = THREAD }: Who = {}) => call(server.base, "POST", `/threads/${thread}/${door}`, as, body);

const inAnHour = (minutes = 60) => new Date(Date.now() + minutes * 60_000).toISOString();
const typed = (kind: string, payload: Record<string, unknown>) => (clientId: unknown, who?: Who) => post("typed-messages", { kind, payload, clientId }, who);
const place = (over: Record<string, unknown> = {}) => typed("LOCATION", { label: "An Thuong", precision: "area", ...over });
const share = (minutes = 60) => (clientId: unknown, who?: Who) => place({ purpose: "presence_in_context", expiresAt: inAnHour(minutes) })(clientId, who);
const state = (payload: Record<string, unknown>) => (clientId: unknown, who?: Who) => post("coordination", { kind: "COORDINATION", payload, clientId }, who);
const PANEL_HELP = "call for help from the coordination panel";
const photo = (over: Record<string, unknown> = {}) => (clientId: unknown, who: Who = {}) =>
  post("media", { mediaUrl: `post-media/${who.as ?? ALICE}/dm/1.jpg`, mediaType: "image", thumbnailUrl: null, durationSeconds: null, body: "Look", ...over, clientId }, who);

const SENDS: Array<[string, (clientId: unknown, who?: Who) => ReturnType<typeof post>]> = [
  ["photo", photo()],
  ["video", photo({ mediaUrl: `post-media/${ALICE}/dm/1.mp4`, mediaType: "video", durationSeconds: 7, body: undefined })],
  ["place", place()],
  ["timed location", share()],
  ["Memory Note", typed("MEMORY_NOTE", { memoryNoteId: "note-1", authorId: "me", text: "Rain, then lanterns", mediaAssetIds: [] })],
  ["GIF", typed("GIF", { provider: "giphy", providerId: "abc123" })],
  ["safety status", typed("SAFETY", { kind: "need_help", label: "I need help" })],
  ["quick state", state({ state: "RUNNING_LATE", approximateLabel: "An Thuong" })],
  [PANEL_HELP, state({ state: "NEED_HELP" })],
  ["notice", typed("ANNOUNCEMENT", { title: "Bus at nine", requiresAcknowledgement: true })],
];

/** What Bob is told because of `act`: notifications, and events of the open chat. `want`: how many notifications to wait for. */
async function told(db: Record<string, any[]>, want: number, act: () => Promise<void>) {
  const events: string[] = [];
  const stop = subscribe(BOB, (event) => { events.push(event.type); });
  const already = db.notifications!.length;
  try {
    await act();
    for (let i = 0; i < 100 && db.notifications!.length - already < want; i += 1) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 60));
  } finally { stop(); }
  return { notices: db.notifications!.slice(already).filter((n) => n.user_id === BOB).length, events: events.filter((type) => type !== "thread.updated") };
}

const saved = process.env.TELEGRAPH_GIF_PROVIDER;
before(() => { process.env.TELEGRAPH_GIF_PROVIDER = "giphy"; });
after(() => { if (saved === undefined) delete process.env.TELEGRAPH_GIF_PROVIDER; else process.env.TELEGRAPH_GIF_PROVIDER = saved; });

for (const [what, send] of SENDS) describe(`the same ${what} twice is one message`, () => {
  it("a repeated clientId is answered with the first message, and nobody is told again", async () => {
    const db = store();
    let first!: Awaited<ReturnType<typeof send>>; let second!: typeof first;
    const once = await told(db, 1, async () => { first = await send(KEY); });
    const again = await told(db, 0, async () => { second = await send(KEY); });
    assert.deepEqual([first.status, second.status], [201, 200], JSON.stringify([first.body, second.body]));
    assert.equal(db.messages!.length, 1);
    assert.equal(db.messages![0].idempotency_key, KEY);
    const { idempotentReplay, ...answer } = second.body;
    assert.equal(idempotentReplay, true);
    assert.deepEqual(answer, first.body, "the app reads both answers the same way");
    assert.equal(once.notices, 1, "CONTROL: Bob is notified of the first one");
    assert.ok(once.events.includes("message.created"), "CONTROL: and his open chat hears of it");
    assert.deepEqual(again, { notices: 0, events: [] });
  });

  it("two at once: the index lets one win, both hear of that one, and Bob of one message", async () => {
    const db = store({ together: 2 });
    let answers!: Array<Awaited<ReturnType<typeof send>>>;
    const heard = await told(db, 1, async () => { answers = await Promise.all([send(KEY), send(KEY)]); });
    assert.equal(db.messages!.length, 1);
    assert.deepEqual(answers.map((a) => a.status).sort(), [200, 201]);
    assert.equal(answers[0]!.body.id, answers[1]!.body.id);
    assert.equal(heard.notices, 1);
    assert.equal(heard.events.filter((type) => type === "message.created").length, 1);
  });

  it("two at once, and the one that won cannot be read: the other is told that nobody knows, not that it was not sent", async () => {
    const db = store({ together: 2, lostAfterwards: true });
    const answers = await Promise.all([send(KEY), send(KEY)]);
    assert.equal(db.messages!.length, 1);
    assert.deepEqual(answers.map((a) => a.status).sort(), [201, 500]);
    assert.equal(answers.find((a) => a.status === 500)!.body.error, "db_error"); // the app takes a 503 degraded_unavailable for "not sent"
  });

  it("the key belongs to one sender in one chat", async () => {
    const db = store();
    assert.equal((await send(KEY)).status, 201);
    assert.equal((await send(KEY, { thread: OTHER })).status, 201);
    const bobs = what === "video" ? photo()(KEY, { as: BOB }) : send(KEY, { as: BOB });
    const answer = await bobs;
    assert.equal(answer.status, 201);
    assert.equal(answer.body.senderId, BOB);
    assert.equal(db.messages!.length, 3);
  });

  it("one that was deleted since is not written again; the answer says that it is gone, and nothing of it", async () => {
    const db = store();
    await send(KEY);
    assert.notEqual((await send(KEY)).body.deleted, true);
    Object.assign(db.messages![0], { deleted_at: "2026-12-23T00:00:00Z", body: "" });
    const r = await send(KEY);
    assert.deepEqual([r.status, r.body.id, r.body.deleted], [200, db.messages![0].id, true]);
    if (what === "photo" || what === "video") assert.deepEqual([r.body.body, r.body.mediaUrl, r.body.mediaThumbnailUrl], [null, null, null]);
    assert.equal(db.messages!.length, 1);
  });

  it("a store that cannot be read refuses, and does not write a possible second copy", async () => {
    const db = store({ unreadable: true });
    const r = await send(KEY);
    if (what === PANEL_HELP) {
      // A call for help goes on: the index stops a second copy, and the answer to that one is not "not sent".
      assert.deepEqual([r.status, db.messages!.length, db.messages![0].idempotency_key], [201, 1, KEY]);
      const again = await send(KEY);
      assert.deepEqual([again.status, again.body.error, db.messages!.length], [500, "db_error", 1]);
      return;
    }
    assert.deepEqual([r.status, r.body.error], [503, "degraded_unavailable"]);
    assert.equal(db.messages!.length, 0);
  });

  it("without the column (2810 not applied) it still goes out, without a key", async () => {
    const db = store({ noColumn: true });
    assert.equal((await send(KEY)).status, 201);
    assert.equal("idempotency_key" in db.messages![0], false);
  });

  it("CONTROL: an older app sends no clientId, or an unusable one, and each is its own message", async () => {
    const db = store();
    for (const clientId of [undefined, undefined, "short", null]) assert.equal((await send(clientId)).status, 201);
    assert.equal(db.messages!.length, 4);
    assert.ok(db.messages!.every((m) => !("idempotency_key" in m)));
  });
});

describe("the burst limit and the statuses of the coordination panel", () => {
  const help = state({ state: "NEED_HELP" });
  const spend = async (what: (id: unknown) => ReturnType<typeof post>) => {
    for (let i = 0; i < SEND_LIMITS.stranger; i += 1) { const r = await what(undefined); assert.equal(r.status, 201, JSON.stringify(r.body)); }
    assert.equal((await what(undefined)).status, 429, "CONTROL: the allowance is spent");
  };

  it("ordinary talk never uses up the call for help, which has an end of its own", async () => {
    store();
    await spend(place());
    assert.equal((await state({ state: "ON_MY_WAY" })(undefined)).status, 429, "CONTROL: another status waits");
    await spend(help);
  });

  it("a repetition of what is stored is answered with it, also when every allowance is spent", async () => {
    const db = store();
    const late = "0f0f0f0f-0000-4000-8000-000000000009", onTheWay = state({ state: "ON_MY_WAY" });
    const first = [await help(KEY), await onTheWay(late)];
    assert.deepEqual(first.map((r) => r.status), [201, 201]);
    for (let i = 1; i < SEND_LIMITS.stranger; i += 1) { await help(undefined); await place()(undefined); }
    assert.deepEqual([(await help(undefined)).status, (await place()(undefined)).status], [429, 429], "CONTROL");
    const stored = db.messages!.length;
    const again = [await help(KEY), await onTheWay(late)];
    assert.deepEqual(again.map((r) => [r.status, r.body.idempotentReplay, r.body.id]), first.map((r) => [200, true, r.body.id]));
    assert.equal(db.messages!.length, stored);
  });

  it("a call for help whose look-up fails still counts", async () => {
    store({ unreadable: true });
    let n = 0;
    await spend(() => help(`0f0f0f0f-0000-4000-8000-0000000001${String(n++).padStart(2, "0")}`));
  });
});

describe("a key that was used for something else is refused, and nothing is said about that message", () => {
  const refused = async (first: (id: unknown) => ReturnType<typeof post>, others: Array<(id: unknown) => ReturnType<typeof post>>) => {
    const db = store();
    assert.equal((await first(KEY)).status, 201);
    for (const other of others) {
      const r = await other(KEY);
      assert.deepEqual([r.status, r.body.error], [409, "conflict"]);
      assert.equal(JSON.stringify(r.body).includes(db.messages![0].id), false);
    }
    assert.equal(db.messages!.length, 1);
    return db;
  };

  it("another file, other words with the file, or another kind", async () => { await refused(photo(), [
    photo({ mediaUrl: `post-media/${ALICE}/dm/2.jpg` }), photo({ body: "Look here" }), photo({ mediaType: "video" }), place(),
  ]); });
  it("another place, another precision, the same place with an end", async () => { await refused(place(), [place({ label: "My Khe" }), place({ precision: "exact" }), share(), photo()]); });
  it("a timed location that runs for another time", async () => { await refused(share(60), [share(15), share(240), place()]); });
  it("another safety status", async () => { await refused(typed("SAFETY", { kind: "need_help", label: "I need help" }), [typed("SAFETY", { kind: "all_clear", label: "All good" })]); });
  it("another quick state, or the same one with other words", async () => { await refused(state({ state: "NEED_HELP" }), [state({ state: "ARRIVED" }), state({ state: "NEED_HELP", note: "at the bridge" }), typed("SAFETY", { kind: "need_help", label: "I need help" })]); });
  it("also when the file of a deleted message was another one", async () => {
    const db = await refused(photo(), []);
    Object.assign(db.messages![0], { deleted_at: "2026-12-23T00:00:00Z", body: "" });
    assert.equal((await photo({ mediaUrl: `post-media/${ALICE}/dm/2.jpg` })(KEY)).status, 409);
  });
});

it("a timed location sent again a moment later keeps the end of the first message, and starts once", async () => {
  const db = store();
  const once = await told(db, 1, async () => { await share()(KEY); });
  assert.ok(once.events.includes("location.started"), "CONTROL");
  const first = JSON.parse(db.messages![0].body).payload.expiresAt;
  const again = await told(db, 0, async () => { assert.equal((await share()(KEY)).body.payload.expiresAt, first); });
  assert.deepEqual(again.events, []);
});

describe("a timed location whose first message does not do what is asked any more", () => {
  /** The first share as it would be when it was sent `agoMin` minutes ago. */
  const sentBefore = (row: any, agoMin: number) => {
    const envelope = JSON.parse(row.body);
    const back = (iso: string) => new Date(Date.parse(iso) - agoMin * 60_000).toISOString();
    envelope.payload.expiresAt = back(envelope.payload.expiresAt);
    Object.assign(row, { body: JSON.stringify(envelope), created_at: back(row.created_at) });
    return envelope.payload.expiresAt as string;
  };
  const SECOND = "0f0f0f0f-0000-4000-8000-000000000002";

  for (const [minutes, ago, stillRuns] of [[15, 14, true], [15, 20, false], [60, 3, true], [240, 29, true]] as const) {
    it(`${minutes} minutes, repeated after ${ago}: refused with its reason, and as a new message it runs as long as asked`, async () => {
      const db = store();
      await share(minutes)(KEY);
      const firstEnds = sentBefore(db.messages![0], ago);
      const r = await share(minutes)(KEY);
      assert.deepEqual([r.status, r.body.error, r.body.reason], [409, "conflict", "share_over"]);
      assert.equal(JSON.stringify(r.body).includes(db.messages![0].id), false);
      assert.equal(db.messages!.length, 1);
      const heard = await told(db, 1, async () => {
        const again = await share(minutes)(SECOND);
        assert.equal(again.status, 201);
        assert.ok(Date.parse(again.body.payload.expiresAt) - Date.now() > (minutes - 1) * 60_000);
        assert.deepEqual(again.body.otherShares, stillRuns ? [{ id: db.messages![0].id, label: "An Thuong", expiresAt: firstEnds }] : undefined);
      });
      assert.ok(heard.events.includes("location.started"));
    });
  }

  it("CONTROL: a minute later it is the same try, answered with the first message", async () => {
    const db = store();
    await share(60)(KEY);
    sentBefore(db.messages![0], 1);
    assert.equal((await share(60)(KEY)).status, 200);
    assert.equal(db.messages!.length, 1);
  });

  it("only the sender's own running shares in this chat are named, also to a repetition", async () => {
    const db = store();
    await share(15)("ended-share"); sentBefore(db.messages![0], 20);
    await share(60)("deleted-share"); Object.assign(db.messages![1], { deleted_at: "2026-12-23T00:00:00Z", body: "" });
    await place()("a-pin-without-end");
    await share(60)("bobs-share", { as: BOB });
    await share(60)("other-chat-share", { thread: OTHER });
    assert.equal((await share(60)(KEY)).body.otherShares, undefined);
    const beside = await share(240)(SECOND);
    assert.equal(beside.body.otherShares.length, 1);
    assert.deepEqual((await share(240)(SECOND)).body.otherShares, beside.body.otherShares);
    assert.equal((await place()("another-pin")).body.otherShares, undefined, "a pin does not run");
  });

  it("other shares that cannot be read are not told as none", async () => {
    store({ sharesUnreadable: true });
    const r = await share(60)(KEY);
    assert.deepEqual([r.status, r.body.otherShares], [201, null]);
  });
});

it("who may not write in the chat any more is refused, also for a repetition", async () => {
  for (const send of [photo(), place(), state({ state: "NEED_HELP" })]) {
    const db = store();
    await send(KEY);
    Object.assign(db.message_thread_members!.find((m) => m.thread_id === THREAD && m.user_id === ALICE), { left_at: "2026-12-23T00:00:00Z" });
    const r = await send(KEY);
    assert.equal(r.status, 403);
    assert.equal(JSON.stringify(r.body).includes(db.messages![0].id), false);
  }
});

it("a repeated photo spends none of the sender's allowance", async () => {
  const db = store();
  const most = Math.max(...Object.values(SEND_LIMITS as Record<string, number>));
  for (let i = 0; i <= most; i += 1) assert.ok((await photo()(KEY)).status < 300);
  assert.equal(db.messages!.length, 1);
});

it("a photo that is in the chat with other words is refused with its reason, and as a new message it goes out", async () => {
  const db = store();
  await photo()(KEY);
  const r = await photo({ body: "Look here" })(KEY);
  assert.deepEqual([r.status, r.body.error, r.body.reason], [409, "conflict", "other_words"]);
  assert.equal(JSON.stringify(r.body).includes(db.messages![0].id), false);
  assert.equal((await photo({ mediaUrl: `post-media/${ALICE}/dm/2.jpg` })(KEY)).body.reason, undefined, "CONTROL: another file is not that case");
  assert.equal((await photo({ body: "Look here" })("0f0f0f0f-0000-4000-8000-000000000002")).status, 201);
  assert.equal(db.messages!.length, 2);
});

describe("a repetition writes nothing new, so slow mode and the burst limit do not stop it; every other rule does", () => {
  const NEW = "0f0f0f0f-0000-4000-8000-000000000003";
  /** A group in which Alice is not a host. */
  const group = (controls: Record<string, unknown> = {}) => {
    const db = store();
    db.feature_flags!.push({ flag: "telegraph_group_controls_enabled", enabled: true });
    Object.assign(db.message_threads!.find((t) => t.id === THREAD), { thread_type: "group", created_by: BOB });
    for (const m of db.message_thread_members!) m.role = m.user_id === BOB ? "admin" : "member";
    db.telegraph_thread_controls = [{ thread_id: THREAD, slow_mode_seconds: 60, posting_policy: "everyone", media_policy: "everyone", link_policy: "everyone", ...controls }];
    db.telegraph_thread_member_mutes = [];
    return db;
  };

  for (const [what, send] of SENDS.filter(([name]) => name === "photo" || name === "GIF")) {
    it(`${what}: slow mode answers the repetition with the first message and still stops a new one`, async () => {
      const db = group();
      const first = await send(KEY);
      const again = await send(KEY);
      assert.deepEqual([first.status, again.status, again.body.id], [201, 200, first.body.id], JSON.stringify(again.body));
      assert.equal((await send(NEW)).status, 429);
      assert.equal((await send(undefined)).status, 429);
      assert.equal(db.messages!.length, 1);
    });

    it(`${what}: a mute, a host's restriction and a block refuse the repetition as well`, async () => {
      for (const rule of [
        (db: Record<string, any[]>) => { db.telegraph_thread_member_mutes!.push({ thread_id: THREAD, user_id: ALICE, muted_by: BOB, muted_until: null }); },
        (db: Record<string, any[]>) => { db.telegraph_thread_controls![0].posting_policy = "hosts_only"; },
        (db: Record<string, any[]>) => { db.telegraph_thread_controls![0].media_policy = "hosts_only"; },
        (db: Record<string, any[]>) => { Object.assign(db.message_threads!.find((t) => t.id === THREAD), { thread_type: "direct" }); db.blocks!.push({ blocker_id: BOB, blocked_id: ALICE }); },
      ]) {
        const db = group();
        const first = await send(KEY);
        assert.equal(first.status, 201, "CONTROL");
        rule(db);
        const again = await send(KEY);
        assert.equal(again.status, 403, JSON.stringify(again.body));
        assert.equal(JSON.stringify(again.body).includes(first.body.id), false);
      }
    });
  }

  it("a repeated GIF spends none of the sender's allowance, and new ones still meet the limit", async () => {
    const db = store();
    const gif = typed("GIF", { provider: "giphy", providerId: "abc123" });
    const most = Math.max(...Object.values(SEND_LIMITS as Record<string, number>));
    for (let i = 0; i <= most; i += 1) assert.ok((await gif(KEY)).status < 300);
    assert.equal(db.messages!.length, 1);
    let refused = 0;
    for (let i = 0; i <= most; i += 1) if ((await gif(undefined)).status === 429) refused += 1;
    assert.ok(refused > 0, "CONTROL: the limit is still there");
    assert.equal((await gif(KEY)).status, 200, "and the first one is still confirmed behind it");
  });
});

it("a notice whose first request ended before anybody was told: the repetition tells them, once", async () => {
  const db = store();
  const notice = typed("ANNOUNCEMENT", { title: "Bus at nine" });
  await told(db, 1, async () => { await notice(KEY); });
  db.notifications!.length = 0; // as if the server had stopped right after it wrote the message
  const heard = await told(db, 1, async () => { assert.equal((await notice(KEY)).status, 200); });
  assert.deepEqual(heard, { notices: 1, events: [] });
  assert.equal((await told(db, 0, async () => { await notice(KEY); })).notices, 0);
  db.notifications!.length = 0;
  Object.assign(db.messages![0], { deleted_at: "2026-12-23T00:00:00Z", body: "" });
  assert.equal((await told(db, 0, async () => { await notice(KEY); })).notices, 0, "a deleted one is not told");
});

it("somebody who joined after a notice is not told of it by its repetition", async () => {
  const db = store();
  const CARL = "cccccccc-0000-4000-8000-000000000003";
  const notice = typed("ANNOUNCEMENT", { title: "Bus at nine" });
  assert.equal((await told(db, 1, async () => { await notice(KEY); })).notices, 1, "CONTROL");
  const joined = new Date(Date.parse(db.messages![0].created_at) + 60_000).toISOString();
  db.message_thread_members!.push({ thread_id: THREAD, user_id: CARL, left_at: null, muted_at: null, joined_at: joined, visible_from_at: joined });
  db.notifications!.length = 0;
  await told(db, 1, async () => { assert.equal((await notice(KEY)).status, 200); });
  assert.deepEqual(db.notifications!.map((n) => n.user_id), [BOB]);
});

it("a notice repeated 200 times is answered every time and told again once", async () => {
  const db = store();
  const notice = typed("ANNOUNCEMENT", { title: "Bus at nine" });
  let first!: string;
  await told(db, 1, async () => { first = (await notice(KEY)).body.id; });
  db.notifications!.length = 0;
  await told(db, 1, async () => { await notice(KEY); });
  db.notifications!.length = 0; // whoever is told now was told by a second telling
  await told(db, 0, async () => {
    for (let i = 0; i < 200; i += 1) { const r = await notice(KEY); assert.deepEqual([r.status, r.body.id], [200, first]); }
  });
  assert.equal(db.notifications!.length, 0);
});

describe("the text door", () => {
  const KEY_2 = "0f0f0f0f-0000-4000-8000-000000000004";
  const text = (clientId: unknown, body = "See you at nine") => post("messages", { body, clientId });
  const slow = () => {
    const db = store();
    db.feature_flags!.push({ flag: "telegraph_group_controls_enabled", enabled: true }, { flag: "telegraph_idempotent_send_enabled", enabled: true });
    Object.assign(db.message_threads!.find((t) => t.id === THREAD), { thread_type: "group", created_by: BOB });
    for (const m of db.message_thread_members!) m.role = m.user_id === BOB ? "admin" : "member";
    db.telegraph_thread_controls = [{ thread_id: THREAD, slow_mode_seconds: 60, posting_policy: "everyone", media_policy: "everyone", link_policy: "everyone" }];
    db.telegraph_thread_member_mutes = [];
    return db;
  };

  it("slow mode answers the same text with the first message and still stops a new one", async () => {
    const db = slow();
    const first = await text(KEY);
    const again = await text(KEY);
    assert.deepEqual([first.status, again.status, again.body.id], [201, 200, first.body.id], JSON.stringify(again.body));
    assert.equal((await text(KEY, "Other words")).status, 409);
    assert.equal((await text(KEY_2)).status, 429);
    assert.equal(db.messages!.length, 1);
  });

  it("a mute and a host's restriction refuse the repetition as well", async () => {
    for (const rule of [
      (db: Record<string, any[]>) => { db.telegraph_thread_member_mutes!.push({ thread_id: THREAD, user_id: ALICE, muted_by: BOB, muted_until: null }); },
      (db: Record<string, any[]>) => { db.telegraph_thread_controls![0].posting_policy = "hosts_only"; },
    ]) {
      const db = slow();
      assert.equal((await text(KEY)).status, 201, "CONTROL");
      rule(db);
      assert.equal((await text(KEY)).status, 403);
    }
  });
});
