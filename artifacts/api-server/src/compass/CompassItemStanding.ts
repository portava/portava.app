/**
 * What Compass may still offer, by whose it is and by what a moderator holds.
 *
 * One rule for the list that is built, for a list that was kept and for the
 * cards on a screen, with the helpers of the Discovery and the Gems lists:
 *
 *  - what somebody published whose account is banned, suspended, deactivated or
 *    being deleted is offered to nobody else (lib/contentOwnerAccounts.ts). The
 *    viewer's own things and those nobody is named on stay;
 *  - a community place that a moderator withholds is not offered, whether the
 *    hold is on its own id, its canonical place or its map entry
 *    (lib/discoveryPlaceGovernance.ts);
 *  - nor is a gem that is linked to a withheld place.
 *
 * Posts are not judged here: lib/postAuthorAudience.ts asks the same of their
 * authors, and private profiles as well.
 *
 * What could not be read is left out AND named in `unread`, so that a caller
 * can tell "nothing to offer" from "could not tell".
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { askOwners } from "../lib/contentOwnerAccounts.js";
import { governDiscoveryPlaces } from "../lib/discoveryPlaceGovernance.js";
import { readCanonicalPlaceVisibility } from "../lib/places/placeGovernance.js";
import { gemIdAsStored } from "../services/hiddenGems/gemDoor.js";

export interface Standing {
  type: string;
  ownerId?: string | null;
  /** A row of `discovery_places`. */
  communityPlaceId?: string;
  /** The place a gem is linked to, as the gem's row spells it. */
  linkedPlaceId?: string | null;
}

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

/** The rows that may be offered to this viewer, in the order they came. Never throws. */
export async function inGoodStanding<T>(
  db: SupabaseClient, viewerId: string, rows: readonly T[], about: (row: T) => Standing,
): Promise<{ rows: T[]; unread: Array<"accounts" | "place_holds"> }> {
  const told = rows.map((row) => ({ row, ...about(row) }));
  const owned = told.filter((one) => one.type !== "post" && one.ownerId);
  const places = told.filter((one) => one.communityPlaceId);
  const linked = new Map(told.flatMap((one) => one.linkedPlaceId ? [[one, gemIdAsStored(one.linkedPlaceId)] as const] : []));

  const [owners, held, visible] = await Promise.all([
    askOwners(db, viewerId, owned.map((one) => String(one.ownerId)), undefined, "compass"),
    governDiscoveryPlaces(db, places, (one) => String(one.communityPlaceId)),
    // An id that is none would fail the read for every other gem. It names no place, so its gem stays out.
    readCanonicalPlaceVisibility(db, [...new Set(linked.values())].filter((id) => UUID.test(id))),
  ]);
  const out = new Set<unknown>(owned.filter((one) => !owners.isOpen(String(one.ownerId))));
  const heldRows = new Set<unknown>(held.rows);
  for (const one of places) if (!heldRows.has(one)) out.add(one);
  for (const [one, id] of linked) if (!visible.ok || !visible.visibleIds.has(id)) out.add(one);

  return {
    rows: told.filter((one) => !out.has(one)).map((one) => one.row),
    unread: [...(owners.unreadable ? ["accounts" as const] : []), ...(held.readable && visible.ok ? [] : ["place_holds" as const])],
  };
}
