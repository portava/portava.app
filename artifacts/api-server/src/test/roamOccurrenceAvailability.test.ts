import assert from "node:assert/strict";
import { test } from "node:test";
import { occurrenceJoinView } from "../services/roam/OccurrenceAvailability.js";

const plan = { capacity: 3, starts: 0, ends: 140, requestUntil: 100, decisionUntil: 115,
  meetUntil: 125, open: true, active: true, started: true, allowLate: true, waitlistEnabled: true,
  checkpoint: 2, hosts: ["host"], members: [
    { actor: "held", state: "held", party: 2, deadline: 70, checkpoint: 1 },
    { actor: "host", state: "approved", party: 1, deadline: 70, checkpoint: 1 },
    { actor: "member", state: "approved", party: 1, deadline: 0, checkpoint: 2 },
  ] };

test("the whole party must fit and an expiring hold releases its places at the exact deadline", () => {
  assert.equal(occurrenceJoinView(plan, "guest", 2, 69).status, "waitlist");
  assert.equal(occurrenceJoinView(plan, "guest", 2, 70).status, "request");
  assert.equal(occurrenceJoinView(plan, "guest", 3, 70).status, "waitlist");
  assert.equal(occurrenceJoinView(plan, "guest", 2, 100).status, "joining_closed");
});

test("join actions belong to the viewer and checkpoint", () => {
  assert.equal(occurrenceJoinView(plan, "held", 2, 69).action, "accept_move");
  assert.equal(occurrenceJoinView(plan, "member", 1, 124).action, "checkin");
  assert.equal(occurrenceJoinView(plan, "member", 1, 125).action, null);
  assert.equal(occurrenceJoinView(plan, "host", 1, 90).status, "hosting");
  assert.equal(occurrenceJoinView(plan, "host", 1, 140).status, "ended");
  assert.equal(occurrenceJoinView(plan, "guest", true, 90).status, "party_unavailable");
  assert.equal(occurrenceJoinView(plan, "guest", 1, null).status, "invalid_time");
  assert.throws(() => occurrenceJoinView({ ...plan, members: [...plan.members, plan.members[0]] }, "guest", 1, 70));
});
