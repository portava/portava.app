/**
 * A shadow-only shortlist of useful return actions. Starter heuristics, not a
 * trained model or measured retention lift. It never authorizes or sends a push.
 * Eligibility and evidence are supplied by server readers, never request JSON.
 */
import { routeAttentionSubject, type AttentionDecision, type AttentionRelevance } from "./attentionEngine.js";

export const RETURN_VISIT_POLICY_VERSION = "return-visit-shadow-v1";
export const RETURN_VISIT_MAX_SELECTION = 3;
export const RETURN_VISIT_EVIDENCE_MAX_AGE_MS = 5 * 60_000;

export interface ReturnVisitCandidate {
  id: string;
  intentKey: string;
  category: string;
  relation: AttentionRelevance;
  /** The source of a schedule claim, not verification that an event will occur. */
  evidence: "host_listing" | "confirmed_plan" | null;
  /** Time this source record was successfully read; NOT a real-world observation. */
  recordReadAtMs: number;
  validFromMs: number;
  expiresAtMs: number;
  /** A real source timestamp; an invented timer is not an eligible deadline. */
  deadlineMs: number;
  eligible: boolean | null;
  permission: boolean | null;
  completed: boolean | null;
  alreadySeen: boolean | null;
  alreadyNotified: boolean | null;
  outcome: "review_saved_event_reminder" | "complete_plan";
}

export interface ReturnVisitContext {
  enabled: boolean;
  nowMs: number;
  available: boolean | null;
  consent: boolean | null;
  /** An observed count only. This module does not reserve a shared budget. */
  deliveredInWindow: number | null;
  budgetPerWindow: number;
  maxSelected?: number;
}

export type ReturnVisitRejection =
  | "invalid_context" | "consent_unknown_or_off" | "unavailable"
  | "invalid_candidate" | "duplicate_candidate_id" | "eligibility_unknown_or_denied" | "permission_unknown_or_off"
  | "completion_unknown" | "completed" | "seen_unknown" | "already_seen" | "notification_history_unknown" | "already_notified"
  | "evidence_missing" | "source_read_stale" | "not_yet_valid" | "expired"
  | "attention_not_surfaceable" | "duplicate_intent" | "category_limit" | "selection_limit";

export interface ReturnVisitSelection {
  id: string;
  intentKey: string;
  category: string;
  score: number;
  attention: AttentionDecision;
  evidence: "host_listing" | "confirmed_plan";
  reasonCodes: readonly string[];
}

export interface ReturnVisitResult {
  policyVersion: typeof RETURN_VISIT_POLICY_VERSION;
  mode: "disabled" | "shadow";
  selected: ReturnVisitSelection[];
  rejected: Array<{ id: string; reason: ReturnVisitRejection }>;
}

const representableTime = (value: number): boolean => Number.isFinite(value) && Math.abs(value) <= 8_640_000_000_000_000;

export function selectReturnVisits(candidates: readonly ReturnVisitCandidate[], context: ReturnVisitContext): ReturnVisitResult {
  const result: ReturnVisitResult = { policyVersion: RETURN_VISIT_POLICY_VERSION, mode: context.enabled ? "shadow" : "disabled", selected: [], rejected: [] };
  // Disabled parity: no traversal, parsing or ranking of candidate data.
  if (!context.enabled) return result;
  const rejectAll = (reason: ReturnVisitRejection) => {
    result.rejected = candidates.map((candidate) => ({ id: candidate.id, reason }));
    return result;
  };
  if (!representableTime(context.nowMs) || !Number.isInteger(context.deliveredInWindow) || context.deliveredInWindow! < 0 || !Number.isInteger(context.budgetPerWindow) || context.budgetPerWindow < 0) return rejectAll("invalid_context");
  if (context.consent !== true) return rejectAll("consent_unknown_or_off");
  if (context.available !== true) return rejectAll("unavailable");
  const requestedLimit = context.maxSelected ?? RETURN_VISIT_MAX_SELECTION;
  if (!Number.isInteger(requestedLimit) || requestedLimit < 0) return rejectAll("invalid_context");
  const limit = Math.min(requestedLimit, RETURN_VISIT_MAX_SELECTION);
  const ranked: ReturnVisitSelection[] = [];
  const countsById = new Map<string, number>();
  for (const candidate of candidates) countsById.set(candidate.id, (countsById.get(candidate.id) ?? 0) + 1);

  for (const candidate of candidates) {
    const reject = (reason: ReturnVisitRejection) => result.rejected.push({ id: candidate.id, reason });
    if (!candidate.id || !candidate.intentKey || !candidate.category || ![candidate.recordReadAtMs, candidate.validFromMs, candidate.expiresAtMs, candidate.deadlineMs].every(representableTime) || candidate.expiresAtMs <= candidate.validFromMs || candidate.deadlineMs < candidate.expiresAtMs) { reject("invalid_candidate"); continue; }
    if (countsById.get(candidate.id)! > 1) { reject("duplicate_candidate_id"); continue; }
    if (candidate.eligible !== true) { reject("eligibility_unknown_or_denied"); continue; }
    if (candidate.permission !== true) { reject("permission_unknown_or_off"); continue; }
    if (candidate.completed === null) { reject("completion_unknown"); continue; }
    if (candidate.completed !== false) { reject("completed"); continue; }
    if (candidate.alreadySeen === null) { reject("seen_unknown"); continue; }
    if (candidate.alreadySeen !== false) { reject("already_seen"); continue; }
    if (candidate.alreadyNotified === null) { reject("notification_history_unknown"); continue; }
    if (candidate.alreadyNotified !== false) { reject("already_notified"); continue; }
    if (candidate.evidence !== "host_listing" && candidate.evidence !== "confirmed_plan") { reject("evidence_missing"); continue; }
    const readAge = context.nowMs - candidate.recordReadAtMs;
    if (readAge < 0 || readAge > RETURN_VISIT_EVIDENCE_MAX_AGE_MS) { reject("source_read_stale"); continue; }
    if (context.nowMs < candidate.validFromMs) { reject("not_yet_valid"); continue; }
    if (context.nowMs >= candidate.expiresAtMs || context.nowMs >= candidate.deadlineMs) { reject("expired"); continue; }

    const urgency = Math.max(0, Math.min(1, 1 - (candidate.deadlineMs - context.nowMs) / (4 * 60 * 60_000)));
    const attention = routeAttentionSubject(
      { id: candidate.id, urgency, safety: false, relevanceWindow: { from: new Date(candidate.validFromMs).toISOString(), until: new Date(candidate.expiresAtMs).toISOString() } },
      { relevance: candidate.relation, seenMomentIds: new Set(), available: context.available, notifiesInWindow: context.deliveredInWindow!, budgetPerWindow: context.budgetPerWindow },
      context.nowMs,
    );
    if (attention.route !== "NOTIFY" && attention.route !== "WALL") { reject("attention_not_surfaceable"); continue; }
    // Weights are a reviewable initial policy, not causal estimates. Revenue,
    // screen time, relationship anxiety and inferred vulnerability are absent.
    const outcomeDepth = candidate.outcome === "complete_plan" ? 1 : 0.7;
    const score = Math.round((60 * attention.factors.relevance + 25 * urgency + 15 * outcomeDepth) * 100) / 100;
    ranked.push({ id: candidate.id, intentKey: candidate.intentKey, category: candidate.category, score, attention, evidence: candidate.evidence, reasonCodes: ["explicit_relation", candidate.evidence, "source_deadline", candidate.outcome, ...attention.reasons] });
  }
  ranked.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const intents = new Set<string>();
  const categories = new Set<string>();
  for (const candidate of ranked) {
    const reason: ReturnVisitRejection | null = intents.has(candidate.intentKey) ? "duplicate_intent" : categories.has(candidate.category) ? "category_limit" : result.selected.length >= limit ? "selection_limit" : null;
    if (reason) { result.rejected.push({ id: candidate.id, reason }); continue; }
    result.selected.push(candidate);
    intents.add(candidate.intentKey);
    categories.add(candidate.category);
  }
  return result;
}

/** Safe diagnostics: no user/event/intent identifiers or notification text. */
export function summarizeReturnVisitShadow(result: ReturnVisitResult): { policyVersion: string; mode: string; selectedCount: number; proposedNotifyCount: number; proposedWallCount: number; rejectionCounts: Record<string, number> } {
  const rejectionCounts: Record<string, number> = Object.create(null);
  for (const { reason } of result.rejected) rejectionCounts[reason] = (rejectionCounts[reason] ?? 0) + 1;
  return { policyVersion: result.policyVersion, mode: result.mode, selectedCount: result.selected.length, proposedNotifyCount: result.selected.filter((s) => s.attention.route === "NOTIFY").length, proposedWallCount: result.selected.filter((s) => s.attention.route === "WALL").length, rejectionCounts };
}
