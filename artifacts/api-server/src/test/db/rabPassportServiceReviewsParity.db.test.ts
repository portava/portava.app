/**
 * Passport review totals must count exactly the reviews that disclosure publishes.
 *
 * Disclosure (rab_refresh_review_release, the rb_review_own read policy and
 * rent_buddy_profiles.review_count) treats moderation_status IN
 * ('approved','auto_approved') as published. rab_passport_service_reviews (4210)
 * counted 'approved' only, so a published auto_approved review showed on the
 * buddy's profile and in review_count but not in their Passport totals.
 *
 * No current writer sets auto_approved (only legacy 0114's backfill did), but
 * the column allows it and every disclosure path honours it, so the Passport
 * must agree. The other gates stay: public, past blind_until, served
 * (rab_served_until IS NOT NULL).
 *
 * Executed: the real 4210/4310 functions against a disposable local database,
 * with 4322_rab_passport_service_reviews_auto_approved applied by the chain.
 * Fixtures bypass rab_bind_review (session_replication_role=replica) to set the
 * moderation status a writer would.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { HAVE_DB, exec, scalar, seedUser } from "./localDb.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";

const market = `psr-${randomUUID().slice(0, 8)}`;
const policy = randomUUID();
const users: string[] = [];
const bookings: string[] = [];

const passport = (user: string) => JSON.parse(scalar(`SELECT rab_passport_service_reviews('${user}')::text`)!);

function buddy(): { user: string; profile: string } {
  const user = seedUser("psrbuddy"), profile = randomUUID();
  users.push(user);
  exec(`INSERT INTO rent_buddy_profiles(id,user_id,city) VALUES('${profile}','${user}','${market}')`);
  return { user, profile };
}

/** One booking and the traveler's review of the buddy, as a writer would leave it. */
function review(b: { user: string; profile: string }, o: { status: string; rating: number; served?: boolean; blind?: boolean }) {
  const traveler = seedUser("psrtraveler");
  users.push(traveler);
  const booking = randomUUID(), id = randomUUID();
  bookings.push(booking);
  const served = o.served ?? true;
  exec(`SET LOCAL session_replication_role = replica;
    INSERT INTO rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,duration_h,city,category,status,completed_at)
      VALUES('${booking}','${b.profile}','${traveler}',current_date-8,1,'${market}','fixture-service','completed',now()-interval '8 days');
    INSERT INTO rent_buddy_reviews(id,booking_id,reviewer_id,reviewee_id,role,rating,body,is_public,moderation_status,
       rab_served_from,rab_served_until,rab_policy_id,blind_until)
     VALUES('${id}','${booking}','${traveler}','${b.user}','traveler',${o.rating},'words',false,'${o.status}',
       ${served ? "now()-interval '8 days 1 hour'" : "NULL"},${served ? "now()-interval '8 days'" : "NULL"},
       ${served ? `'${policy}'` : "NULL"},${o.blind ? "now()+interval '1 day'" : "now()-interval '1 day'"});`, { single: true });
  // The real disclosure path decides is_public and review_count.
  if (served) exec(`SELECT rab_refresh_review_release('${booking}')`);
  else exec(`UPDATE rent_buddy_reviews SET is_public=true WHERE id='${id}'`);
  return id;
}

describe("rab_passport_service_reviews counts what disclosure publishes", { skip }, () => {
  before(() => {
    exec(`INSERT INTO rab_review_policies(id,market,service,version,approval_reference,effective_from,release_on_pair,delay_seconds)
      VALUES('${policy}','${market}','fixture-service','rab-review-v1.0','local exercise only','2000-01-01Z',true,604800)`);
  });
  after(() => {
    const u = users.map((x) => `'${x}'`).join(",") || "NULL", b = bookings.map((x) => `'${x}'`).join(",") || "NULL";
    exec(`SET LOCAL session_replication_role = replica;
      DELETE FROM rent_buddy_reviews WHERE booking_id IN (${b});
      DELETE FROM rent_buddy_bookings WHERE id IN (${b});
      DELETE FROM rent_buddy_profiles WHERE user_id IN (${u});
      DELETE FROM rab_review_policies WHERE id='${policy}';
      DELETE FROM profiles WHERE id IN (${u});
      DELETE FROM auth.users WHERE id IN (${u});`, { single: true });
  });

  it("a published auto_approved review counts in the Passport as it does on the profile", () => {
    const b = buddy();
    const id = review(b, { status: "auto_approved", rating: 4 });
    assert.equal(scalar(`SELECT is_public FROM rent_buddy_reviews WHERE id='${id}'`), "t", "disclosure published it");
    assert.equal(scalar(`SELECT review_count FROM rent_buddy_profiles WHERE id='${b.profile}'`), "1", "the profile counts it");
    const p = passport(b.user);
    assert.equal(p.asBuddy, 1, "the Passport must count the published auto_approved review");
    assert.equal(Number(p.averageAsBuddy), 4);
  });

  it("approved and auto_approved together match review_count and the profile average", () => {
    const b = buddy();
    review(b, { status: "approved", rating: 5 });
    review(b, { status: "auto_approved", rating: 3 });
    const p = passport(b.user);
    assert.equal(String(p.asBuddy), scalar(`SELECT review_count FROM rent_buddy_profiles WHERE id='${b.profile}'`));
    assert.equal(Number(p.averageAsBuddy), Number(scalar(`SELECT average_rating FROM rent_buddy_profiles WHERE id='${b.profile}'`)));
    assert.equal(p.asBuddy, 2);
    assert.equal(Number(p.averageAsBuddy), 4);
  });

  it("keeps the other gates: rejected, pending, still blind and unserved reviews do not count", () => {
    const b = buddy();
    review(b, { status: "rejected", rating: 1 });
    review(b, { status: "pending_moderation", rating: 1 });
    const blind = review(b, { status: "auto_approved", rating: 1, blind: true });
    review(b, { status: "auto_approved", rating: 1, served: false });
    // Even forced public, a review inside its blind period stays out.
    exec(`UPDATE rent_buddy_reviews SET is_public=true WHERE id='${blind}'`);
    const p = passport(b.user);
    assert.equal(p.asBuddy, 0);
    assert.equal(p.averageAsBuddy, null);
  });
});
