/**
 * The chat of a Buddy booking, from accept to a message the other person reads.
 *
 * Before 4405 both checks on message_threads refused thread_type
 * 'rent_buddy_booking': accept created no chat and said nothing, and the chat
 * route answered 500. Without 4405 this file fails at its first step.
 *
 * The routes, supabase-js and PostgreSQL (with the checks and triggers of the
 * release schema) are real; PostgREST is postgrestSqlBridge. All data is
 * synthetic, and any request to another computer is refused.
 *
 * Simulated by writing the rows, not by playing the whole story: the end of an
 * assignment (a handoff, a withdrawal, a replacement), which the rab_* functions
 * do for reviewed appointments.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import express from "express";
import pg from "pg";
import { THREAD_ALLOWED_STATUSES } from "../../lib/rentBuddyBookingStatus.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { HAVE_DB, LOCAL_DB_URL, asUser, exec, psql, rows, scalar, seedUser } from "./localDb.js";
import { lit, makeBridge, type Bridge, type BridgeEngine } from "./postgrestSqlBridge.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
type Row = Record<string, any>;

const pool = HAVE_DB ? new pg.Pool({ connectionString: LOCAL_DB_URL, max: 12 }) : null;
const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);
let running = 0;
let lastWork = 0;
const engine: BridgeEngine = {
  query: async (sql) => last(await pool!.query(sql)).rows,
  async request(statements, role, claims) {
    running++;
    const c = await pool!.connect();
    try {
      await c.query(`BEGIN; SET LOCAL ROLE ${role}; SET LOCAL TIME ZONE 'UTC'; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
      let out: pg.QueryResult | undefined;
      for (const s of statements) out = last(await c.query(s));
      await c.query("COMMIT");
      const v = out?.rows[0] ? Object.values(out.rows[0])[0] : null;
      return typeof v === "string" ? v : JSON.stringify(v ?? null);
    } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); running--; lastWork = Date.now(); }
  },
};
/** Waits until the work that a request leaves behind has finished. */
async function quiet(ms = 200): Promise<void> {
  lastWork = Date.now();
  while (running > 0 || Date.now() - lastWork < ms) await new Promise((ok) => setTimeout(ok, 20));
}

let server: Server, origin: string, bridge: Bridge;
const people: Record<string, string> = {};
const errors: Array<{ fields: Row; text: string }> = [];
const realFetch = globalThis.fetch;
const realHttps = https.request;
const threads: string[] = [];

async function call(who: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: Row }> {
  const res = await realFetch(`${origin}/api${path}`, {
    method,
    headers: { authorization: `Bearer ${who}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as Row };
}

interface World { traveler: string; buddy: string; stranger: string; profile: string }
let w: World;

/** One more booking between the same two people, on its own day. */
let day = 10;
function booking(status: string, extra: Record<string, string> = {}): string {
  const id = randomUUID();
  const cols = Object.keys(extra).map((k) => `,${k}`).join("");
  const vals = Object.values(extra).map((v) => `,${v}`).join("");
  exec(`SET LOCAL session_replication_role = replica;
    INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,start_time,duration_h,group_size,city,category,total_usd,cash_balance_usd,payment_mode,status,expires_at,created_at,updated_at${cols})
    VALUES('${id}','${w.profile}','${w.traveler}',CURRENT_DATE+${day++},'10:00',3,1,'Testville','food',60,40,'deposit_plus_cash','${status}',now()+interval '1 day',now()-interval '1 hour',now()-interval '1 hour'${vals});`, { single: true });
  return id;
}
const open = (who: string, id: string) => call(who, "POST", `/rent-a-buddy/bookings/${id}/thread`);
const accept = (id: string) => call(w.buddy, "POST", `/rent-a-buddy/bookings/${id}/accept`);
const linkOf = (id: string) => scalar(`SELECT coalesce(telegraph_thread_id::text,'none') FROM public.rent_buddy_bookings WHERE id='${id}'`);
const membersOf = (thread: string) => rows<{ user_id: string }>(`SELECT user_id::text FROM public.message_thread_members WHERE thread_id='${thread}' AND left_at IS NULL ORDER BY 1`).map((r) => r.user_id);
const bookingChats = () => Number(scalar(`SELECT count(*) FROM public.message_threads WHERE thread_type='rent_buddy_booking' AND created_by IN ('${w.traveler}','${w.buddy}')`));
/** The chat is whole: linked, of the right type, with exactly the two people. */
function whole(id: string): string {
  const thread = linkOf(id)!;
  assert.notEqual(thread, "none", "the booking has no chat");
  threads.push(thread);
  assert.deepEqual(membersOf(thread), [w.traveler, w.buddy].sort());
  assert.deepEqual(rows(`SELECT thread_type,trip_id,circle_owner_id,status FROM public.message_threads WHERE id='${thread}'`),
    [{ thread_type: "rent_buddy_booking", trip_id: null, circle_owner_id: null, status: "active" }]);
  return thread;
}
const inbox = async (who: string, thread: string) => ((await call(who, "GET", "/me/threads")).body.threads as Row[]).find((t) => t.id === thread);

/** Runs `body` while the statement `create` is in place, and takes it away again. */
async function whileBroken(create: string, drop: string, body: () => Promise<void>): Promise<void> {
  await quiet(); // psql blocks this process, so nothing of it may still hold a lock
  exec(`CREATE OR REPLACE FUNCTION public.zz_chat_boom() RETURNS trigger LANGUAGE plpgsql AS $b$ BEGIN RAISE EXCEPTION 'boom'; END $b$; ${create}`);
  try { await body(); } finally { await quiet(); exec(`${drop}; DROP FUNCTION public.zz_chat_boom();`); }
}

describe("the chat of a Buddy booking", { skip }, () => {
  before(async () => {
    globalThis.fetch = (() => Promise.reject(new Error("no other computer"))) as typeof fetch;
    https.request = (() => { throw new Error("no other computer"); }) as any;
    bridge = makeBridge(engine, { url: "https://booking-chat.invalid", tokens: () => people });
    bridge.faults.push(({ method, target, params }) =>
      method === "GET" && target === "feature_flags" && params.get("flag") === "eq.rent_buddy_enabled"
        ? { status: 200, body: [{ flag: "rent_buddy_enabled", enabled: true }] } : null);
    _setTestServiceClient(bridge.client);
    const { default: api } = await import("../../routes/index.js");
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as any).log = { info() {}, warn() {}, debug() {}, error: (fields: Row, text: string) => { errors.push({ fields, text }); } };
      next();
    });
    app.use("/api", api);
    app.use((err: any, _req: any, res: any, _next: any) => { res.status(500).json({ error: "threw", message: String(err) }); });
    server = createServer(app);
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    w = { traveler: seedUser("chattraveler"), buddy: seedUser("chatbuddy"), stranger: seedUser("chatstranger"), profile: randomUUID() };
    for (const id of [w.traveler, w.buddy, w.stranger]) people[id] = id;
    const verified = (id: string) => `
      UPDATE public.profiles SET verification_level='id_verified',date_of_birth='1990-01-01',phone_verified_at=now() WHERE id='${id}';
      INSERT INTO public.identity_verifications(user_id,provider,provider_session_id,provider_mode,status,is_over_18,document_country,verified_at) VALUES('${id}','stripe','fixture-${id}','live','verified',true,'US',now());`;
    exec(`${verified(w.traveler)}${verified(w.buddy)}
      WITH party AS (INSERT INTO public.payment_parties(kind,profile_id) VALUES('user','${w.buddy}') RETURNING id)
        INSERT INTO public.rent_buddy_payment_recipients(party_id,provider,recipient_ref,country,settlement_currency,onboarding,charges_enabled,payouts_enabled,livemode) SELECT id,'stripe','fixture-${w.buddy}','US','USD','verified',true,true,false FROM party;
      INSERT INTO public.rent_buddy_profiles(id,user_id,display_name,city,country,status,admin_status,verified,verification_status,hourly_rate_usd) VALUES('${w.profile}','${w.buddy}','Synthetic Buddy','Testville','US','active','active',true,'verified',20);`);
  });

  after(async () => {
    await quiet();
    server.closeAllConnections();
    await new Promise((ok) => server.close(ok));
    _setTestServiceClient(null as any);
    globalThis.fetch = realFetch;
    https.request = realHttps;
    // Only this file's own rows; the people stay, as in the other suites on a disposable database.
    const own = `SELECT id FROM public.message_threads WHERE created_by IN ('${w.traveler}','${w.buddy}')`;
    exec(`DELETE FROM public.messages WHERE thread_id IN (${own}); DELETE FROM public.message_threads WHERE created_by IN ('${w.traveler}','${w.buddy}');`);
    await pool!.end();
  });

  it("from accept to a message the other person reads in the inbox", async () => {
    const id = booking("requested");
    const early = await open(w.traveler, id);
    assert.deepEqual([early.status, early.body.error], [409, "thread_not_available"], "no chat before the answer");
    const accepted = await accept(id);
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    await quiet();
    const thread = whole(id);

    // The two milestones and the card are in it. Nothing wrote them before, because there was no chat.
    assert.deepEqual(rows(`SELECT msg_type,subtype FROM public.messages WHERE thread_id='${thread}' ORDER BY subtype`), [
      { msg_type: "booking_card", subtype: "booking_status_scheduled" },
      { msg_type: "system", subtype: "rent_buddy_accepted" },
      { msg_type: "system", subtype: "rent_buddy_confirmed" },
    ]);

    for (const who of [w.traveler, w.buddy]) {
      const opened = await open(who, id);
      assert.deepEqual([opened.status, opened.body], [200, { threadId: thread, bookingId: id, isNew: false }]);
    }
    for (const [from, to, text] of [[w.traveler, w.buddy, "Where do we meet?"], [w.buddy, w.traveler, "At the old gate."]] as const) {
      const sent = await call(from, "POST", `/threads/${thread}/messages`, { body: text });
      assert.equal(sent.status, 201, JSON.stringify(sent.body));
      await quiet();
      const row = await inbox(to, thread);
      assert.ok(row, "the chat is not in the inbox of the other person");
      assert.deepEqual([row.threadType, row.bookingId, row.tripId, row.circleOwnerId], ["rent_buddy_booking", id, null, null]);
      assert.deepEqual(row.otherMembers.map((m: Row) => m.id), [from]);
      assert.equal(row.lastMessagePreview.body, text);
      assert.ok(row.unreadCount > 0);
      const read = await call(to, "GET", `/threads/${thread}/messages`);
      assert.equal(read.status, 200, JSON.stringify(read.body));
      assert.ok((read.body.messages as Row[]).some((m) => m.body === text && (m.senderId ?? m.sender_id ?? m.sender?.id) === from));
      assert.equal(read.body.permissions.capabilities.canSendMessage, true);
      assert.equal(read.body.permissions.capabilities.canSeeGroupReadReceipts, false, "two people are not a group");
    }
    assert.deepEqual(bridge.unmodelled, []);
  });

  it("accept and 'open chat' at the same moment, with repeated presses: one chat", async () => {
    for (let round = 0; round < 4; round++) {
      const id = booking("requested");
      const presses = await Promise.all([
        accept(id), ...Array.from({ length: 8 }, (_, i) => open(i % 2 ? w.buddy : w.traveler, id)),
      ]);
      assert.equal(presses[0]!.status, 200, JSON.stringify(presses[0]!.body));
      await quiet();
      const again = await Promise.all(Array.from({ length: 6 }, (_, i) => open(i % 2 ? w.buddy : w.traveler, id)));
      const thread = whole(id);
      for (const r of [...presses.slice(1), ...again]) {
        if (r.status === 200) assert.equal(r.body.threadId, thread);
        else assert.deepEqual([r.status, r.body.error], [409, "thread_not_available"]);
      }
      assert.ok(again.every((r) => r.status === 200 && r.body.isNew === false));
    }
    const linked = Number(scalar(`SELECT count(*) FROM public.rent_buddy_bookings WHERE buddy_id='${w.profile}' AND telegraph_thread_id IS NOT NULL`));
    assert.equal(bookingChats(), linked, "a chat exists that no booking names");
  });

  it("two first presses that both wait for the booking: the second one gets the first one's chat", async () => {
    const id = booking("scheduled");
    const holder = await pool!.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM public.rent_buddy_bookings WHERE id=$1 FOR UPDATE", [id]);
      const both = [open(w.traveler, id), open(w.buddy, id)];
      let waiting = 0;
      for (let i = 0; i < 100 && waiting < 2; i++) {
        // Over another connection: inside a transaction this view does not change.
        waiting = Number((await pool!.query("SELECT count(*) n FROM pg_stat_activity WHERE query LIKE '%rab_open_booking_chat%' AND wait_event_type='Lock' AND datname=current_database()")).rows[0].n);
        if (waiting < 2) await new Promise((ok) => setTimeout(ok, 20));
      }
      assert.equal(waiting, 2, "the two presses never met at the booking");
      await holder.query("COMMIT");
      const answers = await Promise.all(both);
      assert.deepEqual(answers.map((r) => r.status), [200, 200]);
      assert.deepEqual(answers.map((r) => r.body.isNew).sort(), [false, true]);
      assert.equal(answers[0]!.body.threadId, answers[1]!.body.threadId);
      assert.equal(answers[0]!.body.threadId, whole(id));
    } finally { await holder.query("ROLLBACK").catch(() => {}); holder.release(); }
  });

  it("a failure at any of the three steps leaves nothing behind; accept still succeeds, and opening it later works", async () => {
    const steps: Array<[string, string, (id: string) => string]> = [
      ["the chat", "message_threads", () => `BEFORE INSERT ON public.message_threads FOR EACH ROW WHEN (NEW.created_by IN ('${w.buddy}','${w.traveler}'))`],
      ["the second member", "message_thread_members", () => `BEFORE INSERT ON public.message_thread_members FOR EACH ROW WHEN (NEW.user_id='${w.buddy}')`],
      ["the link", "rent_buddy_bookings", (id) => `BEFORE UPDATE OF telegraph_thread_id ON public.rent_buddy_bookings FOR EACH ROW WHEN (NEW.id='${id}')`],
    ];
    for (const [step, table, on] of steps) {
      const id = booking("requested");
      const chats = bookingChats();
      await whileBroken(`CREATE TRIGGER zz_chat_boom ${on(id)} EXECUTE FUNCTION public.zz_chat_boom();`, `DROP TRIGGER IF EXISTS zz_chat_boom ON public.${table}`, async () => {
        errors.length = 0;
        const accepted = await accept(id);
        assert.equal(accepted.status, 200, `${step}: ${JSON.stringify(accepted.body)}`);
        await quiet();
        const logged = errors.filter((e) => e.text.startsWith("accept: the booking chat was not created"));
        assert.equal(logged.length, 1, `${step}: the failure was not logged as one error`);
        assert.equal(logged[0]!.fields.bookingId, id);
        assert.match(String(logged[0]!.fields.err?.message), /boom/);
        const refused = await open(w.traveler, id);
        assert.deepEqual([refused.status, refused.body.error], [500, "thread_creation_failed"], step);
        assert.equal(scalar(`SELECT status::text FROM public.rent_buddy_bookings WHERE id='${id}'`), "scheduled");
        assert.equal(linkOf(id), "none", step);
        assert.equal(bookingChats(), chats, `${step}: a chat without its people or its booking was left`);
      });
      const later = await open(w.traveler, id);
      assert.deepEqual([later.status, later.body.isNew], [200, true], step);
      assert.equal(later.body.threadId, whole(id));
    }
  });

  it("accept does not wait for a chat that cannot be written", async () => {
    const id = booking("requested");
    const holder = await pool!.connect();
    try {
      await holder.query("BEGIN; LOCK TABLE public.message_threads IN SHARE ROW EXCLUSIVE MODE");
      errors.length = 0;
      const accepted = await accept(id); // answered while nobody can write a chat
      assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
      assert.equal(linkOf(id), "none");
      const start = Date.now();
      while (!errors.length && Date.now() - start < 20_000) await new Promise((ok) => setTimeout(ok, 50));
      assert.equal(errors[0]?.fields.err?.code, "55P03", "the wait has no limit of its own");
    } finally { await holder.query("ROLLBACK"); holder.release(); }
    await quiet();
    assert.equal((await open(w.buddy, id)).status, 200);
    whole(id);
  });

  it("a server ahead of the database: accept works and logs, the chat route says it failed, and both recover", async () => {
    for (const answer of [
      { status: 404, body: { code: "PGRST202", message: "Could not find the function public.rab_open_booking_chat(p_actor, p_booking) in the schema cache", details: null, hint: null } },
      { status: 503, body: { code: "SCHEMA_MISSING", message: "The required database migration is not applied." } },
    ]) {
      const id = booking("requested");
      const ahead = ({ target }: { target: string }) => (target === "rpc/rab_open_booking_chat" ? answer : null);
      bridge.faults.push(ahead);
      try {
        errors.length = 0;
        assert.equal((await accept(id)).status, 200);
        await quiet();
        assert.equal(errors.filter((e) => e.text.startsWith("accept: the booking chat was not created")).length, 1);
        const refused = await open(w.buddy, id);
        assert.deepEqual([refused.status, refused.body.error], [500, "thread_creation_failed"]);
        assert.equal(linkOf(id), "none");
      } finally { bridge.faults.splice(bridge.faults.indexOf(ahead), 1); }
      assert.deepEqual((await open(w.buddy, id)).body.isNew, true);
      whole(id);
    }
  });

  it("an unreadable Buddy profile is not 'you are not part of this booking'", async () => {
    const id = booking("scheduled");
    const broken = ({ method, target }: { method: string; target: string }) => (method === "GET" && target === "rent_buddy_profiles" ? { status: 500, body: { code: "XX000", message: "down" } } : null);
    bridge.faults.push(broken);
    try { assert.equal((await open(w.buddy, id)).body.error, "degraded_unavailable"); } finally { bridge.faults.splice(bridge.faults.indexOf(broken), 1); }
  });

  it("a booking accepted before this repair gets its chat from either person; SQL and the server allow the same statuses", async () => {
    for (const who of [w.traveler, w.buddy]) {
      const id = booking("confirmed");
      const opened = await open(who, id);
      assert.deepEqual([opened.status, opened.body.isNew], [200, true], JSON.stringify(opened.body));
      assert.equal(opened.body.threadId, whole(id));
      assert.equal(scalar(`SELECT created_by::text FROM public.message_threads WHERE id='${opened.body.threadId}'`), who);
    }
    const all = rows<{ s: string }>("SELECT unnest(enum_range(NULL::public.rent_buddy_booking_status))::text s").map((r) => r.s);
    const id = booking("requested");
    const allowed = all.filter((s) => {
      // Rolled back each time: this asks only for the answer.
      const out = exec(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.rent_buddy_bookings SET status='${s}' WHERE id='${id}';
        SELECT public.rab_open_booking_chat('${id}','${w.traveler}')->>'outcome'; ROLLBACK;`).at(-1);
      assert.ok(out === "ok" || out === "not_available", `${s}: ${out}`);
      return out === "ok";
    });
    assert.deepEqual(allowed.sort(), [...THREAD_ALLOWED_STATUSES].sort());
  });

  it("decline and cancellation: no new chat, and an existing one stays as it is", async () => {
    const declined = booking("requested");
    assert.equal((await call(w.buddy, "POST", `/rent-a-buddy/bookings/${declined}/decline`, {})).status, 200);
    const early = booking("requested");
    const gone = await call(w.traveler, "POST", `/rent-a-buddy/bookings/${early}/cancel`, {});
    assert.equal(gone.status, 200, JSON.stringify(gone.body));
    for (const id of [declined, early]) for (const who of [w.traveler, w.buddy]) {
      const r = await open(who, id);
      assert.deepEqual([r.status, r.body.error], [409, "thread_not_available"]);
      assert.equal(linkOf(id), "none");
    }
    const late = booking("requested");
    await accept(late);
    await quiet();
    const thread = whole(late);
    const cancelled = await call(w.traveler, "POST", `/rent-a-buddy/bookings/${late}/cancel`, {});
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
    await quiet();
    assert.deepEqual((await open(w.buddy, late)).body, { threadId: thread, bookingId: late, isNew: false });
    assert.equal((await call(w.buddy, "POST", `/threads/${thread}/messages`, { body: "A pity." })).status, 201);
  });

  it("the end of an assignment: the chat is not handed out again, the Buddy is out, the traveller keeps the history", async () => {
    const id = booking("scheduled");
    const thread = (await open(w.traveler, id)).body.threadId as string;
    whole(id);
    assert.equal((await call(w.buddy, "POST", `/threads/${thread}/messages`, { body: "On my way." })).status, 201);
    // What rab_end_unserved, rab_handoff_start and rab_plan_end_segment write.
    exec(`SET LOCAL session_replication_role=replica; UPDATE public.rent_buddy_bookings SET status='cancelled_by_buddy',rab_assignment_ended_at=now() WHERE id='${id}'; SET LOCAL session_replication_role=origin;
      UPDATE public.message_thread_members SET left_at=now() WHERE thread_id='${thread}' AND user_id='${w.buddy}' AND left_at IS NULL;`, { single: true });
    for (const who of [w.traveler, w.buddy]) {
      const r = await open(who, id);
      assert.deepEqual([r.status, r.body.error], [409, "assignment_ended"]);
    }
    assert.equal((await call(w.buddy, "GET", `/threads/${thread}/messages`)).status, 403);
    assert.equal((await call(w.buddy, "POST", `/threads/${thread}/messages`, { body: "Still here" })).status, 403);
    assert.equal(await inbox(w.buddy, thread), undefined);
    const read = await call(w.traveler, "GET", `/threads/${thread}/messages`);
    assert.ok((read.body.messages as Row[]).some((m) => m.body === "On my way."));
    // An assignment that ended before anybody opened a chat never gets one, also not through the function itself.
    const never = booking("scheduled", { rab_assignment_ended_at: "now()" });
    assert.deepEqual([(await open(w.traveler, never)).body.error, linkOf(never)], ["assignment_ended", "none"]);
    assert.equal(scalar(`SELECT public.rab_open_booking_chat('${never}','${w.traveler}')->>'outcome'`), "assignment_ended");
    assert.deepEqual(membersOf(thread), [w.traveler], "opening it put the Buddy back");
  });

  it("the safety exit changes nothing in the chat; an ordinary completion files it away for both", async () => {
    const exit = booking("in_progress", { started_at: "now()-interval '1 hour'" });
    const first = (await open(w.traveler, exit)).body.threadId as string;
    const left = await call(w.traveler, "POST", `/rent-a-buddy/bookings/${exit}/safety/end-early`, {});
    assert.equal(left.status, 200, JSON.stringify(left.body));
    await quiet();
    assert.equal(whole(exit), first);
    assert.equal((await open(w.traveler, exit)).body.threadId, first);
    assert.equal((await inbox(w.buddy, first))?.archivedAt, null);

    const done = booking("in_progress", { started_at: "now()-interval '1 hour'" });
    const second = (await open(w.buddy, done)).body.threadId as string;
    assert.equal((await call(w.buddy, "POST", `/rent-a-buddy/bookings/${done}/complete`, {})).status, 200);
    const confirmed = await call(w.traveler, "POST", `/rent-a-buddy/bookings/${done}/traveler-confirm`, {});
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
    await quiet();
    assert.equal(rows(`SELECT 1 FROM public.message_thread_members WHERE thread_id='${second}' AND archived_at IS NOT NULL`).length, 2);
    assert.equal((await open(w.traveler, done)).body.threadId, second);
  });

  it("blocked people: the chat stays, but neither of them can write in it, call or learn more", async () => {
    const id = booking("scheduled");
    const thread = (await open(w.traveler, id)).body.threadId as string;
    exec(`INSERT INTO public.blocks(blocker_id,blocked_id) VALUES('${w.traveler}','${w.buddy}')`);
    try {
      for (const who of [w.traveler, w.buddy]) {
        const sent = await call(who, "POST", `/threads/${thread}/messages`, { body: "hello" });
        assert.equal(sent.status, 403, JSON.stringify(sent.body));
        const caps = await call(who, "GET", `/threads/${thread}/capabilities`);
        assert.deepEqual([caps.body.capabilities.canSendMessage, caps.body.capabilities.canCall], [false, false], JSON.stringify(caps.body));
        assert.equal((await open(who, id)).body.threadId, thread, "as before: opening has no block check of its own");
      }
      assert.equal(Number(scalar(`SELECT count(*) FROM public.messages WHERE thread_id='${thread}' AND body='hello'`)), 0);
    } finally { exec(`DELETE FROM public.blocks WHERE blocker_id='${w.traveler}' AND blocked_id='${w.buddy}'`); }
  });

  it("a stranger gets nothing, and a direct client with the public key gets no new right", async () => {
    const id = booking("scheduled");
    assert.equal((await open(w.stranger, id)).status, 403);
    assert.equal(linkOf(id), "none");
    assert.equal(scalar(`SELECT public.rab_open_booking_chat('${id}','${w.stranger}')->>'outcome'`), "forbidden");
    assert.equal(scalar(`SELECT public.rab_open_booking_chat('${id}',NULL)->>'outcome'`), "forbidden");
    assert.equal((await open(w.traveler, randomUUID())).status, 404);
    const thread = (await open(w.traveler, id)).body.threadId as string;
    assert.equal((await call(w.traveler, "POST", `/threads/${thread}/messages`, { body: "For two" })).status, 201);
    for (const [method, path, body] of [["GET", `/threads/${thread}/messages`], ["POST", `/threads/${thread}/messages`, { body: "hi" }]] as const) {
      assert.equal((await call(w.stranger, method, path, body)).status, 403);
    }
    assert.equal(await inbox(w.stranger, thread), undefined);

    for (const role of ["anon", "authenticated"]) {
      assert.equal(scalar(`SELECT has_function_privilege('${role}','public.rab_open_booking_chat(uuid,uuid)','EXECUTE')`), "f", role);
    }
    const sees = (who: string) => asUser(who, `SELECT (SELECT count(*) FROM public.message_threads WHERE id='${thread}')||'/'||(SELECT count(*) FROM public.message_thread_members WHERE thread_id='${thread}')||'/'||(SELECT count(*) FROM public.messages WHERE thread_id='${thread}');`).at(-1);
    assert.equal(sees(w.traveler), "1/2/1");
    assert.equal(sees(w.stranger), "0/0/0");
    for (const write of [
      `SELECT public.rab_open_booking_chat('${id}','${w.traveler}');`,
      `INSERT INTO public.message_threads(thread_type,created_by) VALUES('rent_buddy_booking','${w.traveler}');`,
      `INSERT INTO public.message_thread_members(thread_id,user_id) VALUES('${thread}','${w.stranger}');`,
      `UPDATE public.rent_buddy_bookings SET telegraph_thread_id=NULL WHERE id='${id}';`,
    ]) assert.throws(() => asUser(w.traveler, write), /permission denied|row-level security/, write);
  });

  it("a Buddy who books himself gets no chat with one member", () => {
    const id = booking("scheduled");
    exec(`SET LOCAL session_replication_role=replica; UPDATE public.rent_buddy_bookings SET traveler_id='${w.buddy}' WHERE id='${id}';`, { single: true });
    assert.equal(scalar(`SELECT public.rab_open_booking_chat('${id}','${w.buddy}')->>'outcome'`), "counterpart_missing");
  });
});

// The file and its rollback, each in one transaction that is undone at the end.
describe("migration 4405 and its rollback", { skip }, () => {
  const body = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/^(BEGIN|COMMIT);$/gm, "");
  const up = body("../../migrations/4405_rab_booking_chat.sql");
  const down = body("../../../../../db/rollback/2026-12-18-4405-rab-booking-chat-rollback.sql");
  const undone = (script: string) => psql(`BEGIN;\n${script}\nROLLBACK;`);
  const defs = `SELECT conname||'|'||convalidated||'|'||pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid='public.message_threads'::regclass AND conname IN ('message_threads_thread_type_check','chk_thread_context') ORDER BY 1;`;
  const people = () => { const a = randomUUID(); return { a, sql: `INSERT INTO auth.users(id,email) VALUES('${a}','${a}@local.test'); INSERT INTO public.profiles(id,handle,name) VALUES('${a}','h${a.slice(0, 8)}','x');` }; };
  const noChats = "SET LOCAL session_replication_role=replica; DELETE FROM public.message_threads WHERE thread_type='rent_buddy_booking'; SET LOCAL session_replication_role=origin;";

  it("both checks are valid, and take the new type only without a trip and without a circle", () => {
    const now = exec(defs);
    assert.equal(now.length, 2);
    for (const d of now) { assert.match(d, /\|true\|/); assert.match(d, /'rent_buddy_booking'::text/); }
    const p = people();
    for (const [cols, vals] of [["circle_owner_id", `'${p.a}'`]] as const) {
      const r = undone(`${p.sql} INSERT INTO public.message_threads(thread_type,${cols}) VALUES('rent_buddy_booking',${vals});`);
      assert.match(r.stderr, /chk_thread_context/);
    }
    assert.match(undone("INSERT INTO public.message_threads(thread_type) VALUES('something');").stderr, /violates check constraint/);
    assert.match(undone("INSERT INTO public.message_threads(thread_type) VALUES('trip');").stderr, /chk_thread_context/, "an older arm was loosened");
    assert.equal(undone("INSERT INTO public.message_threads(thread_type) VALUES('rent_buddy_booking'),('direct'),('group');").status, 0);
  });

  it("runs twice, and back and forth, to the same definitions", () => {
    const before = exec(defs);
    const r = undone(`${noChats} ${up} ${up} ${down} ${down}\n${defs}\n${up}\n${defs}`);
    assert.equal(r.status, 0, r.stderr);
    const lines = r.stdout.split("\n").filter((l) => /^(chk_|message_threads_)/.test(l));
    assert.deepEqual(lines.slice(2), before);
    assert.ok(lines.slice(0, 2).every((l) => !l.includes("rent_buddy_booking") && l.includes("|true|")));
  });

  it("refuses unexpected definitions and changes nothing", () => {
    const other = `ALTER TABLE public.message_threads DROP CONSTRAINT message_threads_thread_type_check, ADD CONSTRAINT message_threads_thread_type_check CHECK (thread_type IN ('direct','trip')) NOT VALID;`;
    assert.match(undone(`${other} ${up}`).stderr, /4405 expects the two checks exactly as 3660 left them/);
    assert.match(undone(`ALTER TABLE public.message_threads DROP CONSTRAINT chk_thread_context; ${up}`).stderr, /no context check/);
  });

  it("the rollback refuses while a booking chat exists, and names no statement that could delete a message", () => {
    assert.match(undone(`INSERT INTO public.message_threads(thread_type) VALUES('rent_buddy_booking'); ${down}`).stderr, /ROLLBACK REFUSED: \d+ booking chat/);
    const code = down.replace(/--.*$/gm, "");
    assert.deepEqual([...code.matchAll(/\b(DELETE FROM|UPDATE|TRUNCATE)\s+(\S+)/g)].map((m) => m[2]), ["public.schema_migration_ledger"]);
  });
});
