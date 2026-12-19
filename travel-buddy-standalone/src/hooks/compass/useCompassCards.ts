import { useLayoutEffect, useMemo, useRef } from 'react';
import type { CompassFeedItem } from '../../services/compass.ts';
import type { useCompassFeed } from './useCompassFeed.ts';

// Hydrated places and gems carry a namespace on the served ID, but the
// underlying destination and moderation ID do not.
export function compassDestinationId(item: Pick<CompassFeedItem, 'id' | 'type'>) {
  if (item.type === 'hidden_gem') return item.id.replace(/^gem:/, '');
  if (item.type === 'place') return item.id.replace(/^place:/, '');
  return item.id;
}

type PlaceItem = Pick<CompassFeedItem, 'id' | 'type'> & { data?: Record<string, unknown> | null };

export function compassPlaceId(item: PlaceItem) {
  const raw = compassDestinationId(item);
  const nested = item.data?.id;
  const valid = item.type === 'place' && (nested == null || nested === raw || nested === item.id)
    && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(raw);
  return valid ? raw.toLowerCase() : null;
}

export function compassPlaceRoute(item: PlaceItem) {
  return '/(tabs)/discovery?compassPlaceId=' + (compassPlaceId(item) ?? 'unavailable');
}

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

/** Keep card actions attached to the exact response that produced the view. */
export function useCompassCards(feed: ReturnType<typeof useCompassFeed>, enabled: boolean) {
  const { data, owner } = feed;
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
