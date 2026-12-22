import { it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { exec, HAVE_DB, jsonLiteral } from "./localDb.ts";

const refusals = ["joining_closed", "full", "waitlist", "party_unavailable"] as const;
for (const outcome of refusals) {
  it(`4384 preserves ${outcome} and requires fresh consent for a new request`, { skip: !HAVE_DB }, () => checkRetry(outcome));
}

function checkRetry(outcome: typeof refusals[number]) {
  const host = randomUUID(), owner = randomUUID(), guest = randomUUID();
  const competing = randomUUID(), competingRequest = randomUUID();
  const occupied = outcome === "full" || outcome === "waitlist";
  const smaller = outcome === "party_unavailable";
  const place = randomUUID(), post = randomUUID(), trip = randomUUID(), stop = randomUUID(), outing = randomUUID();
  const first = randomUUID(), fresh = randomUUID(), duplicate = randomUUID();
  const time = (minutes: number) => new Date(Date.now() + minutes * 60000).toISOString();
  const terms = { meeting: "Gate", activity: "Walk", zone: "UTC", capacity: smaller ? 1 : 2, cohosts: [],
    holdSeconds: 60, reconfirmSeconds: 60, waitlistEnabled: outcome !== "full", allowLate: false,
    startsAt: time(60), endsAt: time(120), requestUntil: time(25), decisionUntil: time(45), meetUntil: time(65) };
  const proposal = {stop, version: 0, outing, checkpoint: 1, people: [owner,guest]};
  const retry = smaller ? { ...proposal, people: [owner] } : proposal;
  const action = (id: string, op: string, actor: string = owner) =>
    `SELECT roam_trip_action('${actor}','${id}','${op}',${jsonLiteral(op === "propose" ? (id === first ? proposal : retry) : {checkpoint: 1})});`;
  const hostAction = (op: string) =>
    `SELECT roam_admission_command('${outing}','${host}','${randomUUID()}',${jsonLiteral({action:op,checkpoint:1})});`;
  // Seed an unrelated approved traveler for the two capacity refusals.
  // Release that seat through admission so the same group can try again.
  const used = `SELECT roam_seats_used('${outing}',clock_timestamp());`;
  const before = occupied ? `
    INSERT INTO roam_parties(outing_id,booker_id,request_id,party,state,checkpoint,deadline)
      VALUES ('${outing}','${competing}','${competingRequest}',1,'approved',1,'${time(45)}');
    ${used}`
    : smaller ? used : hostAction("pause");
  const after = occupied ? `SELECT roam_admission_command('${outing}','${competing}','${randomUUID()}',
    ${jsonLiteral({action:"withdraw",checkpoint:1,requestId:competingRequest})});`
    : smaller ? used : hostAction("open");
  const rows = exec(`BEGIN;
    INSERT INTO feature_flags(flag,enabled) VALUES ('roam_activity_enabled',true),('roam_public_live_plans_enabled',true),
      ('shared_moments_enabled',true),('external_places_enabled',true),('live_places_enabled',true),('place_days_enabled',true)
      ON CONFLICT(flag) DO UPDATE SET enabled=true;
    ${[host,owner,guest,competing].map(id => `
      INSERT INTO auth.users(id,email) VALUES ('${id}','${id}@example.invalid');
      INSERT INTO profiles(id,handle,name,is_private) VALUES ('${id}','roam_${id.slice(0,8)}','Fixture',false)
        ON CONFLICT(id) DO UPDATE SET is_private=false;`).join("\n")}
    INSERT INTO places(id,name,normalized_name,city,status) VALUES ('${place}','Park','park','Lisbon','active');
    INSERT INTO posts(id,author_id,canonical_place_id) VALUES ('${post}','${host}','${place}');
    SELECT roam_publish_plan('${host}','${outing}','${post}','${place}',${jsonLiteral(terms)});
    INSERT INTO trips(id,owner_id,title,destination_city) VALUES ('${trip}','${owner}','Walk','Lisbon');
    INSERT INTO trip_members(trip_id,user_id,status) VALUES ('${trip}','${guest}','accepted');
    INSERT INTO trip_plan_items(id,trip_id,creator_id,title,place_id,starts_at,ends_at,location_is_private)
      VALUES ('${stop}','${trip}','${owner}','Park','${place}','${time(30)}','${time(150)}',false);
    ${action(first,"propose")} ${action(first,"consent")} ${action(first,"consent",guest)}
    ${before} ${action(first,"submit")}
    SELECT count(*) FROM roam_parties WHERE outing_id='${outing}' AND booker_id='${owner}';
    ${after}
    ${action(fresh,"propose")} ${action(duplicate,"propose")} ${action(fresh,"submit")}
    ${smaller ? "" : action(fresh,"consent",guest)} ${action(fresh,"consent")} ${action(fresh,"submit")}
    ${action(first,"submit")} ${action(duplicate,"propose")}
    SELECT roam_admission_command('${outing}','${host}','${randomUUID()}',
      ${jsonLiteral({action:"approve", checkpoint:1, bookerId:owner, requestId:fresh, party:retry.people.length})});
    ${used}
    SELECT json_agg(request_id) FROM roam_parties WHERE outing_id='${outing}' AND booker_id='${owner}';
    ROLLBACK;`).map(line => JSON.parse(line));
  const [published, original, , agreed, pause, refusal, refusedCount, open, draft, extra, premature, ...rest] = rows;
  if (!smaller) assert.equal(rest.shift().consentCount, 1);
  const [confirmed, pending, replay, again, approval, finalCount, seats] = rest;
  assert.equal(published.outcome, "published");
  assert.equal(original.id, first);
  assert.equal(agreed.consentCount, 2);
  assert.equal(refusal.receipt?.outcome, outcome, JSON.stringify(refusal));
  assert.equal(refusedCount, 0);
  if (occupied) {
    assert.equal(pause, 1);
    assert.equal(open.outcome, "withdrawn");
  } else if (smaller) {
    assert.equal(pause, 0);
    assert.equal(open, 0);
  } else {
    assert.equal(pause.outcome, "paused");
    assert.equal(open.outcome, "open");
  }
  assert.equal(draft.id, fresh);
  assert.equal(draft.consentCount, 0);
  assert.equal(extra.error, "not_found");
  assert.equal(premature.error, "party_review_required");
  assert.equal(confirmed.consentCount, retry.people.length);
  assert.equal(pending.receipt.outcome, "pending");
  assert.deepEqual(replay.receipt, refusal.receipt);
  assert.equal(again.error, "not_found");
  assert.equal(approval.outcome, "approved");
  assert.equal(finalCount, retry.people.length);
  assert.deepEqual(seats, [fresh]);
}
