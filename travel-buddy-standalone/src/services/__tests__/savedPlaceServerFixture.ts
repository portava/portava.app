/**
 * savedPlaceServerFixture — the routes that hold a person's saved places, answering as the api-server does, for suites
 * that run the real services against `fetch`.
 *
 *   /api/saves, /api/users/me/saves   collections take a uuid; every other id is refused with a 400
 *   /api/wishlist                     place lists take any id, one row for each list
 *   /api/users/me/saved-places        both together, under one key for each place
 *
 * The suite stubs the auth SDK (see observedOwnerSessionFixture) and `freshToken` itself.
 */
import { jest } from '@jest/globals';
import { freshToken } from '../apiToken.ts';
import { _setTestToken } from '../discoveryBookmarks.ts';
import { setDiscoveryViewerFromSession } from '../discoveryViewerScope.ts';
import type { SavedPlaceSummary } from '../savedPlaces.ts';
import { emitObservedAuthEvent, observedOwnerAccessToken, seedObservedOwnerSession } from './observedOwnerSessionFixture.ts';

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const MAP_PLACE = /^(?:node|way|relation)\/(\d+)$/;
export const COLLECTION = 'cccccccc-0000-4000-8000-000000000001';

interface Row { owner: string; id: string; listId: string; name: string }

export function savedPlaceServer() {
  let lists: Row[] = [];
  let items: Omit<Row, 'listId'>[] = [];
  const communitySaves: typeof items = [];
  let heldBack: RegExp | null = null;
  let waiting: Array<{ request: string; go: () => void }> = [];

  function library(owner: string): SavedPlaceSummary[] {
    const places = new Map<string, SavedPlaceSummary>();
    const add = (id: string, name: string, more: Partial<SavedPlaceSummary>) => {
      // A map place in a list also gets a community entry with a uuid of its own.
      const map = MAP_PLACE.exec(id);
      const own = map ? `99999999-0000-4000-8000-${map[1]!.padStart(12, '0')}` : id.replace(/^(?:db\/|place:)/, '');
      const key = server.registry[own] ?? own;
      const place = places.get(key) ?? { key, placeId: id, collectionEntityId: UUID.test(key) ? key : null, title: name, city: null, country: null,
        latitude: 10, longitude: 120, savedAt: '2026-01-01T00:00:00.000Z', sources: [], listIds: [], collectionIds: [], pending: false };
      for (const field of ['sources', 'listIds', 'collectionIds'] as const) {
        Object.assign(place, { [field]: [...new Set([...place[field], ...more[field] ?? []])] });
      }
      places.set(key, place);
    };
    for (const row of lists) if (row.owner === owner) add(row.id, row.name, { sources: MAP_PLACE.test(row.id) ? ['wishlist', 'community'] : ['wishlist'], listIds: [row.listId] });
    for (const save of communitySaves) if (save.owner === owner) add(save.id, save.name, { sources: ['community'] });
    for (const item of items) if (item.owner === owner) add(item.id, item.name, { sources: ['collections'], collectionIds: [COLLECTION] });
    return [...places.values()];
  }

  function answer(owner: string, method: string, url: URL, body: Record<string, any>): [status: number, body: unknown] {
    const path = decodeURIComponent(url.pathname);
    if (path === '/api/saves' || path === '/api/users/me/saves') {
      const id = String(body.entity_id ?? url.searchParams.get('entity_id'));
      if (!UUID.test(id)) return [400, { error: 'invalid_payload', message: 'entity_id must be a valid UUID' }];
      const mine = (item: { owner: string; id: string }) => item.owner === owner && item.id === id;
      if (method === 'GET') return [200, { saved: items.some(mine), collectionIds: items.some(mine) ? [COLLECTION] : [] }];
      items = items.filter(item => !mine(item));
      if (method === 'POST') items.push({ owner, id, name: id });
      return [200, { saved: method === 'POST' }];
    }
    if (path === '/api/users/me/collections') return [200, { collections: [{ id: COLLECTION, name: 'Favorites', coverUrl: null, position: 0, isDefault: true, itemCount: 1, createdAt: '', updatedAt: '' }] }];
    if (path === '/api/users/me/saved-places') return [200, { state: 'ready', unavailableSources: [], places: library(owner) }];
    const list = url.searchParams.get('list');
    if (method === 'GET') return [200, { places: lists.filter(row => row.owner === owner && (!list || row.listId === list)).map(({ id, listId, name }) => ({ id, listId, name, savedAt: 1 })) }];
    const id = method === 'POST' ? String(body.placeId) : path.slice('/api/wishlist/'.length), listId = body.listId ?? list;
    lists = lists.filter(row => row.owner !== owner || row.id !== id || row.listId !== listId);
    if (method === 'POST') lists.push({ owner, id, listId, name: body.placeData.name });
    return [method === 'POST' ? 201 : 200, { ok: true }];
  }

  const server = {
    /** Every request that went out, such as `POST /api/wishlist node/1`. */
    requests: [] as string[],
    /** The phone has no connection, or none for these requests. */
    offline: false as boolean | RegExp,
    /** Community uuid → the uuid of the place's entry in the registry, for a place that has one. The library names that one. */
    registry: {} as Record<string, string>,
    inList: (owner: string, listId = 'global') => lists.filter(row => row.owner === owner && row.listId === listId).map(row => row.id),
    inCollections: (owner: string) => items.filter(item => item.owner === owner).map(item => item.id),
    putInList: (owner: string, id: string, name: string, listId = 'global') => { lists.push({ owner, id, listId, name }); },
    putInCollection: (owner: string, id: string, name: string) => { items.push({ owner, id, name }); },
    /** What "Save" on the Discovery wall writes. No route takes it back. */
    putInCommunitySaves: (owner: string, id: string, name: string) => { communitySaves.push({ owner, id, name }); },
    /** The server carries these requests out at once; their answers arrive with `releaseAnswers`. */
    holdAnswersTo: (requests: RegExp) => { heldBack = requests; },
    releaseAnswers: (to: RegExp = /./) => {
      const now = waiting.filter(({ request }) => to.test(request));
      waiting = waiting.filter(held => !now.includes(held));
      if (!waiting.length) heldBack = null;
      for (const { go } of now) go();
    },
    fetch: async (input: unknown, init: RequestInit = {}) => {
      const url = new URL(String(input)), method = init.method ?? 'GET', body = init.body ? JSON.parse(String(init.body)) : {};
      const request = `${method} ${decodeURIComponent(url.pathname)}${url.search} ${body.placeId ?? body.entity_id ?? ''}`.trim();
      server.requests.push(request);
      if (server.offline === true || (server.offline && server.offline.test(request))) throw new TypeError('Network request failed');
      const token = (init.headers as Record<string, string>).Authorization!.split('.')[1]!;
      const [status, reply] = answer(JSON.parse(atob(token)).sub, method, url, body);
      if (heldBack?.test(request)) await new Promise<void>(go => { waiting.push({ request, go }); });
      return { ok: status < 300, status, json: async () => reply } as Response;
    },
  };
  return server;
}

/** discoveryBookmarks imports its token helper only when it needs it, which jest cannot do: it gets the token by its test seam. */
function setToken(token: string | null): void {
  jest.mocked(freshToken).mockResolvedValue(token);
  _setTestToken(token);
}

export function signIn(owner: string): void {
  const session = `session-of-${owner}`;
  setToken(observedOwnerAccessToken(owner, session));
  setDiscoveryViewerFromSession(owner);
  seedObservedOwnerSession(owner, session);
}

export function signOut(): void {
  setToken(null);
  setDiscoveryViewerFromSession(null);
  emitObservedAuthEvent('SIGNED_OUT', null);
}
