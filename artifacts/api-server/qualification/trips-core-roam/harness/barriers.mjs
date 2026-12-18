// Joins the manifest's expected state with the observed state after each barrier.
// usage: node barriers.mjs <manifest.json> <report.json> <out-prefix>
// Writes <out-prefix>.json (every step, full observation) and <out-prefix>.md
// (expected fields beside the same fields observed). Read-only over its inputs.
import { readFileSync, writeFileSync } from "node:fs";

const [manifestPath, reportPath, out] = process.argv.slice(2);
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const report = JSON.parse(readFileSync(reportPath, "utf8"));
const byId = new Map(report.scenarios.map((s) => [s.id, s]));

function project(expected, observed) {
  if (expected === null || typeof expected !== "object" || Array.isArray(expected)) return observed;
  const o = {};
  for (const k of Object.keys(expected)) o[k] = observed && typeof observed === "object" ? project(expected[k], observed[k]) : undefined;
  return o;
}
const cell = (v) => (v === undefined ? "—" : JSON.stringify(v)).replace(/\|/g, "\\|");

const rows = [];
const md = [`# Expected and observed state after each barrier`, ``,
  `manifest ${manifest.version} · run ${reportPath} · verdict ${report.verdict}`, ``];
for (const s of manifest.scenarios) {
  const r = byId.get(s.id);
  if (!r) continue; // scenario outside this check's --only selection
  md.push(`## ${s.id}: ${s.title}`, ``, `status: **${r?.status ?? "absent"}**${r?.detail ? " · " + cell(r.detail.boundary ?? r.detail) : ""}`, ``);
  if (!s.steps?.length) { md.push(`(no steps: ${cell(s.reason ?? s.unexercised ?? null)})`, ``); continue; }
  md.push(`| step | barrier | expected | observed (same fields) | result |`, `|---|---|---|---|---|`);
  for (const [id, what, expected] of s.steps) {
    const step = r?.steps?.find((x) => x.id === id);
    const observed = step?.observed;
    rows.push({ scenario: s.id, step: id, what, expected, observed: observed ?? null, result: step?.result ?? "missing",
      mismatches: step?.mismatches ?? [], violations: step?.violations ?? [], notes: step?.notes ?? [] });
    const res = step ? step.result + (step.violations?.length ? ` · ${step.violations.length} violation(s)` : "") + (step.notes?.length ? ` · ${step.notes.length} note(s)` : "") : "missing";
    md.push(`| ${id} | ${what.replace(/\|/g, "\\|")} | ${cell(expected)} | ${observed ? cell(project(expected, observed)) : "—"} | ${res} |`);
  }
  md.push(``);
}
writeFileSync(out + ".json", JSON.stringify({ manifest: manifest.version, report: reportPath, verdict: report.verdict, steps: rows }, null, 1) + "\n");
writeFileSync(out + ".md", md.join("\n") + "\n");
console.log(`${out}.md: ${rows.length} steps`);
