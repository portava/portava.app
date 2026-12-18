// Independent checker: judges observations against the hashed manifest.
// usage: node check.mjs <manifest.json> <rundir> [--report <file>]
// Exit 0 only when every executed step matches its expectation and no
// invariant is violated. Blocked, failed and unexercised scenarios are listed
// separately and also make the exit nonzero (they are not passes).
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";

const [manifestFile, dir] = process.argv.slice(2);
const reportAt = process.argv.includes("--report") ? process.argv[process.argv.indexOf("--report") + 1] : null;
const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1].split(",") : null;
const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
const lines = (f) => (existsSync(path.join(dir, f)) ? readFileSync(path.join(dir, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const obs = lines("observations.jsonl"), runs = lines("scenarios.jsonl"), idents = lines("identities.jsonl");

function accepts(expected, actual) {
  if (typeof expected === "string" && expected.includes("|")) return expected.split("|").some((e) => accepts(e === "" ? null : e, actual));
  if (expected === "4xx") return typeof actual === "number" && actual >= 400 && actual < 500;
  if (expected === null) return actual === null || actual === undefined;
  if (Array.isArray(expected)) return Array.isArray(actual) && expected.length === actual.length && expected.every((e, i) => accepts(e, [...actual].sort()[i] ?? actual[i]) || accepts(e, actual[i]));
  if (typeof expected === "object") return actual !== null && typeof actual === "object" && Object.entries(expected).every(([k, v]) => accepts(v, actual[k]));
  return expected === actual;
}
function diff(expected, actual, at = "") {
  const out = [];
  if (expected !== null && typeof expected === "object" && !Array.isArray(expected) && actual && typeof actual === "object") {
    for (const [k, v] of Object.entries(expected)) out.push(...diff(v, actual[k], at ? at + "." + k : k));
  } else if (!accepts(expected, actual)) out.push({ field: at, expected, observed: actual ?? null });
  return out;
}
function compassFor(o) {
  const who = ["O", "A", "R", "H", "X", "T2"].filter((p) => (o.compass?.[p] ?? []).includes("LINK"));
  return who.join("");
}
function expectationMismatches(exp, o) {
  const out = [];
  for (const [k, v] of Object.entries(exp)) {
    if (k === "compass") { const got = compassFor(o); if (got !== v) out.push({ field: "compass", expected: v, observed: got }); continue; }
    if (k === "workers") { const got = [...(o.workers ?? [])].sort(), want = [...v].sort(); if (JSON.stringify(got) !== JSON.stringify(want)) out.push({ field: "workers", expected: want, observed: got }); continue; }
    out.push(...diff(v, o[k], k));
  }
  return out;
}

const approvedLike = (p) => p && ["approved", "checked_in"].includes(p.state);
function invariantViolations(o, history) {
  const v = [];
  const n = o.native ?? {}, c = o.core ?? {};
  const bad = (id, msg) => v.push({ invariant: id, message: msg });
  if (n.requestReceipts > 1) bad("I1", `request receipts ${n.requestReceipts}`);
  if (n.partiesForBooker > 1) bad("I1", `party rows ${n.partiesForBooker}`);
  if (c.submittedOps > 1) bad("I1", `submitted coordinator operations ${c.submittedOps}`);
  if (o.bookingsForBooker > 1) bad("I1", `Buddy bookings ${o.bookingsForBooker}`);
  if (!approvedLike(n.party) && n.seatsUsed !== 0) bad("I2", `party ${n.party?.state ?? "none"} but seatsUsed ${n.seatsUsed}`);
  if (n.approvalReceipts > 1 || n.approvalReceipts > n.requestReceipts) bad("I3", `approvals ${n.approvalReceipts} requests ${n.requestReceipts}`);
  for (const p of ["H", "X", "T2"]) if ((o.compass?.[p] ?? []).includes("LINK")) bad("I4", `${p} lists LINK`);
  for (const p of ["H", "X"]) {
    if (o.tripsView?.[p] >= 200 && o.tripsView?.[p] < 300) bad("I4", `${p} Trips detail ${o.tripsView[p]}`);
    if (o.recoveryView?.[p]?.status >= 200 && o.recoveryView?.[p]?.status < 300) bad("I4", `${p} service-recovery ${o.recoveryView[p].status}`);
  }
  if (JSON.stringify(o.sibling) !== JSON.stringify(o.siblingBaseline)) bad("I5", `sibling ${JSON.stringify(o.sibling)} != ${JSON.stringify(o.siblingBaseline)}`);
  if (!o.control || o.control.state !== "approved" || o.control.seats !== 1) bad("I6", `control ${JSON.stringify(o.control)}`);
  if (!(o.compass?.T2 ?? []).includes("CLINK")) bad("I6", "T2 does not list CLINK");
  for (const p of ["O", "A", "R", "H", "X"]) if ((o.compass?.[p] ?? []).includes("CLINK")) bad("I6", `${p} lists CLINK`);
  for (const [k, r] of [["coordReceipt", c.coordReceipt], ["jobReceipt", c.jobReceipt]]) if (r && !["absent", "original"].includes(r)) bad("I7", `${k} ${r}`);
  const listers = ["O", "A", "R"].filter((p) => (o.compass?.[p] ?? []).includes("LINK"));
  if (listers.length && !approvedLike(n.party)) bad("I8", `${listers.join("")} list LINK while party ${n.party?.state ?? "none"}`);
  for (const p of o.removed ?? []) if ((o.compass?.[p] ?? []).includes("LINK")) bad("I8", `removed ${p} lists LINK`);
  const allConsent = ["O", "A", "R"].every((p) => (n.consented ?? []).includes(p) && (o.trips?.members ?? []).includes(p));
  if (approvedLike(n.party) && allConsent && listers.length !== 3) bad("I8", `approved with full consent but only ${listers.join("") || "nobody"} list LINK`);
  const expectSeats = approvedLike(n.party) ? n.party.party : 0;
  if (n.seatsUsed !== expectSeats) bad("I9", `seatsUsed ${n.seatsUsed} expected ${expectSeats}`);
  if (n.remaining !== null && n.remaining !== undefined && n.remaining !== n.capacity - n.seatsUsed) bad("I9", `remaining ${n.remaining} capacity ${n.capacity} used ${n.seatsUsed}`);
  if (o.secretsSeen && Object.keys(o.secretsSeen).length) bad("I10", `disclosed ${JSON.stringify(o.secretsSeen)}`);
  if (history.some((h) => h.native?.party?.state === "withdrawn") && n.party && n.party.state !== "withdrawn") bad("I12", `withdrawn party became ${n.party.state}`);
  if (history.some((h) => h.trips?.reviewed === false && h.native?.party?.state === "pending") && approvedLike(n.party) && !history.some((h) => approvedLike(h.native?.party)))
    bad("I12", "request pending at invalidation was approved later");
  return v;
}
function notesFor(o) {
  const n = o.native ?? {};
  const listers = ["O", "A", "R"].filter((p) => (o.compass?.[p] ?? []).includes("LINK"));
  return approvedLike(n.party) && n.seatsUsed > 0 && listers.length === 0 ? [{ note: "N1", message: `${n.seatsUsed} approved seats, no Compass obligation for anyone` }] : [];
}

const report = { manifest: manifest.name + " v" + manifest.version, scenarios: [], totals: { steps: 0, matched: 0, mismatched: 0, missing: 0, violations: 0, notes: 0 } };
for (const s of manifest.scenarios.filter((x) => !only || only.includes(x.id))) {
  const run = runs.find((r) => r.scenario === s.id);
  const mine = obs.filter((o) => o.scenario === s.id);
  const ident = idents.find((i) => i.scenario === s.id);
  const entry = { id: s.id, title: s.title, group: s.group, status: s.status === "unexercised" ? "unexercised" : run ? run.status : "not-run", detail: run?.detail ?? s.reason ?? null, steps: [], violations: [], notes: [] };
  if (ident && !ident.unchanged) entry.violations.push({ invariant: "I11", message: "protected function identity changed" });
  if (ident) entry.identity = { protected: ident.protected, unchanged: ident.unchanged, digest: ident.digest };
  const history = [];
  for (const [id, what, exp] of s.steps) {
    const o = mine.find((x) => x.step === id);
    report.totals.steps++;
    if (!o) { entry.steps.push({ id, what, result: "missing" }); report.totals.missing++; continue; }
    const mm = expectationMismatches(exp, o);
    const viol = invariantViolations(o, history);
    const nts = notesFor(o);
    history.push(o);
    entry.steps.push({ id, what, result: mm.length ? "mismatch" : "match", mismatches: mm, violations: viol, notes: nts,
      observed: { worker: o.worker ?? o.workers, http: o.http, outcome: o.outcome, error: o.error, core: o.core, native: { ...o.native, consented: undefined, people: undefined }, trips: o.trips, compass: compassFor(o) } });
    report.totals[mm.length ? "mismatched" : "matched"]++;
    entry.violations.push(...viol.map((x) => ({ step: id, ...x })));
    entry.notes.push(...nts.map((x) => ({ step: id, ...x })));
  }
  // Observations the manifest did not name are still checked against invariants.
  for (const o of mine.filter((x) => !s.steps.some(([id]) => id === x.step))) entry.violations.push(...invariantViolations(o, history).map((x) => ({ step: o.step, ...x })));
  report.totals.violations += entry.violations.length;
  report.totals.notes += entry.notes.length;
  report.scenarios.push(entry);
}
const notRan = report.scenarios.filter((s) => s.status !== "ran");
report.verdict = report.totals.mismatched || report.totals.violations || report.totals.missing || notRan.length ? "FAIL" : "PASS";
if (reportAt) writeFileSync(reportAt, JSON.stringify(report, null, 1) + "\n");
for (const s of report.scenarios) {
  const m = s.steps.filter((x) => x.result === "match").length;
  console.log(`${s.id.padEnd(4)} ${s.status.padEnd(11)} steps ${m}/${s.steps.length} matched, ${s.violations.length} violations, ${s.notes.length} notes  ${s.title}`);
  if (s.status === "ran") for (const st of s.steps.filter((x) => x.result !== "match")) console.log(`     ${st.id}: ${st.result} ${JSON.stringify(st.mismatches ?? [])}`);
  for (const v of s.violations) console.log(`     VIOLATION ${v.invariant} at ${v.step ?? "-"}: ${v.message}`);
  for (const nt of s.notes) console.log(`     NOTE ${nt.note} at ${nt.step}: ${nt.message}`);
  if (s.status !== "ran") console.log(`     ${s.status}: ${JSON.stringify(s.detail)}`);
}
console.log(JSON.stringify({ verdict: report.verdict, ...report.totals, notRan: notRan.map((s) => s.id + ":" + s.status) }));
process.exit(report.verdict === "PASS" ? 0 : 1);
