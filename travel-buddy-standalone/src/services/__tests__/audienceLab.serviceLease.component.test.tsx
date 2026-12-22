/**
 * Discovery audience lab — the real Discovery page service and the real outcome
 * hook at the transport boundary. Establishes the service contract the For You
 * suite relies on (M7) and what the client sends for an unstamped map marker
 * (M9) and a retried dismissal (M10). Network and token are controlled with
 * explicit barriers; synthetic unsigned JWT-shaped tokens.
 */
import { act, renderHook } from '@testing-library/react-native';
import { getCommunityPlaces, getDiscoveryCategoryCountsBatch, getSavedPlaceIds, saveCommunityPlace, getDiscoveryPlaces, _setDiscoveryTokenSourceForTests, _resetDiscoveryClientCache } from '../discovery.ts';
import { currentDiscoveryScope, _resetDiscoveryViewerScopeForTests, invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../discoveryViewerScope.ts';
import { useRankOutcome } from '../../hooks/useRankOutcome.ts';
import { disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerAccessToken, observedOwnerSession, seedObservedOwnerSession } from './observedOwnerSessionFixture.ts';

// NOTE: Deliver local sign-ins to the actual owner observer without starting the native SDK.
jest.mock('../../lib/supabase.ts', () => {
  const listeners = new Set<unknown>();
  return { isSupabaseConfigured: true, authedClient: null, supabase: { auth: { listeners,
    onAuthStateChange(listener: unknown) {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
  } } };
});
// NOTE: The outcome hook's token comes from the shared helper; the current login's token is returned.
let mockLogin: [string, string] = ['traveler-a', 'a1'];
jest.mock('../apiToken.ts', () => ({ freshToken: async () => mockCurrentLoginToken() }));
function mockCurrentLoginToken() { return observedOwnerAccessToken(mockLogin[0], mockLogin[1]); }

const realFetch = global.fetch;
const realBase = process.env.EXPO_PUBLIC_API_BASE_URL;
type Call = { url: string; body: Record<string, string> | null; resolve: (r: Response) => void };
let calls: Call[];

beforeEach(() => {
  calls = [];
  _resetDiscoveryViewerScopeForTests(); _resetDiscoveryClientCache();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.lab.test';
  global.fetch = jest.fn((url: string, init?: RequestInit) => new Promise<Response>(resolve => {
    calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null, resolve });
  })) as unknown as typeof fetch;
  mockLogin = ['traveler-a', 'a1'];
  seedObservedOwnerSession('traveler-a', 'a1');
  setDiscoveryViewerFromSession('traveler-a');
  _setDiscoveryTokenSourceForTests(async () => observedOwnerAccessToken(mockLogin[0], mockLogin[1]));
});
afterEach(() => {
  for (const c of calls) c.resolve(new Response('{}', { status: 503 }));
  global.fetch = realFetch;
  _setDiscoveryTokenSourceForTests(null);
  disposeObservedOwnerSession();
  if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
});

const pageBody = JSON.stringify({ places: [{ id: 'P_block', name: 'P_block', category: 'food', recommendationId: 'b'.repeat(22) }] });
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

describe('M7b the real For You page service across a scope move', () => {
  it('a same-viewer scope move while the page is in flight still returns the pre-move page (uncached)', async () => {
    const pending = getDiscoveryPlaces('Lab City', 'for_you', { radiusKm: 25, openNow: false, minRating: null, sortBy: null }, 1);
    await flush();
    expect(calls).toHaveLength(1);
    invalidateDiscoveryCaches();
    calls[0]!.resolve(new Response(pageBody, { status: 200 }));
    const result = await pending;
    expect(result.ok).toBe(true);
    expect(result.ok && result.data.places.map(p => p.id)).toEqual(['P_block']);
  });
  it('control: a viewer change while the page is in flight withholds it', async () => {
    const pending = getDiscoveryPlaces('Lab City', 'for_you', { radiusKm: 25, openNow: false, minRating: null, sortBy: null }, 1);
    await flush();
    setDiscoveryViewerFromSession('traveler-b');
    calls[0]!.resolve(new Response(pageBody, { status: 200 }));
    expect((await pending).ok).toBe(false);
  });
});

describe('M9/M10 what the client sends for unstamped and retried outcomes', () => {
  it('M9 an unstamped map marker save is sent keyless on the discovery surface', async () => {
    const { result } = await renderHook(() => useRankOutcome({ surface: 'discovery' }));
    await act(async () => { result.current.reportSave('P_key', undefined); await flush(); });
    expect(calls.map(c => [c.url, c.body && { ...c.body, client_event_id: 'k' }])).toEqual([
      ['http://api.lab.test/api/rank-events/outcome', { item_id: 'P_key', surface: 'discovery', outcome: 'save', client_event_id: 'k' }],
    ]);
  });
  it('M10 a retried dismissal keeps its key for the same login; a new login sends nothing from the old screen', async () => {
    const { result } = await renderHook(() => useRankOutcome({ surface: 'discovery' }));
    let first!: Promise<boolean>;
    await act(async () => { first = result.current.reportDismiss('Q_ctrl', 'q'.repeat(22)); await flush(); });
    calls[0]!.resolve(new Response('{}', { status: 503 }));
    expect(await first).toBe(false);
    let retry!: Promise<boolean>;
    await act(async () => { retry = result.current.reportDismiss('Q_ctrl', 'q'.repeat(22)); await flush(); });
    expect(calls[1]!.body!['client_event_id']).toBe(calls[0]!.body!['client_event_id']);
    calls[1]!.resolve(new Response('{"ok":true,"duplicate":true}', { status: 200 }));
    expect(await retry).toBe(true);
    const stale = result.current.reportDismiss;
    mockLogin = ['traveler-b', 'b1'];
    emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('traveler-b', 'b1'));
    setDiscoveryViewerFromSession('traveler-b');
    let late!: Promise<boolean>;
    await act(async () => { late = stale('Q_ctrl', 'q'.repeat(22)); await flush(); });
    expect(await late).toBe(false);
    expect(calls).toHaveLength(2);
  });
});

describe('community bookmarks belong to the traveler who requested them', () => {
  it('does not read or save using a token acquired for another traveler', async () => {
    let release!: (token: string) => void;
    const pending = new Promise<string>(resolve => { release = resolve; });
    _setDiscoveryTokenSourceForTests(() => pending);
    const write = saveCommunityPlace('shared');
    const read = getSavedPlaceIds();
    setDiscoveryViewerFromSession('traveler-b');
    release(observedOwnerAccessToken('traveler-b', 'b1'));
    await flush();
    expect(calls).toHaveLength(0);
    expect((await write).ok).toBe(false);
    expect((await read).ok).toBe(false);
  });

  it('withholds a previous login’s successful responses after a sign-out and return', async () => {
    const write = saveCommunityPlace('shared');
    const read = getSavedPlaceIds();
    await flush();
    expect(calls).toHaveLength(2);
    setDiscoveryViewerFromSession(null);
    setDiscoveryViewerFromSession('traveler-a');
    for (const call of calls) {
      call.resolve(new Response(JSON.stringify({ ok: true, ids: ['shared'], placeId: 'shared' }), { status: 200 }));
    }
    expect((await write).ok).toBe(false);
    expect((await read).ok).toBe(false);
  });
});

it('a delayed initial page token cannot revert a later sign-in', async () => {
  let release!: (token: string) => void;
  _setDiscoveryTokenSourceForTests(() => new Promise<string>(resolve => { release = resolve; }));
  const page = getDiscoveryPlaces('Lab City', 'for_you', { radiusKm: 25, openNow: false, minRating: null, sortBy: null }, 1);
  setDiscoveryViewerFromSession('traveler-b');
  release(observedOwnerAccessToken('traveler-a', 'a1'));
  await flush();
  expect(currentDiscoveryScope().viewer).toBe('u:traveler-b');
  expect(calls).toHaveLength(0);
  expect((await page).ok).toBe(false);
});

it.each(['community', 'counts'])('a delayed %s token cannot restore the old viewer', async lane => {
  let release!: (token: string) => void;
  _setDiscoveryTokenSourceForTests(() => new Promise<string>(resolve => { release = resolve; }));
  const pending = lane === 'community' ? getCommunityPlaces('Lab City') : getDiscoveryCategoryCountsBatch('Lab City');
  setDiscoveryViewerFromSession('traveler-b');
  release(observedOwnerAccessToken('traveler-a', 'a1'));
  await flush();
  expect(currentDiscoveryScope().viewer).toBe('u:traveler-b');
  expect(calls).toHaveLength(0);
  await pending;
});

it('drops category counts received after an audience change', async () => {
  const pending = getDiscoveryCategoryCountsBatch('Lab City');
  await flush();
  expect(calls).toHaveLength(1);
  invalidateDiscoveryCaches();
  calls[0]!.resolve(new Response('{"counts":{"food":22}}', { status: 200 }));
  expect((await pending).counts).toEqual({});
});
