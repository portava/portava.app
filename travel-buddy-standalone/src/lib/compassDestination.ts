const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// Hydrated places and gems carry a namespace on the served ID, but the
// underlying destination and moderation ID do not.
export function compassDestinationId(item: { id: string; type: string }) {
  if (item.type === 'hidden_gem') return item.id.replace(/^gem:/, '');
  if (item.type === 'place') return item.id.replace(/^place:/, '');
  return item.id;
}

/** The id the report service accepts for a place: its own UUID. Map-only places have none. */
export function reportablePlaceId(id: string) {
  const raw = id.replace(/^(place:|db\/)/, '');
  return UUID.test(raw) ? raw : null;
}

type DestinationItem = { id: string; type: string; data?: Record<string, unknown> | null };

export function compassPlaceId(item: DestinationItem) {
  const raw = compassDestinationId(item);
  const nested = item.data?.id;
  const valid = item.type === 'place' && (nested == null || nested === raw || nested === item.id)
    && UUID.test(raw);
  return valid ? raw.toLowerCase() : null;
}

export function compassPlaceRoute(item: DestinationItem) {
  return '/(tabs)/discovery?compassPlaceId=' + (compassPlaceId(item) ?? 'unavailable');
}

/** A recommendation key identifies a card. Only route to its matching destination. */
export function compassMapRoute(item: DestinationItem): string | undefined {
  if (item.type === 'place') return compassPlaceId(item) ? compassPlaceRoute(item) : undefined;
  const raw = compassDestinationId(item);
  const nested = item.data?.id;
  if (!raw || raw === '.' || raw === '..' ||
      (nested != null && nested !== raw && nested !== item.id)) return undefined;
  const id = encodeURIComponent(raw);
  switch (item.type) {
    case 'hidden_gem': return '/gems/' + id;
    case 'event': return '/event/' + id;
    case 'trip': return '/trip/' + id;
    // Compass returns the listing owner's user ID, not the booking profile ID.
    case 'buddy': return UUID.test(raw) && (item.data?.userId == null || item.data.userId === raw)
      ? '/u/' + id : undefined;
    default: return undefined;
  }
}
