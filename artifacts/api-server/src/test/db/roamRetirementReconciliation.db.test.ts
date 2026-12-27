/**
 * 4428 (D16-1, D16-2): unsent reviews that compete with a closed request are ended also where 4330 missed them, on top
 * of 4391, in a throwaway clone.
 *
 * The time without 4330's triggers, before its installation or after its rollback, is made by disabling the one that
 * watches parties. The withdrawal, the later request, the approvals and the worker are the installed ones.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { roamWorld, type RoamWorld, type Stop } from "./bookingOwnerRoamWorld.ts";
import { pause } from "./trailPairWorld.ts";
import { bare, bodyOf, fixture, guardOf, md5, migration, rollback } from "./proposalFixtures.ts";

type Json = Record<string, any>;
const FN = "roam_retire_competing_reviews", FILE = "4428_roam_retirement_reconciliation.sql", SCRIPT = migration(4428), UNDO = rollback(4428);
/** 4391's edits of one function, in their order. */
const edits = (fn: string) => [...migration(4391).matchAll(new RegExp(`\\('public\\.${fn}\\(uuid,uuid,uuid\\)',\\s*\\$a\\$([\\s\\S]*?)\\$a\\$,\\s*\\$b\\$([\\s\\S]*?)\\$b\\$\\)`, "g"))].map((m) => [m[1]!, m[2]!] as const);

it("the reconciliation calls the body 4391 leaves, computed from the two files", () => {
  const changes = edits(FN);
  assert.equal(changes.length, 2);
  let body = bodyOf(migration(4330), FN);
  for (const [from, to] of changes) { assert.equal(body.split(from).length, 2); body = body.replace(from, () => to); }
  assert.equal(guardOf(SCRIPT), md5(body));
  // Reviews are ended only through 4330's own function. The one thing the file writes itself is the notice to their travelers:
  // until 2026-12-27 it wrote nothing, and an approved, handed-over review ended without anybody being told.
  assert.deepEqual(SCRIPT.match(/\b(UPDATE|DELETE FROM|INSERT INTO|TRUNCATE)\s+public\.\w+/g), ["INSERT INTO public.notifications"]);
});

describe("4428: reviews that a missed withdrawal should have ended", { skip: !HAVE_DB }, () => {
  let w: World, r: RoamWorld;
  const notices: string[] = [];
  before(async () => {
    w = await bookingOwnerWorld("roam_reconcile"); r = await roamWorld(w);
    w.root.client.on("notice", (n) => { notices.push(String(n.message)); });
  });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { await w?.close(); });

  const triggers = (on: boolean) => w.root.all(`ALTER TABLE public.roam_parties ${on ? "ENABLE" : "DISABLE"} TRIGGER roam_retire_alternates`);
  const run = async (s: Stop) => (await r.worker(s)).run();
  const link = (id: string) => w.root.one<Json>("SELECT to_jsonb(l) FROM public.roam_trip_links l WHERE id=$1", [id]);
  const withdraw = async (s: Stop, requestId: string) => assert.equal((await s.command(s.booker, { action: "withdraw", requestId })).outcome, "withdrawn");
  /** A review by the same travelers for the same stop and hours at another host's outing: approved, handed over, not sent. */
  async function alternate(s: Stop) {
    const id = randomUUID(), other = await s.rival();
    assert.equal((await s.action(s.booker, "propose", { ...s.proposal(), outing: other.outing }, id)).id, id);
    for (const who of s.people) assert.equal((await s.action(who, "consent", { checkpoint: 1 }, id)).myConsent, true);
    assert.equal((await s.enqueue(id)).state, "queued");
    return id;
  }
  /** Request A is with its host. Review B competes with it. */
  async function competing() {
    const s = await r.stop(), b = await alternate(s);
    assert.equal(await run(s), "submitted");
    assert.ok(await s.request());
    return { s, b };
  }
  /** The booker asks for A's outing again without the app. The party row then names only this request. */
  async function askAgain(s: Stop) {
    const key = randomUUID();
    const card = await w.root.one<string>(`INSERT INTO public.roam_reviewed_cards(outing_id,viewer,party,checkpoint,venue,city,expires_at,lane)
      SELECT o.id,$2,1,o.checkpoint,o.venue,v.city,o.request_until,'trip' FROM public.roam_occurrences o JOIN public.places v ON v.id=o.venue WHERE o.id=$1 RETURNING token`, [s.outing, s.booker]);
    const v = await r.service.one<Json>("SELECT public.roam_admission_command($1,$2,$3,$4) v", [s.outing, s.booker, key, JSON.stringify({ action: "request", checkpoint: 1, party: 1, card })]);
    assert.equal(v.outcome, "pending", JSON.stringify(v));
    return key;
  }
  /** A was withdrawn while nobody watched. With `again`, the booker's later request covers it (D16-1). */
  async function missed(again: boolean) {
    const { s, b } = await competing();
    await triggers(false);
    let later: string | null = null;
    try { await withdraw(s, s.link); if (again) later = await askAgain(s); } finally { await triggers(true); }
    if (later) await withdraw(s, later);
    assert.equal((await link(b)).retired_by_request, null);
    return { s, b };
  }
  /** The operator's run, and the number of reviews it reports. */
  async function reconcile() {
    notices.length = 0;
    await pause(w);
    try { await w.root.all(SCRIPT); } finally { await pause(w, false); }
    const found = /closed linked requests: (\d+), reviews ended: (\d+)/.exec(notices.join("\n"));
    assert.ok(found, notices.join("\n"));
    return Number(found[2]);
  }
  const refused = async (why: RegExp) => { await assert.rejects(w.root.all(SCRIPT), why); await w.root.all("ROLLBACK"); };

  for (const again of [true, false]) {
    const what = again ? "the booker asked again for the same outing (D16-1)" : "4330's triggers were away (D16-2)";
    it(`CONTROL: an old review is sent after the withdrawal when ${what}`, async () => {
      const { s, b } = await missed(again);
      assert.equal(await run(s), "submitted");
      assert.ok(await s.request(b), "a request on approvals from before the withdrawal");
    });

    it(`ends the old review when ${what}, and only that`, async () => {
      const { s, b } = await missed(again), [first, second] = [await s.durable(), await link(b)];
      assert.equal(await reconcile(), 1);
      assert.deepEqual(await link(b), { ...second, retired_by_request: s.link });
      assert.deepEqual(await s.durable(), first, "the withdrawn request, its receipts and jobs are as they were");
      assert.equal(await reconcile(), 0, "a second run changes nothing");
      assert.notEqual(await run(s), "submitted");
      assert.equal(await s.request(b), null);
      // The travelers can review the same alternative again.
      const fresh = await alternate(s);
      assert.equal(await run(s), "submitted");
      assert.ok(await s.request(fresh));
    });
  }

  const told = (who: string) => w.root.all<Json>("SELECT title,body,action_url,category,event_type,metadata FROM public.notifications WHERE user_id=$1 AND source_type='trip' ORDER BY created_at", [who]);
  it("tells everybody whose approval ended, once, and nobody else", async () => {
    const { s, b } = await missed(false), partly = await missed(false), quiet = await missed(false), muted = await missed(false), other = await r.stop();
    // Only the booker had approved this one.
    assert.equal((await partly.s.action(partly.s.guest, "revoke", {}, partly.b)).myConsent, false);
    await w.root.all("INSERT INTO public.notification_preferences(user_id,in_app_enabled) VALUES ($1,false) ON CONFLICT(user_id) DO UPDATE SET in_app_enabled=false", [quiet.s.guest]);
    await w.root.all("INSERT INTO public.notification_category_preferences(user_id,category,in_app_enabled) VALUES ($1,'plans',false) ON CONFLICT(user_id,category) DO UPDATE SET in_app_enabled=false", [muted.s.guest]);
    const everybody = [...new Set([s, partly.s, quiet.s, muted.s, other].flatMap((x) => [...x.people, x.host, x.principal]))];
    const before = new Map<string, number>();
    for (const who of everybody) before.set(who, (await told(who)).length);
    const added = async (who: string) => (await told(who)).slice(before.get(who));

    assert.equal(await reconcile(), 4);
    assert.match(notices.join("\n"), /notices: 5$/m);
    const text = `Earlier approvals for "Park" no longer count, because another request for that stop was closed. The outing has to be chosen again before you can confirm your place.`;
    const notice = (body: string) => [{ title: "Please confirm your place again", body, action_url: `/trip/${s.trip}`, category: "plans", event_type: "roam.approval_ended", metadata: { tripId: s.trip, reviewId: b } }];
    assert.deepEqual(await added(s.guest), notice(text), "REPAIR: an approved and handed-over review ended and nobody was told");
    assert.deepEqual(await added(s.booker), notice(`${text} You chose it, so please choose it again in the trip if you still want to join.`));
    for (const x of [partly, quiet, muted]) assert.deepEqual((await added(x.s.booker)).map((n) => n.metadata.reviewId), [x.b]);
    for (const who of [partly.s.guest, quiet.s.guest, muted.s.guest, ...other.people, ...[s, partly.s, quiet.s, muted.s, other].flatMap((x) => [x.host, x.principal])]) assert.deepEqual(await added(who), []);

    assert.equal(await reconcile(), 0);
    assert.match(notices.join("\n"), /notices: 0$/m);
    assert.equal((await added(s.guest)).length, 1);
  });

  it("writes no notice for a review its travelers could not open any more", async () => {
    const { s, b } = await missed(false), before = await told(s.guest);
    await w.root.all("UPDATE public.trip_plan_items SET version=version+1 WHERE id=(SELECT stop_id FROM public.roam_trip_links WHERE id=$1)", [b]);
    assert.equal(await reconcile(), 1);
    assert.deepEqual(await told(s.guest), before);
  });

  it("does not touch a review whose competitor still waits, was only passed by its limit, or is unrelated", async () => {
    const waiting = await competing(), lapsed = await competing(), other = await r.stop();
    await w.root.all("UPDATE public.roam_parties SET deadline=clock_timestamp()-interval '1 second' WHERE request_id=$1", [lapsed.s.link]);
    await askAgain(lapsed.s); // the row no longer names the lapsed request, and no receipt says it was withdrawn
    const all = async () => [await link(waiting.b), await link(lapsed.b), await link(other.link), await waiting.s.durable(), await lapsed.s.durable(), await other.durable()];
    const before = await all();
    assert.equal(await reconcile(), 0);
    assert.deepEqual(await all(), before);
  });

  it("leaves a request that was already sent alone", async () => {
    const { s, b } = await missed(false);
    assert.equal(await run(s), "submitted");
    const sent = await link(b);
    assert.ok(sent.receipt);
    assert.equal(await reconcile(), 0);
    assert.deepEqual(await link(b), sent);
  });

  it("refuses while Roam runs, without the triggers, on another body, and while somebody writes", async () => {
    const { b } = await missed(false);
    await refused(/Pause the Roam owner/);
    await pause(w);
    try {
      await triggers(false);
      await refused(/Install the 4330 retirement triggers first/);
      await triggers(true);
      const body = await w.root.one<string>("SELECT pg_get_functiondef('public.roam_retire_competing_reviews(uuid,uuid,uuid)'::regprocedure)");
      assert.ok(body.includes("DECLARE source_stop"));
      await w.root.all(body.replace("DECLARE source_stop", "DECLARE  source_stop"));
      await refused(/not the 4391 body/);
      await w.root.all(body);
      const busy = await w.hold("UPDATE public.roam_trip_links SET receipt=receipt WHERE id=$1", [b]);
      try { await refused(/lock timeout/); } finally { await busy.release(); }
    } finally { await pause(w, false); }
    assert.equal((await link(b)).retired_by_request, null);
    assert.equal(await reconcile(), 1);
  });

  it("lets only a database without the switch and without a review install it unpaused", async () => {
    await missed(false);
    await w.root.all("BEGIN");
    try {
      await w.root.all("DELETE FROM public.feature_flags WHERE flag='shared_moments_enabled'");
      await w.root.all("SAVEPOINT s");
      await assert.rejects(w.root.all(bare(SCRIPT)), /Pause the Roam owner/);
      await w.root.all("ROLLBACK TO SAVEPOINT s");
      await w.root.all("TRUNCATE public.roam_trip_links CASCADE");
      notices.length = 0;
      await w.root.all(bare(SCRIPT));
      assert.match(notices.join("\n"), /closed linked requests: 0, reviews ended: 0/);
    } finally { await w.root.all("ROLLBACK"); }
    assert.equal(await reconcile(), 1, "the review of this case, once Roam is paused");
  });

  it("changes nothing once its receipt is there, and runs again after the receipt was given back", async () => {
    await w.root.all("INSERT INTO public.schema_migration_ledger(filename,checksum,applied_by) VALUES ($1,md5('synthetic'),'ci')", [FILE]);
    const { s, b } = await missed(false), all = async () => [await link(b), await s.durable()], before = await all();
    for (const paused of [false, true]) {
      if (paused) await pause(w);
      notices.length = 0;
      try { await w.root.all(SCRIPT); } finally { await pause(w, false); }
      assert.match(notices.join("\n"), /4428 has run here before/);
      assert.deepEqual(await all(), before);
    }
    await assert.rejects(w.root.all(UNDO), /Pause the Roam owner before rollback/);
    await w.root.all("ROLLBACK");
    await pause(w);
    try { await w.root.all(UNDO); } finally { await pause(w, false); }
    assert.deepEqual(await all(), before, "the rollback touches no review");
    assert.equal(await reconcile(), 1, "without the receipt it runs");
    await pause(w);
    try { await w.root.all(UNDO); } finally { await pause(w, false); }
    assert.equal((await link(b)).retired_by_request, s.link, "an ended review stays ended");
  });
});

it("4432 writes only through the installed owner", () => {
  const sql = migration(4432).replace(/--.*$/gm, "");
  assert.doesNotMatch(sql, /\b(UPDATE|DELETE|INSERT|TRUNCATE|ALTER|DROP|CREATE)\b/);
  assert.match(sql, /roam_coordinate\(pending\.booker,pending\.id,'undelegate','\{\}'\)/);
});

describe("4432: every unsent handover from before the cutover is given again (D8-1, D13-1)", { skip: !HAVE_DB }, () => {
  const STEP = migration(4432), UNDO = rollback(4432);
  let w: World, r: RoamWorld;
  before(async () => { w = await bookingOwnerWorld("roam_handover"); r = await roamWorld(w); });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { await w?.close(); });
  const run = async (s: Stop) => (await r.worker(s)).run();
  const step = async () => { await pause(w); try { await w.root.all(STEP); } finally { await pause(w, false); } };
  const refused = async (why: RegExp) => { await assert.rejects(w.root.all(STEP), why); await w.root.all("ROLLBACK"); };

  it("ends queued, claimed and jobless grants, keeps every approval, and leaves sent requests and reviews alone", async () => {
    const sent = await r.stop(), admitted = await r.stop(), proposal = await r.stop({ enqueue: false });
    const queued = await r.stop(), leased = await r.stop(), jobless = await r.stop();
    assert.equal(await run(sent), "submitted");
    assert.equal(await run(admitted), "submitted");
    assert.equal((await admitted.approve()).outcome, "approved");
    await r.killedAt(leased, "roam_core_claim", "after");
    await w.root.all("DELETE FROM public.roam_core_jobs WHERE link=$1", [jobless.link]);
    assert.equal((await jobless.durable()).delegations, 1);
    const others = async () => [await sent.durable(), await admitted.durable(), await proposal.durable()];
    const kept = await others();

    await step();
    assert.deepEqual(await others(), kept);
    await leased.leaseDue();
    for (const s of [queued, leased, jobless]) {
      const d = await s.durable();
      assert.deepEqual([d.delegations, d.requests, d.parties, d.linkReceipt], [0, [], [], null]);
      assert.deepEqual([...d.consented].sort(), [...s.people].sort(), "every member's approval stands");
      assert.equal(await run(s), s === jobless ? "idle" : "needs_review");
      assert.equal(await s.request(), null);
    }
    const settled = await queued.durable();
    await step();
    assert.deepEqual(await queued.durable(), settled, "a second run changes nothing");

    // The booker hands over again, and nobody else is asked.
    const fresh = await queued.enqueue();
    assert.equal(fresh.state, "queued");
    assert.notEqual(fresh.operation, queued.operation);
    assert.equal(await run(queued), "submitted");
    assert.equal((await queued.request())?.outcome.outcome, "pending");
  });

  it("refuses while Roam runs and while somebody writes, and then changes nothing", async () => {
    const s = await r.stop(), before = await s.durable();
    await refused(/Pause the Roam owner/);
    await pause(w);
    try {
      const busy = await w.hold("UPDATE public.roam_trip_links SET receipt=receipt WHERE id=$1", [s.link]);
      try { await refused(/lock timeout/); } finally { await busy.release(); }
      await w.root.all("ALTER TABLE public.roam_approval_restarts RENAME TO held_back");
      try { await refused(/Install 4430/); } finally { await w.root.all("ALTER TABLE public.held_back RENAME TO roam_approval_restarts"); }
    } finally { await pause(w, false); }
    assert.deepEqual(await s.durable(), before);
  });

  it("runs once: with its receipt a handover made since is left alone, and the rollback gives the receipt back", async () => {
    const s = await r.stop(), before = await s.durable();
    await w.root.all("INSERT INTO public.schema_migration_ledger(filename,checksum,applied_by) VALUES ('4432_roam_fresh_handover.sql',md5('synthetic'),'ci')");
    await w.root.all(STEP);
    await step();
    assert.deepEqual(await s.durable(), before);
    await assert.rejects(w.root.all(UNDO), /Pause the Roam owner/);
    await w.root.all("ROLLBACK");
    await pause(w);
    try { await w.root.all(UNDO); } finally { await pause(w, false); }
    assert.equal(await w.root.one("SELECT count(*)::int FROM public.schema_migration_ledger WHERE filename='4432_roam_fresh_handover.sql'"), 0);
    assert.deepEqual(await s.durable(), before, "the rollback ends and restores nothing");
    await step();
    assert.equal((await s.durable()).delegations, 0);
  });

  it("lets only a database without the switch and without a review run it unpaused", async () => {
    await r.stop();
    await w.root.all("BEGIN");
    try {
      const body = bare(STEP);
      await w.root.all("DELETE FROM public.feature_flags WHERE flag='shared_moments_enabled'; SAVEPOINT s");
      await assert.rejects(w.root.all(body), /Pause the Roam owner/);
      await w.root.all("ROLLBACK TO SAVEPOINT s; TRUNCATE public.roam_trip_links CASCADE");
      await w.root.all(body);
    } finally { await w.root.all("ROLLBACK"); }
  });
});
