/**
 * mediaCache — the on-device store behind Media's offline / degraded mode
 * (spec §39; §40 services/mediaCache.ts).
 *
 * WHAT IT HOLDS
 *   • Projection payloads, per SCOPE (one per §39 line) and key, as JSON in
 *     AsyncStorage — the same versioned-key, never-throw idiom as
 *     services/discoveryLocalCache.ts and features/map/cache/mapCache.ts.
 *   • The images those payloads show, as FILES in the app's document
 *     directory, keyed by their storage reference. A private-bucket image can
 *     only be fetched with a signed URL that expires; a cached payload whose
 *     images need the network is not offline at all. mediaUrl.ts serves the
 *     local file when — and only when — signing is unreachable.
 *
 * THE RULES THAT MAKE A CACHE SAFE TO SHOW (§39's closing sentence)
 *   1. FRESHNESS ONLY DECAYS. `decayFreshness` re-ages every served object by
 *      the time it sat in the cache and recomputes its class from that age;
 *      nothing served from here can read `live`, a server-computed "Updated 4m
 *      ago" label is replaced by the true age, and a live crowd state label is
 *      dropped outright. The map cache follows the same rule for the same
 *      reason.
 *   2. EVERY READ CARRIES ITS AGE (`cachedAt`, `ageMinutes`) so the surface can
 *      say "Cached · updated 2h ago" without arithmetic of its own.
 *   3. NO COORDINATES ARE EVER STORED. The projections carry none by
 *      construction (the server scrubs at its boundary); `scrubCoordinates`
 *      removes any that a regression reintroduces before a byte is written —
 *      a device backup must not become a location archive.
 *   4. ACCOUNT-SCOPED, FAIL-CLOSED. Everything is filed under the signed-in
 *      account and nothing is read or written with no account. Another person
 *      signing in on this device sees none of it.
 *   5. BOUNDED. Per-scope TTL and entry cap (least-recently-read goes first),
 *      a per-entry image cap, and a global image byte budget.
 *
 * Every effect (storage, files, signing, clock, account) is injected, so the
 * whole policy is tested under node:test with no react-native.
 */

/**
 * One scope per §39 line that has a projection to cache. "Map thumbnails" got
 * its scope once GET /media/map carried ONE server-chosen cover per cluster
 * (census-media §24, MD300); before that it had no image, and so no scope,
 * rather than an empty one that would have read as coverage.
 */
export type MediaCacheScope =
  | 'trip_media'
  | 'saved_places'
  | 'hidden_gems'
  | 'event_checkpoints'
  | 'place_perspectives'
  | 'crew_media'
  | 'map_thumbnails';

export interface ScopePolicy {
  /** The §39 line this scope implements: a note for developers, on no screen. */
  requirement: string;
  ttlMs: number;
  maxEntries: number;
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

export const SCOPE_POLICY: Readonly<Record<MediaCacheScope, ScopePolicy>> = {
  trip_media: { requirement: 'Cache Trip media', ttlMs: 14 * DAY, maxEntries: 12 }, // i18n-ignore: a note for developers, here and below
  saved_places: { requirement: 'Saved Places', ttlMs: 7 * DAY, maxEntries: 60 }, // i18n-ignore: the same
  hidden_gems: { requirement: 'Hidden Gems where permitted', ttlMs: 3 * DAY, maxEntries: 6 }, // i18n-ignore: the same
  event_checkpoints: { requirement: 'Event checkpoint visuals', ttlMs: 2 * DAY, maxEntries: 12 }, // Events are over quickly; their checkpoint visuals stop being useful fast. i18n-ignore: the same
  // "Recent relevant": a short life and least-recently-read eviction ARE the definition.
  place_perspectives: { requirement: 'Recent relevant Place perspectives', ttlMs: 1 * DAY, maxEntries: 30 }, // i18n-ignore: the same
  crew_media: { requirement: 'Crew-relevant permitted media', ttlMs: 3 * DAY, maxEntries: 12 }, // i18n-ignore: the same
  map_thumbnails: { requirement: 'Map thumbnails', ttlMs: 1 * DAY, maxEntries: 6 }, // one entry per city map; the pins are recent perspectives, so a day, like them. i18n-ignore: the same
};

/** Images stored per cached entry — a cover per item, not a whole library. */
export const MAX_IMAGES_PER_ENTRY = 24;
/** Global budget for stored image files. */
export const MAX_IMAGE_BYTES_TOTAL = 150 * 1024 * 1024;

const KEY_VERSION = 'media_cache_v1';

// ── Pure policy ───────────────────────────────────────────────────────────────

type Freshness = 'live' | 'fresh' | 'recent' | 'historical';
const FRESHNESS_ORDER: readonly Freshness[] = ['live', 'fresh', 'recent', 'historical'];

/** The class an age earns once it has been cached: never `live`. */
export function cachedFreshnessFromAge(ageMinutes: number): Freshness {
  if (ageMinutes < 60) return 'fresh';
  if (ageMinutes < 60 * 24) return 'recent';
  return 'historical';
}

function worse(a: Freshness, b: Freshness): Freshness {
  return FRESHNESS_ORDER.indexOf(a) >= FRESHNESS_ORDER.indexOf(b) ? a : b;
}

function relativeAge(minutes: number): string {
  const m = Math.floor(minutes);
  if (m < 1) return justNow();
  if (m < 60) return formatAgo(m, 'minute');
  const h = Math.floor(m / 60);
  if (h < 24) return formatAgo(h, 'hour');
  return formatAgo(Math.floor(h / 24), 'day');
}

const COORDINATE_KEYS = new Set([
  'lat', 'lng', 'lon', 'latitude', 'longitude', 'coordinates', 'geometry',
  'location_lat', 'location_lng', 'public_lat', 'public_lng', 'original_lat', 'original_lng',
  'user_gps_lat', 'user_gps_lng', 'locationLat', 'locationLng', 'gps',
]);

/** A deep copy with every coordinate-shaped key removed. */
export function scrubCoordinates<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => scrubCoordinates(v)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (COORDINATE_KEYS.has(k)) continue;
      out[k] = scrubCoordinates(v);
    }
    return out as T;
  }
  return value;
}

/**
 * Re-age a cached payload by `elapsedMinutes`. Returns a deep copy:
 *   • `ageMinutes` += elapsed;
 *   • `freshness` / `freshnessClass` → the WORSE of (stored, recomputed from the
 *     new age), and never `live` — an object with no age of its own is demoted
 *     one class at least from `live`;
 *   • `freshnessLabel` → the true age, or null;
 *   • `stateLabel` (a live crowd state) → null, and `live` flags → false —
 *     a live reading is never served from a cache;
 *   • `consensus` (§18, fresh-window witnesses and "Mixed reports") → null.
 */
export function decayFreshness<T>(value: T, elapsedMinutes: number): T {
  const elapsed = Math.max(0, elapsedMinutes);
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== 'object') return v;
    const src = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, child] of Object.entries(src)) out[k] = walk(child);
    const age = typeof src.ageMinutes === 'number' && Number.isFinite(src.ageMinutes) ? src.ageMinutes + elapsed : null;
    if (age !== null) out.ageMinutes = age;
    for (const key of ['freshness', 'freshnessClass']) {
      const f = src[key];
      if (typeof f === 'string' && (FRESHNESS_ORDER as readonly string[]).includes(f)) {
        const stored = f as Freshness;
        const recomputed = age !== null ? cachedFreshnessFromAge(age) : stored === 'live' ? 'fresh' : stored;
        out[key] = worse(stored === 'live' ? 'fresh' : stored, recomputed);
      }
    }
    if ('freshnessLabel' in src) out.freshnessLabel = age !== null ? tr('media.updated', { relativeAge: relativeAge(age) }) : null;
    if ('stateLabel' in src) out.stateLabel = null;
    // §18: a consensus is a statement about the FRESH window at generation time — never replayed from a cache.
    if ('consensus' in src) out.consensus = null;
    if (typeof src.live === 'boolean') out.live = false;
    if (Array.isArray(src.liveClaims)) out.liveClaims = [];
    return out;
  };
  return walk(value) as T;
}

// ── Effects (injected) ────────────────────────────────────────────────────────

export interface CacheStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export interface CacheFiles {
  /** Directory for one account's image files (created on demand by `download`). */
  dirFor(accountId: string): string;
  /** Fetch `url` into `toUri`. Resolves the byte size, or null on any failure. Never throws. */
  download(url: string, toUri: string): Promise<number | null>;
  remove(uri: string): Promise<void>;
}

export interface CacheEnv {
  storage: CacheStorage;
  /** Null where image files are unavailable (web): payloads are still cached. */
  files: CacheFiles | null;
  accountId(): Promise<string | null>;
  now(): number;
  /** Resolve storage references to fetchable (signed) URLs. */
  sign(refs: string[]): Promise<Record<string, string | null>>;
}

interface StoredImage {
  ref: string;
  file: string;
  bytes: number;
}

interface IndexEntry {
  scope: MediaCacheScope;
  key: string;
  cachedAt: number;
  lastReadAt: number;
  images: StoredImage[];
}

interface CacheIndex {
  v: 1;
  entries: IndexEntry[];
}

export interface CacheRead<T> {
  payload: T;
  cachedAt: number;
  ageMinutes: number;
}

function hashRef(ref: string): string {
  // FNV-1a 32-bit, twice with different seeds: a short stable file name.
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ ref.length;
  for (let i = 0; i < ref.length; i++) {
    a = Math.imul(a ^ ref.charCodeAt(i), 0x01000193) >>> 0;
    b = Math.imul(b ^ ref.charCodeAt(ref.length - 1 - i), 0x01000193) >>> 0;
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}

import { currentDiscoveryScope, isCurrentDiscoveryScope } from '../discoveryViewerScope.ts'; import { formatAgo, justNow, tr } from '../../i18n/index.ts';

export class MediaCache {
  private transfer = 0;
  private readonly pending = new Set<{
    scope: MediaCacheScope; key: string; accountId: string; refs: Set<string>; cancelled: boolean;
  }>();

  private cancelWrites(accountId: string, scope?: MediaCacheScope, key?: string) {
    for (const write of this.pending) {
      if (write.accountId === accountId && (!scope || (write.scope === scope && write.key === key))) {
        write.cancelled = true;
      }
    }
  }

  private readonly env: CacheEnv;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(env: CacheEnv) {
    this.env = env;
  }

  private indexKey(accountId: string): string {
    return `${KEY_VERSION}:${accountId}:index`;
  }

  private entryKey(accountId: string, scope: MediaCacheScope, key: string): string {
    return `${KEY_VERSION}:${accountId}:${scope}:${key}`;
  }

  private async loadIndex(accountId: string): Promise<CacheIndex> {
    try {
      const raw = await this.env.storage.getItem(this.indexKey(accountId));
      const parsed = raw ? (JSON.parse(raw) as CacheIndex) : null;
      return parsed && parsed.v === 1 && Array.isArray(parsed.entries) ? parsed : { v: 1, entries: [] };
    } catch {
      return { v: 1, entries: [] };
    }
  }

  /** Serialise index read-modify-writes. */
  private locked<R>(fn: () => Promise<R>): Promise<R> {
    const next = this.chain.then(fn);
    this.chain = next.catch(() => {});
    return next;
  }

  private async removeEntry(accountId: string, entry: IndexEntry, keepFiles: ReadonlySet<string>): Promise<void> {
    await this.env.storage.removeItem(this.entryKey(accountId, entry.scope, entry.key)).catch(() => {});
    if (this.env.files) {
      for (const img of entry.images) if (!keepFiles.has(img.file)) await this.env.files.remove(img.file).catch(() => {});
    }
  }

  /** Enforce TTL, per-scope caps and the image budget. Mutates `index`. */
  private async enforce(accountId: string, index: CacheIndex, now: number): Promise<void> {
    const evicted: IndexEntry[] = [];
    let keep = index.entries.filter((e) => {
      const alive = now - e.cachedAt <= SCOPE_POLICY[e.scope].ttlMs;
      if (!alive) evicted.push(e);
      return alive;
    });
    for (const scope of Object.keys(SCOPE_POLICY) as MediaCacheScope[]) {
      const inScope = keep.filter((e) => e.scope === scope).sort((a, b) => b.lastReadAt - a.lastReadAt);
      const over = inScope.slice(SCOPE_POLICY[scope].maxEntries);
      if (over.length) {
        evicted.push(...over);
        keep = keep.filter((e) => !over.includes(e));
      }
    }
    const fileBytes = new Map<string, number>();
    for (const e of keep) for (const img of e.images) fileBytes.set(img.file, img.bytes);
    let total = [...fileBytes.values()].reduce((a, b) => a + b, 0);
    if (total > MAX_IMAGE_BYTES_TOTAL) {
      for (const e of [...keep].sort((a, b) => a.lastReadAt - b.lastReadAt)) {
        if (total <= MAX_IMAGE_BYTES_TOTAL) break;
        evicted.push(e);
        keep = keep.filter((x) => x !== e);
        const stillUsed = new Set(keep.flatMap((x) => x.images.map((i) => i.file)));
        for (const img of e.images) if (!stillUsed.has(img.file)) total -= img.bytes;
      }
    }
    index.entries = keep;
    const stillUsed = new Set(keep.flatMap((e) => e.images.map((i) => i.file)));
    for (const e of evicted) await this.removeEntry(accountId, e, stillUsed);
  }

  /**
   * Store a payload (coordinates scrubbed) and up to MAX_IMAGES_PER_ENTRY of
   * the images it shows. Never throws; a failed write is a cache miss later.
   */
  async put<T>(scope: MediaCacheScope, key: string, payload: T, imageRefs: readonly string[] = []): Promise<void> {
    const now = this.env.now();
    const audience = currentDiscoveryScope();
    const account = this.env.accountId().catch(() => null);
    const refs = new Set([...new Set(imageRefs)].slice(0, MAX_IMAGES_PER_ENTRY));
    const staged: StoredImage[] = [];
    let committed = false;
    const write = { scope, key, accountId: '', refs, cancelled: false };
    try {
      // Register in invocation order, but never keep the index locked during
      // signing or transfer. Revocations must finish even if a download stalls.
      await this.locked(async () => {
        const id = await account;
        if (!id || !key || !isCurrentDiscoveryScope(audience)) return;
        write.accountId = id;
        this.cancelWrites(id, scope, key);
        this.pending.add(write);
      });
      const accountId = write.accountId;
      const current = () => !write.cancelled && isCurrentDiscoveryScope(audience);
      if (!accountId || !current()) return;
      const clean = scrubCoordinates(payload);
      await this.storeImages(accountId, refs, current, staged);
      await this.locked(async () => {
        const index = await this.loadIndex(accountId);
        if (await this.env.accountId() !== accountId || !current()) return;
        const images = staged.filter(image => refs.has(image.ref));
        const replaced = new Map(images.map(image => [image.ref, image]));
        const obsolete = new Set<string>();
        const retained: IndexEntry[] = [];
        for (const entry of index.entries) {
          if (entry.scope === scope && entry.key === key) {
            for (const image of entry.images) obsolete.add(image.file);
            continue;
          }
          // Keep one file per reference when several projections share it.
          entry.images = entry.images.map(image => {
            const replacement = replaced.get(image.ref);
            if (!replacement) return image;
            obsolete.add(image.file);
            return replacement;
          });
          retained.push(entry);
        }
        index.entries = [...retained, { scope, key, cachedAt: now, lastReadAt: now, images }];
        await this.env.storage.setItem(this.entryKey(accountId, scope, key), JSON.stringify({ cachedAt: now, payload: clean }));
        await this.enforce(accountId, index, this.env.now());
        await this.env.storage.setItem(this.indexKey(accountId), JSON.stringify(index));
        committed = true;
        if (this.env.files && obsolete.size) {
          const used = new Set(index.entries.flatMap(e => e.images.map(i => i.file)));
          for (const file of obsolete) if (!used.has(file)) await this.env.files.remove(file).catch(() => {});
        }
      });
    } catch {
      // A failed write is a cache miss.
    } finally {
      this.pending.delete(write);
      if (this.env.files) for (const image of staged) {
        if (!committed || !refs.has(image.ref)) await this.env.files.remove(image.file).catch(() => {});
      }
    }
  }

  private async storeImages(accountId: string, refs: Set<string>, current: () => boolean, staged: StoredImage[]) {
    const files = this.env.files;
    if (!files || !refs.size) return;
    const signed = await this.env.sign([...refs]).catch(() => null);
    if (!signed) return;
    for (const ref of refs) {
      if (!current()) return;
      const url = signed[ref];
      if (!url) continue;
      // A late transfer must never overwrite or remove a newer authorized file.
      const file = `${files.dirFor(accountId)}${hashRef(ref)}-${Date.now()}-${++this.transfer}.img`;
      const bytes = await files.download(url, file).catch(() => null);
      if (bytes != null && bytes > 0) staged.push({ ref, file, bytes });
      else await files.remove(file).catch(() => {});
    }
  }

  /** A cached payload, re-aged, or null (miss, expired, no account). */
  async get<T>(scope: MediaCacheScope, key: string): Promise<CacheRead<T> | null> {
    const audience = currentDiscoveryScope();
    const account = this.env.accountId().catch(() => null);
    return this.locked(async () => {
      const accountId = await account;
      if (!accountId || !key || !isCurrentDiscoveryScope(audience)) return null;
      const index = await this.loadIndex(accountId);
      const entry = index.entries.find(e => e.scope === scope && e.key === key);
      if (!entry) return null;
      const now = this.env.now();
      if (now - entry.cachedAt > SCOPE_POLICY[scope].ttlMs) {
        await this.enforce(accountId, index, now);
        await this.env.storage.setItem(this.indexKey(accountId), JSON.stringify(index));
        return null;
      }
      const raw = await this.env.storage.getItem(this.entryKey(accountId, scope, key));
      if (!raw) return null;
      const stored = JSON.parse(raw) as { cachedAt: number; payload: T };
      if (typeof stored.cachedAt !== 'number' || stored.cachedAt !== entry.cachedAt) return null;
      const ageMinutes = Math.max(0, (now - stored.cachedAt) / 60_000);
      entry.lastReadAt = now;
      await this.env.storage.setItem(this.indexKey(accountId), JSON.stringify(index));
      if (await this.env.accountId() !== accountId || !isCurrentDiscoveryScope(audience)) return null;
      return { payload: decayFreshness(stored.payload, ageMinutes), cachedAt: stored.cachedAt, ageMinutes };
    }).catch(() => null);
  }

  /** Drop one entry (the server said the content is gone, or no longer the viewer's to see). */
  async forget(scope: MediaCacheScope, key: string): Promise<void> {
    const account = this.env.accountId().catch(() => null);
    await this.locked(async () => {
      const accountId = await account;
      if (!accountId) return;
      this.cancelWrites(accountId, scope, key);
      const index = await this.loadIndex(accountId);
      const gone = index.entries.filter((e) => e.scope === scope && e.key === key);
      index.entries = index.entries.filter((e) => !gone.includes(e));
      const stillUsed = new Set(index.entries.flatMap((e) => e.images.map((i) => i.file)));
      for (const e of gone) await this.removeEntry(accountId, e, stillUsed);
      if (gone.length === 0) await this.env.storage.removeItem(this.entryKey(accountId, scope, key)).catch(() => {});
      await this.env.storage.setItem(this.indexKey(accountId), JSON.stringify(index));
    }).catch(() => {});
  }

  /** The local file holding `ref`'s image for the signed-in account, or null. */
  async localFileFor(ref: string): Promise<string | null> {
    const audience = currentDiscoveryScope();
    const account = this.env.accountId().catch(() => null);
    return this.locked(async () => {
      const accountId = await account;
      if (!accountId || !isCurrentDiscoveryScope(audience)) return null;
      const index = await this.loadIndex(accountId);
      if (await this.env.accountId() !== accountId || !isCurrentDiscoveryScope(audience)) return null;
      for (const entry of index.entries) {
        if (this.env.now() - entry.cachedAt > SCOPE_POLICY[entry.scope].ttlMs) continue;
        const image = entry.images.find(i => i.ref === ref);
        if (image) return image.file;
      }
      return null;
    }).catch(() => null);
  }

  /**
   * The server REFUSED to sign `ref` for this viewer: whatever was cached of it
   * goes now, from every entry. A cache must never outlive a revocation it has
   * been told about.
   */
  async forgetRef(ref: string): Promise<void> {
    const account = this.env.accountId().catch(() => null);
    await this.locked(async () => {
      const accountId = await account;
      if (!accountId) return;
      for (const write of this.pending) if (write.accountId === accountId) write.refs.delete(ref);
      const index = await this.loadIndex(accountId);
      let changed = false;
      for (const e of index.entries) {
        const hit = e.images.filter((i) => i.ref === ref);
        if (hit.length === 0) continue;
        changed = true;
        e.images = e.images.filter((i) => i.ref !== ref);
        if (this.env.files) for (const img of hit) await this.env.files.remove(img.file).catch(() => {});
      }
      if (changed) await this.env.storage.setItem(this.indexKey(accountId), JSON.stringify(index));
    }).catch(() => {});
  }

  /** Everything this account cached, gone. */
  async clearAccount(): Promise<void> {
    const account = this.env.accountId().catch(() => null);
    await this.locked(async () => {
      const accountId = await account;
      if (!accountId) return;
      this.cancelWrites(accountId);
      const index = await this.loadIndex(accountId);
      for (const e of index.entries) await this.removeEntry(accountId, e, new Set());
      await this.env.storage.removeItem(this.indexKey(accountId)).catch(() => {});
    }).catch(() => {});
  }

  /**
   * The viewer blocked, muted, unfollowed or unfriended `userId`: drop every
   * entry that shows them, or that cannot say it does not. Entries whose media
   * all name somebody else stay. `accountId` is whose library this is about, so
   * an account switch while the cache is still loading cannot redirect it.
   */
  async forgetPerson(userId: string, forAccount: string | null = null): Promise<void> {
    const account = forAccount ?? this.env.accountId().catch(() => null);
    await this.locked(async () => {
      const accountId = await account;
      if (!accountId || !userId) return;
      const index = await this.loadIndex(accountId);
      const gone: IndexEntry[] = [];
      for (const e of index.entries) {
        const raw = await this.env.storage.getItem(this.entryKey(accountId, e.scope, e.key)).catch(() => null);
        if (UNATTRIBUTED_SCOPES.has(e.scope) || e.images.some((i) => i.ref.includes(userId)) || mayShowPerson(raw, userId)) gone.push(e);
      }
      if (gone.length === 0) return;
      index.entries = index.entries.filter((e) => !gone.includes(e));
      const stillUsed = new Set(index.entries.flatMap((e) => e.images.map((i) => i.file)));
      for (const e of gone) await this.removeEntry(accountId, e, stillUsed);
      await this.env.storage.setItem(this.indexKey(accountId), JSON.stringify(index));
    }).catch(() => {});
  }

  /** What is cached, for a settings screen or a test. */
  async inventory(): Promise<Array<{ scope: MediaCacheScope; key: string; cachedAt: number; images: number }>> {
    const accountId = await this.env.accountId();
    if (!accountId) return [];
    const index = await this.loadIndex(accountId);
    return index.entries.map((e) => ({ scope: e.scope, key: e.key, cachedAt: e.cachedAt, images: e.images.length }));
  }
}

// ── The device cache ──────────────────────────────────────────────────────────

let _cache: MediaCache | null = null;

/** Test seam: replace (or clear with null) the device cache. */
export function _setMediaCache(cache: MediaCache | null): void {
  _cache = cache;
}

let _loadFailure: Error | null = null;

/** Test seam: make the device cache fail to load (as it would where storage is unavailable). */
export function _failMediaCacheLoad(err: Error | null): void {
  _loadFailure = err;
}

export async function getMediaCache(): Promise<MediaCache> {
  if (_loadFailure) throw _loadFailure;
  if (_cache) return _cache;
  const { deviceCacheEnv } = await import('./mediaCacheDevice.ts');
  const env = await deviceCacheEnv();
  // Concurrent first callers must share the same pending writes and lock.
  return _cache ??= new MediaCache(env);
}

/** Gem rows and map covers are served without their author, so no entry here can be cleared of anyone. */
const UNATTRIBUTED_SCOPES: ReadonlySet<MediaCacheScope> = new Set(['hidden_gems', 'map_thumbnails']);

/** Does a stored entry name `userId` anywhere, or hold a media item with no named contributor? */
function mayShowPerson(raw: string | null, userId: string): boolean {
  if (!raw || raw.includes(userId)) return true;
  const unnamed = (v: unknown): boolean => {
    if (Array.isArray(v)) return v.some(unnamed);
    if (!v || typeof v !== 'object') return false;
    const o = v as Record<string, unknown>;
    if ('mediaType' in o && !(o.contributor as { id?: unknown } | null | undefined)?.id) return true;
    return Object.values(o).some(unnamed);
  };
  try { return unnamed(JSON.parse(raw)); } catch { return true; }
}
