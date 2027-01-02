/**
 * What the reconfirmation suites share: an admitted party, the two ways a co-host changes, and the
 * party's durable facts. Built on bookingOwnerRoamWorld, which owns the stop and the worker.
 */
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";

import type { World } from "./bookingOwnerWorld.ts";
import type { RoamWorld, Stop } from "./bookingOwnerRoamWorld.ts";
import { age } from "./bookingDecisionsWorld.ts";

type Json = Record<string, any>;
export type ReconfirmWorld = ReturnType<typeof reconfirmWorld>;

export function reconfirmWorld(w: World, r: RoamWorld) {
  const dispatch = async (s: Stop) => (await r.worker(s)).run();

  /** One call in a session of its own, so two of them really run at once. */
  async function apart<T>(sql: string, args: unknown[]) {
    const c = await w.session();
    try { return await c.one<T>(sql, args); } finally { await c.end(); }
  }
  /** A command on the outing under a key the caller chose, in its own session. */
  const keyed = (s: Stop, actor: string, key: string, body: Json) =>
    apart<Json>("SELECT public.roam_admission_command($1,$2,$3,$4) v", [s.outing, actor, key, JSON.stringify(body)]);

  /** The party's row as stored, as the owner presents it, and the places it counts for. */
  async function facts(s: Stop) {
    const row = (await w.root.all<Json>(`SELECT p.state, p.checkpoint AS party_checkpoint, p.deadline::text AS deadline,
        extract(epoch FROM p.deadline-clock_timestamp())::float8 AS left_seconds, o.checkpoint AS outing_checkpoint, o.reconfirm_seconds,
        public.roam_party_view(p,o,clock_timestamp())->>'state' AS shown, public.roam_seats_used(o.id,clock_timestamp())::int AS seats
      FROM public.roam_parties p JOIN public.roam_occurrences o ON o.id=p.outing_id WHERE p.outing_id=$1 AND p.request_id=$2`, [s.outing, s.link]))[0];
    assert.ok(row, "the link has a party");
    return { state: row.state as string, shown: row.shown as string, partyCheckpoint: row.party_checkpoint as number, outingCheckpoint: row.outing_checkpoint as number,
      deadline: row.deadline as string, left: Number(row.left_seconds), reconfirmSeconds: row.reconfirm_seconds as number, seats: row.seats as number };
  }

  function cohosts(s: Stop) {
    const checkpoint = () => w.root.one<number>("SELECT checkpoint FROM public.roam_occurrences WHERE id=$1", [s.outing]);
    const has = (who: string) => w.root.one<boolean>("SELECT $2=ANY(cohosts) FROM public.roam_occurrences WHERE id=$1", [s.outing, who]);
    return { checkpoint, has,
      /** The host invites by handle and the person accepts: the only way a co-host is added. */
      async add(who: string) {
        const id = await invited(s, who);
        assert.deepEqual(await answer(s, who, await checkpoint(), id), { state: "accepted" });
        assert.equal(await has(who), true);
      },
      async remove(who: string) {
        assert.equal((await s.hostAction("revoke_cohost", { cohostId: who, checkpoint: await checkpoint() })).outcome, "cohost_removed");
        assert.equal(await has(who), false);
      } };
  }
  const invites = new Map<string, string>();
  /** The host's invitation at the outing's current checkpoint, not yet answered. */
  async function invited(s: Stop, who: string) {
    const id = randomUUID();
    const handle = await w.root.one<string>("SELECT handle FROM public.profiles WHERE id=$1", [who]);
    const checkpoint = await w.root.one<number>("SELECT checkpoint FROM public.roam_occurrences WHERE id=$1", [s.outing]);
    const made = await r.service.one<Json>("SELECT public.roam_host_invites($1,$2,$3) v", [s.host, s.outing, JSON.stringify({ id, checkpoint, action: "invite", handle })]);
    assert.equal(made.state, "pending", JSON.stringify(made));
    invites.set(`${s.outing}:${who}`, id);
    return id;
  }
  /** The invited person accepts, in a session of their own. */
  const answer = (s: Stop, who: string, checkpoint: number, id = invites.get(`${s.outing}:${who}`)) =>
    apart<Json>("SELECT public.roam_host_invites($1,$2,$3) v", [who, s.outing, JSON.stringify({ id, checkpoint, action: "accept" })]);

  /** The worker sends the party's one request and the host approves it at the outing's current checkpoint. */
  async function admit(s: Stop) {
    assert.equal(await dispatch(s), "submitted");
    const checkpoint = await cohosts(s).checkpoint();
    assert.equal((await s.hostAction("approve", { bookerId: s.booker, requestId: s.link, party: s.people.length, checkpoint })).outcome, "approved");
  }
  /** An outing that has a co-host before the party is admitted: the party approves it as it now is, and the booker hands it over again. */
  async function withCohost(s: Stop, who: string) {
    await cohosts(s).add(who);
    const checkpoint = await cohosts(s).checkpoint();
    for (const person of s.people) assert.equal((await s.action(person, "consent", { checkpoint })).myConsent, true);
    assert.equal((await s.enqueue()).state, "queued");
    await admit(s);
  }
  const accept = (s: Stop, checkpoint: number) => s.command(s.booker, { action: "accept_move", checkpoint, requestId: s.link });
  /** Everybody approves the outing at this checkpoint and the booker accepts for the party. */
  async function confirmAll(s: Stop, checkpoint: number, becomes = "approved") {
    for (const person of s.people) assert.equal((await s.action(person, "consent", { checkpoint })).myConsent, true);
    assert.equal((await accept(s, checkpoint)).outcome, becomes);
  }
  /** One request, one party, at most one calendar entry each: nothing was booked twice. */
  async function once(s: Stop) {
    const d = await s.durable();
    assert.equal(d.requests.filter((q) => q.action === "request").length, 1, "one admission request");
    assert.equal(d.parties.length, 1, "one party");
    assert.ok(Object.values(d.calendars).every((n) => n <= 1), `a calendar holds the outing twice: ${JSON.stringify(d.calendars)}`);
    assert.ok(d.jobs.filter((j) => j.state === "submitted").length <= 1, "one submitted job");
  }
  /**
   * Somebody outside the party asks for places on the same outing on their own. The reviewed card the
   * request needs is written here directly, with the columns roam_trip_action writes for a trip.
   */
  async function walkIn(s: Stop, party: number) {
    const who = await r.person("walkin"), key = randomUUID();
    const checkpoint = await cohosts(s).checkpoint();
    const card = await w.root.one<string>(`INSERT INTO public.roam_reviewed_cards(outing_id,viewer,party,checkpoint,venue,city,expires_at,lane)
      SELECT o.id,$2,$3,o.checkpoint,o.venue,v.city,least(o.meet_until,o.request_until),'trip' FROM public.roam_occurrences o JOIN public.places v ON v.id=o.venue
      WHERE o.id=$1 RETURNING token`, [s.outing, who, party]);
    const asked = await keyed(s, who, key, { action: "request", checkpoint, party, card });
    return { who, key, asked, approve: () => s.hostAction("approve", { bookerId: who, requestId: key, party, checkpoint }) };
  }
  /** Seconds pass for the party: its deadline is that much nearer. */
  const older = (s: Stop, seconds: number) => age(w, "roam_parties", "outing_id=$1", [s.outing], seconds);

  return { dispatch, keyed, facts, cohosts, invited, answer, admit, withCohost, accept, confirmAll, once, older, walkIn };
}
