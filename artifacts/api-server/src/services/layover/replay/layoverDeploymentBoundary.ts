/**
 * layoverDeploymentBoundary — which build wrote a stored row, when its version
 * does not say. One released version pair carried two rule sets, so the answer
 * has to come from outside the rows: from the owner's deployment records.
 *
 * The owner's rule (2026-12-22): an export may be split at the verified
 * production boundary, never at a commit date, and never by which engine passes.
 * So nothing here sees a replay result, and a row the record does not place on
 * exactly one side is refused, never assigned. Pure; offline tooling only.
 */
import { freezeCohort, instantMicros, type CohortRow, type FrozenCohort } from "./layoverStoredCohort.js";
import { HISTORICAL_ENGINES, type HistoricalEngine } from "./layoverHistoricalEngines.js";

export const BOUNDARY_FORMAT = "rumazi.layover.deployment-boundary/1";
export type Side = "before" | "after";
export const SIDES: readonly Side[] = ["before", "after"];

export interface DeploymentBoundary {
  format: typeof BOUNDARY_FORMAT;
  /** The deployment record these instants were read from, and who confirmed them. Never printed. */
  record: string;
  confirmedBy: string;
  engineVersion: string;
  feasibilityVersion: string;
  /** The last instant the old build could decide, and every build source deployed on that side. */
  before: { lastServedAt: string; sources: string[] };
  /** The first instant the new build could decide, and every build source deployed on that side. */
  after: { firstServedAt: string; sources: string[] };
  /** Confirmed from the record: no instant at which both builds served, and no return to the old one. */
  noOverlap: true;
  noRollback: true;
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const keysAre = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).sort().join() === [...keys].sort().join();
/** An instant that names a real calendar day and a zone. */
const instant = (v: unknown): number | null => {
  if (typeof v !== "string") return null;
  const day = v.slice(0, 10), midnight = Date.parse(`${day}T00:00:00Z`);
  return Number.isNaN(midnight) || new Date(midnight).toISOString().slice(0, 10) !== day ? null : instantMicros(v);
};

/** Every reason the record cannot settle who wrote a row. Fixed phrases: none quotes the record. */
export function boundaryProblems(v: unknown, register: readonly HistoricalEngine[] = HISTORICAL_ENGINES): string[] {
  if (!isObject(v) || !isObject(v.before) || !isObject(v.after)
    || !keysAre(v, ["format", "record", "confirmedBy", "engineVersion", "feasibilityVersion", "before", "after", "noOverlap", "noRollback"])
    || !keysAre(v.before, ["lastServedAt", "sources"]) || !keysAre(v.after, ["firstServedAt", "sources"])) return ["the deployment record has missing or unexpected fields"];
  const problems: string[] = [];
  if (v.format !== BOUNDARY_FORMAT) problems.push("the deployment record has an unknown format");
  if (![v.record, v.confirmedBy].every((x) => typeof x === "string" && x.trim().length >= 3)) problems.push("the deployment record names no source or no one who confirmed it");
  if (v.noOverlap !== true) problems.push("an overlapping rollout is not ruled out");
  if (v.noRollback !== true) problems.push("a rollback is not ruled out");
  const last = instant(v.before.lastServedAt), first = instant(v.after.firstServedAt);
  if (last === null || first === null) problems.push("a boundary instant is not an instant");
  else if (last >= first) problems.push("the two builds overlap at the boundary");
  const ruleSets = [v.before.sources, v.after.sources].map((sources) => {
    if (!Array.isArray(sources) || sources.length === 0 || new Set(sources).size !== sources.length) return null;
    const known = sources.map((s) => register.find((e) => e.source === s && e.engineVersion === v.engineVersion && e.feasibilityVersion === v.feasibilityVersion));
    const sets = new Set(known.map((e) => e?.ruleSet));
    return sets.size === 1 && !sets.has(undefined) ? [...sets][0]! : null;
  });
  if (ruleSets.includes(null)) problems.push("a side does not name registered builds of one rule set");
  else if (ruleSets[0] !== 1 || ruleSets[1] !== 2) problems.push("the deployment must move from rule set 1 to rule set 2");
  return problems;
}

/** The side a decision instant falls on. `null`: at the boundary, where the record says neither build served. */
export function sideOf(b: DeploymentBoundary, computedAt: string): Side | null {
  const at = instant(computedAt);
  if (at === null) return null;
  return at <= instant(b.before.lastServedAt)! ? "before" : at >= instant(b.after.firstServedAt)! ? "after" : null;
}

const PART = /^split:(before|after):[0-9a-f]{64}$/;
export const partOf = (f: FrozenCohort): Side | null => (PART.exec(f.provenance.label)?.[1] as Side | undefined) ?? null;

export type Split = { ok: true; before: FrozenCohort; after: FrozenCohort } | { ok: false; reason: string };
/**
 * Two cohorts, each frozen with its own digest and bound to the original's by its
 * label. Deterministic: the same original and record always give the same two.
 */
export function splitCohort(original: FrozenCohort, b: DeploymentBoundary): Split {
  if (partOf(original)) return { ok: false, reason: "this cohort is already one part of a split" };
  const sides = original.rows.map((e) => sideOf(b, e.row.computed_at));
  const unplaced = sides.filter((s) => s === null).length;
  if (unplaced) return { ok: false, reason: `${unplaced} row(s) were decided at the boundary, when the record says neither build served` };
  const p = original.provenance, cut = b.after.firstServedAt;
  const part = (side: Side): FrozenCohort => {
    const rows = original.rows.filter((_, i) => sides[i] === side).map((e) => e.row as CohortRow);
    return freezeCohort(rows, {
      ...p, label: `split:${side}:${original.cohortSha256}`, readerRevision: "check:layover-stored-replay split/1",
      scope: { fromIso: side === "before" ? p.scope.fromIso : cut, toIso: side === "before" ? cut : p.scope.toIso, sessionCount: null },
      pageSize: Math.max(rows.length, 1), pages: 1, rowCountAtStart: rows.length, rowCountAtEnd: rows.length,
    });
  };
  const before = part("before"), after = part("after");
  if (!before.rows.length || !after.rows.length) return { ok: false, reason: "every row is on one side of the boundary: replay the original cohort with the same record" };
  const digests = (f: FrozenCohort) => f.rows.map((e) => e.sha256);
  if ([...digests(before), ...digests(after)].sort().join() !== digests(original).sort().join()) return { ok: false, reason: "the parts do not hold every original row exactly once" };
  return { ok: true, before, after };
}
