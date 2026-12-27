/**
 * A traveler loses access to the trip before the request, during the host's approval and after a lost reply.
 *
 * bookingOwnerRoam.db.test.ts removes a member while execute waits. Here the loss meets a worker that died holding a
 * reservation, a host whose approval already waits for the party's row, and a party that is already seated.
 * Real PostgreSQL sessions, the installed owners, the production worker and transport (bookingOwnerRoamWorld.ts).
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { roamWorld, type RoamWorld, type Stop } from "./bookingOwnerRoamWorld.ts";

type Json = Record<string, any>;
const NOBODY = { booker: 0, guest: 0, outsider: 0, principal: 0 };
const AGAIN = { error: "party_review_required" };

describe("a traveler loses the trip around one Roam request", { skip: !HAVE_DB }, () => {
  let w: World, r: RoamWorld;
  before(async () => { w = await bookingOwnerWorld("roam_membership"); r = await roamWorld(w); });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { await w?.close(); });

  const member = (s: Stop, change: string) => w.root.all(`UPDATE public.trip_members SET ${change} WHERE trip_id=$1 AND user_id=$2`, [s.trip, s.guest]);
  const restore = (s: Stop) => member(s, "status='accepted',permissions=NULL");
  /** Every way a member stops being a current traveler. A retained record still shows the trip's history. */
  const losses: Array<[string, (s: Stop) => Promise<unknown>, (s: Stop) => Promise<unknown>]> = [
    ["keeps only the record", (s) => member(s, `permissions='{"access":"retained_record_only"}'`), restore],
    ["leaves", (s) => member(s, "status='left'"), restore],
    ["is removed", (s) => member(s, "status='removed'"), restore],
    ["loses the member row", (s) => w.root.all("DELETE FROM public.trip_members WHERE trip_id=$1 AND user_id=$2", [s.trip, s.guest]),
      (s) => w.root.all("INSERT INTO public.trip_members(trip_id,user_id,status) VALUES ($1,$2,'accepted')", [s.trip, s.guest])],
  ];
  const coordinate = (s: Stop, op: string, args: Json) => r.service.one<Json>("SELECT public.roam_coordinate($1,$2,$3,$4) v", [s.principal, s.link, op, JSON.stringify(args)]);
  const approvals = (s: Stop) => w.root.one<number>("SELECT count(*)::int FROM public.roam_admission_receipts WHERE outing_id=$1 AND command->>'action'='approve'", [s.outing]);
  const consent = async (s: Stop) => assert.equal((await s.action(s.guest, "consent", { checkpoint: 1 })).consentCount, 2);
  /** The two travelers' own hours: each takes another outing of the same time from a trip of their own. Asks for nothing else. */
  const hours = async (s: Stop, other: { outing: string }) => {
    const said: string[] = [];
    for (const who of [s.booker, s.guest]) {
      const trip = randomUUID(), item = randomUUID(), link = randomUUID();
      await w.root.all("INSERT INTO public.trips(id,owner_id,title,destination_city) VALUES ($1,$2,'Own','Lisbon')", [trip, who]);
      await w.root.all(`INSERT INTO public.trip_plan_items(id,trip_id,creator_id,title,place_id,starts_at,ends_at,location_is_private)
        SELECT $1,$2,$3,'Own',$4,o.starts_at,o.ends_at,false FROM public.roam_occurrences o WHERE o.id=$5`, [item, trip, who, s.place, other.outing]);
      assert.equal((await s.action(who, "propose", { stop: item, version: 0, outing: other.outing, checkpoint: 1, people: [who] }, link)).id, link);
      const agreed = await s.action(who, "consent", { checkpoint: 1 }, link);
      const v = agreed.error ? agreed : await s.action(who, "submit", {}, link);
      said.push(v.error ?? v.receipt.outcome);
    }
    return said;
  };
  /** The rule every calendar check shares, asked about both. The admission owner refuses the guest on its own as well. */
  const busy = async (other: { outing: string }, s: Stop) => (await w.root.all<Json>(
    "SELECT public.roam_party_conflict(o,p.who,NULL) busy FROM public.roam_occurrences o, unnest($2::uuid[]) WITH ORDINALITY p(who,n) WHERE o.id=$1 ORDER BY p.n",
    [other.outing, [s.booker, s.guest]])).map((x) => x.busy);

  for (const [how, lose, back] of losses) {
    it(`before the request: a guest who ${how} and returns leaves the interrupted worker's reservation nothing to send`, async () => {
      const s = await r.stop();
      // The worker died with the reservation made and the request not sent.
      r.ownerFault(s.link, "execute", { drop: "before" });
      await assert.rejects((await r.worker(s)).run(), /fetch failed/);
      const op = { operation: s.operation, review: (await s.durable()).jobs[0]!.review };
      assert.equal((await s.durable()).native[0]!.state, "reserved");
      const executed = r.ownerCalls(s.link, "execute").length;
      await lose(s);
      assert.ok((await coordinate(s, "execute", op)).error, "refused while the guest is gone");
      await back(s);
      const d = await s.durable();
      assert.deepEqual([d.consented, d.delegations], [[s.booker], 0], "returning is not approving");
      for (const action of ["reserve", "execute"]) assert.ok((await coordinate(s, action, op)).error, action);
      assert.deepEqual(await s.action(s.booker, "submit"), AGAIN);
      await s.leaseDue();
      assert.notEqual(await (await r.worker(s)).run(), "submitted");
      assert.equal(await (await r.worker(s)).run(), "idle");
      const sent = r.ownerCalls(s.link, "execute").slice(executed);
      assert.ok(sent.every((c) => c.status !== 200), JSON.stringify(sent));
      const end = await s.durable();
      assert.deepEqual([await s.request(), end.parties, end.linkReceipt, end.seats, end.calendars, await approvals(s)], [null, [], null, 0, NOBODY, 0]);
      // Everyone approves again and the booker hands it over again: one request, from a new operation.
      await consent(s);
      assert.notEqual((await s.enqueue()).operation, s.operation);
      assert.equal(await (await r.worker(s)).run(), "submitted");
      assert.ok(await s.request());
    });
  }

  it("during the host's approval: the loss that commits while the host waits for the party's row stops it, and without the loss the same wait seats both", async () => {
    for (const lost of [true, false]) {
      const s = await r.stop();
      assert.equal(await (await r.worker(s)).run(), "submitted");
      const made = await s.request();
      const row = await w.hold("SELECT state FROM public.roam_parties WHERE request_id=$1 FOR UPDATE", [s.link]);
      assert.deepEqual(row.rows, [{ state: "pending" }]);
      const host = await w.session(), key = randomUUID();
      const approve = (): [string, unknown[]] => ["SELECT public.roam_admission_command($1,$2,$3,$4) v", [s.outing, s.host, key,
        JSON.stringify({ action: "approve", checkpoint: 1, bookerId: s.booker, requestId: s.link, party: 2 })]];
      const waiting = host.one<Json>(...approve());
      waiting.catch(() => {});
      await w.waitingOnLock(host.pid);
      if (lost) await member(s, "status='removed'");
      await w.waitingOnLock(host.pid);
      await row.release();
      const answer = await waiting, d = await s.durable();
      if (!lost) {
        assert.deepEqual([answer.outcome, d.seats, d.calendars, await approvals(s)], ["approved", 2, { ...NOBODY, booker: 1, guest: 1 }, 1]);
        continue;
      }
      assert.deepEqual([answer, d.seats, d.calendars, d.parties.map((p) => p.state), await approvals(s)], [AGAIN, 0, NOBODY, ["pending"], 0]);
      // The same decision, repeated after the guest is back, is still the stale one.
      await restore(s);
      assert.deepEqual(await host.one<Json>(...approve()), AGAIN);
      assert.equal(await approvals(s), 0);
      assert.deepEqual(await s.request(), made, "the request itself stands, once");
    }
  });

  it("after a lost reply: the recovery reads the first receipt, and two seats and both travelers' hours stay taken until the booker withdraws", async () => {
    const s = await r.stop(), other = await s.rival();
    r.ownerFault(s.link, "execute", { drop: "after" });
    await assert.rejects((await r.worker(s)).run(), /fetch failed/);
    const receipt = (await s.durable()).native[0]!.receipt as Json, made = await s.request();
    assert.deepEqual(made?.outcome, receipt);
    await member(s, "status='removed'");
    await s.leaseDue();
    assert.equal(await (await r.worker(s)).run(), "submitted");
    assert.equal(await (await r.worker(s)).run(), "idle");
    assert.deepEqual((await s.durable()).jobs.map((j) => [j.state, j.receipt]), [["submitted", receipt]]);
    assert.equal(r.ownerCalls(s.link, "execute").length, 1, "reconciled, not executed again");
    // The host cannot seat the old party, nor after the guest merely returns.
    assert.deepEqual(await s.approve(), AGAIN);
    await restore(s);
    assert.deepEqual(await s.approve(), AGAIN);
    assert.deepEqual([await approvals(s), (await s.durable()).seats], [0, 0]);
    await consent(s);
    assert.equal((await s.approve()).outcome, "approved");
    assert.deepEqual(await hours(s, other), ["other_commitment", "other_commitment"]);

    const op = { operation: s.operation, review: (await s.durable()).jobs[0]!.review };
    const settled = async (what: string, onCalendar: boolean) => {
      const d = await s.durable();
      assert.deepEqual([d.seats, d.parties.map((p) => p.state), d.jobs[0]!.receipt, d.linkReceipt, d.native.map((n) => n.receipt)], [2, ["approved"], receipt, receipt, [receipt]], what);
      assert.deepEqual(d.calendars, onCalendar ? { ...NOBODY, booker: 1, guest: 1 } : NOBODY, what);
      assert.deepEqual(await hours(s, other), ["other_commitment", "other_commitment"], what);
      assert.deepEqual(await busy(other, s), [true, true], what);
      assert.deepEqual(await s.request(), made, what);
      assert.equal(await approvals(s), 1, what);
    };
    await settled("seated", true);
    for (const [how, lose, back] of losses) {
      await lose(s);
      await settled(`the guest ${how}`, false);
      const read = await coordinate(s, "reconcile", op);
      assert.ok(read.error || (read.active === false && read.state === "submitted"), JSON.stringify(read));
      if (!read.error) assert.deepEqual(read.receipt, receipt);
      for (const action of ["reserve", "execute"]) { const again = await coordinate(s, action, op); assert.ok(again.error || again.receipt.actionKey === s.link, action); }
      assert.equal(await (await r.worker(s)).run(), "idle");
      await settled(`the guest ${how}, after every stale command`, false);
      await back(s);
      await settled(`the guest ${how} and returns`, false);
    }
    await consent(s);
    await settled("both approve again", true);
    await member(s, "status='removed'");

    // Only the booker's withdrawal gives the places and the hours back, once.
    const key = randomUUID();
    const withdraw = () => r.service.one<Json>("SELECT public.roam_admission_command($1,$2,$3,$4) v", [s.outing, s.booker, key, JSON.stringify({ action: "withdraw", requestId: s.link })]);
    const gone = await withdraw();
    assert.equal(gone.outcome, "withdrawn");
    assert.deepEqual(await withdraw(), gone);
    const d = await s.durable();
    assert.deepEqual([d.seats, d.parties.map((p) => p.state), d.calendars, d.jobs[0]!.receipt], [0, ["withdrawn"], NOBODY, receipt]);
    assert.deepEqual(await busy(other, s), [false, false]);
    assert.deepEqual(await hours(s, other), ["pending", "pending"]);
    assert.deepEqual(await s.request(), made);
    assert.equal(await w.root.one("SELECT count(*)::int FROM public.roam_admission_receipts WHERE outing_id=$1 AND command->>'action'='withdraw'", [s.outing]), 1);
  });
});
