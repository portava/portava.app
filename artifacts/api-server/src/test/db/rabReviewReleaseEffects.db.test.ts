/**
 * Released Rent-a-Buddy reviews: the reviewer's trust event and the reviewee's
 * top_rated_buddy stamp must follow DISCLOSURE, whichever path disclosed the
 * review — the blind-period timer (rab_release_due_reviews, run by the
 * sweeper), a cleared pair under moderation, or a resolved hold — exactly once,
 * and never before disclosure.
 *
 * Executed database behaviour: the real 4210/4310 functions and triggers, the
 * review-effects receipt migration 4380_rab_review_release_effects (applied by the chain), TrustEventService.recordTrustEvent and StampAwardEngine.awardStamp,
 * through the psql adapter as service_role. The service clock is PostgreSQL's
 * own; only each fixture's deadline moves around it, as rabAppointmentBridge does.
 * Simulated: process crashes and lost replies (an adapter wrapper that fails a
 * named call once) and worker overlap (a lease forced to expire).
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { before, describe, it } from "node:test";
import { HAVE_DB, atEnd, currentDatabaseUrl, exec, idList, keepOnlyTheseRows, rows, scalar, seedUser } from "./localDb.js";
import { creatorPsqlClient, lit, pgError } from "./creatorLedgerPsqlClient.js";
import { psql } from "./localDb.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
const FLAGS = { trust_engine_enabled: true, stamp_system_v2_enabled: true };

/** The PostgREST-shaped client, with RPC arguments typed by the function (not forced to jsonb). */
function client(flags: Record<string, boolean> = FLAGS): any {
  const db = creatorPsqlClient({ flags });
  db.rpc = async (fn: string, args: Record<string, unknown> = {}) => {
    if (!/^[a-z_][a-z0-9_]*$/.test(fn)) throw new Error("bad rpc name");
    const named = Object.entries(args).map(([k, v]) => `${k} => ${lit(v)}`).join(", ");
    const r = psql(`\\set VERBOSITY verbose\nSET LOCAL ROLE service_role;\nSELECT row_to_json(x)::text FROM (SELECT public.${fn}(${named}) AS r) x;`, { single: true });
    if (r.status !== 0) return { data: null, error: pgError(r.stderr) };
    return { data: JSON.parse(r.stdout.trim()).r, error: null };
  };
  return db;
}

/** Fail the first call matching `match` — before it runs ("crash") or after it ran ("lost reply"). */
function failingOnce(db: any, match: (fn: string, args: any) => boolean, when: "before" | "after"): any {
  let armed = true;
  const rpc = db.rpc;
  return Object.assign(Object.create(db), {
    from: db.from.bind(db),
    rpc: async (fn: string, args: any) => {
      if (armed && match(fn, args)) {
        armed = false;
        if (when === "after") await rpc(fn, args);
        throw new Error("simulated interruption");
      }
      return rpc(fn, args);
    },
  });
}

/** One sweeper pass over review publication, as tickOnce runs it. */
async function tick(db: any): Promise<void> {
  const sweeper: any = await import("../../lib/rentBuddyRequestSweeper.js");
  if (typeof sweeper.publishDueReviews === "function") return sweeper.publishDueReviews(db);
  // The candidate's tickOnce: publication only.
  const r = await db.rpc("rab_release_due_reviews", {});
  if (r.error) throw new Error(r.error.message);
}

async function routes(): Promise<any> { return import("../../routes/rentABuddy.js"); }

interface World { market: string; policy: string; buddyUser: string; buddyProfile: string; users: string[]; bookings: string[] }
const worlds: World[] = [];

function world(): World {
  const w: World = { market: `fx-${randomUUID().slice(0, 8)}`, policy: randomUUID(), buddyUser: seedUser("rabbuddy"),
    buddyProfile: randomUUID(), users: [], bookings: [] };
  w.users.push(w.buddyUser);
  exec(`SET LOCAL session_replication_role = replica;
    INSERT INTO rab_review_policies(id,market,service,version,approval_reference,effective_from,release_on_pair,delay_seconds)
      VALUES('${w.policy}','${w.market}','fixture-service','rab-review-v1.0','local exercise only','2040-01-01Z',true,604800);
    INSERT INTO rent_buddy_profiles(id,user_id,city) VALUES('${w.buddyProfile}','${w.buddyUser}','${w.market}');`, { single: true });
  worlds.push(w);
  return w;
}

/** A served booking; approved reviews still inside their blind period. */
function served(w: World, opts: { traveler?: string; travelerRating?: number; buddyRating?: number } = {}) {
  const traveler = opts.traveler ?? seedUser("rabtraveler");
  if (!w.users.includes(traveler)) w.users.push(traveler);
  const booking = randomUUID();
  w.bookings.push(booking);
  const ids = { booking, traveler, travelerReview: randomUUID(), buddyReview: randomUUID() };
  const review = (id: string, reviewer: string, reviewee: string, role: string, rating: number) =>
    `INSERT INTO rent_buddy_reviews(id,booking_id,reviewer_id,reviewee_id,role,rating,body,is_public,moderation_status,
       rab_served_from,rab_served_until,rab_policy_id,blind_until)
     VALUES('${id}','${booking}','${reviewer}','${reviewee}','${role}',${rating},'private words ${id.slice(0, 4)}',false,'approved',
       now()-interval '1 day 1 hour',now()-interval '1 day','${w.policy}',now()-interval '1 day'+interval '7 days');`;
  exec(`SET LOCAL session_replication_role = replica;
    INSERT INTO rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,duration_h,city,category,status,completed_at)
      VALUES('${booking}','${w.buddyProfile}','${traveler}',current_date-1,1,'${w.market}','fixture-service','completed',now()-interval '1 day');
    ${opts.travelerRating ? review(ids.travelerReview, traveler, w.buddyUser, "traveler", opts.travelerRating) : ""}
    ${opts.buddyRating ? review(ids.buddyReview, w.buddyUser, traveler, "buddy", opts.buddyRating) : ""}`, { single: true });
  return ids;
}

const due = (reviewId: string) => exec(`UPDATE rent_buddy_reviews SET blind_until=now()-interval '1 second' WHERE id='${reviewId}'`);
const leaseExpired = (reviewId: string) => exec(`UPDATE rab_review_effects SET retry_at=now()-interval '1 second',lease_until=now()-interval '1 second' WHERE review_id='${reviewId}'`);
const trust = (reviewId: string) => rows<{ user_id: string; event_type: string; delta: number; category: string }>(
  `SELECT user_id,event_type,delta::int AS delta,category FROM trust_events WHERE source_type='review' AND source_id='${reviewId}'`);
const stamps = (user: string) => Number(scalar(`SELECT count(*) FROM user_stamps s JOIN stamp_definitions d ON d.id=s.stamp_definition_id
  WHERE s.user_id='${user}' AND d.slug='top_rated_buddy' AND NOT s.is_revoked`));
const passport = (user: string) => JSON.parse(scalar(`SELECT rab_passport_service_reviews('${user}')::text`)!);
const isPublic = (reviewId: string) => scalar(`SELECT is_public FROM rent_buddy_reviews WHERE id='${reviewId}'`) === "t";

describe("RAB released review effects", { skip }, () => {
  // The full baseline can already contain the inactive definition. Exercise
  // both policies on the disposable database and leave its original state intact.
  let originalActive: string | null;
  before(() => {
    originalActive = scalar("SELECT is_active FROM stamp_definitions WHERE slug='top_rated_buddy'");
    atEnd("the reviews", () => {
      const users = idList(worlds.flatMap((w) => w.users)), bookings = idList(worlds.flatMap((w) => w.bookings));
      // Keep cascades enabled for dispatch receipts and delivery attempts.
      // An attempt may have a null notification_id and only a profile FK.
      return `DELETE FROM public.notifications WHERE user_id IN (${users});
        DELETE FROM public.notification_delivery_attempts WHERE user_id IN (${users});
        SET LOCAL session_replication_role = replica;
        DELETE FROM rab_review_effects WHERE review_id IN (SELECT id FROM rent_buddy_reviews WHERE booking_id IN (${bookings}));
        DELETE FROM rab_review_appeals WHERE review_id IN (SELECT id FROM rent_buddy_reviews WHERE booking_id IN (${bookings}));
        DELETE FROM rent_buddy_reviews WHERE booking_id IN (${bookings});
        DELETE FROM rent_buddy_bookings WHERE id IN (${bookings});
        DELETE FROM trust_events WHERE user_id IN (${users});
        DELETE FROM user_stamps WHERE user_id IN (${users});
        DELETE FROM stamp_award_events WHERE user_id IN (${users});
        DELETE FROM rent_buddy_profiles WHERE user_id IN (${users});
        DELETE FROM rab_review_policies WHERE market IN (${idList(worlds.map((w) => w.market))});
        DELETE FROM profiles WHERE id IN (${users});
        DELETE FROM auth.users WHERE id IN (${users});
        ${originalActive === null
          ? "DELETE FROM stamp_definitions WHERE slug='top_rated_buddy'"
          : "UPDATE stamp_definitions SET is_active=" + (originalActive === "t" ? "true" : "false") + " WHERE slug='top_rated_buddy'"};
        DO $$BEGIN IF EXISTS(SELECT 1 FROM public.notification_delivery_attempts WHERE user_id IN (${users})) THEN RAISE EXCEPTION 'a delivery attempt was left behind'; END IF; END$$;`;
    });
    keepOnlyTheseRows("universal_stamp_catalog"); // the first award of a stamp makes its entry and a job for its picture, which goes along
    exec(`INSERT INTO stamp_definitions(slug,name,stamp_type,category,rarity,is_active,is_repeatable)
      VALUES('top_rated_buddy','Top Rated Buddy','rent_buddy','rent_buddy','rare',true,false) ON CONFLICT (slug) DO UPDATE SET is_active = true`);
  });

  it("an inactive definition with three published reviews earns no stamp but preserves reviewer credit", async () => {
    const db = client(), w = world();
    exec("UPDATE stamp_definitions SET is_active=false WHERE slug='top_rated_buddy'");
    try {
      const reviews = Array.from({ length: 3 }, () => served(w, { travelerRating: 5 }).travelerReview);
      for (const id of reviews) due(id);
      for (let i = 0; i < reviews.length; i++) await tick(db);
      assert.equal(passport(w.buddyUser).asBuddy, 3);
      for (const id of reviews) assert.equal(trust(id).length, 1);
      assert.equal(stamps(w.buddyUser), 0);
      assert.equal(scalar(`SELECT count(*) FROM rab_review_effects WHERE review_id IN
        (${reviews.map(lit).join(",")}) AND last_outcome='passport_definition_inactive' AND completed_at IS NOT NULL`), "3");
    } finally {
      exec("UPDATE stamp_definitions SET is_active=true WHERE slug='top_rated_buddy'");
    }
  });

  it("timer publication credits the reviewer and the stamp threshold exactly as moderation does", async () => {
    const db = client();
    const w = world();
    const a = served(w, { travelerRating: 5 }), b = served(w, { travelerRating: 5 }), c = served(w, { travelerRating: 5 });

    // Moments before the deadline: nothing is disclosed through any surface.
    exec(`UPDATE rent_buddy_reviews SET blind_until=now()+interval '1 minute' WHERE id='${a.travelerReview}'`);
    await tick(db);
    assert.equal(isPublic(a.travelerReview), false);
    assert.deepEqual(trust(a.travelerReview), []);
    assert.equal(passport(w.buddyUser).asBuddy, 0);
    assert.equal(scalar(`SELECT review_count FROM rent_buddy_profiles WHERE id='${w.buddyProfile}'`), "0");

    due(a.travelerReview); due(b.travelerReview);
    await tick(db);
    assert.equal(isPublic(a.travelerReview) && isPublic(b.travelerReview), true, "the timer published both");
    for (const [id, who] of [[a.travelerReview, a.traveler], [b.travelerReview, b.traveler]] as const) {
      assert.deepEqual(trust(id), [{ user_id: who, event_type: "rent_buddy_positive_review", delta: 4, category: "community_value" }],
        "the reviewer earns once for a published review");
    }
    assert.equal(stamps(w.buddyUser), 0, "two published reviews are below the top_rated_buddy threshold");

    due(c.travelerReview);
    await tick(db);
    await tick(db);
    assert.equal(trust(c.travelerReview).length, 1);
    assert.equal(stamps(w.buddyUser), 1, "the third published review qualifies the buddy");
    assert.equal(trust(a.travelerReview).length + trust(b.travelerReview).length, 2, "replays add nothing");
  });

  it("moderation of a cleared pair credits each reviewer (the reference the timer must match)", async () => {
    const db = client();
    const m = world();
    const pair = served(m, { travelerRating: 5, buddyRating: 5 });
    exec(`UPDATE rent_buddy_reviews SET moderation_status='pending_moderation' WHERE booking_id='${pair.booking}'`);
    exec(`UPDATE rent_buddy_reviews SET moderation_status='approved' WHERE booking_id='${pair.booking}'`);
    await (await routes()).applyReleasedBuddyReviews(db, pair.booking);
    assert.deepEqual(trust(pair.travelerReview), [{ user_id: pair.traveler, event_type: "rent_buddy_positive_review", delta: 4, category: "community_value" }]);
    assert.deepEqual(trust(pair.buddyReview), [{ user_id: m.buddyUser, event_type: "rent_buddy_positive_review", delta: 4, category: "community_value" }]);
  });

  it("does not credit a review hidden, rejected or held before delivery, and delivers once it is disclosed again", async () => {
    const db = client();
    const w = world();
    const rejected = served(w, { travelerRating: 5 });
    const held = served(w, { travelerRating: 5 });
    due(rejected.travelerReview); due(held.travelerReview);
    // Published by the timer, then withdrawn before any worker delivered effects.
    assert.equal(Number(scalar(`SELECT rab_release_due_reviews()`)) >= 2, true);
    exec(`UPDATE rent_buddy_reviews SET is_public=false,moderation_status='rejected' WHERE id='${rejected.travelerReview}'`);
    const hold = scalar(`SELECT rab_hold_review('${w.buddyUser}','${held.travelerReview}','delivered_segment','fixture partial service')`)!;
    assert.equal(isPublic(held.travelerReview), false, "a partial-service hold withdraws disclosure");
    await tick(db);
    assert.deepEqual(trust(rejected.travelerReview), []);
    assert.deepEqual(trust(held.travelerReview), []);
    assert.equal(passport(w.buddyUser).asBuddy, 0);
    assert.equal(scalar(`SELECT review_count FROM rent_buddy_profiles WHERE id='${w.buddyProfile}'`), "0");

    exec(`SELECT rab_decide_review_appeal('${w.buddyUser}','${hold}',true,'fixture service verified')`);
    assert.equal(isPublic(held.travelerReview), true);
    await tick(db);
    assert.equal(trust(held.travelerReview).length, 1, "the cleared hold is delivered");
    assert.deepEqual(trust(rejected.travelerReview), [], "the rejection stays uncredited");
  });

  it("survives a crash after publication and lost replies around the trust stage, applying each effect once", async () => {
    const w = world();
    const r = [served(w, { travelerRating: 5 }), served(w, { travelerRating: 5 }), served(w, { travelerRating: 5 })];
    r.forEach((x) => due(x.travelerReview));
    const base = client();
    // 1. Publication commits, then the process dies before delivering anything.
    await assert.rejects(tick(failingOnce(base, (fn) => fn === "rab_claim_review_effects", "before")));
    assert.equal(r.every((x) => isPublic(x.travelerReview)), true);
    // 2. After restart the trust event commits but its acknowledgement reply is lost.
    await tick(failingOnce(base, (fn, a) => fn === "rab_settle_review_effect" && a.p_stage === "trust", "after")).catch(() => {});
    // 3. A trust write lands but the process dies before acknowledging it.
    await tick(failingOnce(base, (fn, a) => fn === "rab_settle_review_effect" && a.p_stage === "trust", "before")).catch(() => {});
    // 4. The Passport owner is briefly unavailable.
    await tick(failingOnce(base, (fn) => fn === "rab_passport_service_reviews", "before")).catch(() => {});
    for (let i = 0; i < 4; i++) {
      r.forEach((x) => leaseExpired(x.travelerReview));
      await tick(base);
    }
    for (const x of r) assert.equal(trust(x.travelerReview).length, 1, "one trust credit per review");
    assert.equal(stamps(w.buddyUser), 1, "one stamp");
    const receipts = rows<{ completed: boolean; last_outcome: string }>(`SELECT completed_at IS NOT NULL AS completed,last_outcome
      FROM rab_review_effects WHERE review_id IN (${r.map((x) => `'${x.travelerReview}'`).join(",")})`);
    assert.equal(receipts.length, 3);
    assert.equal(receipts.every((x) => x.completed), true, "no work is left behind");
    for (const x of receipts) assert.match(x.last_outcome, /^[a-z_]+$/, "diagnostics are classifications, not content or identifiers");
  });

  it("lets concurrent workers and an overlapping stale worker apply each effect once", async () => {
    const w = world();
    const r = [served(w, { travelerRating: 5 }), served(w, { travelerRating: 5 }), served(w, { travelerRating: 5 })];
    r.forEach((x) => due(x.travelerReview));
    exec(`SELECT rab_release_due_reviews()`);

    // Two database sessions claiming at the same time never receive the same
    // review, and never hold two reviews of one reviewee (the stamp is per person).
    const w2 = world();
    const other = served(w2, { travelerRating: 5 });
    due(other.travelerReview);
    exec(`SELECT rab_release_due_reviews()`);
    const bookings = [...r.map((x) => x.booking), other.booking];
    const claimer = () => new Promise<string[]>((resolve, reject) => {
      const p = spawn("psql", ["-X", "-q", "-At", currentDatabaseUrl()], { stdio: ["pipe", "pipe", "pipe"] });
      let out = "", err = "";
      p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d));
      p.on("close", (code) => (code === 0 ? resolve(out.split("\n").filter(Boolean)) : reject(new Error(err))));
      p.stdin.end(`BEGIN; SET LOCAL ROLE service_role;
        ${bookings.map((b) => `SELECT rab_claim_review_effects('${b}')->>'reviewId';`).join("\n")}
        SELECT pg_sleep(0.5); COMMIT;`);
    });
    const [one, two] = await Promise.all([claimer(), claimer()]);
    const claimed = [...one!, ...two!];
    assert.equal(new Set(claimed).size, claimed.length, "no review claimed twice");
    assert.equal(claimed.filter((id) => r.some((x) => x.travelerReview === id)).length, 1, "one live claim for the first buddy");
    assert.deepEqual(claimed.filter((id) => id === other.travelerReview), [other.travelerReview], "the second buddy progresses in parallel");

    // A worker whose lease expired mid-delivery overlaps the worker that took over.
    [...r, other].forEach((x) => leaseExpired(x.travelerReview));
    const stale = client();
    const staleClaim = await stale.rpc("rab_claim_review_effects", { p_booking: r[0]!.booking });
    assert.equal(staleClaim.data?.reviewId, r[0]!.travelerReview, "the stale worker holds a real claim");
    leaseExpired(r[0]!.travelerReview);
    const mod = await routes();
    await Promise.all([tick(client()), tick(client())]);
    await mod.deliverReleasedReviewEffect(stale, staleClaim.data);
    for (const x of [...r, other]) assert.equal(trust(x.travelerReview).length, 1, "one trust credit per review");
    assert.equal(stamps(w.buddyUser), 1, "one stamp");
    assert.equal(stamps(w2.buddyUser), 0, "one review is below the threshold");
  });
  it("does not credit a review withdrawn between its claim and the credit, and credits it once if disclosed again", async () => {
    const w = world();
    const x = served(w, { travelerRating: 5 });
    due(x.travelerReview);
    exec(`SELECT rab_release_due_reviews()`);
    const db = client();
    const claim = await db.rpc("rab_claim_review_effects", { p_booking: x.booking });
    assert.equal(claim.data?.reviewId, x.travelerReview);
    // Moderation withdraws it while the worker holds the claim.
    exec(`UPDATE rent_buddy_reviews SET is_public=false,moderation_status='rejected' WHERE id='${x.travelerReview}'`);
    assert.equal(await (await routes()).deliverReleasedReviewEffect(db, claim.data), "deferred");
    assert.deepEqual(trust(x.travelerReview), []);
    assert.equal(scalar(`SELECT last_outcome FROM rab_review_effects WHERE review_id='${x.travelerReview}'`), "trust_withdrawn");
    // Disclosed again (moderation restored): owed, delivered once.
    exec(`UPDATE rent_buddy_reviews SET moderation_status='approved' WHERE id='${x.travelerReview}'`);
    assert.equal(isPublic(x.travelerReview), true);
    leaseExpired(x.travelerReview);
    await tick(db); await tick(db);
    assert.equal(trust(x.travelerReview).length, 1);
  });

  it("does not credit a review withdrawn after the last eligibility read, at the trust insert itself", async () => {
    const w = world();
    const x = served(w, { travelerRating: 5 });
    due(x.travelerReview);
    exec(`SELECT rab_release_due_reviews()`);
    const base = client();
    // Moderation commits the withdrawal after rab_review_effect_due said "due"
    // and before the trust row is written: the one-statement window.
    let raced = false;
    const db = Object.assign(Object.create(base), {
      rpc: base.rpc,
      from: (table: string) => {
        const q = base.from(table);
        if (table !== "trust_events" || raced) return q;
        const insert = q.insert.bind(q);
        return Object.assign(q, { insert: (row: any) => {
          raced = true;
          exec(`UPDATE rent_buddy_reviews SET is_public=false,moderation_status='rejected' WHERE id='${x.travelerReview}'`);
          return insert(row);
        } });
      },
    });
    const claim = await db.rpc("rab_claim_review_effects", { p_booking: x.booking });
    assert.equal(claim.data?.reviewId, x.travelerReview);
    assert.equal(await (await routes()).deliverReleasedReviewEffect(db, claim.data), "deferred");
    assert.ok(raced, "the withdrawal ran inside the window");
    assert.deepEqual(trust(x.travelerReview), []);
    // The database refused the credit as a policy outcome, not an outage; the
    // review is no longer claimable, so it stays owed until disclosed again.
    assert.equal(scalar(`SELECT last_outcome FROM rab_review_effects WHERE review_id='${x.travelerReview}'`), "trust_withdrawn");
    leaseExpired(x.travelerReview);
    await tick(base);
    assert.deepEqual(trust(x.travelerReview), []);
    exec(`UPDATE rent_buddy_reviews SET moderation_status='approved' WHERE id='${x.travelerReview}'`);
    assert.equal(isPublic(x.travelerReview), true);
    leaseExpired(x.travelerReview);
    await tick(base); await tick(base);
    assert.equal(trust(x.travelerReview).length, 1);
  });

  it("notifies the buddy once, only for the newly awarded stamp, across concurrent and stale deliveries", async () => {
    const w = world();
    const r = [served(w, { travelerRating: 5 }), served(w, { travelerRating: 5 }), served(w, { travelerRating: 5 })];
    r.forEach((x) => due(x.travelerReview));
    exec(`SELECT rab_release_due_reviews()`);
    // Shaped like notifyTopRatedStamp: one stored notice per (buddy, booking),
    // so a replay of the awarding booking answers "duplicate".
    const notices: Array<[string, string]> = [];
    const notify = async (_db: unknown, user: string, booking: string) => {
      if (notices.some(([u, b]) => u === user && b === booking)) return "duplicate";
      notices.push([user, booking]);
      return "sent";
    };
    const mod = await routes();
    const stale = client();
    const staleClaim = await stale.rpc("rab_claim_review_effects", { p_booking: r[2]!.booking });
    leaseExpired(r[2]!.travelerReview);
    await Promise.all([mod.applyReleasedBuddyReviews(client(), null, 50, notify), mod.applyReleasedBuddyReviews(client(), null, 50, notify)]);
    await mod.deliverReleasedReviewEffect(stale, staleClaim.data, notify);
    r.forEach((x) => leaseExpired(x.travelerReview));
    await mod.applyReleasedBuddyReviews(client(), null, 50, notify);
    assert.equal(stamps(w.buddyUser), 1);
    assert.equal(notices.length, 1, "one notice for one new stamp");
    assert.equal(notices[0]![0], w.buddyUser, "to the buddy who earned it");
  });

  it("retries a failed stamp-earned notice through the receipt and delivers it once, without re-awarding", async () => {
    const w = world();
    const r = [served(w, { travelerRating: 5 }), served(w, { travelerRating: 5 }), served(w, { travelerRating: 5 })];
    r.forEach((x) => due(x.travelerReview));
    exec(`SELECT rab_release_due_reviews()`);
    const delivered = new Set<string>();
    let attempts = 0;
    const notify = async (_db: unknown, user: string, booking: string) => {
      attempts++;
      if (attempts === 1) throw new Error("notification store unavailable");
      const key = `${user}:${booking}`;
      const fresh = !delivered.has(key);
      delivered.add(key);
      return fresh ? "sent" : "duplicate";
    };
    const mod = await routes();
    await mod.applyReleasedBuddyReviews(client(), null, 50, notify);
    assert.equal(stamps(w.buddyUser), 1, "the stamp is awarded even though its notice failed");
    assert.equal(delivered.size, 0, "the first notice attempt failed");
    const owed = scalar(`SELECT count(*) FROM rab_review_effects e JOIN rent_buddy_reviews v ON v.id=e.review_id
      WHERE v.booking_id IN (${r.map((x) => `'${x.booking}'`).join(",")}) AND e.passport_at IS NULL`);
    assert.equal(Number(owed), 1, "the passport stage of the awarding review stays owed");
    r.forEach((x) => leaseExpired(x.travelerReview));
    await mod.applyReleasedBuddyReviews(client(), null, 50, notify);
    r.forEach((x) => leaseExpired(x.travelerReview));
    await mod.applyReleasedBuddyReviews(client(), null, 50, notify);
    assert.equal(stamps(w.buddyUser), 1, "never re-awarded");
    assert.equal(delivered.size, 1, "the notice is delivered once on retry");
    assert.equal([...delivered][0]!.split(":")[0], w.buddyUser);
  });

  it("stores the real stamp-earned notice once per buddy and booking, so a retry is a duplicate", async () => {
    const w = world();
    const booking = randomUUID();
    const mod = await routes();
    const first = await mod.notifyTopRatedStamp(client(), w.buddyUser, booking);
    const again = await mod.notifyTopRatedStamp(client(), w.buddyUser, booking);
    const stored = Number(scalar(`SELECT count(*) FROM notifications WHERE user_id='${w.buddyUser}'
      AND event_type='passport.stamp_earned' AND source_id='${booking}'`));
    exec(`DELETE FROM notifications WHERE user_id='${w.buddyUser}'`);
    assert.equal(first, "sent");
    assert.equal(again, "duplicate");
    assert.equal(stored, 1, "one notice row");
  });

  it("keeps owed credits while trust is disabled, reports their age, and delivers them once when re-enabled", async () => {
    const sweeper: any = await import("../../lib/rentBuddyRequestSweeper.js");
    const w = world();
    const x = served(w, { travelerRating: 5 });
    exec(`UPDATE rent_buddy_reviews SET blind_until=now()-interval '7 hours' WHERE id='${x.travelerReview}'`);
    const off = client({ ...FLAGS, trust_engine_enabled: false });
    await sweeper.publishDueReviews(off);
    assert.deepEqual(trust(x.travelerReview), [], "nothing is credited while disabled");
    assert.equal(scalar(`SELECT last_outcome FROM rab_review_effects WHERE review_id='${x.travelerReview}'`), "trust_flag_off");
    const status = sweeper.getSweepStatus();
    assert.ok(status.reviewEffectsOwed >= 1, "the owed credit is counted");
    assert.ok(status.oldestReviewEffectAgeSeconds >= 7 * 3600, "and its age is visible");
    assert.ok(status.oldestReviewEffectAgeSeconds >= sweeper.REVIEW_EFFECTS_BACKLOG_ALERT_SECONDS, "past the alert age");
    const backlog = JSON.parse(scalar(`SELECT rab_review_effects_backlog()::text`)!);
    assert.ok(backlog.outcomes.trust_flag_off >= 1);
    assert.doesNotMatch(JSON.stringify(backlog), /[0-9a-f]{8}-[0-9a-f]{4}-|private words/, "no identifiers or content");
    // Retries back off; re-enabled, the next due attempt credits once.
    assert.equal(scalar(`SELECT retry_at > now() FROM rab_review_effects WHERE review_id='${x.travelerReview}'`), "t");
    leaseExpired(x.travelerReview);
    await sweeper.publishDueReviews(client());
    await sweeper.publishDueReviews(client());
    assert.equal(trust(x.travelerReview).length, 1);
    assert.equal(scalar(`SELECT completed_at IS NOT NULL FROM rab_review_effects WHERE review_id='${x.travelerReview}'`), "t");
  });
});
