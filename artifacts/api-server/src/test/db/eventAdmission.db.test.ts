/**
 * Event admission on the migrated schema (4337 with 4356 to 4359, 4364 and 4418 on top): seats, offers, queue places
 * and attendance, written by two connections of the service role. Each race first sees the second connection wait for
 * the first one's lock. eventWaitlistSeatLock.db.test.ts covers the queue's own claim and accept functions (3906).
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";

import { checksumOf } from "../../../../../scripts/src/apply-migrations.ts";
import { bookingOwnerWorld, type Session, type World } from "./bookingOwnerWorld.ts";
import { HAVE_DB, seedUser } from "./localDb.ts";
import { migration, rollback } from "./proposalFixtures.ts";

const SEAT = "P4337", ATTENDANCE = "P4338";
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, { code });

describe("event admission across two connections", { skip: !HAVE_DB }, () => {
  let w: World, first: Session, second: Session;
  let host: string, a: string, b: string;
  before(async () => {
    w = await bookingOwnerWorld("event_admission");
    [host, a, b] = ["host", "guest_a", "guest_b"].map(seedUser) as [string, string, string];
  });
  after(async () => { await w?.close(); });
  afterEach(async () => { await w?.sweep(); });
  const sessions = async () => { first = await w.session(); second = await w.session(); };

  /** One event starting now, and the statements the routes send for it. */
  async function scene(max: number | null = 1) {
    await sessions();
    const event = await w.root.one<string>(
      "INSERT INTO public.events(host_id,title,state,max_attendees,starts_at) VALUES ($1,'Quiz','open',$2,clock_timestamp()) RETURNING id", [host, max]);
    const at = "event_id=$1 AND user_id=$2";
    return {
      event,
      set: (s: Session, change: string) => s.all(`UPDATE public.events SET ${change} WHERE id=$1`, [event]),
      seat: (s: Session, user: string) => s.all(`INSERT INTO public.event_rsvps(event_id,user_id,status) VALUES ($1,$2,'going')
        ON CONFLICT(event_id,user_id) DO UPDATE SET status='going',updated_at=now()`, [event, user]),
      maybe: (s: Session, user: string) => s.all(`UPDATE public.event_rsvps SET status='maybe' WHERE ${at}`, [event, user]),
      leave: (s: Session, user: string) => s.all(`DELETE FROM public.event_rsvps WHERE ${at}`, [event, user]),
      queue: (s: Session, user: string) => s.all("INSERT INTO public.event_waitlist(event_id,user_id,position) VALUES ($1,$2,1)", [event, user]),
      claim: (s: Session, user: string) => s.one<string>("SELECT public.claim_waitlist_seat($1,$2,now()+interval '1 hour')", [event, user]),
      accept: (s: Session, user: string) => s.one<string>("SELECT public.accept_waitlist_seat($1,$2)", [event, user]),
      arrive: (s: Session, user: string) => s.all(`INSERT INTO public.event_attendee_states(event_id,user_id,checked_in_at) VALUES ($1,$2,now())
        ON CONFLICT DO NOTHING RETURNING checked_in_at`, [event, user]),
      decide: (s: Session, user: string, what: "confirmed" | "no_show") => s.all(`INSERT INTO public.event_attendee_states(event_id,user_id,${what}_at,${what}_by)
        VALUES ($1,$2,now(),$3) ON CONFLICT(event_id,user_id) DO UPDATE SET ${what}_at=now(),${what}_by=excluded.${what}_by`, [event, user, host]),
      going: () => w.root.all<{ user_id: string }>("SELECT user_id FROM public.event_rsvps WHERE event_id=$1 AND status='going' ORDER BY created_at", [event]).then((r) => r.map((x) => x.user_id)),
      queued: () => w.root.all("SELECT user_id,offer_expires_at FROM public.event_waitlist WHERE event_id=$1", [event]),
      arrivals: () => w.root.all("SELECT * FROM public.event_attendee_states WHERE event_id=$1", [event]),
    };
  }

  /** `write` commits on the first connection while `wait`, on the second, is seen waiting for it. Says how `wait` ended. */
  async function race(write: () => Promise<unknown>, wait: () => Promise<unknown>) {
    await first.all("BEGIN");
    await write();
    const answer = wait().then(() => "ok", (e: { code?: string }) => e.code);
    let blocked = false;
    for (let n = 0; n < 400 && !blocked; n++) {
      blocked = (await w.root.one<boolean>("SELECT $1::int=ANY(pg_blocking_pids($2::int))", [first.pid, second.pid])) === true;
      if (!blocked) await new Promise((r) => setTimeout(r, 10));
    }
    await first.all("COMMIT");
    const ended = await answer;
    assert.ok(blocked, `the second connection never waited for the first (${ended})`);
    return ended;
  }

  it("control: without the guards two guests take one seat, a direct RSVP displaces an offer and a guest who left arrives", async () => {
    const unguarded = async () => { const s = await w.session("owner"); await s.all("SET session_replication_role=replica"); return s; };
    const taken = await scene();
    const [x, y] = [await unguarded(), await unguarded()];
    await x.all("BEGIN");
    await taken.seat(x, a);
    await taken.seat(y, b);
    await x.all("COMMIT");
    assert.equal((await taken.going()).length, 2);

    const displaced = await scene();
    await displaced.queue(first, a);
    assert.equal(await displaced.claim(first, a), "claimed");
    await displaced.seat(y, b);
    assert.equal(await displaced.accept(first, a), "no_seat");

    const left = await scene();
    await left.seat(first, a);
    await left.leave(first, a);
    assert.equal((await left.arrive(y, a)).length, 1);
  });

  it("the four guards are enabled and run with the caller's rights, for the service role only", async () => {
    assert.equal(await w.root.one("SELECT count(*)::int FROM pg_trigger WHERE tgname LIKE 'event_admission_%' AND tgenabled='O'"), 4);
    for (const name of ["event_guard_seat", "event_guard_attendance"]) {
      assert.deepEqual((await w.root.all(`SELECT prosecdef,proconfig,has_function_privilege('anon',oid,'EXECUTE') AS anon,
        has_function_privilege('authenticated',oid,'EXECUTE') AS client,has_function_privilege('service_role',oid,'EXECUTE') AS service
        FROM pg_proc WHERE oid=$1::regprocedure`, [`public.${name}()`]))[0],
      { prosecdef: false, proconfig: ["search_path=pg_catalog"], anon: false, client: false, service: true });
    }
  });

  it("the last seat goes to one of two guests, and asking again changes nothing", async () => {
    const e = await scene();
    assert.equal(await race(() => e.seat(first, a), () => e.seat(second, b)), SEAT);
    await e.seat(second, a);
    assert.deepEqual(await e.going(), [a]);
  });

  it("a direct RSVP cannot take the seat of a live offer, whose holder is then seated once", async () => {
    const e = await scene();
    await e.seat(first, a);
    await e.maybe(first, a);
    await e.queue(first, a);
    assert.equal(await race(() => e.claim(first, a), () => e.seat(second, b)), SEAT);
    await refused(e.seat(second, b), SEAT); // also once the offer is committed
    await e.set(first, "state='waitlist'");
    assert.equal(await e.accept(second, a), "seated");
    assert.deepEqual([await e.queued(), await e.going()], [[], [a]]);
    await refused(e.queue(first, a), SEAT); // a guest with a seat does not queue
  });

  it("two guests who change from maybe to going in the same moment do not both get the last seat", async () => {
    const e = await scene();
    const change = (s: Session, user: string) => s.all("UPDATE public.event_rsvps SET status='going' WHERE event_id=$1 AND user_id=$2", [e.event, user]);
    for (const user of [a, b]) await first.all("INSERT INTO public.event_rsvps(event_id,user_id,status) VALUES ($1,$2,'maybe')", [e.event, user]);
    await first.all("BEGIN");
    await change(first, a);
    await refused(change(second, b), "55P03"); // it already holds its own row, so it does not wait for the event
    await first.all("COMMIT");
    await refused(change(second, b), SEAT);
    assert.deepEqual(await e.going(), [a]);
  });

  it("a freed seat waits for the queue even before anybody has an offer", async () => {
    const e = await scene();
    await e.seat(first, a);
    await e.set(first, "state='waitlist'");
    await e.leave(first, a);
    await refused(e.seat(second, b), SEAT);
    assert.deepEqual(await e.going(), []);
  });

  it("no offer is made for a seat that is taken", async () => {
    const e = await scene();
    await e.queue(first, a);
    await e.seat(second, b);
    assert.equal(await e.claim(first, a), "no_seat");
    await refused(first.all("UPDATE public.event_waitlist SET offer_expires_at=now()+interval '1 hour' WHERE event_id=$1", [e.event]), SEAT);
    assert.deepEqual(await e.queued(), [{ user_id: a, offer_expires_at: null }]);
  });

  it("an admission needs READ COMMITTED, and two seats asked for together are refused together", async () => {
    const e = await scene();
    await first.all("BEGIN ISOLATION LEVEL REPEATABLE READ");
    await refused(e.seat(first, a), "25000");
    await first.all("ROLLBACK");
    await refused(first.all("INSERT INTO public.event_rsvps(event_id,user_id,status) VALUES ($1,$2,'going'),($1,$3,'going')", [e.event, a, b]), SEAT);
    assert.deepEqual(await e.going(), []);
  });

  it("an offer that lapses while its holder's transaction is open seats nobody", async () => {
    const e = await scene();
    await e.queue(first, a);
    await first.all("BEGIN");
    await first.all("UPDATE public.event_waitlist SET offer_expires_at=now()+interval '0.25 second' WHERE event_id=$1", [e.event]);
    await first.all("SELECT pg_sleep(0.30)");
    await refused(e.accept(first, a), SEAT); // now() still says BEGIN
    await first.all("ROLLBACK");
    assert.deepEqual(await e.going(), []);
  });

  it("an event without a limit seats both and clears the queue place", async () => {
    const e = await scene();
    await e.queue(first, a);
    await e.set(first, "max_attendees=null");
    await e.seat(first, a);
    await e.seat(second, b);
    assert.deepEqual([(await e.going()).sort(), await e.queued()], [[a, b].sort(), []]);
  });

  for (const [what, change] of [
    ["withdraws", (e: Awaited<ReturnType<typeof scene>>) => e.leave(first, a)],
    ["goes back to maybe", (e: Awaited<ReturnType<typeof scene>>) => e.maybe(first, a)],
    ["is on an event that is cancelled", (e: Awaited<ReturnType<typeof scene>>) => e.set(first, "state='cancelled'")],
  ] as const) {
    it(`a check-in that waited is refused when the guest ${what} first`, async () => {
      const e = await scene();
      await e.seat(first, a);
      assert.equal(await race(() => change(e), () => e.arrive(second, a)), ATTENDANCE);
      assert.deepEqual(await e.arrivals(), []);
      if (what.includes("cancelled")) await refused(e.seat(second, b), SEAT);
    });
  }

  it("a check-in is taken in its window only, and the host decides once the event has begun", async () => {
    const e = await scene();
    await e.seat(first, a);
    for (const start of ["now()+interval '61 minutes'", "now()-interval '481 minutes'"]) {
      await e.set(first, `starts_at=${start}`);
      await refused(e.arrive(second, a), ATTENDANCE);
    }
    await e.set(first, "starts_at=now()");
    await refused(e.decide(first, a, "confirmed"), ATTENDANCE);
    await refused(e.decide(first, a, "no_show"), ATTENDANCE);
    const [receipt] = await e.arrive(first, a);
    assert.equal((await e.arrive(second, a)).length, 0, "a repeated check-in after a lost reply adds nothing");
    await e.set(first, "state='completed'");
    await e.decide(first, a, "confirmed");
    await e.leave(first, a);
    await refused(e.decide(first, a, "no_show"), ATTENDANCE);
    const [kept] = await e.arrivals();
    assert.deepEqual([kept!["checked_in_at"], kept!["no_show_at"]], [receipt!["checked_in_at"], null]);
    assert.ok(kept!["confirmed_at"]);
  });

  it("4337 comes off last and returns first, over the same seats, offers and arrivals", async () => {
    const LATER = [4356, 4357, 4358, 4359, 4364, 4418];
    const e = await scene(2);
    await e.seat(first, a);
    await e.arrive(first, a);
    await e.queue(first, b);
    assert.equal(await e.claim(first, b), "claimed");
    const kept = async () => [await e.going(), await e.queued(), await e.arrivals()];
    const before = await kept();
    await w.root.all(`INSERT INTO public.schema_migration_ledger(filename,checksum,applied_by) VALUES ('4337_event_admission.sql',$1,'ci')
      ON CONFLICT(filename) DO UPDATE SET checksum=excluded.checksum`, [checksumOf(migration(4337))]);
    const triggers = () => w.root.one<number>("SELECT count(*)::int FROM pg_trigger WHERE tgname LIKE 'event_admission_%'");
    const refusal = async (reason: RegExp) => { await assert.rejects(w.script(rollback(4337)), reason); await w.script("ROLLBACK"); assert.equal(await triggers(), 4); };
    await refusal(/Pause event writers before rolling back 4337/);
    await w.script("SET rumazi.event_writers_paused='on'");
    await refusal(/Roll back 4364 and 4359 through 4356 before 4337/);
    for (const n of [...LATER].reverse()) await w.script(rollback(n));
    await w.script(rollback(4337));
    assert.deepEqual([await triggers(), await kept()], [0, before]);
    for (const n of [4337, ...LATER]) await w.script(migration(n));
    assert.deepEqual([await triggers(), await kept()], [4, before]);
    await refused(e.decide(first, a, "no_show"), ATTENDANCE);
    await refused(e.seat(second, host), SEAT);
    assert.deepEqual(await kept(), before);
  });
});
