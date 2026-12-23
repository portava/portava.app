/**
 * The sensitivity level an administrator set, and what the submitter may still
 * choose after that.
 *
 * `hidden_gems.sensitivity_level` holds one value and not who chose it. So an
 * administrator's decision is recorded beside it, and the submitter may go
 * stricter than that decision but not looser. A level nobody but the submitter
 * ever chose stays theirs to change.
 *
 * Two records, and the first one that has an answer counts:
 *   1. `hidden_gem_admin_levels`, the draft
 *      src/test/db/fixtures/hiddenGemAdminLevelProposal.sql. A database without
 *      it is served as well; it is used from the moment it is there.
 *   2. `moderation_actions`, the audit every administrator's action goes to. It
 *      can only name a person, so a gem without a submitter has no row there.
 *      Nobody can edit such a gem as its owner either.
 *
 * Marks made before this record existed left nothing behind. They cannot be told
 * from a level the submitter chose and are not protected until an administrator
 * sets them again.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { isAbsentTableError } from "../../lib/absentTableError.js";
import { logger as rootLogger } from "../../lib/logger.js";
import { logModerationAction } from "../../lib/moderationAudit.js";

const logger = rootLogger.child({ service: "gemAdminLevel" });

/**
 * Loosest first, by who can get the exact point: everybody; everybody who saves;
 * the submitter's trips; nobody else; and nobody else, without an area either.
 */
export const LEVELS_BY_STRICTNESS: readonly string[] = [
  "public", "reveal_after_save", "reveal_after_acceptance", "approximate", "protected",
];

/** Does `level` show more than `than`? A level this code does not know shows everything when it is wanted, and nothing when it is the limit. */
export function showsMoreThan(level: string, than: string): boolean {
  const limit = LEVELS_BY_STRICTNESS.indexOf(than);
  return LEVELS_BY_STRICTNESS.indexOf(level) < (limit === -1 ? LEVELS_BY_STRICTNESS.length : limit);
}

export const ADMIN_LEVEL_ACTION = "gem_sensitivity_set";

export type GemLevelRefusal = "gem_level_set_by_admin" | "gem_level_unreadable" | "gem_level_changed";
/** Why the submitter's new level was not stored. Nothing of the edit was. */
export class GemLevelError extends Error {
  constructor(readonly code: GemLevelRefusal, message: string) { super(message); }
}
export const gemLevelChanged = () => new GemLevelError("gem_level_changed", "This gem was changed a moment ago. Open it again and repeat your edit.");
const setByAdmin = () => new GemLevelError("gem_level_set_by_admin", "Our team set how much of this place is shown. You can make it stricter, but not show more.");

/** Written BEFORE the level itself: a decision without its record could be undone by the submitter. Throws when it cannot be stored. */
export async function recordAdminLevel(
  db: SupabaseClient, gem: { id: string; submitted_by?: string | null }, adminId: string, level: string,
): Promise<void> {
  if (gem.submitted_by) {
    const audit = await logModerationAction(db, gem.submitted_by, adminId, ADMIN_LEVEL_ACTION, null, {
      target_type: "hidden_gem", target_id: gem.id, sensitivity_level: level,
    });
    if (!audit.ok) throw new Error(`the administrator's level could not be recorded: ${audit.error}`);
  }
  const { error } = await db.from("hidden_gem_admin_levels")
    .upsert({ gem_id: gem.id, sensitivity_level: level, set_by: adminId, set_at: new Date().toISOString() }, { onConflict: "gem_id" });
  if (error && !isAbsentTableError(error)) throw error;
}

/** The level an administrator set last, or null when none is on record. Throws when that cannot be read. */
async function recordedAdminLevel(db: SupabaseClient, gemId: string, submitterId: string): Promise<string | null> {
  const stored = await db.from("hidden_gem_admin_levels").select("sensitivity_level").eq("gem_id", gemId).maybeSingle();
  if (stored.error && !isAbsentTableError(stored.error)) throw stored.error;
  if (stored.data) return String(stored.data.sensitivity_level);
  const audit = await db.from("moderation_actions").select("metadata, created_at")
    .eq("target_user_id", submitterId).eq("action_type", ADMIN_LEVEL_ACTION).eq("metadata->>target_id", gemId)
    .order("created_at", { ascending: false }).limit(1);
  if (audit.error) throw audit.error;
  const row = (audit.data ?? [])[0] as { metadata?: { sensitivity_level?: unknown } | null } | undefined;
  return row ? String(row.metadata?.sensitivity_level) : null;
}

/**
 * May the submitter store this level? Throws a GemLevelError when not. Returns
 * the level the gem has now, which the write has to name as its condition: an
 * administrator may decide between this check and the write.
 */
export async function checkOwnersLevel(db: SupabaseClient, gemId: string, ownerId: string, wanted: string): Promise<string | null> {
  try {
    const { data, error } = await db.from("hidden_gems").select("sensitivity_level").eq("id", gemId).eq("submitted_by", ownerId).maybeSingle();
    if (error) throw error;
    const now = (data as { sensitivity_level?: string | null } | null)?.sensitivity_level ?? null;
    if (now === null || !showsMoreThan(wanted, now)) return now;
    const limit = await recordedAdminLevel(db, gemId, ownerId);
    if (limit !== null && showsMoreThan(wanted, limit)) throw setByAdmin();
    return now;
  } catch (err) {
    if (err instanceof GemLevelError) throw err;
    logger.warn({ err, gemId, code: "gem_admin_level_unreadable" }, "whether an administrator set this gem's level could not be read: the edit is refused");
    throw new GemLevelError("gem_level_unreadable", "We could not check this gem right now. Please try again shortly.");
  }
}

/** The database's own refusal (the draft's trigger), in the same words. */
export const refusedByLevelGuard = (error: { message?: string } | null | undefined): GemLevelError | null =>
  /hidden_gem_admin_level/.test(error?.message ?? "") ? setByAdmin() : null;
