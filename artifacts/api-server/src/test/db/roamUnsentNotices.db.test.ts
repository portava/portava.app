/**
 * PROPOSED, without a number: the booker is told when a queued handover runs out later
 * (docs/qualification/rc-notification-cutover/roam-unsent-notices-proposal.sql, on 4434 alone).
 *
 * The production worker and the real owners in one throwaway clone. roamStopAndHostNotices.db.test.ts has the whole draft,
 * with the paired rule under it. What the activity list shows is read with the reader its route calls.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { age } from "./bookingDecisionsWorld.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { roamWorld, type RoamWorld, type Stop } from "./bookingOwnerRoamWorld.ts";
import { HAVE_DB } from "./localDb.ts";
import { bare, rollback } from "./proposalFixtures.ts";
import { pause } from "./trailPairWorld.ts";

type Json = Record<string, any>;
const sql = (name: string) => readFileSync(new URL(`../../../../../docs/qualification/rc-notification-cutover/roam-unsent-notices-${name}.sql`, import.meta.url), "utf8");
const TOPICS = ["request_expired", "request_revoked", "request_unfinished", "group_request_stopped"];
const NONE = { booker: [], guest: [], outsider: [], host: [] };
const stopped = (topic: string) => ({ ...NONE, booker: [topic], guest: ["group_request_stopped"] });

describe("PROPOSED: a handover that ends unsent is told to its booker, on 4434 alone", { skip: !HAVE_DB }, () => {
  let w: World, r: RoamWorld, original: string;
  const reader = () => w.root.one<string>("SELECT pg_get_functiondef('public.roam_activity_rows(uuid,text,integer,uuid[])'::regprocedure)");
  const flag = (on: boolean) => w.root.all("UPDATE public.feature_flags SET enabled=$1 WHERE flag='roam_activity_enabled'", [on]);
  before(async () => {
    w = await bookingOwnerWorld("unsent_notices"); r = await roamWorld(w);
    original = await reader();
    await w.root.all(sql("proposal"));
  });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { await w?.close(); });

  /** What was stored for this outing, and what the list shows each person of it. */
  const stored = async (s: Stop) => (await w.root.all<Json>("SELECT recipient,topic FROM public.roam_activity_deliveries WHERE outing=$1 AND topic=ANY($2) ORDER BY topic", [s.outing, TOPICS]))
    .map((d) => [d.recipient === s.booker ? "booker" : d.recipient === s.guest ? "guest" : "somebody else", d.topic]);
  const shown = async (s: Stop) => Object.fromEntries(await Promise.all((["booker", "guest", "outsider", "host"] as const).map(async (who) =>
    [who, (await w.root.all<Json>("SELECT topic FROM public.roam_activity_rows($1,'US',30,NULL) WHERE object=$2", [s[who], s.outing])).map((d) => d.topic).filter((t) => TOPICS.includes(t))])));
  const runsOut = (s: Stop) => age(w, "roam_core_jobs", "operation=$1", [s.operation], 16 * 60);
  const works = async (s: Stop) => (await r.worker(s)).run();
  const EXPIRED = [["guest", "group_request_stopped"], ["booker", "request_expired"]];

  it("a handover nobody sent within 15 minutes: the booker hears why, the other member that it stopped, once", async () => {
    const s = await r.stop(), other = await r.stop();
    assert.deepEqual([await stored(s), await shown(s)], [[], NONE]);
    await runsOut(s);
    for (let again = 0; again < 2; again++) assert.equal(await works(s), "idle");
    assert.deepEqual([await stored(s), await shown(s)], [EXPIRED, stopped("request_expired")]);
    assert.deepEqual([await stored(other), await shown(other)], [[], NONE], "a handover that still counts tells nobody");
    // Sent again and approved: the notice is about something repaired, and does not come back with the place.
    assert.equal((await s.enqueue()).state, "queued");
    assert.deepEqual(await shown(s), NONE);
    assert.equal(await works(s), "submitted");
    assert.equal((await s.approve()).outcome, "approved");
    assert.deepEqual([await shown(s), await stored(s)], [NONE, EXPIRED]);
  });

  it("the booker who hands over again before any worker looked gets a new handover and no notice to act on", async () => {
    const s = await r.stop();
    await runsOut(s);
    const next = await s.enqueue();
    assert.equal(next.state, "queued");
    assert.notEqual(next.operation, s.operation);
    assert.deepEqual([await stored(s), await shown(s)], [EXPIRED, NONE]);
  });

  it("another coordinator is another reason, and a member who withdraws later takes the advice to send it again away", async () => {
    const changed = await r.stop(), later = await r.stop();
    await w.root.all("DELETE FROM public.roam_trip_coordinators WHERE trip=$1", [changed.trip]);
    assert.deepEqual(await shown(changed), stopped("request_revoked"));
    await runsOut(later);
    await works(later);
    const api = await w.session();
    await api.all("SELECT set_config('request.path','/rpc/roam_trip_action',false)");
    assert.equal((await api.one<Json>("SELECT public.roam_trip_action($1,$2,'revoke','{}') v", [later.guest, later.link])).myConsent, false);
    assert.deepEqual(await shown(later), stopped("request_unfinished"));
  });

  it("the notice ends with the outing", async () => {
    const s = await r.stop();
    await runsOut(s);
    await works(s);
    assert.equal((await s.hostAction("end")).outcome, "ended");
    assert.deepEqual(await shown(s), NONE);
  });

  it("while Roam activity is switched off nothing is stored, and the handover ends all the same", async () => {
    await flag(false);
    try {
      const s = await r.stop();
      await runsOut(s);
      await works(s);
      assert.deepEqual([(await s.durable()).jobs.map((j) => j.state), await stored(s)], [["needs_review"], []]);
    } finally { await flag(true); }
  });

  it("goes on once, comes off exactly, and stands before the rollback of 4434", async () => {
    const s = await r.stop(), installed = await reader();
    await runsOut(s);
    await works(s);
    await assert.rejects(w.root.all(sql("proposal")), /A Roam notice layer is installed already/);
    await w.root.all("ROLLBACK");
    await pause(w);
    try {
      await assert.rejects(w.root.all(rollback(4434)), /Remove the Roam notice layer before rolling back 4434/);
      await w.root.all("ROLLBACK");
      await w.root.all("BEGIN");
      await w.root.all(bare(sql("rollback")));
      assert.deepEqual([await reader(), await stored(s)], [original, []]);
      await w.root.all(bare(rollback(4434)));
      await assert.rejects(w.root.all(bare(sql("proposal"))), /Install 4434 before the notices of unsent requests/);
    } finally {
      await w.root.all("ROLLBACK");
      await pause(w, false);
    }
    assert.deepEqual([await reader(), await stored(s)], [installed, EXPIRED]);
  });
});
