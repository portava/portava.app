/**
 * The one rule for every door that takes a gem's id: the gem routes, its reviews,
 * its votes and its stamps.
 */
import { isExcluded, readPairExclusion } from "../../lib/exclusionSet.js"; import { askOwners, refusedOwners } from "../../lib/contentOwnerAccounts.js";
import { mayOpenGem } from "./HiddenGemPrivacyGuard.js"; import { gemReaderId, gemViewerAmong, type GemReader } from "./gemViewer.js";

/** What the rule reads of a gem. A row without one of them is refused. */
export const GEM_DOOR_COLUMNS = "id, submitted_by, status, visibility, moderation_status";
export type GemRefusal = "absent" | "blocks_unreadable" | "circle_unreadable" | "account_unreadable";

/**
 * Why this caller may not have this gem, or null. A gem that is not active
 * (pending, taken out by moderation or merged) or not public is its submitter's
 * alone, one its submitter removed is nobody's, a block closes it both ways, and so does an account that is suspended,
 * banned or closed, as in the lists. "absent" is answered as if the gem did not exist, the others as try again.
 *
 * With a plain id a "My circle" gem is refused to everybody but its submitter. That is
 * the answer at the doors whose result other people see: reviews, votes and stamps, and
 * an edit by a Local Guide. The gem's own page and what one person does from it for
 * themself take `gemPageDoor`.
 */
export async function gemRefusal(sc: any, gem: any, caller: GemReader): Promise<GemRefusal | null> {
  const owner: string | null = gem?.submitted_by ?? null, callerId = gemReaderId(caller);
  if (!mayOpenGem(gem, caller)) return "absent";
  if (!owner || owner === callerId) return null; const account = (await refusedOwners(sc, callerId, [owner], undefined, "gem")).get(owner);
  if (account === "owner_inactive") return "absent"; const pair = callerId ? await readPairExclusion(sc, callerId, owner) : null;
  return pair && !pair.ok ? "blocks_unreadable" : pair && isExcluded(pair, owner) ? "absent" : account ? "account_unreadable" : null;
}

/**
 * The same door for the gem's page and the reader's own actions on it: the people in the
 * submitter's circle may have a "My circle" gem. `viewer` is what the caller passes on to
 * applyGemPrivacy and to the services that check the gem again.
 */
export async function gemPageDoor(sc: any, gem: any, callerId: string | null): Promise<{ refusal: GemRefusal | null; viewer: GemReader }> {
  // Only an active gem can open through a circle, so no other one is worth a read.
  const viewer = gem?.status === "active" ? await gemViewerAmong(sc, callerId, [gem]) : callerId;
  if (viewer === null && callerId) return { refusal: "circle_unreadable", viewer: callerId };
  return { refusal: await gemRefusal(sc, gem, viewer), viewer };
}

/**
 * A gem's id as the database writes it. A uuid column finds the row whether the
 * id came in capitals, in braces or without hyphens. A record that keeps the id
 * as text (the audit of an administrator's decision, the source of a notification
 * or a trust event) and a comparison in code do not. Anything else stays as it is.
 */
export function gemIdAsStored(id: string): string {
  const hex = id.replace(/^\{(.*)\}$/, "$1").replace(/-/g, "").toLowerCase();
  return /^[0-9a-f]{32}$/.test(hex) ? hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5") : id;
}

/**
 * The gems of a map whose submitter's account does not close them: one's own and those
 * nobody is named on stay, as in the lists. Null: the accounts could not be read, and the
 * map must not say that there is nothing.
 */
export async function gemsOfOpenSubmitters<T extends { gem?: any }>(sc: any, viewerId: string, rows: T[], where: string): Promise<T[] | null> {
  const accounts = await askOwners(sc, viewerId, rows.flatMap((row) => row.gem?.submitted_by ?? []), undefined, where);
  return accounts.unreadable ? null : rows.filter((row) => !row.gem?.submitted_by || accounts.isOpen(row.gem.submitted_by));
}
