/**
 * "Remove gem": its submitter takes a gem back, for good.
 *
 * The row stays, because its photo, the reports about it and the submitter's
 * account deletion need it. The schema has no state for a removed gem:
 * `hidden_gem_status` is pending, active, hidden or merged, and "hidden" is what
 * moderation writes and guide accuracy counts. So two text columns say it, in
 * one UPDATE:
 *   - `visibility` = private, which closes every door to everybody else, also in
 *     code that does not know the mark. A circle_only gem keeps circle_only: that is
 *     as closed there, and the copies in trip plans go on being shown to the circle
 *     only (gemPlanItems.ts);
 *   - `moderation_status` = withdrawn, which closes the submitter's own exception
 *     too. roam_gem_ids (migration 4252) and lib/savedGemPreviews.ts already
 *     refuse a gem whose moderation_status is not one of the open ones.
 *
 * `status` is left as it is. No other code writes these two columns of an
 * existing gem, so an edit, a moderation decision, a merge or a report cannot
 * bring it back, whatever they do to `status`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "../../lib/logger.js";

const logger = rootLogger.child({ service: "gemWithdrawal" });

export const GEM_WITHDRAWN = "withdrawn";

/** Has its submitter removed this gem? */
export const gemWithdrawn = (gem: { moderation_status?: string | null } | null | undefined): boolean =>
  gem?.moderation_status === GEM_WITHDRAWN;

/** `!gemWithdrawn` as a PostgREST `.or()` filter. Almost every row has NULL here, which `neq` alone would drop. */
export const NOT_WITHDRAWN_FILTER = `moderation_status.is.null,moderation_status.neq.${GEM_WITHDRAWN}`;

export type GemWithdrawal = "withdrawn" | "absent" | "unreadable" | "not_stored";

/**
 * Remove a gem for its submitter. A gem that is already removed is "withdrawn"
 * as well, and somebody else's is "absent".
 */
export async function withdrawGem(db: SupabaseClient, gemId: string, userId: string): Promise<GemWithdrawal> {
  const { data, error } = await db
    .from("hidden_gems")
    .select("id, submitted_by, visibility, moderation_status")
    .eq("id", gemId)
    .maybeSingle();
  if (error) {
    logger.error({ err: error, gemId }, "remove gem: the gem could not be read");
    return "unreadable";
  }
  if (!data || data.submitted_by !== userId) return "absent";
  if (gemWithdrawn(data)) return "withdrawn";

  const { data: stored, error: writeError } = await db
    .from("hidden_gems")
    .update({ visibility: data.visibility === "circle_only" ? "circle_only" : "private", moderation_status: GEM_WITHDRAWN, updated_at: new Date().toISOString() })
    .eq("id", gemId)
    .eq("submitted_by", userId)
    .select("id")
    .maybeSingle();
  if (writeError) {
    logger.error({ err: writeError, gemId }, "remove gem: the removal was not stored");
    return "not_stored";
  }
  if (!stored) return "absent";
  // The two values it had are overwritten: this line is the only record of them.
  logger.info({ gemId, visibility: data.visibility, moderationStatus: data.moderation_status }, "gem removed by its submitter");
  return "withdrawn";
}
