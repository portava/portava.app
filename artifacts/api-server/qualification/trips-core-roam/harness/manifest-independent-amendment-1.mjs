// Independent-schedules amendment ind-1.1, written AFTER the first frozen-chain
// run of T1 (dev-ind, 2026-12-17T04:30Z). v ind-1 stays the primary record.
// A1 (manifest error): trail_review_detail returns {"error":"conflict"} whenever
// trail_request_current is false. After a crew member leaves the trip the request
// is no longer current for anyone, so O, A and R all receive 409 "The reviewed
// itinerary changed". ind-1 had assumed the remaining members could still read it.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
const raw = readFileSync(process.argv[2]);
const V = "ea98548761e5a82bc30643bb8131ec9d8059faaa2222b504479c337aca856d49";
if (createHash("sha256").update(raw).digest("hex") !== V) throw new Error("not manifest ind-1");
const m = JSON.parse(raw);
const t1 = m.scenarios.find((s) => s.id === "T1");
t1.steps.find(([id]) => id === "member-removed")[2].tripsView = { O: 409, A: 409, R: "4xx" };
m.version = "ind-1.1";
m.amends = { version: "ind-1", sha256: V, amendments: [{ id: "A1", scenario: "T1", step: "member-removed", change: "tripsView O/A 200 -> 409",
  reason: "manifest error: trail_review_detail fails closed (conflict) for every viewer once the request is not current" }] };
process.stdout.write(JSON.stringify(m, null, 1) + "\n");
