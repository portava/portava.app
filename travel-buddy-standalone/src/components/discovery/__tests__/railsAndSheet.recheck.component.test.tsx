/**
 * The strips of Discovery and an open place page: whatever was withdrawn is gone within five seconds, as with the cards of
 * the lists (cardsInView.recheck.component.test.tsx).
 *
 * The strips, the place page, the cards' frames and the re-check are real. The transport stands for the server: it answers
 * the small question (`ids`) and nothing else.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { AppState } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';
import { disposeObservedOwnerSession, seedObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';
import { _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import type { DiscoveryPlace } from '../../../services/discovery.ts';

// NOTE: the native modal becomes a plain view, so that its content is on the page at once.
jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  const { createElement } = jest.requireActual('react');
  const Modal = ({ children, visible }: { children: React.ReactNode; visible: boolean }) => visible ? createElement(actual.View, null, children) : null;
  return new Proxy(actual, { get: (target, name, receiver) => name === 'Modal' ? Modal : Reflect.get(target, name, receiver) });
});

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const mockFirst = uuid(1), mockSecond = uuid(2);
const token = (letter: string) => letter.repeat(22);
/** `gone`: withdrawn ids. `asked`: each small question, as its path and its parameters. */
const mockServer = { gone: new Set<string>(), down: false, lists: 0, asked: [] as { path: string; query: Record<string, string> }[], hold: null as Promise<void> | null,
  /** The event of the first event post, and under which ones the server says that each post may stand. An older server does not say. */
  event: null as string | null, under: undefined as Record<string, (string | null)[]> | undefined, holdList: null as Promise<void> | null };
const mockRows = [mockFirst, mockSecond];
const mockForgotten = jest.fn();

// NOTE: intentionally exhaustive, the server's lists; the real module imports Supabase.
jest.mock('../../../services/discovery', () => ({
  forgetWithdrawnPlaces: (ids: ReadonlySet<string>) => mockForgotten([...ids]),
  getPlaceLiveStatus: async () => null, getWikidataEnrichment: async () => null, recordAlreadyKnown: async () => true,
  getDiscoveryFeed: async () => {
    mockServer.lists++;
    if (mockServer.holdList) await mockServer.holdList;
    return { ok: true, data: { sessionId: 's', posts: mockRows.map((id, at) => ({ id, content: `post ${at + 1}`, linkedEventId: at === 0 ? mockServer.event : null, recommendationId: 'p'.repeat(21) + at })) } };
  },
}));
// NOTE: the server's page of one kind; how it is read has its own tests.
jest.mock('../../../services/discoveryRecommendations.ts', () => ({
  ...jest.requireActual('../../../services/discoveryRecommendations.ts'),
  getOutputKindRecommendations: async (kind: string) => {
    mockServer.lists++;
    return { ok: true, kind, rankedBy: 'pde', items: mockRows.map((id, at) => kind === 'emerging_discoveries'
      ? { place: { id: `db/${id}`, name: `item ${at + 1}` }, trendState: 'emerging', recommendationId: 'r'.repeat(21) + at }
      : { id, title: `item ${at + 1}`, recommendationId: 'r'.repeat(21) + at }) };
  },
}));
// NOTE: the transport. Only the small question and the view receipts get here.
jest.mock('../../../services/ownedApiRequest.ts', () => ({
  fetchOwnedApi: async (url: string) => {
    if (url.startsWith('/api/rank-events/')) return { ok: true, status: 200, json: async () => ({}) };
    const { pathname, searchParams } = new URL(url, 'http://api.test');
    const query = Object.fromEntries(searchParams);
    mockServer.asked.push({ path: pathname, query });
    if (mockServer.down) return { ok: false, status: 503, json: async () => ({}) };
    const still = query.ids!.split(',').filter((id) => !mockServer.gone.has(id));
    if (mockServer.hold) await mockServer.hold;
    return { ok: true, status: 200, json: async () => ({ still, under: mockServer.under }) };
  },
}));
// NOTE: the login observer without the native client.
jest.mock('../../../lib/supabase.ts', () => {
  const listeners = new Set<unknown>();
  return { isSupabaseConfigured: true, supabase: { auth: { listeners, onAuthStateChange(listener: unknown) {
    listeners.add(listener);
    return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
  } } } };
});
// NOTE: a signed-in traveler; the real provider opens a login.
jest.mock('../../../context/SessionContext', () => ({ useSession: () => ({ isAuthed: true, userId: 'viewer', role: 'user' }) }));
// NOTE: the server's switch of the three strips.
jest.mock('../../../context/FeatureFlagsContext', () => ({ useFeatureFlags: () => ({ isEnabled: (key: string) => key === 'discovery_output_kinds_enabled' }) }));
// NOTE: jest has no layout, so every card on the page is in view; the measuring has its own tests.
jest.mock('../../../features/eventMenu/viewport.ts', () => ({
  ...jest.requireActual('../../../features/eventMenu/viewport.ts'),
  measureNativeViewport: (_card: unknown, _hosts: unknown, _w: number, _h: number, told: (visible: boolean) => void) => told(true),
}));
// NOTE: intentionally exhaustive, the reports of taps are not under test.
jest.mock('../../../hooks/useRankOutcome', () => ({ useRankOutcome: () => ({ reportTap: jest.fn(), reportSave: jest.fn() }) }));
// NOTE: intentionally exhaustive, collections imports Supabase.
jest.mock('../../../services/collections', () => ({ checkSaved: async () => ({ saved: false }), toggleSave: async () => true }));
// NOTE: intentional stub, not under test.
jest.mock('../TripWishlistPicker', () => ({ TripWishlistPicker: () => null }));
// NOTE: intentionally exhaustive, the real one reads the native safe area.
jest.mock('../../../hooks/useBottomInset', () => ({ usePlainBottomInset: () => 0 }));
// NOTE: intentionally exhaustive, expo-image is a native module.
jest.mock('../../ui/DisplayMediaImage.tsx', () => ({ DisplayMediaImage: () => null, MediaFallback: () => null }));
// NOTE: intentionally exhaustive, the real one is fed by the location provider.
jest.mock('../../../context/locationContextValue.ts', () => ({ useResolvedLocation: () => ({ coords: null, source: 'none', freshness: 'unavailable', place: null }) }));
// NOTE: a card that shows its one line.
jest.mock('../DiscoveryEventPostCard', () => ({ DiscoveryEventPostCard: ({ post }: { post: { content: string } }) => {
  const { Text } = jest.requireActual('react-native');
  return <Text>{post.content}</Text>;
} }));

import { useCardsInView } from '../../../hooks/useCardRecheck.ts';
import { useGivenPlaceRecheck } from '../../../hooks/useGivenPlaceRecheck.ts';
import { DiscoveryEventPostsRail } from '../DiscoveryEventPostsRail.tsx';
import { DiscoveryOutputKindsRail } from '../DiscoveryOutputKindsRail.tsx';
import { PlaceDetailSheet } from '../PlaceDetailSheet.tsx';

const originalState = AppState.currentState;
let appListeners: ((state: string) => void)[];
const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const app = (state: string) => act(async () => {
  AppState.currentState = state as typeof AppState.currentState;
  for (const tell of [...appListeners]) tell(state);
});
const there = (...names: string[]) => names.filter((name) => screen.queryByText(name) !== null);
const signIn = (id: string) => { seedObservedOwnerSession(id, 'one'); setDiscoveryViewerFromSession(id); };
const signOut = () => { disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); };

beforeEach(() => {
  jest.useFakeTimers();
  Object.assign(mockServer, { gone: new Set(), down: false, lists: 0, asked: [], hold: null, event: null, under: undefined, holdList: null });
  mockForgotten.mockClear();
  appListeners = [];
  AppState.currentState = 'active';
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((type: string, listener: (state: string) => void) => {
    if (type === 'change') appListeners.push(listener);
    return { remove: () => { appListeners = appListeners.filter((other) => other !== listener); } };
  }) as never);
  signIn('viewer');
});
afterEach(() => {
  AppState.currentState = originalState;
  jest.useRealTimers();
  jest.restoreAllMocks();
  disposeObservedOwnerSession();
  _resetDiscoveryViewerScopeForTests();
});

const PLACE = { id: `db/${mockFirst}`, name: 'Rooftop', category: 'food', type: 'bar', tags: [], recommendationId: token('d') } as unknown as DiscoveryPlace;
const closed = jest.fn();
function Sheet({ place = PLACE, ...more }: Partial<React.ComponentProps<typeof PlaceDetailSheet>>) {
  const [open, setOpen] = React.useState(true);
  return <PlaceDetailSheet place={place} city="Da Nang" rankSurface="discovery" visible={open} onClose={() => { closed(); setOpen(false); }} {...more} />;
}
beforeEach(() => closed.mockClear());

const RAIL = '/api/v1/discovery/recommendations/';
const surfaces = {
  'the event posts': { page: () => <DiscoveryEventPostsRail destination="Da Nang" lat={16.0471} lng={108.2068} />, names: ['post 1', 'post 2'],
    path: '/api/discovery/feed', query: { ids: `${mockFirst},${mockSecond}` } },
  'the trails': { page: () => <DiscoveryOutputKindsRail kind="trails" destination="Da Nang" enabled />, names: ['item 1', 'item 2'],
    path: `${RAIL}trails`, query: { ids: `${mockFirst},${mockSecond}` } },
  'the shared moments': { page: () => <DiscoveryOutputKindsRail kind="shared_moments" destination="Da Nang" enabled />, names: ['item 1', 'item 2'],
    path: `${RAIL}shared_moments`, query: { ids: `${mockFirst},${mockSecond}` } },
  'the emerging places': { page: () => <DiscoveryOutputKindsRail kind="emerging_discoveries" destination="Da Nang" enabled />, names: ['item 1', 'item 2'],
    path: `${RAIL}emerging_discoveries`, query: { destination: 'Da Nang', ids: `${mockFirst},${mockSecond}` } },
  'an open place page': { page: () => <Sheet />, names: ['Rooftop'], path: '/api/discovery/community', query: { city: 'Da Nang', ids: mockFirst } },
};

describe.each(Object.entries(surfaces))('%s', (_name, { page, names, path, query }) => {
  const open = async () => { await render(page()); await pass(0); expect(there(...names)).toEqual(names); };

  it('goes within five seconds after it was withdrawn, and nothing else moves', async () => {
    await open();
    const lists = mockServer.lists;
    await pass(3_100); // the first question found everything in place
    expect(there(...names)).toEqual(names);
    mockServer.gone.add(mockFirst);
    await pass(5_000);
    expect(there(...names)).toEqual(names.slice(1));
    expect(mockServer.lists).toBe(lists);
  });

  it('is asked about by its ids, only while the app is in front', async () => {
    await open();
    await pass(3_100);
    expect(mockServer.asked).toEqual([{ path, query }]); // no position leaves the phone for this
    await app('background');
    await pass(30_000);
    expect(mockServer.asked).toHaveLength(1);
  });

  it('stays while the server fails, and is asked about less and less often', async () => {
    await open();
    mockServer.down = true;
    mockServer.gone.add(mockFirst);
    await pass(30_000); // after 3, 9 and 21 seconds
    expect(mockServer.asked).toHaveLength(3);
    expect(there(...names)).toEqual(names);
    mockServer.down = false;
    await pass(24_000);
    expect(there(names[0]!)).toEqual([]);
  });

  it('does not hear an answer that was asked for another account', async () => {
    await open();
    let answer = () => {};
    mockServer.hold = new Promise((done) => { answer = done; });
    mockServer.gone.add(mockFirst);
    await pass(3_100);
    expect(mockServer.asked).toHaveLength(1);
    await act(async () => { signOut(); });
    await act(async () => { answer(); });
    await pass(100);
    expect(there(...names)).toEqual(names);
    await pass(20_000);
    expect(mockServer.asked).toHaveLength(1);
  });

  it('is not asked about for somebody who is signed out', async () => {
    signOut();
    await render(page());
    await pass(20_000);
    expect(mockServer.asked).toEqual([]);
  });
});

it('an event post goes when its card names an event that closed, though the post stands under another one', async () => {
  const [closes, other] = [uuid(7), uuid(8)];
  mockServer.event = closes;
  mockServer.under = { [mockFirst]: [closes, other], [mockSecond]: [null] };
  await render(surfaces['the event posts'].page());
  await pass(3_100);
  expect(there('post 1', 'post 2')).toEqual(['post 1', 'post 2']);
  mockServer.under = { [mockFirst]: [other], [mockSecond]: [null] };
  await pass(5_000);
  expect(there('post 1', 'post 2')).toEqual(['post 2']);
});

it('an event post that was read again under another event stays, though the question went out for the old card', async () => {
  const [closes, other] = [uuid(7), uuid(8)];
  mockServer.event = closes;
  await render(<DiscoveryEventPostsRail destination="Da Nang" />);
  await pass(3_100);
  await app('background');
  await pass(61_000); // long enough for the list to be read again on the return
  let answer = () => {}, list = () => {};
  mockServer.hold = new Promise((done) => { answer = done; });
  mockServer.holdList = new Promise((done) => { list = done; });
  mockServer.event = other;
  mockServer.under = { [mockFirst]: [other], [mockSecond]: [null] };
  const before = mockServer.asked.length;
  await app('active');
  await pass(3_100);
  expect([mockServer.lists, mockServer.asked.length]).toEqual([2, before + 1]); // both on their way
  await act(async () => { list(); });
  await act(async () => { answer(); });
  await pass(100);
  expect(there('post 1', 'post 2')).toEqual(['post 1', 'post 2']);
});

it('a withdrawn place page closes once, leaves memory, and leaves the lists behind it', async () => {
  const dropped = jest.fn();
  function List() { useGivenPlaceRecheck(useCardsInView(), 'Da Nang', [PLACE], (ids) => dropped([...ids])); return null; }
  await render(<><List /><Sheet /></>);
  mockServer.gone.add(mockFirst);
  await pass(5_000);
  expect(closed).toHaveBeenCalledTimes(1);
  expect(dropped).toHaveBeenCalledWith([mockFirst]);
  expect(mockForgotten).toHaveBeenCalledWith([mockFirst]);
});

it.each([
  ['a place of the catalogue, which nobody can withdraw', { place: { ...PLACE, canonicalPlaceId: mockFirst } }],
  ['a place of the map data', { place: { ...PLACE, id: 'node/7' }, saveId: null }],
  ['a place that no list of Discovery served', { place: { ...PLACE, recommendationId: undefined } }],
  ['a place that Compass or a layover plan shows', { rankSurface: null }],
  ['a page that is not open', { visible: false }],
])('asks nothing about %s', async (_what, props) => {
  await render(<Sheet {...props as object} />);
  await pass(20_000);
  expect(mockServer.asked).toEqual([]);
});
