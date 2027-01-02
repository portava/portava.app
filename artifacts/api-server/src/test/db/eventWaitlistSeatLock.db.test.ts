/**
 * eventWaitlistSeatLock — migration 3906 on the replayed chain, executed against real PostgreSQL (CI's
 * postgis/postgis:16-3.4 service, scripts/local-db/up.sh): the events waitlist's offer and accept are decided under the
 * event row's lock. The PGlite proofs (src/test/eventWaitlistSeatLockMigration.test.ts, and the real router in
 * src/test/eventsWaitlistSeatLockRace.test.ts) run one session; the lock WAIT needs two, and that is this suite.
 *
 * Run: LOCAL_DB_URL=postgresql://… node --import tsx/esm --test src/test/db/eventWaitlistSeatLock.db.test.ts
 *      (or pnpm run test:db-local). Skips without a database, like every src/test/db suite;
 *      scripts/local-db/run-tests.sh refuses a skipped run.
 *
 * PROPERTIES
 *   L1  3906 is in force on the real chain: both functions, SECURITY INVOKER, search_path pg_catalog, EXECUTE for
 *       service_role only.
 *   L2  anti-vacuity — today's statements, each its own transaction (as PostgREST sends them), in the race's order:
 *       both passes read "no live offer", the first claims its head, the second reads the head after that claim and
 *       claims it: two offers for one seat.
 *   L3  the claim race on 3906: session A claims and holds its transaction open; session B's claim for the same event
 *       is SEEN WAITING on a lock (pg_stat_activity), and after A commits answers no_seat. One offer.
 *   L4  the accept race on 3906: the same, for two holders of live offers and the last seat. One seated.
 *   L5  a client role cannot call either; a transaction snapshot is refused.
 *
 * 4337 ON THE CHAIN. 4337 (event_guard_seat) guards every write of a Going RSVP or a live offer, and the replayed
 * chain installs it after 3906. Two consequences for this suite:
 *   - scene() rows are PRIOR STATE, so they are written with session_replication_role = replica (superuser
 *     harness only, as layoverMutualDiscovery.db.test.ts and localDb's creatorLedgerPurgeSql do). 4337 refuses to
 *     create some of them directly: a Going row inserted on a 'waitlist' event ("No current offer"), and L4's two
 *     live offers for one seat, a state that predates 4337 or follows a capacity cut.
 *   - L2's old statements are refused by 4337 itself, so the race 3906 removed runs with triggers off in those
 *     sessions only (replica); L2 then asserts that, with 4337 in force, the second claim is refused.
 *   - L1, L3, L4 and L5 run with 4337 on. L4's state (two live offers, one free seat) must still seat the first
 *     holder to accept, as 3906 decides it. 4337 as installed counts the other holder's live offer as a taken
 *     seat and refuses BOTH holders ("Seat unavailable"), leaving the seat empty; L4 fails on a chain without the
 *     offer-holder fix to event_guard_seat in 4357_event_offer_holder_seat.sql.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { HAVE_DB, LOCAL_DB_URL, exec, psql, scalar, seedUser, asUser } from "./localDb.js";

const users: Record<string, string> = {};
const events: string[] = [];

/** One psql session run asynchronously, as `service_role`, in one transaction. */
function session(sqlText: string): Promise<{ status: number | null; stdout: string; stderr: string; ms: number }> {
  const t0 = Date.now();
  return new Promise((resolve) => {
    const child = spawn("psql", ["-X", "-q", "-1", "-v", "ON_ERROR_STOP=1", "-At", LOCAL_DB_URL], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (c: string) => { out += c; });
    child.stderr.setEncoding("utf8").on("data", (c: string) => { err += c; });
    child.on("close", (status) => resolve({ status, stdout: out, stderr: err, ms: Date.now() - t0 }));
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

/** An event of `max` seats, `going` going, a queue of [user, position, live offer?]. */
function scene(max: number, going: string[], queue: Array<[string, number, boolean]>): string {
  const host = users["host"]!;
  const id = scalar(`INSERT INTO public.events (host_id, title, state, max_attendees) VALUES ('${host}', '3906 seat lock', 'waitlist', ${max}) RETURNING id;`)!;
  events.push(id);
  const rows = [
    ...going.map((u) => `INSERT INTO public.event_rsvps (event_id, user_id, status) VALUES ('${id}', '${u}', 'going');`),
    ...queue.map(([u, p, live]) => `INSERT INTO public.event_waitlist (event_id, user_id, position, offer_expires_at) VALUES ('${id}', '${u}', ${p}, ${live ? "now() + interval '1 day'" : "NULL"});`),
  ];
  // Prior state, not an admission: 4337 would refuse these rows as new writes (see the header).
  if (rows.length) exec(["SET LOCAL session_replication_role = replica;", ...rows].join("\n"), { single: true });
  return id;
}
const liveOffers = (ev: string) => exec(`SELECT user_id FROM public.event_waitlist WHERE event_id = '${ev}' AND offer_expires_at > now() ORDER BY position;`);
const going = (ev: string) => exec(`SELECT user_id FROM public.event_rsvps WHERE event_id = '${ev}' AND status = 'going' ORDER BY user_id;`);

describe("events waitlist — 3906: the offer and the accept are decided under the event row's lock", { skip: !HAVE_DB }, () => {
  before(() => {
    for (const k of ["host", "a1", "w1", "w2", "w3"]) users[k] = seedUser(`wl3906${k}`);
  });

  after(() => {
    if (!users["host"]) return;
    for (const ev of events) exec(`DELETE FROM public.events WHERE id = '${ev}';`);
    for (const id of Object.values(users)) exec(`DELETE FROM public.profiles WHERE id = '${id}';\nDELETE FROM auth.users WHERE id = '${id}';`);
  });

  it("L1 — 3906 is in force: both functions, SECURITY INVOKER, search_path pg_catalog, EXECUTE for service_role only", () => {
    for (const f of ["public.claim_waitlist_seat(uuid,uuid,timestamptz)", "public.accept_waitlist_seat(uuid,uuid)"]) {
      assert.equal(scalar(`SELECT (NOT prosecdef AND 'search_path=pg_catalog' = ANY (proconfig))::text FROM pg_proc WHERE oid = to_regprocedure('${f}');`), "true", f);
      assert.equal(scalar(`SELECT (has_function_privilege('service_role', '${f}', 'EXECUTE') AND NOT has_function_privilege('anon', '${f}', 'EXECUTE') AND NOT has_function_privilege('authenticated', '${f}', 'EXECUTE'))::text;`), "true", f);
    }
  });

  it("L2 — anti-vacuity: today's statements, each its own transaction as PostgREST sends them, in the race's order, make two offers for one seat", () => {
    const { a1, w1, w2, w3 } = users as Record<string, string>;
    const ev = scene(2, [a1!], [[w1!, 1, false], [w2!, 2, false], [w3!, 3, false]]);
    const check = (e = ev) => scalar(`SET ROLE service_role; SELECT count(*) FROM public.event_waitlist WHERE event_id = '${e}' AND offer_expires_at > now();`);
    const head = (e = ev) => scalar(`SET ROLE service_role; SELECT user_id FROM public.event_waitlist WHERE event_id = '${e}' AND offer_expires_at IS NULL ORDER BY position LIMIT 1;`);
    // guards: false = the database before 3906 and 4337 (triggers off for that statement's session only).
    const claim = (u: string, { e = ev, guards = true } = {}) => scalar(`${guards ? "" : "SET session_replication_role = replica; "}SET ROLE service_role; WITH c AS (UPDATE public.event_waitlist SET offer_expires_at = now() + interval '1 day' WHERE event_id = '${e}' AND user_id = '${u}' AND offer_expires_at IS NULL RETURNING 1) SELECT count(*) FROM c;`);
    assert.deepEqual([check(), check()], ["0", "0"], "pass A and pass B both read 'no live offer'");
    const aHead = head()!;
    assert.equal(claim(aHead, { guards: false }), "1");
    const bHead = head()!;
    assert.deepEqual([aHead, bHead], [w1, w2]);
    assert.equal(claim(bHead, { guards: false }), "1", "today's claim re-asserts only IS NULL");
    assert.deepEqual(liveOffers(ev), [w1, w2], "two offers for one seat");

    // The same statements on the chain: 4337 refuses the second offer.
    const onChain = scene(2, [a1!], [[w1!, 1, false], [w2!, 2, false], [w3!, 3, false]]);
    assert.deepEqual([check(onChain), check(onChain)], ["0", "0"]);
    assert.equal(claim(head(onChain)!, { e: onChain }), "1");
    assert.throws(() => claim(head(onChain)!, { e: onChain }), /Seat unavailable/, "4337 counts the first offer as a taken seat");
    assert.deepEqual(liveOffers(onChain), [w1], "one offer for one seat");
  });

  it("L3 — the claim race on 3906: B's claim WAITS on A's lock, then counts A's offer and answers no_seat", async () => {
    const { a1, w1, w2, w3 } = users as Record<string, string>;
    const ev = scene(2, [a1!], [[w1!, 1, false], [w2!, 2, false], [w3!, 3, false]]);
    const a = session(`SELECT public.claim_waitlist_seat('${ev}', '${w1}', now() + interval '1 day');\nSELECT /* wl3906-L3a */ pg_sleep(1.5);`);
    await until(sleeping("wl3906-L3a"), "session A claimed and is holding its transaction");
    assert.deepEqual(liveOffers(ev), [], "A's claim is not committed yet");
    const b = session(`SELECT /* wl3906-L3b */ public.claim_waitlist_seat('${ev}', '${w2}', now() + interval '1 day');`);
    await until(waitingOnLock("wl3906-L3b"), "session B is waiting on the event row lock");
    const [ra, rb] = await Promise.all([a, b]);
    assert.equal(ra.status, 0, ra.stderr); assert.equal(rb.status, 0, rb.stderr);
    assert.equal(ra.stdout.trim().split("\n")[0], "claimed");
    assert.equal(rb.stdout.trim(), "no_seat", "after A committed, B counted A's offer");
    assert.deepEqual(liveOffers(ev), [w1], "one offer for one seat");
  });

  it("L4 — the accept race on 3906: B's accept WAITS on A's lock, then counts A's seat and answers no_seat", async () => {
    const { a1, w1, w2 } = users as Record<string, string>;
    const ev = scene(2, [a1!], [[w1!, 1, true], [w2!, 2, true]]);
    // Historical surplus (A19) seeded before both accepts. No new capacity update runs 4359 here.
    const a = session(`SELECT public.accept_waitlist_seat('${ev}', '${w1}');\nSELECT /* wl3906-L4a */ pg_sleep(1.5);`);
    // If A's accept is refused, its session ends before the sleep: report the refusal, not only the timeout.
    await until(sleeping("wl3906-L4a"), "session A seated W1 and is holding its transaction").catch(async (e: Error) => { throw new Error(`${e.message}; session A: ${(await a).stderr.trim()}`); });
    const b = session(`SELECT /* wl3906-L4b */ public.accept_waitlist_seat('${ev}', '${w2}');`);
    await until(waitingOnLock("wl3906-L4b"), "session B is waiting on the event row lock");
    const [ra, rb] = await Promise.all([a, b]);
    assert.equal(ra.status, 0, ra.stderr); assert.equal(rb.status, 0, rb.stderr);
    assert.equal(ra.stdout.trim().split("\n")[0], "seated");
    assert.equal(rb.stdout.trim(), "no_seat");
    assert.deepEqual(going(ev), [a1, w1].sort(), "two going in two seats");
    assert.deepEqual(exec(`SELECT user_id FROM public.event_waitlist WHERE event_id = '${ev}';`), [w2], "the loser is untouched (the route withdraws their offer)");
  });

  it("L5 — a client role cannot call either; a transaction snapshot is refused", () => {
    const { a1, w1, w2 } = users as Record<string, string>;
    const ev = scene(2, [a1!], [[w1!, 1, true], [w2!, 2, false]]);
    assert.throws(() => asUser(w1!, `SELECT public.accept_waitlist_seat('${ev}', '${w1}');`), /permission denied for function accept_waitlist_seat/);
    assert.throws(() => asUser(w2!, `SELECT public.claim_waitlist_seat('${ev}', '${w2}', now() + interval '1 day');`), /permission denied for function claim_waitlist_seat/);
    const rr = psql(`BEGIN ISOLATION LEVEL REPEATABLE READ;\nSET LOCAL ROLE service_role;\nSELECT public.claim_waitlist_seat('${ev}', '${w2}', now() + interval '1 day');\nCOMMIT;`);
    assert.notEqual(rr.status, 0);
    assert.match(rr.stderr, /requires READ COMMITTED/);
    assert.deepEqual(liveOffers(ev), [w1], "nothing written");
    assert.deepEqual(going(ev), [a1]);
  });

  it("L6 — manager decisions stay with the service role and use the current attendance owner", async () => {
    for (const signature of [
      "event_manage_rsvp(uuid,uuid,uuid,text,event_rsvp_status)",
      "event_remove_cohost(uuid,uuid,uuid)",
      "event_require_attendance_manager(uuid,uuid)",
      "event_guard_manager_decision()", "event_guard_standing()",
    ]) {
      assert.equal(scalar(`SELECT NOT prosecdef AND 'search_path=pg_catalog'=ANY(proconfig)
        AND has_function_privilege('service_role',oid,'EXECUTE')
        AND NOT has_function_privilege('anon',oid,'EXECUTE')
        AND NOT has_function_privilege('authenticated',oid,'EXECUTE')
        FROM pg_proc WHERE oid=to_regprocedure('public.${signature}');`), "t", signature);
    }
    const host = users.host!, actor = users.w2!, attendee = users.a1!;
    const ev = scene(3, [attendee], []);
    const setMaybe = `SELECT public.event_manage_rsvp('${ev}','${actor}','${attendee}','status','maybe');`;
    const remove = `SELECT public.event_manage_rsvp('${ev}','${actor}','${attendee}','remove',NULL);`;
    const refuse = async (stmt: string) => {
      const reply = await session(stmt);
      assert.notEqual(reply.status, 0);
      assert.match(reply.stderr, /Attendance authority changed|Host changed/);
    };
    await refuse(setMaybe);
    exec(`INSERT INTO public.event_roles(event_id,user_id,role) VALUES ('${ev}','${actor}','co_host');
          INSERT INTO public.event_cohosts(event_id,user_id,added_by,permissions)
          VALUES ('${ev}','${actor}','${host}','{"manage_rsvps":false,"manage_chat":true}');`);
    await refuse(setMaybe);
    await refuse(remove);
    await refuse(`SELECT public.event_remove_cohost('${ev}','${actor}','${actor}');`);
    assert.deepEqual(going(ev), [attendee]);
    exec(`UPDATE public.event_cohosts SET permissions='{"manage_rsvps":true}' WHERE event_id='${ev}';`);
    const receipt = await session(remove);
    assert.equal(receipt.status, 0, receipt.stderr);
    assert.deepEqual(JSON.parse(receipt.stdout), { action: "remove", removed: true, prior_status: "going" });
    assert.deepEqual(JSON.parse((await session(remove)).stdout), { action: "remove", removed: false, prior_status: null });
    assert.deepEqual(JSON.parse((await session(setMaybe)).stdout), { action: "status", status: "maybe" });
    const drop = `SELECT public.event_remove_cohost('${ev}','${host}','${actor}');`;
    assert.equal((await session(drop)).stdout.trim(), "t");
    assert.equal((await session(drop)).stdout.trim(), "f");
    await refuse(remove);
    assert.equal(scalar(`SELECT status FROM public.event_rsvps WHERE event_id='${ev}'`), "maybe");
    exec(`INSERT INTO public.event_roles(event_id,user_id,role) VALUES ('${ev}','${actor}','moderator');`);
    assert.equal((await session(drop)).stdout.trim(), "f", "a repeated removal must not clear another role");
    assert.equal((await session(remove)).status, 0);
  });

  it("L7 — revocation waits for an earlier receipt and fences a later decision", async () => {
    const actor = users.w2!, attendee = users.a1!, host = users.host!;
    const ev = scene(3, [attendee], []);
    exec(`UPDATE public.events SET state='started' WHERE id='${ev}';
          INSERT INTO public.event_roles(event_id,user_id,role) VALUES ('${ev}','${actor}','co_host');
          INSERT INTO public.event_cohosts(event_id,user_id,added_by) VALUES ('${ev}','${actor}','${host}');`);
    const first = session(`INSERT INTO public.event_attendee_states(event_id,user_id,confirmed_by,confirmed_at)
      VALUES ('${ev}','${attendee}','${actor}',clock_timestamp()); SELECT /* ev4358-first */ pg_sleep(1.5);`);
    await until(sleeping("ev4358-first"), "the manager decision reached its commit barrier");
    const revoke = session(`UPDATE /* ev4358-revoke */ public.event_cohosts
      SET permissions='{"manage_rsvps":false}' WHERE event_id='${ev}' AND user_id='${actor}';`);
    await until(waitingOnLock("ev4358-revoke"), "the rights update waits on the original decision");
    for (const result of await Promise.all([first, revoke])) assert.equal(result.status, 0, result.stderr);
    const prior = scalar(`SELECT confirmed_at FROM public.event_attendee_states WHERE event_id='${ev}'`);
    assert.ok(prior);
    const later = await session(`UPDATE public.event_attendee_states SET no_show_at=clock_timestamp(), no_show_by='${actor}' WHERE event_id='${ev}';`);
    assert.notEqual(later.status, 0);
    assert.match(later.stderr, /Attendance authority changed/);
    assert.equal(scalar(`SELECT confirmed_at FROM public.event_attendee_states
      WHERE event_id='${ev}' AND no_show_at IS NULL AND confirmed_by='${actor}'`), prior);
  });

  it("L8 — closure stops new seats and queue entries, while earlier seats survive closure and replay", async () => {
    const ev = scene(3, [], []), actor = users.host!, one = users.a1!, two = users.w2!;
    const seat = (person: string) => session(`SELECT public.event_manage_rsvp('${ev}','${actor}','${person}','status','going');`);
    exec(`UPDATE public.events SET state='open' WHERE id='${ev}'`);
    const joined = await seat(one);
    assert.equal(joined.status, 0, joined.stderr);
    exec(`UPDATE public.events SET rsvp_closed=true WHERE id='${ev}'`);
    assert.equal((await seat(one)).status, 0, "same Going row");
    for (const result of [await seat(two), await session(`INSERT INTO public.event_waitlist(event_id,user_id,position) VALUES ('${ev}','${two}',1);`)]) {
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /RSVPs closed/);
    }
    assert.deepEqual(going(ev), [one]);
    assert.deepEqual(exec(`SELECT user_id FROM public.event_waitlist WHERE event_id='${ev}'`), []);
    exec(`UPDATE public.events SET rsvp_closed=false WHERE id='${ev}'`);
    assert.equal((await seat(two)).status, 0);
    assert.deepEqual(going(ev), [one, two].sort());
  });

  it("L9 — closing RSVPs blocks an existing offer at acceptance while preserving its original deadline for reopening", async () => {
    const prior = users.a1!, holder = users.w1!;
    const ev = scene(2, [prior], [[holder, 1, true]]);
    const entry = () => exec(`SELECT position,offer_expires_at FROM public.event_waitlist WHERE event_id='${ev}' AND user_id='${holder}'`);
    const original = entry();
    assert.equal(original.length, 1);
    const accept = () => session(`SELECT public.accept_waitlist_seat('${ev}', '${holder}');`);
    exec(`UPDATE public.events SET rsvp_closed=true WHERE id='${ev}'`);
    const refused = await accept();
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /RSVPs closed/);
    assert.deepEqual(going(ev), [prior]);
    assert.deepEqual(entry(), original);
    exec(`UPDATE public.events SET rsvp_closed=false WHERE id='${ev}'`);
    const accepted = await accept();
    assert.equal(accepted.status, 0, accepted.stderr);
    assert.equal(accepted.stdout.trim(), "seated");
    assert.deepEqual(going(ev), [prior, holder].sort());
    assert.deepEqual(entry(), []);
  });

  it("D33-9 proposal: an offer or acceptance reaching the seat guard after start is refused even in an older transaction", () => {
    const next = users.w1!, holder = users.w2!;
    const ev = scene(3, [], [[next, 1, false], [holder, 2, true]]);
    const guard = "SELECT prosrc FROM pg_proc WHERE oid = 'public.event_guard_seat()'::regprocedure";
    const original = exec(guard);
    const proposed = readFileSync(new URL("./fixtures/eventWaitlistStartProposal.sql", import.meta.url), "utf8");
    const claim = `public.claim_waitlist_seat('${ev}', '${next}', now() + interval '1 day')`;
    const accept = `public.accept_waitlist_seat('${ev}', '${holder}')`;
    const result = exec(`
      BEGIN;
      ${proposed}
      SET LOCAL ROLE service_role;
      UPDATE public.events SET starts_at = now() + interval '1 hour' WHERE id = '${ev}';
      SAVEPOINT future;
      SELECT ${claim};
      SELECT ${accept};
      ROLLBACK TO future;

      -- Simulate a delayed request without depending on worker scheduling.
      -- Transaction time is before the start, wall time has passed it.
      UPDATE public.events SET starts_at = now() + interval '1 millisecond' WHERE id = '${ev}';
      SELECT pg_sleep(0.01);
      SELECT now() < starts_at AND starts_at <= clock_timestamp() FROM public.events WHERE id = '${ev}';
      DO $check$
      BEGIN
        BEGIN
          PERFORM ${claim};
          RAISE EXCEPTION 'late offer went through';
        EXCEPTION WHEN SQLSTATE 'P4337' THEN
          IF SQLERRM <> 'Waitlist admission ended at event start' THEN RAISE; END IF;
        END;
        BEGIN
          PERFORM ${accept};
          RAISE EXCEPTION 'late accept went through';
        EXCEPTION WHEN SQLSTATE 'P4337' THEN
          IF SQLERRM <> 'Waitlist admission ended at event start' THEN RAISE; END IF;
        END;
      END $check$;
      SELECT count(*) FROM public.event_rsvps WHERE event_id='${ev}' AND status='going';
      SELECT user_id FROM public.event_waitlist WHERE event_id='${ev}' AND offer_expires_at IS NOT NULL;
      UPDATE public.event_waitlist SET offer_expires_at=NULL WHERE event_id='${ev}' AND user_id='${holder}' RETURNING 'withdrawn';
      ROLLBACK;
    `);
    assert.deepEqual(result, ["claimed", "seated", "t", "0", holder, "withdrawn"]);
    assert.deepEqual(exec(guard), original, "the disposable proposal cannot leak to later suites");
  });
});
