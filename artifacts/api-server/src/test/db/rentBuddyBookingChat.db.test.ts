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
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import pg from "pg";
import { THREAD_ALLOWED_STATUSES } from "../../lib/rentBuddyBookingStatus.js";
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { sendDueEndingNotices } from "../../lib/rentBuddyEndingNotices.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { HAVE_DB, LOCAL_DB_URL, asUser, atEnd, exec, idList, keepFlags, psql, rows, scalar, seedUser } from "./localDb.js";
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
const seeded: string[] = []; // noted one by one, so that a failure between two of them leaves nobody behind
const person = (label: string) => { const id = seedUser(label); seeded.push(id); return id; };

/** Counts the rows of every table. What this file leaves is found here, also where no foreign key points and no name is left. */
const rowCounts = () => new Map(rows<{ name: string; n: string }>(`SELECT format('%I.%I', n.nspname, c.relname) AS name,
    (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I.%I', n.nspname, c.relname), false, true, '')))[1]::text AS n
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind='r' AND n.nspname !~ '^pg_' AND n.nspname<>'information_schema'`).map((r) => [r.name, r.n]));
let atStart: Map<string, string> | undefined;
let stampsBefore: string[] = [], queueBefore: string[] = [], drainedBefore = false;

/** Removes everything this file made, whichever test failed. Suites that copy the whole database refuse to start while anybody is left. */
const clear = () => exec(removal(), { single: true });
function removal(): string {
  const who = idList(seeded);
  const bookings = `SELECT b.id FROM public.rent_buddy_bookings b JOIN public.rent_buddy_profiles p ON p.id=b.buddy_id WHERE p.user_id IN (${who})`;
  return [
    // The payment records refuse every deletion, and would stay without a name when the person goes.
    "SET LOCAL session_replication_role = replica;",
    `DELETE FROM public.rent_buddy_payment_recipients WHERE party_id IN (SELECT id FROM public.payment_parties WHERE profile_id IN (${who}));`,
    `DELETE FROM public.payment_parties WHERE profile_id IN (${who});`,
    // From here on with triggers, so that every cascade runs: notices take their dispatch rows and delivery attempts along.
    "SET LOCAL session_replication_role = origin;",
    // What the switches for the message outbox and for stamps add. No foreign key leads from it to a person.
    `DELETE FROM public.telegraph_outbox WHERE actor_id IN (${who}) OR conversation_id IN (SELECT id FROM public.message_threads WHERE created_by IN (${who}) UNION SELECT thread_id FROM public.message_thread_members WHERE user_id IN (${who}));`,
    `DELETE FROM public.passport_telemetry_events WHERE payload->>'actor_id' IN (${who}) OR payload->>'subject_id' IN (${who});`,
    `DELETE FROM public.stamp_generation_queue WHERE id::text <> ALL ('{${queueBefore.join(",")}}'::text[]);`,
    `DELETE FROM public.universal_stamp_catalog WHERE id::text <> ALL ('{${stampsBefore.join(",")}}'::text[]);`,
    `DELETE FROM public.job_health WHERE job='telegraphOutboxDrain' AND ${drainedBefore ? "false" : "true"};`,
    `DELETE FROM public.message_threads WHERE created_by IN (${who}) OR id IN (SELECT thread_id FROM public.message_thread_members WHERE user_id IN (${who}));`,
    // These keep their booking: no cascade, on purpose.
    `DELETE FROM public.rab_late_rescues WHERE offer_id IN (${bookings});`,
    `DELETE FROM public.rent_buddy_safety_events WHERE booking_id IN (${bookings});`,
    `DELETE FROM public.rent_buddy_bookings WHERE id IN (${bookings});`,
    `DELETE FROM auth.users WHERE id IN (${who});`,
  ].join("\n");
}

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
  beforeEach(() => _resetRateLimit()); // the two write more in these tests than anybody may in a minute
  before(async () => {
    globalThis.fetch = (() => Promise.reject(new Error("no other computer"))) as typeof fetch;
    https.request = (() => { throw new Error("no other computer"); }) as any;
    atStart = rowCounts();
    stampsBefore = rows<{ id: string }>("SELECT id::text FROM public.universal_stamp_catalog").map((r) => r.id);
    queueBefore = rows<{ id: string }>("SELECT id::text FROM public.stamp_generation_queue").map((r) => r.id);
    drainedBefore = rows("SELECT 1 FROM public.job_health WHERE job='telegraphOutboxDrain'").length > 0;
    atEnd("the bookings and their chats", removal);
    keepFlags("telegraph_history_bound_enabled"); // should a case fail to put it back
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

    w = { traveler: person("chattraveler"), buddy: person("chatbuddy"), stranger: person("chatstranger"), profile: randomUUID() };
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
    server?.closeAllConnections();
    if (server) await new Promise((ok) => server.close(ok));
    _setTestServiceClient(null as any);
    globalThis.fetch = realFetch;
    https.request = realHttps;
    try {
      clear();
      const changed = atStart ? [...rowCounts()].filter(([name, n]) => n !== atStart!.get(name)).map(([name, n]) => `${name}: ${atStart!.get(name)} -> ${n}`) : [];
      assert.deepEqual(changed, [], "this file left rows behind, or took rows that were not its own");
    } finally { await pool!.end(); }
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
      assert.equal(errors.length, 0, "accept answered only after the attempt had given up");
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

  // ── 'Delete for me' ───────────────────────────────────────────────────────
  const say = async (who: string, thread: string, text: string) => { assert.equal((await call(who, "POST", `/threads/${thread}/messages`, { body: text })).status, 201); await quiet(); };
  const readBy = async (who: string, thread: string) => {
    const r = await call(who, "GET", `/threads/${thread}/messages`);
    return r.status === 200 ? (r.body.messages as Row[]).filter((m) => m.msgType === "text").map((m) => m.body as string).reverse() : r.status; // oldest first
  };
  const leave = async (who: string, thread: string) => { assert.equal((await call(who, "POST", `/threads/${thread}/leave`)).status, 200); await quiet(); };
  const toldAbout = (who: string, thread: string) => rows<Row>(`SELECT action_url, body FROM public.notifications WHERE user_id='${who}' AND event_type='telegraph.message' AND source_id='${thread}' ORDER BY created_at`);
  const historyBound = (on: boolean) => exec(`INSERT INTO public.feature_flags(flag,enabled) VALUES('telegraph_history_bound_enabled',${on}) ON CONFLICT (flag) DO UPDATE SET enabled=EXCLUDED.enabled`);

  it("who deleted the chat for himself is told about a message, comes back through the booking, and reads it", async () => {
    const before = scalar("SELECT enabled FROM public.feature_flags WHERE flag='telegraph_history_bound_enabled'") === "t";
    try {
      for (const bound of [false, true]) for (const [gone, stays] of [[w.traveler, w.buddy], [w.buddy, w.traveler]] as const) {
        historyBound(bound);
        const id = booking("scheduled");
        const thread = (await open(stays, id)).body.threadId as string;
        await say(stays, thread, "first");
        exec(`DELETE FROM public.notifications WHERE user_id='${gone}' AND source_id='${thread}'`); // the ordinary notice of "first"
        await leave(gone, thread);
        assert.equal(await inbox(gone, thread), undefined);
        assert.equal(await readBy(gone, thread), 403);

        await say(stays, thread, "meanwhile");
        assert.deepEqual(toldAbout(gone, thread), [{ action_url: `/rent-a-buddy/bookings/${id}`, body: "New message" }], "the message was lost without a sign");
        // Opening it brings back the person who opens it, nobody else.
        assert.equal((await open(stays, id)).status, 200);
        assert.deepEqual(membersOf(thread), [stays]);

        const back = await open(gone, id);
        assert.deepEqual([back.status, back.body], [200, { threadId: thread, bookingId: id, isNew: false }]);
        const row = await inbox(gone, thread);
        assert.equal(row?.lastMessagePreview.body, "meanwhile");
        assert.ok(row!.unreadCount > 0);
        assert.deepEqual(await readBy(gone, thread), bound ? ["meanwhile"] : ["first", "meanwhile"]);
        await say(gone, thread, "I am back");
        assert.ok((await readBy(stays, thread) as string[]).includes("I am back"));
        // A second press while inside changes nothing, so it cannot hide what is there.
        await open(gone, id);
        assert.deepEqual(await readBy(gone, thread), bound ? ["meanwhile", "I am back"] : ["first", "meanwhile", "I am back"]);
        whole(id);
      }
    } finally { historyBound(before); }
  });

  it("for comparison, a direct chat: the same without the history bound; with it, the message written meanwhile is hidden", async () => {
    const before = scalar("SELECT enabled FROM public.feature_flags WHERE flag='telegraph_history_bound_enabled'") === "t";
    exec(`INSERT INTO public.user_friendships(user_a,user_b) VALUES(LEAST('${w.traveler}'::uuid,'${w.buddy}'),GREATEST('${w.traveler}'::uuid,'${w.buddy}')) ON CONFLICT DO NOTHING`);
    try {
      for (const [bound, shown] of [[false, ["first", "meanwhile"]], [true, []]] as const) {
        historyBound(bound);
        const opened = await call(w.traveler, "POST", `/users/${w.buddy}/open-thread`);
        assert.ok(opened.status === 201 || opened.status === 200, JSON.stringify(opened.body));
        const thread = opened.body.threadId as string;
        exec(`DELETE FROM public.messages WHERE thread_id='${thread}'`);
        await say(w.buddy, thread, "first");
        await leave(w.traveler, thread);
        await say(w.buddy, thread, "meanwhile");
        await call(w.traveler, "POST", `/users/${w.buddy}/open-thread`);
        assert.deepEqual(await readBy(w.traveler, thread), shown);
      }
    } finally {
      historyBound(before);
      exec(`DELETE FROM public.user_friendships WHERE user_a IN ('${w.traveler}','${w.buddy}')`);
    }
  });

  it("nobody comes back past a removal, also when he had deleted the chat himself before", async () => {
    const retired = (id: string) => `UPDATE public.rent_buddy_bookings SET status='cancelled_by_buddy',rab_quote_retired=true WHERE id='${id}'`;
    const rescue = (outcome: string, withdrawn: boolean) => (id: string) => `${withdrawn || outcome !== "waiting" ? `UPDATE public.rent_buddy_bookings SET status='cancelled' WHERE id='${id}';` : ""} INSERT INTO public.rab_late_rescues(offer_id,generation,reported_at,cutoff,policy_version,hard_return_at,withdrawn,outcome) VALUES('${id}',1,now(),now(),1,now(),${withdrawn},'${outcome}')`;
    // The states are those the rab_* functions leave behind.
    const ended: Array<[string, (id: string, thread: string) => string]> = [
      ["handed over or ended", (id) => `UPDATE public.rent_buddy_bookings SET status='completed',rab_assignment_ended_at=now() WHERE id='${id}'`],
      ["withdrawn or released", retired],
      ["reported withdrawn", rescue("waiting", true)],
      ["replaced", rescue("replaced", false)],
      ["closed", rescue("closed", false)],
      ["removed by somebody else", (_id, thread) => `UPDATE public.message_thread_members SET removed_at=now() WHERE thread_id='${thread}' AND user_id='${w.buddy}'`],
    ];
    for (const [what, end] of ended) {
      const id = booking("scheduled");
      const thread = (await open(w.traveler, id)).body.threadId as string;
      await leave(w.buddy, thread);
      exec(`SET LOCAL session_replication_role=replica; ${end(id, thread)};`, { single: true });
      const refused = await open(w.buddy, id);
      assert.deepEqual([refused.status, refused.body.error], [409, "assignment_ended"], what);
      assert.deepEqual(membersOf(thread), [w.traveler], what);
      const told = toldAbout(w.buddy, thread).length;
      await say(w.traveler, thread, "hello?");
      assert.equal(toldAbout(w.buddy, thread).length, told, `${what}: told about a chat he cannot enter`);
    }
    // A waiting rescue of somebody still assigned is no removal.
    const id = booking("scheduled");
    const thread = (await open(w.traveler, id)).body.threadId as string;
    await leave(w.buddy, thread);
    exec(`SET LOCAL session_replication_role=replica; ${rescue("waiting", false)(id)};`, { single: true });
    assert.equal((await open(w.buddy, id)).status, 200);
    whole(id);
    // A stranger, and a former Buddy whose place somebody else took, are not asked about the chat at all.
    assert.equal((await open(w.stranger, id)).status, 403);
  });

  it("no notice to the absent person after the end, after a mute, or across a block", async () => {
    const cases: Array<[string, (id: string, thread: string) => string]> = [
      ["completed", (id) => `UPDATE public.rent_buddy_bookings SET status='completed' WHERE id='${id}'`],
      ["cancelled", (id) => `UPDATE public.rent_buddy_bookings SET status='cancelled_by_traveler' WHERE id='${id}'`],
      ["muted", (_id, thread) => `UPDATE public.message_thread_members SET muted_at=now() WHERE thread_id='${thread}' AND user_id='${w.buddy}'`],
      ["blocked", () => `INSERT INTO public.blocks(blocker_id,blocked_id) VALUES('${w.buddy}','${w.traveler}')`],
    ];
    for (const [what, change] of cases) {
      const id = booking("scheduled");
      const thread = (await open(w.traveler, id)).body.threadId as string;
      await leave(w.buddy, thread);
      exec(`SET LOCAL session_replication_role=replica; ${change(id, thread)};`, { single: true });
      try { await call(w.traveler, "POST", `/threads/${thread}/messages`, { body: "hello?" }); await quiet(); }
      finally { exec(`DELETE FROM public.blocks WHERE blocker_id='${w.buddy}'`); }
      assert.deepEqual(toldAbout(w.buddy, thread), [], what);
    }
  });

  it("the absent person's own choice for the chat counts as it does for everybody: a temporary mute, 'mentions only', and a help request", async () => {
    const { conversationNoLongerWantsIt, LEFT_CONVERSATION, MUTED_CONVERSATION } = await import("../../lib/pushRetrySafety.js");
    const levels = ({ method, target, params }: { method: string; target: string; params: URLSearchParams }) =>
      method === "GET" && target === "feature_flags" && params.get("flag") === "eq.telegraph_thread_notification_policy_enabled" ? { status: 200, body: [{ flag: "telegraph_thread_notification_policy_enabled", enabled: true }] } : null;
    bridge.faults.push(levels);
    try {
      const cases: Array<[string, string, number]> = [
        ["no choice", "muted_until=NULL", 1],
        ["muted for an hour", "muted_until=now()+interval '1 hour'", 0],
        ["muted until a minute ago", "muted_until=now()-interval '1 minute'", 1],
        ["mentions only", "notification_level='mentions'", 0],
        ["important only", "notification_level='important'", 0],
        ["muted", "notification_level='muted',muted_at=now()", 0],
      ];
      for (const absent of [true, false]) for (const [what, choice, expected] of cases) {
        const id = booking("scheduled");
        const thread = (await open(w.traveler, id)).body.threadId as string;
        exec(`UPDATE public.message_thread_members SET ${choice} WHERE thread_id='${thread}' AND user_id='${w.buddy}'`);
        if (absent) await leave(w.buddy, thread);
        await say(w.traveler, thread, "hello?");
        assert.equal(toldAbout(w.buddy, thread).length, expected, `${what}, ${absent ? "out of" : "in"} the chat`);
        if (!absent || !expected) continue;
        // A late push asks again: still out of the chat by his own choice, so it goes; muted since, or the booking over, so it does not.
        const [notice] = rows<Row>(`SELECT * FROM public.notifications WHERE user_id='${w.buddy}' AND source_id='${thread}'`);
        const late = () => conversationNoLongerWantsIt(bridge.client, notice as any, Date.now());
        assert.equal(await late(), null);
        exec(`UPDATE public.message_thread_members SET muted_at=now(),notification_level='muted' WHERE thread_id='${thread}' AND user_id='${w.buddy}'`);
        assert.equal(await late(), MUTED_CONVERSATION);
        exec(`SET LOCAL session_replication_role=replica; UPDATE public.rent_buddy_bookings SET status='completed' WHERE id='${id}';`, { single: true });
        assert.equal(await late(), LEFT_CONVERSATION);
      }
      // Somebody who has asked for help there is heard through a mute, as by a member who is in the chat.
      const id = booking("scheduled");
      const thread = (await open(w.traveler, id)).body.threadId as string;
      exec(`UPDATE public.message_thread_members SET muted_at=now(),notification_level='muted' WHERE thread_id='${thread}' AND user_id='${w.buddy}'`);
      await leave(w.buddy, thread);
      exec(`INSERT INTO public.messages(thread_id,sender_id,body,msg_type,subtype) VALUES('${thread}','${w.traveler}',${lit(JSON.stringify({ kind: "SAFETY", envelopeVersion: "1", payload: { kind: "need_help", label: "Help" } }))},'safety','need_help')`);
      await say(w.traveler, thread, "are you there?");
      assert.deepEqual(rows(`SELECT source_type, action_url FROM public.notifications WHERE user_id='${w.buddy}' AND source_id='${thread}'`), [{ source_type: "thread_safety", action_url: `/rent-a-buddy/bookings/${id}` }]);
    } finally { bridge.faults.splice(bridge.faults.indexOf(levels), 1); }
  });

  it("an unreadable choice, booking or block tells nobody, and a late push waits", async () => {
    const { conversationNoLongerWantsIt } = await import("../../lib/pushRetrySafety.js");
    const id = booking("scheduled");
    const thread = (await open(w.traveler, id)).body.threadId as string;
    await leave(w.buddy, thread);
    await say(w.traveler, thread, "first");
    const [notice] = rows<Row>(`SELECT * FROM public.notifications WHERE user_id='${w.buddy}' AND source_id='${thread}'`);
    exec(`DELETE FROM public.notifications WHERE user_id='${w.buddy}' AND source_id='${thread}'`);
    for (const broken of [["message_thread_members", "left_at", "not.is.null"], ["rent_buddy_bookings", "telegraph_thread_id", `eq.${thread}`], ["blocks", "select", "blocker_id"]] as const) {
      const fault = ({ method, target, params }: { method: string; target: string; params: URLSearchParams }) =>
        method === "GET" && target === broken[0] && params.get(broken[1]) === broken[2] ? { status: 500, body: { code: "57014", message: "too slow" } } : null;
      bridge.faults.push(fault);
      try {
        await call(w.traveler, "POST", `/threads/${thread}/messages`, { body: "hello?" });
        await quiet();
        assert.deepEqual(toldAbout(w.buddy, thread), [], broken[0]);
        await assert.rejects(conversationNoLongerWantsIt(bridge.client, notice as any, Date.now()), /could not be read/, broken[0]);
      } finally { bridge.faults.splice(bridge.faults.indexOf(fault), 1); }
    }
  });

  it("nobody who left comes back across a block, whoever made it, and the answer is the one of a direct chat", async () => {
    const blocked = (by: string, whom: string) => exec(`INSERT INTO public.blocks(blocker_id,blocked_id) VALUES('${by}','${whom}')`);
    const free = () => exec(`DELETE FROM public.blocks WHERE blocker_id IN ('${w.traveler}','${w.buddy}')`);
    for (const [gone, stays] of [[w.traveler, w.buddy], [w.buddy, w.traveler]] as const) for (const by of [stays, gone]) {
      const id = booking("scheduled");
      const thread = (await open(stays, id)).body.threadId as string;
      await say(stays, thread, "before");
      await leave(gone, thread);
      blocked(by, by === stays ? gone : stays);
      try {
        const refused = await open(gone, id);
        const direct = await call(gone, "POST", `/users/${stays}/open-thread`);
        assert.deepEqual([refused.status, refused.body], [direct.status, direct.body], "not one word more than in a direct chat");
        assert.equal(refused.status, 403);
        assert.deepEqual([membersOf(thread), await readBy(gone, thread), await inbox(gone, thread)], [[stays], 403, undefined]);
        // Who is inside stays as he is.
        assert.deepEqual([(await open(stays, id)).status, await readBy(stays, thread)], [200, ["before"]]);
      } finally { free(); }
      assert.equal((await open(gone, id)).status, 200, "without the block he comes back as before");
      whole(id);
    }
    // What cannot be read is not "no block".
    const id = booking("scheduled");
    const thread = (await open(w.traveler, id)).body.threadId as string;
    await leave(w.buddy, thread);
    for (const table of ["blocks", "message_thread_members"]) {
      const fault = ({ method, target }: { method: string; target: string }) => (method === "GET" && target === table ? { status: 500, body: { code: "57014", message: "too slow" } } : null);
      bridge.faults.push(fault);
      try { assert.equal((await open(w.buddy, id)).status, 503, table); } finally { bridge.faults.splice(bridge.faults.indexOf(fault), 1); }
      assert.deepEqual(membersOf(thread), [w.traveler]);
    }
  });

  it("a new chat stands at the top of the inbox, and every notice about the booking leads to it", async () => {
    const older = booking("requested"), newer = booking("requested");
    await accept(older); await quiet();
    await accept(newer); await quiet();
    for (const who of [w.traveler, w.buddy]) {
      const list = ((await call(who, "GET", "/me/threads")).body.threads as Row[]).map((t) => t.bookingId);
      assert.deepEqual(list.slice(0, 2), [newer, older]);
    }
    assert.equal((await call(w.traveler, "POST", `/rent-a-buddy/bookings/${newer}/cancel`, {})).status, 200);
    await quiet();
    const links = rows<Row>(`SELECT event_type, action_url FROM public.notifications WHERE source_id='${newer}' ORDER BY event_type`);
    assert.ok(links.length >= 2, JSON.stringify(links));
    for (const l of links) assert.equal(l.action_url, `/rent-a-buddy/bookings/${newer}`, l.event_type);
  });

  it("every notice about a booking carries its link, and none says 'undefined'", async () => {
    const { TEMPLATES } = await import("../../services/notifications/NotificationTemplateService.js");
    const { notifyBookingParty } = await import("../../lib/bookingNotify.js");
    const types = TEMPLATES.filter((t) => t.actionUrl?.({ bookingId: "B" }) === "/rent-a-buddy/bookings/B").map((t) => t.eventType);
    assert.ok(types.length >= 12, String(types));
    for (const type of types) {
      const id = booking("scheduled"); // one each: two notices about one booking may be told as one
      await notifyBookingParty(bridge.client as any, w.traveler, type, id);
      assert.deepEqual(rows(`SELECT action_url FROM public.notifications WHERE source_id='${id}'`), [{ action_url: `/rent-a-buddy/bookings/${id}` }], type);
    }
  });

  it("a photo from somebody one is not connected with stays covered, as in a direct chat", async () => {
    const id = booking("scheduled");
    const thread = (await open(w.traveler, id)).body.threadId as string;
    await say(w.buddy, thread, "hello");
    const connected = async () => ((await call(w.traveler, "GET", `/threads/${thread}/messages`)).body.messages as Row[]).find((m) => m.body === "hello")!.senderConnected;
    assert.equal(await connected(), false);
    exec(`INSERT INTO public.user_follows(follower_id,following_id) VALUES('${w.traveler}','${w.buddy}')`);
    try { assert.equal(await connected(), true); } finally { exec(`DELETE FROM public.user_follows WHERE follower_id='${w.traveler}'`); }
  });

  // Everything else the two people can see is compared in rentBuddySafetyExitParity.db.test.ts.
  it("the safety exit files the chat away for both, exactly as an ordinary completion does", async () => {
    const exit = booking("in_progress", { started_at: "now()-interval '1 hour'" });
    const first = (await open(w.traveler, exit)).body.threadId as string;
    const left = await call(w.traveler, "POST", `/rent-a-buddy/bookings/${exit}/safety/end-early`, {});
    assert.equal(left.status, 200, JSON.stringify(left.body));
    await quiet();
    assert.equal(whole(exit), first);
    assert.equal((await open(w.traveler, exit)).body.threadId, first);

    const done = booking("in_progress", { started_at: "now()-interval '1 hour'" });
    const second = (await open(w.buddy, done)).body.threadId as string;
    assert.equal((await call(w.buddy, "POST", `/rent-a-buddy/bookings/${done}/complete`, {})).status, 200);
    const confirmed = await call(w.traveler, "POST", `/rent-a-buddy/bookings/${done}/traveler-confirm`, {});
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
    await quiet();
    const filedAway = () => [first, second].map((thread) => rows(`SELECT 1 FROM public.message_thread_members WHERE thread_id='${thread}' AND archived_at IS NOT NULL AND left_at IS NULL`).length);
    assert.deepEqual(filedAway(), [0, 0], "15 minutes after every ending (4406), and not before");
    exec(`UPDATE public.rab_ending_notices SET available_at=now()-interval '1 second' WHERE booking_id IN ('${exit}','${done}')`);
    assert.equal((await sendDueEndingNotices(bridge.client)).failed, 0);
    await quiet();
    assert.deepEqual(filedAway(), [2, 2]);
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
    // 4399 takes the direct read of chats away from clients. Both are right; a row for the stranger is not.
    const only = (who: string, counts: string) => {
      let got: string | undefined;
      try { got = sees(who); } catch (e) { assert.match(String(e), /permission denied for table message/); return; }
      assert.equal(got, counts);
    };
    only(w.traveler, "1/2/1");
    only(w.stranger, "0/0/0");
    const named = randomUUID();
    booking("scheduled", { telegraph_thread_id: `'${named}'` });
    for (const write of [
      `SELECT public.rab_open_booking_chat('${id}','${w.traveler}');`,
      // Also with the one id the trigger of 4405 would let through.
      `INSERT INTO public.message_threads(id,thread_type,created_by) VALUES('${named}','rent_buddy_booking','${w.traveler}');`,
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
  /** A chat as the function writes it: the booking names it first. */
  const chat = (cols = "", vals = "") => {
    const id = randomUUID();
    return `SET LOCAL session_replication_role=replica;
      INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,duration_h,group_size,city,category,total_usd,status,telegraph_thread_id) VALUES(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),CURRENT_DATE,3,1,'Testville','food',60,'scheduled','${id}');
      SET LOCAL session_replication_role=origin; INSERT INTO public.message_threads(id,thread_type${cols}) VALUES('${id}','rent_buddy_booking'${vals});`;
  };
  const people = () => { const a = randomUUID(); return { a, sql: `INSERT INTO auth.users(id,email) VALUES('${a}','${a}@local.test'); INSERT INTO public.profiles(id,handle,name) VALUES('${a}','h${a.slice(0, 8)}','x');` }; };
  const noChats = "SET LOCAL session_replication_role=replica; DELETE FROM public.message_threads WHERE thread_type='rent_buddy_booking'; SET LOCAL session_replication_role=origin;";

  it("both checks are valid, and take the new type only without a trip and without a circle", () => {
    const now = exec(defs);
    assert.equal(now.length, 2);
    for (const d of now) { assert.match(d, /\|true\|/); assert.match(d, /'rent_buddy_booking'::text/); }
    const p = people();
    for (const [cols, vals] of [["circle_owner_id", `'${p.a}'`]] as const) {
      const r = undone(`${p.sql} ${chat(`,${cols}`, `,${vals}`)}`);
      assert.match(r.stderr, /chk_thread_context/);
    }
    assert.match(undone("INSERT INTO public.message_threads(thread_type) VALUES('something');").stderr, /violates check constraint/);
    assert.match(undone("INSERT INTO public.message_threads(thread_type) VALUES('trip');").stderr, /chk_thread_context/, "an older arm was loosened");
    assert.equal(undone("INSERT INTO public.message_threads(thread_type) VALUES('direct'),('group');").status, 0);
    assert.equal(undone(chat()).stderr, "");
  });

  it("an older server cannot leave a second chat: the insert it makes is refused, as it always was", () => {
    // It writes the chat first and the booking's link afterwards (routes/rentABuddy.ts before 4405).
    const old = undone("\\set VERBOSITY verbose\nINSERT INTO public.message_threads(thread_type) VALUES('rent_buddy_booking');");
    assert.match(old.stderr, /23514.*A booking chat is created by rab_open_booking_chat\(\) only/);
  });

  it("runs twice, and back and forth, to the same definitions", () => {
    const later = body("../../../../../db/rollback/2026-12-24-4421-account-table-doors-rollback.sql"); // 4421 changed one of the two checks, so it goes back first
    const r = undone(`${noChats} ${later}\n${defs}\n${up} ${up} ${down} ${down}\n${defs}\n${up}\n${defs}`);
    assert.equal(r.status, 0, r.stderr);
    const lines = r.stdout.split("\n").filter((l) => /^(chk_|message_threads_)/.test(l)), [before, without, again] = [lines.slice(0, 2), lines.slice(2, 4), lines.slice(4)];
    assert.ok(before.length === 2 && before.every((l) => l.includes("rent_buddy_booking")) && again.join("\n") === before.join("\n"), lines.join("\n"));
    assert.ok(without.every((l) => !l.includes("rent_buddy_booking") && l.includes("|true|")));
  });

  it("refuses unexpected definitions and changes nothing", () => {
    const other = `ALTER TABLE public.message_threads DROP CONSTRAINT message_threads_thread_type_check, ADD CONSTRAINT message_threads_thread_type_check CHECK (thread_type IN ('direct','trip')) NOT VALID;`;
    assert.match(undone(`${other} ${up}`).stderr, /4405 expects the two checks exactly as 3660 left them/);
    assert.match(undone(`ALTER TABLE public.message_threads DROP CONSTRAINT chk_thread_context; ${up}`).stderr, /no context check/);
  });

  it("the rollback refuses while a booking chat exists, and names no statement that could delete a message", () => {
    assert.match(undone(`${chat()} ${down}`).stderr, /ROLLBACK REFUSED: \d+ booking chat/);
    const code = down.replace(/--.*$/gm, "");
    assert.deepEqual([...code.matchAll(/\b(DELETE FROM|UPDATE|TRUNCATE)\s+(\S+)/g)].map((m) => m[2]), ["public.schema_migration_ledger"]);
  });
});
