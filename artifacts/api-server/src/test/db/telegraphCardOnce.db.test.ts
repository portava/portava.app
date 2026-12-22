/**
 * PROPOSED (D43-1): one chat suggestion becomes at most one active plan item, in any trip
 * (fixtures/telegraphCardOncePlanProposal.sql, on top of 2420), in a throwaway clone.
 * The control runs the same two additions without it and must see both land.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { HAVE_DB, command, exec, kernel, scalar, seedUser } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { fixture } from "./proposalFixtures.ts";

const LAYER = fixture("telegraphCardOncePlanProposal"), UNDO = fixture("telegraphCardOncePlanRollbackProposal");
const INDEX = "trip_plan_items_telegraph_card_once";

it("the route recognises the index the proposal creates", () => {
  const route = readFileSync(new URL("../../routes/telegraphChat.ts", import.meta.url), "utf8");
  const known = new RegExp(/const CARD_TAKEN = \/(.+)\/;/.exec(route)![1]!);
  assert.match(LAYER, new RegExp(`CREATE UNIQUE INDEX ${INDEX} `));
  assert.match(UNDO, new RegExp(`DROP INDEX public\\.${INDEX};`));
  assert.match(`duplicate key value violates unique constraint "${INDEX}"`, known);
  assert.match('duplicate key value violates unique constraint "trip_plan_items_source_uniq"', known);
});

describe("PROPOSED: a chat suggestion reaches one plan", { skip: !HAVE_DB }, () => {
  let w: World;
  before(async () => { w = await bookingOwnerWorld("card_once"); });
  after(async () => { await w?.close(); });

  function twoTrips() {
    const owner = seedUser("card_owner"), trips = [randomUUID(), randomUUID()] as const;
    for (const trip of trips) {
      const made = kernel(command({ trip_id: trip, actor_user_id: owner, type: "CREATE_TRIP", payload: { title: "Cards", destination_city: "Porto", visibility: "private" } }));
      assert.equal(made.ok, true, JSON.stringify(made));
    }
    return { owner, trips, card: randomUUID() };
  }
  type Trips = ReturnType<typeof twoTrips>;
  const plan = (t: Trips, trip: string, source_type = "telegraph") =>
    kernel(command({ trip_id: trip, actor_user_id: t.owner, type: "ADD_PLAN", payload: { title: "Tapas", source_type, source_id: t.card, location_is_private: true } }));
  const direct = (t: Trips) => `INSERT INTO public.trip_plan_items(trip_id,creator_id,title,source_type,source_id) VALUES ($1,'${t.owner}','Tapas','telegraph','${t.card}')`;
  const active = (t: Trips) => Number(scalar(`SELECT count(*) FROM public.trip_plan_items WHERE source_id='${t.card}' AND removed_at IS NULL`));
  const installed = () => w.root.one<boolean>(`SELECT to_regclass('public.${INDEX}') IS NOT NULL`);

  it("CONTROL: without it one card lands in two trips, and the proposal then refuses to install", async () => {
    const t = twoTrips();
    for (const trip of t.trips) assert.equal(plan(t, trip).ok, true);
    assert.equal(active(t), 2);
    await assert.rejects(w.root.all(LAYER), /1 suggestions are already in more than one plan/);
    await w.root.all("ROLLBACK");
    assert.equal(await installed(), false);
    assert.equal(active(t), 2, "nothing was deleted");
    exec(`UPDATE public.trip_plan_items SET removed_at=now() WHERE source_id='${t.card}' AND trip_id='${t.trips[1]}'`);
  });

  it("refuses the second trip through the kernel, frees a removed card, and leaves other sources alone", async () => {
    await w.root.all(LAYER);
    const t = twoTrips();
    assert.equal(plan(t, t.trips[0]).ok, true);
    assert.throws(() => plan(t, t.trips[1]), new RegExp(INDEX));
    assert.equal(active(t), 1);
    exec(`UPDATE public.trip_plan_items SET removed_at=now() WHERE source_id='${t.card}'`);
    assert.equal(plan(t, t.trips[1]).ok, true);
    const place = twoTrips();
    for (const trip of place.trips) assert.equal(plan(place, trip, "place").ok, true);
    assert.equal(active(place), 2);
  });

  it("two devices at the same moment: one item", async () => {
    const t = twoTrips(), [a, b] = [await w.session(), await w.session()];
    await a.all("BEGIN");
    await a.all(direct(t), [t.trips[0]]);
    const second = assert.rejects(b.all(direct(t), [t.trips[1]]), (e: any) => e.code === "23505" && e.constraint === INDEX);
    await w.waitingOnLock(b.pid);
    await a.all("COMMIT");
    await second;
    assert.equal(active(t), 1);
  });

  it("rolls back without touching a plan, and installs again", async () => {
    const plans = () => w.root.one("SELECT md5(string_agg(i::text,'|' ORDER BY i.id)) FROM public.trip_plan_items i");
    const before = await plans();
    await w.root.all(UNDO);
    assert.equal(await installed(), false);
    await assert.rejects(w.root.all(UNDO), /does not exist/);
    await w.root.all("ROLLBACK");
    await w.root.all(LAYER);
    assert.equal(await installed(), true);
    assert.equal(await plans(), before);
  });
});
