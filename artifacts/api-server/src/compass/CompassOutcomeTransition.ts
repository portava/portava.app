import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { RecordOutcomeRequest, RecordOutcomeResult, RevocationReason, RevokeResult } from "./CompassOutcomeEngine.js";

// Switch both operations together only after all old workers have drained.
// A missing command or ambiguous response must never retry via separate writes.
export function useAtomicOutcomes(): boolean {
  return process.env.COMPASS_ATOMIC_OUTCOMES === "1";
}

type Target = { recommendation_id: string; item_id: string };

const recorded = z.object({
  state: z.literal("recorded"),
  predicted: z.number().finite().nullable(),
  realized: z.number().int().min(0).max(100),
  delta: z.number().finite().nullable(),
  step: z.number().min(-1).max(1),
});
const withdrawn = z.object({
  state: z.literal("withdrawn"),
  removed: z.number().int().nonnegative(),
  reversal: z.record(z.string(), z.number().finite()),
});

async function transition(db: SupabaseClient, userId: string, target: Target,
  request: RecordOutcomeRequest | RevocationReason) {
  const { data, error } = await db.rpc("compass_outcome_transition", {
    p_user: userId, p_rec: target.recommendation_id, p_item: target.item_id,
    p_stage: typeof request === "string" ? null : request.stage,
    p_reason: typeof request === "string" ? request : null,
    p_source: typeof request === "string" ? null : request.source ?? null,
  });
  if (error) return null;
  return data;
}

export async function recordAtomicOutcome(db: SupabaseClient, userId: string, target: Target,
  req: RecordOutcomeRequest): Promise<RecordOutcomeResult> {
  const data = await transition(db, userId, target, req);
  const recommendationId = target.recommendation_id;
  if (data?.state === "no_recommendation") return { recorded: false, reason: "no_recommendation" };
  if (data?.state === "duplicate" || data?.state === "revoked") {
    return { recorded: false, reason: data.state, recommendationId };
  }
  const parsed = recorded.safeParse(data);
  if (!parsed.success) return { recorded: false, reason: "error" };
  const { predicted, realized, delta, step } = parsed.data;
  return { recorded: true, recommendationId, predictedMatch: predicted,
    realizedScore: realized, fitDelta: delta, weightAdjusted: step !== 0 };
}

export async function withdrawAtomicOutcome(db: SupabaseClient, userId: string, target: Target,
  reason: RevocationReason): Promise<RevokeResult> {
  const data = await transition(db, userId, target, reason);
  if (data?.state === "no_recommendation") return { revoked: false, reason: "no_recommendation" };
  if (data?.state === "revoked") return { revoked: false, reason: "already_revoked" };
  const parsed = withdrawn.safeParse(data);
  if (!parsed.success) return { revoked: false, reason: "error" };
  return { revoked: true, recommendationId: target.recommendation_id,
    outcomesRemoved: parsed.data.removed, weightsReversed: parsed.data.reversal };
}
