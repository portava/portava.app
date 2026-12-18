import { it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { exec, HAVE_DB, jsonLiteral } from "./localDb.ts";

it("4384 preserves the refusal and requires fresh consent after the host reopens", {skip: !HAVE_DB}, () => {
  const host = randomUUID(), owner = randomUUID(), guest = randomUUID();
  const place = randomUUID(), post = randomUUID(), trip = randomUUID(), stop = randomUUID(), outing = randomUUID();
  const first = randomUUID(), fresh = randomUUID(), duplicate = randomUUID();
  const time = (minutes: number) => new Date(Date.now() + minutes * 60000).toISOString();
  const terms = { meeting: "Gate", activity: "Walk", zone: "UTC", capacity: 4, cohosts: [],
    holdSeconds: 60, reconfirmSeconds: 60, waitlistEnabled: true, allowLate: false,
    startsAt: time(60), endsAt: time(120), requestUntil: time(25), decisionUntil: time(45), meetUntil: time(65) };
  const proposal = {stop, version: 0, outing, checkpoint: 1, people: [owner,guest]};
  const action = (id: string, op: string, actor: string = owner) =>
    `SELECT roam_trip_action('${actor}','${id}','${op}',${jsonLiteral(op === "propose" ? proposal : {checkpoint: 1})});`;
  const hostAction = (op: string) =>
    `SELECT roam_admission_command('${outing}','${host}','${randomUUID()}',${jsonLiteral({action:op,checkpoint:1})});`;
  const rows = exec(`BEGIN;
    INSERT INTO feature_flags(flag,enabled) VALUES ('roam_activity_enabled',true),('roam_public_live_plans_enabled',true),
      ('shared_moments_enabled',true),('external_places_enabled',true),('live_places_enabled',true),('place_days_enabled',true)
      ON CONFLICT(flag) DO UPDATE SET enabled=true;
    ${[host,owner,guest].map(id => `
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
    ${hostAction("pause")} ${action(first,"submit")} ${hostAction("open")}
    ${action(fresh,"propose")} ${action(duplicate,"propose")} ${action(fresh,"submit")}
    ${action(fresh,"consent")} ${action(fresh,"consent",guest)} ${action(fresh,"submit")}
    ${action(first,"submit")} ${action(duplicate,"propose")}
    SELECT json_agg(request_id) FROM roam_parties WHERE outing_id='${outing}';
    ROLLBACK;`).map(line => JSON.parse(line));
  const [published, original, , agreed, pause, refusal, open, draft, extra, premature, , confirmed, pending, replay, again, seats] = rows;
  assert.equal(published.outcome, "published");
  assert.equal(original.id, first);
  assert.equal(agreed.consentCount, 2);
  assert.equal(pause.outcome, "paused");
  assert.equal(refusal.receipt.outcome, "joining_closed");
  assert.equal(open.outcome, "open");
  assert.equal(draft.id, fresh);
  assert.equal(draft.consentCount, 0);
  assert.equal(extra.error, "not_found");
  assert.equal(premature.error, "party_review_required");
  assert.equal(confirmed.consentCount, 2);
  assert.equal(pending.receipt.outcome, "pending");
  assert.deepEqual(replay.receipt, refusal.receipt);
  assert.equal(again.error, "not_found");
  assert.deepEqual(seats, [fresh]);
});
