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
 *     [--expect-sessions N]                    (an owner export must state its rows and sha256)
 *     [--previous-engine <api-server dir>]     the engine to compare against, run in its own process
 *     [--candidate-engine <api-server dir>]    default: this tree
 *     [--replay-engine <api-server dir>]…      a historical engine, run only to replay the rows it wrote. Repeatable, in any
 *                                              order, at most one per engine version and record format
 *     [--accept <reviewed.json>]               [{ "row": "row:…", "outcome": "<sha256>", "reason" }] for changes a person
 *                                              has reviewed. `outcome` is printed beside each change and covers both
 *                                              decisions and both engine versions, so a review never outlives its result
 *     [--report <dir>]                         writes report.txt and report.json, for sharing: opaque row handles, and
 *                                              no exact time or export digest. The terminal prints the same text
 *     [--audit-report <dir>]                   writes audit.txt and audit.json, RESTRICTED: the same findings with the exact
 *                                              decision times and the export digest. Never inside the --report directory
 *     --require-replay-all                     mandatory for an owner export: every stored decision needs an engine that
 *                                              replays it. A row no supplied engine replays is a finding either way
 *
 *   node --import tsx/esm src/scripts/checkLayoverStoredReplay.ts preflight --export <frozen-cohort.json> [engines as above]
 *       which engines the cohort needs, which are supplied, and how their rows
 *       would count. Verifies the evidence, replays nothing, certifies nothing.
 *
 *     [--deployment-record <boundary.json>]    for a version pair released with two rule sets: which build served when, from
 *                                              the owner's deployment records (layoverDeploymentBoundary.ts). Without it an
 *                                              owner export's rows of that pair stay blocked
 *
 *   … split --export <frozen.json> --deployment-record <boundary.json> --out-before <new.json> --out-after <new.json>
 *       two cohorts for an export that spans the boundary. The original is only
 *       read. A row the record does not place on one side refuses the split.
 *   … combine --export <the original> --deployment-record <the same> --before-audit <dir> --after-audit <dir>
 *       the only place a split export can become eligible: both parts must have
 *       passed, each under its own digest, this record and one candidate engine.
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
 *      arithmetic is REFUSED and listed, never recomputed. An engine answers for
 *      a row only when both its version and its record format wrote it, and each
 *      row is counted once. An engine tree older than stored replay goes through
 *      layoverLegacyReplayAdapter: its own arithmetic, only the comparison added.
 *      Which source each tree IS comes from its digest, not its version. The owner boundary:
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
 *         version's engine decides differently from what was stored, a
 *         later deadline / newly permissive verdict (a regression) or more
 *         usable time (recorded apart) nobody has reviewed, a review that no
 *         longer matches a result, or a row no supplied engine replays. Every
 *         finding is listed.
 * EXIT 2  the evidence, an option, a review file or an engine's output was
 *         refused, or the command could not run. Refusals name the problem and
 *         the row number, never a value from the file.
 *
 * INTERRUPTED: both reports say INCOMPLETE from the first moment, so a run that
 * was stopped, or an older report in the same directory, cannot read as a pass.
 *
 * A synthetic cohort (`provenance.origin: synthetic-lab`) proves the tooling,
 * never history: the report says so on its first line.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import {
  COHORT_COLUMNS,
  compareEngineRuns,
  ENGINE_RUN_FORMAT,
  VERDICT_PERMISSIVENESS,
  factSummary,
  factsFromStoredRow,
  freezeCohort,
  instantMicros,
  replayCohort,
  rowHandle,
  sha256,
  stableJson,
  verifyFrozenCohort,
  type CohortRow,
  type EngineComparison,
  type EngineFacts,
  type EngineRun,
  type FrozenCohort,
} from "../services/layover/replay/layoverStoredCohort.js";
import { engineSource, sourcesOnDisk } from "../services/layover/replay/layoverEngineSource.js";
import { HISTORICAL_ENGINES, ruleSetsOf, treatmentOf, type Treatment } from "../services/layover/replay/layoverHistoricalEngines.js";
import { boundaryProblems, partOf, sideOf, SIDES, splitCohort, type DeploymentBoundary, type Side } from "../services/layover/replay/layoverDeploymentBoundary.js";
import { LAYOVER_ENGINE_VERSION } from "../services/airport/LayoverSafetyEngine.js";
import { LAYOVER_FEASIBILITY_VERSION } from "../services/airport/LayoverFeasibility.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const THIS_TREE = path.resolve(HERE, "../..");
const RUNNER = path.join(HERE, "runLayoverEngineFacts.ts");

function arg(name: string): string | null {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1]! : null;
}
const num = (name: string) => {
  const v = arg(name);
  if (v === null) return undefined;
  if (!/^\d+$/.test(v)) finish(2, `${name} must be a whole number`);
  return Number(v);
};

/** Every value of a repeatable option. */
const argsOf = (name: string) => process.argv.flatMap((a, i) => (a === name && process.argv[i + 1] !== undefined ? [process.argv[i + 1]!] : []));

const lines: string[] = [], auditLines: string[] = [];
/** One line in both reports. */
const say = (s = "") => { lines.push(s); auditLines.push(s); };
/** An exact time or the export digest: the restricted audit report only. */
const sayRestricted = (s: string) => { auditLines.push(s); };
const json: Record<string, unknown> = { command: "check:layover-stored-replay" };
/** What only the restricted audit report may hold. */
const restricted: Record<string, unknown> = {};
const directory = (name: string) => { const d = arg(name); return d === null || d === "" || d.startsWith("--") ? null : d; };
const reportDir = directory("--report");
let auditDir = directory("--audit-report");
/** Every finding, in the order it was found. The exit line names the first; none is lost. */
const findings: string[] = [];
const isObject = (v: unknown): v is Record<string, any> => v !== null && typeof v === "object" && !Array.isArray(v);
const flag = (why: string) => { if (!findings.includes(why)) findings.push(why); };

function writeReport(dir: string, name: string, text: string, body: unknown): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const [ext, content] of [["txt", text], ["json", stableJson(body) + "\n"]] as const) {
    // Whole or not at all: a reader never meets half a report.
    const file = path.join(dir, `${name}.${ext}`), partial = `${file}.partial`;
    writeFileSync(partial, content, { mode: 0o600 });
    chmodSync(partial, 0o600); // an existing file keeps its old mode otherwise
    renameSync(partial, file);
  }
}

/** Before anything is checked, both reports stop saying whatever an earlier run said. */
function startReports(): void {
  const why = "INCOMPLETE: this run has not finished, or was stopped. Nothing is verified.";
  const body = { command: "check:layover-stored-replay", complete: false, certification: { eligible: false, blockedBy: ["the run did not finish"] }, exit: { code: null, why } };
  try {
    if (auditDir) writeReport(auditDir, "audit", `${why}\n`, { ...body, audience: "restricted" });
    if (reportDir) writeReport(reportDir, "report", `${why}\n`, { ...body, audience: "shareable" });
  } catch {
    process.stderr.write("a report could not be written\n");
    process.exit(2);
  }
}

/** What stands between this result and certification, beyond the exit code. */
const blockedBy: string[] = [];
const block = (why: string) => { if (!blockedBy.includes(why)) blockedBy.push(why); };

let removeScratch: (() => void) | undefined;

function finish(code: 0 | 1 | 2, why: string): never {
  // A successful report must not survive a failure to remove private inputs.
  // Filesystem errors can contain their full paths. Keep those out of both reports.
  try {
    removeScratch?.();
  } catch {
    code = 2;
    why = "could not remove temporary replay files";
  }
  if (findings.length) {
    say();
    say(`FINDINGS (${findings.length})`);
    for (const f of findings) say(`  ✗ ${f}`);
  }
  json.findings = findings;
  json.complete = true;
  if (!FREEZING) {
    if (code !== 0) block(code === 1 ? "there are findings" : "the run was refused");
    json.certification = { eligible: blockedBy.length === 0, blockedBy };
    say();
    say(blockedBy.length ? `certification: NOT ELIGIBLE — ${blockedBy.join("; ")}` : "certification: eligible for the gate owner's decision");
  }
  say();
  say(`exit ${code}: ${why}`);
  json.exit = { code, why };
  const text = lines.join("\n") + "\n";
  process.stdout.write(text);
  try {
    if (auditDir) {
      const note = "RESTRICTED AUDIT REPORT — holds exact decision times and the export digest. Share report.txt and report.json instead.";
      writeReport(auditDir, "audit", [note, ...auditLines].join("\n") + "\n", { ...json, audience: "restricted", restricted });
    }
    if (reportDir) writeReport(reportDir, "report", text, { ...json, audience: "shareable" });
  } catch {
    process.stderr.write("a report could not be written\n");
    process.exit(2);
  }
  process.exit(code);
}

// ── options: a mistyped or valueless check must not read as a check that passed ──
const FREEZING = process.argv[2] === "freeze", PREFLIGHT = process.argv[2] === "preflight";
const SPLITTING = process.argv[2] === "split", COMBINING = process.argv[2] === "combine";
const REPEATABLE = "--replay-engine";
const VALUE_OPTIONS = new Set(FREEZING
  ? ["--origin", "--rows", "--counted-rows", "--from", "--to", "--label", "--writer-revision", "--collected-at", "--out", "--report", "--audit-report"]
  : SPLITTING || COMBINING
  ? ["--export", "--expect-rows", "--expect-sha256", "--expect-sessions", "--deployment-record", ...(SPLITTING ? ["--out-before", "--out-after"] : ["--before-audit", "--after-audit"]), "--report", "--audit-report"]
  : ["--export", "--expect-rows", "--expect-sha256", "--expect-sessions", "--deployment-record", "--previous-engine", "--candidate-engine", REPEATABLE, ...(PREFLIGHT ? [] : ["--accept"]), "--report", "--audit-report"]);
{
  if (reportDir && auditDir) {
    const inside = path.relative(path.resolve(reportDir), path.resolve(auditDir));
    if (inside === "" || (inside.split(path.sep)[0] !== ".." && !path.isAbsolute(inside))) {
      auditDir = null;
      finish(2, "--audit-report must be outside the --report directory: the shared directory may not hold restricted evidence");
    }
  }
  startReports();
  const given = process.argv.slice(FREEZING || PREFLIGHT || SPLITTING || COMBINING ? 3 : 2);
  if (given[0] === "--") given.shift(); // the package runner's separator
  const seen = new Set<string>();
  for (let i = 0; i < given.length; i += 1) {
    const name = given[i]!;
    const takesValue = VALUE_OPTIONS.has(name);
    // The unknown text itself is not echoed: it can be a value that lost its option.
    if (!takesValue && (FREEZING || SPLITTING || COMBINING || name !== "--require-replay-all")) finish(2, `argument ${i + 1} is not an option of this command`);
    if (seen.has(name) && name !== REPEATABLE) finish(2, `${name} is given twice`);
    seen.add(name);
    if (takesValue) {
      i += 1;
      if (given[i] === undefined || given[i] === "" || given[i]!.startsWith("--")) finish(2, `${name} needs a value`);
    }
  }
}

// ── the sanitized contract: the cohort's columns and nothing that looks private ──
const allowed = new Set(COHORT_COLUMNS.split(","));
/** Version columns are printed, so they may hold a version and nothing else. */
const VERSION = /^\d[\w.+-]{0,63}$/;
/** The stored input sets are camelCase, the columns snake_case; one pattern reads both. */
const snake = (k: string) => k.replace(/([a-z0-9])([A-Z])/g, "$1_$2");
/** Keys that would mean private data reached the export. Airport coordinates are a public fact inside the hashed inputs. */
const PRIVATE_KEY = /(^|_)(email|phone|token|password|secret|credential|cookie|gps|location|latitude|longitude|lat|lng|lon|coords|coordinates|device|ip_address|name|handle|note|message|text)$/i;
function sanitizationProblems(f: { rows?: unknown }): string[] {
  const problems: string[] = [];
  const scan = (v: unknown, at: string, out: string[]) => {
    if (Array.isArray(v)) { v.forEach((x, i) => scan(x, `${at}[${i}]`, out)); return; }
    if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        if (PRIVATE_KEY.test(snake(k)) && !/^inputs\.airport\.(lat|lng)$/.test(`${at}.${k}`.replace(/^row\./, ""))) out.push(`${at}.${k}`);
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
    for (const c of ["engine_version", "feasibility_version"]) {
      if (typeof row[c] === "string" && !VERSION.test(row[c] as string)) problems.push(`row ${i}: ${c} is not a version`);
    }
    const found: string[] = [];
    scan(row, "row", found);
    if (found.length) problems.push(`row ${i}: keys that look private: ${found.slice(0, 5).join(", ")}`);
  });
  return problems;
}

/**
 * `Date.parse` rolls 30 February into March, which would silently move a
 * window's edge. A calendar date must name a day that exists.
 */
function realInstant(text: unknown): boolean {
  if (typeof text !== "string" || instantMicros(text) === null) return false;
  const day = text.trim().slice(0, 10);
  return new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) === day;
}
function calendarProblems(f: Partial<FrozenCohort>): string[] {
  const p = f.provenance;
  const problems = [p?.scope?.fromIso, p?.scope?.toIso, p?.collectedAt].every(realInstant) ? [] : ["invalid provenance window: a date that does not exist"];
  if (Array.isArray(f.rows)) f.rows.forEach((e, i) => { if (!realInstant(e?.row?.computed_at)) problems.push(`row ${i}: computed_at is not an instant`); });
  return problems;
}

/**
 * What a refusal may say. The verifier's own messages quote identifiers and
 * labels, so a report carries a fixed phrase and row numbers instead.
 */
const PROBLEM_PHRASES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^row \d+: (column .* is |not an object|computed_at is not)/, "incomplete or malformed row"],
  [/^row \d+: columns outside/, "columns outside the sanitized contract"],
  [/^row \d+: keys that look private/, "keys that look private"],
  [/^row \d+: \w+ is not a version/, "version column is not a version"],
  [/^row \d+: outside declared window|fall outside \[--from/, "outside the declared window"],
  [/^row \d+ .*does not match its sha256/, "row does not match its own sha256"],
  [/^row \d+: snapshot .* appears twice/, "snapshot appears twice"],
  [/^row \d+: session\/input hash pair appears twice/, "one session stores one input hash twice"],
  [/^row \d+: out of /, "out of (computed_at, snapshot_id) order"],
  [/^format is /, "unknown cohort format"],
  [/^(rows is not a list|not a frozen cohort object)/, "not a frozen cohort"],
  [/^(provenance\.|unexpected (provenance|scope) field)/, "provenance fields are missing or unexpected"],
  [/^invalid (provenance window|collection time)/, "window or collection time is not valid"],
  [/^page count or size/, "page count or size does not match the rows"],
  [/^provenance counts /, "counted rows differ from the rows in the file"],
  [/^declared session count/, "declared session count does not match the rows"],
  [/^decision clock/, "decision clock does not match the rows"],
  [/^the cohort is empty/, "the cohort is empty"],
  [/^cohortSha256 does not match/, "cohort does not match its own sha256"],
  [/^counts do not match/, "counts do not match the rows"],
  [/^expected \d+ row/, "row count is not the producer's"],
  [/^expected cohort sha256/, "cohort sha256 is not the producer's"],
  [/^expected \d+ session/, "session count is not the producer's"],
];
function reportProblems(problems: readonly string[]): void {
  const byPhrase = new Map<string, Set<number>>();
  for (const p of problems) {
    const phrase = PROBLEM_PHRASES.find(([re]) => re.test(p))?.[1] ?? "other problem";
    const at = byPhrase.get(phrase) ?? new Set<number>();
    const row = /^row (\d+)/.exec(p);
    if (row) at.add(Number(row[1]));
    byPhrase.set(phrase, at);
  }
  json.evidence = { problems: [...byPhrase].map(([problem, at]) => ({ problem, rows: [...at] })) };
  for (const [phrase, at] of byPhrase) {
    const shown = [...at].slice(0, 20);
    say(`  ✗ ${phrase}${at.size ? ` (row ${shown.join(", ")}${at.size > shown.length ? ` and ${at.size - shown.length} more` : ""}, counted from 0)` : ""}`);
  }
}

// ── freeze: an owner's raw export (a JSON array of rows) → a verified frozen cohort ──
if (FREEZING) {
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
  try { raw = JSON.parse(readFileSync(rowsFile, "utf8")); } catch { finish(2, "unreadable export"); }
  if (!Array.isArray(raw)) finish(2, "the rows file is not a JSON array of rows");
  const from = instantMicros(fromIso), to = instantMicros(toIso);
  if (from === null || to === null || from >= to || !realInstant(fromIso) || !realInstant(toIso)) finish(2, "--from and --to must be two instants, from < to");
  if (raw.some(r => !r || typeof r !== "object" || Array.isArray(r))) finish(2, "invalid row in export");
  const at = (r: any) => instantMicros(String(r?.computed_at ?? "")) ?? Number.NaN;
  const sorted = [...(raw as any[])].sort((a, b) => (at(a) - at(b)) || (String(a?.snapshot_id) < String(b?.snapshot_id) ? -1 : 1));
  const outside = sorted.filter((r) => !(at(r) >= from! && at(r) < to!)).length;
  const frozenOut = freezeCohort(sorted, {
    origin, label, writerRevision, readerRevision: `check:layover-stored-replay freeze @ ${LAYOVER_ENGINE_VERSION}`, collectedAt,
    scope: { fromIso, toIso, sessionCount: null }, pageSize: sorted.length, pages: 1, rowCountAtStart: counted, rowCountAtEnd: sorted.length,
  });
  const problems = [...verifyFrozenCohort(frozenOut, { rows: counted }), ...sanitizationProblems(frozenOut), ...calendarProblems(frozenOut), ...(outside ? [`${outside} row(s) fall outside [--from, --to)`] : [])];
  if (problems.length) {
    say(`  export REFUSED (${problems.length} problem(s)); no frozen file was written:`);
    reportProblems(problems);
    finish(2, "the export is not a complete, ordered, sanitized cohort");
  }
  try { writeFileSync(out, stableJson(frozenOut) + "\n", { mode: 0o600, flag: "wx" }); }
  catch { finish(2, "could not create a new frozen file"); }
  say(`  frozen ${sorted.length} row(s), ${frozenOut.counts.sessions} session(s), engine versions ${JSON.stringify(frozenOut.counts.byEngineVersion)}`);
  restricted.cohortSha256 = frozenOut.cohortSha256;
  say("  cohort sha256: read cohortSha256 in the frozen file (not printed: this output may be shared)");
  sayRestricted(`  cohort sha256 ${frozenOut.cohortSha256}`);
  say(`  next: check:layover-stored-replay --export <frozen.json> --expect-rows ${sorted.length} --expect-sha256 <cohortSha256> --previous-engine <tree> --require-replay-all --report <shared dir> --audit-report <restricted dir>`);
  finish(0, "frozen");
}

const exportFile = arg("--export");
if (!exportFile) { say("usage: --export <frozen-cohort.json> [--previous-engine <dir>] …"); finish(2, "no export named"); }

let frozen: FrozenCohort;
try { frozen = JSON.parse(readFileSync(exportFile, "utf8")); } catch {
  finish(2, "unreadable evidence");
}
if (!frozen || typeof frozen !== "object") finish(2, "invalid evidence format");

// Never copy unverified values, JSON parse snippets or free-text labels into reports.
const problems = verifyFrozenCohort(frozen, { rows: num("--expect-rows"), cohortSha256: arg("--expect-sha256") ?? undefined, sessions: num("--expect-sessions") });
problems.push(...calendarProblems(frozen));
const privateFields = sanitizationProblems(frozen);
if (problems.length || privateFields.length) {
  say(`evidence REFUSED (${problems.length} validity, ${privateFields.length} privacy). Nothing replayed.`);
  reportProblems([...problems, ...privateFields]);
  finish(2, "the evidence is not a verified, complete, sanitized cohort");
}
const synthetic = frozen.provenance.origin !== "owner-export";
// A file refrozen after losing rows agrees with itself. Only the producer's own figures can tell.
if (!synthetic && (arg("--expect-rows") === null || arg("--expect-sha256") === null)) {
  finish(2, "an owner export needs the producer's --expect-rows and --expect-sha256");
}
if (!synthetic && !PREFLIGHT && !SPLITTING && !COMBINING && !process.argv.includes("--require-replay-all")) {
  finish(2, "an owner export needs --require-replay-all: a missing engine blocks certification");
}
if (arg("--accept") && !arg("--previous-engine")) finish(2, "--accept reviews a comparison: it needs --previous-engine");
say(`LAYOVER STORED REPLAY — ${synthetic ? "SYNTHETIC COHORT (tooling proof only, R-2 stays pending)" : "OWNER EXPORT"}`);
json.synthetic = synthetic;
if (synthetic) block("the cohort is synthetic");
if (PREFLIGHT) block("a preflight replays nothing");
json.provenance = { origin: frozen.provenance.origin };
json.evidence = { rows: frozen.counts.rows, sessions: frozen.counts.sessions, owners: frozen.counts.owners, byEngineVersion: frozen.counts.byEngineVersion };
Object.assign(restricted, {
  cohortSha256: frozen.cohortSha256, collectedAt: frozen.provenance.collectedAt,
  window: { from: frozen.provenance.scope.fromIso, to: frozen.provenance.scope.toIso }, clock: frozen.clock,
});
const rows = frozen.rows.map((e) => e.row as CohortRow);
say(`evidence verified: ${rows.length} stored decision(s), ${frozen.counts.sessions} session(s), ${frozen.counts.owners} owner(s)`);
sayRestricted(`  cohort sha256 ${frozen.cohortSha256}`);
say(`  engine versions in the cohort: ${Object.entries(frozen.counts.byEngineVersion).map(([v, n]) => `${v} ×${n}`).join(", ")}`);
sayRestricted(`  decision instants: ${frozen.clock.firstComputedAt} … ${frozen.clock.lastComputedAt}`);

// ── the deployment boundary: who wrote a row whose version does not say ──────
let boundary: DeploymentBoundary | null = null;
const boundaryFile = arg("--deployment-record");
if (boundaryFile) {
  let read: unknown;
  try { read = JSON.parse(readFileSync(boundaryFile, "utf8")); } catch { finish(2, "unreadable deployment record"); }
  const wrong = boundaryProblems(read);
  if (wrong.length) { for (const w of wrong) say(`  ✗ ${w}`); finish(2, "the deployment record does not establish the boundary: the affected rows stay blocked"); }
  boundary = read as DeploymentBoundary;
  restricted.deploymentRecordSha256 = sha256(stableJson(boundary));
}
const HALF = "this cohort is one part of a split: eligibility needs both parts, through `combine`";
if (SPLITTING || COMBINING) {
  if (!boundary) finish(2, "a split needs --deployment-record");
  const split = splitCohort(frozen, boundary);
  if (!split.ok) finish(2, split.reason);
  if (SPLITTING) {
    block("a split replays nothing");
    const outs = { before: arg("--out-before"), after: arg("--out-after") };
    if (!outs.before || !outs.after) finish(2, "split needs --out-before and --out-after");
    const made: string[] = [];
    try { for (const side of SIDES) { writeFileSync(outs[side]!, stableJson(split[side]) + "\n", { mode: 0o600, flag: "wx" }); made.push(outs[side]!); } }
    catch { for (const f of made) rmSync(f); finish(2, "could not create two new frozen files"); }
    say();
    for (const side of SIDES) { say(`  ${side} the boundary: ${split[side].counts.rows} row(s), ${split[side].counts.sessions} session(s)`); sayRestricted(`    cohort sha256 ${split[side].cohortSha256}`); }
    say(`  every one of the ${rows.length} original row(s) is in exactly one part; the original file was only read`);
    json.split = Object.fromEntries(SIDES.map((side) => [side, split[side].counts.rows]));
    restricted.split = Object.fromEntries(SIDES.map((side) => [side, split[side].cohortSha256]));
    finish(0, "split; replay each part against the engine the record names, then combine");
  }
  say();
  say("COMBINED RESULT (both parts, or neither)");
  const candidates = new Set<string>(), previous = new Set<string>(), compared = new Set<boolean>();
  for (const side of SIDES) {
    const dir = arg(`--${side}-audit`);
    if (!dir) finish(2, "combine needs --before-audit and --after-audit");
    let audit: any;
    try { audit = JSON.parse(readFileSync(path.join(dir, "audit.json"), "utf8")); } catch { finish(2, `unreadable audit report for the part ${side} the boundary`); }
    const part = split[side];
    // Bound to this original and this record: the part's digest is recomputed here, never taken from the caller.
    if (audit?.command !== json.command || audit.audience !== "restricted" || audit.complete !== true || audit.restricted?.cohortSha256 !== part.cohortSha256
      || audit.restricted?.deploymentRecordSha256 !== restricted.deploymentRecordSha256 || audit.part !== side
      || !Array.isArray(audit.certification?.blockedBy) || !audit.certification.blockedBy.includes(HALF)
      || !Array.isArray(audit.engines?.supplied) || !audit.coverage) {
      finish(2, `the audit report for the part ${side} the boundary is not a finished replay of that part under this record`);
    }
    const c = audit.coverage, ok = audit.exit?.code === 0 && c.rows === part.counts.rows && c.matched === c.rows && c.unreplayed === 0 && c.mismatched === 0;
    say(`  ${side} the boundary: ${c.matched} of ${part.counts.rows} row(s) matched — ${ok ? "passed" : "DID NOT PASS"}`);
    if (!ok) flag(`the part ${side} the boundary did not pass on its own`);
    for (const why of audit.certification.blockedBy) if (why !== HALF) block(String(why));
    // Both halves must use the same comparison baseline as well as the same candidate.
    const supplied: unknown[] = Array.isArray(audit.engines?.supplied) ? audit.engines.supplied : [];
    const comparing = audit.comparison !== undefined;
    compared.add(comparing);
    for (const role of ["candidate", "previous"] as const) {
      const entries = supplied.filter(isObject).filter((e) => e.role === role);
      if (role === "previous" && !comparing) {
        if (entries.length) flag("a previous engine was supplied without a comparison");
        continue;
      }
      const digest = entries[0]?.sourceSha256;
      if (entries.length !== 1 || typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)) {
        flag(`the part ${side} the boundary has no unique ${role} source`);
        continue;
      }
      (role === "candidate" ? candidates : previous).add(digest);
    }
  }
  if (candidates.size !== 1) flag("the two parts were not checked with one candidate engine");
  if (compared.has(true) && previous.size !== 1) flag("the two parts were not compared with one previous engine");
  if (compared.size !== 1) flag("only one part was compared with a previous engine");
  if (findings.length) finish(1, findings[0]!);
  finish(0, "both parts passed on their own and account for every original row");
}
const part = partOf(frozen);
if (part) { block(HALF); say(`  this cohort is the part ${part} the deployment boundary`); json.part = part; }

// ── 2. same-version replay and the owner boundary ────────────────────────────
const candidateRoot = path.resolve(arg("--candidate-engine") ?? THIS_TREE);
const previousRoot = arg("--previous-engine") ? path.resolve(arg("--previous-engine")!) : null;
// The report directory must never contain raw decision rows or engine inputs.
const scratch = mkdtempSync(path.join(tmpdir(), "layover-stored-replay-"));

type Mode = "describe" | "decide" | "replay";
const running = new Set<ChildProcess>();
const stopAll = () => { for (const p of running) p.kill("SIGKILL"); };
removeScratch = () => {
  // One engine may still be writing when its peer fails.
  stopAll();
  rmSync(scratch, { recursive: true, force: true, maxRetries: 4, retryDelay: 25 });
  removeScratch = undefined;
};
process.once("exit", () => {
  // Retry failed cleanup and handle unexpected exits without printing a path.
  try { removeScratch?.(); }
  catch {
    process.stderr.write("temporary replay files may remain on this machine\n");
    process.exitCode = 2;
  }
});
// Keep handlers installed through synchronous report writes and exit cleanup.
// A one-shot listener restores default termination before scratch removal.
let stopping = false;
function interruptReplay(): void {
  if (stopping) return;
  stopping = true;
  finish(2, "interrupted before it finished: nothing is verified");
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, interruptReplay);

/** One engine tree in its own process. Any end but a clean one refuses the whole run. */
async function runner(mode: Mode, root: string, input: string | null, out: string): Promise<unknown> {
  const status = await new Promise<number | string | null>((done) => {
    const p = spawn(process.execPath, ["--import", "tsx/esm", RUNNER, mode, "--engine-root", root, ...(input ? [mode === "decide" ? "--facts" : "--rows", input] : []), "--out", out], {
      cwd: THIS_TREE, stdio: "ignore", env: { PATH: process.env["PATH"], TMPDIR: scratch, TSX_DISABLE_CACHE: "1", LOG_LEVEL: "silent" },
    });
    running.add(p);
    const ended = (how: number | string | null) => { running.delete(p); done(how); };
    p.once("error", () => ended("not started"));
    p.once("close", (code, signal) => ended(code ?? signal));
  });
  if (status !== 0 || !existsSync(out)) finish(2, `the ${mode} process failed (exit ${status})`);
  try { return JSON.parse(readFileSync(out, "utf8")); }
  catch { finish(2, `the ${mode} process wrote no readable result`); }
}
/** At most two engines at once: each holds the whole cohort. */
async function inPairs<T, R>(items: readonly T[], run: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += 2) out.push(...await Promise.all(items.slice(i, i + 2).map((x, k) => run(x, i + k))));
  return out;
}

const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const isVersion = (v: unknown) => typeof v === "string" && VERSION.test(v);

const REFUSALS = new Set(["ENGINE_VERSION_CHANGED", "RECORD_SHAPE_CHANGED", "INPUTS_UNUSABLE"]);
/** The replay summary has the shape this command reads, answers the rows it was given, and its totals are its rows'. */
function replayOutputOk(o: unknown, rowsSha256: string): o is ReplayOut {
  if (!isObject(o) || !isVersion(o.engineVersion) || !isVersion(o.feasibilityVersion) || o.rowsSha256 !== rowsSha256) return false;
  const s = o.summary;
  if (!isObject(s) || !Array.isArray(s.results) || !isObject(s.refusalsByReason)) return false;
  const count = { match: 0, mismatch: 0, refused: 0 };
  const reasons: Record<string, number> = {};
  if (o.clockReads !== 0) return false; // the recorded instant is the only clock a replay may use
  for (const r of s.results) {
    if (!isObject(r) || !Object.hasOwn(count, r.status) || !isTexts(r.mismatchedFields) || !r.mismatchedFields.every((f) => /^[a-z_]{1,40}$/.test(f))) return false;
    if (r.refusal !== null && !REFUSALS.has(r.refusal)) return false;
    if ((r.status === "mismatch") !== (r.mismatchedFields.length > 0)) return false;
    if ((r.status === "refused") !== (typeof r.refusal === "string")) return false;
    count[r.status as keyof typeof count] += 1;
    if (r.refusal) reasons[r.refusal] = (reasons[r.refusal] ?? 0) + 1;
  }
  return s.matched === count.match && s.mismatched === count.mismatch && s.refused === count.refused && s.replayed === count.match + count.mismatch
    && [...new Set([...Object.keys(reasons), ...Object.keys(s.refusalsByReason)])].every((k) => (s.refusalsByReason[k] ?? 0) === (reasons[k] ?? 0));
}

const INCOMPATIBLE = "incompatible decision output";
/** A decision whose traveller-facing fields can be compared. An unreadable deadline is neither later nor earlier, so it must not reach the diff. */
function decisionOk(d: unknown, engineVersion: string): boolean {
  if (!isObject(d) || !isObject(d.result) || d.engineVersion !== engineVersion) return false;
  const r = d.result;
  return typeof r.hardReturnTime === "string" && instantMicros(r.hardReturnTime) !== null
    && typeof r.verdict === "string" && (Object.hasOwn(VERDICT_PERMISSIVENESS, r.verdict) || r.verdict === "stay_airside")
    && Number.isFinite(r.usableMinutes) && Number.isFinite(r.totalBufferMin)
    && isTexts(d.reasonCodes) && isTexts(d.rulesApplied);
}
/** Refuses a run that is not one; marks each decision that cannot be compared as that row's failure. */
function decideOutput(o: unknown, replayed: ReplayOut): EngineRun {
  if (!isObject(o) || o.format !== ENGINE_RUN_FORMAT || !Array.isArray(o.rows) || o.rows.some((r) => !isObject(r) || typeof r.rowKey !== "string")
    || o.engineVersion !== replayed.engineVersion || o.feasibilityVersion !== replayed.feasibilityVersion) finish(2, "engine decision output is incompatible");
  const run = o as unknown as EngineRun;
  return { ...run, rows: run.rows.map((r) => {
    if (r.error === null && Number.isSafeInteger(r.clockReads) && isTexts(r.dropped?.facts) && decisionOk(r.decision, run.engineVersion)) return r;
    return { ...r, decision: null as never, dropped: { facts: [], policy: [] }, clockReads: Number.isSafeInteger(r.clockReads) ? r.clockReads : 0, error: typeof r.error === "string" ? r.error : INCOMPATIBLE };
  }) };
}

const owner = replayCohort(rows, null);
const rowsFile = path.join(scratch, "rows.json");
writeFileSync(rowsFile, stableJson(rows) + "\n");
const rowsSha256 = sha256(stableJson(rows));
type ReplayOut = { replayKind: unknown; engineVersion: string; feasibilityVersion: string; summary: { read: number; replayed: number; matched: number; mismatched: number; refused: number; refusalsByReason: Record<string, number>; results: Array<{ sessionId: string; snapshotId: string; status: string; refusal: string | null; mismatchedFields: string[] }> } };

// ── which engines the cohort needs, and which are here ───────────────────────
interface Engine { role: string; root: string; engineVersion: string; feasibilityVersion: string; replayKind: "native" | "adapter"; source: string | null; treatment: Treatment | "this_tree" }
const pairOf = (engineVersion: string, feasibilityVersion: string) => `${engineVersion} / ${feasibilityVersion}`;
const enginePair = (e: { engineVersion: string; feasibilityVersion: string }) => pairOf(e.engineVersion, e.feasibilityVersion);
const rowPairs = rows.map((r) => pairOf(r.engine_version, r.feasibility_version));
const asked = [
  { role: "candidate", root: candidateRoot },
  ...(previousRoot ? [{ role: "previous", root: previousRoot }] : []),
  ...argsOf(REPEATABLE).map((root) => ({ role: "historical", root: path.resolve(root) })),
];
const engines: Engine[] = await inPairs(asked, async ({ role, root }, i) => {
  // The running tree is already loaded here, so it needs no process to say which engine it is.
  const d = root === THIS_TREE ? { engineVersion: LAYOVER_ENGINE_VERSION, feasibilityVersion: LAYOVER_FEASIBILITY_VERSION, replayKind: "native" }
    : await runner("describe", root, null, path.join(scratch, `describe-${i}.json`));
  if (!isObject(d) || !isVersion(d.engineVersion) || !isVersion(d.feasibilityVersion)) finish(2, "an engine tree does not declare its versions");
  if (d.replayKind !== "native" && d.replayKind !== "adapter") finish(2, `engine ${pairOf(d.engineVersion, d.feasibilityVersion)} cannot replay stored rows: it has no stored replay and no ledger to compare with`);
  const source = (await engineSource(sourcesOnDisk(root)))?.digest ?? null;
  const e = { role, root, engineVersion: d.engineVersion as string, feasibilityVersion: d.feasibilityVersion as string, replayKind: d.replayKind as Engine["replayKind"], source };
  // A review of an older adapter cannot certify a subsequent implementation.
  const adapterSha256 = e.replayKind === "adapter"
    ? sha256(readFileSync(path.join(THIS_TREE, "src/services/layover/replay/layoverLegacyReplayAdapter.ts"), "utf8"))
    : undefined;
  return { ...e, treatment: root === THIS_TREE ? "this_tree" as const : treatmentOf({ ...e, replay: e.replayKind, ...(adapterSha256 ? { adapterSha256 } : {}) }) };
});
// The order of the options is not evidence: historical engines are taken in version order, and two that answer for
// the same rows are refused, because choosing between them would be choosing the result.
const byPair = (a: Engine, b: Engine) => (enginePair(a) < enginePair(b) ? -1 : enginePair(a) > enginePair(b) ? 1 : 0);
const primary = engines.filter((e) => e.role !== "historical");
const historical = engines.filter((e) => e.role === "historical").sort(byPair);
for (const h of historical) {
  const rival = engines.find((e) => e !== h && enginePair(e) === enginePair(h));
  if (rival) finish(2, `engine ${enginePair(h)} is registered twice, ${rival.source !== null && rival.source === h.source ? "from the same source" : "from two different sources"}: supply one engine per version and record format`);
}
engines.splice(0, engines.length, ...primary, ...historical);
const TREATMENTS: Record<Engine["treatment"], string> = {
  this_tree: "the running tree",
  native: "native replay, verified source",
  verified_adapter: "compatibility adapter, verified and independently reviewed",
  adapter_unreviewed: "compatibility adapter, awaiting independent review",
  unverified_source: "source not in the verified register",
};
const required = [...new Set(rowPairs)].sort().map((pair) => {
  const mine = rows.filter((_, i) => rowPairs[i] === pair);
  const { engine_version, feasibility_version } = mine[0]!;
  return {
    pair, engineVersion: engine_version, feasibilityVersion: feasibility_version, rows: mine.length, sessions: new Set(mine.map((r) => r.session_id)).size,
    supplied: engines.filter((e) => enginePair(e) === pair), ruleSets: ruleSetsOf(engine_version, feasibility_version),
    known: HISTORICAL_ENGINES.filter((e) => enginePair(e) === pair),
  };
});
say();
say("ENGINES REQUIRED (by the version and record format that wrote each row)");
for (const q of required) {
  say(`  ${q.pair}: ${q.rows} row(s) in ${q.sessions} session(s) — ${q.supplied.length ? q.supplied.map((e) => `${e.role}: ${TREATMENTS[e.treatment]}`).join("; ") : "MISSING"}`);
  if (!q.supplied.length) say(`      ${q.known.length ? `released at ${q.known.map((k) => `${k.commit} (${k.replay}${q.ruleSets > 1 ? `, rule set ${k.ruleSet}` : ""})`).join(", ")}` : "no released engine with a stored-decision writer is known for this pair: it cannot be replayed faithfully"}`);
  if (q.ruleSets > 1) say(`      ! ${q.ruleSets} rule sets were released under this pair, and a stored row does not say which wrote it. Only a deployment record can.`);
}
const idle = engines.filter((e) => !rowPairs.includes(enginePair(e)));
for (const e of idle) say(`  ${enginePair(e)}: supplied (${e.role}), wrote no row of this cohort`);
json.engines = {
  required: required.map((q) => ({ engineVersion: q.engineVersion, feasibilityVersion: q.feasibilityVersion, rows: q.rows, sessions: q.sessions, supplied: q.supplied.length > 0, releasedRuleSets: q.ruleSets, releasedAt: q.known.map((k) => ({ commit: k.commit, replay: k.replay, ruleSet: k.ruleSet })) })),
  supplied: engines.map((e) => ({ role: e.role, engineVersion: e.engineVersion, feasibilityVersion: e.feasibilityVersion, replay: e.replayKind, treatment: e.treatment, sourceSha256: e.source, rows: rowPairs.filter((p) => p === enginePair(e)).length })),
};
const missing = required.filter((q) => !q.supplied.length);
for (const q of required) for (const e of q.supplied) {
  if (e.treatment !== "adapter_unreviewed" && e.treatment !== "unverified_source") continue;
  const why = `${q.rows} row(s) of ${q.pair} rest on ${e.treatment === "adapter_unreviewed" ? "a compatibility adapter awaiting independent review" : "an engine source that is not in the verified register"} (${e.role})`;
  block(why);
  if (!synthetic) flag(why);
}
// Which rule set wrote a row is settled by the deployment record alone, before any engine has answered.
for (const q of required.filter((x) => x.ruleSets > 1)) {
  const settle = (): string | null => {
    if (!boundary || pairOf(boundary.engineVersion, boundary.feasibilityVersion) !== q.pair) return `which rule set wrote ${q.rows} row(s) of ${q.pair} is not established: no deployment record`;
    const sides = new Set<Side | null>(rows.filter((_, i) => rowPairs[i] === q.pair).map((row) => sideOf(boundary!, row.computed_at)));
    if (sides.has(null)) return `row(s) of ${q.pair} were decided at the boundary, when the record says neither build served`;
    if (sides.size > 1) return `the rows of ${q.pair} span the deployment boundary: split the export`;
    const side = [...sides][0]!;
    if (part && part !== side) return `the rows of ${q.pair} are not on the side this part was split for`;
    const wrong = q.supplied.filter((e) => e.source === null || !boundary![side].sources.includes(e.source));
    if (wrong.length) return `the ${wrong.map((e) => e.role).join(" and ")} engine for ${q.pair} is not a build the record says was serving`;
    say(`  ${q.pair}: the deployment record places every row ${side} the boundary${q.supplied.length ? ", and the engine supplied is one it names" : ""}`);
    return null;
  };
  const why = settle();
  if (!why) continue;
  block(why);
  if (!synthetic || boundary) flag(why);
}
if (PREFLIGHT) {
  if (missing.length) flag(`${missing.reduce((n, q) => n + q.rows, 0)} row(s) need ${missing.length} engine(s) that were not supplied`);
  if (findings.length) finish(1, findings[0]!);
  finish(0, "every required engine is supplied; nothing was replayed");
}

const replayed: Array<{ role: string; engine: Engine; out: ReplayOut }> = (await inPairs(engines, (e, i) => runner("replay", e.root, rowsFile, path.join(scratch, `replay-${i}.json`))))
  .map((out, i) => ({ role: engines[i]!.role, engine: engines[i]!, out: out as ReplayOut }));
/** The two engines the comparison is about. Historical engines never enter it, so supplying one changes no outcome digest. */
const replays = replayed.filter((r) => r.role !== "historical");

say();
say("SAME-VERSION REPLAY (each engine replays the rows as written; other arithmetic is refused, never recomputed)");
json.replay = {};
for (const { role: kind, engine, out } of replayed) {
  if (!replayOutputOk(out, rowsSha256) || out.engineVersion !== engine.engineVersion || out.feasibilityVersion !== engine.feasibilityVersion || out.replayKind !== engine.replayKind) finish(2, "engine replay output is incompatible");
  const s = out.summary, role = kind === "historical" ? `historical ${enginePair(engine)}` : kind;
  if (s.read !== rows.length || s.results.length !== rows.length ||
      rows.some((row, i) => row.snapshot_id !== s.results[i]?.snapshotId || row.session_id !== s.results[i]?.sessionId)) {
    finish(2, "engine replay did not return the ordered cohort");
  }
  if (s.results.some((r, i) => r.status !== "refused" && rowPairs[i] !== enginePair(engine))) finish(2, "an engine replayed a row that another version wrote");
  say(`  ${kind} engine ${out.engineVersion} (${out.feasibilityVersion})${engine.replayKind === "adapter" ? " through the compatibility adapter" : ""}: read ${s.read}, replayed ${s.replayed}, matched ${s.matched}, mismatched ${s.mismatched}, refused ${s.refused} ${JSON.stringify(s.refusalsByReason)}`);
  for (const r of s.results.filter((x) => x.status === "mismatch")) say(`    ✗ MISMATCH ${rowHandle(`${r.sessionId}#${r.snapshotId}`)}: ${r.mismatchedFields.join(", ")}`);
  if (s.mismatched > 0) flag(`${s.mismatched} stored decision(s) do not reproduce under their own engine (${role})`);
  (json.replay as Record<string, unknown>)[role] = { engineVersion: out.engineVersion, feasibilityVersion: out.feasibilityVersion, replay: engine.replayKind, read: s.read, replayed: s.replayed, matched: s.matched, mismatched: s.mismatched, refused: s.refused, refusalsByReason: s.refusalsByReason, results: s.results.map((r) => ({ row: rowHandle(`${r.sessionId}#${r.snapshotId}`), status: r.status, refusal: r.refusal, mismatchedFields: r.mismatchedFields })) };
}
// A row no supplied engine replayed: its version is genuinely not running here. It is listed, never recomputed,
// and it always blocks: a decision nobody replayed cannot be certified.
const unreplayed = rows.filter((_, i) => replayed.every((r) => r.out.summary.results[i]?.status === "refused"));
// Each row counts once, for the first engine that answered: candidate, previous, then historical by version.
const answeredBy = rows.map((_, i) => replayed.find((r) => r.out.summary.results[i]!.status !== "refused") ?? null);
const coverage = replayed.map((r) => {
  const at = answeredBy.flatMap((a, i) => (a === r ? [r.out.summary.results[i]!.status] : []));
  return { role: r.role, engineVersion: r.out.engineVersion, feasibilityVersion: r.out.feasibilityVersion, rows: at.length, matched: at.filter((x) => x === "match").length, mismatched: at.filter((x) => x === "mismatch").length };
});
const counted = coverage.reduce((n, c) => n + c.rows, 0);
if (counted + unreplayed.length !== frozen.counts.rows || coverage.some((c) => c.matched + c.mismatched !== c.rows)
  || new Set(rows.map((r) => r.session_id)).size !== frozen.counts.sessions) finish(2, "the coverage does not account for every row exactly once");
say(`  coverage: ${counted} of ${rows.length} row(s) replayed, each counted once (${coverage.reduce((n, c) => n + c.matched, 0)} matched, ${coverage.reduce((n, c) => n + c.mismatched, 0)} mismatched); ${unreplayed.length} by no engine`);
json.coverage = { rows: rows.length, sessions: frozen.counts.sessions, replayed: counted, matched: coverage.reduce((n, c) => n + c.matched, 0), mismatched: coverage.reduce((n, c) => n + c.mismatched, 0), unreplayed: unreplayed.length, byEngine: coverage };
const unusable = replayed.reduce((n, r) => n + (r.out.summary.refusalsByReason["INPUTS_UNUSABLE"] ?? 0), 0);
if (unusable > 0) flag(`${unusable} stored input set(s) could not be decided by their own engine (INPUTS_UNUSABLE)`);
if (unreplayed.length) flag(`${unreplayed.length} row(s) were replayed by no supplied engine: a missing engine blocks certification`);
json.unreplayed = unreplayed.map((r) => ({ row: rowHandle(`${r.session_id}#${r.snapshot_id}`), engineVersion: r.engine_version, feasibilityVersion: r.feasibility_version }));
const versions = Object.keys(frozen.counts.byEngineVersion);
const covered = new Set(replayed.map((r) => r.out.engineVersion));
const uncovered = versions.filter((v) => !covered.has(v));
for (const v of uncovered) say(`  not replayed: ${frozen.counts.byEngineVersion[v]} row(s) of engine ${v} — no engine of that version was supplied (refused by every engine, listed in report.json "unreplayed")`);
if (unreplayed.length && !uncovered.length) say(`  not replayed: ${unreplayed.length} row(s) whose record shape no supplied engine runs (RECORD_SHAPE_CHANGED), listed in report.json "unreplayed"`);
const replayedTotal = replayed.reduce((n, r) => n + r.out.summary.replayed, 0);
// The input set carries the version that wrote it. A column that disagrees is a cut or altered row, which the
// replay can only refuse as another engine's.
const inputVersionMismatch = rows.filter((r) => {
  const i = r.inputs as { engineVersion?: unknown; feasibilityVersion?: unknown } | null;
  return i?.engineVersion !== r.engine_version || i?.feasibilityVersion !== r.feasibility_version;
}).map((r) => rowHandle(`${r.session_id}#${r.snapshot_id}`));
json.inputVersionMismatch = inputVersionMismatch;
for (const h of inputVersionMismatch.slice(0, 20)) say(`    ✗ ${h}: the stored inputs do not carry the row's own versions`);
if (inputVersionMismatch.length) flag(`${inputVersionMismatch.length} stored input set(s) do not carry their row's own versions — truncated or altered`);
say(`  preserved version refusals: ${replayed.map((r) => `${r.role} refused ${r.out.summary.refusalsByReason["ENGINE_VERSION_CHANGED"] ?? 0} row(s) of other arithmetic`).join("; ")}`);
say(`  owner boundary: ${owner.ownerViolations.length === 0 ? `ok — every session has one owner and every stored input set names its own session (${owner.rows.length} rows)` : `${owner.ownerViolations.length} VIOLATION(S)`}`);
for (const v of owner.ownerViolations.slice(0, 20)) say(`    ✗ ${rowHandle(`${v.sessionId}#${v.snapshotId}`)}: owner ${v.owner}, inputs session ${v.inputsSession}`);
if (owner.ownerViolations.length) flag(`${owner.ownerViolations.length} row(s) violate the owner boundary`);
json.owner = { violations: owner.ownerViolations.map((v) => ({ row: rowHandle(`${v.sessionId}#${v.snapshotId}`), owner: v.owner, inputsSession: v.inputsSession })) };
if (replayedTotal === 0) {
  say("  VACUOUS: no row was replayed by any engine");
  const why = "nothing replayed: a cohort no engine can replay proves nothing";
  flag(why);
  finish(1, why);
}

// ── 3. cross-version comparison ──────────────────────────────────────────────
if (previousRoot) {
  const exported = rows.map(factsFromStoredRow);
  const facts = exported.filter((x): x is { ok: true; facts: EngineFacts } => x.ok).map((x) => x.facts);
  const unexportable = exported.filter((x): x is { ok: false; rowKey: string; reason: string } => !x.ok);
  const factsFile = path.join(scratch, "facts.json");
  const factText = stableJson({ format: "rumazi.layover.engine-facts/1", cohortSha256: frozen.cohortSha256, facts }) + "\n";
  writeFileSync(factsFile, factText);
  const [prevOut, candOut] = await Promise.all([runner("decide", previousRoot, factsFile, path.join(scratch, "decide-previous.json")), runner("decide", candidateRoot, factsFile, path.join(scratch, "decide-candidate.json"))]);
  const prev = decideOutput(prevOut, replays[1]!.out), cand = decideOutput(candOut, replays[0]!.out);
  const cmp: EngineComparison = compareEngineRuns(prev, cand, { keys: facts.map(f => f.rowKey), sha256: sha256(factText) });
  const factsByKey = new Map(facts.map((f) => [f.rowKey, f]));
  const storedByKey = new Map(rows.map((r) => [`${r.session_id}#${r.snapshot_id}`, r]));

  say();
  say(`CROSS-VERSION COMPARISON over identical exported facts, original clock — previous ${prev.engineVersion} (${prev.feasibilityVersion}) → candidate ${cand.engineVersion} (${cand.feasibilityVersion})`);
  say(`  both engines ran in separate processes`);
  say(`  wall-clock reads during certification: previous ${prev.rows.reduce((n, r) => n + r.clockReads, 0)}, candidate ${cand.rows.reduce((n, r) => n + r.clockReads, 0)}`);

  // An engine handed the facts of a decision its OWN version stored must decide exactly what was stored.
  const selfCheck: string[] = [];
  for (const run of [prev, cand]) {
    for (const r of run.rows) {
      const stored = storedByKey.get(r.rowKey);
      if (!stored) continue; // Already refused by compareEngineRuns.
      if (stored.engine_version !== run.engineVersion || stored.feasibility_version !== run.feasibilityVersion) continue;
      const d = r.decision;
      const bad = r.error !== null || !d ? ["decision error"] : [
        ...(r.reproducedStoredHash ? [] : ["input hash"]),
        ...(d.result.verdict !== stored.verdict ? ["verdict"] : []),
        ...(instantMicros(d.result.hardReturnTime) !== instantMicros(stored.hard_return_time) ? ["hard return"] : []),
        ...(d.result.usableMinutes !== stored.usable_minutes ? ["usable minutes"] : []),
        ...(d.result.totalBufferMin !== stored.total_buffer_min ? ["total buffer"] : []),
        ...(JSON.stringify(d.rulesApplied) !== JSON.stringify(stored.rules_applied) ? ["rules"] : []),
        ...(JSON.stringify(d.reasonCodes) !== JSON.stringify(stored.reason_codes) ? ["reason codes"] : []),
      ];
      if (bad.length) selfCheck.push(`${rowHandle(r.rowKey)} (${run.engineVersion}): ${bad.join(", ")}`);
    }
  }
  const ownVersionRows = [prev, cand].reduce((n, run) => n + rows.filter((s) => s.engine_version === run.engineVersion && s.feasibility_version === run.feasibilityVersion).length, 0);
  say(`  fact export is lossless for the stored version: ${selfCheck.length === 0 ? `yes — ${ownVersionRows} row(s) re-decided from exported facts by their own engine reproduce the stored hash, verdict, deadline, usable time, buffer, rules and reason codes` : `NO (${selfCheck.length})`}`);
  for (const s of selfCheck.slice(0, 20)) say(`    ✗ ${s}`);
  if (selfCheck.length) flag(`${selfCheck.length} row(s): the exported facts do not reproduce the stored decision under its own engine`);
  for (const u of unexportable) { say(`  ✗ facts not exportable: ${rowHandle(u.rowKey)}`); flag("a stored row's facts could not be exported"); }

  // More usable time under the same deadline and verdict is no regression, but a person still reads it.
  const moreUsable = (c: (typeof cmp.changes)[number]) => !c.highlight && c.usableMinutes !== null && c.usableMinutes.to > c.usableMinutes.from;
  const increases = cmp.changes.filter(moreUsable);
  say(`  compared ${cmp.comparable.length}; not comparable ${cmp.notComparable.length}; failed ${cmp.failed.length}; changed ${cmp.changes.length}; highlights ${cmp.highlights.length}; usable-time increases ${increases.length}${cmp.vacuous ? " — VACUOUS: nothing lined up" : ""}`);
  if (cmp.vacuous) flag("the cross-version comparison compared nothing");
  const incompatible = new Set([["previous", prev] as const, ["candidate", cand] as const].flatMap(([role, run]) => run.rows.filter((r) => r.error === INCOMPATIBLE).map((r) => `${role}|${r.rowKey}`)));
  const failure = (f: (typeof cmp.failed)[number]) => (incompatible.has(`${f.engine}|${f.rowKey}`) ? INCOMPATIBLE : f.error);
  for (const f of cmp.failed) { say(`  ✗ ${f.engine} engine could not decide ${rowHandle(f.rowKey)}: ${failure(f)}`); flag("an engine could not decide a row"); }

  // What a review is OF: the stored row, how each engine replayed it, and both decisions in full under both engines.
  // Any of them moving makes it another result, and a review of the old one does not carry over.
  const position = new Map(rows.map((r, i) => [`${r.session_id}#${r.snapshot_id}`, i]));
  const replayOf = (key: string) => replays.map(({ role, out }) => {
    const r = out.summary.results[position.get(key)!]!;
    return { role, engineVersion: out.engineVersion, status: r.status, refusal: r.refusal, mismatchedFields: r.mismatchedFields };
  });
  const decided = (run: EngineRun) => new Map(run.rows.map((r) => [r.rowKey, r.decision]));
  const prevDecision = decided(prev), candDecision = decided(cand);
  const outcomes = new Map(cmp.changes.map((c) => [c.rowKey, sha256(stableJson({
    previous: { ...cmp.previous, decision: prevDecision.get(c.rowKey) }, candidate: { ...cmp.candidate, decision: candDecision.get(c.rowKey) }, stored: storedByKey.get(c.rowKey), replay: replayOf(c.rowKey),
  }))]));
  const accepted = new Set<string>();
  const acceptances = { applied: 0, stale: 0, incomplete: 0 };
  const acceptFile = arg("--accept");
  if (acceptFile) {
    let list: unknown;
    try { list = JSON.parse(readFileSync(acceptFile, "utf8")); }
    catch { finish(2, "unreadable review file"); }
    if (!Array.isArray(list) || !list.every(isObject)) finish(2, "invalid review file");
    const changeOf = new Map(cmp.changes.map((c) => [rowHandle(c.rowKey), c.rowKey]));
    const reviewed = new Set<string>();
    for (const item of list) {
      // All three or it is not a review. `row` is the handle the report prints; under 12 characters is not a reason.
      const { row, outcome, reason } = item;
      if (typeof row !== "string" || !row.startsWith("row:") || typeof outcome !== "string" || typeof reason !== "string" || reason.trim().length < 12) { acceptances.incomplete += 1; continue; }
      if (reviewed.has(row)) finish(2, "the review file names one row twice");
      reviewed.add(row);
      const key = changeOf.get(row);
      if (key === undefined || outcomes.get(key) !== outcome) { acceptances.stale += 1; continue; }
      acceptances.applied += 1;
      accepted.add(key);
    }
    say(`  reviews: ${acceptances.applied} match a current outcome, ${acceptances.stale} stale, ${acceptances.incomplete} incomplete`);
    if (acceptances.stale) flag(`${acceptances.stale} review(s) match no current outcome: the result changed after it was reviewed`);
    if (acceptances.incomplete) flag(`${acceptances.incomplete} review(s) lack a row, an outcome or a reason of at least 12 characters`);
  }
  const describe = (c: (typeof cmp.changes)[number]) => {
    const parts: string[] = [];
    if (c.laterDeadlineMin) parts.push(`deadline LATER by ${c.laterDeadlineMin} min`);
    if (c.earlierDeadlineMin) parts.push(`deadline earlier by ${c.earlierDeadlineMin} min`);
    if (c.verdict) parts.push(`verdict ${c.verdict.from} → ${c.verdict.to} (${c.verdict.direction.replace("_", " ")})`);
    if (c.usableMinutes) parts.push(`usable ${c.usableMinutes.from} → ${c.usableMinutes.to} min`);
    return parts.join("; ") || "no traveller-facing field moved";
  };
  const stored = (key: string) => { const s = storedByKey.get(key)!; return `stored by ${s.engine_version}: ${Object.hasOwn(VERDICT_PERMISSIVENESS, s.verdict) || s.verdict === "stay_airside" ? s.verdict : "(unrecognized verdict)"}, usable ${typeof s.usable_minutes === "number" ? s.usable_minutes : "(not a number)"} min`; };
  // The exact times behind a change, for the audit report. Engine facts only from a synthetic cohort.
  const times = (key: string) => {
    const s = storedByKey.get(key)!;
    const instant = (v: unknown) => (instantMicros(String(v)) === null ? null : String(v));
    return {
      row: rowHandle(key), decidedAt: s.computed_at, storedReturnBy: instant(s.hard_return_time),
      previousReturnBy: instant(prevDecision.get(key)?.result.hardReturnTime), candidateReturnBy: instant(candDecision.get(key)?.result.hardReturnTime),
      facts: synthetic ? factSummary(factsByKey.get(key)!) : null,
    };
  };
  const sayTimes = (key: string) => {
    const t = times(key);
    sayRestricted(`      decided at ${t.decidedAt}; return by: stored ${t.storedReturnBy ?? "(not an instant)"}, previous ${t.previousReturnBy}, candidate ${t.candidateReturnBy}`);
    if (t.facts) sayRestricted(`      facts: ${JSON.stringify(t.facts)}`);
  };
  restricted.decisions = cmp.changes.map((c) => times(c.rowKey));
  if (cmp.highlights.length) {
    say();
    say("  ⚠ READ FIRST — the candidate gives MORE time or MORE freedom than the previous engine, on the same facts:");
    for (const c of cmp.highlights) {
      const ok = accepted.has(c.rowKey);
      say(`  ⚠ ${rowHandle(c.rowKey)} ${describe(c)}${ok ? "  [reviewed]" : "  [NOT REVIEWED]"}`);
      say(`      outcome ${outcomes.get(c.rowKey)}`);
      say(`      ${stored(c.rowKey)}`);
      say(`      fields: ${c.fields.join(", ")}${c.rulesAdded.length ? ` | rules added: ${c.rulesAdded.join(", ")}` : ""}${c.rulesRemoved.length ? ` | rules removed: ${c.rulesRemoved.join(", ")}` : ""}${c.reasonCodesRemoved.length ? ` | refusal/reason codes removed: ${c.reasonCodesRemoved.join(", ")}` : ""}${c.reasonCodesAdded.length ? ` | reason codes added: ${c.reasonCodesAdded.join(", ")}` : ""}`);
      sayTimes(c.rowKey);
    }
    const unreviewed = cmp.highlights.filter((c) => !accepted.has(c.rowKey));
    if (unreviewed.length) flag(`${unreviewed.length} later deadline(s) or newly permissive verdict(s) not reviewed`);
  }
  if (increases.length) {
    say();
    say("  MORE USABLE TIME — for human review. The deadline is no later and the verdict no more permissive, so these are not regressions:");
    for (const c of increases) {
      say(`  + ${rowHandle(c.rowKey)} ${describe(c)}${accepted.has(c.rowKey) ? "  [reviewed]" : "  [NOT REVIEWED]"}`);
      say(`      outcome ${outcomes.get(c.rowKey)}`);
      say(`      ${stored(c.rowKey)}; fields: ${c.fields.join(", ")}`);
      sayTimes(c.rowKey);
    }
    const unreviewed = increases.filter((c) => !accepted.has(c.rowKey));
    if (unreviewed.length) flag(`${unreviewed.length} usable-time increase(s) not reviewed`);
  }
  const rest = cmp.changes.filter((c) => !c.highlight && !moreUsable(c));
  if (rest.length) {
    say();
    say("  other changes (more conservative, or not traveller-facing):");
    for (const c of rest) {
      say(`  - ${rowHandle(c.rowKey)} ${describe(c)}; fields: ${c.fields.join(", ")}${c.rulesAdded.length ? ` | rules added: ${c.rulesAdded.join(", ")}` : ""}${c.rulesRemoved.length ? ` | rules removed: ${c.rulesRemoved.join(", ")}` : ""}${c.reasonCodesAdded.length ? ` | reason codes added: ${c.reasonCodesAdded.join(", ")}` : ""}${c.reasonCodesRemoved.length ? ` | reason codes removed: ${c.reasonCodesRemoved.join(", ")}` : ""}`);
      say(`      ${stored(c.rowKey)}`);
      sayTimes(c.rowKey);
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
    failed: cmp.failed.map((f) => ({ row: rowHandle(f.rowKey), engine: f.engine, error: failure(f) })),
    selfCheck,
    acceptances,
    regressions: cmp.highlights.map((c) => ({ row: rowHandle(c.rowKey), outcomeSha256: outcomes.get(c.rowKey), reviewed: accepted.has(c.rowKey) })),
    usableTimeIncreases: increases.map((c) => ({ row: rowHandle(c.rowKey), byMinutes: c.usableMinutes!.to - c.usableMinutes!.from, outcomeSha256: outcomes.get(c.rowKey), reviewed: accepted.has(c.rowKey) })),
    changes: cmp.changes.map((c) => ({ row: rowHandle(c.rowKey), highlight: c.highlight, reviewed: accepted.has(c.rowKey), outcomeSha256: outcomes.get(c.rowKey), laterDeadlineMin: c.laterDeadlineMin, earlierDeadlineMin: c.earlierDeadlineMin, verdict: c.verdict, usableMinutes: c.usableMinutes, fields: c.fields, rulesAdded: c.rulesAdded, rulesRemoved: c.rulesRemoved, reasonCodesAdded: c.reasonCodesAdded, reasonCodesRemoved: c.reasonCodesRemoved, storedEngine: storedByKey.get(c.rowKey)!.engine_version })),
    clockReads: { previous: prev.rows.reduce((n, r) => n + r.clockReads, 0), candidate: cand.rows.reduce((n, r) => n + r.clockReads, 0) },
  };
} else {
  say();
  say("CROSS-VERSION COMPARISON: not run (no --previous-engine)");
}

say();
say(`R-2 historical replay: ${synthetic ? "PENDING — this cohort is synthetic; it proves the reader, the replay and the comparison, not production history" : "evidence from an owner export; the gate's owner decides"}`);
say(`running tree: engine ${LAYOVER_ENGINE_VERSION}, record shape ${LAYOVER_FEASIBILITY_VERSION}`);
if (findings.length) finish(1, findings[0]!);
finish(0, previousRoot ? "verified, replayed and compared" : "verified and replayed without comparison");
