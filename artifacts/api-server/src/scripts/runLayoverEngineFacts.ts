#!/usr/bin/env node
/**
 * runLayoverEngineFacts — run ONE Layover engine, loaded from its own source
 * tree, over exported stored decisions. Started as its own process by
 * `check:layover-stored-replay`, once per engine, so two engines never share a
 * module, a clock override or a cache.
 *
 *   node --import tsx/esm src/scripts/runLayoverEngineFacts.ts decide --engine-root <api-server dir> --facts <file> --out <file>
 *       Each exported fact set goes through THAT tree's `feasibilityInputs`
 *       (which stamps THAT engine's versions — no tag is rewritten),
 *       `certifyFeasibility` and `decisionRecordFor(rowKey, …)`, with the
 *       decision's original instant as `nowMs` and as `Date.now()`.
 *
 *   node --import tsx/esm src/scripts/runLayoverEngineFacts.ts replay --engine-root <dir> --rows <file> --out <file>
 *       That tree's `replayStoredComputation` over stored rows as written:
 *       same-version replay for its own rows, a refusal for anyone else's. A
 *       tree older than that function is replayed by layoverLegacyReplayAdapter:
 *       its own arithmetic and ledger, with only the comparison supplied.
 *
 *   node --import tsx/esm src/scripts/runLayoverEngineFacts.ts describe --engine-root <dir> --out <file>
 *       Which versions the tree declares and how it can replay. Decides nothing.
 *
 * Reads files, writes one file. No database, no network.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { adaptedReplay, legacyEngine, strictNativeReplay } from "../services/layover/replay/layoverLegacyReplayAdapter.js";
import { droppedFacts, sha256, stableJson, ENGINE_RUN_FORMAT, type EngineFacts, type EngineRun, type EngineRunRow } from "../services/layover/replay/layoverEngineRunFormat.js";


function arg(name: string): string | null {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1]! : null;
}
function fail(message: string): never {
  console.error(`runLayoverEngineFacts: ${message}`);
  process.exit(2);
}

const mode = process.argv[2];
const root = arg("--engine-root");
const out = arg("--out");
if (!root || !out || (mode !== "decide" && mode !== "replay" && mode !== "describe")) fail("usage: decide|replay|describe --engine-root <api-server dir> (--facts|--rows) <file> --out <file>");
const engineRoot = path.resolve(root);
const mod = async (rel: string) => {
  const file = path.join(engineRoot, "src/services/airport", rel);
  if (!existsSync(file)) fail(`${file} does not exist — not a Layover engine tree`);
  return import(pathToFileURL(file).href);
};
const feasibility = await mod("LayoverFeasibility.ts");
const safety = await mod("LayoverSafetyEngine.ts");
const ledger = await mod("layoverLedger.ts");
const replay = existsSync(path.join(engineRoot, "src/services/airport/layoverReplay.ts")) ? await mod("layoverReplay.ts") : null;
const engineVersion: string = safety.LAYOVER_ENGINE_VERSION;
const feasibilityVersion: string = feasibility.LAYOVER_FEASIBILITY_VERSION;

const native = typeof replay?.replayStoredComputations === "function";
const legacy = native ? null : legacyEngine(safety, feasibility, ledger);
const replayKind = native ? "native" : legacy ? "adapter" : null;

if (mode === "describe") {
  writeFileSync(out!, stableJson({ engineVersion, feasibilityVersion, replayKind }) + "\n");
  process.exit(0);
}

if (mode === "replay") {
  if (!replayKind) fail("this tree has no stored replay and lacks a part the adapter needs");
  const rowsFile = arg("--rows") ?? fail("--rows is required");
  const rows = JSON.parse(readFileSync(rowsFile, "utf8")) as unknown[];
  // Every recorded input, the instant included, is in the row. A clock read here would be an input nobody recorded.
  const realClock = Date.now;
  let clockReads = 0;
  Date.now = () => { clockReads += 1; return realClock(); };
  const summary = legacy ? adaptedReplay(legacy, rows as never) : strictNativeReplay(rows as never, replay.replayStoredComputations(rows));
  Date.now = realClock;
  writeFileSync(out!, stableJson({ engineRoot, engineVersion, feasibilityVersion, replayKind, clockReads, rowsSha256: sha256(stableJson(rows)), summary }) + "\n");
  console.log(`replay ${engineVersion}: read ${summary.read}, replayed ${summary.replayed}, matched ${summary.matched}, mismatched ${summary.mismatched}, refused ${summary.refused}`);
  process.exit(0);
}

const factsFile = arg("--facts") ?? fail("--facts is required");
const text = readFileSync(factsFile, "utf8");
const all = JSON.parse(text) as { facts: EngineFacts[] };
const realNow = Date.now;
const rows: EngineRunRow[] = all.facts.map((f) => {
  let clockReads = 0;
  Date.now = () => { clockReads += 1; return f.nowMs; };
  try {
    let inputs = feasibility.feasibilityInputs(f.airport, { ...f.session, id: f.session["id"] }, {
      nowMs: f.nowMs,
      landsideProbe: f.landsideProbe ?? null,
      bufferPercentile: f.bufferPercentile,
      liveConditions: f.liveConditions ?? null,
      entry: f.entry ?? null,
      constraints: f.constraints,
    });
    // A stored key no projector produces is handed back only to an engine of the
    // SAME record shape: it is in that contract. Any other engine is not told it,
    // and the key is reported as a fact that engine dropped.
    if (f.storedFeasibilityVersion === feasibilityVersion) inputs = { ...inputs, ...f.verbatim };
    const record = feasibility.certifyFeasibility(inputs);
    const decision = ledger.decisionRecordFor(f.rowKey, record);
    return {
      rowKey: f.rowKey, decision, inputHash: record.inputHash,
      reproducedStoredHash: record.inputHash === f.storedInputHash,
      dropped: droppedFacts(f.storedInputs, inputs), clockReads, error: null,
    } satisfies EngineRunRow;
  } catch (err) {
    return {
      rowKey: f.rowKey, decision: null as never, inputHash: "", reproducedStoredHash: false,
      dropped: { facts: [], policy: [] }, clockReads, error: err instanceof Error ? err.message : String(err),
    } satisfies EngineRunRow;
  } finally {
    Date.now = realNow;
  }
});
const run: EngineRun = {
  format: ENGINE_RUN_FORMAT,
  engineRoot,
  engineVersion,
  feasibilityVersion,
  ledgerVersion: ledger.LAYOVER_LEDGER_VERSION,
  factsSha256: sha256(text),
  rows,
};
writeFileSync(out!, stableJson(run) + "\n");
const errors = rows.filter((r) => r.error).length;
console.log(`decide ${engineVersion} (${feasibilityVersion}): ${rows.length} fact set(s), ${errors} error(s), ${rows.filter((r) => r.dropped.facts.length).length} with dropped facts, ${rows.filter((r) => r.reproducedStoredHash).length} reproduced the stored hash, clock reads ${rows.reduce((n, r) => n + r.clockReads, 0)}`);
process.exit(0);
