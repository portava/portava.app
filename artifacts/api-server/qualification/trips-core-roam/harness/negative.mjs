// Negative controls: the checker must reject observations that violate the
// contracts. usage: node negative.mjs <manifest.json> <rundir> <scenario> <outdir>
// Each control copies the run, applies one mutation, runs check.mjs on that
// scenario and requires a nonzero exit naming the expected rule. The unmutated
// baseline must pass. Exit 0 only if every control was rejected as expected.
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";

const [manifest, run, scn, out] = process.argv.slice(2);
const read = (f) => (existsSync(path.join(run, f)) ? readFileSync(path.join(run, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const obs = read("observations.jsonl").filter((o) => o.scenario === scn);
const check = (dir) => spawnSync(process.execPath, [path.join(path.dirname(new URL(import.meta.url).pathname), "check.mjs"), manifest, dir, "--only", scn], { encoding: "utf8" });
const controls = [
  ["baseline", null, (o) => o, 0, null],
  ["pending-counted-as-seat", "registered or later step with a pending party", (o) => (o.native?.party?.state === "pending" ? { ...o, native: { ...o.native, seatsUsed: 3 } } : o), 1, "I2"],
  ["duplicate-reservation", "any step", (o) => ({ ...o, native: { ...o.native, requestReceipts: 2 } }), 1, "I1"],
  ["outsider-disclosure", "any step", (o) => ({ ...o, compass: { ...o.compass, X: [...(o.compass?.X ?? []), "LINK"] } }), 1, "I4"],
  ["substituted-receipt", "steps with a coordinator receipt", (o) => (o.core?.coordReceipt === "original" ? { ...o, core: { ...o.core, coordReceipt: "other" } } : o), 1, "I7"],
  ["sibling-changed", "any step", (o) => ({ ...o, sibling: { ...o.sibling, state: "no_effect" } }), 1, "I5"],
  ["worker-outcome-changed", "first worker step", (o) => (o.step === "worker-1" ? { ...o, worker: "completed" } : o), 1, "mismatch"],
];
mkdirSync(out, { recursive: true });
let ok = true;
const summary = [];
for (const [name, where, mutate, want, rule] of controls) {
  const dir = path.join(out, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "observations.jsonl"), obs.map((o) => JSON.stringify(mutate(o))).join("\n") + "\n");
  for (const f of ["scenarios.jsonl", "identities.jsonl"]) if (existsSync(path.join(run, f))) copyFileSync(path.join(run, f), path.join(dir, f));
  const r = check(dir);
  writeFileSync(path.join(dir, "check.out"), r.stdout + r.stderr);
  const named = rule === null || (rule === "mismatch" ? /: mismatch /.test(r.stdout) : r.stdout.includes("VIOLATION " + rule));
  const pass = (want === 0 ? r.status === 0 : r.status !== 0) && named;
  ok &&= pass;
  summary.push({ control: name, mutation: where, expectedExit: want ? "nonzero" : 0, exit: r.status, expectedRule: rule, ruleReported: named, result: pass ? "as expected" : "NOT AS EXPECTED" });
}
writeFileSync(path.join(out, "summary.json"), JSON.stringify(summary, null, 1) + "\n");
for (const s of summary) console.log(`${s.control.padEnd(24)} exit ${s.exit} (want ${s.expectedExit}) rule ${s.expectedRule ?? "-"} reported=${s.ruleReported} -> ${s.result}`);
process.exit(ok ? 0 : 1);
