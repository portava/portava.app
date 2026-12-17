/**
 * The file formats `runLayoverEngineFacts` reads and writes, and the pure
 * helpers it needs. DELIBERATELY IMPORTS NO ENGINE MODULE (types only): the
 * runner loads exactly one engine tree per process, and a value import from
 * here would load this tree's engine beside it.
 */
import { createHash } from "node:crypto";
import type { DecisionRecord } from "../../airport/layoverLedger.js";

export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/**
 * Sorted-key JSON, 2-space indent — byte-identical to `canonicalJson` in
 * layoverDecisionGolden.ts (a test pins that), repeated here only because that
 * module imports the engine.
 */
export function stableJson(value: unknown): string {
  const norm = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      return Object.fromEntries(Object.keys(o).sort().map((k) => [k, norm(o[k])]));
    }
    return v;
  };
  return JSON.stringify(norm(value), null, 2);
}

/**
 * The facts one stored decision was made from, in the shape every engine's
 * `feasibilityInputs(airport, session, opts)` accepts. Exported from the STORED
 * input set, never rebuilt from today's airport data.
 */
export interface EngineFacts {
  /** `<session_id>#<snapshot_id>`: one stored decision. A session holds several. */
  rowKey: string;
  sessionId: string;
  storedEngineVersion: string;
  storedFeasibilityVersion: string;
  storedInputHash: string;
  airport: Record<string, unknown>;
  session: Record<string, unknown>;
  nowMs: number;
  bufferPercentile: string;
  landsideProbe: unknown;
  liveConditions: unknown;
  entry: unknown;
  /** The session constraint context `namedConstraintInputs` projects back to the stored keys. */
  constraints: { read: string; set: Record<string, unknown> | null; entryForbidsLandside: boolean } | null;
  /**
   * Stored input keys no `feasibilityInputs` produces from domain facts (a
   * caller or a derivation added them). Handed back verbatim ONLY to an engine
   * whose record shape is the stored one; any other engine is told it cannot
   * carry them.
   */
  verbatim: Record<string, unknown>;
  /** The whole stored input set, for the dropped-fact comparison. */
  storedInputs: Record<string, unknown>;
}

/** Every leaf path of a JSON value whose value is not null/undefined (arrays by index). */
export function leafPaths(value: unknown, prefix = ""): string[] {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return value.length === 0 ? [] : value.flatMap((v, i) => leafPaths(v, `${prefix}[${i}]`));
  if (typeof value === "object") {
    const out: string[] = [];
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out.push(...leafPaths(v, prefix ? `${prefix}.${k}` : k));
    return out;
  }
  return [prefix];
}

/**
 * Stored paths that are engine POLICY or identity rather than a fact about the
 * traveller or the airport. A previous engine that lacks them has a different
 * policy, which the comparison is there to show, not a missing fact.
 */
const ENGINE_OWN_PATH = /^(engineVersion|feasibilityVersion|freedomPolicy\.(version|maxLatenessMinutes|unsafeActionsPermitted|uncertaintyShares\..+))$/;

/** Stored fact paths an engine's own projection did not carry. Empty = the engine saw every fact. */
export function droppedFacts(storedInputs: unknown, projected: unknown): { facts: string[]; policy: string[] } {
  const have = new Set(leafPaths(projected));
  const facts: string[] = [], policy: string[] = [];
  for (const p of leafPaths(storedInputs)) {
    if (have.has(p)) continue;
    (ENGINE_OWN_PATH.test(p) ? policy : facts).push(p);
  }
  return { facts, policy };
}

export const ENGINE_RUN_FORMAT = "rumazi.layover.engine-run/1";

export interface EngineRunRow {
  rowKey: string;
  /** `decisionRecordFor(rowKey, record)`: matched across engines on the row key. */
  decision: DecisionRecord;
  inputHash: string;
  /** TRUE when this engine's projection reproduced the stored input hash exactly. */
  reproducedStoredHash: boolean;
  dropped: { facts: string[]; policy: string[] };
  /** Wall-clock reads during this row's certification (the engine reads no clock; >0 is a finding). */
  clockReads: number;
  error: string | null;
}

export interface EngineRun {
  format: typeof ENGINE_RUN_FORMAT;
  engineRoot: string;
  engineVersion: string;
  feasibilityVersion: string;
  ledgerVersion: string;
  factsSha256: string;
  rows: EngineRunRow[];
}
