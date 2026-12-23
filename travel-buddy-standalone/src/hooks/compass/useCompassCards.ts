import { useLayoutEffect, useMemo, useRef } from 'react';
import type { CompassFeedItem } from '../../services/compass.ts';
import type { useCompassFeed } from './useCompassFeed.ts';

import { compassDestinationId } from '../../lib/compassDestination.ts';
export { compassDestinationId, compassPlaceId, compassPlaceRoute } from '../../lib/compassDestination.ts';

export function unambiguousCompassItems<T extends CompassFeedItem>(items: T[], accepts?: (item: T) => boolean) {
  const byId = new Map<string, T>();
  const tokens = new Map<string, string>();
  const refused = new Set<string>();
  for (const pick of items) {
    const id = pick?.id;
    if (typeof id !== 'string' || !id) continue;
    if (accepts && !accepts(pick)) refused.add(id);
    const source = compassDestinationId(pick);
    const nested = pick.data?.id;
    if (!source || source === '.' || source === '..' ||
        (nested != null && String(nested) !== source && String(nested) !== id)) refused.add(id);
    const other = byId.get(id);
    if (other && (other.type !== pick.type || other.recommendationToken !== pick.recommendationToken)) refused.add(id);
    if (pick.recommendationToken) {
      const previous = tokens.get(pick.recommendationToken);
      if (previous && previous !== id) { refused.add(previous); refused.add(id); }
      tokens.set(pick.recommendationToken, id);
    }
    if (!other) byId.set(id, pick);
  }
  return [...byId.values()].filter(item => !refused.has(item.id));
}

/** What a card is, across deliveries: each response issues a new receipt for the
 * same pick. Lists key and order by this; the receipt is only sent, never used
 * to tell cards apart. A second login gets cards of its own. */
export function compassCardKey(item: CompassFeedItem, session?: { ownerId: string; sessionId: string }) {
  return JSON.stringify([session?.ownerId, session?.sessionId, item.type ?? 'place', item.id]);
}

/** Keep card actions attached to the exact response that produced the view. */
export function useCompassCards(feed: ReturnType<typeof useCompassFeed>, enabled: boolean) {
  'use no memo'; const { data, owner } = feed;
  const allowed = enabled && feed.compassEnabled && !feed.fallback && !data?.fallback;
  const page = useMemo(() => {
    const raw = data?.sections?.flatMap(section => section.items ?? []) ?? [];
    const items = allowed ? unambiguousCompassItems(raw.length ? raw : data?.safeItems ?? []) : [];
    return { items, seen: new Set<string>() };
  }, [allowed, data, owner]);
  const active = useRef<typeof page | null>(null);
  useLayoutEffect(() => {
    active.current = page;
    return () => { active.current = null; };
  }, [page]);
  return useMemo(() => {
    const current = () => allowed && active.current === page && (!owner || owner.isCurrent());
    return { ...page, current, session: owner ? { ...owner, isCurrent: current } : undefined };
  }, [allowed, owner, page]);
}
