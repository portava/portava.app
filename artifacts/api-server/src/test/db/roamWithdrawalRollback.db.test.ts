import { it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { psql, HAVE_DB, jsonLiteral } from "./localDb.ts";

// Run only on a disposable release database. Keep both DDL scripts and all rows
// inside the same outer transaction, including when a rollback guard fires.
function body(file: string) {
  const sql = readFileSync(new URL(file, import.meta.url), "utf8").trim();
  assert.match(sql, /^BEGIN;[\s\S]*COMMIT;$/);
  return sql.slice(6, -7);
}
// The proposal extends the definitions as 4387 left them and refuses any other.
// 4388 replaced one of them, so step back inside the same outer transaction.
// These steps go when the proposal is rebased onto the current definitions.
const stepBack = ["4390-roam-last-call", "4389-roam-calendar", "4388-roam-upcoming-cards"]
  .map(name => body(`../../../../../db/rollback/2026-12-18-${name}-rollback.sql`)).join("\n");

for (const state of ["pending", "approved", "held", "waitlisted", "checked_in"]) {
  const approved = state === "approved";
  it(`Roam rollback cannot reinstate a guest after withdrawal from a request in state ${state}`, { skip: !HAVE_DB }, () => {
    const install = body("proposals/roam_withdrawal_hold.sql");
    const rollback = body("proposals/roam_withdrawal_hold.rollback.sql");
    const host = randomUUID(), owner = randomUUID(), guest = randomUUID();
    const place = randomUUID(), post = randomUUID(), trip = randomUUID(), stop = randomUUID(), outing = randomUUID();
    const first = randomUUID();
    const time = (minutes: number) => new Date(Date.now() + minutes * 60000).toISOString();
    const terms = { meeting: "Gate", activity: "Walk", zone: "UTC", capacity: 4, cohosts: [],
      holdSeconds: 60, reconfirmSeconds: 60, waitlistEnabled: true, allowLate: false,
      startsAt: time(60), endsAt: time(120), requestUntil: time(25), decisionUntil: time(45), meetUntil: time(65) };
    const proposal = {stop, version: 0, outing, checkpoint: 1, people: [owner,guest]};
    const action = (id: string, op: string, actor: string = owner) =>
      `SELECT roam_trip_action('${actor}','${id}','${op}',${jsonLiteral(op === "propose" ? proposal : {checkpoint: 1})});`;
    const setup = `BEGIN;
      ${stepBack}
      ${install}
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
      SET LOCAL ROLE service_role;
      ${action(first,"propose")} ${action(first,"consent")} ${action(first,"consent",guest)}
      ${action(first,"submit")}
      ${approved ? `SELECT roam_admission_command('${outing}','${host}','${randomUUID()}',
        ${jsonLiteral({action:"approve", checkpoint:1, bookerId:owner, requestId:first, party:2})});` : ""}
      RESET ROLE;
      -- Seed the additional stored states to isolate rollback from admission policy.
      ${approved || state === "pending" ? "" : `UPDATE roam_parties SET state='${state}' WHERE request_id='${first}';`}
      SELECT state,roam_party_conflict(o,'${guest}',NULL) FROM roam_parties p
        JOIN roam_occurrences o ON o.id=p.outing_id WHERE p.request_id='${first}';
      SET LOCAL ROLE service_role;
      ${action(first,"revoke",guest)}
      RESET ROLE;
      SELECT state,roam_party_conflict(o,'${guest}',NULL) FROM roam_parties p
        JOIN roam_occurrences o ON o.id=p.outing_id WHERE p.request_id='${first}';
      UPDATE feature_flags SET enabled=false WHERE flag='shared_moments_enabled';`;
    const result = psql(`${setup}
      ${rollback}
      SELECT roam_party_conflict(o,'${guest}',NULL) FROM roam_occurrences o WHERE id='${outing}';
      ROLLBACK;`);
    const lines = result.stdout.trim().split("\n");
    assert.ok(lines.includes(state+"|t"), result.stderr || result.stdout);
    assert.ok(lines.includes((approved ? "reconfirm" : state)+"|f"), result.stderr || result.stdout);
    assert.notEqual(result.status, 0, "Rollback reinstated guest conflict: " + lines.at(-1));
    assert.match(result.stderr, approved ? /A withdrawal hold is still running/ : /A withdrawn guest would be counted again/);
    for (const restore of [true, false]) {
      const cleared = psql(`${setup}
        ${restore ? `UPDATE feature_flags SET enabled=true WHERE flag='shared_moments_enabled';
          SET LOCAL ROLE service_role;
          ${action(first,"consent",guest)}
          RESET ROLE;
          UPDATE feature_flags SET enabled=false WHERE flag='shared_moments_enabled';`
          : state === "checked_in" ? `UPDATE roam_parties SET state='closed' WHERE request_id='${first}';`
          : `UPDATE roam_parties SET deadline=clock_timestamp()-interval '1 second' WHERE request_id='${first}';`}
        SELECT roam_party_conflict(o,'${guest}',NULL) FROM roam_occurrences o WHERE id='${outing}';
        ${rollback}
        SELECT roam_party_conflict(o,'${guest}',NULL) FROM roam_occurrences o WHERE id='${outing}';
        SELECT to_regclass('public.roam_consent_withdrawals') IS NULL;
        ROLLBACK;`);
      assert.equal(cleared.status, 0, cleared.stderr);
      const expected = restore ? "t" : "f";
      assert.deepEqual(cleared.stdout.trim().split("\n").slice(-3), [expected, expected, "t"]);
    }
  });
}
