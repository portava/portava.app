/**
 * Telegraph direct conversations when different requests and workers interleave.
 *
 * Every schedule is held at a NAMED statement of a NAMED process: the gateway
 * stops the first process's statement after it arrives and before anything of
 * it is stored, the other request runs to completion through its own API
 * process and its own client, a newer decision lands, and only then is the
 * first statement let go. No sleep decides an order.
 *
 * LAB_PG must name the socket of a disposable local test cluster.
 * Storage uses migration 4352 over the synthetic tables in acceptRecoveryGateway.
 * Each schedule records both the HTTP outcome and the committed rows.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  makeWorld, gate, ANA, BEN, CLEO, REQUEST, REVERSED, OLD_THREAD, PREVIEW, PAST_LEASE_MS,
  type Api, type Fault, type Op, type Reply, type World,
} from "../../../../artifacts/api-server/src/test/helpers/acceptRecoveryWorld.ts";

if (!process.env.LAB_PG) throw new Error("Use the disposable PostgreSQL runner for these schedules.");
const SQL_VARIANT = "4352";
const ROUTES = "candidate";
const REVERSED_PREVIEW = "Hi Ana, Ben here. Want to compare notes on the night market?";
const HOUR = 3600_000;

// ── The scheduler ────────────────────────────────────────────────────────────

interface Rule { match: (op: Op) => boolean; run: (op: Op) => Promise<Fault | void> | Fault | void; used?: boolean }
function scheduler(w: World) {
  const rules: Rule[] = [];
  w.gw.before = async (op) => {
    for (const r of rules) if (!r.used && r.match(op)) { r.used = true; return await r.run(op); }
    return undefined;
  };
  return {
    /** Stop the first statement matching `match`; resolve `reached` when it has arrived; `open` lets it go. */
    hold(match: (op: Op) => boolean) {
      const g = gate();
      rules.push({ match, run: async () => { await g.arrive(); } });
      return g;
    },
    fail(match: (op: Op) => boolean, error: { status: number; code: string; message: string }) {
      rules.push({ match, run: () => ({ error }) });
    },
  };
}
const by = (api: Api, label: string) => (op: Op) => op.worker === api.name && op.label === label;

// ── What was stored and said ─────────────────────────────────────────────────

interface Conversation { id: string; type: string | null; ana: "active" | "left" | "absent"; ben: "active" | "left" | "absent"; others: number; intro: number; reversedIntro: number; event: boolean }
interface Observation {
  conversations: Conversation[];
  empty: number;
  request: { status: string; responded_at: string | null };
  reversed: { status: string } | null;
  listedForBen: boolean;
  notices: Array<{ requestId: string; threadId: string }>;
  trust: number;
  intros: number;
}
async function observe(w: World, api: Api): Promise<Observation> {
  const threads = await w.gw.rows("message_threads");
  const members = await w.gw.rows("message_thread_members");
  const messages = await w.gw.rows("messages");
  const requests = await w.gw.rows("message_requests");
  const events = await w.gw.rows("events");
  const of = (id: string) => members.filter((m) => m.thread_id === id);
  const state = (id: string, user: string): Conversation["ana"] => {
    const m = of(id).find((x) => x.user_id === user);
    return !m ? "absent" : m.left_at === null ? "active" : "left";
  };
  const conversations = threads
    .filter((t) => of(t.id).some((m) => m.user_id === ANA) && of(t.id).some((m) => m.user_id === BEN))
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
    .map((t) => ({
      id: t.id, type: t.thread_type, ana: state(t.id, ANA), ben: state(t.id, BEN),
      others: of(t.id).filter((m) => m.user_id !== ANA && m.user_id !== BEN).length,
      intro: messages.filter((m) => m.thread_id === t.id && m.body === PREVIEW).length,
      reversedIntro: messages.filter((m) => m.thread_id === t.id && m.body === REVERSED_PREVIEW).length,
      event: events.some((e) => e.chat_thread_id === t.id),
    }));
  const r = requests.find((x) => x.id === REQUEST)!;
  const rev = requests.find((x) => x.id === REVERSED);
  const inbox = await api.call(BEN, "GET", "/me/message-requests");
  return {
    conversations,
    empty: threads.filter((t) => of(t.id).length === 0).length,
    request: { status: r.status, responded_at: r.responded_at },
    reversed: rev ? { status: rev.status } : null,
    listedForBen: (inbox.body?.requests ?? []).some((x: any) => x.requestId === REQUEST),
    notices: w.journal().filter((e) => e.kind === "event" && e.type === "request.accepted").map((e) => ({ requestId: e.payload?.requestId, threadId: e.threadId })),
    trust: (await w.gw.rows("trust_events")).length,
    intros: messages.filter((m) => m.body === PREVIEW).length,
  };
}

const said = (r: Reply | undefined) => r === undefined ? null : { status: r.status, error: r.body?.error ?? null, threadId: r.body?.threadId ?? null, created: r.body?.created };
function matrix(id: string, record: Record<string, unknown>): void {
  console.log(`MATRIX ${JSON.stringify({ id, routes: ROUTES, sql: SQL_VARIANT, ...record })}`);
}
const directs = (o: Observation) => o.conversations.filter((c) => !c.event && c.others === 0 && (c.type === "direct" || c.type === null));

/** A reply that names a conversation names one that is stored, direct, and has both people in it. */
function honest(reply: Reply, o: Observation, who: string): void {
  const id = reply.body?.threadId;
  if (!id) return;
  const c = o.conversations.find((x) => x.id === id);
  assert.ok(c, `${who}: replied ${reply.status} naming a conversation that is not stored`);
  assert.deepEqual([c.ana, c.ben], ["active", "active"], `${who}: replied ${reply.status} naming conversation ${c.id === o.conversations[0]?.id ? "#1" : "#2"} where ana=${c.ana} ben=${c.ben}`);
}

async function withWorld(body: (w: World) => Promise<void>): Promise<void> {
  const w = await makeWorld();
  try { await body(w); } finally { await w.close(); }
}
const addReversed = (w: World, created_at = "2026-12-01T10:00:00.000Z") =>
  w.gw.insert("message_requests", { id: REVERSED, sender_id: BEN, recipient_id: ANA, preview_text: REVERSED_PREVIEW, created_at });

// ── 1. Two doors at once ─────────────────────────────────────────────────────

type Door = { name: string; setup?: (w: World) => Promise<void>; first: (a: Api) => Promise<Reply>; other: (w: World) => Promise<{ api: Api; reply: Reply }>; firstIsAccept: boolean; lease?: true };
const DOORS: Door[] = [
  {
    name: "opposite accepts", setup: (w) => addReversed(w), firstIsAccept: true,
    first: (a) => a.accept(BEN, REQUEST),
    other: async (w) => { const api = await w.api(); return { api, reply: await api.accept(ANA, REVERSED) }; },
  },
  {
    name: "accept, then the other opens a thread", firstIsAccept: true,
    first: (a) => a.accept(BEN, REQUEST),
    other: async (w) => { const api = await w.api(); return { api, reply: await api.call(ANA, "POST", `/users/${BEN}/open-thread`) }; },
  },
  {
    name: "open a thread, then the other accepts", firstIsAccept: false,
    first: (a) => a.call(ANA, "POST", `/users/${BEN}/open-thread`),
    other: async (w) => { const api = await w.api(); return { api, reply: await api.accept(BEN, REQUEST) }; },
  },
  {
    name: "a worker held past its lease, and the takeover", firstIsAccept: true, lease: true,
    first: (a) => a.accept(BEN, REQUEST),
    other: async (w) => { const api = await w.api({ clockOffsetMs: PAST_LEASE_MS }); return { api, reply: await api.accept(BEN, REQUEST) }; },
  },
];

describe(`two doors at once [routes=${ROUTES} sql=${SQL_VARIANT}]`, () => {
  for (const door of DOORS) {
    for (const leaver of [null, "ana", "ben"] as const) {
      const id = `doors: ${door.name}${leaver ? `; ${leaver} leaves before the held insert is let go` : ""}`;
      it(id, () => withWorld(async (w) => {
        await door.setup?.(w);
        const first = await w.api();
        const s = scheduler(w);
        const held = s.hold(by(first, "members:create"));
        const pending = door.first(first);
        await held.reached;
        const other = await door.other(w);
        assert.ok([200, 201].includes(other.reply.status), `fixture: the other request completes (${JSON.stringify(other.reply.body)})`);
        const winner = other.reply.body.threadId as string;
        const decidedBefore = (await w.gw.rows("message_requests", { id: REQUEST }))[0]!.responded_at;
        if (door.lease) await first.advance(PAST_LEASE_MS);
        let left: Reply | undefined;
        if (leaver) {
          left = await other.api.call(leaver === "ana" ? ANA : BEN, "POST", `/threads/${winner}/leave`);
          assert.equal(left.status, 200, "fixture: the departure is stored");
        }
        held.open();
        const reply = await pending;
        await w.settle();
        const o = await observe(w, other.api);
        const after = o.conversations.find((c) => c.id === winner);
        matrix(id, {
          first: said(reply), other: said(other.reply),
          conversations: o.conversations.length, secondCreated: o.conversations.length > 1,
          departedBackIn: leaver ? o.conversations.some((c) => c[leaver] === "active") : null,
          firstNamesAnother: !!reply.body?.threadId && reply.body.threadId !== winner,
          requestStatus: o.request.status, reoffered: o.request.status === "pending" || o.listedForBen,
          introsOfRequest: o.intros, staleIntro: leaver ? o.conversations.some((c) => c.id !== winner && c.intro > 0) : null,
          noticesForRequest: o.notices.filter((n) => n.requestId === REQUEST).length,
          noticeNamesAnother: o.notices.some((n) => n.threadId !== winner),
          trust: o.trust, empty: o.empty,
          decisionKept: decidedBefore === null || o.request.responded_at === decidedBefore,
        });

        // What should hold.
        assert.equal(directs(o).length, 1, `one direct conversation for the two, saw ${o.conversations.length}: ${JSON.stringify(o.conversations)}`);
        assert.ok(after, "the other request's conversation is still there");
        if (leaver) assert.equal(after![leaver], "left", "the departure from the conversation stands");
        if (leaver) assert.ok(!o.conversations.some((c) => c[leaver] === "active"), `${leaver} left after the first request was decided, and is active in a conversation again`);
        honest(reply, o, "the held request");
        if (reply.body?.threadId) assert.equal(reply.body.threadId, winner, "the held request names the one conversation");
        assert.equal(o.request.status, "accepted", `the request is ${o.request.status}: it was offered again`);
        assert.equal(o.listedForBen, false, "the accepted request is listed in the recipient's inbox again");
        assert.ok(o.intros <= 1, `the sender's introduction appears ${o.intros} times`);
        if (leaver) assert.ok(!o.conversations.some((c) => c.id !== winner && c.intro > 0), "an introduction was written into a conversation formed after the departure");
        assert.ok(o.notices.filter((n) => n.requestId === REQUEST).length <= 1, "request.accepted repeated");
        assert.ok(o.notices.every((n) => n.threadId === winner), `a notice names another conversation: ${JSON.stringify(o.notices)}`);
        assert.ok(o.trust <= (door.name === "opposite accepts" ? 4 : 2), `trust awards: ${o.trust}`);
        if (decidedBefore !== null) assert.equal(o.request.responded_at, decidedBefore, "the original decision time changed");
        assert.equal(o.empty, 0, "an empty thread is left behind");
      }));
    }
  }
});

// ── 2. A newer decision at the last write boundary ───────────────────────────
//
// Ben accepts Ana's request and is held at a write. Then a newer decision lands.
// "stale" also moves the held process past its lease and lets another process
// try to finish the accept before the held write goes in. The boundary is the
// member insert (the conversation) or the introduction insert (the last write).
//
// Ben's later request is made AFTER the decision: the candidate dates a
// withdrawal by its request's created_at ("A withdrawal stores no time of its
// own"), so a request made before the decision and withdrawn after it is older.
//
// A decline or withdrawal dated at or after the decision is, by the candidate's
// own rule, "a newer decision stands": readAcceptProgress answers such an accept
// 'answered' and the route replies 400 (baseline/INTEGRATION.md §4, "Somebody left,
// or refused a newer request, since"). At the member insert that must still hold.

type Newer = { name: string; land: (w: World, api: Api) => Promise<void>; forbidsIntro: boolean; refusesReply?: true; answersAccept?: true };
const laterRequest = (w: World) => w.gw.insert("message_requests", { id: REVERSED, sender_id: BEN, recipient_id: ANA, preview_text: REVERSED_PREVIEW, created_at: new Date().toISOString() });
const NEWER: Newer[] = [
  {
    name: "Ana declines Ben's later request", forbidsIntro: false, answersAccept: true,
    land: async (w, api) => { await laterRequest(w); assert.equal((await api.call(ANA, "POST", `/message-requests/${REVERSED}/decline`)).status, 200); },
  },
  {
    name: "Ben withdraws his later request", forbidsIntro: false, answersAccept: true,
    land: async (w, api) => { await laterRequest(w); assert.equal((await api.call(BEN, "POST", `/message-requests/${REVERSED}/cancel`)).status, 200); },
  },
  {
    name: "Ana blocks Ben", forbidsIntro: true, refusesReply: true,
    land: async (_w, api) => { const r = await api.call(ANA, "POST", `/users/${BEN}/block`); assert.equal(r.status, 200, JSON.stringify(r.body)); },
  },
  {
    name: "Ana's account is deleted", forbidsIntro: true,
    // AccountDeletionService: her messages are deleted, the profile becomes a tombstone.
    // The candidate's rule for a deleted sender (messagingAcceptRaces "is not written in the
    // name of an account that has been deleted", reviewAccept): 200, the conversation, no introduction.
    land: async (w) => { await w.gw.sql(`DELETE FROM messages WHERE sender_id='${ANA}'`); await w.gw.sql(`UPDATE profiles SET account_status='deleted' WHERE id='${ANA}'`); },
  },
];

describe(`a newer decision at the last write boundary [routes=${ROUTES} sql=${SQL_VARIANT}]`, () => {
  for (const boundary of ["members:create", "preview:insert"] as const) {
    for (const newer of NEWER) {
      for (const stale of [false, true]) {
        if (boundary === "preview:insert" && stale) continue; // the introduction id is the request's: a takeover's and the held write are one row
        const id = `boundary ${boundary === "members:create" ? "(conversation)" : "(introduction)"}: ${newer.name}${stale ? ", the held worker is past its lease and a takeover was tried" : ", within the lease"}`;
        it(id, () => withWorld(async (w) => {
          const first = await w.api();
          const side = await w.api();
          const s = scheduler(w);
          const held = s.hold(by(first, boundary));
          const pending = first.accept(BEN, REQUEST);
          await held.reached;
          const decided = (await w.gw.rows("message_requests", { id: REQUEST }))[0]!.responded_at;
          await newer.land(w, side);
          let takeover: Reply | undefined;
          if (stale) {
            await first.advance(PAST_LEASE_MS);
            takeover = await (await w.api({ clockOffsetMs: PAST_LEASE_MS })).accept(BEN, REQUEST);
          }
          held.open();
          const reply = await pending;
          await w.settle();
          const o = await observe(w, side);
          matrix(id, {
            first: said(reply), takeover: said(takeover), conversations: o.conversations.length,
            secondCreated: o.conversations.length > 1, requestStatus: o.request.status, reoffered: o.request.status === "pending" || o.listedForBen,
            introsOfRequest: o.intros, noticesForRequest: o.notices.length, trust: o.trust, empty: o.empty,
            decisionKept: o.request.responded_at === decided, reversed: o.reversed?.status ?? null,
          });
          assert.ok(o.conversations.length <= 1, `a second conversation: ${JSON.stringify(o.conversations)}`);
          honest(reply, o, "the held accept");
          if (takeover) honest(takeover, o, "the takeover");
          if (takeover?.body?.threadId && reply.body?.threadId) assert.equal(reply.body.threadId, takeover.body.threadId);
          assert.equal(o.request.status, "accepted", "offered again");
          assert.equal(o.listedForBen, false, "listed in the inbox again");
          assert.equal(o.request.responded_at, decided, "the original decision time changed");
          if (o.reversed) assert.notEqual(o.reversed.status, "pending", "the newer refusal was overwritten");
          assert.ok(o.intros <= 1, "introduction repeated");
          if (newer.forbidsIntro) assert.equal(o.intros, 0, "an introduction was written after a block or a deletion");
          if (newer.refusesReply) {
            assert.equal(reply.status, 403);
            assert.equal(reply.body.threadId, undefined);
            assert.equal(o.notices.length, 0);
            assert.equal(o.trust, 0);
          }
          if (newer.answersAccept && boundary === "preview:insert") {
            assert.equal(o.intros, 0);
            assert.equal(reply.status, 400);
          }
          if (newer.refusesReply && takeover) assert.notEqual(takeover.status, 200, "the takeover reported success across a block");
          if (newer.answersAccept && boundary === "members:create") {
            assert.equal(o.conversations.length, 0, "a conversation was formed after a newer refusal, which the candidate answers 'a newer decision stands'");
            assert.notEqual(reply.status, 200, "the held accept reported success across a newer refusal");
            if (takeover) assert.notEqual(takeover.status, 200, "the takeover reported success across a newer refusal");
          }
          assert.ok(o.notices.length <= 1, "request.accepted repeated");
          assert.equal(o.empty, 0, "an empty thread is left behind");
        }));
      }
    }
  }

  it("boundary: the held worker wakes a day later, past the introduction window", () => withWorld(async (w) => {
    const first = await w.api();
    const side = await w.api();
    const s = scheduler(w);
    const held = s.hold(by(first, "members:create"));
    const pending = first.accept(BEN, REQUEST);
    await held.reached;
    await first.advance(25 * HOUR);
    held.open();
    const reply = await pending;
    await w.settle();
    const o = await observe(w, side);
    matrix("boundary: the held worker wakes a day later, past the introduction window", { first: said(reply), conversations: o.conversations.length, introsOfRequest: o.intros, noticesForRequest: o.notices.length, requestStatus: o.request.status });
    honest(reply, o, "the held accept");
    assert.ok(o.conversations.length <= 1);
    assert.equal(o.intros, 0, "the introduction was written 25 hours after the decision; a retry would not write it (INTRODUCTION_WINDOW_MS)");
  }));
});

// ── 3. Stale rejoins ─────────────────────────────────────────────────────────

describe(`stale rejoins [routes=${ROUTES} sql=${SQL_VARIANT}]`, () => {
  it("rejoin: Ben opens their conversation, Ana leaves it while his rejoin is held", () => withWorld(async (w) => {
    const at = "2026-10-01T00:00:00.000Z";
    await w.gw.insert("message_threads", { id: OLD_THREAD, created_at: at, updated_at: at });
    await w.gw.insert("message_thread_members", { thread_id: OLD_THREAD, user_id: ANA, joined_at: at }, { thread_id: OLD_THREAD, user_id: BEN, joined_at: at });
    const [first, side] = [await w.api(), await w.api()];
    const s = scheduler(w);
    const held = s.hold(by(first, "members:rejoin"));
    const pending = first.call(BEN, "POST", `/users/${ANA}/open-thread`);
    await held.reached;
    assert.equal((await side.call(ANA, "POST", `/threads/${OLD_THREAD}/leave`)).status, 200);
    held.open();
    const reply = await pending;
    const o = await observe(w, side);
    const id = "rejoin: Ben opens their conversation, Ana leaves it while his rejoin is held";
    matrix(id, { first: said(reply), ana: o.conversations[0]?.ana, departedBackIn: o.conversations[0]?.ana === "active", conversations: o.conversations.length });
    assert.equal(o.conversations[0]!.ana, "left", "a departure newer than the open was undone by it");
    honest(reply, o, "the held open");
    // Positive control: a fresh open after the departure is authorized and does reopen it.
    const fresh = await side.call(BEN, "POST", `/users/${ANA}/open-thread`);
    assert.deepEqual([fresh.status, fresh.body?.threadId], [200, OLD_THREAD], JSON.stringify(fresh.body));
    assert.equal((await observe(w, side)).conversations[0]!.ana, "active");
  }));

  it("rejoin: the accept rejoins an old conversation, Ana leaves while it is held (control)", () => withWorld(async (w) => {
    const at = "2026-10-01T00:00:00.000Z";
    await w.gw.insert("message_threads", { id: OLD_THREAD, created_at: at, updated_at: at });
    await w.gw.insert("message_thread_members", { thread_id: OLD_THREAD, user_id: ANA, joined_at: at }, { thread_id: OLD_THREAD, user_id: BEN, joined_at: at, left_at: "2026-11-02T00:00:00.000Z" });
    const [first, side] = [await w.api(), await w.api()];
    const s = scheduler(w);
    const held = s.hold(by(first, "members:rejoin"));
    const pending = first.accept(BEN, REQUEST);
    await held.reached;
    assert.equal((await side.call(ANA, "POST", `/threads/${OLD_THREAD}/leave`)).status, 200);
    held.open();
    const reply = await pending;
    const o = await observe(w, side);
    matrix("rejoin: the accept rejoins an old conversation, Ana leaves while it is held (control)", { first: said(reply), ana: o.conversations[0]?.ana, ben: o.conversations[0]?.ben, requestStatus: o.request.status });
    assert.equal(o.conversations[0]!.ana, "left");
    honest(reply, o, "the held accept");
    assert.equal(o.request.status, "accepted");
  }));

  it("rejoin: refused as taken, and the person in the winner's conversation leaves before the loser adopts it", () => withWorld(async (w) => {
    const [first, side] = [await w.api(), await w.api()];
    const s = scheduler(w);
    const heldInsert = s.hold(by(first, "members:create"));
    const heldAdopt = s.hold(by(first, "members:rejoin"));
    const pending = first.call(ANA, "POST", `/users/${BEN}/open-thread`);
    await heldInsert.reached;
    const accepted = await side.accept(BEN, REQUEST);
    assert.equal(accepted.status, 200);
    heldInsert.open();
    const adopting = await Promise.race([heldAdopt.reached.then(() => true), pending.then(() => false)]);
    if (adopting) {
      assert.equal((await side.call(BEN, "POST", `/threads/${accepted.body.threadId}/leave`)).status, 200);
      heldAdopt.open();
    }
    const reply = await pending;
    await w.settle();
    const o = await observe(w, side);
    const id = "rejoin: refused as taken, and the person in the winner's conversation leaves before the loser adopts it";
    matrix(id, { first: said(reply), adoptionReached: adopting, conversations: o.conversations.length, ben: o.conversations.map((c) => c.ben), departedBackIn: adopting ? o.conversations.some((c) => c.ben === "active") : null });
    assert.ok(directs(o).length <= 1, `conversations: ${JSON.stringify(o.conversations)}`);
    if (adopting) assert.ok(!o.conversations.some((c) => c.ben === "active"), "Ben left after Ana's open was decided, and the loser put him back");
    honest(reply, o, "the loser");
  }));

  it("refused as taken, and the winner cannot be read: the request is not offered again", () => withWorld(async (w) => {
    const [first, side] = [await w.api(), await w.api()];
    const s = scheduler(w);
    const held = s.hold(by(first, "members:create"));
    const pending = first.accept(BEN, REQUEST);
    await held.reached;
    const opened = await side.call(ANA, "POST", `/users/${BEN}/open-thread`);
    assert.ok([200, 201].includes(opened.status));
    // Every membership read the loser makes after its held insert fails. The
    // held insert has already passed the hook, so this one sees only what follows it.
    const unreadable = (op: Op) => op.worker === first.name && op.label === "read:message_thread_members";
    w.gw.before = async (op) => unreadable(op) ? { error: { status: 500, code: "57014", message: "timeout" } } : undefined;
    held.open();
    const reply = await pending;
    w.gw.before = null;
    await w.settle();
    const o = await observe(w, side);
    matrix("refused as taken, and the winner cannot be read: the request is not offered again", { first: said(reply), requestStatus: o.request.status, reoffered: o.request.status === "pending" || o.listedForBen, conversations: o.conversations.length, empty: o.empty });
    assert.ok(directs(o).length <= 1);
    honest(reply, o, "the loser");
    assert.equal(o.request.status, "accepted", "offered again while the two have a conversation");
  }));
});

// ── 4. Fresh, authorized conversations: positive controls ────────────────────

describe(`positive controls [routes=${ROUTES} sql=${SQL_VARIANT}]`, () => {
  it("control: an undisturbed accept and an undisturbed open", () => withWorld(async (w) => {
    const api = await w.api();
    const r = await api.accept(BEN, REQUEST);
    await w.settle();
    const o = await observe(w, api);
    assert.equal(r.status, 200);
    assert.deepEqual([o.conversations.length, o.conversations[0]!.ana, o.conversations[0]!.ben, o.intros, o.notices.length, o.trust, o.empty], [1, "active", "active", 1, 1, 2, 0]);
    const again = await api.call(ANA, "POST", `/users/${BEN}/open-thread`);
    assert.deepEqual([again.status, again.body.threadId, again.body.created], [200, r.body.threadId, false]);
    matrix("control: an undisturbed accept and an undisturbed open", { first: said(r), conversations: o.conversations.length });
  }));

  it("control: a request declined before a fresh open does not stop the open", () => withWorld(async (w) => {
    const api = await w.api();
    assert.equal((await api.call(BEN, "POST", `/message-requests/${REQUEST}/decline`)).status, 200);
    const opened = await api.call(ANA, "POST", `/users/${BEN}/open-thread`);
    const o = await observe(w, api);
    matrix("control: a request declined before a fresh open does not stop the open", { first: said(opened), conversations: o.conversations.length });
    assert.deepEqual([opened.status, opened.body.created, o.conversations.length, o.conversations[0]?.ana, o.conversations[0]?.ben], [201, true, 1, "active", "active"]);
  }));

  it("control: after Ana leaves, a fresh open by Ben reopens the same conversation", () => withWorld(async (w) => {
    const api = await w.api();
    const r = await api.accept(BEN, REQUEST);
    assert.equal((await api.call(ANA, "POST", `/threads/${r.body.threadId}/leave`)).status, 200);
    const opened = await api.call(BEN, "POST", `/users/${ANA}/open-thread`);
    const o = await observe(w, api);
    matrix("control: after Ana leaves, a fresh open by Ben reopens the same conversation", { first: said(opened), conversations: o.conversations.length, ana: o.conversations[0]?.ana });
    assert.deepEqual([opened.status, opened.body.threadId, o.conversations.length, o.conversations[0]!.ana], [200, r.body.threadId, 1, "active"]);
  }));

  it("control: after Ana leaves, her new request accepted by Ben reopens the same conversation", () => withWorld(async (w) => {
    const api = await w.api();
    const r = await api.accept(BEN, REQUEST);
    await w.settle();
    assert.equal((await api.call(ANA, "POST", `/threads/${r.body.threadId}/leave`)).status, 200);
    const NEXT = "0a0a0a0a-0000-4000-8000-00000000000a";
    await w.gw.insert("message_requests", { id: NEXT, sender_id: ANA, recipient_id: BEN, preview_text: "Me again", created_at: new Date(Date.now() + 1000).toISOString() });
    const again = await (await w.api({ clockOffsetMs: 2000 })).accept(BEN, NEXT);
    const o = await observe(w, api);
    matrix("control: after Ana leaves, her new request accepted by Ben reopens the same conversation", { first: said(again), conversations: o.conversations.length, ana: o.conversations[0]?.ana });
    assert.deepEqual([again.status, again.body.threadId, o.conversations.length, o.conversations[0]!.ana], [200, r.body.threadId, 1, "active"], JSON.stringify(again.body));
  }));

  it("control: opposite accepts one after the other reach one conversation", () => withWorld(async (w) => {
    await addReversed(w);
    const api = await w.api();
    const a = await api.accept(BEN, REQUEST);
    const b = await api.accept(ANA, REVERSED);
    await w.settle();
    const o = await observe(w, api);
    matrix("control: opposite accepts one after the other reach one conversation", { first: said(a), other: said(b), conversations: o.conversations.length });
    assert.deepEqual([a.status, b.status, b.body.threadId, o.conversations.length], [200, 200, a.body.threadId, 1]);
  }));

  for (const kind of ["event", "trip", "circle", "group"] as const) {
    it(`control: a ${kind} conversation of exactly the two stays separate, and the accept opens their own`, () => withWorld(async (w) => {
      const other = "0b0b0b0b-0000-4000-8000-00000000000b";
      if (kind === "event") {
        await w.gw.insert("message_threads", { id: other, thread_type: "direct", title: "Night market walk" });
        await w.gw.insert("events", { host_id: BEN, title: "Night market walk", chat_thread_id: other });
      } else {
        await w.gw.insert("message_threads", { id: other, thread_type: kind, ...(kind === "trip" ? { trip_id: other } : kind === "circle" ? { circle_owner_id: BEN } : {}) });
      }
      await w.gw.insert("message_thread_members", { thread_id: other, user_id: ANA }, { thread_id: other, user_id: BEN });
      const api = await w.api();
      const r = await api.accept(BEN, REQUEST);
      await w.settle();
      const o = await observe(w, api);
      matrix(`control: a ${kind} conversation of exactly the two stays separate, and the accept opens their own`, { first: said(r), conversations: o.conversations.length });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.notEqual(r.body.threadId, other);
      const kept = o.conversations.find((c) => c.id === other)!;
      assert.deepEqual([kept.ana, kept.ben, kept.intro], ["active", "active", 0], "the other conversation is untouched");
      assert.equal(directs(o).length, 1);
    }));
  }
});

// ── 5. Reconciling stranded requests ─────────────────────────────────────────
//
// Identify using both timestamps. Only the database owner can complete a
// stranded request. An old fingerprint can never undo a newer decision.

const STRANDED_AGO = "2 hours";
async function strand(w: World, opts: { leaseAgo?: string } = {}): Promise<void> {
  await w.gw.sql(`UPDATE message_requests SET status='accepted', responded_at=now()-interval '${STRANDED_AGO}', updated_at=now()-interval '${opts.leaseAgo ?? STRANDED_AGO}' WHERE id='${REQUEST}'`);
}
async function identify(w: World): Promise<Array<{ request_id: string; responded_at: string; updated_at?: string }>> {
  return w.gw.sql(`SELECT * FROM stranded_message_requests(100)`) as any;
}
/** Supply the fingerprint captured by the read-only step. */
async function reconcile(w: World, row: { request_id: string; responded_at: string; updated_at?: string }): Promise<string> {
  return (await w.gw.sql(`SELECT complete_stranded_message_request($1, $2, $3) AS outcome`, row.request_id, row.responded_at, row.updated_at ?? null))[0]!.outcome;
}
const decisionOf = async (w: World) => (await w.gw.rows("message_requests", { id: REQUEST }))[0]!.responded_at as string | null;
const HOURS_2 = 2 * HOUR;

describe(`reconciling stranded requests [routes=${ROUTES} sql=${SQL_VARIANT}]`, () => {
  it("reconcile: a stranded request is identified, and the operator step finishes it without re-offering", () => withWorld(async (w) => {
    await strand(w);
    const decided = await decisionOf(w);
    const found = await identify(w);
    assert.deepEqual(found.map((r) => r.request_id), [REQUEST]);
    const outcome = await reconcile(w, found[0]!);
    const api = await w.api();
    const o = await observe(w, api);
    const again = await api.accept(BEN, REQUEST);
    await w.settle();
    const after = await observe(w, api);
    matrix("reconcile: a stranded request is identified, and the operator step finishes it without re-offering", { outcome, requestStatus: o.request.status, decisionKept: o.request.responded_at === decided, reoffered: o.request.status === "pending" || o.listedForBen, conversations: o.conversations.length, introsAfterOperator: o.intros, notices: o.notices.length, trust: o.trust, retry: said(again), introsAfterRetry: after.intros });
    assert.equal(o.request.status, "accepted", "the operator step put the request back to pending");
    assert.equal(o.request.responded_at, decided, "the operator step changed the decision time");
    assert.equal(o.listedForBen, false, "the request, its sender's profile and preview are shown to the recipient again");
    assert.equal(directs(o).length, 1, "no conversation after reconciling");
    assert.deepEqual([o.conversations[0]!.ana, o.conversations[0]!.ben], ["active", "active"]);
    assert.deepEqual([o.intros, o.notices.length, o.trust], [0, 0, 0], "the operator step wrote an introduction, a notice or an award");
    // The recipient's own retry, as the candidate already allows, finds the conversation.
    assert.deepEqual([again.status, again.body?.threadId], [200, o.conversations[0]!.id], JSON.stringify(again.body));
    assert.ok(after.intros <= 1);
  }));

  it("reconcile: the conversation both left before the decision is reopened, history and ids kept", () => withWorld(async (w) => {
    const at = "2026-10-01T00:00:00.000Z";
    await w.gw.insert("message_threads", { id: OLD_THREAD, created_at: at, updated_at: at });
    await w.gw.insert("message_thread_members", { thread_id: OLD_THREAD, user_id: ANA, joined_at: at, left_at: "2026-11-01T00:00:00.000Z" }, { thread_id: OLD_THREAD, user_id: BEN, joined_at: at, left_at: "2026-11-02T00:00:00.000Z" });
    await w.gw.insert("messages", { thread_id: OLD_THREAD, sender_id: BEN, body: "from October", created_at: at });
    await strand(w);
    const found = await identify(w);
    assert.deepEqual(found.map((r) => r.request_id), [REQUEST]);
    const outcome = await reconcile(w, found[0]!);
    const api = await w.api();
    const o = await observe(w, api);
    matrix("reconcile: the conversation both left before the decision is reopened, history and ids kept", { outcome, conversations: o.conversations.length, requestStatus: o.request.status, threadKept: o.conversations[0]?.id === OLD_THREAD });
    assert.equal(o.request.status, "accepted", "offered again");
    assert.deepEqual(o.conversations.map((c) => [c.id, c.ana, c.ben]), [[OLD_THREAD, "active", "active"]]);
    assert.equal((await w.gw.rows("messages", { thread_id: OLD_THREAD })).length, 1, "the old history is kept");
  }));

  for (const [name, fixture, listedByV1] of [
    ["someone left the conversation after the decision", async (w: World) => {
      const at = "2026-10-01T00:00:00.000Z";
      await w.gw.insert("message_threads", { id: OLD_THREAD, created_at: at, updated_at: at });
      await w.gw.insert("message_thread_members", { thread_id: OLD_THREAD, user_id: ANA, joined_at: at }, { thread_id: OLD_THREAD, user_id: BEN, joined_at: at });
      await strand(w);
      await w.gw.sql(`UPDATE message_thread_members SET left_at=now()-interval '1 hour' WHERE thread_id='${OLD_THREAD}' AND user_id='${ANA}'`);
    }, false],
    ["a process still holds the lease (updated_at five minutes ago)", (w: World) => strand(w, { leaseAgo: "5 minutes" }), true],
    ["the sender's account is deleted", async (w: World) => { await strand(w); await w.gw.sql(`UPDATE profiles SET account_status='deleted' WHERE id='${ANA}'`); }, false],
    ["the sender is suspended", async (w: World) => { await strand(w); await w.gw.insert("user_account_states", { user_id: ANA, state: "suspended" }); }, true],
    ["the sender is deactivated", async (w: World) => { await strand(w); await w.gw.sql(`UPDATE profiles SET account_status='deactivated' WHERE id='${ANA}'`); }, true],
    ["one blocked the other", async (w: World) => { await strand(w); await w.gw.insert("blocks", { blocker_id: BEN, blocked_id: ANA }); }, false],
    ["a newer request between the two was declined", async (w: World) => { await strand(w); await w.gw.insert("message_requests", { id: REVERSED, sender_id: BEN, recipient_id: ANA, preview_text: REVERSED_PREVIEW, status: "declined", created_at: new Date().toISOString(), responded_at: new Date().toISOString() }); }, false],
  ] as const) {
    const id = `reconcile: not identified when ${name}`;
    it(id, () => withWorld(async (w) => {
      await fixture(w);
      const found = await identify(w);
      matrix(id, { identified: found.length, v1ListsIt: listedByV1 });
      assert.deepEqual(found, [], `identified a request whose permission or lease ${name}`);
    }));
  }

  for (const [name, land] of [
    ["a newer request is declined", async (w: World, api: Api) => { await laterRequest(w); assert.equal((await api.call(ANA, "POST", `/message-requests/${REVERSED}/decline`)).status, 200); }],
    ["one blocks the other", async (_w: World, api: Api) => { assert.equal((await api.call(ANA, "POST", `/users/${BEN}/block`)).status, 200); }],
    ["the sender's account is deleted", async (w: World) => { await w.gw.sql(`UPDATE profiles SET account_status='deleted' WHERE id='${ANA}'`); }],
  ] as const) {
    const id = `reconcile: identified, then ${name} before the operator step`;
    it(id, () => withWorld(async (w) => {
      await strand(w);
      const decided = await decisionOf(w);
      const found = await identify(w);
      assert.equal(found.length, 1);
      const api = await w.api();
      await land(w, api);
      const outcome = await reconcile(w, found[0]!);
      const o = await observe(w, api);
      matrix(id, { outcome, conversations: o.conversations.length, requestStatus: o.request.status, decisionKept: o.request.responded_at === decided });
      assert.equal(o.conversations.length, 0, "the operator step acted on what it identified, not on what stands now");
      assert.equal(o.request.status, "accepted");
      assert.equal(o.request.responded_at, decided);
    }));
  }

  it("reconcile: the operator step finishes while the original worker is held; the worker then loses", () => withWorld(async (w) => {
    // The worker decided two hours ago by its own clock: by the database's, its lease is long gone.
    const first = await w.api({ clockOffsetMs: -HOURS_2 });
    const s = scheduler(w);
    const held = s.hold(by(first, "members:create"));
    const pending = first.accept(BEN, REQUEST);
    await held.reached;
    const decided = await decisionOf(w);
    const found = await identify(w);
    assert.deepEqual(found.map((r) => r.request_id), [REQUEST], "fixture: the held accept is identified as stranded");
    const outcome = await reconcile(w, found[0]!);
    const side = await w.api();
    const mid = await observe(w, side);
    held.open();
    const reply = await pending;
    await w.settle();
    const o = await observe(w, side);
    const id = "reconcile: the operator step finishes while the original worker is held; the worker then loses";
    matrix(id, { outcome, first: said(reply), conversations: o.conversations.length, requestStatus: o.request.status, reoffered: o.request.status === "pending" || o.listedForBen, decisionKept: o.request.responded_at === decided, introsOfRequest: o.intros, notices: o.notices.length, trust: o.trust, empty: o.empty, namesOperatorConversation: reply.body?.threadId === mid.conversations[0]?.id });
    assert.equal(directs(o).length, 1, `conversations: ${JSON.stringify(o.conversations)}`);
    honest(reply, o, "the worker that lost");
    if (reply.body?.threadId && mid.conversations[0]) assert.equal(reply.body.threadId, mid.conversations[0].id, "the losing worker names another conversation");
    assert.equal(o.request.status, "accepted");
    assert.equal(o.listedForBen, false);
    assert.equal(o.request.responded_at, decided, "the original decision time changed");
    assert.ok(o.intros <= 1 && o.notices.length <= 1 && o.trust <= 2, `introductions ${o.intros}, notices ${o.notices.length}, awards ${o.trust}`);
    assert.equal(o.empty, 0);
  }));

  it("reconcile: a process takes the lease after identification; the operator step stands aside", () => withWorld(async (w) => {
    await strand(w);
    const found = await identify(w);
    assert.equal(found.length, 1);
    const resumer = await w.api();
    const s = scheduler(w);
    const held = s.hold(by(resumer, "members:create"));
    const pending = resumer.accept(BEN, REQUEST);
    await held.reached;
    const outcome = await reconcile(w, found[0]!);
    held.open();
    const reply = await pending;
    await w.settle();
    const o = await observe(w, resumer);
    matrix("reconcile: a process takes the lease after identification; the operator step stands aside", { outcome, first: said(reply), conversations: o.conversations.length, requestStatus: o.request.status });
    assert.equal(directs(o).length, 1);
    honest(reply, o, "the resumer");
    assert.equal(o.request.status, "accepted");
    assert.equal(outcome, "changed");
  }));
});

describe("the last checks before an introduction", () => {
  for (const [name, statement, expected] of [
    ["encryption enabled", "UPDATE message_threads SET is_e2ee=true", 200],
    ["source erased before the profile tombstone", "UPDATE message_requests SET preview_text=NULL", 200],
    ["text changed", "UPDATE message_requests SET preview_text='replacement text'", 200],
    ["a member leaves", "UPDATE message_thread_members SET left_at=now()", 400],
    ["the decision changes", "UPDATE message_requests SET status='cancelled'", 400],
    ["account suspended", `INSERT INTO user_account_states(user_id,state) VALUES ('${ANA}','suspended')`, 200],
    ["a third person appears", `INSERT INTO message_thread_members(thread_id,user_id) SELECT id,'${CLEO}' FROM message_threads`, 400],
    ["the recipient blocks", `INSERT INTO blocks(blocker_id,blocked_id) VALUES ('${BEN}','${ANA}')`, 403],
  ] as const) {
    it(name, () => withWorld(async w => {
      const api = await w.api();
      const hold = scheduler(w).hold(by(api, "preview:insert"));
      const sent = api.accept();
      await hold.reached;
      try { await w.gw.sql(statement); } finally { hold.open(); }
      const reply = await sent;
      assert.equal(reply.status, expected);
      if (expected !== 200) assert.equal(reply.body.threadId, undefined);
      assert.deepEqual(await w.gw.rows("messages"), []);
      assert.equal((await w.gw.rows("message_threads"))[0]!.last_message_at, null);
      assert.ok(!w.gw.ops.some(op => op.label === "thread:activity"));
    }));
  }
});

describe("the PostgreSQL pair lock", () => {
  for (const kind of ["block", "decline", "withdrawal"] as const) {
    it(`a committed ${kind} wins while the conversation writer is waiting`, () => withWorld(async w => {
      const {pool} = w.gw.store as import("../../../../artifacts/api-server/src/test/helpers/acceptRecoveryPostgres.ts").PostgresStore;
      const first = await pool.connect(), second = await pool.connect();
      try {
        const at = new Date(Date.now()-60000).toISOString();
        await w.gw.insert("message_threads", {id: OLD_THREAD});
        await first.query("BEGIN");
        if (kind === "block") await first.query("INSERT INTO blocks(blocker_id,blocked_id) VALUES($1,$2)",[ANA,BEN]);
        else {
          await laterRequest(w);
          await first.query("UPDATE message_requests SET status=$1,responded_at=now() WHERE id=$2",
            [kind === "decline" ? "declined" : "cancelled", REVERSED]);
        }
        const pid = (await second.query("SELECT pg_backend_pid() pid")).rows[0].pid;
        const insert = second.query("INSERT INTO message_thread_members(thread_id,user_id,joined_at) VALUES ($1,$2,$4),($1,$3,$4)",
          [OLD_THREAD,ANA,BEN,at]).then(() => null, err => err);
        const until = Date.now()+5000;
        while (!(await pool.query("SELECT 1 FROM pg_locks WHERE pid=$1 AND NOT granted AND locktype='advisory'",[pid])).rowCount) {
          assert.ok(Date.now()<until, "writer never waited for the newer decision");
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        await first.query("COMMIT");
        const error = await insert;
        assert.equal(error?.code, "55000");
        assert.match(error.message, kind === "block" ? /direct_conversation_blocked/ : /direct_conversation_refusal_stands/);
        assert.deepEqual(await w.gw.rows("message_thread_members"), []);
      } finally {
        await first.query("ROLLBACK");
        first.release(); second.release();
      }
    }));
  }
});
