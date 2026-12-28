/**
 * Coordinator grants written before 4363, and the drained rollback of 4363
 * with work pending.
 *
 * A throwaway database is taken back to the owner 4363 replaced (the reviewed
 * rollback script), grants are written the way that owner wrote them, and 4363
 * is applied again. The test then shows what the stored rows do and do not
 * establish, and runs the read-only report that names the undecidable ones.
 *
 * It chooses no policy. Both courses open for those rows are exercised, each
 * on its own link, so their effects are on record for whoever decides.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, gate, type World } from "./bookingOwnerWorld.ts";
import { roamWorld, type RoamWorld, type Stop } from "./bookingOwnerRoamWorld.ts";
import { migration, noticesOff, rollback, rollbackAbove } from "./proposalFixtures.ts";

type Json = Record<string, any>;
const file = (path: string) => readFileSync(new URL(`../../../../../${path}`, import.meta.url), "utf8");
const ROLLBACK = file("db/rollback/2026-12-17-4363-roam-dispatch-withdrawal-rollback.sql");
const MIGRATION = file("artifacts/api-server/src/migrations/4363_roam_dispatch_withdrawal.sql");
// Remove dependent owners in reverse order, then restore them in installation order.
const RETIRE_ROLLBACK = file("db/rollback/2026-12-17-4369-trail-retired-replacement-rollback.sql");
const RETIRE_MIGRATION = file("artifacts/api-server/src/migrations/4369_trail_retired_replacement.sql");
const HOLD_ROLLBACK = file("db/rollback/2026-12-18-4391-roam-withdrawal-hold-rollback.sql");
const HOLD_MIGRATION = file("artifacts/api-server/src/migrations/4391_roam_withdrawal_hold.sql");
const LEAVE_ROLLBACKS = [noticesOff(), rollback(4440)], LEAVE_MIGRATIONS = [migration(4440), migration(4441)];
const REPORT = file("docs/qualification/booking-recovery/roam-pending-grants.sql");

describe("Roam grants across the 4363 cutover", { skip: !HAVE_DB }, () => {
  let w: World, r: RoamWorld;
  const s = {} as Record<"submitted" | "pending" | "continuous" | "revived" | "revivedToFence" | "revisedThenRevived" | "withdrawn" | "proposal", Stop>;
  let regranted: string, stepped: Stop; // `stepped` is revived like `revived`, for the proposed step
  let before4363: Json, receipt: Json;

  const paused = async (sql: string) => {
    // Both scripts require the Roam owner paused: no worker and no request is in flight.
    await w.root.all("UPDATE public.feature_flags SET enabled=false WHERE flag='shared_moments_enabled'");
    await w.script(sql);
    await w.root.all("UPDATE public.feature_flags SET enabled=true WHERE flag='shared_moments_enabled'");
  };
  const stored = async (x: Stop) => (await w.root.all<Json>(`SELECT l.people<@l.consented AS approved, (SELECT array_agg(CASE WHEN c=l.booker THEN 'booker' ELSE 'guest' END ORDER BY n) FROM unnest(l.consented) WITH ORDINALITY u(c,n)) AS approval_order, l.roster_revision IS NULL AS no_revision, l.receipt,
      (SELECT count(*)::int FROM public.roam_delegations d WHERE d.link=l.id AND d.review=j.review) AS grants, j.state AS job, j.lease IS NULL AS unleased, j.receipt AS job_receipt,
      (SELECT count(*)::int FROM public.roam_coord_operations z WHERE z.link=l.id) AS operations
    FROM public.roam_trip_links l LEFT JOIN public.roam_core_jobs j ON j.link=l.id WHERE l.id=$1`, [x.link]))[0]!;
  const report = async () => {
    await w.root.all("BEGIN TRANSACTION READ ONLY");
    try { return Object.fromEntries((await w.root.all<Json>(REPORT)).map((row) => [row.link, row])); }
    finally { await w.root.all("ROLLBACK"); }
  };

  before(async () => {
    w = await bookingOwnerWorld("legacy"); r = await roamWorld(w);
    // First, because this rollback closes every queued job.
    await paused(rollback(4434));
    // Work that exists when the rollback is taken: one request made, one dispatch queued.
    s.submitted = await r.stop(); s.pending = await r.stop();
    assert.equal(await (await r.worker(s.submitted)).run(), "submitted");
    receipt = (await s.submitted.durable()).jobs[0]!.receipt;
    before4363 = { submitted: await stored(s.submitted), pending: await stored(s.pending) };
    for (const sql of [rollback(4432), ...rollbackAbove(4391)]) await paused(sql); // 4363 asks for the receipt of 4432, if there is one
    await paused(HOLD_ROLLBACK);
    await paused(RETIRE_ROLLBACK);
    await paused(ROLLBACK);

    // Grants written by the owner 4363 replaced.
    s.continuous = await r.stop();
    for (const key of ["revived", "revivedToFence"] as const) {
      s[key] = await r.stop();
      assert.equal((await s[key].action(s[key].guest, "revoke")).myConsent, false);
      assert.equal((await s[key].durable()).delegations, 1, "that owner left the grant in place at a withdrawal");
      assert.equal((await s[key].action(s[key].guest, "consent", { checkpoint: 1 })).consentCount, 2);
    }
    // A member left the trip and rejoined (4343 recorded a roster revision and removed the grant), the party
    // approved and the booker delegated again, and only then did a member withdraw and approve again.
    const x = s.revisedThenRevived = await r.stop();
    const membership = (status: string) => w.root.all("UPDATE public.trip_members SET status=$3 WHERE trip_id=$1 AND user_id=$2", [x.trip, x.guest, status]);
    await membership("removed");
    assert.deepEqual([(await stored(x)).no_revision, (await x.durable()).delegations], [false, 0], "4343 recorded the roster change");
    await membership("accepted");
    assert.equal((await x.action(x.guest, "consent", { checkpoint: 1 })).consentCount, 2);
    regranted = (await x.enqueue()).operation;
    assert.notEqual(regranted, x.operation);
    const revision = await w.root.one("SELECT roster_revision FROM public.roam_trip_links WHERE id=$1", [x.link]);
    assert.equal((await x.action(x.guest, "revoke")).myConsent, false);
    assert.equal((await x.action(x.guest, "consent", { checkpoint: 1 })).consentCount, 2);
    assert.deepEqual([await w.root.one("SELECT roster_revision FROM public.roam_trip_links WHERE id=$1", [x.link]), (await x.durable()).delegations], [revision, 1],
      "that owner changed neither the revision nor the grant at the withdrawal");

    s.withdrawn = await r.stop();
    assert.equal((await s.withdrawn.action(s.withdrawn.guest, "revoke")).myConsent, false);
    s.proposal = await r.stop({ enqueue: false }); stepped = await r.stop(); assert.equal((await stepped.action(stepped.guest, "revoke")).myConsent, false); assert.equal((await stepped.action(stepped.guest, "consent", { checkpoint: 1 })).consentCount, 2);
    await paused(MIGRATION);
    await paused(RETIRE_MIGRATION);
    await paused(HOLD_MIGRATION);
  });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { await w?.close(); });

  it("the drained rollback and reapply leave the made request and the queued dispatch exactly as they were", async () => {
    assert.deepEqual(await stored(s.submitted), before4363.submitted);
    assert.deepEqual(await stored(s.pending), before4363.pending);
    assert.deepEqual((await s.submitted.request())?.outcome, receipt);
    assert.equal(await (await r.worker(s.submitted)).run(), "idle");
    // The queued dispatch runs after the restart, once.
    assert.equal(await (await r.worker(s.pending)).run(), "submitted");
    assert.equal((await s.pending.request())?.outcome.outcome, "pending");
    assert.equal(await (await r.worker(s.pending)).run(), "idle");
  });

  it("the cutover fences what it can prove is not approved, and nothing else", async () => {
    for (const x of [s.withdrawn, s.proposal]) {
      const row = await stored(x);
      assert.deepEqual([row.no_revision, row.grants, row.receipt], [false, 0, null]);
    }
    assert.equal(await (await r.worker(s.withdrawn)).run(), "needs_review");
    assert.equal(await s.withdrawn.request(), null);
  });

  it("a grant revived by withdraw-then-reapprove is stored exactly like one whose approval never lapsed", async () => {
    const continuous = await stored(s.continuous), revived = await stored(s.revived);
    assert.deepEqual(revived, continuous);
    // Even the order of approvals is the same: a member who approves again is appended, as a first approval is.
    assert.deepEqual(continuous, { approved: true, approval_order: ["booker", "guest"], no_revision: true, receipt: null, grants: 1, job: "queued", unleased: true, job_receipt: null, operations: 0 });
  });

  it("the report names those rows, classes the rest by what is recorded, and writes nothing", async () => {
    // A link whose dispatch the owner refused: the outing ended while it was in transit. Its receipt is a refusal, not a request.
    const refused = await r.stop(), hold = gate(), held = r.ownerFault(refused.link, "execute", { hold: hold.opened });
    const run = (await r.worker(refused)).run(); run.catch(() => {});
    await held.arrived();
    assert.equal((await refused.hostAction("end")).outcome, "ended");
    hold.open();
    assert.equal(await run, "submitted");
    assert.deepEqual([(await refused.request())?.outcome.requestId, (await refused.durable()).parties], [null, []], "the owner's answer names no request and nobody is seated");
    const rows = await report();
    assert.deepEqual([rows[refused.link]!.class, rows[refused.link]!.receipt_outcome, rows[refused.link]!.job], ["refused", "ended", "submitted"]);
    assert.deepEqual([rows[s.submitted.link]!.receipt_outcome, rows[s.pending.link]!.receipt_outcome, rows[s.continuous.link]!.receipt_outcome], ["pending", "pending", null]);
    const classes = Object.fromEntries(Object.entries(s).map(([name, x]) => [name, rows[x.link]?.class]));
    assert.deepEqual(classes, { submitted: "submitted", pending: "submitted", continuous: "consent_history_not_recorded", revived: "consent_history_not_recorded",
      revivedToFence: "consent_history_not_recorded", revisedThenRevived: "consent_history_not_recorded", withdrawn: "not_delegated", proposal: "not_delegated" });
    assert.deepEqual([rows[s.revived.link]!.job, rows[s.revived.link]!.operation, rows[s.revived.link]!.grant_unexpired, rows[s.revived.link]!.revision_recorded], ["queued", null, true, false]);
    // A recorded revision settles nothing: this link has one from before 4363 and a withdrawal after it that left no trace.
    assert.deepEqual([rows[s.revisedThenRevived.link]!.revision_recorded, rows[s.revisedThenRevived.link]!.grant_unexpired], [true, true]);
    // A grant given under 4363 after a recorded withdrawal reads the same way, because nothing dates either.
    // That is why the list is a reconciliation list only in the drained window of the cutover.
    assert.equal((await s.withdrawn.action(s.withdrawn.guest, "consent", { checkpoint: 1 })).consentCount, 2);
    assert.equal((await s.withdrawn.enqueue()).state, "queued");
    const later = (await report())[s.withdrawn.link]!;
    assert.deepEqual([later.class, later.revision_recorded], ["consent_history_not_recorded", true]);
    console.log(`# roam legacy grants report | ${Object.entries(classes).map(([k, v]) => `${k}=${v}`).join(" | ")}`);
  });

  it("left alone, the revived grant dispatches; fenced with the cutover's own statement, it waits for the booker and keeps every approval", async () => {
    // Course A: no reconciliation. The current owner accepts the stored review.
    assert.equal(await (await r.worker(s.revived)).run(), "submitted");
    assert.equal((await s.revived.request())?.outcome.outcome, "pending");

    // Course B: the statement 4363 runs for links it can prove unapproved, applied to an undecidable one.
    const x = s.revivedToFence, old = x.operation;
    assert.deepEqual(await r.service.one("SELECT public.roam_coordinate($1,$2,'undelegate','{}') v", [x.booker, x.link]), { delegated: false });
    const fenced = await stored(x);
    assert.deepEqual([fenced.approved, fenced.no_revision, fenced.grants, fenced.receipt], [true, false, 0, null]);
    assert.equal(await (await r.worker(x)).run(), "needs_review");
    assert.equal(await x.request(), null);
    // The members' approvals were not touched; only the booker's grant must be given again.
    const fresh = await x.enqueue();
    assert.equal(fresh.state, "queued");
    assert.notEqual(fresh.operation, old);
    assert.equal(await (await r.worker(x)).run(), "submitted");
    assert.equal((await x.request())?.outcome.outcome, "pending");
    // The grant with an earlier roster revision behaves as the other revived grant does: left alone, it dispatches.
    const y = s.revisedThenRevived;
    const results = [] as string[];
    for (let n = 0; n < 2; n++) results.push(await (await r.worker(y)).run());
    assert.deepEqual(results.sort(), ["needs_review", "submitted"], "the job from before the roster change is spent; the re-granted one dispatches");
    assert.equal((await y.request())?.outcome.outcome, "pending");
    assert.deepEqual((await y.durable()).jobs.find((j) => j.operation === regranted)!.state, "submitted");
    // Neither course touched the request made before the cutover.
    assert.deepEqual((await s.submitted.request())?.outcome, receipt);
  });

  // Last: the step ends every unsent grant in this database.
  it("with 4432 after 4363, the revived grant sends nothing and every approval is kept (D8-1, D13-1)", async () => {
    assert.equal((await stepped.durable()).delegations, 1, "4363 skipped it");
    const made = await s.submitted.durable();
    await paused(migration(4432));
    assert.equal(await (await r.worker(stepped)).run(), "needs_review");
    assert.equal(await stepped.request(), null);
    const row = await stored(stepped);
    assert.deepEqual([row.approved, row.grants, row.receipt], [true, 0, null]);
    assert.deepEqual(await s.submitted.durable(), made);
  });
});

/** Full 4343 reapply, including its closing repair. Test data and the
 * historical membership transition exist only in this disposable clone. */
describe("Roam trip access across the 4343 cutover", { skip: !HAVE_DB }, () => {
  let w: World, r: RoamWorld;
  const down = file("db/rollback/2026-12-16-4343-roam-trip-access-rollback.sql");
  const up = file("artifacts/api-server/src/migrations/4343_roam_trip_access.sql");
  before(async () => { w = await bookingOwnerWorld("access4343"); r = await roamWorld(w); });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { await w?.close(); });

  const pause = (value: boolean) => w.root.all("UPDATE public.feature_flags SET enabled=$1 WHERE flag='shared_moments_enabled'", [!value]);
  const revision = (s: Stop) => w.root.one<string | null>("SELECT roster_revision FROM public.roam_trip_links WHERE id=$1", [s.link]);
  const restrict = (s: Stop, retained: boolean) => w.root.all(
    "UPDATE public.trip_members SET permissions=$3::jsonb WHERE trip_id=$1 AND user_id=$2 RETURNING user_id",
    [s.trip,s.guest,retained ? {access:"retained_record_only"} : {}]);
  async function verifyPrivateHelpers() {
    const signatures = [
      "public.roam_forget_member_consent(uuid,uuid)", "public.roam_revoke_member()",
      "public.trail_dispatch_current(uuid,uuid,uuid,uuid,text)",
      "public.trail_dispatch_digest(public.trail_mixed_recoveries,text,jsonb,jsonb)",
    ];
    for (const signature of signatures) {
      const grants = await w.root.all(`SELECT p.prosecdef AS definer,
        has_function_privilege('anon',p.oid,'EXECUTE') AS anon,
        has_function_privilege('authenticated',p.oid,'EXECUTE') AS app,
        has_function_privilege('service_role',p.oid,'EXECUTE') AS service,
        EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
          WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS everyone
        FROM pg_proc p WHERE p.oid=to_regprocedure($1)`, [signature]);
      assert.deepEqual(grants,[{definer:signature==="public.roam_revoke_member()",anon:false,app:false,service:false,everyone:false}],signature);
    }
  }
  it("the roster and paired dispatch helpers stay private to their owners", verifyPrivateHelpers);

  it("history-only access ends the guest's approval and the coordinator grant even if access returns", async () => {
    const s = await r.stop();
    const before = await s.durable();
    assert.equal(before.delegations,1);
    assert.equal((await restrict(s,true)).length,1);
    const restricted = await s.durable();
    assert.deepEqual([restricted.consented,restricted.delegations,restricted.seats],[[s.booker],0,0]);
    assert.ok(await revision(s));
    assert.equal(await w.root.one("SELECT public.trip_reservation_participant($1,$2)",[s.guest,s.trip]),false);
    await restrict(s,false);
    assert.equal(await w.root.one("SELECT public.trip_reservation_participant($1,$2)",[s.guest,s.trip]),true);
    assert.deepEqual((await s.durable()).consented,[s.booker]);
    assert.equal(await (await r.worker(s)).run(),"needs_review");
    assert.equal(await s.request(),null);
  });

  it("a paused rollback preserves work and reapply removes only the inaccessible outstanding grant", async () => {
    // First, because this rollback closes every queued job.
    await pause(true); await w.script(rollback(4434)); await pause(false);
    const restricted = await r.stop(), queued = await r.stop(), sent = await r.stop();
    assert.equal(await (await r.worker(sent)).run(),"submitted");
    const sentBefore = await sent.durable(), queuedBefore = await queued.durable();
    assert.ok(sentBefore.jobs[0]!.receipt);
    assert.equal(queuedBefore.jobs[0]!.state,"queued");
    // Leaving a trip (4440, and 4441 on it) counts on 4343, so it comes off first and goes back last.
    await assert.rejects(w.script(down), /Roll back 4440 before 4343/);
    await w.script("ROLLBACK");
    for (const step of LEAVE_ROLLBACKS) await w.script(step);
    await assert.rejects(w.script(down), /Pause the Roam owner/);
    await w.script("ROLLBACK");
    await pause(true);
    for (const sql of [rollback(4432), ...rollbackAbove(4391)]) await w.script(sql);
    await w.script(HOLD_ROLLBACK);
    await w.script(RETIRE_ROLLBACK);
    await w.script(ROLLBACK);
    await w.script(down);

    // Reproduce a pre-4343 record in the isolated historical fixture. The
    // trigger is restored before the migration and no worker runs while paused.
    await w.script("BEGIN; ALTER TABLE public.trip_members DISABLE TRIGGER roam_revoke_member");
    try {
      assert.equal((await restrict(restricted,true)).length,1);
      await w.script("ALTER TABLE public.trip_members ENABLE TRIGGER roam_revoke_member; COMMIT");
    } catch (error) { await w.script("ROLLBACK"); throw error; }
    const count = () => w.root.one<number>(`SELECT count(*)::int FROM public.roam_trip_links l
      JOIN public.trip_plan_items p ON p.id=l.stop_id
      WHERE l.id=ANY($1::uuid[]) AND EXISTS (SELECT FROM unnest(l.consented) person
        WHERE NOT public.trip_reservation_participant(person,p.trip_id))`,[[restricted.link,queued.link,sent.link]]);
    assert.equal(await count(),1);
    assert.equal(await revision(restricted),null);
    assert.equal((await restricted.durable()).delegations,1);
    assert.deepEqual((await queued.durable()).jobs,queuedBefore.jobs);
    assert.deepEqual((await sent.durable()).jobs,sentBefore.jobs);
    await w.script(up);
    assert.equal(await count(),0);
    assert.ok(await revision(restricted));
    const repaired = await restricted.durable();
    assert.deepEqual([repaired.consented,repaired.delegations],[[restricted.booker],0]);
    await w.script(MIGRATION);
    await w.script(RETIRE_MIGRATION);
    await w.script(HOLD_MIGRATION);
    for (const step of LEAVE_MIGRATIONS) await w.script(step);
    await verifyPrivateHelpers();
    await pause(false);
    assert.deepEqual(await sent.durable(),sentBefore);
    assert.deepEqual(await queued.durable(),queuedBefore);
    assert.equal(await (await r.worker(sent)).run(),"idle");
    assert.equal(await (await r.worker(restricted)).run(),"needs_review");
    assert.equal(await restricted.request(),null);
    assert.equal(await (await r.worker(queued)).run(),"submitted");
    assert.equal(await (await r.worker(queued)).run(),"idle");
    assert.equal((await queued.request())?.outcome.outcome,"pending");
  });
});
