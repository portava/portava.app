/**
 * An app build from before 4343 that is still open while the Roam rollout runs. It holds the review value and the
 * approvals of before, and sends the same bodies as then, to today's routes over today's SQL.
 *
 * Each refusal has to be a 409 that build has a sentence for, and nothing may reach the host.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";

import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { roamWorld, type RoamWorld, type Stop } from "./bookingOwnerRoamWorld.ts";
import { migration, rollback } from "./proposalFixtures.ts";
import { roamRoutesWorld, type RoutesWorld } from "./roamRoutesWorld.ts";

type Json = Record<string, any>;
/** What services/roamOutings.ts of that build says for a 409. Any other error is only "The outing changed. Refresh to check the current state." */
const SAID: Record<string, string> = {
  party_review_required: "Every named traveler must review the current meeting.",
  review_selection_again: "Refresh to review the current outing.",
};

describe("requests of an app build from before 4343", { skip: !HAVE_DB }, () => {
  let w: World, r: RoamWorld, http: RoutesWorld;
  before(async () => { w = await bookingOwnerWorld("roam_old_app"); r = await roamWorld(w); http = await roamRoutesWorld(w); });
  after(async () => { await http?.close(); await w?.close(); });

  const paused = async (...files: string[]) => {
    await w.root.all("UPDATE public.feature_flags SET enabled=false WHERE flag='shared_moments_enabled'");
    try { for (const sql of files) await w.root.all(sql); } finally { await w.root.all("UPDATE public.feature_flags SET enabled=true WHERE flag='shared_moments_enabled'"); }
  };
  async function stop(opts: Parameters<RoamWorld["stop"]>[0] = {}) {
    const s = await r.stop(opts);
    for (const id of [s.host, ...s.people]) http.people.add(id);
    return s;
  }
  const refused = async (who: string, path: string, body: Json, error: string) => {
    assert.ok(SAID[error]);
    assert.deepEqual(await http.call(who, path, body, 409), { error });
  };
  const consent = (s: Stop, who: string) => http.call(who, `/roam/trip-links/${s.link}`, { action: "consent", checkpoint: 1 });
  /** The review value as the booker's phone read it, and the two requests that carry it. */
  async function shown(s: Stop) {
    const { scope, checkpoint } = await http.call(s.booker, `/roam/coordination/${s.link}`, { action: "proposal" });
    return { async refused() {
      await refused(s.booker, `/roam/coordination/${s.link}`, { action: "delegate", checkpoint, scope }, "party_review_required");
      await refused(s.booker, `/trips/roam/${s.link}/dispatch`, { checkpoint, scope }, "party_review_required");
    }, dispatch: () => http.call(s.booker, `/trips/roam/${s.link}/dispatch`, { checkpoint, scope }) };
  }
  const submit = (s: Stop) => refused(s.booker, `/roam/trip-links/${s.link}`, { action: "submit" }, "party_review_required");
  async function nothingSent(s: Stop) {
    await (await r.worker(s)).run();
    const d = await s.durable();
    assert.deepEqual([d.requests, d.parties, d.linkReceipt, d.seats], [[], [], null, 0]);
  }
  /** After the old value was refused: fresh approvals and a freshly read value work for that build too. */
  async function goesOn(s: Stop) {
    const fresh = await shown(s);
    assert.equal((await fresh.dispatch()).state, "queued");
    const worker = await r.worker(s);
    for (let i = 0; i < 3 && !(await s.request()); i++) await worker.run();
    assert.equal((await s.request())?.outcome.outcome, "pending");
  }

  it("CONTROL: while nothing changed, the value the app holds is good and its request is sent", async () => {
    const s = await stop({ enqueue: false });
    await goesOn(s);
  });

  it("4343: a member left and came back. The old value and the old approval are refused, also once that member approves again", async () => {
    const s = await stop(), old = await shown(s);
    for (const status of ["removed", "accepted"]) await w.root.all("UPDATE public.trip_members SET status=$3 WHERE trip_id=$1 AND user_id=$2", [s.trip, s.guest, status]);
    await old.refused(); await submit(s); await nothingSent(s);
    assert.equal((await consent(s, s.guest)).myConsent, true);
    await old.refused(); await nothingSent(s);
    await goesOn(s);
  });

  it("4430: everything approved before the rollout is refused, and a consent of that build is one new approval that sends nothing", async () => {
    // Back to before 4430, as roamApprovalRestart.db.test.ts does it.
    await paused(rollback(4434), rollback(4430), "DROP TABLE public.roam_approval_restarts");
    const s = await stop(), old = await shown(s), direct = await stop({ enqueue: false });
    await paused(migration(4430), migration(4434));
    await old.refused(); await submit(s); await submit(direct); await nothingSent(s);
    assert.equal((await consent(s, s.guest)).consentCount, 1);
    await old.refused(); await submit(s); await nothingSent(s);
    assert.equal((await consent(s, s.booker)).consentCount, 2);
    await old.refused(); await nothingSent(s);
    await goesOn(s);
    assert.deepEqual((await direct.durable()).requests, []);
  });

  it("the host moved the meeting: a consent for the meeting the old screen shows is refused and changes no approval", async () => {
    const s = await stop({ enqueue: false });
    const { meet_until } = (await w.root.all<Json>("SELECT meet_until FROM public.roam_occurrences WHERE id=$1", [s.outing]))[0]!;
    assert.equal((await http.act(s.host, s.outing, http.cmd("move", { meeting: "East gate", meetUntil: new Date(meet_until).toISOString() }))).outcome, "moved");
    const before = (await s.durable()).consented;
    await refused(s.guest, `/roam/trip-links/${s.link}`, { action: "consent", checkpoint: 1 }, "review_selection_again");
    assert.deepEqual((await s.durable()).consented, before);
    await submit(s); await nothingSent(s);
  });
});
