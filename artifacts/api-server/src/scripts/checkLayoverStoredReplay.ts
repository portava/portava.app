#!/usr/bin/env node
/**
 * check:layover-stored-replay — STORED Layover decisions through the existing
 * replay and decision diff (layover-certification R-2's historical half,
 * census-layover L241). OFFLINE: it reads one frozen cohort file and runs
 * engines from source trees. No database, no network, no live request.
 *
 *   node --import tsx/esm src/scripts/checkLayoverStoredReplay.ts \
 *     --export <frozen-cohort.json>            the cohort, as frozen (rumazi.layover.stored-cohort/1)
 *     [--expect-rows N] [--expect-sha256 H]    what the producer said it froze
 *     [--expect-sessions N]
 *     [--previous-engine <api-server dir>]     the engine to compare against, run in its own process
 *     [--candidate-engine <api-server dir>]    default: this tree
 *     [--accept <reviewed.json>]               [{ "row": "row:…", "reason" }] for highlights a person has reviewed
 *     [--report <dir>]                         writes report.txt and report.json (sanitized), and work/ (raw, local)
 *     [--require-replay-all]                   a row no supplied engine can replay is a finding, not only a listed refusal
 *
 *   node --import tsx/esm src/scripts/checkLayoverStoredReplay.ts freeze --origin owner-export|synthetic-lab \
 *     --rows <rows.json> --counted-rows N --from <ISO> --to <ISO> \
 *     --label <export id> --writer-revision <rev> --collected-at <ISO> --out <frozen.json>
 *       turns an owner's raw export (a JSON array of rows with exactly the
 *       cohort columns) into the frozen form, refusing an incomplete,
 *       duplicated, out-of-window or unsanitized one. Deterministic: the same
 *       rows and arguments give the same file and sha256.
 *
 * WHAT IT DOES, IN ORDER
 *   1. Verifies the file: format, provenance, every row's sha256, the cohort's
 *      sha256, counts, order, duplicates, the expected rows/sha, and that it
 *      carries no column or key outside the sanitized contract. Any problem:
 *      exit 2, nothing replayed.
 *   2. SAME-VERSION replay: each engine replays the rows as written
 *      (`replayStoredComputation`, in its own process); a row of other
 *      arithmetic is REFUSED and listed, never recomputed. The owner boundary:
 *      one owner per session, and the hashed inputs name the row's session.
 *   3. CROSS-VERSION comparison (only with --previous-engine): the facts each
 *      stored decision was made from are exported once, and BOTH engines
 *      decide them independently with the original clock, each through its own
 *      `feasibilityInputs` (no version tag is rewritten). Facts an engine's
 *      contract cannot carry are named and that row is not compared.
 *      `decisionDiffCorpus` compares; later deadlines and newly permissive
 *      verdicts are printed first, with the facts.
 *
 * EXIT 0  verified; every replayable row matched; no unreviewed highlight.
 * EXIT 1  a finding: a stored decision that does not reproduce, an owner
 *         violation, an engine that cannot decide a row, a row the stored
 *         version's engine decides differently from what was stored, or a
 *         later deadline / newly permissive verdict nobody has reviewed.
 * EXIT 2  the evidence was refused or the command could not run.
 *
 * A synthetic cohort (`provenance.origin: synthetic-lab`) proves the tooling,
 * never history: the report says so on its first line.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  COHORT_COLUMNS,
  compareEngineRuns,
  factSummary,
  factsFromStoredRow,
  freezeCohort,
  instantMicros,
  replayCohort,
  rowHandle,
  stableJson,
  verifyFrozenCohort,
  type CohortRow,
  type EngineComparison,
  type EngineFacts,
  type EngineRun,
  type FrozenCohort,
} from "../services/layover/replay/layoverStoredCohort.js";
import { LAYOVER_ENGINE_VERSION } from "../services/airport/LayoverSafetyEngine.js";
import { LAYOVER_FEASIBILITY_VERSION } from "../services/airport/LayoverFeasibility.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const THIS_TREE = path.resolve(HERE, "../..");
const RUNNER = path.join(HERE, "runLayoverEngineFacts.ts");

function arg(name: string): string | null {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1]! : null;
}
const num = (name: string) => { const v = arg(name); return v === null ? undefined : Number(v); };

const lines: string[] = [];
const say = (s = "") => { lines.push(s); };
const json: Record<string, unknown> = { command: "check:layover-stored-replay" };
const reportDir = arg("--report");
const workDir = reportDir ? path.join(reportDir, "work") : null;
/** Engine-input scratch outside a report directory: removed on exit, it holds the export's own facts. */
let tempScratch: string | null = null;

function finish(code: 0 | 1 | 2, why: string): never {
  say();
  say(`exit ${code}: ${why}`);
  json.exit = { code, why };
  if (tempScratch) rmSync(tempScratch, { recursive: true, force: true });
  const text = lines.join("\n") + "\n";
  process.stdout.write(text);
  if (reportDir) {
    mkdirSync(reportDir, { recursive: true });
    writeFileSync(path.join(reportDir, "report.txt"), text);
    writeFileSync(path.join(reportDir, "report.json"), stableJson(json) + "\n");
  }
  process.exit(code);
}


// ── the sanitized contract: the cohort's columns and nothing that looks private ──
const allowed = new Set(COHORT_COLUMNS.split(","));
/** Keys that would mean private data reached the export. Airport coordinates are a public fact inside the hashed inputs. */
const PRIVATE_KEY = /(^|_)(email|phone|token|password|secret|credential|cookie|gps|location|latitude|longitude|lat|lng|lon|coords|coordinates|device|ip_address|name|handle|note|message|text)$/i;
function sanitizationProblems(f: { rows?: unknown }): string[] {
  const problems: string[] = [];
  const scan = (v: unknown, at: string, out: string[]) => {
    if (Array.isArray(v)) { v.forEach((x, i) => scan(x, `${at}[${i}]`, out)); return; }
    if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        if (PRIVATE_KEY.test(k) && !/^inputs\.airport\.(lat|lng)$/.test(`${at}.${k}`.replace(/^row\./, ""))) out.push(`${at}.${k}`);
        scan(x, `${at}.${k}`, out);
      }
    }
  };
  if (!Array.isArray(f.rows)) return problems;
  (f.rows as Array<{ row?: Record<string, unknown> }>).forEach((entry, i) => {
    const row = entry?.row;
    if (!row) return;
    const extra = Object.keys(row).filter((k) => !allowed.has(k));
    if (extra.length) problems.push(`row ${i}: columns outside the sanitized contract: ${extra.join(", ")}`);
    const found: string[] = [];
    scan(row, "row", found);
    if (found.length) problems.push(`row ${i}: keys that look private: ${found.slice(0, 5).join(", ")}`);
  });
  return problems;
}

// ── freeze: an owner's raw export (a JSON array of rows) → a verified frozen cohort ──
if (process.argv[2] === "freeze") {
  say("LAYOVER STORED REPLAY — freeze an owner export (offline; nothing is replayed here)");
  const rowsFile = arg("--rows"), out = arg("--out"), counted = num("--counted-rows"), label = arg("--label");
  const writerRevision = arg("--writer-revision"), collectedAt = arg("--collected-at"), fromIso = arg("--from"), toIso = arg("--to");
  // Said by whoever froze it, never inferred: a synthetic rehearsal must not print an OWNER EXPORT banner.
  const origin = arg("--origin");
  if (!rowsFile || !out || counted === undefined || !Number.isSafeInteger(counted) || !label || !writerRevision || !collectedAt || !fromIso || !toIso || (origin !== "owner-export" && origin !== "synthetic-lab")) {
    say("usage: freeze --origin owner-export|synthetic-lab --rows <rows.json> --counted-rows <N counted before exporting> --from <ISO> --to <ISO> --label <export id> --writer-revision <server revision> --collected-at <ISO> --out <frozen.json>");
    finish(2, "freeze needs every argument: the count, the window and the provenance are what make the export checkable");
  }
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(rowsFile, "utf8")); } catch (err) { say(`  the rows file cannot be read as JSON (${err instanceof Error ? err.message : String(err)})`); finish(2, "unreadable export"); }
  if (!Array.isArray(raw)) finish(2, "the rows file is not a JSON array of rows");
  const from = instantMicros(fromIso), to = instantMicros(toIso);
  if (from === null || to === null || from >= to) finish(2, "--from and --to must be two instants, from < to");
  const at = (r: any) => instantMicros(String(r?.computed_at ?? "")) ?? Number.NaN;
  const sorted = [...(raw as any[])].sort((a, b) => (at(a) - at(b)) || (String(a?.snapshot_id) < String(b?.snapshot_id) ? -1 : 1));
  const outside = sorted.filter((r) => !(at(r) >= from! && at(r) < to!)).length;
  const frozenOut = freezeCohort(sorted, {
    origin, label, writerRevision, readerRevision: `check:layover-stored-replay freeze @ ${LAYOVER_ENGINE_VERSION}`, collectedAt,
    scope: { fromIso, toIso, sessionCount: null }, pageSize: sorted.length, pages: 1, rowCountAtStart: counted, rowCountAtEnd: sorted.length,
  });
  const problems = [...verifyFrozenCohort(frozenOut, { rows: counted }), ...sanitizationProblems(frozenOut), ...(outside ? [`${outside} row(s) fall outside [--from, --to)`] : [])];
  if (problems.length) {
    say(`  export REFUSED (${problems.length} problem(s)); no frozen file was written:`);
    for (const p of problems.slice(0, 40)) say(`  - ${p}`);
    finish(2, "the export is not a complete, ordered, sanitized cohort");
  }
  writeFileSync(out, stableJson(frozenOut) + "\n");
  say(`  frozen ${sorted.length} row(s), ${frozenOut.counts.sessions} session(s), engine versions ${JSON.stringify(frozenOut.counts.byEngineVersion)}`);
  say(`  cohort sha256 ${frozenOut.cohortSha256}`);
  say(`  next: check:layover-stored-replay --export ${out} --expect-rows ${sorted.length} --expect-sha256 ${frozenOut.cohortSha256} --previous-engine <tree> --require-replay-all`);
  finish(0, "frozen");
}

const exportFile = arg("--export");
if (!exportFile) { say("usage: --export <frozen-cohort.json> [--previous-engine <dir>] …"); finish(2, "no export named"); }

let frozen: FrozenCohort;
try { frozen = JSON.parse(readFileSync(exportFile, "utf8")); } catch (err) {
  say(`LAYOVER STORED REPLAY — ${exportFile}`);
  say(`evidence REFUSED: the file cannot be read as JSON (${err instanceof Error ? err.message : String(err)})`);
  finish(2, "unreadable evidence");
}
const synthetic = frozen.provenance?.origin !== "owner-export";
say(`LAYOVER STORED REPLAY — ${synthetic ? "SYNTHETIC COHORT (tooling proof only; NO historical claim, R-2 stays pending)" : "OWNER EXPORT"} — ${String(frozen.provenance?.label ?? "")}`);
json.synthetic = synthetic;
json.provenance = frozen.provenance;

// ── 1. the evidence ──────────────────────────────────────────────────────────
const problems = verifyFrozenCohort(frozen, { rows: num("--expect-rows"), cohortSha256: arg("--expect-sha256") ?? undefined, sessions: num("--expect-sessions") });
problems.push(...sanitizationProblems(frozen));
json.evidence = { rows: frozen.counts?.rows, sessions: frozen.counts?.sessions, owners: frozen.counts?.owners, byEngineVersion: frozen.counts?.byEngineVersion, cohortSha256: frozen.cohortSha256, problems };
if (problems.length) {
  say(`evidence REFUSED (${problems.length} problem(s)) — nothing was replayed:`);
  for (const p of problems.slice(0, 40)) say(`  - ${p}`);
  if (problems.length > 40) say(`  … and ${problems.length - 40} more (report.json)`);
  finish(2, "the evidence is not a verified, complete, sanitized cohort");
}
const rows = frozen.rows.map((e) => e.row as CohortRow);
say(`evidence verified: ${rows.length} stored decision(s), ${frozen.counts.sessions} session(s), ${frozen.counts.owners} owner(s); cohort sha256 ${frozen.cohortSha256}`);
say(`  engine versions in the cohort: ${Object.entries(frozen.counts.byEngineVersion).map(([v, n]) => `${v} ×${n}`).join(", ")}`);
say(`  decision instants: ${frozen.clock.firstComputedAt} … ${frozen.clock.lastComputedAt}`);

let finding: string | null = null;
const flag = (why: string) => { finding ??= why; };

// ── 2. same-version replay and the owner boundary ────────────────────────────
const candidateRoot = path.resolve(arg("--candidate-engine") ?? THIS_TREE);
const previousRoot = arg("--previous-engine") ? path.resolve(arg("--previous-engine")!) : null;
if (workDir) mkdirSync(workDir, { recursive: true });
const scratch = workDir ?? (tempScratch = path.join(process.env["TMPDIR"] ?? "/tmp", `layover-stored-replay-${process.pid}`));
mkdirSync(scratch, { recursive: true });

function runner(mode: "decide" | "replay", root: string, input: string, out: string): unknown {
  const r = spawnSync(process.execPath, ["--import", "tsx/esm", RUNNER, mode, "--engine-root", root, mode === "decide" ? "--facts" : "--rows", input, "--out", out], {
    cwd: THIS_TREE, encoding: "utf8", env: { ...process.env, LOG_LEVEL: process.env["LOG_LEVEL"] ?? "silent" }, maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0 || !existsSync(out)) {
    say(`  engine process FAILED (${mode}, ${root}): exit ${r.status}; ${String(r.stderr ?? "").trim().split("\n").slice(-3).join(" | ")}`);
    finish(2, `the ${mode} process for ${root} could not run`);
  }
  return JSON.parse(readFileSync(out, "utf8"));
}

const owner = replayCohort(rows, null);
const rowsFile = path.join(scratch, "rows.json");
writeFileSync(rowsFile, stableJson(rows) + "\n");
type ReplayOut = { engineVersion: string; feasibilityVersion: string; summary: { read: number; replayed: number; matched: number; mismatched: number; refused: number; refusalsByReason: Record<string, number>; results: Array<{ sessionId: string; snapshotId: string; status: string; refusal: string | null; mismatchedFields: string[] }> } };
const replays: Array<{ role: string; out: ReplayOut }> = [];
replays.push({ role: "candidate", out: runner("replay", candidateRoot, rowsFile, path.join(scratch, "replay-candidate.json")) as ReplayOut });
if (previousRoot) replays.push({ role: "previous", out: runner("replay", previousRoot, rowsFile, path.join(scratch, "replay-previous.json")) as ReplayOut });

say();
say("SAME-VERSION REPLAY (each engine replays the rows as written; other arithmetic is refused, never recomputed)");
json.replay = {};
for (const { role, out } of replays) {
  const s = out.summary;
  say(`  ${role} engine ${out.engineVersion} (${out.feasibilityVersion}): read ${s.read}, replayed ${s.replayed}, matched ${s.matched}, mismatched ${s.mismatched}, refused ${s.refused} ${JSON.stringify(s.refusalsByReason)}`);
  for (const r of s.results.filter((x) => x.status === "mismatch")) say(`    ✗ MISMATCH ${rowHandle(`${r.sessionId}#${r.snapshotId}`)} ${r.snapshotId}: ${r.mismatchedFields.join(", ")}`);
  if (s.mismatched > 0) flag(`${s.mismatched} stored decision(s) do not reproduce under their own engine (${role})`);
  (json.replay as Record<string, unknown>)[role] = { engineVersion: out.engineVersion, feasibilityVersion: out.feasibilityVersion, ...s, results: s.results.map((r) => ({ row: rowHandle(`${r.sessionId}#${r.snapshotId}`), snapshotId: r.snapshotId, status: r.status, refusal: r.refusal, mismatchedFields: r.mismatchedFields })) };
}
// A row no supplied engine replayed: its version is genuinely not running here. It is listed, never recomputed;
// with --require-replay-all (an owner export that claims full coverage) it is a finding.
const unreplayed = rows.filter((_, i) => replays.every((r) => r.out.summary.results[i]?.status === "refused"));
const unusable = replays.reduce((n, r) => n + (r.out.summary.refusalsByReason["INPUTS_UNUSABLE"] ?? 0), 0);
if (unusable > 0) flag(`${unusable} stored input set(s) could not be decided by their own engine (INPUTS_UNUSABLE)`);
if (unreplayed.length && process.argv.includes("--require-replay-all")) flag(`${unreplayed.length} row(s) were replayed by no supplied engine and --require-replay-all is set`);
json.unreplayed = unreplayed.map((r) => ({ row: rowHandle(`${r.session_id}#${r.snapshot_id}`), snapshotId: r.snapshot_id, engineVersion: r.engine_version, feasibilityVersion: r.feasibility_version }));
const versions = Object.keys(frozen.counts.byEngineVersion);
const covered = new Set(replays.map((r) => r.out.engineVersion));
const uncovered = versions.filter((v) => !covered.has(v));
for (const v of uncovered) say(`  not replayed: ${frozen.counts.byEngineVersion[v]} row(s) of engine ${v} — no engine of that version was supplied (refused by every engine, listed in report.json "unreplayed")`);
if (unreplayed.length && !uncovered.length) say(`  not replayed: ${unreplayed.length} row(s) whose record shape no supplied engine runs (RECORD_SHAPE_CHANGED), listed in report.json "unreplayed"`);
const replayedTotal = replays.reduce((n, r) => n + r.out.summary.replayed, 0);
if (replayedTotal === 0) { say("  VACUOUS: no row was replayed by any engine"); finish(1, "nothing replayed: a cohort no engine can replay proves nothing"); }
say(`  preserved version refusals: ${replays.map((r) => `${r.role} refused ${r.out.summary.refusalsByReason["ENGINE_VERSION_CHANGED"] ?? 0} row(s) of other arithmetic`).join("; ")}`);
say(`  owner boundary: ${owner.ownerViolations.length === 0 ? `ok — every session has one owner and every stored input set names its own session (${owner.rows.length} rows)` : `${owner.ownerViolations.length} VIOLATION(S)`}`);
for (const v of owner.ownerViolations.slice(0, 20)) say(`    ✗ ${rowHandle(`${v.sessionId}#${v.snapshotId}`)} ${v.snapshotId}: owner ${v.owner}, inputs session ${v.inputsSession}`);
if (owner.ownerViolations.length) flag(`${owner.ownerViolations.length} row(s) violate the owner boundary`);
json.owner = { violations: owner.ownerViolations.map((v) => ({ row: rowHandle(`${v.sessionId}#${v.snapshotId}`), snapshotId: v.snapshotId, owner: v.owner, inputsSession: v.inputsSession })) };

// ── 3. cross-version comparison ──────────────────────────────────────────────
if (previousRoot) {
  const exported = rows.map(factsFromStoredRow);
  const facts = exported.filter((x): x is { ok: true; facts: EngineFacts } => x.ok).map((x) => x.facts);
  const unexportable = exported.filter((x): x is { ok: false; rowKey: string; reason: string } => !x.ok);
  const factsFile = path.join(scratch, "facts.json");
  writeFileSync(factsFile, stableJson({ format: "rumazi.layover.engine-facts/1", cohortSha256: frozen.cohortSha256, facts }) + "\n");
  const prev = runner("decide", previousRoot, factsFile, path.join(scratch, "decide-previous.json")) as EngineRun;
  const cand = runner("decide", candidateRoot, factsFile, path.join(scratch, "decide-candidate.json")) as EngineRun;
  const cmp: EngineComparison = compareEngineRuns(prev, cand);
  const factsByKey = new Map(facts.map((f) => [f.rowKey, f]));
  const storedByKey = new Map(rows.map((r) => [`${r.session_id}#${r.snapshot_id}`, r]));

  say();
  say(`CROSS-VERSION COMPARISON over identical exported facts, original clock — previous ${prev.engineVersion} (${prev.feasibilityVersion}) → candidate ${cand.engineVersion} (${cand.feasibilityVersion})`);
  say(`  both engines ran in their own process: previous ${previousRoot}; candidate ${candidateRoot}`);
  say(`  wall-clock reads during certification: previous ${prev.rows.reduce((n, r) => n + r.clockReads, 0)}, candidate ${cand.rows.reduce((n, r) => n + r.clockReads, 0)}`);

  // An engine handed the facts of a decision its OWN version stored must decide exactly what was stored.
  const selfCheck: string[] = [];
  for (const run of [prev, cand]) {
    for (const r of run.rows) {
      const stored = storedByKey.get(r.rowKey)!;
      if (stored.engine_version !== run.engineVersion || stored.feasibility_version !== run.feasibilityVersion) continue;
      const d = r.decision;
      const bad = r.error ? [`error: ${r.error}`] : [
        ...(r.reproducedStoredHash ? [] : ["input hash"]),
        ...(d.result.verdict !== stored.verdict ? ["verdict"] : []),
        ...(Date.parse(d.result.hardReturnTime) !== Date.parse(stored.hard_return_time) ? ["hard return"] : []),
        ...(d.result.usableMinutes !== stored.usable_minutes ? ["usable minutes"] : []),
        ...(d.result.totalBufferMin !== stored.total_buffer_min ? ["total buffer"] : []),
        ...(stored.rules_applied && d.rulesApplied.join("|") !== [...stored.rules_applied].join("|") ? ["rules"] : []),
        ...(d.reasonCodes.join("|") !== (stored.reason_codes ?? []).join("|") ? ["reason codes"] : []),
      ];
      if (bad.length) selfCheck.push(`${rowHandle(r.rowKey)} (${run.engineVersion}): ${bad.join(", ")}`);
    }
  }
  const ownVersionRows = [prev, cand].reduce((n, run) => n + rows.filter((s) => s.engine_version === run.engineVersion && s.feasibility_version === run.feasibilityVersion).length, 0);
  say(`  fact export is lossless for the stored version: ${selfCheck.length === 0 ? `yes — ${ownVersionRows} row(s) re-decided from exported facts by their own engine reproduce the stored hash, verdict, deadline, usable time, buffer, rules and reason codes` : `NO (${selfCheck.length})`}`);
  for (const s of selfCheck.slice(0, 20)) say(`    ✗ ${s}`);
  if (selfCheck.length) flag(`${selfCheck.length} row(s): the exported facts do not reproduce the stored decision under its own engine`);
  for (const u of unexportable) { say(`  ✗ facts not exportable: ${rowHandle(u.rowKey)}: ${u.reason}`); flag("a stored row's facts could not be exported"); }

  say(`  compared ${cmp.comparable.length}; not comparable ${cmp.notComparable.length}; failed ${cmp.failed.length}; changed ${cmp.changes.length}; highlights ${cmp.highlights.length}${cmp.vacuous ? " — VACUOUS: nothing lined up" : ""}`);
  if (cmp.vacuous) flag("the cross-version comparison compared nothing");
  for (const f of cmp.failed) { say(`  ✗ ${f.engine} engine could not decide ${rowHandle(f.rowKey)}: ${f.error}`); flag("an engine could not decide a row"); }

  let accepted = new Map<string, string>();
  const acceptFile = arg("--accept");
  if (acceptFile) {
    const list = JSON.parse(readFileSync(acceptFile, "utf8")) as Array<{ rowKey?: string; row?: string; reason: string }>;
    // Keyed by the row's handle as the report prints it (`row:…`) or its raw key; a reason shorter than 12 characters is not a review.
    const byKey = new Map(list.filter((a) => typeof a.reason === "string" && a.reason.trim().length >= 12).map((a) => [String(a.rowKey ?? (a as { row?: string }).row), a.reason.trim()]));
    accepted = new Map(cmp.changes.flatMap((c) => { const r = byKey.get(c.rowKey) ?? byKey.get(rowHandle(c.rowKey)); return r ? [[c.rowKey, r] as [string, string]] : []; }));
  }
  const describe = (c: (typeof cmp.changes)[number]) => {
    const parts: string[] = [];
    if (c.laterDeadlineMin) parts.push(`deadline LATER by ${c.laterDeadlineMin} min`);
    if (c.earlierDeadlineMin) parts.push(`deadline earlier by ${c.earlierDeadlineMin} min`);
    if (c.verdict) parts.push(`verdict ${c.verdict.from} → ${c.verdict.to} (${c.verdict.direction.replace("_", " ")})`);
    if (c.usableMinutes) parts.push(`usable ${c.usableMinutes.from} → ${c.usableMinutes.to} min`);
    return parts.join("; ") || "no traveller-facing field moved";
  };
  const stored = (key: string) => { const s = storedByKey.get(key)!; return `stored by ${s.engine_version}: ${s.verdict}, return by ${s.hard_return_time}, usable ${s.usable_minutes} min`; };
  if (cmp.highlights.length) {
    say();
    say("  ⚠ READ FIRST — the candidate gives MORE time or MORE freedom than the previous engine, on the same facts:");
    for (const c of cmp.highlights) {
      const ok = accepted.get(c.rowKey);
      say(`  ⚠ ${rowHandle(c.rowKey)} ${describe(c)}${ok ? `  [reviewed: ${ok}]` : "  [NOT REVIEWED]"}`);
      say(`      ${stored(c.rowKey)}`);
      say(`      fields: ${c.fields.join(", ")}${c.rulesAdded.length ? ` | rules added: ${c.rulesAdded.join(", ")}` : ""}${c.rulesRemoved.length ? ` | rules removed: ${c.rulesRemoved.join(", ")}` : ""}${c.reasonCodesRemoved.length ? ` | refusal/reason codes removed: ${c.reasonCodesRemoved.join(", ")}` : ""}${c.reasonCodesAdded.length ? ` | reason codes added: ${c.reasonCodesAdded.join(", ")}` : ""}`);
      say(`      facts: ${JSON.stringify(factSummary(factsByKey.get(c.rowKey)!))}`);
    }
    const unreviewed = cmp.highlights.filter((c) => !accepted.has(c.rowKey));
    if (unreviewed.length) flag(`${unreviewed.length} later deadline(s) or newly permissive verdict(s) not reviewed`);
  }
  const rest = cmp.changes.filter((c) => !c.highlight);
  if (rest.length) {
    say();
    say("  other changes (more conservative, or not traveller-facing):");
    for (const c of rest) {
      say(`  - ${rowHandle(c.rowKey)} ${describe(c)}; fields: ${c.fields.join(", ")}${c.rulesAdded.length ? ` | rules added: ${c.rulesAdded.join(", ")}` : ""}${c.rulesRemoved.length ? ` | rules removed: ${c.rulesRemoved.join(", ")}` : ""}${c.reasonCodesAdded.length ? ` | reason codes added: ${c.reasonCodesAdded.join(", ")}` : ""}${c.reasonCodesRemoved.length ? ` | reason codes removed: ${c.reasonCodesRemoved.join(", ")}` : ""}`);
      say(`      ${stored(c.rowKey)}`);
    }
  }
  if (cmp.notComparable.length) {
    say();
    say("  not compared — an input contract cannot carry these stored facts (the row is NOT approximated):");
    const byFacts = new Map<string, string[]>();
    for (const n of cmp.notComparable) {
      const k = `${n.engine}: ${[...new Set(n.droppedFacts.map((p) => p.replace(/\[\d+\]/g, "[]").split(".").slice(0, 3).join(".")))].join(", ")}`;
      byFacts.set(k, [...(byFacts.get(k) ?? []), rowHandle(n.rowKey)]);
    }
    for (const [k, handles] of byFacts) say(`  - ${handles.length} row(s), ${k} (${handles.join(" ")})`);
  }
  const unchanged = cmp.comparable.length - cmp.changes.length;
  say();
  say(`  identical traveller-facing decision on ${unchanged} of ${cmp.comparable.length} comparable row(s)`);
  json.comparison = {
    previous: cmp.previous, candidate: cmp.candidate, comparable: cmp.comparable.length, notComparable: cmp.notComparable.map((n) => ({ row: rowHandle(n.rowKey), engine: n.engine, droppedFacts: n.droppedFacts })),
    failed: cmp.failed.map((f) => ({ row: rowHandle(f.rowKey), engine: f.engine, error: f.error })),
    selfCheck,
    changes: cmp.changes.map((c) => ({ row: rowHandle(c.rowKey), highlight: c.highlight, reviewed: accepted.get(c.rowKey) ?? null, laterDeadlineMin: c.laterDeadlineMin, earlierDeadlineMin: c.earlierDeadlineMin, verdict: c.verdict, usableMinutes: c.usableMinutes, fields: c.fields, rulesAdded: c.rulesAdded, rulesRemoved: c.rulesRemoved, reasonCodesAdded: c.reasonCodesAdded, reasonCodesRemoved: c.reasonCodesRemoved, storedEngine: storedByKey.get(c.rowKey)!.engine_version, facts: factSummary(factsByKey.get(c.rowKey)!) })),
    clockReads: { previous: prev.rows.reduce((n, r) => n + r.clockReads, 0), candidate: cand.rows.reduce((n, r) => n + r.clockReads, 0) },
  };
} else {
  say();
  say("CROSS-VERSION COMPARISON: not run (no --previous-engine)");
}

say();
say(`R-2 historical replay: ${synthetic ? "PENDING — this cohort is synthetic; it proves the reader, the replay and the comparison, not production history" : "evidence from an owner export; the gate's owner decides"}`);
say(`running tree: engine ${LAYOVER_ENGINE_VERSION}, record shape ${LAYOVER_FEASIBILITY_VERSION}`);
if (finding) finish(1, finding);
finish(0, "verified, replayed, compared; nothing unreviewed");
