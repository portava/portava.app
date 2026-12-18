/**
 * Public Memories for one place, from both entry points (the card chip and the
 * detail line) to the place screen, with the real service serialization.
 *
 * - A Memory that only carries the name its place had when it happened has no
 *   place to open: its label is readable and does nothing.
 * - A malformed or unscoped place link makes no feed request at all.
 * - The place screen has a non-blank heading and a way out with or without
 *   history, and drops rows, counts, cursors and late replies when the place,
 *   the visit or the person changes.
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import MemoryDetailScreen from '../[id].tsx';
import PlaceFeedScreen from '../location.tsx';
import { MemoriesStrip } from '../../../src/components/MemoriesStrip.tsx';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession, observedOwnerAccessToken } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';

let mockStack: string[] = [];
let mockParams: Record<string, unknown> = {};
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: {
    push: jest.fn(),
    canGoBack: () => mockStack.length > 1,
    back: jest.fn(() => { if (mockStack.length > 1) mockStack.pop(); }),
    replace: jest.fn((href: string) => { mockStack.splice(-1, 1, href); }),
  },
  useFocusEffect: (cb: () => void) => jest.requireActual('react').useEffect(cb, [cb]),
  useLocalSearchParams: () => mockParams,
}));
// NOTE: intentionally exhaustive — exercise the real observer against a controlled SDK.
jest.mock('../../../src/lib/supabase.ts', () => jest.requireActual('../../../src/services/__tests__/observedAuthStub.ts'));
// NOTE: intentionally exhaustive — current UI viewer is controlled independently of the SDK.
jest.mock('../../../src/context/SessionContext', () => ({ useSession: () => ({ userId: mockUser, loading: false }) }));
jest.mock('../../../src/context/SessionContext.tsx', () => ({ useSession: () => ({ userId: mockUser, loading: false }) }));
jest.mock('../../../src/services/apiToken.ts', () => ({
  ...jest.requireActual('../../../src/services/apiToken.ts'), freshToken: jest.fn(async () => mockToken),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive — isolate detail from native pickers and the optional panels.
jest.mock('../../../src/hooks/useMediaPicker.ts', () => ({ useMediaPicker: () => ({ pickMedia: jest.fn() }) }));
jest.mock('../../../src/features/memories/actions/MemoryActionBar.tsx', () => ({ MemoryActionBar: () => null, isAutoAction: () => false }));
jest.mock('../../../src/features/memories/social/MemorySocialBar.tsx', () => ({ MemorySocialBar: () => null }));
jest.mock('../../../src/features/memories/RememberTogetherPanel.tsx', () => ({ RememberTogetherPanel: () => null }));
// NOTE: intentionally exhaustive — the owner controls have their own test.
jest.mock('../../../src/features/memories/MemoryResurfacingControl.tsx', () => ({ MemoryResurfacingControl: () => null }));
// NOTE: intentionally exhaustive — telemetry has its own test.
jest.mock('../../../src/features/passport/useMemoryViewedTelemetry.ts', () => ({ useMemoryViewedTelemetry: jest.fn() }));

const me = '11111111-1111-4111-8111-111111111111';
const you = '22222222-2222-4222-8222-222222222222';
const CAFE = 'c0000000-0000-4000-8000-00000000000a';
let mockUser = me;
let mockToken = '';
const base = process.env.EXPO_PUBLIC_API_BASE_URL;
const original = global.fetch;
let calls: string[] = [];
let feed: (url: URL) => { ok: boolean; status: number; body: unknown } | Promise<{ ok: boolean; status: number; body: unknown }>;

const mem = (n: number, over: Record<string, unknown> = {}) => ({
  id: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`, ownerId: you, title: `Memory ${n}`, visibility: 'public', state: 'published',
  createdAt: `2026-01-${String(10 - n).padStart(2, '0')}T10:00:00Z`, items: [], tags: [], ...over,
});
const reply = (body: unknown, status = 200) => ({ ok: status < 400, status, body });

beforeEach(() => {
  jest.clearAllMocks();
  mockUser = me; mockStack = ['/wall', '/memory/place']; mockParams = {};
  setDiscoveryViewerFromSession(me);
  seedObservedOwnerSession(me, 'one');
  mockToken = observedOwnerAccessToken(me, 'one');
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  calls = [];
  feed = () => reply({ memories: [], nextCursor: null });
  global.fetch = jest.fn(async (url: string) => {
    calls.push(url);
    const u = new URL(url);
    const r = await feed(u);
    return { ok: r.ok, status: r.status, json: async () => r.body } as Response;
  }) as unknown as typeof fetch;
});
afterEach(async () => {
  await cleanup();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  global.fetch = original;
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = base;
});

const feedCalls = () => calls.filter((u) => u.includes('/api/memories?'));

describe('detail line', () => {
  const openDetail = async (m: Record<string, unknown>) => {
    mockParams = { id: m.id };
    feed = (u) => (u.pathname === `/api/memories/${m.id}` ? reply({ memory: m }) : reply({}, 404));
    await render(<MemoryDetailScreen />);
    return screen.findByTestId('memory-detail-place-line');
  };

  it('a Memory that only carries the name its place had is readable and inert', async () => {
    const line = await openDetail(mem(1, { placeDisplayNameAtOccurrence: 'Cafe A' }));
    expect(line.props.children).toBe('Cafe A');
    await act(async () => { fireEvent.press(line); });
    expect(router.push).not.toHaveBeenCalled();
    expect(feedCalls()).toEqual([]);
  });

  it('a Memory with a city and country opens that place', async () => {
    const line = await openDetail(mem(2, { locationCity: 'Paris', locationCountry: 'FR', placeDisplayNameAtOccurrence: 'Cafe A' }));
    await act(async () => { fireEvent.press(line); });
    expect(router.push).toHaveBeenCalledWith({ pathname: '/memory/location', params: { label: 'Paris, FR', city: 'Paris', country: 'FR' } });
  });

  it('a Memory with only a canonical place and a historical name opens by that identity, labelled with the name', async () => {
    const line = await openDetail(mem(3, { canonicalLocationId: CAFE, placeDisplayNameAtOccurrence: 'Cafe A' }));
    await act(async () => { fireEvent.press(line); });
    expect(router.push).toHaveBeenCalledWith({ pathname: '/memory/location', params: { label: 'Cafe A', canonicalLocationId: CAFE } });
  });

  it('a blank city or country is not a place', async () => {
    const line = await openDetail(mem(4, { locationCity: '  ', locationCountry: '', placeDisplayNameAtOccurrence: 'Cafe A' }));
    await act(async () => { fireEvent.press(line); });
    expect(router.push).not.toHaveBeenCalled();
  });
});

describe('card chip', () => {
  it('opens its place and does not also open the card; a chip with no place does nothing', async () => {
    feed = () => reply({ memories: [
      mem(1, { locationCity: 'Paris', locationCountry: 'FR' }),
      mem(2, { locationCity: '  ', locationCountry: null }),
    ], nextCursor: null });
    await render(<MemoriesStrip />);
    await screen.findByText('Paris, FR');
    await act(async () => { fireEvent.press(screen.getByText('Paris, FR'), { stopPropagation: jest.fn() }); });
    expect(router.push).toHaveBeenCalledTimes(1);
    expect(router.push).toHaveBeenCalledWith({ pathname: '/memory/location', params: { label: 'Paris, FR', city: 'Paris', country: 'FR' } });
    expect((router.push as jest.Mock).mock.calls[0][0]).not.toBe('/memory/00000000-0000-4000-8000-000000000001');
  });
});

describe('place screen', () => {
  const open = (params: Record<string, unknown>) => { mockParams = params; return render(<PlaceFeedScreen />); };

  it.each([
    ['no parameters', {}],
    ['only a label', { label: 'Cafe A' }],
    ['blank city', { city: '', label: 'x' }],
    ['whitespace city', { city: '   ' }],
    ['not a uuid', { canonicalLocationId: 'nope' }],
    ['repeated parameter', { city: ['Paris', 'Rome'] }],
  ])('%s: no feed request, a readable heading and a way out', async (_n, params) => {
    await open(params);
    expect(await screen.findByTestId('memory-location-unscoped')).toBeTruthy();
    expect(feedCalls()).toEqual([]);
    const heading = screen.getByTestId('memory-location-heading');
    expect(String(heading.props.children).trim()).not.toBe('');
    expect(heading.props.accessibilityRole).toBe('header');
    await act(async () => { fireEvent.press(screen.getByTestId('memory-location-back')); });
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('with no history the exit goes home', async () => {
    mockStack = ['/memory/location'];
    await open({});
    await act(async () => { fireEvent.press(await screen.findByTestId('memory-location-back')); });
    expect(router.back).not.toHaveBeenCalled();
    expect(router.replace).toHaveBeenCalledWith('/(tabs)/');
  });

  it('asks for the place as the app serializes it, shows its rows and pages with the server cursor', async () => {
    feed = (u) => u.searchParams.get('cursor')
      ? reply({ memories: [mem(3), mem(2)], nextCursor: null })
      : reply({ memories: [mem(1), mem(2)], nextCursor: '2026-01-08T10:00:00+00:00|00000000-0000-4000-8000-000000000002' });
    await open({ label: 'Paris, FR', city: 'Paris', country: 'FR' });
    expect(await screen.findByText('Memory 1')).toBeTruthy();
    expect(screen.getByTestId('memory-location-heading').props.children).toBe('Paris, FR');
    const first = new URL(feedCalls()[0]);
    expect(first.searchParams.get('city')).toBe('Paris');
    expect(first.searchParams.get('country')).toBe('FR');
    expect(first.searchParams.get('canonicalLocationId')).toBeNull();
    expect(first.searchParams.get('limit')).toBe('20');
    expect(screen.getByText('2+ memories')).toBeTruthy();
  });

  it('a canonical place is requested by identity with its country', async () => {
    await open({ canonicalLocationId: CAFE.toUpperCase(), country: 'FR', label: 'Cafe A' });
    await screen.findByText('No memories here yet');
    const u = new URL(feedCalls()[0]);
    expect(u.searchParams.get('canonicalLocationId')).toBe(CAFE);
    expect(u.searchParams.get('city')).toBeNull();
    expect(u.searchParams.get('country')).toBe('FR');
  });

  it('a different place starts from nothing and a late reply for the old place is dropped', async () => {
    let releaseParis: (r: ReturnType<typeof reply>) => void = () => {};
    feed = (u) => u.searchParams.get('city') === 'Paris'
      ? new Promise((res) => { releaseParis = res; })
      : reply({ memories: [mem(9, { title: 'Rome memory' })], nextCursor: 'rome-cursor' });
    const view = await open({ city: 'Paris', country: 'FR' });
    mockParams = { city: 'Rome', country: 'IT' };
    await act(async () => { view.rerender(<PlaceFeedScreen />); });
    expect(await screen.findByText('Rome memory')).toBeTruthy();
    await act(async () => { releaseParis(reply({ memories: [mem(1, { title: 'Paris memory' })], nextCursor: null })); });
    expect(screen.queryByText('Paris memory')).toBeNull();
    expect(screen.getByText('1+ memories')).toBeTruthy();
  });

  it('a page that is no longer allowed retires what was shown, and its cursor', async () => {
    feed = (u) => (u.searchParams.get('cursor') ? reply({}, 403) : reply({ memories: [mem(1)], nextCursor: '2026-01-09T10:00:00Z|00000000-0000-4000-8000-000000000001' }));
    await open({ city: 'Paris' });
    expect(await screen.findByText('Memory 1')).toBeTruthy();
    await act(async () => { fireEvent(screen.getByTestId('memory-location-list'), 'endReached'); });
    expect(await screen.findByTestId('memory-location-retry')).toBeTruthy();
    expect(screen.queryByText('Memory 1')).toBeNull();
    expect(screen.queryByText(/memories?$/)).toBeNull();
  });

  it('another signed-in person never sees the previous person’s rows', async () => {
    feed = () => reply({ memories: [mem(1)], nextCursor: null });
    const view = await open({ city: 'Paris' });
    expect(await screen.findByText('Memory 1')).toBeTruthy();
    feed = () => new Promise(() => {});
    await act(async () => {
      mockUser = you;
      setDiscoveryViewerFromSession(you);
      seedObservedOwnerSession(you, 'two');
      mockToken = observedOwnerAccessToken(you, 'two');
      await view.rerender(<PlaceFeedScreen />);
    });
    expect(screen.queryByText('Memory 1')).toBeNull();
  });

  it('leaving the screen drops a reply that arrives afterwards', async () => {
    let release: (r: ReturnType<typeof reply>) => void = () => {};
    feed = () => new Promise((res) => { release = res; });
    const view = await open({ city: 'Paris' });
    await waitFor(() => expect(feedCalls().length).toBe(1));
    view.unmount();
    await act(async () => { release(reply({ memories: [mem(1)], nextCursor: null })); });
    expect(screen.queryByText('Memory 1')).toBeNull();
  });
});
