// Publisher's daily v4 builds. Only the date component is taken from the
// listing. Neither a request nor a remote manifest can choose another host.
const listing = 'https://build-metadata.protomaps.dev/builds.json';
const daily = 'https://build.protomaps.com/';
const mirror = 'https://data.source.coop/protomaps/openstreetmap/v4.pmtiles';
const day = 86_400_000;
const keyFor = (time: number) => new Date(time).toISOString().slice(0, 10).replaceAll('-', '') + '.pmtiles';

function compatible(version: unknown) {
  return typeof version === 'string' && /^4\.\d+\.\d+$/.test(version);
}

export function newestKeys(list: unknown, now: number) {
  if (!Array.isArray(list)) return [];
  const keys = new Set<string>();
  for (const entry of list) {
    const key = entry?.key;
    if (!compatible(entry?.version) || typeof key !== 'string' || !/^\d{8}\.pmtiles$/.test(key)) continue;
    const time = Date.parse(key.slice(0, 4) + '-' + key.slice(4, 6) + '-' + key.slice(6, 8) + 'T00:00:00Z');
    if (time <= now && keyFor(time) === key) keys.add(key);
  }
  return [...keys].sort().reverse().slice(0, 2);
}

// Use OSM's replication clock, not the file upload or software build date.
export function osmDate(metadata: unknown) {
  const info = metadata as Record<string, unknown> | null;
  const stamp = info?.['planetiler:osm:osmosisreplicationtime'];
  if (
    !compatible(info?.version) || !Array.isArray(info?.vector_layers) ||
    !info.vector_layers.some((layer) => layer?.id === 'pois') ||
    typeof stamp !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(stamp) ||
    !(Date.parse(stamp) <= Date.now()) || new Date(stamp).toISOString().slice(0, 10) !== stamp.slice(0, 10)
  ) {
    throw Error('Incompatible place archive');
  }
  return stamp.slice(0, 10);
}

let published: string[] = [];
let candidates: string[] = [];
let refreshAt = 0;
let pending: Promise<void> | undefined;

async function refresh() {
  const now = Date.now();
  try {
    const res = await fetch(listing, { redirect: 'error', signal: AbortSignal.timeout(1100) });
    if (!res.ok || Number(res.headers.get('content-length')) > 131072) {
      await res.body?.cancel();
      throw Error('Build listing unavailable');
    }
    const text = await res.text();
    if (text.length > 131072) throw Error('Oversized build listing');
    const keys = newestKeys(JSON.parse(text), now);
    if (!keys.length) throw Error('No compatible builds');
    // A stale CDN listing must not move a warm worker back in time.
    published = [...new Set([...keys, ...published])].sort().reverse().slice(0, 2);
    candidates = published;
    refreshAt = now + 600_000;
  } catch {
    // Also works on a cold start if the index is temporarily offline.
    candidates = published.length ? published : [keyFor(now), keyFor(now - day)];
    refreshAt = now + 60_000;
    console.warn('Place archive listing unavailable, trying dated builds');
  }
}

export async function archiveSources() {
  if (Date.now() >= refreshAt) {
    pending ??= refresh().finally(() => {
      pending = undefined;
    });
    await pending;
  }
  return [...candidates.map((key) => daily + key), mirror];
}
