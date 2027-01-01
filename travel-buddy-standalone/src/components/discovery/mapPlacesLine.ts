/** What the full map knows about its places. A number is an answer: before one came, or without one, there is none to give. */
export type PlacesOnMap = 'off' | 'loading' | 'failed' | 'read';

/**
 * One request brings everything on the map, its places too; only the older path asks for them on their own (`own`).
 * Places that are drawn are counted whatever happened since. None drawn is "0 places" only when they were read:
 * `brings` says that the answer on the map is one that has places in it. The older path's answer has none, and a
 * search has only what it found, so without places there the map says nothing about them.
 */
export function placesOnMap(m: { asked: boolean; brings: boolean; count: number; loading: boolean; failed: boolean; own: { loading: boolean; failed: boolean } | null }): PlacesOnMap {
  if (m.count > 0) return 'read';
  if (!m.own && !m.asked) return 'off';
  const { loading, failed } = m.own ?? m;
  return loading ? 'loading' : failed ? 'failed' : m.own || m.brings ? 'read' : 'off';
}

/** The line at the bottom of the map about places. `narrow`: beside the map's credit there is room for a word or two, and a second line would stand further up over the map. */
export function mapPlacesLine({ count, failed, loading, partial, narrow }: { count: number; failed: boolean; loading: boolean; partial: boolean; narrow: boolean }): string {
  if (failed) return narrow ? 'Not loaded' : 'Places did not load';
  if (loading) return narrow ? 'Loading…' : 'Loading places…';
  return `${count} ${count === 1 ? 'place' : 'places'}${partial ? ' · Some unavailable' : ''}`;
}
