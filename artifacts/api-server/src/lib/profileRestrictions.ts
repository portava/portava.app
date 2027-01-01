/**
 * What an administrator has set on a profile, and what the person cannot change back by themselves.
 *
 * "Force profile private", "Restrict messaging" and "Hide all posts" (routes/admin.ts) store a value in the same settings
 * that the person has, and "Clear & lock bio" empties the same bio. So what is stored does not say who chose it, and the
 * person could simply choose again. The record says it: `moderation_actions` has a row for each of these measures, and one
 * for lifting them. The newest one counts. A restriction from before this file is on record as well, and holds from now on.
 *
 * What is refused is only to set something else than the administrator did. The person changes everything else as before.
 * Lifting opens nothing and brings no bio back: all stays as it is, and the person chooses again.
 *
 * "Restrict messaging" does more than its setting, which only says who may write to the person: the restriction in
 * services/trust/TrustRestrictionService.ts keeps them from starting conversations. When that one has ended, by an upheld
 * appeal for instance, the setting is theirs again as well.
 *
 * The routes write their row BEFORE the setting. So a save that asks before and after it has written cannot miss one that
 * comes in between: either the second question finds the row, or the administrator's setting is stored after the save.
 */
import { sendError } from "./http.js";
import { isTableAbsentError } from "./tableAbsence.js";
import { moderationMessagingEnded } from "../services/trust/TrustRestrictionService.js";

type Row = Record<string, unknown>;

/** Lifts all of them. */
export const RESTRICTIONS_LIFTED = "profile_restrictions_lifted";

/**
 * What each measure sets: columns of profile_privacy_settings, and of profiles bio and is_private, which is a copy.
 * restrictionPutBack in routes/profile.ts names every column of these, so a new one belongs there as well.
 */
const SET_BY: Record<string, Row> = {
  visibility_restricted: { profile_visibility: "private", allow_profile_discovery: false, is_private: true },
  messaging_restricted: { allow_messages_from: "nobody" },
  posts_hidden: { show_posts: false },
  bio_restricted: { bio: null },
};
/** An empty text is no bio, whichever way it is written. */
const same = (wanted: unknown, set: unknown) => wanted === set || (set === null && typeof wanted === "string" && !wanted.trim());

/** What an administrator has set and `wanted` would change, with everything that came with it. Null: that could not be read. */
export async function heldAgainst(sc: any, userId: string, wanted: Row, log: any): Promise<Row | null> {
  const held: Row = {};
  for (const [measure, set] of Object.entries(SET_BY)) {
    if (!Object.entries(set).some(([column, value]) => wanted[column] !== undefined && !same(wanted[column], value))) continue;
    const { data, error } = await sc.from("moderation_actions").select("action_type").eq("target_user_id", userId)
      .in("action_type", [measure, RESTRICTIONS_LIFTED]).order("created_at", { ascending: false }).limit(1);
    if (error && isTableAbsentError(error)) continue; // no restriction is set without its row
    if (error) { log.error({ err: error, userId, measure }, "profile restrictions: the record is unreadable"); return null; }
    if (data?.[0]?.action_type !== measure) continue;
    const ended = measure === "messaging_restricted" ? await moderationMessagingEnded(sc, userId) : false;
    if (ended === null) return null;
    if (!ended) Object.assign(held, set);
  }
  return held;
}

/** Before a save. True: it was refused, and that has been answered. */
export async function refusedByRestriction(res: any, sc: any, userId: string, wanted: Row, log: any): Promise<boolean> {
  const held = await heldAgainst(sc, userId, wanted, log);
  if (held && Object.keys(held).length === 0) return false;
  if (held) sendRestricted(res, held, " Nothing was saved.");
  else sendError(res, "db_error", "Could not check whether this setting is restricted. Nothing was changed.");
  return true;
}

/** A bio is saved together with other things, so the answer names it. `saved` says what became of those. */
export function sendRestricted(res: any, held: Row, saved = ""): void {
  sendError(res, "forbidden", "bio" in held ? `An administrator has locked your bio, so you cannot write a new one.${saved}`
    : "An administrator has set this, so you cannot change it yourself.");
}
