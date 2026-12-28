/**
 * Withdrawing from a Roam outing, the short hold that follows a late
 * withdrawal, and blocks that end approvals and delegations nobody has used.
 * Asking to join before the start belongs to 4388; one case here shows the two
 * work together.
 *
 * Real PostgreSQL sessions and the installed SQL owners, in throwaway copies
 * of LOCAL_DB_URL, which must have the release through 4390. Migration 4391 is
 * installed here when the copy does not have it yet. Simulated: the passage of
 * time, by moving a stored time.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";

import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type Session, type World } from "./bookingOwnerWorld.ts";
import { roamWorld, type RoamWorld } from "./bookingOwnerRoamWorld.ts";
import { releaseWorld } from "./bookingOwnerReleaseWorld.ts";
import { noticesOff, rollback, rollbackAbove } from "./proposalFixtures.ts";

type Json = Record<string, any>;
type Caller = Pick<Session, "one">;

const MIGRATIONS = new URL("../../migrations/", import.meta.url);
const ROLLBACKS = new URL("../../../../../db/rollback/", import.meta.url);
/** The one file in `dir` that this name describes. */
function reviewed(dir: URL, name: RegExp) {
  const found = readdirSync(dir).filter((f) => name.test(f));
  assert.equal(found.length, 1, `one file for ${name}: ${found.join(", ")}`);
  return readFileSync(new URL(found[0]!, dir), "utf8");
}
const INSTALL = HAVE_DB ? reviewed(MIGRATIONS, /^4391_roam_withdrawal_hold\.sql$/) : "";
const ROLLBACK = HAVE_DB ? reviewed(ROLLBACKS, /-4391-roam-withdrawal-hold-rollback\.sql$/) : "";

const pause = (w: World, paused = true) => w.root.all(`INSERT INTO public.feature_flags(flag,enabled) VALUES ('shared_moments_enabled',$1)
  ON CONFLICT(flag) DO UPDATE SET enabled=excluded.enabled`, [!paused]);

/** A copy of the database with the change, or without it, whichever LOCAL_DB_URL has. */
async function worldWith(label: string, change: boolean) {
  const w = await bookingOwnerWorld(label);
  try {
    if (await w.root.one("SELECT to_regprocedure('public.roam_my_withdrawals(uuid)') IS NOT NULL") !== change) {
      if (!change) await pause(w);
      if (!change) for (const sql of [rollback(4434), ...rollbackAbove(4391)]) await w.script(sql);
      await w.script(change ? INSTALL : ROLLBACK);
    }
    return w;
  } catch (e) { await w.close(); throw e; }
}

/** The people, reviews and commands these cases share, on one world. */
function roam(w: World, r: RoamWorld) {
  type Who = { outing: string; host: string; place: string; trip: string; item: string; booker: string; guest: string; people: string[]; link: string };

  const admit = (outing: string, actor: string, body: Json, key: string = randomUUID(), by: Caller = r.service) =>
    by.one<Json>("SELECT public.roam_admission_command($1,$2,$3,$4) v", [outing, actor, key, JSON.stringify(body)]);
  const trip = (link: string, actor: string, op: string, body: Json = {}, by: Caller = r.service) =>
    by.one<Json>("SELECT public.roam_trip_action($1,$2,$3,$4) v", [actor, link, op, JSON.stringify(body)]);
  const block = (from: string, to: string, by: Pick<Session, "all"> = w.root) => by.all("INSERT INTO public.blocks(blocker_id,blocked_id) VALUES ($1,$2)", [from, to]);
  const unblock = (from: string, to: string) => w.root.all("DELETE FROM public.blocks WHERE blocker_id=$1 AND blocked_id=$2", [from, to]);

  function party<P extends Who>(p: P) {
    const act = (who: string, op: string, body: Json = {}, by?: Caller) => trip(p.link, who, op, body, by);
    const self = {
      ...p, act,
      revoke: (who: string, by?: Caller) => act(who, "revoke", {}, by),
      consent: (who: string, checkpoint = 1, by?: Caller) => act(who, "consent", { checkpoint }, by),
      command: (who: string, body: Json, key?: string, by?: Caller) => admit(p.outing, who, body, key, by),
      withdraw: (key?: string, by?: Caller) => admit(p.outing, p.booker, { action: "withdraw", requestId: p.link }, key, by),
      move: (meeting = "North gate") => admit(p.outing, p.host, { action: "move", checkpoint: 1, meeting, meetUntil: new Date(Date.now() + 50 * 60_000).toISOString() }),
      async submit() { const v = await act(p.booker, "submit"); assert.equal(v.receipt?.outcome, "pending", JSON.stringify(v)); return self; },
      async approve() {
        await self.submit();
        assert.equal((await admit(p.outing, p.host, { action: "approve", checkpoint: 1, bookerId: p.booker, requestId: p.link, party: p.people.length })).outcome, "approved");
        return self;
      },
      /** The stored request, the places it uses and how many of the party have the outing on their calendar. */
      async facts() {
        const row = (await w.root.all<Json>(`SELECT state,checkpoint,deadline,(SELECT public.roam_seats_used($1,clock_timestamp())::int) seats
          FROM public.roam_parties WHERE outing_id=$1 AND booker_id=$2 AND request_id=$3`, [p.outing, p.booker, p.link]))[0]!;
        let calendars = 0;
        for (const who of p.people) calendars += ((await r.service.one<Json>("SELECT public.roam_compass_outings($1) v", [who])).outings as Json[]).filter((o) => o.id === p.link).length;
        return { state: row.state as string, checkpoint: row.checkpoint as number, seats: row.seats as number, calendars, deadline: (row.deadline as Date).getTime() };
      },
      /** The limit on this request passes. */
      lapse: () => w.root.all("UPDATE public.roam_parties SET deadline=clock_timestamp()-interval '1 second' WHERE outing_id=$1 AND booker_id=$2", [p.outing, p.booker]),
      /** The outing's hours arrive and the host starts it. */
      async start() {
        await w.root.all("UPDATE public.trip_plan_items SET starts_at=clock_timestamp()-interval '1 hour' WHERE id=$1", [p.item]);
        await begin(p.outing);
        assert.equal((await admit(p.outing, p.host, { action: "start", checkpoint: 1 })).outcome, "started");
      },
    };
    return self;
  }
  const begin = (outing: string) => w.root.all("UPDATE public.roam_occurrences SET starts_at=clock_timestamp()-interval '1 minute' WHERE id=$1", [outing]);

  /** Everyone of `people` reviews an outing for one stop. */
  async function review(p: { item: string; booker: string; people: string[] }, outing: string, link: string = randomUUID()) {
    assert.equal((await trip(link, p.booker, "propose", { stop: p.item, version: 0, outing, checkpoint: 1, people: p.people })).id, link);
    for (const who of p.people) assert.equal((await trip(link, who, "consent", { checkpoint: 1 })).myConsent, true);
    return link;
  }
  /** A reviewed party of `size` on a new outing, not asked for yet. */
  async function fresh(size = 2, opts: { capacity?: number } = {}) {
    const s = await r.stop({ enqueue: false, extra: size - 2, ...opts });
    const people = [...s.people, ...s.others];
    let link: string = s.link;
    if (size > 2) {
      await w.root.all("DELETE FROM public.roam_trip_links WHERE id=$1", [link]);
      link = await review({ item: s.item, booker: s.booker, people }, s.outing);
    }
    return party({ outing: s.outing, host: s.host, place: s.place, trip: s.trip, item: s.item, booker: s.booker, guest: s.guest, people, link, stop: s, outsider: s.outsider });
  }
  /** A second party, from another trip, on the same outing. */
  async function join(p: Who) {
    const booker = await r.person("booker"), guest = await r.person("guest"), other = randomUUID(), item = randomUUID(), people = [booker, guest];
    await w.root.all("INSERT INTO public.trips(id,owner_id,title,destination_city) VALUES ($1,$2,'Walk','Lisbon')", [other, booker]);
    await w.root.all("INSERT INTO public.trip_members(trip_id,user_id,status) VALUES ($1,$2,'accepted')", [other, guest]);
    await w.root.all(`INSERT INTO public.trip_plan_items(id,trip_id,creator_id,title,place_id,starts_at,ends_at,location_is_private)
      SELECT $1,$2,$3,'Park',$4,starts_at-interval '10 minutes',ends_at+interval '10 minutes',false FROM public.roam_occurrences WHERE id=$5`, [item, other, booker, p.place, p.outing]);
    return party({ ...p, trip: other, item, booker, guest, people, link: await review({ item, booker, people }, p.outing) });
  }

  /** A card a person was shown, then their own request with it. The card is a fixture. */
  const card = (outing: string, who: string, size: number) => w.root.one<string>(`INSERT INTO public.roam_reviewed_cards(outing_id,viewer,party,checkpoint,venue,city,expires_at,lane)
    SELECT o.id,$2,$3,o.checkpoint,o.venue,v.city,o.request_until,'trip' FROM public.roam_occurrences o JOIN public.places v ON v.id=o.venue WHERE o.id=$1 RETURNING token`, [outing, who, size]);
  async function ask(outing: string, who: string, size = 1) {
    const key = randomUUID();
    const v = await admit(outing, who, { action: "request", checkpoint: 1, party: size, card: await card(outing, who, size) }, key);
    return { key, outcome: (v.outcome ?? v.error) as string };
  }
  /** A request the app never makes: to the outing's own command, under the id of a review. */
  const byHand = async (p: { outing: string; booker: string; link: string }, who = p.booker, size = 2) => admit(p.outing, who, { action: "request", checkpoint: 1, party: size,
    ...(await w.root.one<boolean>("SELECT venue IS NOT NULL FROM public.roam_occurrences WHERE id=$1", [p.outing]) ? { card: await card(p.outing, who, size) } : {}) }, p.link);
  /** The host's answer to a request. */
  const answer = async (outing: string, bookerId: string, requestId: string, size: number, op = "approve") =>
    admit(outing, await w.root.one<string>("SELECT host_id FROM public.roam_occurrences WHERE id=$1", [outing]), { action: op, checkpoint: 1, bookerId, requestId, party: size });
  /** Whether somebody counts as attending in the hours of `outing`. */
  const busy = (who: string, outing: string) =>
    w.root.one<boolean>("SELECT public.roam_party_conflict(o,$2,NULL) FROM public.roam_occurrences o WHERE o.id=$1", [outing, who]);
  const notices = (link: string) => w.root.all<Json>(`SELECT n.*,p.handle FROM public.notifications n JOIN public.profiles p ON p.id=n.user_id
    WHERE n.metadata->>'requestId'=$1 ORDER BY n.created_at,n.user_id`, [link]);
  /** The request that ended a review: stored on the review, or recorded by a withdrawal that did not wait for the review. */
  const endedBy = async (link: string) => {
    const seen = (await w.root.all<Json>("SELECT retired_by_request stored,(SELECT jsonb_agg(ended_by) FROM public.roam_review_endings WHERE review=l.id) recorded FROM public.roam_trip_links l WHERE id=$1", [link]))[0]!;
    if (seen.recorded) assert.equal(seen.recorded.length, 1, "one record for a review");
    return (seen.stored ?? seen.recorded?.[0] ?? null) as string | null;
  };
  /** Two sessions waiting for the same lock in this order, then let go. */
  async function inOrder(lock: { release: () => Promise<void> }, first: (s: Session) => Promise<any>, second: (s: Session) => Promise<any>) {
    const a = await w.session("owner"), b = await w.session("owner");
    const one = first(a); one.catch(() => {});
    await w.waitingOnLock(a.pid);
    const two = second(b); two.catch(() => {});
    await w.waitingTogether(a.pid, b.pid);
    await lock.release();
    return Promise.all([one, two]);
  }
  /** `first` has run and not committed when `second` arrives and has to wait for it. */
  async function crossing(first: (s: Session) => Promise<any>, second: (s: Session) => Promise<any>) {
    const a = await w.session("owner"), b = await w.session("owner");
    await a.all("BEGIN");
    const one = await first(a);
    const two = second(b); two.catch(() => {});
    await w.waitingOnLock(b.pid);
    await a.all("COMMIT");
    return [one, await two];
  }

  /** An outing in a moment that belongs to somebody other than its host, made by the owner's own command. */
  async function inMoment() {
    const s = await r.stop({ enqueue: false }), owner = await r.person("owner"), moment = randomUUID(), outing = randomUUID();
    await w.root.all("INSERT INTO public.shared_moments(id,owner_id,place_id,title) VALUES ($1,$2,$3,'Walk')", [moment, owner, s.place]);
    for (const [who, role] of [[owner, "owner"], [s.host, "manager"], [s.booker, "member"], [s.guest, "member"]] as const)
      await w.root.all("INSERT INTO public.shared_moment_memberships(moment_id,user_id,role,status) VALUES ($1,$2,$3,'accepted')", [moment, who, role]);
    const terms = await w.root.one<Json>("SELECT creation_terms FROM public.roam_occurrences WHERE id=$1", [s.outing]);
    assert.equal((await r.service.one<Json>("SELECT public.roam_create_occurrence($1,$2,$3,$4) v", [moment, s.host, outing, JSON.stringify({ ...terms, cohosts: [] })])).outcome, "created");
    const link = await review(s, outing);
    assert.equal((await s.enqueue(link)).state, "queued");
    return { s, link, outing, people: { owner, host: s.host, guest: s.guest, booker: s.booker, outsider: s.outsider } };
  }

  /** Two things that take an outing out of everyone's sight. */
  const hidePost = (p: Who) => w.root.all("UPDATE public.posts SET status='hidden' WHERE author_id=$1", [p.host]);
  const suspendHost = (p: Who) => w.root.all("INSERT INTO public.user_account_states(user_id,state) VALUES ($1,'suspended')", [p.host]);

  return { admit, trip, block, unblock, party, review, fresh, join, card, ask, byHand, answer, busy, notices, endedBy, inOrder, crossing, hidePost, suspendHost, begin, inMoment };
}
type Roam = ReturnType<typeof roam>;

const NOT_FOUND = { error: "not_found" };

describe("Roam withdrawals, holds and blocks", { skip: !HAVE_DB }, () => {
  let w: World, r: RoamWorld, x: Roam;
  before(async () => {
    w = await worldWith("hold", true); r = await roamWorld(w); x = roam(w, r);
    await w.root.all("SET lock_timeout='5s'"); // nothing these cases do from here should ever have to wait
  });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { await w?.close(); });

  it("a member withdraws consent whatever stands in the way", async () => {
    const stop = (sql: string) => (p: { item: string }) => w.root.all(`${sql} WHERE id=$1`, [p.item]);
    const ways: Array<[string, (p: Awaited<ReturnType<Roam["fresh"]>>) => Promise<unknown>]> = [
      ["the guest blocked the booker", (p) => x.block(p.guest, p.booker)], ["the booker blocked the guest", (p) => x.block(p.booker, p.guest)],
      ["the guest blocked the host", (p) => x.block(p.guest, p.host)], ["the host blocked the guest", (p) => x.block(p.host, p.guest)],
      ["the post is hidden", x.hidePost], ["the host is suspended", x.suspendHost],
      ["the stop was edited", stop("UPDATE public.trip_plan_items SET version=version+1,title='Museum'")],
      ["the stop was removed", stop("UPDATE public.trip_plan_items SET removed_at=clock_timestamp()")],
      ["the stop was deleted", stop("DELETE FROM public.trip_plan_items")],
      ["the guest was removed from the trip", (p) => w.root.all("UPDATE public.trip_members SET status='removed' WHERE trip_id=$1 AND user_id=$2", [p.trip, p.guest])],
    ];
    for (const [what, apply] of ways) {
      const p = await (await x.fresh()).approve(), rival = await p.stop.rival();
      assert.equal(await x.busy(p.guest, rival.outing), true, what);
      await apply(p);
      for (const [who, op] of [[p.guest, "consent"], [p.guest, "read"], [p.booker, "consent"], [p.booker, "read"], [p.booker, "submit"]] as const)
        assert.deepEqual(await p.act(who, op, { checkpoint: 1 }), NOT_FOUND, `${what}: ${op}`);
      assert.deepEqual(await p.revoke(p.outsider), NOT_FOUND, what);
      // Exactly this: nothing in the answer tells a member why the outing is out of sight.
      assert.deepEqual(await p.revoke(p.guest), { id: p.link, myConsent: false, revoked: true }, what);
      assert.equal(await x.busy(p.guest, rival.outing), false, `${what}: the guest is free`);
      const held = await p.facts();
      assert.deepEqual([held.state, held.seats, held.calendars], ["reconfirm", 2, 0], what);
      assert.deepEqual(await p.revoke(p.guest), { id: p.link, myConsent: false, revoked: true }, what);
      assert.equal((await p.facts()).deadline, held.deadline, `${what}: asking twice does not start again`);
    }

    // A review that was retired is over. There is nothing left in it to withdraw.
    const p = await (await x.fresh()).approve(), other = await x.review(p, (await p.stop.rival()).outing);
    assert.equal((await p.withdraw()).outcome, "withdrawn");
    assert.equal(await w.root.one("SELECT retired_by_request FROM public.roam_trip_links WHERE id=$1", [other]), p.link);
    assert.deepEqual(await x.trip(other, p.guest, "revoke"), NOT_FOUND);
  });

  it("a booker withdraws whatever stands in the way", async () => {
    const ways: Array<[string, (p: Awaited<ReturnType<Roam["fresh"]>>) => Promise<unknown>]> = [
      ["the host blocked the booker", (p) => x.block(p.host, p.booker)], ["the booker blocked the host", (p) => x.block(p.booker, p.host)],
      ["the post is hidden", x.hidePost], ["the host is suspended", x.suspendHost],
    ];
    for (const [what, apply] of ways) for (const approved of [false, true]) {
      const p = await x.fresh();
      await (approved ? p.approve() : p.submit());
      const asked = (await w.root.all<Json>("SELECT command,outcome FROM public.roam_admission_receipts WHERE outing_id=$1 AND action_key=$2", [p.outing, p.link]))[0]!;
      await apply(p);
      // The old request stays out of sight. Only the way out is open, and only to the booker.
      assert.deepEqual(await p.command(p.booker, asked.command, p.link), NOT_FOUND, what);
      assert.ok((await p.command(p.guest, { action: "withdraw", requestId: p.link, bookerId: p.booker })).error, what);
      assert.equal((await p.facts()).state, approved ? "approved" : "pending", what);
      const key = randomUUID(), gone = await p.withdraw(key);
      assert.equal(gone.outcome, "withdrawn", `${what}: ${JSON.stringify(gone)}`);
      assert.deepEqual(await p.withdraw(key), gone, what);
      const f = await p.facts();
      assert.deepEqual([f.state, f.seats], ["withdrawn", 0], what);
    }
  });

  const resolve = (p: { outing: string; booker: string }, key: string) =>
    r.service.one<Json>("SELECT public.roam_resolve_interruption($1,$2,$3) v", [p.outing, p.booker, key]);

  it("an interrupted action never stops a withdrawal", async () => {
    type P = Awaited<ReturnType<Roam["fresh"]>>;
    /** The booker's command commits and its reply is lost. */
    const lost = async (p: P, body: Json) => {
      const key = randomUUID();
      await w.replyLost(await w.session(), "SELECT public.roam_admission_command($1,$2,$3,$4)", [p.outing, p.booker, key, { requestId: p.link, ...body }]);
      return key;
    };
    const actions: Array<[string, string, (p: P) => Promise<string>]> = [
      ["check-in", "checked_in", async (p) => { await p.start(); return lost(p, { action: "checkin", checkpoint: 1, party: 2 }); }],
      ["accept_move", "approved", async (p) => {
        assert.equal((await p.move()).outcome, "moved");
        for (const who of p.people) assert.equal((await p.consent(who, 2)).myConsent, true);
        return lost(p, { action: "accept_move", checkpoint: 2 });
      }],
    ];
    for (const [what, outcome, interrupted] of actions) for (const blocked of [false, true]) {
      const p = await (await x.fresh()).approve(), key = await interrupted(p);
      assert.equal((await p.facts()).state, outcome, `${what}: it happened although nobody heard it`);
      if (blocked) await x.block(p.host, p.booker);
      assert.equal((await p.revoke(p.guest)).myConsent, false, what);
      const read = await resolve(p, key);
      assert.equal(read.receipt?.outcome, outcome, `${what}${blocked ? ", booker blocked" : ""}: ${JSON.stringify(read)}`);
      if (blocked) assert.deepEqual(Object.entries(read).filter(([k]) => k !== "receipt"), [["current", null]], what);
      else assert.deepEqual([read.current.id, read.current.mine.requestId, read.current.mine.state], [p.outing, p.link, outcome], what);
      assert.equal((await p.withdraw()).outcome, "withdrawn", `${what}: the booker can now leave`);
      assert.equal((await p.facts()).seats, 0, what);
    }
  });

  it("a guest is freed at once, and is checked for overlap before approving again", async () => {
    for (const approved of [true, false]) {
      const p = await x.fresh(), rival = await p.stop.rival();
      await (approved ? p.approve() : p.submit());
      const what = approved ? "after approval" : "while pending";
      assert.equal((await x.ask(rival.outing, p.guest)).outcome, "other_commitment", what);
      assert.equal((await p.revoke(p.guest)).myConsent, false);
      const other = await x.ask(rival.outing, p.guest);
      assert.equal(other.outcome, "pending", `${what}: the guest books something else in those hours`);
      assert.deepEqual(await p.consent(p.guest), { error: "other_commitment" }, what);
      assert.equal((await p.act(p.guest, "read")).myConsent, false, what);
      assert.equal((await x.admit(rival.outing, p.guest, { action: "withdraw", requestId: other.key })).outcome, "withdrawn");
      assert.equal((await p.consent(p.guest)).consentCount, 2, `${what}: free again, the guest can return`);
      assert.equal((await p.facts()).state, approved ? "approved" : "pending", what);
      assert.equal((await x.ask(rival.outing, p.guest)).outcome, "other_commitment", `${what}: and is committed once more`);
    }
  });

  it("a block that commits while a guest's new approval waits for their calendar stops it", async () => {
    for (const [from, to] of [["host", "guest"], ["booker", "guest"], ["guest", "booker"]] as const) {
      const p = await (await x.fresh()).approve(), rival = await p.stop.rival(), what = `the ${from} blocks the ${to}`;
      await p.revoke(p.guest);
      const held = await p.facts(), by = await w.session();
      const calendar = await w.hold("SELECT pg_advisory_xact_lock(hashtextextended($1::text,4059))", [p.guest]);
      const waiting = p.consent(p.guest, 1, by);
      waiting.catch(() => {});
      await w.waitingOnLock(by.pid);
      await x.block(p[from], p[to]);
      await calendar.release();
      assert.deepEqual(await waiting, NOT_FOUND, what);
      assert.deepEqual(await p.facts(), held, `${what}: the places are still only held`);
      assert.equal(await x.busy(p.guest, rival.outing), false, `${what}: the guest is still free`);
    }
  });

  it("a guest who withdrew can accept to cohost the outing", async () => {
    const p = await (await x.fresh()).approve(), id = randomUUID();
    const invite = (who: string, body: Json) => r.service.one<Json>("SELECT public.roam_host_invites($1,$2,$3) v", [who, p.outing, JSON.stringify({ id, checkpoint: 1, ...body })]);
    const handle = await w.root.one<string>("SELECT handle FROM public.profiles WHERE id=$1", [p.guest]);
    assert.equal((await invite(p.host, { action: "invite", handle })).state, "pending");
    assert.deepEqual(await invite(p.guest, { action: "accept" }), { error: "review_selection_again" }, "still in the party");
    await p.revoke(p.guest);
    assert.deepEqual(await invite(p.guest, { action: "accept" }), { state: "accepted" });
  });

  it("approving again and booking an overlapping outing cross: exactly one succeeds, in every order", async () => {
    const setup = async () => {
      const p = await (await x.fresh()).approve(), rival = await p.stop.rival();
      assert.equal((await p.revoke(p.guest)).myConsent, false);
      const token = await x.card(rival.outing, p.guest, 1);
      return { p, rival,
        back: async (s: Session) => { const v = await p.consent(p.guest, 1, s); return v.error ?? "approved again"; },
        away: async (s: Session) => { const v = await x.admit(rival.outing, p.guest, { action: "request", checkpoint: 1, party: 1, card: token }, randomUUID(), s); return v.error ?? v.outcome; } };
    };
    const ends = async ({ p, rival }: Awaited<ReturnType<typeof setup>>, stayed: boolean, what: string) => {
      assert.equal((await p.act(p.guest, "read")).myConsent, stayed, what);
      assert.equal((await p.facts()).state, stayed ? "approved" : "reconfirm", what);
      assert.equal(await w.root.one("SELECT count(*)::int FROM public.roam_parties WHERE outing_id=$1 AND booker_id=$2", [rival.outing, p.guest]), stayed ? 0 : 1, what);
    };
    let c = await setup();
    assert.deepEqual(await x.crossing(c.away, c.back), ["pending", "other_commitment"]);
    await ends(c, false, "the booking committed first");
    c = await setup();
    assert.deepEqual(await x.crossing(c.back, c.away), ["approved again", "other_commitment"]);
    await ends(c, true, "the approval committed first");
    // Both already waiting for the guest's calendar when it comes free.
    for (const backFirst of [true, false]) {
      c = await setup();
      const calendar = await w.hold("SELECT pg_advisory_xact_lock(hashtextextended($1::text,4059))", [c.p.guest]);
      const got = await x.inOrder(calendar, backFirst ? c.back : c.away, backFirst ? c.away : c.back);
      assert.equal(got.filter((v) => v === "other_commitment").length, 1, JSON.stringify(got));
      await ends(c, got.includes("approved again"), "both waited");
    }
  });

  it("places are held, then released by the clock", async () => {
    const p = await (await x.fresh(2, { capacity: 2 })).approve(), others = [await r.person("other"), await r.person("other")];
    assert.deepEqual((({ deadline, ...f }) => f)(await p.facts()), { state: "approved", checkpoint: 1, seats: 2, calendars: 2 });
    const from = Date.now();
    assert.equal((await p.revoke(p.guest)).myConsent, false);
    const to = Date.now(), held = await p.facts(), seen = await p.act(p.booker, "read");
    assert.deepEqual([held.state, held.checkpoint, held.seats, held.calendars], ["reconfirm", 1, 2, 0]);
    const length = 1000 * await w.root.one<number>("SELECT public.roam_withdrawal_hold_seconds()");
    assert.ok(held.deadline >= from + length - 1000 && held.deadline <= to + length + 1000, "held for the one length that is set");
    assert.deepEqual([seen.currentState, new Date(seen.heldUntil).getTime(), seen.wholePartyApproved], ["approved", held.deadline, false]);
    assert.equal((await x.ask(p.outing, others[0]!, 2)).outcome, "waitlist", "nobody else is given the held places");
    assert.deepEqual(await p.command(p.booker, { action: "checkin", checkpoint: 1, requestId: p.link, party: 2 }), { error: "party_review_required" });
    assert.equal((await x.ask(p.outing, p.booker, 2)).outcome, "approved", "asking again answers what every screen shows");
    assert.equal((await x.ask(p.outing, p.booker, 1)).outcome, "party_mismatch");
    assert.deepEqual(await p.facts(), held, "and changes nothing");
    // Nobody can stretch the hold by withdrawing again, or by withdrawing after somebody else.
    for (const who of [p.guest, p.booker, p.guest]) { await p.revoke(who); assert.equal((await p.facts()).deadline, held.deadline); }

    await p.lapse();
    assert.equal((await p.facts()).seats, 0);
    assert.equal((await p.act(p.booker, "read")).currentState, "expired");
    const asked = [] as string[];
    for (const who of others) { const a = await x.ask(p.outing, who, 2); assert.equal(a.outcome, "pending", "the places are free"); asked.push(a.key); }
    // The host approves both at once. The places are given once.
    const outing = await w.hold("SELECT 1 FROM public.roam_occurrences WHERE id=$1 FOR UPDATE", [p.outing]);
    const approve = (n: number) => async (s: Session) =>
      (await x.admit(p.outing, p.host, { action: "approve", checkpoint: 1, bookerId: others[n], requestId: asked[n], party: 2 }, randomUUID(), s)).outcome;
    assert.deepEqual((await x.inOrder(outing, approve(0), approve(1))).sort(), ["approved", "full"]);
    assert.equal((await p.facts()).seats, 2);
  });

  it("a hold never outlasts the meeting or a limit that is already running", async () => {
    const p = await (await x.fresh()).approve();
    const until = (await w.root.one<Date>("UPDATE public.roam_occurrences SET meet_until=clock_timestamp()+interval '2 minutes' WHERE id=$1 RETURNING meet_until", [p.outing])).getTime();
    await p.revoke(p.guest);
    let f = await p.facts();
    assert.deepEqual([f.state, f.deadline, f.seats], ["reconfirm", until, 2]);

    // After the last time to meet there is nothing left to hold.
    const late = await (await x.fresh()).approve();
    await w.root.all("UPDATE public.roam_occurrences SET meet_until=clock_timestamp()-interval '1 second' WHERE id=$1", [late.outing]);
    await late.revoke(late.guest);
    f = await late.facts();
    assert.deepEqual([f.state, f.seats], ["reconfirm", 0]);

    // The host moved and the party has a minute to answer. A withdrawal does not turn that into ten.
    const moved = await (await x.fresh()).approve();
    assert.equal((await moved.move()).outcome, "moved");
    const answer = (await moved.facts()).deadline;
    await moved.revoke(moved.guest);
    f = await moved.facts();
    assert.deepEqual([f.state, f.deadline], ["reconfirm", answer]);
    assert.equal(await x.busy(moved.guest, (await moved.stop.rival()).outing), false);
  });

  it("the party keeps its places only when everyone confirms again inside the hold", async () => {
    const p = await (await x.fresh(3)).approve(), [, , third] = p.people as [string, string, string];
    for (const who of [p.guest, third]) await p.revoke(who);
    const held = await p.facts();
    assert.deepEqual([held.state, held.seats, held.calendars], ["reconfirm", 3, 0]);
    assert.equal((await p.consent(p.guest)).wholePartyApproved, false);
    assert.deepEqual(await p.facts(), held, "one of the two is not everyone");
    const back = await p.consent(third);
    assert.deepEqual([back.currentState, back.heldUntil, back.wholePartyApproved, back.consentCount], ["approved", null, true, 3]);
    const f = await p.facts();
    assert.deepEqual([f.state, f.seats, f.calendars], ["approved", 3, 3]);
    assert.ok(f.deadline > held.deadline, "the hold is over");

    // Too late: the places are gone and confirming does not bring them back.
    const gone = await (await x.fresh()).approve();
    await gone.revoke(gone.guest); await gone.lapse();
    assert.deepEqual(await gone.consent(gone.guest), { error: "review_selection_again" });
    assert.deepEqual([(await gone.facts()).state, (await gone.facts()).seats], ["reconfirm", 0]);

    // The host moves the meeting during the hold. Everyone's approval is needed for the new meeting, and then the booker's answer to the move.
    const moved = await (await x.fresh()).approve();
    await moved.revoke(moved.guest);
    const limit = (await moved.facts()).deadline;
    assert.equal((await moved.move()).outcome, "moved");
    for (const who of moved.people) assert.equal((await moved.consent(who, 2)).myConsent, true);
    const waiting = await moved.facts();
    assert.deepEqual([waiting.state, waiting.checkpoint, waiting.deadline, waiting.calendars], ["reconfirm", 1, limit, 0]);
    assert.equal((await moved.command(moved.booker, { action: "accept_move", checkpoint: 2, requestId: moved.link })).outcome, "approved");
    const done = await moved.facts();
    assert.deepEqual([done.state, done.checkpoint, done.seats, done.calendars], ["approved", 2, 2, 2]);
  });

  it("the saved calendar says confirmed only while the whole party's approval stands", async () => {
    type P = Awaited<ReturnType<Roam["fresh"]>>;
    const KEYS = ["acceptedCheckpoint", "checkpoint", "confirmed", "endsAt", "guestInParty", "heldUntil", "id", "meeting", "membership",
      "needsPartyReview", "needsReconfirm", "party", "startsAt", "status"];
    const list = async (who: string) => (await r.service.one<Json>("SELECT public.roam_calendar($1,'list',NULL) v", [who])).items as Json[];
    const saved = async (who: string, outing: string) => {
      assert.deepEqual(await r.service.one("SELECT public.roam_calendar($1,'save',$2) v", [who, outing]), { linked: true });
      const items = (await list(who)).filter((i) => i.id === outing);
      assert.equal(items.length, 1);
      assert.deepEqual(Object.keys(items[0]!).sort(), KEYS, "every field from before, and three new ones");
      return items[0]!;
    };
    const short = (i: Json) => [i.membership, i.confirmed, i.needsReconfirm, i.needsPartyReview, i.heldUntil === null ? null : new Date(i.heldUntil).getTime(), i.guestInParty];
    const GUEST = [null, false, false, false, null, true], NOBODY = [null, false, false, false, null, false];
    /** What the booker's calendar says, next to what check-in and the trip review say about the same party. */
    const seen = async (p: P, what: string, expected: unknown[], opts: { hidden?: true; guest?: unknown[] } = {}) => {
      const mine = await saved(p.booker, p.outing), review = await p.act(p.booker, "read");
      assert.deepEqual(short(mine), [...expected, false], what);
      if (opts.hidden) assert.deepEqual(review, NOT_FOUND, what); else assert.equal(mine.confirmed, review.wholePartyApproved, `${what}: as the trip review`);
      // Before the meeting a valid party is answered "unavailable" for the time, and any other party is sent back to the review.
      if (mine.membership === "approved") assert.equal((await p.command(p.booker, { action: "checkin", checkpoint: 1, requestId: p.link, party: p.people.length })).error ?? null,
        mine.confirmed ? null : "party_review_required", `${what}: as check-in`);
      assert.deepEqual(short(await saved(p.guest, p.outing)), opts.guest ?? NOBODY, `${what}: the guest`);
    };

    const p = await x.fresh(3), third = p.people[2]!;
    assert.deepEqual(short(await saved(p.booker, p.outing)), NOBODY, "not asked for yet");
    await p.submit();
    await seen(p, "pending", ["pending", false, false, false, null]);
    assert.equal((await p.command(p.host, { action: "approve", checkpoint: 1, bookerId: p.booker, requestId: p.link, party: 3 })).outcome, "approved");
    await seen(p, "approved", ["approved", true, false, false, null], { guest: GUEST });
    await p.revoke(p.guest);
    await seen(p, "held", ["approved", false, false, true, (await p.facts()).deadline]);
    assert.deepEqual(short(await saved(third, p.outing)), GUEST, "the one who stayed is still in the party");
    assert.deepEqual(short(await saved(p.outsider, p.outing)), NOBODY, "somebody who can see the outing learns nothing about the party");
    await p.consent(p.guest);
    await seen(p, "approved again", ["approved", true, false, false, null], { guest: GUEST });
    await p.revoke(p.guest); await p.lapse();
    await seen(p, "the hold ran out", ["expired", false, false, false, null]);
    assert.deepEqual(short(await saved(third, p.outing)), NOBODY);
    assert.equal((await p.withdraw()).outcome, "withdrawn");
    await seen(p, "withdrawn", ["withdrawn", false, false, false, null]);

    const pending = await (await x.fresh()).submit();
    await pending.revoke(pending.guest);
    await seen(pending, "pending without everyone", ["pending", false, false, true, null]);

    // Removed from the trip. That is not a withdrawal: the places are kept, and check-in refuses the party.
    const removed = await (await x.fresh()).approve();
    await w.root.all("UPDATE public.trip_members SET status='removed' WHERE trip_id=$1 AND user_id=$2", [removed.trip, removed.guest]);
    await seen(removed, "a member was removed", ["approved", false, false, true, null], { hidden: true });
    // A block in the party. The guest's own calendar does not say what became of the booking.
    const blocked = await (await x.fresh()).approve();
    await x.block(blocked.guest, blocked.booker);
    await seen(blocked, "a block", ["approved", false, false, true, null], { hidden: true });

    // The host moved. This is the one case that asks the booker to confirm a change.
    const moved = await (await x.fresh()).approve();
    assert.equal((await moved.move()).outcome, "moved");
    await seen(moved, "moved", ["reconfirm", false, true, true, null]);
    for (const who of moved.people) await moved.consent(who, 2);
    await seen(moved, "moved, everyone approved", ["reconfirm", false, true, false, null]);

    // A party that is already there stays confirmed when the host moves on.
    const arrived = await (await x.fresh()).approve();
    await arrived.start();
    assert.equal((await arrived.command(arrived.booker, { action: "checkin", checkpoint: 1, requestId: arrived.link, party: 2 })).outcome, "checked_in");
    await seen(arrived, "checked in", ["checked_in", true, false, false, null], { guest: GUEST });
    assert.equal((await arrived.move()).outcome, "moved");
    await seen(arrived, "checked in, then moved", ["checked_in", true, false, false, null], { guest: GUEST });
    await arrived.revoke(arrived.guest);
    await seen(arrived, "a guest left after check-in", ["checked_in", false, false, true, null]);

    // A booking without a trip has no party review. It stays confirmed by the host's approval alone.
    const alone = await x.fresh(), who = alone.outsider, own = await x.ask(alone.outing, who);
    assert.deepEqual(short(await saved(who, alone.outing)), ["pending", false, false, false, null, false]);
    assert.equal((await x.admit(alone.outing, alone.host, { action: "approve", checkpoint: 1, bookerId: who, requestId: own.key, party: 1 })).outcome, "approved");
    assert.deepEqual(short(await saved(who, alone.outing)), ["approved", true, false, false, null, false]);

    // Still only the person's own saved outings that they can see.
    const hidden = await (await x.fresh()).approve();
    for (const viewer of hidden.people) await saved(viewer, hidden.outing);
    await x.hidePost(hidden);
    for (const viewer of hidden.people) assert.deepEqual(await list(viewer), []);
    assert.deepEqual(await list(hidden.host), []);
  });

  it("the booker and the host are told once, without naming anyone", async () => {
    const p = await (await x.fresh()).approve(), q = await (await x.join(p)).approve();
    await w.root.all("UPDATE public.profiles SET name='Zelda Quill' WHERE id=$1", [p.guest]);
    const handle = await w.root.one<string>("SELECT handle FROM public.profiles WHERE id=$1", [p.guest]);
    // The way the API reaches it: 4387 refuses some notification writes by the path of the request.
    const api = await w.session();
    await api.all("SELECT set_config('request.path','/rpc/roam_trip_action',false)");
    assert.equal((await p.revoke(p.guest, api)).myConsent, false);
    const told = await x.notices(p.link);
    assert.deepEqual(told.map((n) => n.user_id).sort(), [p.booker, p.host].sort(), "one notice each, and none to the guest");
    for (const n of told) {
      assert.deepEqual([n.event_type, n.category, n.actor_id, n.source_id, n.action_url], ["roam.party_places_held", "plans", null, p.outing, `/roam/outing/${p.outing}`]);
      assert.deepEqual(Object.keys(n.metadata).sort(), ["heldUntil", "outingId", "requestId"]);
      assert.equal(new Date(n.metadata.heldUntil).getTime(), (await p.facts()).deadline);
      const text = JSON.stringify([n.title, n.body, n.metadata, n.action_url, n.source_id]);
      for (const mark of [p.guest, handle, "Zelda", "Quill"]) assert.ok(!text.includes(mark), `${mark} in ${text}`);
    }
    // Going back and forth inside one hold length adds no notice. The same one gives the new limit, unread again.
    for (let n = 0; n < 2; n++) {
      await w.root.all("UPDATE public.notifications SET read_at=clock_timestamp(),dismissed_at=clock_timestamp() WHERE metadata->>'requestId'=$1", [p.link]);
      assert.equal((await p.consent(p.guest)).wholePartyApproved, true); await p.revoke(p.guest);
      const again = await x.notices(p.link), limit = (await p.facts()).deadline;
      assert.deepEqual(again.map((m) => m.id).sort(), told.map((m) => m.id).sort());
      for (const m of again) assert.deepEqual([new Date(m.metadata.heldUntil).getTime(), m.read_at, m.dismissed_at], [limit, null, null]);
      assert.ok(limit > new Date(told[0]!.metadata.heldUntil).getTime(), "a new hold");
    }
    // Another party's withdrawal is its own news.
    await q.revoke(q.guest);
    assert.deepEqual((await x.notices(q.link)).map((n) => n.user_id).sort(), [q.booker, q.host].sort());
    // Later, the same request is news again.
    await w.root.all("UPDATE public.notifications SET created_at=created_at-make_interval(secs=>public.roam_withdrawal_hold_seconds()) WHERE metadata->>'requestId'=$1", [p.link]);
    await p.consent(p.guest); await p.revoke(p.guest);
    assert.equal((await x.notices(p.link)).length, 4);

    // A second withdrawal inside the same limit is not news: what was read stays read.
    const trio = await (await x.fresh(3)).approve(), [, , third] = trio.people as [string, string, string];
    await trio.revoke(trio.guest);
    await w.root.all("UPDATE public.notifications SET read_at=clock_timestamp() WHERE metadata->>'requestId'=$1", [trio.link]);
    const read = await x.notices(trio.link);
    await trio.revoke(third);
    assert.deepEqual(await x.notices(trio.link), read);

    // A booker who takes their own approval back is not told what they just did.
    const own = await (await x.fresh()).approve();
    await own.revoke(own.booker);
    assert.deepEqual((await x.notices(own.link)).map((n) => n.user_id), [own.host]);
    // A pending request holds no places, so there is nothing to tell.
    const pending = await (await x.fresh()).submit();
    await pending.revoke(pending.guest);
    assert.deepEqual(await x.notices(pending.link), []);
  });

  it("a notice goes away when the party is approved again, and nobody who turned these off gets one", async () => {
    const open = async (link: string) => (await x.notices(link)).filter((n) => n.dismissed_at === null).map((n) => n.user_id).sort();
    const p = await (await x.fresh()).approve();
    await p.revoke(p.guest);
    const other = await (await x.join(p)).approve();
    await other.revoke(other.guest);
    const told = [p.booker, p.host].sort();
    assert.deepEqual(await open(p.link), told);
    assert.equal((await p.consent(p.guest)).wholePartyApproved, true);
    assert.deepEqual(await open(p.link), [], "the places are no longer on hold");
    assert.deepEqual(await open(other.link), [other.booker, other.host].sort(), "another party's notice stays");
    await p.revoke(p.guest);
    assert.deepEqual(await open(p.link), told, "a new hold is news again");
    // The same when the party is approved by accepting a move.
    assert.equal((await p.move()).outcome, "moved");
    for (const who of p.people) await p.consent(who, 2);
    assert.deepEqual(await open(p.link), told);
    assert.equal((await p.command(p.booker, { action: "accept_move", checkpoint: 2, requestId: p.link })).outcome, "approved");
    assert.deepEqual(await open(p.link), []);

    const off: Array<[string, string]> = [
      ["all of them", "INSERT INTO public.notification_preferences(user_id,in_app_enabled) VALUES ($1,false) ON CONFLICT(user_id) DO UPDATE SET in_app_enabled=false"],
      ["plans", "INSERT INTO public.notification_category_preferences(user_id,category,in_app_enabled) VALUES ($1,'plans',false)"],
    ];
    for (const [what, sql] of off) {
      const q = await (await x.fresh()).approve();
      await w.root.all(sql, [q.host]);
      await w.root.all("INSERT INTO public.notification_category_preferences(user_id,category,in_app_enabled) VALUES ($1,'social',false)", [q.booker]);
      await q.revoke(q.guest);
      assert.deepEqual(await open(q.link), [q.booker], `the host turned off ${what}; the booker only another kind`);
      assert.equal((await q.facts()).state, "reconfirm", what);
    }
  });

  it("a locked account never stops a withdrawal: that person is not told, the others are", async () => {
    for (const locked of ["host", "booker"] as const) {
      const p = await (await x.fresh()).approve(), other = locked === "host" ? p.booker : p.host;
      const account = await w.hold("SELECT 1 FROM public.profiles WHERE id=$1 FOR UPDATE", [p[locked]]);
      const s = await w.session();
      await s.all("SET lock_timeout='3s'");
      assert.equal((await p.revoke(p.guest, s)).myConsent, false, locked);
      assert.equal((await p.facts()).state, "reconfirm", locked);
      assert.deepEqual((await x.notices(p.link)).map((n) => n.user_id), [other], locked);
      await account.release();
    }
  });

  it("a locked notice never stops a withdrawal: that one is not renewed, the other is", async () => {
    for (const locked of ["host", "booker"] as const) {
      const p = await (await x.fresh()).approve();
      await p.revoke(p.guest);
      const first = await x.notices(p.link);
      await p.consent(p.guest);
      const notice = await w.hold("SELECT 1 FROM public.notifications WHERE user_id=$1 AND metadata->>'requestId'=$2 FOR UPDATE", [p[locked], p.link]);
      const s = await w.session();
      await s.all("SET lock_timeout='3s'");
      assert.equal((await p.revoke(p.guest, s)).myConsent, false, locked);
      await notice.release();
      const limit = (await p.facts()).deadline, now = await x.notices(p.link);
      assert.deepEqual(now.map((n) => n.id).sort(), first.map((n) => n.id).sort(), "no second notice");
      for (const n of now) assert.equal(new Date(n.metadata.heldUntil).getTime() === limit, n.user_id !== p[locked], `${locked} locked`);
    }
  });

  // As designed, and not yet decided by the owner: after check-in the guest is free, with no hold and no notice.
  it("a guest who withdraws after check-in is free, and the party stays checked in", async () => {
    const p = await (await x.fresh()).approve(), rival = await p.stop.rival();
    await p.start();
    assert.equal((await p.command(p.booker, { action: "checkin", checkpoint: 1, requestId: p.link, party: 2 })).outcome, "checked_in");
    await p.revoke(p.guest);
    assert.equal(await x.busy(p.guest, rival.outing), false);
    const f = await p.facts();
    assert.deepEqual([f.state, f.seats, (await x.notices(p.link)).length], ["checked_in", 2, 0]);
  });

  const coordinate = (s: { principal: string; link: string }, op: string, args: Json = {}, actor = s.principal, by: Caller = r.service) =>
    by.one<Json>("SELECT public.roam_coordinate($1,$2,$3,$4) v", [actor, s.link, op, JSON.stringify(args)]);
  type Delegated = Awaited<ReturnType<RoamWorld["stop"]>>;
  const operation = async (s: Delegated) => ({ operation: s.operation, review: (await s.durable()).jobs.find((j) => j.operation === s.operation)!.review });
  const claim = async (s: Delegated) => assert.equal((await r.service.one<Json>("SELECT public.roam_core_claim($1,$2) v", [s.principal, randomUUID()])).operation, s.operation);
  const reserve = async (s: Delegated) => { await claim(s); assert.equal((await coordinate(s, "reserve", await operation(s))).state, "reserved"); };

  it("the 4330 review and retirement helpers cannot be called by app or service roles", async () => {
    for (const fn of ["public.roam_review_open(public.roam_trip_links,public.roam_occurrences)",
      "public.roam_release_review_authority()", "public.roam_retire_competing_reviews(uuid,uuid,uuid)"]) {
      assert.deepEqual(await w.root.all(`SELECT p.prosecdef AS definer,
        has_function_privilege('anon',p.oid,'EXECUTE') AS anon,
        has_function_privilege('authenticated',p.oid,'EXECUTE') AS app,
        has_function_privilege('service_role',p.oid,'EXECUTE') AS service
        FROM pg_proc p WHERE p.oid=to_regprocedure($1)`, [fn]),
      [{ definer: false, anon: false, app: false, service: false }], fn);
    }
  });

  it("ending a checked-in outing retires its competing review and preserves the arrival record", async () => {
    const p = await (await x.fresh()).approve();
    const other = await x.review(p, (await p.stop.rival()).outing);
    await p.start();
    assert.equal((await p.command(p.booker, { action: "checkin", checkpoint: 1, requestId: p.link, party: 2 })).outcome, "checked_in");
    assert.equal(await x.endedBy(other), null);
    const receipt = () => w.root.one<Json>("SELECT receipt FROM public.roam_trip_links WHERE id=$1", [p.link]);
    const original = await receipt();
    assert.equal(original.requestId, p.link);
    assert.equal((await p.command(p.host, { action: "end", checkpoint: 1 })).outcome, "ended");
    assert.equal((await p.facts()).state, "checked_in");
    assert.deepEqual(await receipt(), original);
    assert.equal(await x.endedBy(other), p.link);
    assert.deepEqual(await x.trip(other, p.booker, "read"), NOT_FOUND);
  });

  it("withdrawing a request retires an overlapping alternative already reserved by a worker", async () => {
    const s = await r.stop();
    const rival = await s.rival();
    const original = await x.review(s, rival.outing);
    await reserve(s);
    const args = await operation(s);
    assert.equal((await x.trip(original, s.booker, "submit")).receipt?.outcome, "pending");
    assert.equal(await x.endedBy(s.link), null);
    assert.equal((await s.durable()).native[0]!.state, "reserved");
    assert.equal((await x.admit(rival.outing, s.booker, { action: "withdraw", requestId: original })).outcome, "withdrawn");
    assert.equal(await x.endedBy(s.link), original);
    assert.ok((await coordinate(s, "execute", args)).error);
    assert.equal(await s.request(), null);
    await s.leaseDue();
    assert.equal(await (await r.worker(s)).run(), "fenced");
    assert.equal((await s.durable()).native[0]!.state, "fenced");
    assert.equal(await s.request(), null);
  });

  /** A block ended every approval. Nothing can be sent until the whole party has approved again, and then it can. */
  const approveAgain = async (s: { link: string; booker: string; people: string[]; enqueue: () => Promise<Json> }, what = "") => {
    assert.equal((await x.trip(s.link, s.booker, "read")).consentCount, 0, what);
    for (const who of s.people) {
      assert.deepEqual([await x.trip(s.link, s.booker, "submit"), await s.enqueue()], [{ error: "party_review_required" }, { error: "party_review_required" }], what);
      assert.equal((await x.trip(s.link, who, "consent", { checkpoint: 1 })).myConsent, true, what);
    }
  };

  const consents = async (s: Delegated) => (await s.durable()).consented.length;

  it("no request is ever made after a block, also after unblocking", async () => {
    const stages: Array<[string, (s: Delegated) => Promise<unknown>]> = [["queued", async () => {}], ["leased", claim], ["reserved", reserve]];
    for (const [stage, reach] of stages) for (const [from, to] of [["guest", "booker"], ["booker", "guest"], ["host", "guest"], ["booker", "host"]] as const) for (const removed of [true, false]) {
      const s = await r.stop(), what = `${stage}, the ${from} blocks the ${to}${removed ? " and unblocks" : ""}`;
      await reach(s);
      const old = await operation(s), seen = await coordinate(s, "proposal", {}, s.booker);
      await x.block(s[from], s[to]);
      if (removed) await x.unblock(s[from], s[to]);
      // The first call after the block is the one that could still have gone through.
      for (const op of stage === "reserved" ? ["execute", "reserve"] : ["reserve", "execute"]) assert.ok((await coordinate(s, op, old)).error, `${what}: ${op}`);
      assert.equal((await s.durable()).delegations, 0, `${what}: the permission is gone`);
      // The worker closes the job. Without a reservation on record it closes it for review, as after any other withdrawal.
      await s.leaseDue();
      assert.equal(await (await r.worker(s)).run(), stage === "reserved" ? "fenced" : "needs_review", what);
      if (!removed) { await x.unblock(s[from], s[to]); assert.ok((await coordinate(s, "execute", old)).error, what); }
      // A delegation that was still on its way carries the review from before the block.
      assert.deepEqual(await r.service.one("SELECT public.roam_core_enqueue($1,$2,$3) v", [s.booker, s.link, JSON.stringify({ checkpoint: 1, scope: seen.scope })]), { error: "party_review_required" }, what);
      assert.equal(await s.request(), null, `${what}: no request is made`);
      // Everybody approves again and the booker delegates again. Those permissions are new, and they work.
      await approveAgain(s, what);
      assert.equal((await s.enqueue()).state, "queued", what);
      assert.equal(await (await r.worker(s)).run(), "submitted", what);
      assert.equal((await s.request())?.outcome.outcome, "pending", what);
      await w.sweep(); // two workers' sessions each time
    }
  });

  it("whoever asks first after a block, the old permission is refused, and a later block ends the new one", async () => {
    // The worker itself is the first to look.
    const s = await r.stop(), twice = async () => { for (const [a, b] of [[s.guest, s.booker], [s.booker, s.guest]] as const) { await x.block(a, b); await x.unblock(a, b); } };
    await twice();
    assert.equal(await (await r.worker(s)).run(), "needs_review");
    await approveAgain(s);
    assert.equal((await s.enqueue()).state, "queued");
    await reserve({ ...s, operation: (await s.durable()).jobs.find((j) => j.state === "queued")!.operation });
    await twice();
    await w.root.all("UPDATE public.roam_core_jobs SET due=clock_timestamp()-interval '1 second' WHERE link=$1 AND state='queued'", [s.link]);
    assert.equal(await (await r.worker(s)).run(), "fenced");
    assert.equal(await s.request(), null);

    // A look while the block stands is refused for the scope, and it takes the permission away too.
    const looked = await r.stop();
    await reserve(looked);
    const pending = await operation(looked);
    await x.block(looked.guest, looked.booker);
    assert.deepEqual(await coordinate(looked, "reconcile", pending), { error: "review_selection_again" });
    await x.unblock(looked.guest, looked.booker);
    assert.ok((await coordinate(looked, "execute", pending)).error);
    assert.deepEqual([await looked.request(), (await looked.durable()).delegations], [null, 0]);

    // A first delegation reaches the owner only after the block, with the review the booker saw before it.
    const late = await r.stop({ enqueue: false }), seen = await coordinate(late, "proposal", {}, late.booker);
    await x.block(late.host, late.guest); await x.unblock(late.host, late.guest);
    const delegate = (scope: string) => r.service.one<Json>("SELECT public.roam_core_enqueue($1,$2,$3) v", [late.booker, late.link, JSON.stringify({ checkpoint: 1, scope })]);
    assert.deepEqual(await delegate(seen.scope), { error: "party_review_required" });
    await approveAgain(late);
    assert.deepEqual(await delegate(seen.scope), { error: "party_review_required" }, "the review the booker saw before the block is over for good");
    assert.equal((await late.enqueue()).state, "queued");
    assert.equal(await (await r.worker(late)).run(), "submitted");
  });

  it("a block ends every approval of a review nobody sent, for good, and the same review works again once everyone approves again", async () => {
    const mine = async (who: string) => ((await r.service.one<Json>("SELECT public.roam_my_withdrawals($1) v", [who])).items as Json[]).length;
    for (const [from, to] of [["guest", "booker"], ["booker", "guest"], ["host", "guest"], ["guest", "host"], ["host", "booker"]] as const) for (const removed of [true, false]) {
      const p = await x.fresh(3), what = `the ${from} blocks the ${to}`;
      await x.block(p[from], p[to]);
      if (!removed) {
        for (const who of p.people) {
          assert.deepEqual([await p.act(who, "submit"), await p.act(who, "consent", { checkpoint: 1 })], [NOT_FOUND, NOT_FOUND], what);
          assert.equal(await mine(who), 0, `${what}: there is no approval left to withdraw`);
        }
        // The way out stays open and answers as before.
        assert.deepEqual(await p.revoke(p.guest), { id: p.link, myConsent: false, revoked: true }, what);
      }
      await x.unblock(p[from], p[to]);
      assert.deepEqual(await p.act(p.booker, "submit"), { error: "party_review_required" }, `${what}: not on the approvals from before`);
      for (const who of p.people) {
        const seen = await p.act(who, "read");
        assert.deepEqual([seen.myConsent, seen.consentCount, seen.receipt], [false, 0, null], `${what}: nothing looks approved`);
      }
      await approveAgain({ ...p, enqueue: () => p.stop.enqueue(p.link) }, what);
      await p.submit();
    }
    // The owner of a shared moment closes an outing like its host does.
    const { s, link, people } = await x.inMoment();
    await x.block(people.owner, people.guest); await x.unblock(people.owner, people.guest);
    assert.deepEqual(await x.trip(link, s.booker, "submit"), { error: "party_review_required" });

    // An approval that has not committed when the block does is one from before the block.
    const late = await x.fresh(), by = await w.session();
    await late.revoke(late.guest);
    await by.all("BEGIN");
    assert.equal((await late.consent(late.guest, 1, by)).consentCount, 2);
    await x.block(late.host, late.guest); await x.unblock(late.host, late.guest);
    await by.all("COMMIT");
    assert.deepEqual(await late.act(late.booker, "submit"), { error: "party_review_required" });

    // What was already sent is not unused: pending or approved, its approvals and its party stay as they are.
    for (const approved of [false, true]) {
      const p = await x.fresh();
      await (approved ? p.approve() : p.submit());
      const row = () => w.root.all("SELECT l.*,to_jsonb(q) party FROM public.roam_trip_links l JOIN public.roam_parties q ON q.request_id=l.id WHERE l.id=$1", [p.link]), before = await row();
      await x.block(p.guest, p.booker); await x.unblock(p.guest, p.booker);
      assert.equal((await p.act(p.booker, "read")).consentCount, 2);
      assert.deepEqual(await row(), before, `approved: ${approved}`);
      if (!approved) assert.equal((await p.command(p.host, { action: "approve", checkpoint: 1, bookerId: p.booker, requestId: p.link, party: 2 })).outcome, "approved");
    }
  });

  it("a block with the coordinator ends that permission, and leaves the party's approvals and its own way to ask", async () => {
    const stages: Array<[string, (s: Delegated) => Promise<unknown>]> = [["queued", async () => {}], ["reserved", reserve]];
    for (const [stage, reach] of stages) for (const [from, to] of [["guest", "principal"], ["booker", "principal"], ["principal", "guest"]] as const) for (const removed of [true, false]) {
      const s = await r.stop(), what = `${stage}, the ${from} blocks the ${to}${removed ? " and unblocks" : ""}`;
      await reach(s);
      const old = await operation(s);
      await x.block(s[from], s[to]);
      if (removed) await x.unblock(s[from], s[to]);
      for (const op of ["execute", "reserve", "review"]) assert.ok((await coordinate(s, op, old)).error, `${what}: ${op}`);
      await s.leaseDue();
      assert.notEqual(await (await r.worker(s)).run(), "submitted", what);
      assert.deepEqual([await s.request(), (await s.durable()).delegations, await consents(s)], [null, 0, 2], what);
      if (!removed) {
        // To the booker it looks like a trip without a coordinator. Their own request does not depend on one.
        assert.deepEqual([await coordinate(s, "proposal", {}, s.booker), await s.enqueue()], [{ error: "forbidden" }, { error: "forbidden" }], what);
        if (stage === "queued") { assert.equal((await x.trip(s.link, s.booker, "submit")).receipt?.outcome, "pending", what); continue; }
        await x.unblock(s[from], s[to]);
        assert.ok((await coordinate(s, "execute", old)).error, `${what}: and not after it is removed`);
      }
      assert.equal((await s.enqueue()).state, "queued", `${what}: the booker can give a new permission`);
      assert.equal(await (await r.worker(s)).run(), "submitted", what);
      await w.sweep();
    }

    // The dispatch is under way and waits for a calendar.
    for (const removed of [false, true]) {
      const s = await r.stop();
      await reserve(s);
      const args = await operation(s), calendar = await w.hold("SELECT pg_advisory_xact_lock(hashtextextended($1::text,4059))", [s.guest]), by = await w.session();
      const waiting = coordinate(s, "execute", args, s.principal, by);
      await w.waitingOnLock(by.pid);
      await x.block(s.guest, s.principal);
      if (removed) await x.unblock(s.guest, s.principal);
      await calendar.release();
      assert.deepEqual([await waiting, await s.request()], [{ error: "forbidden" }, null]);
    }

    // A request that was sent is answered for as before, also while the block stands.
    const sent = await r.stop();
    await reserve(sent);
    const args = await operation(sent), done = await coordinate(sent, "execute", args);
    assert.equal(done.state, "submitted");
    await x.block(sent.booker, sent.principal);
    for (const op of ["execute", "reconcile"]) assert.deepEqual([(await coordinate(sent, op, args)).state, (await coordinate(sent, op, args)).receipt], ["submitted", done.receipt], op);

    // Only this coordinator, and only this trip's. A later block inside the party still ends the approvals.
    const s = await r.stop(), bystander = await r.stop();
    await x.block(s.outsider, s.principal); await x.block(s.guest, bystander.principal);
    assert.deepEqual(await w.root.all("SELECT 1 FROM public.roam_block_endings WHERE link=ANY($1::uuid[])", [[s.link, bystander.link]]), []);
    for (const [a, b] of [[s.guest, s.principal], [s.guest, s.booker], [s.booker, s.principal]] as const) { await x.block(a, b); await x.unblock(a, b); }
    assert.deepEqual(await w.root.all("SELECT approvals FROM public.roam_block_endings WHERE link=$1 ORDER BY 1", [s.link]), [{ approvals: false }, { approvals: true }]);
    assert.deepEqual([(await x.trip(s.link, s.booker, "read")).consentCount, (await s.durable()).delegations], [0, 0]);
    assert.equal(await (await r.worker(bystander)).run(), "submitted");
  });

  // The dispatch has looked for a block and waits for its own operation. The submission inside it then applies the record
  // and takes the permission away, but goes on, because the members' approvals stay. The last look has to see that.
  it("a block with the coordinator that commits before the submission of a running dispatch stops it", async () => {
    const running = async (between: (s: Delegated) => Promise<unknown>) => {
      const s = await r.stop();
      await reserve(s);
      const args = await operation(s), by = await w.session();
      const own = await w.hold("SELECT pg_advisory_xact_lock(hashtextextended($1::text||$2::text,4063))", [s.principal, s.operation]);
      const waiting = coordinate(s, "execute", args, s.principal, by);
      waiting.catch(() => {});
      await w.waitingOnLock(by.pid);
      await between(s);
      await own.release();
      return { s, args, done: await waiting };
    };
    for (const [from, to] of [["guest", "principal"], ["booker", "principal"], ["principal", "guest"]] as const) for (const removed of [false, true]) {
      const what = `the ${from} blocks the ${to}${removed ? " and unblocks" : ""}`;
      const { s, args, done } = await running(async (p) => { await x.block(p[from], p[to]); if (removed) await x.unblock(p[from], p[to]); });
      assert.deepEqual([done, await s.request(), (await s.durable()).linkReceipt], [{ error: "forbidden" }, null, null], what);
      if (!removed) await x.unblock(s[from], s[to]);
      assert.ok((await coordinate(s, "execute", args)).error, `${what}: and not later`);
      assert.deepEqual([await s.request(), (await s.durable()).delegations, await consents(s)], [null, 0, 2], what);
      assert.equal((await s.enqueue()).state, "queued", `${what}: the booker can give a new permission`);
      assert.equal(await (await r.worker(s)).run(), "submitted", what);
      await w.sweep();
    }
    // The same wait without such a block changes nothing.
    const { s, args, done } = await running((p) => x.block(p.outsider, p.principal));
    assert.deepEqual([done.state, done.receipt?.outcome, (await s.durable()).delegations], ["submitted", "pending", 1], JSON.stringify(done));
    assert.deepEqual(await coordinate(s, "execute", args), done);

    // The reply is lost. Asking again gives the same request, also after a block with the coordinator.
    const lost = await r.stop();
    await reserve(lost);
    const again = await operation(lost);
    await w.replyLost(await w.session(), "SELECT public.roam_coordinate($1,$2,'execute',$3)", [lost.principal, lost.link, again]);
    const made = await lost.request(), repeated = await coordinate(lost, "execute", again);
    assert.deepEqual([repeated.state, repeated.receipt], ["submitted", made?.outcome]);
    await x.block(lost.guest, lost.principal);
    assert.deepEqual(await coordinate(lost, "execute", again), repeated);
    await x.unblock(lost.guest, lost.principal);
    assert.deepEqual([await coordinate(lost, "execute", again), await lost.request()], [repeated, made]);
  });

  it("a block with the coordinator at any moment of a dispatch: no request is begun once the block is stored", async (t) => {
    const ready = async () => { const s = await r.stop(); await reserve(s); return { s, args: await operation(s) }; };
    const now = (by: Caller) => by.one<Date>("SELECT clock_timestamp()");
    // How long an ordinary dispatch takes here sets the moments that are tried.
    let usual = 0;
    for (let n = 0; n < 3; n++) {
      const { s, args } = await ready(), begun = performance.now();
      assert.equal((await coordinate(s, "execute", args)).state, "submitted");
      usual = performance.now() - begun;
    }
    const by = await w.session(), other = await w.session("owner"), pairs = [["guest", "principal"], ["booker", "principal"], ["principal", "guest"]] as const;
    const seen = { sent: 0, refused: 0, during: 0 };
    for (let n = 0; n < 120 && seen.during < 30; n++) {
      const { s, args } = await ready(), [from, to] = pairs[n % 3]!, wait = Math.random() * usual;
      let running = true;
      const dispatch = coordinate(s, "execute", args, s.principal, by).finally(() => { running = false; });
      dispatch.catch(() => {});
      await new Promise((done) => setTimeout(done, wait));
      const asked = running;
      await x.block(s[from], s[to], other);
      if (asked && running) seen.during++;
      const stored = await now(other), done = await dispatch, request = await s.request();
      const what = `after ${wait.toFixed(1)} of ${usual.toFixed(1)} ms, the ${from} blocks the ${to}: ${JSON.stringify(done)}`;
      if (request) {
        seen.sent++;
        assert.equal(done.state, "submitted", what);
        assert.ok(new Date(request.at).getTime() <= stored.getTime(), `${what}: begun after the block was stored`);
        assert.equal((await coordinate(s, "execute", args)).state, "submitted", what);
      } else {
        seen.refused++;
        assert.ok(done.error === "forbidden" || done.error === "party_review_required", what);
        assert.ok((await coordinate(s, "execute", args)).error, what);
        assert.equal(await s.request(), null, what);
      }
    }
    t.diagnostic(`${JSON.stringify(seen)}, an ordinary dispatch took ${usual.toFixed(1)} ms`);
    assert.ok(seen.during > 0, "at least one block was stored while a dispatch ran");
  });

  // The app never does this, but the outing's own command takes any key, also the id of a review nobody sent.
  it("a host cannot admit a request made by hand under a review nobody sent, whatever became of its approvals", async () => {
    type Asked = { outing: string; host: string; booker: string; guest: string; principal: string; people: string[]; link: string };
    const worlds: Array<[string, () => Promise<Asked>]> = [
      ["an outing that needs a card", async () => { const p = await x.fresh(); return { ...p, principal: p.stop.principal }; }],
      ["an outing in a shared moment", async () => { const { s, link, outing } = await x.inMoment(); return { ...s, link, outing }; }],
    ];
    const venue = (p: Asked) => w.root.one<boolean>("SELECT moment_id IS NULL AND venue IS NOT NULL FROM public.roam_occurrences WHERE id=$1", [p.outing]);
    const ask = (p: Asked) => x.byHand(p);
    const approve = (p: Asked) => x.answer(p.outing, p.booker, p.link, 2);
    const access = (p: Asked, actor: string, op: string) =>
      w.root.one<Json | null>("SELECT public.roam_command_access(o,$2,$3,$4) FROM public.roam_occurrences o WHERE o.id=$1", [p.outing, actor, op, p.booker]);
    const state = (p: Asked) => w.root.one<string>("SELECT state FROM public.roam_parties WHERE request_id=$1", [p.link]);
    const AGAIN = { error: "party_review_required" };
    for (const [kind, make] of worlds) {
      for (const [from, to] of [["guest", "booker"], ["booker", "guest"], ["host", "guest"]] as const) for (const askedFirst of [false, true]) {
        const p = await make(), what = `${kind}, the ${from} blocks the ${to} ${askedFirst ? "after" : "before"} the request`;
        assert.equal(await venue(p), kind === worlds[0]![0], what);
        if (askedFirst) assert.equal((await ask(p)).outcome, "pending", what);
        await x.block(p[from], p[to]); await x.unblock(p[from], p[to]);
        if (!askedFirst) assert.equal((await ask(p)).outcome, "pending", what);
        // Nobody has opened the review, so the ending is only recorded.
        assert.deepEqual(await w.root.all("SELECT cardinality(l.consented) consented,l.receipt,e.approvals FROM public.roam_trip_links l JOIN public.roam_block_endings e ON e.link=l.id WHERE l.id=$1", [p.link]),
          [{ consented: 2, receipt: null, approvals: true }], what);
        for (const [actor, op] of [[p.host, "approve"], [p.host, "offer"], [p.booker, "take_offer"], [p.booker, "accept_move"], [p.booker, "checkin"]] as const)
          assert.deepEqual(await access(p, actor, op), AGAIN, `${what}: ${op}`);
        assert.equal(await access(p, p.booker, "withdraw"), null, `${what}: the booker can still withdraw`);
        assert.deepEqual([await approve(p), await state(p)], [AGAIN, "pending"], what);
        // Opening the review stores the ending. The answer stays the same, also when everyone has approved again.
        assert.equal((await x.trip(p.link, p.booker, "read")).consentCount, 0, what);
        for (const who of p.people) {
          assert.deepEqual(await approve(p), AGAIN, what);
          assert.equal((await x.trip(p.link, who, "consent", { checkpoint: 1 })).myConsent, true, what);
        }
        assert.deepEqual([await approve(p), await state(p)], [AGAIN, "pending"], what);
      }
      // The same without a block, and after one with the coordinator, which leaves the approvals.
      for (const blocked of [false, true]) {
        const p = await make(), what = `${kind}, ${blocked ? "a block with the coordinator" : "no block"}`;
        if (blocked) { await x.block(p.guest, p.principal); await x.unblock(p.guest, p.principal); }
        assert.equal((await ask(p)).outcome, "pending", what);
        for (const [actor, op] of [[p.host, "approve"], [p.host, "offer"], [p.booker, "take_offer"], [p.booker, "accept_move"], [p.booker, "checkin"]] as const)
          assert.deepEqual(await access(p, actor, op), AGAIN, `${what}: ${op}`);
        assert.deepEqual([await approve(p), await state(p)], [AGAIN, "pending"], what);
      }
      // While a block inside the party stands the host is refused as before, and the booker can withdraw.
      const p = await make();
      assert.equal((await ask(p)).outcome, "pending", kind);
      await x.block(p.guest, p.booker);
      assert.deepEqual(await approve(p), AGAIN, kind);
      assert.equal((await x.admit(p.outing, p.booker, { action: "withdraw", requestId: p.link })).outcome, "withdrawn", kind);
    }

    // A review that was sent keeps its approvals, also when the record of a block that crossed the request is left over.
    const sent = await x.fresh(), open = await w.session("owner");
    await open.all("BEGIN");
    await x.block(sent.guest, sent.booker, open);
    await sent.submit();
    await open.all("COMMIT");
    await x.unblock(sent.guest, sent.booker);
    assert.equal(await w.root.one("SELECT approvals FROM public.roam_block_endings WHERE link=$1", [sent.link]), true);
    assert.equal((await sent.command(sent.host, { action: "approve", checkpoint: 1, bookerId: sent.booker, requestId: sent.link, party: 2 })).outcome, "approved");
  });

  const asking = async (who: string) => ((await r.service.one<Json>("SELECT public.roam_my_withdrawals($1) v", [who])).items as Json[]).map((i) => [i.kind, i.id]);

  it("a request made by hand under a review nobody sent ties no guest", async () => {
    type P = Awaited<ReturnType<Roam["fresh"]>>;
    type Asked = { outing: string; booker: string; guest: string; link: string };
    const ways: Array<[string, (p: P) => Promise<Asked>]> = [
      ["the guest never approved", async (p) => {
        await w.root.all("DELETE FROM public.roam_trip_links WHERE id=$1", [p.link]);
        const link = randomUUID();
        assert.equal((await x.trip(link, p.booker, "propose", { stop: p.item, version: 0, outing: p.outing, checkpoint: 1, people: p.people })).id, link);
        assert.equal((await x.trip(link, p.booker, "consent", { checkpoint: 1 })).consentCount, 1);
        return { ...p, link };
      }],
      ["the guest withdrew first", async (p) => { await p.revoke(p.guest); return p; }],
      ["a block ended the approval", async (p) => { await x.block(p.guest, p.booker); await x.unblock(p.guest, p.booker); return p; }],
      ["a block stands", async (p) => { await x.block(p.guest, p.booker); return p; }],
      ["the review had ended", async (p) => {
        await p.approve();
        const outing = (await p.stop.rival()).outing, link = await x.review(p, outing);
        await p.revoke(p.guest);
        assert.equal(await x.endedBy(link), p.link);
        for (const stored of [false, true]) assert.deepEqual(await x.trip(link, p.guest, "revoke"), NOT_FOUND, `there is nothing to withdraw from, stored before: ${stored}`);
        return { ...p, outing, link };
      }],
      ["everyone had approved", async (p) => p],
      ["an outing in a shared moment", async () => { const { s, link, outing } = await x.inMoment(); return { ...s, link, outing }; }],
    ];
    for (const [what, make] of ways) {
      const first = await x.fresh(), p = await make(first), other = (await first.stop.rival()).outing;
      const guest = p.guest, size = async () => w.root.one<number>("SELECT public.roam_seats_used($1,clock_timestamp())::int", [p.outing]);
      assert.equal((await x.byHand(p)).outcome, "pending", what);
      assert.equal(await x.busy(guest, p.outing), false, `${what}: the guest is free`);
      assert.equal(await x.busy(p.booker, p.outing), true, `${what}: the booker asked`);
      assert.deepEqual((await asking(guest)).filter(([kind]) => kind === "request"), [], what);
      // Free in practice: the guest's own plan in the same hours goes all the way.
      if (what !== "an outing in a shared moment") {
        const own = await x.ask(other, guest);
        assert.equal(own.outcome, "pending", `${what}: their own request`);
        assert.equal((await x.answer(other, guest, own.key, 1)).outcome, "approved", what);
      }
      // So those people must not get places here, however many the request says and whoever answers.
      for (const op of ["approve", "offer"]) assert.deepEqual(await x.answer(p.outing, p.booker, p.link, 2, op), { error: "party_review_required" }, `${what}: ${op}`);
      assert.equal(await size(), 0, what);
      for (const who of [p.booker, guest]) assert.deepEqual((await r.service.one<Json>("SELECT public.roam_compass_outings($1) v", [who])).outings.filter((o: Json) => o.id === p.link), [], what);
      assert.equal((await x.admit(p.outing, p.booker, { action: "withdraw", requestId: p.link })).outcome, "withdrawn", `${what}: the booker can always withdraw`);
    }

    // The size the booker types changes nothing.
    for (const size of [1, 3]) {
      const p = await x.fresh();
      assert.equal((await x.byHand(p, p.booker, size)).outcome, "pending");
      assert.deepEqual([await x.answer(p.outing, p.booker, p.link, size), await x.busy(p.guest, p.outing)], [{ error: "party_review_required" }, false], `a party of ${size}`);
    }

    // The guest can also help host that outing.
    const p = await x.fresh(), id = randomUUID();
    await p.revoke(p.guest);
    assert.equal((await x.byHand(p)).outcome, "pending");
    const invite = (who: string, body: Json) => r.service.one<Json>("SELECT public.roam_host_invites($1,$2,$3) v", [who, p.outing, JSON.stringify({ id, checkpoint: 1, ...body })]);
    assert.equal((await invite(p.host, { action: "invite", handle: await w.root.one<string>("SELECT handle FROM public.profiles WHERE id=$1", [p.guest]) })).state, "pending");
    assert.deepEqual(await invite(p.guest, { action: "accept" }), { state: "accepted" });
  });

  it("a request that was sent ties its guests in every live state, and one without a review ties whoever made it", async () => {
    for (const state of ["pending", "approved", "held", "waitlisted", "reconfirm", "checked_in"]) {
      const p = await (await x.fresh()).submit(), other = (await p.stop.rival()).outing;
      await w.root.all("UPDATE public.roam_parties SET state=$2 WHERE request_id=$1", [p.link, state]);
      const alternative = await x.review(p, other);
      assert.equal(await x.busy(p.guest, other), true, state);
      assert.equal((await x.ask(other, p.guest)).outcome, "other_commitment", state);
      assert.deepEqual(await x.trip(alternative, p.booker, "submit"), { error: "other_commitment" }, state);
      // A hand-made copy of it is the same request, not a second one.
      assert.equal((await x.byHand(p)).error, "key_conflict", state);
      assert.equal(await w.root.one("SELECT count(*)::int FROM public.roam_parties WHERE outing_id=$1", [p.outing]), 1, state);
      await p.revoke(p.guest);
      assert.deepEqual([await x.busy(p.guest, other), (await x.ask(other, p.guest)).outcome], [false, "pending"], `${state}: withdrawn`);
    }
    const p = await x.fresh(), alone = await x.ask(p.outing, p.outsider, 2), other = (await p.stop.rival()).outing;
    assert.equal(await x.busy(p.outsider, other), true);
    assert.equal((await x.answer(p.outing, p.outsider, alone.key, 2)).outcome, "approved", "a party without a review is the booker's own");
    assert.deepEqual([await x.busy(p.outsider, other), await x.busy(p.guest, other)], [true, false]);
  });

  it("a member who asks under the id of a review somebody else sent ties only themselves", async () => {
    const p = await (await x.fresh(3)).submit(), other = (await p.stop.rival()).outing, member = p.people.find((who) => who !== p.booker && who !== p.guest)!;
    assert.equal((await p.withdraw()).outcome, "withdrawn");
    assert.equal((await x.byHand(p, member, 1)).outcome, "pending");
    assert.equal((await x.answer(p.outing, member, p.link, 1)).outcome, "approved", "it is their own request for one");
    assert.equal(await x.busy(member, other), true);
    const own = await x.ask(other, p.guest);
    assert.equal(own.outcome, "pending", "the others are free");
    const id = randomUUID(), invite = (who: string, body: Json) => r.service.one<Json>("SELECT public.roam_host_invites($1,$2,$3) v", [who, p.outing, JSON.stringify({ id, checkpoint: 1, ...body })]);
    assert.equal((await invite(p.host, { action: "invite", handle: await w.root.one<string>("SELECT handle FROM public.profiles WHERE id=$1", [p.guest]) })).state, "pending");
    assert.deepEqual(await invite(p.guest, { action: "accept" }), { state: "accepted" });
  });

  it("only a request that was sent keeps a traveler from a place the host releases to them", async () => {
    const b = await (await releaseWorld(w)).backup({ parties: [1, 1, 1, 1], capacity: 20 });
    const [none, sent, unsent, foreign] = b.travelers;
    for (const [guest, receipt, own] of [[sent, "{}", true], [unsent, null, true], [foreign, "{}", false]] as const) {
      const booker = await r.person("booker"), asker = own ? booker : await r.person("asker"), link = randomUUID();
      await w.root.all("INSERT INTO public.roam_trip_links(id,stop_version,outing_id,checkpoint,booker,people,receipt) VALUES ($1,0,$2,1,$3,$4,$5)", [link, b.target, booker, [booker, guest], receipt]);
      await w.root.all("INSERT INTO public.roam_parties(outing_id,booker_id,request_id,party,state,checkpoint,deadline) VALUES ($1,$2,$3,2,'pending',1,clock_timestamp()+interval '1 hour')", [b.target, asker, link]);
    }
    assert.deepEqual(((await b.release()).release as Json[]).map((t) => [b.travelers[b.tokens.indexOf(t.token)], t.outcome]),
      [[none, "approved"], [sent, "unavailable"], [unsent, "approved"], [foreign, "approved"]]);
  });

  it("a block that commits during the booker's last write takes the whole request back", async () => {
    for (const [from, to] of [["guest", "booker"], ["host", "guest"]] as const) for (const removed of [false, true]) {
      const p = await x.fresh(), what = `the ${from} blocks the ${to}${removed ? " and unblocks" : ""}`, by = await w.session();
      const account = await w.hold("SELECT 1 FROM public.profiles WHERE id=$1 FOR UPDATE", [p.booker]);
      const waiting = p.act(p.booker, "submit", {}, by);
      waiting.catch(() => {});
      await w.waitingOnLock(by.pid); // past the calendars and every check of who may join
      await x.block(p[from], p[to]);
      if (removed) await x.unblock(p[from], p[to]);
      await account.release();
      assert.deepEqual(await waiting, removed ? { error: "party_review_required" } : NOT_FOUND, what);
      assert.deepEqual(await w.root.all(`SELECT (SELECT receipt FROM public.roam_trip_links WHERE id=$2) receipt,(SELECT count(*)::int FROM public.roam_parties WHERE outing_id=$1) parties,
        (SELECT count(*)::int FROM public.roam_admission_receipts WHERE outing_id=$1 AND action_key=$2) receipts,(SELECT count(*)::int FROM public.roam_reviewed_cards WHERE outing_id=$1) cards`, [p.outing, p.link]),
        [{ receipt: null, parties: 0, receipts: 0, cards: 0 }], `${what}: nothing of it is stored`);
      if (!removed) await x.unblock(p[from], p[to]);
      await approveAgain({ ...p, enqueue: () => p.stop.enqueue(p.link) }, what);
      await p.submit();
    }
    // The same wait without a block changes nothing.
    const p = await x.fresh(), by = await w.session(), account = await w.hold("SELECT 1 FROM public.profiles WHERE id=$1 FOR UPDATE", [p.booker]);
    const waiting = p.act(p.booker, "submit", {}, by);
    waiting.catch(() => {});
    await w.waitingOnLock(by.pid);
    await account.release();
    assert.equal((await waiting).receipt?.outcome, "pending");
  });

  it("an approval after a host move takes the place of a review that a withdrawal ended", async () => {
    const p = await x.fresh(), { outing } = await p.stop.rival();
    const host = await w.root.one<string>("SELECT host_id FROM public.roam_occurrences WHERE id=$1", [outing]);
    await w.root.all("UPDATE public.trip_plan_items SET creator_id=$2 WHERE id=$1", [p.item, p.guest]);
    await p.approve();
    // Two reviews by the guest for one outing: alone before the host moved it, and with the booker afterwards.
    const alone = await x.review({ item: p.item, booker: p.guest, people: [p.guest] }, outing), both = randomUUID();
    assert.equal((await x.admit(outing, host, { action: "move", checkpoint: 1, meeting: "North gate", meetUntil: new Date(Date.now() + 50 * 60_000).toISOString() })).outcome, "moved");
    assert.equal((await x.trip(both, p.guest, "propose", { stop: p.item, version: 0, outing, checkpoint: 2, people: p.people })).id, both);
    await p.revoke(p.guest);
    assert.deepEqual([await x.endedBy(both), await x.endedBy(alone)], [p.link, null]);
    // Somebody has the ended review open. The approval waits for it before it takes the outing, so nobody waits in a circle.
    const open = await w.hold("SELECT 1 FROM public.roam_trip_links WHERE id=$1 FOR UPDATE", [both]), by = await w.session();
    const waiting = x.trip(alone, p.guest, "consent", { checkpoint: 2 }, by);
    waiting.catch(() => {});
    await w.waitingOnLock(by.pid);
    await w.root.all("BEGIN"); await w.root.all("SELECT 1 FROM public.roam_occurrences WHERE id=$1 FOR UPDATE NOWAIT", [outing]); await w.root.all("ROLLBACK");
    await open.release();
    const got = await waiting;
    assert.deepEqual([got.myConsent, got.reviewedCheckpoint], [true, 2], JSON.stringify(got));
    assert.deepEqual(await w.root.all("SELECT retired_by_request FROM public.roam_trip_links WHERE id=$1", [both]), [{ retired_by_request: p.link }]);
    assert.equal((await x.trip(alone, p.guest, "submit")).receipt?.outcome, "pending");
  });

  it("clearing a lapsed hold never waits for a review that hold ended", async () => {
    const p = await (await x.fresh()).approve(), busy = await x.review(p, (await p.stop.rival()).outing), free = await x.review(p, (await p.stop.rival()).outing), gone = await x.review(p, (await p.stop.rival()).outing);
    const stored = async () => (await w.root.all<Json>("SELECT id,retired_by_request by FROM public.roam_trip_links WHERE id=ANY($1::uuid[])", [[busy, free]])).filter((l) => l.by === p.link).map((l) => l.id).sort();
    const recorded = async () => (await w.root.all<Json>("SELECT review FROM public.roam_review_endings WHERE ended_by=$1", [p.link])).map((l) => l.review).sort();
    await p.revoke(p.guest); await p.lapse();
    assert.deepEqual([await stored(), await recorded()], [[], [busy, free, gone].sort()]);
    await w.root.all("DELETE FROM public.roam_trip_links WHERE id=$1", [gone]);
    const open = await w.hold("SELECT 1 FROM public.roam_trip_links WHERE id=$1 FOR UPDATE", [busy]), quick = await w.session();
    await quick.all("SET lock_timeout='3s'");
    assert.equal((await p.withdraw(randomUUID(), quick)).outcome, "withdrawn");
    assert.deepEqual([await stored(), await recorded()], [[free], [busy]], "the free one says so itself, the open one stays recorded, and a deleted one leaves nothing");
    await open.release();
    for (const link of [busy, free]) assert.deepEqual(await x.trip(link, p.booker, "submit"), NOT_FOUND, "and neither can be sent");
    assert.deepEqual([await stored(), await recorded()], [[busy, free].sort(), []], "the next use stored it");
  });

  it("a block touches only unsent permissions between the people it is about", async () => {
    const link = (s: Delegated) => w.root.all("SELECT * FROM public.roam_trip_links WHERE id=$1", [s.link]);
    const look = (s: Delegated) => coordinate(s, "proposal", {}, s.booker);
    // A request that was already made is the admission owner's. The block leaves it as it stands.
    const sent = await r.stop();
    assert.equal(await (await r.worker(sent)).run(), "submitted");
    const before = [await link(sent), await sent.durable()];
    await x.block(sent.guest, sent.booker); await x.unblock(sent.guest, sent.booker);
    await look(sent);
    assert.deepEqual([await link(sent), await sent.durable()], before);

    const bystander = await r.stop(), s = await r.stop(), still = await link(bystander);
    await x.block(s.outsider, s.guest); await x.block(s.host, s.outsider);
    await look(s);
    assert.equal((await s.durable()).delegations, 1, "somebody outside the party");
    await x.block(s.guest, s.booker, r.service); await x.unblock(s.guest, s.booker);
    await look(s); await look(bystander);
    assert.equal((await s.durable()).delegations, 0);
    assert.deepEqual(await link(bystander), still, "another party's review");
    assert.equal(await (await r.worker(bystander)).run(), "submitted");
  });

  it("a block commits at once whatever another session holds", async () => {
    const holds: Array<[string, string, (s: Delegated) => unknown[]]> = [
      ["the review", "SELECT 1 FROM public.roam_trip_links WHERE id=$1 FOR UPDATE", (s) => [s.link]],
      ["the outing", "SELECT 1 FROM public.roam_occurrences WHERE id=$1 FOR UPDATE", (s) => [s.outing]],
      ["the accounts", "SELECT 1 FROM public.profiles WHERE id=ANY($1::uuid[]) FOR UPDATE", (s) => [[s.host, s.booker, s.guest]]],
      ["the calendars", "SELECT pg_advisory_xact_lock(hashtextextended(x::text,4059)) FROM unnest($1::uuid[]) x", (s) => [[s.host, s.booker, s.guest]]],
    ];
    const s = await r.stop(), held = [];
    await reserve(s);
    for (const [, sql, args] of holds) held.push(await w.hold(sql, args(s)));
    const quick = await w.session();
    await quick.all("SET lock_timeout='3s'");
    for (const [from, to] of [["guest", "booker"], ["host", "guest"]] as const) await x.block(s[from], s[to], quick);
    for (const h of held) await h.release();
    for (const [from, to] of [["guest", "booker"], ["host", "guest"]] as const) await x.unblock(s[from], s[to]);
    assert.ok((await coordinate(s, "execute", await operation(s))).error, "and it still ended the permission");
    assert.equal(await s.request(), null);
  });

  it("a block and the dispatch cross: a dispatch that has not run is refused, one that has stands", async () => {
    const execute = async (s: Delegated) => { const args = await operation(s); return (by: Caller) => coordinate(s, "execute", args, s.principal, by); };
    for (const removed of [true, false]) {
      const s = await r.stop();
      await reserve(s);
      const run = await execute(s), link = await w.hold("SELECT 1 FROM public.roam_trip_links WHERE id=$1 FOR UPDATE", [s.link]), worker = await w.session();
      const waiting = run(worker);
      await w.waitingOnLock(worker.pid);
      await x.block(s.guest, s.booker);
      if (removed) await x.unblock(s.guest, s.booker);
      await link.release();
      const refused = await waiting;
      assert.ok(refused.error, JSON.stringify(refused));
      if (!removed) await x.unblock(s.guest, s.booker);
      assert.ok((await run(r.service)).error, "still refused once the block is gone");
      assert.equal(await s.request(), null);
    }
    // The other way round: whichever of the two commits last, the request was made without a block in force.
    for (const blockOpen of [true, false]) {
      const s = await r.stop();
      await reserve(s);
      const run = await execute(s), open = await w.session("owner");
      await open.all("BEGIN");
      if (blockOpen) await x.block(s.guest, s.booker, open);
      const sent = await run(blockOpen ? r.service : open);
      if (!blockOpen) await x.block(s.guest, s.booker);
      await open.all("COMMIT");
      assert.deepEqual([sent.state, sent.receipt?.outcome], ["submitted", "pending"], JSON.stringify(sent));
      await x.unblock(s.guest, s.booker);
      assert.equal((await run(r.service)).state, "submitted", "the dispatch reads its own result");
      const d = await s.durable();
      assert.deepEqual([d.linkReceipt, d.native.map((n) => n.state), d.delegations], [sent.receipt, ["submitted"], 1], "the request was made first and stands");
    }
  });

  // The dispatch holds the review and has already checked who may join, so it looks again after its last wait.
  it("a block that commits while the dispatch waits for a calendar ends it too", async () => {
    for (const [from, to] of [["guest", "booker"], ["host", "guest"]] as const) for (const removed of [false, true]) {
      const s = await r.stop(), what = `the ${from} blocks the ${to}${removed ? " and unblocks" : ""}`;
      await reserve(s);
      const args = await operation(s), calendar = await w.hold("SELECT pg_advisory_xact_lock(hashtextextended($1::text,4059))", [s.guest]), worker = await w.session();
      const waiting = coordinate(s, "execute", args, s.principal, worker);
      await w.waitingOnLock(worker.pid);
      await x.block(s[from], s[to]);
      if (removed) await x.unblock(s[from], s[to]);
      await calendar.release();
      assert.ok((await waiting).error, `${what}: refused`);
      assert.equal(await s.request(), null, `${what}: no request is made`);
      if (!removed) await x.unblock(s[from], s[to]);
      assert.ok((await coordinate(s, "execute", args)).error, `${what}: and not later`);
      assert.equal((await s.durable()).delegations, 0, what);
    }
  });

  it("a block that commits while the booker's own submission waits stops it", async () => {
    const submit = async (s: Delegated, body: Json, between: () => Promise<unknown>) => {
      const calendar = await w.hold("SELECT pg_advisory_xact_lock(hashtextextended($1::text,4059))", [s.guest]), by = await w.session();
      const waiting = x.trip(s.link, s.booker, "submit", body, by);
      waiting.catch(() => {});
      await w.waitingOnLock(by.pid);
      await between();
      await calendar.release();
      return waiting;
    };
    for (const delegated of [false, true]) for (const [from, to] of [["guest", "booker"], ["host", "guest"], ["host", "booker"]] as const) {
      const s = await r.stop({ enqueue: delegated }), what = `the ${from} blocks the ${to}${delegated ? ", with a permission given" : ""}`;
      assert.deepEqual(await submit(s, {}, () => x.block(s[from], s[to])), NOT_FOUND, what);
      assert.equal(await s.request(), null, `${what}: no request is made`);
      // Afterwards the permission a coordinator had is gone, and so is every approval.
      await x.unblock(s[from], s[to]);
      if (delegated) {
        assert.equal(await (await r.worker(s)).run(), "needs_review", what);
        assert.deepEqual([(await s.durable()).delegations, await s.request()], [0, null], what);
      }
      await approveAgain(s, what);
      assert.equal((await x.trip(s.link, s.booker, "submit")).receipt?.outcome, "pending", what);
    }
    // A submission that carries the coordinator's permission proves it again before it commits.
    for (const by of ["booker", "principal", null] as const) {
      const s = await r.stop();
      await reserve(s);
      const sent = submit(s, { ...await operation(s), claim: null }, async () => { if (by) { await x.block(s.guest, s[by]); await x.unblock(s.guest, s[by]); } });
      if (by === "principal") await assert.rejects(sent, { code: "R4334" }); // the approvals stand, but that permission is over
      else if (by) assert.deepEqual(await sent, { error: "party_review_required" });
      else assert.equal((await sent).receipt?.outcome, "pending");
      assert.equal((await s.request()) === null, by !== null, "the same submission goes through without a block");
    }
  });

  it("a block that commits while a dispatch is repeated does not hide the request already made", async () => {
    const s = await r.stop();
    await reserve(s);
    const args = await operation(s), open = await w.session("owner"), again = await w.session();
    await open.all("BEGIN");
    await x.block(s.guest, s.booker, open);
    const sent = await coordinate(s, "execute", args);
    assert.equal(sent.state, "submitted");
    // The repeated call has passed its first look for a block and waits for the stop.
    const item = await w.hold("SELECT 1 FROM public.trip_plan_items WHERE id=$1 FOR UPDATE", [s.item]);
    const waiting = coordinate(s, "execute", args, s.principal, again);
    await w.waitingOnLock(again.pid);
    await open.all("COMMIT");
    await x.unblock(s.guest, s.booker);
    assert.deepEqual(await w.root.all("SELECT link FROM public.roam_block_endings WHERE link=$1", [s.link]), [{ link: s.link }]);
    await item.release();
    assert.deepEqual(await waiting, sent);
  });

  it("blocks made over and over leave one record for a review, and a block during a look is recorded again", async () => {
    const records = (s: Delegated) => w.root.one<number>("SELECT count(*)::int FROM public.roam_block_endings WHERE link=$1", [s.link]);
    const s = await r.stop(), other = await r.stop();
    for (let n = 0; n < 5; n++) for (const [from, to] of [["guest", "booker"], ["booker", "guest"], ["host", "guest"]] as const) { await x.block(s[from], s[to]); await x.unblock(s[from], s[to]); }
    assert.deepEqual([await records(s), await records(other)], [1, 0]);
    // The party approves and the booker delegates again in an open transaction, which removes the record. A block meanwhile must leave its own.
    const a = await w.session();
    await a.all("BEGIN");
    for (const [n, who] of s.people.entries()) assert.equal((await x.trip(s.link, who, "consent", { checkpoint: 1 }, a)).consentCount, n + 1);
    const seen = await coordinate(s, "proposal", {}, s.booker, a);
    assert.equal((await a.one<Json>("SELECT public.roam_core_enqueue($1,$2,$3) v", [s.booker, s.link, JSON.stringify({ checkpoint: 1, scope: seen.scope })])).state, "queued");
    await x.block(s.guest, s.booker); await x.unblock(s.guest, s.booker);
    await a.all("COMMIT");
    assert.equal(await records(s), 1);
    assert.equal(await (await r.worker(s)).run(), "needs_review");
    assert.deepEqual([await records(s), await s.request()], [0, null]);
    assert.deepEqual((await s.durable()).consented, [], "the approvals given just before that block ended too");
    // A review that was sent needs no record.
    assert.equal(await (await r.worker(other)).run(), "submitted");
    await x.block(other.guest, other.booker); await x.unblock(other.guest, other.booker);
    assert.equal(await records(other), 0);
  });

  it("a member's removal and a booker's withdrawal cross over two competing reviews: both commit, in both orders", async () => {
    for (const removalFirst of [true, false]) {
      const p = await (await x.fresh()).approve();
      const [low, high] = [randomUUID(), randomUUID()].sort() as [string, string];
      // Stored in the opposite order to the one they must be locked in.
      for (const id of [high, low]) await x.review(p, (await p.stop.rival()).outing, id);
      const first = await w.hold("SELECT 1 FROM public.roam_trip_links WHERE id=$1 FOR UPDATE", [low]);
      const withdraw = async (s: Session) => (await p.withdraw(randomUUID(), s)).outcome;
      const remove = async (s: Session) => { await s.all("UPDATE public.trip_members SET status='removed' WHERE trip_id=$1 AND user_id=$2", [p.trip, p.guest]); return "removed"; };
      const got = await x.inOrder(first, removalFirst ? remove : withdraw, removalFirst ? withdraw : remove);
      assert.deepEqual(got.sort(), ["removed", "withdrawn"]);
      assert.deepEqual(await w.root.all("SELECT retired_by_request FROM public.roam_trip_links WHERE id=ANY($1::uuid[])", [[low, high]]),
        [{ retired_by_request: p.link }, { retired_by_request: p.link }]);
    }
  });

  it("a withdrawal from an approved party never waits for another review: three crossings, and nobody is refused", async () => {
    const LOW = () => `00000000${randomUUID().slice(8)}`;
    const outingHeld = (p: { outing: string }) => w.hold("SELECT 1 FROM public.roam_occurrences WHERE id=$1 FOR UPDATE", [p.outing]);
    const left = async (p: Awaited<ReturnType<Roam["fresh"]>>, who: string, what: string) => {
      assert.equal((await p.facts()).state, "reconfirm", what);
      assert.equal(await x.busy(who, (await p.stop.rival()).outing), false, `${what}: the one who withdrew is free`);
    };
    // The same review is proposed again while somebody withdraws from it.
    let p = await (await x.fresh()).approve();
    const same = { stop: p.item, version: 0, outing: p.outing, checkpoint: 1, people: p.people };
    const [gone, again] = await x.inOrder(await outingHeld(p), (s) => p.revoke(p.guest, s), (s) => p.act(p.booker, "propose", same, s));
    assert.deepEqual([gone.myConsent, again.id], [false, p.link]);
    await left(p, p.guest, "proposed again");

    // Another member is removed from the trip, which locks every open review of theirs in order of id.
    p = await (await x.fresh(3)).approve();
    const third = p.people[2]!, competing = await x.review(p, (await p.stop.rival()).outing, LOW());
    const removal = async (s: Session) => { await s.all("UPDATE public.trip_members SET status='removed' WHERE trip_id=$1 AND user_id=$2", [p.trip, third]); return "removed"; };
    const [out, removed] = await x.inOrder(await outingHeld(p), (s) => p.revoke(p.guest, s), removal);
    assert.deepEqual([out.myConsent, removed, await x.endedBy(competing)], [false, "removed", p.link]);
    await left(p, p.guest, "a member removed");

    // A member approves a second review of the same outing. The guest made the stop, so it can be theirs.
    for (const approvalFirst of [false, true]) {
      const q = await x.fresh();
      await w.root.all("UPDATE public.trip_plan_items SET creator_id=$2 WHERE id=$1", [q.item, q.guest]);
      await q.approve();
      const second = await x.review({ item: q.item, booker: q.guest, people: q.people }, q.outing);
      const leave = (s: Session) => q.revoke(q.guest, s), approve = (s: Session) => x.trip(second, q.booker, "consent", { checkpoint: 1 }, s);
      const got = await x.inOrder(await outingHeld(q), approvalFirst ? approve : leave, approvalFirst ? leave : approve);
      assert.equal(got[approvalFirst ? 1 : 0].myConsent, false);
      if (approvalFirst) assert.equal(got[0].myConsent, true); else assert.deepEqual(got[1], NOT_FOUND, "the second review ended with the withdrawal");
      assert.equal(await x.endedBy(second), q.link);
      assert.deepEqual(await x.trip(second, q.guest, "submit"), NOT_FOUND);
      await left(q, q.guest, "a second review");
    }
  });

  it("an ended review sends nothing, also when its submission was already waiting", async () => {
    const p = await (await x.fresh()).approve(), rival = await p.stop.rival(), other = await x.review(p, rival.outing);
    // The booker submits the other review and waits for the calendars. The guest withdraws and the hold runs out meanwhile.
    const calendar = await w.hold("SELECT pg_advisory_xact_lock(hashtextextended($1::text,4059))", [p.booker]), by = await w.session();
    const waiting = x.trip(other, p.booker, "submit", {}, by);
    waiting.catch(() => {});
    await w.waitingOnLock(by.pid);
    const quick = await w.session();
    await quick.all("SET lock_timeout='3s'");
    assert.equal((await p.revoke(p.guest, quick)).myConsent, false, "the withdrawal does not wait for that submission");
    await p.lapse();
    await calendar.release();
    assert.deepEqual(await waiting, NOT_FOUND);
    assert.equal(await w.root.one("SELECT count(*)::int FROM public.roam_parties WHERE outing_id=$1", [rival.outing]), 0);

    // A coordinator's permission for it is refused as well.
    const q = await (await x.fresh()).approve(), given = await x.review(q, (await q.stop.rival()).outing);
    assert.equal((await q.stop.enqueue(given)).state, "queued");
    await q.revoke(q.guest); await q.lapse();
    assert.notEqual(await (await r.worker(q.stop)).run(), "submitted");
    assert.equal(await q.stop.request(given), null);
  });

  it("a block with the owner of a shared moment ends an unused permission for good, like one with the host", async () => {
    for (const [from, to, ends] of [["owner", "guest", true], ["guest", "owner", true], ["owner", "booker", true], ["host", "guest", true], ["owner", "host", false], ["outsider", "guest", false]] as const) {
      const { s, link, people } = await x.inMoment(), what = `the ${from} blocks the ${to}`;
      await x.block(people[from], people[to]); await x.unblock(people[from], people[to]);
      assert.equal(await (await r.worker(s)).run(), ends ? "needs_review" : "submitted", what);
      assert.deepEqual([(await s.request(link)) === null, (await s.durable(link)).delegations], [ends, ends ? 0 : 1], what);
    }
  });

  it("an upcoming card from 4388 gives a pending request, and it can be withdrawn in sight and out of sight", async () => {
    for (const blocked of [false, true]) for (const approved of [false, true]) {
      const p = await x.fresh(), who = p.outsider, key = randomUUID();
      const cards = (await r.service.one<Json>("SELECT public.roam_upcoming_panel($1,'Lisbon',1,$2) v", [who, p.place])).cards as Json[];
      assert.deepEqual(cards.map((c) => [c.id, c.upcoming]), [[p.outing, true]]);
      assert.equal((await x.admit(p.outing, who, { action: "request", checkpoint: 1, party: 1, card: cards[0]!.card }, key)).outcome, "pending");
      if (approved) assert.equal((await x.admit(p.outing, p.host, { action: "approve", checkpoint: 1, bookerId: who, requestId: key, party: 1 })).outcome, "approved");
      if (blocked) await x.block(p.host, who);
      assert.equal((await x.admit(p.outing, who, { action: "withdraw", requestId: key })).outcome, "withdrawn", `blocked: ${blocked}`);
      assert.deepEqual(await w.root.all("SELECT state FROM public.roam_parties WHERE outing_id=$1 AND booker_id=$2", [p.outing, who]), [{ state: "withdrawn" }]);
      assert.equal(await w.root.one("SELECT public.roam_seats_used($1,clock_timestamp())::int", [p.outing]), 0);
    }
  });

  it("the list of hidden outings is complete, says nothing more, and is the person's own", async () => {
    const mine = async (who: string) => (await r.service.one<Json>("SELECT public.roam_my_withdrawals($1) v", [who])).items as Json[];
    const item = (p: { link: string; outing: string }, kind: string, checkpoint: number, c: Json) => ({ kind, id: p.link, outing: p.outing, checkpoint, startsAt: c.startsAt });
    type P = Awaited<ReturnType<Roam["fresh"]>>;
    const ways: Array<[string, (p: P) => Promise<unknown>]> = [
      ["a block in the party", (p) => x.block(p.guest, p.booker)], ["a block by the host", (p) => x.block(p.host, p.booker)], ["a hidden post", x.hidePost], ["a suspended host", x.suspendHost],
      ["a removed stop", (p) => w.root.all("UPDATE public.trip_plan_items SET removed_at=clock_timestamp() WHERE id=$1", [p.item])],
      ["a deleted stop", (p) => w.root.all("DELETE FROM public.trip_plan_items WHERE id=$1", [p.item])],
    ];
    const other = await (await x.fresh()).approve();
    await x.hidePost(other);
    for (const [what, apply] of ways) {
      const p = await (await x.fresh()).approve();
      for (const who of p.people) assert.deepEqual(await mine(who), [], "what the ordinary screens show is not repeated");
      await apply(p);
      const [g, b] = [await mine(p.guest), await mine(p.booker)];
      assert.deepEqual(g, [item(p, "consent", 1, g[0] ?? {})], what);
      assert.deepEqual(b, [item(p, "request", 1, b[0] ?? {})], what);
      const starts = await w.root.one<Date>("SELECT starts_at FROM public.roam_occurrences WHERE id=$1", [p.outing]);
      for (const i of [...g, ...b]) assert.equal(new Date(i.startsAt).getTime(), starts.getTime(), what);
      for (const who of [p.host, p.outsider]) assert.deepEqual(await mine(who), [], what);
      // Each item is something its owner can end, and then it is gone.
      assert.equal((await p.revoke(p.guest)).revoked, true, what);
      assert.deepEqual(await mine(p.guest), [], what);
      assert.equal((await p.withdraw()).outcome, "withdrawn", what);
      assert.deepEqual(await mine(p.booker), [], what);
    }

    // Removed from the trip: the approval was cleared for them, and they are still counted until they leave.
    const removed = await (await x.fresh()).approve(), rival = await removed.stop.rival();
    await w.root.all("UPDATE public.trip_members SET status='removed' WHERE trip_id=$1 AND user_id=$2", [removed.trip, removed.guest]);
    assert.equal(await x.busy(removed.guest, rival.outing), true);
    assert.deepEqual((await mine(removed.guest)).map((i) => [i.kind, i.id]), [["consent", removed.link]]);
    assert.equal((await removed.revoke(removed.guest)).revoked, true);
    assert.deepEqual([await mine(removed.guest), await x.busy(removed.guest, rival.outing)], [[], false]);

    // The meeting moved and the booker approved the new one, which cleared the guest's approval of the old one.
    const moved = await (await x.fresh()).approve();
    await moved.move();
    assert.equal((await moved.consent(moved.booker, 2)).consentCount, 1);
    assert.equal((await moved.act(moved.guest, "read")).stillCounted, true, "the ordinary screen can say so");
    await x.hidePost(moved);
    assert.deepEqual((await mine(moved.guest)).map((i) => [i.kind, i.id, i.checkpoint]), [["consent", moved.link, 2]]);
    assert.equal((await moved.revoke(moved.guest)).revoked, true);
    assert.deepEqual(await mine(moved.guest), []);

    // A review nobody sent, and a request made without a trip.
    const unsent = await x.fresh(), alone = await x.ask(unsent.outing, unsent.outsider);
    await x.hidePost(unsent);
    for (const who of unsent.people) assert.deepEqual((await mine(who)).map((i) => [i.kind, i.id]), [["consent", unsent.link]]);
    assert.deepEqual((await mine(unsent.outsider)).map((i) => [i.kind, i.id]), [["request", alone.key]]);
    for (const role of ["anon", "authenticated"]) assert.equal(await w.root.one("SELECT has_function_privilege($1,'public.roam_my_withdrawals(uuid)','EXECUTE')", [role]), false, role);
  });

  it("clearing a lapsed hold keeps newer plans, and leaving a live party still ends the alternatives", async () => {
    const second = async (p: Awaited<ReturnType<Roam["fresh"]>>) => {
      const link = await x.review(p, (await p.stop.rival()).outing);
      return { link, retired: () => w.root.one("SELECT retired_by_request FROM public.roam_trip_links WHERE id=$1", [link]) };
    };
    const p = await (await x.fresh()).approve();
    await p.revoke(p.guest); await p.lapse();
    const newer = await second(p);
    assert.equal((await p.withdraw()).outcome, "withdrawn", "the old request can be cleared");
    assert.equal(await newer.retired(), null);
    assert.equal((await x.trip(newer.link, p.booker, "submit")).receipt?.outcome, "pending", "the newer plan goes ahead");

    // The same when somebody else closes it: the host ends the old outing.
    const ended = await (await x.fresh()).approve();
    await ended.revoke(ended.guest); await ended.lapse();
    const kept = await second(ended);
    assert.equal((await ended.command(ended.host, { action: "end", checkpoint: 1 })).outcome, "ended");
    assert.equal((await ended.facts()).state, "closed");
    assert.equal(await kept.retired(), null, "the host ends the old outing");
    assert.equal((await x.trip(kept.link, ended.booker, "submit")).receipt?.outcome, "pending");

    // What the withdrawal itself ended is stored on those reviews when the old request closes, also after the hold has lapsed.
    for (const lapsed of [true, false]) {
      const q = await (await x.fresh()).approve(), older = await second(q);
      await q.revoke(q.guest);
      assert.equal(await older.retired(), null, "only recorded: a withdrawal does not wait for another review");
      if (lapsed) await q.lapse();
      assert.equal((await q.withdraw()).outcome, "withdrawn");
      assert.equal(await older.retired(), q.link, `lapsed: ${lapsed}`);
    }

    const states: Array<[string, (q: typeof p) => Promise<unknown>]> = [["approved", async () => {}], ["inside its hold", (q) => q.revoke(q.guest)]];
    for (const [what, reach] of states) {
      const q = await (await x.fresh()).approve(), alternative = await second(q);
      await reach(q);
      assert.equal((await q.withdraw()).outcome, "withdrawn", what);
      assert.equal(await alternative.retired(), q.link, what);
    }
  });

  it("reviews approved before a withdrawal end with it, and reviews made during the hold outlive it", async () => {
    const stored = (link: string) => w.root.one("SELECT retired_by_request FROM public.roam_trip_links WHERE id=$1", [link]);
    const links = async (p: P) => (await r.service.one<Json>("SELECT public.roam_trip_panel($1,$2) v", [p.booker, p.trip])).links as string[];
    type P = Awaited<ReturnType<Roam["fresh"]>>;
    const ways: Array<[string, (p: P) => Promise<unknown>]> = [
      ["a guest withdraws", (p) => p.revoke(p.guest)], ["the booker takes their approval back", (p) => p.revoke(p.booker)],
      ["a guest withdraws while a move is unanswered", async (p) => { assert.equal((await p.move()).outcome, "moved"); await p.revoke(p.guest); }],
    ];
    for (const [what, leave] of ways) {
      const p = await (await x.fresh()).approve(), before = await x.review(p, (await p.stop.rival()).outing);
      assert.deepEqual([await x.endedBy(before), (await links(p)).includes(before)], [null, true], what);
      await leave(p);
      assert.deepEqual([await x.endedBy(before), (await links(p)).includes(before)], [p.link, false], `${what}: over at once, also on the trip`);
      for (const who of p.people) assert.ok(!((await r.service.one<Json>("SELECT public.roam_my_withdrawals($1) v", [who])).items as Json[]).some((i) => i.id === before), `${what}: nothing left to withdraw`);
      await p.lapse();
      assert.deepEqual(await x.trip(before, p.booker, "submit"), NOT_FOUND, `${what}: the places ran out and the old approval books nothing`);
      assert.equal(await stored(before), p.link, what);
      for (const op of ["read", "consent", "revoke"]) assert.deepEqual(await x.trip(before, p.guest, op, { checkpoint: 1 }), NOT_FOUND, `${what}: ${op}`);
      assert.equal(await w.root.one("SELECT count(*)::int FROM public.roam_review_endings WHERE review=$1", [before]), 0, "the record is gone once the review says so itself");
    }
    const p = await (await x.fresh(3)).approve(), elsewhere = (await p.stop.rival()).outing, early = await x.review(p, elsewhere);
    await p.revoke(p.guest);
    // The same outing again for the same stop: the ended review does not stand in the way of the new one.
    const during = await x.review(p, elsewhere);
    assert.equal(await stored(early), p.link);
    await p.revoke(p.people[2]!);
    assert.equal(await x.endedBy(during), null, "a second withdrawal in the same hold");
    await p.lapse();
    assert.equal((await x.trip(during, p.booker, "submit")).receipt?.outcome, "pending");
  });

  it("a withdrawal ends only reviews in the same hours that somebody who stayed is part of", async () => {
    const p = await x.fresh(), [same, later, alone] = [(await p.stop.rival()).outing, (await p.stop.rival()).outing, (await p.stop.rival()).outing];
    await w.root.all("UPDATE public.trip_plan_items SET creator_id=$2 WHERE id=$1", [p.item, p.guest]);
    await w.root.all("UPDATE public.roam_occurrences SET starts_at=(SELECT ends_at FROM public.roam_occurrences WHERE id=$2),ends_at=ends_at+interval '20 minutes' WHERE id=$1", [later, p.outing]);
    await p.approve();
    const ends = await x.review(p, same), next = await x.review(p, later), own = await x.review({ item: p.item, booker: p.guest, people: [p.guest] }, alone);
    await p.revoke(p.guest);
    const now = async () => [await x.endedBy(ends), await x.endedBy(next), await x.endedBy(own)];
    assert.deepEqual(await now(), [p.link, null, null]);
    await p.consent(p.guest); await p.revoke(p.guest);
    assert.deepEqual(await now(), [p.link, null, null], "and leaves one record however often it happens");
  });

  it("a freed guest's own new review outlives the old party, and a guest who stayed is still tied to it", async () => {
    for (const left of [true, false]) {
      const p = await x.fresh(), elsewhere = (await p.stop.rival()).outing, what = left ? "withdrew" : "stayed";
      // The guest made the stop, so they can review an outing for it without the booker.
      await w.root.all("UPDATE public.trip_plan_items SET creator_id=$2 WHERE id=$1", [p.item, p.guest]);
      await p.approve();
      if (left) await p.revoke(p.guest);
      const own = await x.review({ item: p.item, booker: p.guest, people: [p.guest] }, elsewhere);
      assert.equal((await p.withdraw()).outcome, "withdrawn", what);
      assert.equal(await w.root.one("SELECT retired_by_request FROM public.roam_trip_links WHERE id=$1", [own]), left ? null : p.link, what);
      const sent = await x.trip(own, p.guest, "submit");
      if (left) assert.equal(sent.receipt?.outcome, "pending", what);
      else assert.deepEqual(sent, NOT_FOUND, what);
    }
  });

  it("a booker can clear any confirmation that ran out, and only once", async () => {
    type P = Awaited<ReturnType<Roam["fresh"]>>;
    const ways: Array<[string, number, (p: P) => Promise<unknown>]> = [
      ["a hold", 1, (p) => p.revoke(p.guest)],
      ["an unanswered move", 1, async (p) => assert.equal((await p.move()).outcome, "moved")],
      ["a hold, then a move", 1, async (p) => { await p.revoke(p.guest); assert.equal((await p.move()).outcome, "moved"); }],
    ];
    for (const [what, checkpoint, reach] of ways) {
      const p = await (await x.fresh()).approve();
      await reach(p); await p.lapse();
      const before = await p.facts();
      assert.deepEqual([before.state, before.checkpoint, before.seats], ["reconfirm", checkpoint, 0], what);
      assert.equal((await p.withdraw()).outcome, "withdrawn", what);
      assert.equal((await p.facts()).state, "withdrawn", what);
      assert.equal((await p.withdraw()).outcome, "no_active_request", what);
    }
    const old = await (await x.fresh()).submit();
    await old.lapse();
    assert.equal((await old.withdraw()).outcome, "no_active_request", "a request nobody answered has simply expired");
  });

  // The route answers exactly this refusal with review_selection_again (roamMyWithdrawalsRoute.test.ts). Letting the
  // approved group confirm beside the second review needs a change to these owners; this case changes with it.
  it("after a host move, a second review at the new meeting refuses the first one's place and leaves its party as it was", async () => {
    const p = await (await x.fresh()).approve(), second = randomUUID();
    assert.equal((await p.move()).outcome, "moved");
    const before = await p.facts();
    assert.equal((await x.trip(second, p.booker, "propose", { stop: p.item, version: 0, outing: p.outing, checkpoint: 2, people: p.people })).id, second);
    for (const who of p.people) await assert.rejects(p.consent(who, 2), (e: { code?: string; message?: string }) =>
      e.code === "23505" && String(e.message).includes('"roam_current_trip_review"'));
    assert.deepEqual(await p.facts(), before);
    assert.equal((await p.act(p.booker, "read")).reviewedCheckpoint, 1);
  });
});

/** Every function, trigger, index, table and policy in public, with who may use it. */
const CATALOG = `SELECT jsonb_object_agg(k,d) FROM (
  SELECT 'function '||p.oid::regprocedure k,md5(pg_get_functiondef(p.oid)||pg_get_userbyid(p.proowner)||coalesce(p.proacl::text,'')) d
    FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.prokind IN ('f','p')
  UNION ALL SELECT 'trigger '||t.tgrelid::regclass||' '||t.tgname,pg_get_triggerdef(t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
    WHERE c.relnamespace='public'::regnamespace AND NOT t.tgisinternal
  UNION ALL SELECT 'relation '||c.oid::regclass,c.relkind::text||c.relrowsecurity||coalesce(c.relacl::text,'')||coalesce(CASE WHEN c.relkind='i' THEN pg_get_indexdef(c.oid) END,'')
    FROM pg_class c WHERE c.relnamespace='public'::regnamespace) x(k,d)`;
/** The fifteen owners the change edits. The city ranking and the card consumer are 4388's. */
const EDITED = ["roam_trip_action", "roam_admission_command", "roam_command_access", "roam_coordinate", "roam_resolve_interruption", "roam_host_invites", "roam_party_view",
  "roam_party_conflict", "roam_transition_guard", "roam_recovery_candidates", "roam_retire_competing_reviews", "roam_calendar", "roam_trip_scope", "trail_mixed_native", "trail_retire_unsubmitted"].sort();

describe("installing and removing the Roam withdrawal hold", { skip: !HAVE_DB }, () => {
  let w: World;
  afterEach(async () => { await w?.close(); });
  const catalog = () => w.root.one<Record<string, string>>(CATALOG);
  const changes = (a: Record<string, string>, b: Record<string, string>) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).sort();
  const refused = async (sql: string, why: RegExp) => { await assert.rejects(w.script(sql), why); await w.root.all("ROLLBACK"); };

  /** Somebody changed one of these owners since. Neither file may overwrite that. The failed script takes the change back too. */
  async function refusedAfterDrift(sql: string, why: (owner: string) => RegExp) {
    for (const owner of EDITED) await refused(`BEGIN; DO $drift$ BEGIN EXECUTE regexp_replace(
      (SELECT pg_get_functiondef(oid) FROM pg_proc WHERE proname='${owner}' AND pronamespace='public'::regnamespace),
      '[$]function[$]\\s*$', E'\\n-- changed since\\n$function$'); END $drift$; ${sql}`, why(owner));
  }

  /** The standalone Roam installation, built from the reviewed files: no 4334 and no 4348. */
  async function standalone() {
    await pause(w);
    const undo = (n: number) => reviewed(ROLLBACKS, new RegExp(`-${n}-.*rollback\\.sql$`)), again = (n: number) => reviewed(MIGRATIONS, new RegExp(`^${n}_`));
    await w.script(noticesOff()); // 4441 is on 4440, which counts on 4343
    for (const n of [4440, 4432, 4369, 4363, 4348, 4343, 4334]) await w.script(undo(n)); // 4434 went before 4391. 4363 asks for the receipt of 4432, if there is one
    for (const n of [4343, 4363, 4369, 4440, 4441]) await w.script(again(n));
    assert.equal(await w.root.one("SELECT position('R4334' IN prosrc) FROM pg_proc WHERE proname='roam_trip_action'"), 0);
  }

  for (const combined of [true, false]) it(`installs, rolls back and installs again on the ${combined ? "combined" : "standalone"} owners`, async () => {
    w = await worldWith("hold_files", false);
    if (!combined) await standalone();
    const r = await roamWorld(w), x = roam(w, r), original = await catalog();
    await refusedAfterDrift(INSTALL, (owner) => new RegExp(`Unexpected installed definition for public\\.${owner}\\(`));
    assert.deepEqual(changes(original, await catalog()), [], "a refused installation changes nothing");
    await w.script(INSTALL);
    const installed = await catalog(), changed = changes(original, installed);
    const edited = changed.filter((k) => k in original && k.startsWith("function ")).map((k) => /^function (?:public\.)?(\w+)/.exec(k)![1]);
    assert.deepEqual(edited.sort(), EDITED);
    assert.deepEqual(changed.filter((k) => k in original && !k.startsWith("function ")), ["trigger roam_parties roam_retire_alternates"]);
    assert.ok(Object.keys(original).every((k) => k in installed), "nothing was removed");
    for (const role of ["anon", "authenticated", "service_role"]) for (const table of ["roam_consent_withdrawals", "roam_block_endings", "roam_review_endings"])
      assert.equal(await w.root.one("SELECT has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')", [role, `public.${table}`]), false, `${role} ${table}`);
    await refused(INSTALL, /Unexpected installed definition/);

    const p = await (await x.fresh()).approve();
    await refused(ROLLBACK, /Pause the Roam owner before rollback/);
    await p.revoke(p.guest);
    assert.equal((await p.facts()).state, "reconfirm");
    await pause(w);
    await refused(ROLLBACK, /A withdrawal hold is still running/);
    assert.deepEqual(changes(installed, await catalog()), [], "a refused rollback changes nothing");

    await p.lapse();
    await refusedAfterDrift(ROLLBACK, (owner) => new RegExp(`Could not restore public\\.${owner}\\(`));
    assert.deepEqual(changes(installed, await catalog()), []);
    const ledger = () => w.root.one<number>("SELECT count(*)::int FROM public.schema_migration_ledger WHERE filename='4391_roam_withdrawal_hold.sql'");
    const recorded = await w.root.one<number>("SELECT count(*)::int FROM public.schema_migration_ledger");
    await w.root.all("INSERT INTO public.schema_migration_ledger(filename,checksum,applied_by) VALUES ('4391_roam_withdrawal_hold.sql','test','manual')");
    await w.script(ROLLBACK);
    assert.deepEqual([await ledger(), await w.root.one("SELECT count(*)::int FROM public.schema_migration_ledger")], [0, recorded], "only its own ledger row");
    assert.deepEqual(changes(original, await catalog()), [], "every definition, trigger, index and grant is back");
    const stored = await p.facts();
    assert.deepEqual([stored.state, stored.seats], ["reconfirm", 0]);

    // The state a hold uses must be unused when it is installed. The lapsed row from before is harmless.
    const until = "UPDATE public.roam_parties SET deadline=clock_timestamp()+make_interval(mins=>$2) WHERE outing_id=$1";
    await w.root.all(until, [p.outing, 5]);
    await refused(INSTALL, /A party already has the state reserved/);
    await w.root.all(until, [p.outing, -5]);
    await w.script(INSTALL);
    assert.deepEqual(changes(installed, await catalog()), []);
    assert.deepEqual([(await p.facts()).state, (await p.facts()).seats], ["reconfirm", 0]);
    await pause(w, false);
    const q = await (await x.fresh()).approve();
    await q.revoke(q.guest);
    assert.deepEqual([(await q.facts()).state, (await q.facts()).seats], ["reconfirm", 2]);

    // A database that keeps no ledger can be rolled back too.
    await q.lapse(); await pause(w);
    await w.root.all("ALTER TABLE public.schema_migration_ledger RENAME TO ledger_elsewhere");
    await w.script(ROLLBACK);
    assert.equal(await w.root.one("SELECT to_regprocedure('public.roam_my_withdrawals(uuid)') IS NULL"), true);
  });

  it("a permission a block ended stays ended when the change is removed before a coordinator looks", async () => {
    w = await worldWith("hold_endings", true);
    // First, because this rollback closes every queued job.
    await pause(w); await w.script(rollback(4434)); await pause(w, false);
    const r = await roamWorld(w), x = roam(w, r);
    const facts = async (s: Awaited<ReturnType<RoamWorld["stop"]>>) => ({ durable: await s.durable(), link: await w.root.all("SELECT * FROM public.roam_trip_links WHERE id=$1", [s.link]) });
    const reserved = async () => {
      const s = await r.stop();
      await r.service.one("SELECT public.roam_core_claim($1,$2) v", [s.principal, randomUUID()]);
      const args = JSON.stringify({ operation: s.operation, review: (await s.durable()).jobs[0]!.review });
      assert.equal((await r.service.one<Json>("SELECT public.roam_coordinate($1,$2,'reserve',$3) v", [s.principal, s.link, args])).state, "reserved");
      return s;
    };
    const queued = await r.stop(), begun = await reserved(), sent = await r.stop(), free = await r.stop(), helped = await r.stop();
    const scope = (s: { booker: string; link: string }) => r.service.one<string>("SELECT public.roam_coordinate($1,$2,'proposal','{}')->>'scope'", [s.booker, s.link]);
    const seen = new Map([[queued.link, await scope(queued)], [begun.link, await scope(begun)]]);
    // This one's request is made while its block is still on its way, so the record of the block is left over.
    const blocker = await w.session("owner");
    await blocker.all("BEGIN");
    await x.block(sent.guest, sent.booker, blocker);
    assert.equal(await (await r.worker(sent)).run(), "submitted");
    await blocker.all("COMMIT");
    for (const s of [queued, begun]) await x.block(s.guest, s.booker);
    await x.block(helped.guest, helped.principal); await x.unblock(helped.guest, helped.principal);
    for (const s of [queued, begun, sent]) await x.unblock(s.guest, s.booker);
    assert.deepEqual((await w.root.all<Json>("SELECT link FROM public.roam_block_endings")).map((e) => e.link).sort(), [queued.link, begun.link, sent.link, helped.link].sort(), "nobody has looked yet");
    const before = [await facts(sent), await facts(free)];
    // The same for a review that a withdrawal ended and nobody has opened since.
    const left = await (await x.fresh()).approve(), older = await x.review(left, (await left.stop.rival()).outing);
    await left.revoke(left.guest); await left.lapse();
    const stored = () => w.root.one("SELECT retired_by_request FROM public.roam_trip_links WHERE id=$1", [older]);
    assert.equal(await stored(), null);

    await pause(w);
    for (const sql of rollbackAbove(4391)) await w.script(sql);
    await w.script(ROLLBACK);
    await pause(w, false);
    assert.equal(await w.root.one("SELECT to_regclass('public.roam_block_endings') IS NULL AND to_regclass('public.roam_review_endings') IS NULL"), true);
    assert.equal(await stored(), left.link);
    assert.deepEqual([await facts(sent), await facts(free)], before, "a request already made and a permission nobody blocked are left alone");
    for (const [s, closed] of [[queued, "needs_review"], [begun, "fenced"]] as const) {
      assert.equal((await s.durable()).delegations, 0, closed);
      await s.leaseDue();
      assert.equal(await (await r.worker(s)).run(), closed);
      assert.equal(await s.request(), null, closed);
      assert.deepEqual(await r.service.one("SELECT public.roam_core_enqueue($1,$2,$3) v", [s.booker, s.link, JSON.stringify({ checkpoint: 1, scope: seen.get(s.link) })]),
        { error: "party_review_required" }, "a delegation that was still on its way");
      assert.deepEqual(await x.trip(s.link, s.booker, "submit"), { error: "party_review_required" }, "the approvals are over too");
      for (const who of s.people) assert.equal((await x.trip(s.link, who, "consent", { checkpoint: 1 })).myConsent, true);
      assert.equal((await s.enqueue()).state, "queued", "the party can approve and the booker can delegate again");
    }
    assert.deepEqual([(await helped.durable()).delegations, (await helped.durable()).consented.length], [0, 2], "a block with the coordinator ended only that permission");
    assert.equal(await (await r.worker(free)).run(), "submitted");
  });

  it("a request made by hand before the installation: admitted people keep their places, the others are free", async () => {
    w = await worldWith("hold_by_hand", false);
    const r = await roamWorld(w), x = roam(w, r);
    const made = async (admitted: boolean, size = 2) => {
      const p = await x.fresh();
      assert.equal((await x.byHand(p, p.booker, size)).outcome, "pending");
      if (admitted) assert.equal((await x.answer(p.outing, p.booker, p.link, size)).outcome, "approved", "the owner allowed this until now");
      return { ...p, other: (await p.stop.rival()).outing };
    };
    const seated = await made(true), left = await made(true), moved = await made(true), small = await made(true, 1), waiting = await made(false), never = await made(false), sent = await (await x.fresh()).approve();
    await left.revoke(left.guest); await never.revoke(never.guest);
    assert.equal((await moved.move()).outcome, "moved");
    const receipt = (p: { link: string }) => w.root.one<Json | null>("SELECT receipt FROM public.roam_trip_links WHERE id=$1", [p.link]);
    for (const p of [seated, left, moved, small, waiting, never]) assert.deepEqual([await receipt(p), await x.busy(p.guest, p.other)], [null, true], "every guest is tied before");
    const before = await receipt(sent);

    await w.script(INSTALL);
    for (const p of [seated, left, moved]) {
      const now = await receipt(p);
      assert.deepEqual([now?.outcome, now?.requestId], ["pending", p.link]);
      assert.equal(await w.root.one("SELECT public.roam_request_recorded($1,$2)", [p.link, JSON.stringify(now)]), true, "the request the owner recorded");
    }
    for (const p of [small, waiting, never]) assert.deepEqual([await receipt(p), await x.busy(p.guest, p.other)], [null, false]);
    assert.deepEqual(await receipt(sent), before);
    // Seated: still two places, still tied, still able to check in.
    assert.deepEqual([(await seated.facts()).state, (await seated.facts()).seats, (await seated.facts()).calendars, await x.busy(seated.guest, seated.other)], ["approved", 2, 2, true]);
    assert.equal((await x.ask(seated.other, seated.guest)).outcome, "other_commitment");
    await seated.start();
    assert.equal((await seated.command(seated.booker, { action: "checkin", checkpoint: 1, requestId: seated.link })).outcome, "checked_in");
    // Withdrawn before: free, and the places are on hold like any other.
    assert.deepEqual([(await left.facts()).state, (await left.facts()).seats, await x.busy(left.guest, left.other)], ["reconfirm", 2, false]);
    assert.equal(await x.busy(moved.guest, moved.other), true, "a move that is not answered yet");
    for (const who of moved.people) await moved.consent(who, 2);
    assert.equal((await moved.command(moved.booker, { action: "accept_move", checkpoint: 2, requestId: moved.link })).outcome, "approved");
    for (const p of [waiting, never]) assert.deepEqual(await x.answer(p.outing, p.booker, p.link, 2), { error: "party_review_required" });
    assert.deepEqual((await w.root.all<Json>("SELECT link FROM public.roam_consent_withdrawals")).map((e) => e.link), [left.link], "nobody who was never counted is said to have withdrawn");
  });

  it("parties already affected are put right at installation, and no others", async () => {
    w = await worldWith("hold_earlier", false);
    const r = await roamWorld(w), x = roam(w, r);
    const row = (p: { link: string }) => w.root.all(`SELECT l.*,to_jsonb(p) party FROM public.roam_trip_links l JOIN public.roam_parties p ON p.request_id=l.id WHERE l.id=$1`, [p.link]);
    const withdrew = await (await x.fresh()).approve(), removed = await (await x.fresh()).approve(), moving = await (await x.fresh()).approve();
    const pending = await (await x.fresh()).submit(), whole = await (await x.fresh()).approve();
    const hours = { withdrew: (await withdrew.stop.rival()).outing, removed: (await removed.stop.rival()).outing, pending: (await pending.stop.rival()).outing };
    await withdrew.revoke(withdrew.guest); await pending.revoke(pending.guest);
    await w.root.all("UPDATE public.trip_members SET status='removed' WHERE trip_id=$1 AND user_id=$2", [removed.trip, removed.guest]);
    assert.equal((await moving.move()).outcome, "moved");
    assert.equal((await moving.consent(moving.booker, 2)).consentCount, 1);
    const delegated = await r.stop(), free = await r.stop(), helped = await r.stop();
    await x.block(delegated.guest, delegated.booker); await x.block(helped.guest, helped.principal);
    const moment = await x.inMoment(), apart = await x.inMoment();
    await x.block(moment.people.owner, moment.people.guest);
    await x.block(apart.people.owner, apart.people.host); // no member is kept out
    assert.deepEqual([(await withdrew.facts()).state, (await withdrew.facts()).seats, (await delegated.durable()).delegations], ["approved", 2, 1], "as it is today");
    assert.equal(await x.busy(withdrew.guest, hours.withdrew), true);
    const untouched = async () => [await row(removed), await row(moving), await row(whole)], before = await untouched();

    await w.script(INSTALL);
    const f = await withdrew.facts();
    assert.deepEqual([f.state, f.seats], ["reconfirm", 2]);
    const length = 1000 * await w.root.one<number>("SELECT public.roam_withdrawal_hold_seconds()");
    assert.ok(f.deadline > Date.now() && f.deadline <= Date.now() + length, "the hold starts now");
    assert.equal(await x.busy(withdrew.guest, hours.withdrew), false);
    assert.deepEqual((await x.notices(withdrew.link)).map((n) => n.user_id).sort(), [withdrew.booker, withdrew.host].sort());
    assert.deepEqual([(await pending.facts()).state, await x.busy(pending.guest, hours.pending)], ["pending", false]);

    assert.deepEqual(await untouched(), before);
    assert.equal(await x.busy(removed.guest, hours.removed), true);
    assert.equal(await w.root.one("SELECT count(*)::int FROM public.notifications WHERE event_type='roam.party_places_held'"), 2, "nobody else is told anything");

    await x.unblock(delegated.guest, delegated.booker);
    assert.equal(await (await r.worker(delegated)).run(), "needs_review");
    assert.equal(await delegated.request(), null, "the permission from before the block is not used");
    assert.deepEqual([(await delegated.durable()).consented, (await free.durable()).consented.length], [[], 2], "nor are the approvals");
    assert.deepEqual(await x.trip(delegated.link, delegated.booker, "submit"), { error: "party_review_required" });
    await x.unblock(helped.guest, helped.principal);
    assert.equal(await (await r.worker(helped)).run(), "needs_review");
    assert.deepEqual([await helped.request(), (await helped.durable()).consented.length], [null, 2], "a block with the coordinator ended only that permission");
    assert.equal(await (await r.worker(free)).run(), "submitted", "a permission nobody blocked still works");
    await x.unblock(moment.people.owner, moment.people.guest);
    assert.equal(await (await r.worker(moment.s)).run(), "needs_review");
    assert.equal(await moment.s.request(moment.link), null, "the moment's owner had blocked the guest");
    assert.equal(await (await r.worker(apart.s)).run(), "submitted", "the host and the owner have a block, the members have none");
  });
});

// CB154 runs only on a separate copy. The pinned release and 4391 rollback
// suites above must still see the original owner.
describe("Roam hidden review replacement (CB154, rehearsal only)", { skip: !HAVE_DB }, () => {
  const draft = (kind: string) => readFileSync(new URL(
    "../../../../../docs/qualification/rc-notification-cutover/roam-hidden-review-" + kind + ".sql", import.meta.url), "utf8");
  let w: World, x: ReturnType<typeof roam>, original: string;
  const definition = () => w.root.one<string>("SELECT pg_get_functiondef('public.roam_trip_action(uuid,uuid,text,jsonb)'::regprocedure)");
  before(async () => {
    w = await worldWith("hidden_review", true);
    x = roam(w, await roamWorld(w));
    original = await definition();
    await w.script(draft("draft"));
  });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { await w?.close(); });

  type Review = Awaited<ReturnType<typeof x.fresh>>;
  const propose = (p: Review, id: string, people: string[] = [p.booker, p.guest]) =>
    x.trip(id, p.booker, "propose", { stop: p.item, version: 0, outing: p.outing, checkpoint: 1, people });
  const retired = (p: Review) => w.root.one("SELECT retired_by_request FROM public.roam_trip_links WHERE id=$1", [p.link]);

  for (const reason of ["left", "removed", "blocked"]) {
    it("permits a fresh party without carrying consent after a member is " + reason, async () => {
      const p = await x.fresh(3), id = randomUUID(), third = p.people[2]!;
      assert.equal((await p.stop.enqueue(p.link)).state, "queued");
      assert.equal((await propose(p, id)).error, "not_found", "a live review still holds its place");
      if (reason === "blocked") await x.block(third, p.guest);
      else await w.root.all(reason === "left"
        ? "DELETE FROM public.trip_members WHERE trip_id=$1 AND user_id=$2"
        : "UPDATE public.trip_members SET status='removed' WHERE trip_id=$1 AND user_id=$2", [p.trip, third]);
      assert.equal((await propose(p, randomUUID(), p.people)).error, "not_found");
      assert.equal(await retired(p), null);
      const fresh = await propose(p, id);
      assert.deepEqual([fresh.id, fresh.consentCount, fresh.myConsent, fresh.receipt], [id, 0, false, null]);
      assert.equal(await retired(p), id);
      assert.equal(await w.root.one("SELECT EXISTS(SELECT FROM public.roam_delegations WHERE link=$1)", [p.link]), false);
      assert.equal(await w.root.one("SELECT state FROM public.roam_core_jobs WHERE link=$1", [p.link]), "fenced");
      assert.equal((await propose(p, id)).id, id, "same request replays");
      if (reason === "blocked") await x.unblock(third, p.guest);
      assert.equal((await p.act(p.booker, "read")).error, "not_found", "retirement survives an unblock");
    });
  }

  for (const kind of ["withdrawn", "job", "operation", "mixed"]) {
    it("preserves a hidden review with a " + kind + " record", async () => {
      const p = await x.fresh(3);
      if (kind === "withdrawn") {
        await p.submit();
        assert.equal((await p.withdraw()).outcome, "withdrawn");
      } else {
        const job = await p.stop.enqueue(p.link);
        assert.equal(job.state, "queued");
        if (kind === "job") await w.root.all("UPDATE public.roam_core_jobs SET state='submitted' WHERE link=$1", [p.link]);
        if (kind === "operation") await w.root.all(`INSERT INTO public.roam_coord_operations(principal,operation,link,review,state)
          SELECT principal,operation,link,review,'submitted' FROM public.roam_core_jobs WHERE link=$1`, [p.link]);
        if (kind === "mixed") await w.root.all(`INSERT INTO public.trail_mixed_recoveries(id,trip,request,version,generation,stop,organizer,principal,rab,roam,status)
          VALUES(gen_random_uuid(),$1,gen_random_uuid(),gen_random_uuid(),1,$2,$3,$4,gen_random_uuid(),$5,'pending')`,
          [p.trip, p.item, p.booker, p.stop.principal, job.operation]);
      }
      await x.block(p.people[2]!, p.guest);
      assert.equal((await propose(p, randomUUID())).error, "not_found");
      assert.equal(await retired(p), null);
    });
  }

  it("keeps the old review and delegation intact when a worker has the job locked", async () => {
    const p = await x.fresh(3), id = randomUUID();
    const job = await p.stop.enqueue(p.link);
    assert.equal(job.state, "queued");
    await x.block(p.people[2]!, p.guest);
    const worker = await w.session("owner");
    try {
      await worker.all("BEGIN");
      await worker.all("SET LOCAL lock_timeout='2s'");
      assert.equal(await worker.one("SELECT state FROM public.roam_core_jobs WHERE operation=$1 FOR UPDATE", [job.operation]), "queued");
      assert.equal((await propose(p, id)).error, "review_selection_again", "the booker still has access and can ask again");
      assert.equal(await retired(p), null);
      assert.equal(await w.root.one("SELECT EXISTS(SELECT FROM public.roam_delegations WHERE link=$1)", [p.link]), true);
    } finally {
      await worker.all("ROLLBACK");
      await worker.end();
    }
    assert.equal((await propose(p, id)).id, id);
  });

  it("asks the booker to look again, and changes nothing, while somebody else is reading the outing", async () => {
    const p = await x.fresh(3), id = randomUUID();
    assert.equal((await p.stop.enqueue(p.link)).state, "queued");
    await x.block(p.people[2]!, p.guest);
    const reader = await w.hold("SELECT 1 FROM public.roam_occurrences WHERE id=$1 FOR UPDATE", [p.outing]);
    assert.deepEqual(await propose(p, id), { error: "review_selection_again" });
    assert.equal(await retired(p), null);
    assert.equal(await w.root.one("SELECT EXISTS(SELECT FROM public.roam_delegations WHERE link=$1)", [p.link]), true);
    assert.equal(await w.root.one("SELECT state FROM public.roam_core_jobs WHERE link=$1", [p.link]), "queued");
    await reader.release();
    assert.equal((await propose(p, id)).id, id);
    assert.equal(await retired(p), id);
  });

  it("the same request sent twice at once: the second is asked to look again, then reads the review the first one made", async () => {
    const p = await x.fresh(3), id = randomUUID(), first = await w.session();
    await x.block(p.people[2]!, p.guest);
    const terms = { stop: p.item, version: 0, outing: p.outing, checkpoint: 1, people: [p.booker, p.guest] };
    await first.all("BEGIN");
    assert.equal((await x.trip(id, p.booker, "propose", terms, first)).id, id);
    assert.deepEqual(await propose(p, id), { error: "review_selection_again" });
    await first.all("COMMIT");
    assert.equal((await propose(p, id)).id, id);
    assert.equal(await retired(p), id);
  });

  it("rolls back to the exact previous owner and reproduces the old refusal before reinstall", async () => {
    const p = await x.fresh(3), id = randomUUID();
    await x.block(p.people[2]!, p.guest);
    await w.script(draft("rollback"));
    assert.equal(await definition(), original);
    assert.equal((await propose(p, id)).error, "not_found");
    await w.script(draft("draft"));
    assert.equal((await propose(p, id)).id, id);
  });
});
