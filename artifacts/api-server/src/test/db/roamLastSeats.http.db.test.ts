/**
 * The last two free seats of a public Live Plan, wanted at once by a walk-up party of two, by one person on the
 * waitlist and by one person whose last-call application was filed (roadmap 164, 165).
 *
 * The host and a cohost decide in all six orders, and once more with every decision waiting behind one lock and let go
 * together. A party gets its whole place or none, the outing is never overbooked, and what the traveler of the last call
 * is told about the filing agrees with the admission each time.
 *
 * Mounted routes over the installed SQL and PostgREST (roamRoutesWorld.ts). Only the hours of the last-call grant are moved.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { dispatchRoamOffer } from "../../services/roam/AssistedDelivery.js";
import { inboxDelivery } from "../../services/roam/InboxDelivery.js";
import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { inMs, roamRoutesWorld, type RoutesWorld } from "./roamRoutesWorld.ts";

type Json = Record<string, any>;
type Who = "walkup" | "waitlist" | "lastCall";
type Outcomes = Record<Who, string>;
const CAPACITY = 3;
/** Two seats are free. The walk-up needs both, the other two need one each. */
const WALKUP_WINS: Outcomes = { walkup: "approved", waitlist: "full", lastCall: "offer_unavailable" };
const SINGLES_WIN: Outcomes = { walkup: "offer_unavailable", waitlist: "held", lastCall: "approved" };
const ORDERS: Array<[Who, Who, Who]> = [["walkup", "waitlist", "lastCall"], ["walkup", "lastCall", "waitlist"], ["waitlist", "walkup", "lastCall"],
  ["waitlist", "lastCall", "walkup"], ["lastCall", "walkup", "waitlist"], ["lastCall", "waitlist", "walkup"]];
const expected = (order: readonly Who[]) => order[0] === "walkup" ? WALKUP_WINS : SINGLES_WIN;

describe("Roam: the last two seats", { skip: !HAVE_DB }, () => {
  let w: World, r: RoutesWorld;
  before(async () => { w = await bookingOwnerWorld("roam_last_seats"); r = await roamRoutesWorld(w); });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { await r?.close(); await w?.close(); });

  const count = (sql: string, args: unknown[] = []) => w.root.one<number>(`SELECT count(*)::int ${sql}`, args);
  const used = (outing: string) => w.root.one<number>("SELECT public.roam_seats_used($1,clock_timestamp())::int", [outing]);
  const deliver = () => dispatchRoamOffer(r.client as never, inboxDelivery(r.client as never), "app_inbox");
  async function ask(who: string, plan: { id: string; city: string }, party: number, op: "request" | "waitlist" = "request", card?: Json) {
    card ??= (await r.panel(who, plan.city, party)).find((c) => c.id === plan.id);
    assert.ok(card, `a card for a party of ${party}`);
    return r.act(who, plan.id, r.cmd(op, { party, card: card.card, checkpoint: card.checkpoint }));
  }

  /** One of three seats is taken. Three people want the other two, and nobody has been answered yet. */
  async function contested() {
    const city = `Town ${randomUUID().slice(0, 8)}`, host = await r.person("host");
    const [cohost, walkup, waiting, traveler, seated, leaver, occupier] = await Promise.all(["cohost", "walkup", "waiting", "traveler", "seated", "leaver", "occupier"].map((p) => r.person(p)));
    // The traveler was really refused, at an outing of the same day that was full and is over.
    const source = await r.livePlan({ capacity: 1 }, { host, city });
    const lost = await ask(traveler!, source, 1), won = await ask(occupier!, source, 1);
    const approve = (person: string, made: Json, checkpoint = 1) => r.cmd("approve", { checkpoint, requestId: made.requestId, bookerId: person, party: made.party });
    assert.equal((await r.act(host, source.id, approve(occupier!, won))).outcome, "approved");
    const denial = await r.act(host, source.id, approve(traveler!, lost));
    assert.equal(denial.outcome, "full");
    await r.act(host, source.id, r.cmd("end"));

    const plan = await r.livePlan({ capacity: CAPACITY }, { host, city, place: source.place });
    const invites = `/roam/outings/${plan.id}/host-invites`, invite = randomUUID(), handle = await w.root.one<string>("SELECT handle FROM public.profiles WHERE id=$1", [cohost]);
    await r.call(host, invites, { action: "invite", id: invite, checkpoint: 1, handle });
    assert.equal((await r.call(cohost!, invites, { action: "accept", id: invite, checkpoint: 1 })).state, "accepted");
    const first = await ask(seated!, plan, 1), { checkpoint } = await r.call(host, `/roam/outings/${plan.id}`); // a new co-host raises it (4434)
    await r.act(host, plan.id, approve(seated!, first, checkpoint));
    const waitCard = (await r.panel(waiting!, city, 1)).find((c) => c.id === plan.id)!;
    const two = await ask(leaver!, plan, 2);
    assert.equal((await r.act(cohost!, plan.id, approve(leaver!, two, checkpoint))).outcome, "approved");
    const waits = await ask(waiting!, plan, 1, "waitlist", waitCard);
    assert.equal(waits.outcome, "waitlisted");
    assert.equal((await r.act(leaver!, plan.id, r.cmd("withdraw", { checkpoint, requestId: two.requestId }))).outcome, "withdrawn");

    const assist = (who: string, body: Json) => r.call(who, "/roam/assistance", body), grant = randomUUID();
    await assist(host, { action: "grant", id: grant, outing: plan.id, checkpoint, lane: "last", opens: inMs(-60_000), closes: inMs(120_000), releaseAt: inMs(240_000), releaseUntil: inMs(300_000),
      cutoff: inMs(600_000), publicClose: inMs(420_000), marginUntil: inMs(360_000), pendingSeconds: 90, delaySeconds: 0, entrySeconds: 0, offerSeconds: 90 });
    await assist(traveler!, { action: "consent", lane: "last", enabled: true });
    const [offer] = (await assist(traveler!, { action: "open", lane: "last", source: source.id, denial: denial.actionKey, venue: source.place })).cards as Json[];
    assert.ok(offer, "the traveler is offered the last call");
    assert.equal(await deliver(), "accepted");
    const filed = await assist(traveler!, { action: "file", token: offer.token });
    assert.equal(filed.outcome, "requested");
    // The host's own window is over and the walk-ups are let in.
    await w.root.all("UPDATE public.roam_assistance_grants SET opens=now()-interval '3 minutes',closes=now()-interval '2 minutes',release_at=now()-interval '1 minute',margin_until=now()-interval '1 minute' WHERE id=$1", [grant]);
    const asks = await ask(walkup!, plan, 2);
    assert.equal(asks.outcome, "pending");
    assert.equal(await used(plan.id), 1, "asking, waiting and filing take no seat");

    const decisions: Record<Who, { by: string; command: Json }> = {
      walkup: { by: host, command: approve(walkup!, asks, checkpoint) },
      waitlist: { by: cohost!, command: r.cmd("offer", { checkpoint, requestId: waits.requestId, bookerId: waiting, party: 1 }) },
      lastCall: { by: cohost!, command: approve(traveler!, { requestId: offer.token, party: 1 }, checkpoint) },
    };
    /** A decision through the route. A refusal that is an error is an answer too. */
    async function decide(who: Who): Promise<string> {
      const { by, command } = decisions[who];
      const res = await fetch(`${r.base}/roam/outings/${plan.id}/actions`, { method: "POST", headers: { Authorization: `Bearer ${by}`, "Content-Type": "application/json" }, body: JSON.stringify(command) });
      const body = await res.json() as Json;
      assert.equal(res.status, body.error ? 409 : 200, JSON.stringify(body));
      return body.outcome ?? body.error;
    }

    /** Nobody is in without a decision, no party is split, and the seats add up. */
    async function seats(what: string) {
      const rows = await w.root.all<{ who: string; party: number; state: string }>("SELECT booker_id who,party::int,state FROM public.roam_parties WHERE outing_id=$1", [plan.id]);
      const inside = rows.filter((p) => p.state === "approved" || p.state === "held"), taken = inside.reduce((n, p) => n + p.party, 0);
      assert.equal(await used(plan.id), taken, `${what}: every place given counts`);
      assert.ok(taken <= CAPACITY, `${what}: ${taken} seats of ${CAPACITY}`);
      assert.deepEqual(rows.filter((p) => p.party !== (p.who === walkup || p.who === leaver ? 2 : 1)), [], `${what}: whole parties only`);
      return taken;
    }

    /** What everybody is told afterwards, against what was decided. */
    async function agree(outcomes: Outcomes) {
      assert.equal(await seats("after three decisions"), CAPACITY);
      for (const who of ["walkup", "lastCall"] as const)
        assert.equal(await count("FROM public.roam_admission_receipts WHERE outing_id=$1 AND action_key=$2", [plan.id, decisions[who].command.key]), outcomes[who] === "approved" ? 1 : 0, `${who}: a receipt only for a place`);
      if (outcomes.waitlist === "held") {
        assert.equal((await r.act(waiting!, plan.id, r.cmd("take_offer", { checkpoint, requestId: waits.requestId, party: 1 }))).outcome, "approved");
        assert.equal(await seats("the held place is taken up"), CAPACITY);
      }
      const { state, party } = (await r.call(traveler!, `/roam/outings/${plan.id}`)).mine as Json;
      assert.deepEqual([state, party], [outcomes.lastCall === "approved" ? "approved" : "pending", 1]);
      const current = state === "approved" ? "approved" : "requested";
      const again = await assist(traveler!, { action: "file", token: offer.token }), status = await assist(traveler!, { action: "status", token: offer.token });
      assert.deepEqual(again, { ...filed, current }, "filing again: the first filing, and what the admission says now");
      assert.deepEqual(status, { ...filed, current, token: offer.token }, "the status: the same");
      assert.equal(await decide("lastCall"), outcomes.lastCall, "deciding again changes nothing");
      assert.equal(await seats("after everything was sent again"), CAPACITY);
      assert.equal(await deliver(), "idle");
      assert.equal(await count("FROM public.notifications WHERE action_url=$1", [`/roam/offer/${offer.token}`]), 1);
    }
    return { plan, decide, seats, agree };
  }

  for (const order of ORDERS) it(`decided one after another, ${order.join(", ")}`, async () => {
    const s = await contested(), outcomes = {} as Outcomes;
    for (const who of order) {
      outcomes[who] = await s.decide(who);
      await s.seats(`after ${who}`);
    }
    assert.deepEqual(outcomes, expected(order));
    await s.agree(outcomes);
  });

  for (const order of [["lastCall", "walkup", "waitlist"], ["walkup", "lastCall", "waitlist"]] as Array<[Who, Who, Who]>) it(`all three waiting behind one lock and let go together, ${order[0]} first in the queue`, async () => {
    const s = await contested(), lock = await w.hold("SELECT 1 FROM public.roam_occurrences WHERE id=$1 FOR UPDATE", [s.plan.id]);
    const parked: Array<Promise<string>> = [], queued = () => w.root.one<number>("SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'");
    try {
      for (const who of order) {
        parked.push(s.decide(who));
        for (let n = 0; await queued() < parked.length; n++) {
          assert.ok(n < 400, `${who} never joined the queue`);
          await new Promise((done) => setTimeout(done, 25));
        }
      }
      assert.equal(await s.seats("while all three wait"), 1);
    } finally { await lock.release(); }
    const answers = await Promise.all(parked), outcomes = Object.fromEntries(order.map((who, i) => [who, answers[i]!])) as Outcomes;
    assert.deepEqual(outcomes, expected(order), "answered in the order they came");
    await s.agree(outcomes);
  });
});
