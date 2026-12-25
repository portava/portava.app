/**
 * A place's display name for a Trail member or a trending row, read through
 * the canonical place endpoint (`/api/places/canonical/:id`).
 *
 * WHY NOT `getCanonicalPlace` (services/places.ts): it answers `null` for a
 * failed read AND for a missing place, and a row cannot then say which. Here a
 * place that could not be read is `unavailable` (the row says so and still
 * links), and one the server does not know is `missing`.
 */
import { useEffect, useState } from 'react';
import { readDiscoveryJson, type ApiRead } from './discoveryApi.ts'; import { tr } from '../../../i18n/index.ts';

export interface PlaceName { name: string; category: string | null }

export async function fetchPlaceName(id: string): Promise<ApiRead<PlaceName> | { state: 'missing' }> {
  const r = await readDiscoveryJson<{ place: { name: string; category?: unknown } }>(
    `/api/places/canonical/${encodeURIComponent(id)}`,
    (b) => !!b?.place && typeof b.place.name === 'string' && b.place.name.length > 0,
  );
  if (r.state === 'unavailable' && r.status === 404) return { state: 'missing' };
  if (r.state !== 'ok') return r;
  return { state: 'ok', data: { name: r.data.place.name, category: typeof r.data.place.category === 'string' ? r.data.place.category : null } };
}

export type PlaceNameState = { state: 'loading' } | Awaited<ReturnType<typeof fetchPlaceName>>;

/** The row's label for a place: its name, or a sentence that is honest about why not. */
export function placeLabel(s: PlaceNameState): string {
  switch (s.state) {
    case 'ok': return s.data.name;
    case 'loading': return tr('discovery.loadingPlace');
    case 'missing': return tr('discovery.aPlaceNoLongerListed');
    case 'off': return tr('discovery.place');
    default: return tr('discovery.placeNameUnavailable');
  }
}

export function usePlaceName(id: string, load: typeof fetchPlaceName = fetchPlaceName): PlaceNameState {
  const [s, setS] = useState<PlaceNameState>({ state: 'loading' });
  useEffect(() => {
    let live = true;
    void load(id).then((r) => { if (live) setS(r); });
    return () => { live = false; };
  }, [id, load]);
  return s;
}

/** What a post or an event on a Trail is called: the post's first line or its author, the event's title. Null: it cannot be said. */
export async function fetchItemTitle(kind: string, id: string): Promise<string | null> {
  const at = encodeURIComponent(id);
  if (kind === 'event') {
    const r = await readDiscoveryJson<{ title: string }>(`/api/events/${at}`, (b) => typeof b?.title === 'string' && b.title.trim().length > 0);
    return r.state === 'ok' ? r.data.title.trim() : null;
  }
  if (kind !== 'post') return null;
  const r = await readDiscoveryJson<{ content?: string | null; author?: { name?: string | null; handle?: string | null } | null }>(`/api/posts/${at}`, (b) => !!b && typeof b === 'object');
  if (r.state !== 'ok') return null;
  const line = (r.data.content ?? '').split('\n').map((l) => l.trim()).find(Boolean);
  if (line) return line;
  const by = r.data.author?.name || (r.data.author?.handle ? `@${r.data.author.handle}` : null);
  return by ? tr('discovery.postBy', { displayName: by }) : null;
}

export function useItemTitle(kind: string, id: string, load: typeof fetchItemTitle = fetchItemTitle): string | null {
  const [title, setTitle] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void load(kind, id).then((t) => { if (live) setTitle(t); }, () => {});
    return () => { live = false; };
  }, [kind, id, load]);
  return title;
}
