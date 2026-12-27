/**
 * What a list beside the passport may show of it.
 *
 * The tab of somebody's stamps, their showcase, the people who admired a stamp and the journeys all tell something
 * out of a passport. None of them may tell more than the passport itself, so they ask its three questions here, in
 * its order: is the passport open to this reader (PassportAudience), what are the two to each other, and which of
 * its shelves did the owner close.
 *
 * A read that fails is an error and never an answer.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { passportAudience } from "./PassportAudience.js";
import type { CallerContext } from "./PassportPrivacyGuard.js";
import { loadCollectionVisibility, resolvePassportViewerContext, toCallerContext } from "./PassportProjectionService.js";

export interface OpenShelves {
  /** What the reader is to the owner; each stamp and memory has a choice of its own for it (isVisible, isVisibleV2). */
  caller: CallerContext;
  stamps: boolean;
  memories: boolean;
}

export async function openShelves(sc: SupabaseClient, ownerId: string, viewerId: string | null): Promise<OpenShelves> {
  if (viewerId === ownerId) return { caller: "owner", stamps: true, memories: true };
  const closed: OpenShelves = { caller: "public", stamps: false, memories: false };
  if ((await passportAudience(sc, ownerId, viewerId)) !== "open") return closed;
  const { context, permissions } = await resolvePassportViewerContext(sc, ownerId, viewerId);
  if (permissions.isBlocked || permissions.isUnavailable) return closed;
  const caller = toCallerContext(context, permissions);
  const shelves = await loadCollectionVisibility(sc, ownerId, caller);
  if (shelves.readFailed) throw new Error("The choices for this passport could not be read");
  return { caller, stamps: shelves.stamps, memories: shelves.memories };
}
