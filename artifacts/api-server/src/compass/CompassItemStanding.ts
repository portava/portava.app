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
import { onlySuggestable } from "../lib/chosenVisibility.js"; import { readCompassChoices } from "../lib/compassChoices.js"; import { askOwners } from "../lib/contentOwnerAccounts.js";
import { governDiscoveryPlaces } from "../lib/discoveryPlaceGovernance.js"; import { keepRecommendations, readUntilEnough, type Recommended } from "../lib/recommendationChoices.js";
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

/**
 * For a short list of events or Buddies beside the Compass list (loaded ahead, on Compass Home, in a
 * search of the assistant): the rows that may be offered, by the rules of that list. Whose account is
 * still open, what the viewer chose, and what the hosts and the Buddies chose. Null when the rows (`rows`
 * is null then) or one of these could not be read, because an empty list says that there is nothing.
 */
export async function offersThatHold<T>(
  db: SupabaseClient, viewerId: string, type: "event" | "buddy", rows: readonly T[] | null | undefined,
  owner: (row: T) => string | null | undefined, describe: (row: T) => Recommended,
): Promise<T[] | null> {
  if (!rows) return null;
  if (rows.length === 0) return [];
  const mine = await readCompassChoices(db, viewerId);
  if (!mine.ok) return null;
  let whole = true;
  const notRead = () => { whole = false; };
  const standing = await inGoodStanding(db, viewerId, rows, (row) => ({ type, ownerId: owner(row) }));
  const kept = await keepRecommendations(db, viewerId, standing.rows, describe, { choices: mine.choices, notRead });
  const offered = await onlySuggestable(db, viewerId, kept, (row) => ({ type, personId: owner(row) }), notRead);
  return whole && standing.unread.length === 0 ? offered : null;
}

/** How many rows are looked at before such a list gives up. */
export const MOST_ROWS_FOR_OFFERS = 500;

/**
 * Such a list, read on until `enough` of its rows may be offered: one closed account may have all of the first ones. The
 * first window is enough as a rule. No `data` when something could not be read, and when it gave up without a single row.
 */
export async function readOffers<T extends { id: unknown }>(
  read: (from: number, to: number) => PromiseLike<{ data: unknown; error: any }>, keep: (rows: T[]) => Promise<T[] | null>, enough: number,
): Promise<{ data: T[] | null; error: any }> {
  const { data, error, cut } = await readUntilEnough<T>(read, keep, { enough, window: 50, most: MOST_ROWS_FOR_OFFERS });
  return { data: cut && data?.length === 0 ? null : data, error };
}
