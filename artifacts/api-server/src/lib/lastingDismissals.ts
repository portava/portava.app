/**
 * lastingDismissals — everything one person sent away for good.
 *
 * Two lists hold it: Discovery's own dismissals and the list of Compass ("Not
 * interested", "Hide this", "Already went"). The lists of Discovery, the lists of
 * trends and the map ask here, so none of them can know one list and not the
 * other. Compass itself does not: it knows its own list only. Which rows are one
 * place is lib/discoverySentAway.ts.
 */
import { loadCompassDismissedIds, loadDismissedPlaceIds } from "./discoveryDismissed.js";
import { inTime, whatWasSentAway, type SentAway } from "./discoverySentAway.js";

/**
 * What can be unreadable, by its name on `failedSources`: the list of Discovery's own dismissals, the list of Compass, and
 * the links that say under which other ids a place is shown.
 */
export const DISMISSAL_SOURCES = ["rank_events", "compass_user_preferences", "dismissed_place_links"] as const;

export interface LastingDismissals { sentAway: SentAway; /** What could not be read, in the words of DISMISSAL_SOURCES. */ unread: string[] }

/** A list that hangs is a list that could not be read: nobody waits for it longer than for the links. */
const read = (list: ReturnType<typeof loadDismissedPlaceIds>) => inTime(list).catch(() => ({ ids: new Set<string>(), degraded: true }));

/** Under every id the places are shown with. Nobody signed in: nothing, and nothing is read. */
export async function lastingDismissals(sc: any, userId: string | null): Promise<LastingDismissals> {
  const [inDiscovery, inCompass] = await Promise.all([read(loadDismissedPlaceIds(sc, userId)), read(loadCompassDismissedIds(sc, userId))]);
  const { sentAway, degraded } = await whatWasSentAway(sc, new Set([...inDiscovery.ids, ...inCompass.ids]));
  const unread = [inDiscovery.degraded, inCompass.degraded, degraded];
  return { sentAway, unread: DISMISSAL_SOURCES.filter((_source, n) => unread[n]) };
}
