/**
 * Events — lowering capacity withdraws the live waitlist offers it leaves without a seat.
 *
 * 4359 runs under the existing event lock. A new reduction respects queue order.
 * See eventWaitlistSeatLock.db.test.ts L4 for a pre-existing surplus without a new cut.
 *
 * The contract: PATCH /events/:id may lower max_attendees at any time. In the same UPDATE, under the event row's
 * lock (the lock 3906's claim/accept and 4337's guards take first), the database counts Going rows and live offers
 * and withdraws the excess, furthest back in the queue first: offer_expires_at becomes NULL and the person keeps
 * their queue place. Going RSVPs are never touched, even below the Going count. Raising capacity, making it
 * unlimited, or a cut that still leaves a seat per offer withdraws nothing; neither does a non-live event.
 *
 * Scene rows are prior state written with session_replication_role = replica (superuser harness only), as in
 * eventWaitlistSeatLock.db.test.ts. Every cut runs as service_role with all triggers on, as the route's does.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { HAVE_DB, LOCAL_DB_URL, exec, scalar, seedUser } from "./localDb.js";

const users: Record<string, string> = {};
const events: string[] = [];

/** One psql session run asynchronously, as `service_role`, in one transaction. */
function session(sqlText: string): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn("psql", ["-X", "-q", "-1", "-v", "ON_ERROR_STOP=1", "-At", LOCAL_DB_URL], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (c: string) => { out += c; });
    child.stderr.setEncoding("utf8").on("data", (c: string) => { err += c; });
    child.on("close", (status) => resolve({ status, stdout: out, stderr: err }));
    child.stdin.end(`SET LOCAL ROLE service_role;\n${sqlText}\n`);
  });
}

/** Poll until `query` (run as the harness role) answers "t", or fail. */
async function until(query: string, what: string, ms = 8000): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    if (scalar(query) === "t") return;
    if (Date.now() - t0 > ms) throw new Error(`not observed within ${ms} ms: ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
const sleeping = (tag: string) => `SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE query LIKE '%${tag}%' AND query LIKE '%pg_sleep%' AND state = 'active' AND wait_event = 'PgSleep' AND pid <> pg_backend_pid());`;
const waitingOnLock = (tag: string) => `SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE query LIKE '%${tag}%' AND wait_event_type = 'Lock' AND pid <> pg_backend_pid());`;

/** A live event of `max` seats, `going` going, a queue of [user, position, live offer?]. */
function scene(max: number | null, going: string[], queue: Array<[string, number, boolean]>, state = "waitlist"): string {
  const id = scalar(`INSERT INTO public.events (host_id, title, state, max_attendees) VALUES ('${users["host"]}', 'capacity cut', '${state}', ${max ?? "NULL"}) RETURNING id;`)!;
  events.push(id);
  const rows = [
    ...going.map((u) => `INSERT INTO public.event_rsvps (event_id, user_id, status) VALUES ('${id}', '${u}', 'going');`),
    ...queue.map(([u, p, live]) => `INSERT INTO public.event_waitlist (event_id, user_id, position, offer_expires_at) VALUES ('${id}', '${u}', ${p}, ${live ? "now() + interval '1 day'" : "NULL"});`),
  ];
  if (rows.length) exec(["SET LOCAL session_replication_role = replica;", ...rows].join("\n"), { single: true });
  return id;
}
const cut = (ev: string, max: number | null) => exec(`SET LOCAL ROLE service_role;\nUPDATE public.events SET max_attendees = ${max ?? "NULL"} WHERE id = '${ev}';`, { single: true });
const liveOffers = (ev: string) => exec(`SELECT user_id FROM public.event_waitlist WHERE event_id = '${ev}' AND offer_expires_at > now() ORDER BY position;`);
const queued = (ev: string) => exec(`SELECT user_id FROM public.event_waitlist WHERE event_id = '${ev}' ORDER BY position;`);
const going = (ev: string) => exec(`SELECT user_id FROM public.event_rsvps WHERE event_id = '${ev}' AND status = 'going' ORDER BY user_id;`);

const notices = (ev: string) => exec(`SELECT user_id || '|' || (metadata->>'push') FROM public.notifications WHERE event_type = 'event.waitlist_offer_withdrawn' AND source_type = 'event' AND source_id = '${ev}' ORDER BY user_id;`);
const claim = (ev: string) => exec(`SET LOCAL ROLE service_role;\nSELECT holder || '|' || outcome FROM public.event_claim_offer_withdrawal_pushes('${ev}') ORDER BY holder;`, { single: true });
const expiry = (ev: string, u: string) => scalar(`SELECT offer_expires_at FROM public.event_waitlist WHERE event_id = '${ev}' AND user_id = '${u}';`)!;

describe("events capacity — a cut withdraws the live offers it leaves without a seat", { skip: !HAVE_DB }, () => {
  before(() => {
    for (const k of ["host", "a1", "a2", "w1", "w2", "w3"]) users[k] = seedUser(`capcut${k}`);
  });

  after(() => {
    if (!users["host"]) return;
    for (const ev of events) exec(`DELETE FROM public.events WHERE id = '${ev}';`);
    for (const id of Object.values(users)) exec(`DELETE FROM public.profiles WHERE id = '${id}';\nDELETE FROM auth.users WHERE id = '${id}';`);
  });

  it("C1 — the trigger is in force: AFTER UPDATE OF max_attendees on events; SECURITY INVOKER, search_path pg_catalog, EXECUTE for service_role only", () => {
    assert.equal(scalar(`SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.events'::regclass AND tgname = 'event_capacity_offers' AND tgenabled = 'O';`), "1", "event_capacity_offers is installed and enabled");
    const f = "public.event_withdraw_excess_offers()";
    assert.equal(scalar(`SELECT (NOT prosecdef AND 'search_path=pg_catalog' = ANY (proconfig))::text FROM pg_proc WHERE oid = to_regprocedure('${f}');`), "true");
    for (const fn of [f, "public.event_claim_offer_withdrawal_pushes(uuid)"]) {
      assert.equal(scalar(`SELECT (NOT prosecdef AND 'search_path=pg_catalog' = ANY (proconfig))::text FROM pg_proc WHERE oid = to_regprocedure('${fn}');`), "true", fn);
      assert.equal(scalar(`SELECT (has_function_privilege('service_role', '${fn}', 'EXECUTE') AND NOT has_function_privilege('anon', '${fn}', 'EXECUTE') AND NOT has_function_privilege('authenticated', '${fn}', 'EXECUTE'))::text;`), "true", fn);
    }
  });

  it("C2 — 3 → 2 with one Going and two live offers: the back offer is withdrawn, its place kept; the front offer stands", () => {
    const { a1, w1, w2, w3 } = users as Record<string, string>;
    const ev = scene(3, [a1!], [[w1!, 1, true], [w2!, 2, true], [w3!, 3, false]]);
    const was = expiry(ev, w2!);
    cut(ev, 2);
    assert.deepEqual(liveOffers(ev), [w1], "one live offer for the one free seat, the earliest");
    assert.deepEqual(queued(ev), [w1, w2, w3], "every queue place kept, in order");
    assert.deepEqual(going(ev), [a1]);
    assert.deepEqual(notices(ev), [`${w2}|pending`], "the withdrawn holder, and only they, is told; the push is pending");
    const n = `FROM public.notifications WHERE event_type = 'event.waitlist_offer_withdrawn' AND source_id = '${ev}'`;
    assert.equal(scalar(`SELECT ((metadata->>'offerExpiresAt')::timestamptz = '${was}'::timestamptz AND metadata->>'position' = '2' AND metadata->>'maxAttendees' = '2' AND metadata->>'eventId' = '${ev}' AND metadata->>'reason' = 'capacity_cut')::text ${n};`), "true", "the notice keeps what the withdrawal erased: the offer's expiry and queue position");
    assert.equal(scalar(`SELECT (category = 'plans' AND action_url = '/event/${ev}' AND read_at IS NULL AND position('capacity cut' IN title || body) = 0)::text ${n};`), "true", "unread, opens the event, no event title in the text");
  });

  it("C3 — a cut below the Going count withdraws every offer and touches no Going row", () => {
    const { a1, a2, w1 } = users as Record<string, string>;
    const ev = scene(3, [a1!, a2!], [[w1!, 1, true]]);
    cut(ev, 1);
    assert.deepEqual(liveOffers(ev), []);
    assert.deepEqual(queued(ev), [w1]);
    assert.deepEqual(going(ev), [a1, a2].sort(), "Going is history: never withdrawn");
    assert.deepEqual(notices(ev), [`${w1}|pending`]);
  });

  it("C4 — nothing is withdrawn by a raise, unlimited, a cut that leaves a seat per offer, another column, or a non-live event", () => {
    const { a1, w1, w2 } = users as Record<string, string>;
    const ev = scene(3, [a1!], [[w1!, 1, true], [w2!, 2, true]]);
    for (const max of [4, 3, null, 3]) { cut(ev, max); assert.deepEqual(liveOffers(ev), [w1, w2], `max_attendees ${max}`); }
    exec(`SET LOCAL ROLE service_role;\nUPDATE public.events SET title = 'renamed' WHERE id = '${ev}';`, { single: true });
    assert.deepEqual(liveOffers(ev), [w1, w2], "title");
    const cancelled = scene(3, [a1!], [[w1!, 1, true], [w2!, 2, true]], "cancelled");
    cut(cancelled, 1);
    assert.deepEqual(liveOffers(cancelled), [w1, w2], "not a live event");
    assert.deepEqual([...notices(ev), ...notices(cancelled)], [], "nothing withdrawn, nobody told");
  });

  it("C5 — an accept holding the event lock commits first: the cut WAITS, then counts that seat", async () => {
    const { a1, w1, w2 } = users as Record<string, string>;
    const ev = scene(3, [a1!], [[w1!, 1, true], [w2!, 2, true]]);
    const a = session(`SELECT public.accept_waitlist_seat('${ev}', '${w1}');\nSELECT /* capcut-C5a */ pg_sleep(1.5);`);
    await until(sleeping("capcut-C5a"), "the accept seated W1 and is holding its transaction").catch(async (e: Error) => { throw new Error(`${e.message}; accept: ${(await a).stderr.trim()}`); });
    const b = session(`UPDATE public.events SET max_attendees = 2 WHERE id = '${ev}' /* capcut-C5b */;`);
    await until(waitingOnLock("capcut-C5b"), "the cut is waiting on the event row");
    const [ra, rb] = await Promise.all([a, b]);
    assert.equal(ra.status, 0, ra.stderr); assert.equal(rb.status, 0, rb.stderr);
    assert.equal(ra.stdout.trim().split("\n")[0], "seated");
    assert.deepEqual(going(ev), [a1, w1].sort(), "two seats, two Going");
    assert.deepEqual(liveOffers(ev), [], "no seat left, so W2's offer is withdrawn");
    assert.deepEqual(queued(ev), [w2], "W2 keeps the queue place");
    assert.deepEqual(notices(ev), [`${w2}|pending`], "W2 is told; W1, seated, is not");
  });

  it("C6 — a cut holding the event row commits first: the accept WAITS, then finds no offer", async () => {
    const { a1, w1, w2 } = users as Record<string, string>;
    const ev = scene(3, [a1!], [[w1!, 1, true], [w2!, 2, true]]);
    const c = session(`UPDATE public.events SET max_attendees = 2 WHERE id = '${ev}';\nSELECT /* capcut-C6a */ pg_sleep(1.5);`);
    await until(sleeping("capcut-C6a"), "the cut is holding its transaction").catch(async (e: Error) => { throw new Error(`${e.message}; cut: ${(await c).stderr.trim()}`); });
    const b = session(`SELECT /* capcut-C6b */ public.accept_waitlist_seat('${ev}', '${w2}');`);
    await until(waitingOnLock("capcut-C6b"), "the accept is waiting on the event row");
    const [rc, rb] = await Promise.all([c, b]);
    assert.equal(rc.status, 0, rc.stderr); assert.equal(rb.status, 0, rb.stderr);
    assert.equal(rb.stdout.trim(), "no_offer");
    assert.deepEqual(going(ev), [a1]);
    assert.deepEqual(liveOffers(ev), [w1], "the front offer stands for the one free seat");
    assert.deepEqual(notices(ev), [`${w2}|pending`]);
  });

  it("C7 — unlimited to finite keeps the earliest live offer, ignoring lapsed holds and gaps", () => {
    const w1 = users.w1!, w2 = users.w2!, w3 = users.w3!;
    const ev = scene(null, [], [[w3, 12, true], [w2, 8, true], [w1, 1, false]], "open");
    // Model a past expiry without depending on wall-clock sleeps.
    exec(`SET LOCAL session_replication_role = replica;
      UPDATE public.event_waitlist SET offer_expires_at = now() - interval '10 minutes'
       WHERE event_id = '${ev}' AND user_id = '${w1}';`, { single: true });
    const holds = () => exec(`SELECT position, user_id, offer_expires_at FROM public.event_waitlist
      WHERE event_id = '${ev}' ORDER BY position`);
    const prior = holds();
    cut(ev, 1);
    assert.deepEqual(holds().slice(0, 2), prior.slice(0, 2));
    assert.deepEqual(queued(ev), [w1, w2, w3]);
    assert.deepEqual(liveOffers(ev), [w2]);
    const after = holds();
    cut(ev, 1);
    assert.deepEqual(holds(), after, "replaying the edit must not renew or clear any other hold");
  });

  it("C8 — a later raise requires a fresh claim, the withdrawn offer stays unavailable", async () => {
    const w1 = users.w1!, w2 = users.w2!;
    const ev = scene(2, [], [], "open");
    const rpc = async (sql: string) => {
      const result = await session(sql);
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    const claim = (user: string) => rpc(`SELECT public.claim_waitlist_seat('${ev}','${user}',now()+interval '10 min');`);
    await rpc(`INSERT INTO public.event_waitlist(event_id,user_id,position) VALUES
      ('${ev}','${w1}',1), ('${ev}','${w2}',2);`);
    assert.equal(await claim(w1), "claimed");
    assert.equal(await claim(w2), "claimed");
    cut(ev, 1);
    assert.equal(await claim(w2), "no_seat");
    cut(ev, 2);
    const accept = () => rpc(`SELECT public.accept_waitlist_seat('${ev}','${w2}');`);
    assert.equal(await accept(), "no_offer");
    assert.deepEqual(queued(ev), [w1, w2]);
    assert.equal(await claim(w2), "claimed");
    assert.equal(await accept(), "seated");
    assert.deepEqual(going(ev), [w2]);
    assert.deepEqual(liveOffers(ev), [w1]);
  });

  it("C9 — a failed capacity transaction preserves the original limit and offer deadlines", async () => {
    const ev = scene(2, [], [[users.w1!, 1, true], [users.w2!, 2, true]], "full");
    const state = () => exec(`SELECT e.max_attendees, w.position, w.user_id, w.offer_expires_at
      FROM public.events e JOIN public.event_waitlist w ON w.event_id=e.id WHERE e.id='${ev}' ORDER BY w.position`);
    const before = state();
    const edit = `UPDATE public.events SET max_attendees=1 WHERE id='${ev}';`;
    const aborted = await session(edit + " SELECT 1/0;");
    assert.notEqual(aborted.status, 0);
    assert.match(aborted.stderr, /division by zero/);
    assert.deepEqual(state(), before);
    const stale = await session("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ; " + edit);
    assert.notEqual(stale.status, 0);
    assert.match(stale.stderr, /Capacity change requires READ COMMITTED/);
    assert.deepEqual(state(), before);
    cut(ev, 1);
    assert.deepEqual(liveOffers(ev), [users.w1]);
  });

  it("C10 — the later guest tries first after a fresh cut (A18) and with historical surplus (A19)", async () => {
    // Preserve the frozen A17 wait2-first observation separately. Today the
    // same capacity has two possible histories. A real UPDATE withdraws the
    // back offer. A historical surplus still has both original live offers.
    const goingGuest = users.a1!, first = users.w1!, later = users.w2!;
    for (const reduced of [true, false]) {
      const id = scene(reduced ? 3 : 2, [goingGuest], [[first, 1, true], [later, 2, true]]);
      const attempt = async (guest: string) => {
        const result = await session(`SELECT public.accept_waitlist_seat('${id}', '${guest}');`);
        assert.equal(result.status, 0, result.stderr);
        return result.stdout.trim();
      };
      const deadline = (guest: string) => scalar(`SELECT offer_expires_at::text FROM public.event_waitlist
        WHERE event_id='${id}' AND user_id='${guest}'`);
      const original = deadline(first);
      assert.ok(original);
      if (reduced) cut(id, 2);
      assert.deepEqual(liveOffers(id), reduced ? [first] : [first, later]);
      assert.deepEqual(queued(id), [first, later]);
      assert.equal(deadline(first), original);
      assert.equal(await attempt(later), reduced ? "no_offer" : "seated");
      assert.equal(await attempt(first), reduced ? "seated" : "no_seat");
      assert.deepEqual(going(id), [goingGuest, reduced ? first : later].sort());
      assert.deepEqual(queued(id), [reduced ? later : first]);
      // This is the RPC boundary. The HTTP handler separately withdraws
      // a refused historical offer after the no_seat result.
      assert.deepEqual(liveOffers(id), reduced ? [] : [first]);
      if (!reduced) assert.equal(deadline(first), original);
    }
  });

  it("N1 — a cut that rolls back withdraws nothing and tells nobody", async () => {
    const { a1, w1, w2 } = users as Record<string, string>;
    const ev = scene(3, [a1!], [[w1!, 1, true], [w2!, 2, true]]);
    const r = await session(`UPDATE public.events SET max_attendees = 2 WHERE id = '${ev}';\nSELECT 1 / 0;`);
    assert.notEqual(r.status, 0, "the transaction failed after the cut");
    assert.deepEqual(liveOffers(ev), [w1, w2]);
    assert.deepEqual(notices(ev), []);
  });

  it("N2 — the push is claimed once: a second claim racing the first WAITS, then finds nothing", async () => {
    const { a1, w1, w2 } = users as Record<string, string>;
    const ev = scene(3, [a1!], [[w1!, 1, true], [w2!, 2, true]]);
    cut(ev, 2);
    const a = session(`SELECT holder || '|' || outcome FROM public.event_claim_offer_withdrawal_pushes('${ev}');\nSELECT /* capcut-C8a */ pg_sleep(1.5);`);
    await until(sleeping("capcut-C8a"), "the first claim holds the notice").catch(async (e: Error) => { throw new Error(`${e.message}; claim A: ${(await a).stderr.trim()}`); });
    const b = session(`SELECT /* capcut-C8b */ holder || '|' || outcome FROM public.event_claim_offer_withdrawal_pushes('${ev}');`);
    await until(waitingOnLock("capcut-C8b"), "the second claim is waiting on the notice row");
    const [ra, rb] = await Promise.all([a, b]);
    assert.equal(ra.status, 0, ra.stderr); assert.equal(rb.status, 0, rb.stderr);
    assert.equal(ra.stdout.trim().split("\n")[0], `${w2}|claimed`);
    assert.equal(rb.stdout.trim(), "", "nothing left to claim");
    assert.deepEqual(claim(ev), [], "nor later");
    assert.deepEqual(notices(ev), [`${w2}|claimed`]);
  });

  it("N3 — a holder who holds a live offer again is not pushed (superseded); one no longer queued is not returned", () => {
    const { a1, w1, w2, w3 } = users as Record<string, string>;
    const ev = scene(3, [a1!], [[w1!, 1, true], [w2!, 2, true], [w3!, 3, true]]);
    cut(ev, 1); // no free seat: all three offers withdrawn
    assert.deepEqual(notices(ev), [w1, w2, w3].sort().map((u) => `${u}|pending`));
    exec(`SET LOCAL session_replication_role = replica;\nUPDATE public.event_waitlist SET offer_expires_at = now() + interval '1 day' WHERE event_id = '${ev}' AND user_id = '${w1}';\nDELETE FROM public.event_waitlist WHERE event_id = '${ev}' AND user_id = '${w3}';`, { single: true });
    assert.deepEqual(claim(ev), [`${w1}|superseded`, `${w2}|claimed`].sort());
    assert.deepEqual(notices(ev), [`${w1}|superseded`, `${w2}|claimed`, `${w3}|pending`].sort(), "the notice of a holder who left stays, unpushed");
  });

  it("N4 — an old claim cannot cross a rejoin, a dismissal or a cancelled event", () => {
    for (const mode of ["rejoin", "dismiss", "close"]) {
      const ev = scene(2, [users.a1!], [[users.w1!, 1, true]]);
      cut(ev, 1);
      if (mode === "rejoin") exec(`UPDATE public.event_waitlist SET created_at = clock_timestamp() WHERE event_id = '${ev}';`);
      if (mode === "dismiss") exec(`UPDATE public.notifications SET dismissed_at = clock_timestamp() WHERE source_id = '${ev}';`);
      if (mode === "close") exec(`UPDATE public.events SET state = 'cancelled' WHERE id = '${ev}';`);
      assert.deepEqual(claim(ev), [`${users.w1}|superseded`], mode);
    }
  });

  it("N5 — two separate cuts retain both receipts and claim only the latest withdrawal", () => {
    const ev = scene(2, [users.a1!], [[users.w1!, 1, true]]);
    cut(ev, 1);
    cut(ev, 2);
    exec(`UPDATE public.event_waitlist SET offer_expires_at = now() + interval '1 day' WHERE event_id = '${ev}';`);
    cut(ev, 1);
    assert.deepEqual(claim(ev).sort(), [`${users.w1}|claimed`, `${users.w1}|superseded`]);
    assert.deepEqual(claim(ev), []);
  });

  it("V1 — D12-1: nothing in the database moves events.updated_at when only seats, state or the chat change", () => {
    const ev = scene(2, [users.a1!], [], "open"), version = () => scalar(`SELECT updated_at::text FROM public.events WHERE id = '${ev}';`), before = version();
    const write = (set: string) => exec(`SET LOCAL ROLE service_role;\nUPDATE public.events SET ${set} WHERE id = '${ev}';`, { single: true });
    for (const set of ["state = 'full'", "state = 'waitlist'", "state = 'open'", "max_attendees = 5", "max_attendees = 1", "max_attendees = NULL", "waitlist_count = 0", "going_count = 1"]) {
      write(set);
      assert.equal(version(), before, set);
    }
    const thread = scalar("INSERT INTO public.message_threads (thread_type, title) VALUES ('direct', 'capacity cut') RETURNING id;")!;
    try {
      write(`chat_thread_id = '${thread}'`);
      write("chat_thread_id = NULL");
      assert.equal(version(), before, "chat_thread_id");
    } finally { exec(`DELETE FROM public.message_threads WHERE id = '${thread}';`); }
  });
});
