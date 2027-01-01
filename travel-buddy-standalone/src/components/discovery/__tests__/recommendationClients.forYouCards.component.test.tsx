/**
 * For You — an add or a hide applies to the card it was made on.
 *
 *   - a trip add carries the served exposure and serving surface of its card;
 *   - a hidden place stays hidden when the cached page is replaced by the live
 *     one, which rebuilds every row and reissues every exposure;
 *   - a hide the server refused puts exactly that card back;
 *   - a hide never survives into another account.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { _resetDiscoveryViewerScopeForTests, openDiscoveryLease, setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';

const mockRead = jest.fn();
const mockCached = jest.fn();
// NOTE: intentionally exhaustive — the real module imports Supabase.
jest.mock('../../../services/discovery', () => ({
  getDiscoveryPlaces: (...args: unknown[]) => mockRead(...args),
  getCachedDiscoveryPlaces: (...args: unknown[]) => mockCached(...args),
  getSavedPlaceIds: async () => ({ ok: true, ids: [] }),
  getDiscoveryFeed: async () => ({ ok: false, error: 'not under test' }),
}));
// NOTE: intentionally exhaustive — the real module imports Supabase.
jest.mock('../../../services/compass', () => ({
  postCompassFrontloadEvent: jest.fn(async () => undefined), postCompassContext: jest.fn(async () => undefined),
  fetchCompassSettings: jest.fn(async () => ({})), fetchCompassPreferences: jest.fn(async () => ({})), patchCompassPreferences: jest.fn(async () => ({ ok: true })),
}));
jest.mock('../../../services/messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../../../services/messagingOwnerRequest.ts'), captureMessagingOwnerRequest: () => ({ ownerId: 'traveler-a', sessionId: 's', isCurrent: () => true, invalidate() {} }),
}));
// NOTE: intentional stub — the account is a precondition here.
jest.mock('../../../context/SessionContext', () => ({ useSession: () => ({ isAuthed: true, userId: 'traveler-a' }) }));
// NOTE: intentional stub — flags stay at their default, off.
jest.mock('../../../context/FeatureFlagsContext', () => ({
  useFeatureFlags: () => ({ isEnabled: () => false, isLivePlacesEnabled: () => false, loading: false }),
}));
const mockFeed = jest.fn();
// NOTE: intentionally exhaustive — the real hook opens the Compass transport.
jest.mock('../../../hooks/compass/useCompassFeed', () => ({ useCompassFeed: () => mockFeed() }));
// NOTE: intentionally exhaustive — the real hook fetches community posts.
const mockNobody = { gems: [], picks: [], places: [] as object[], loading: false, refused: false };
const mockCommunity = { now: mockNobody };
jest.mock('../../../hooks/useCommunityDiscovery', () => ({
  useCommunityDiscovery: () => mockCommunity.now,
}));
// NOTE: the card and the sheet expose only their add control.
jest.mock('../PlaceCard', () => {
  const R = require('react'); const { Pressable, Text } = require('react-native');
  return { __esModule: true, default: ({ place, onPress, onAddToPlan, share, menu }: any) => R.createElement(R.Fragment, null,
    R.createElement(Text, { onPress }, 'card:' + place.name),
    R.createElement(Pressable, { onPress: onAddToPlan, testID: 'add:' + place.name }), share, menu) };
});
// NOTE: the sheet exposes only its add control.
jest.mock('../PlaceDetailSheet', () => ({
  PlaceDetailSheet: ({ visible, place, onAddToPlan }: any) => visible && place
    ? require('react').createElement(require('react-native').Pressable, { testID: 'sheet-add', onPress: () => onAddToPlan(place) }) : null,
}));
const mockSelect: { current?: (place: object) => void } = {};
// NOTE: the map hands back the pin it was given, as the real one does.
jest.mock('../DiscoveryMapView', () => ({
  DiscoveryMapView: ({ places, onSelectPlace }: any) => (mockSelect.current = onSelectPlace, places).filter((place: any) => place.lat != null).map((place: any, n: number) => require('react').createElement(require('react-native').Pressable,
    { key: place.id, testID: n === 0 ? 'first-pin' : 'pin:' + place.id, accessibilityLabel: 'pin ' + place.name, onPress: () => onSelectPlace(place) })),
}));
const mockMenus = new Map<string, any>();
const mockLeaving: { id?: string; using?: (id: string) => void } = {};
const mockWhy: { props?: any } = {};
// NOTE: the menu is represented by the callbacks its host gives it.
jest.mock('../../compass/CompassFeedbackMenu', () => ({
  // It takes part in the list's focus as the real one does.
  CompassFeedbackMenu: (props: any) => {
    const id = props.recommendationId;
    mockMenus.set(id, props);
    const scope = require('../../interaction/MenuFocusScope.tsx').useMenuFocusScope();
    require('react').useLayoutEffect(() => {
      const leave = scope?.register(id, { opener: { current: `button:${id}` }, isOpen: () => false, cancelReturn() {} });
      return () => { leave?.(); if (mockLeaving.id === id) scope?.leave(id); };
    }, [scope, id]);
    mockLeaving.using = scope?.using;
    return null;
  },
}));
const Null = () => null;
// NOTE: intentional stubs — none of these render recommendation cards under test.
jest.mock('../../DiscoveryShareSheet', () => ({ DiscoveryShareSheet: Null }));
// NOTE: not under test.
jest.mock('../../compass/CompassWhySheet', () => ({ CompassWhySheet: (props: any) => { mockWhy.props = props; return null; } }));
// NOTE: replace only the native focus bridge.
jest.mock('../../../platform/input-assistance/components/a11yFocus.ts', () => ({
  ...jest.requireActual('../../../platform/input-assistance/components/a11yFocus.ts'),
  moveAccessibilityFocusTo: jest.fn(() => true),
}));
// NOTE: not under test.
jest.mock('../../compass/CompassTravelerRow', () => ({ CompassTravelerRow: Null }));
// NOTE: not under test.
jest.mock('../../compass/CompassPicksSection', () => ({ CompassPicksSection: Null }));
// NOTE: not under test.
jest.mock('../../icons/TelegraphSendIcon', () => ({ TelegraphSendIcon: Null }));
// NOTE: not under test.
jest.mock('../PlaceSkeleton', () => ({ PlaceSkeletonList: Null }));
// NOTE: not under test.
jest.mock('../../DiscoveryWall', () => ({ HiddenGemsSection: Null, TravelerPicksSection: Null, prefillSavedPlaceIds: jest.fn() }));

import { ForYouTab } from '../ForYouTab.tsx';
import { _resetHiddenChoices, hideChoice } from '../../../services/hiddenChoices.ts';
import { moveAccessibilityFocusTo } from '../../../platform/input-assistance/components/a11yFocus.ts';

const EVENT_ID = '00000000-0000-4000-8000-00000000000e';
const GEM_ID = '00000000-0000-4000-8000-000000000006';
const exposure = (letter: string) => letter.repeat(22);
const row = (id: string, recommendationId: string) => ({
  id, name: id, recommendationId, category: 'food', type: null, description: null, distanceKm: null, lat: 1, lng: 1, tags: [],
  address: null, website: null, phone: null, openingHours: null, rating: null, isOpenNow: null,
});
const page = (...places: ReturnType<typeof row>[]) => ({ places, total: places.length, destination: 'Cebu', cached: false });
const mount = (props: object = {}) => {
  const onAddToPlan = jest.fn();
  return render(<ForYouTab destination="Cebu" onAddToPlan={onAddToPlan} {...props} />).then(view => ({ view, onAddToPlan }));
};
const tap = async (id: string) => { await fireEvent.press(screen.getByTestId(id)); };

beforeEach(() => {
  jest.clearAllMocks(); mockMenus.clear();
  _resetDiscoveryViewerScopeForTests();
  setDiscoveryViewerFromSession('traveler-a');
  mockCached.mockReturnValue(null);
  mockFeed.mockReturnValue({ data: null, compassEnabled: false, refresh: jest.fn() });
  mockRead.mockResolvedValue({ ok: true, data: page(row('noodles', exposure('N')), row('bakery', exposure('B'))) });
});

it.each(['card', 'sheet', 'map'])('a trip add from the %s carries that card\'s exposure', async from => {
  const { view, onAddToPlan } = await mount(from === 'map' ? { viewMode: 'map' } : {});
  await act(async () => {});
  if (from === 'card') await tap('add:noodles');
  else {
    if (from === 'map') await tap('first-pin');
    else await fireEvent.press(screen.getByText('card:noodles'));
    await tap('sheet-add');
  }
  expect(onAddToPlan).toHaveBeenCalledTimes(1);
  expect(onAddToPlan).toHaveBeenCalledWith(expect.objectContaining({
    id: 'noodles', recommendationId: exposure('N'), rankSurface: 'discovery',
  }));
  await view.unmount();
});

it.each(['card', 'sheet'])('a Compass %s add claims no Discovery exposure, even when the place list has the same id', async from => {
  mockFeed.mockReturnValue({ compassEnabled: true, refresh: jest.fn(), data: { sections: [{ name: 'for_you',
    items: [{ id: 'noodles', type: 'place', category: 'cafe', title: 'Compass noodles', data: {} }] }], safeItems: [] } });
  const { view, onAddToPlan } = await mount();
  await screen.findByText('card:Compass noodles');
  if (from === 'card') await tap('add:Compass noodles');
  else {
    await fireEvent.press(screen.getByText('card:Compass noodles'));
    await tap('sheet-add');
  }
  expect(onAddToPlan.mock.calls[0]![0]).toEqual(expect.objectContaining({ id: 'noodles', rankSurface: null }));
  expect(onAddToPlan.mock.calls[0]![0].recommendationId ?? null).toBeNull();
  await view.unmount();
});

it.each([
  ['event', { id: EVENT_ID, type: 'event' }, '/event/' + EVENT_ID],
  ['hidden gem', { id: 'gem:' + GEM_ID, type: 'hidden_gem', data: { id: GEM_ID } }, '/gems/' + GEM_ID],
  ['place (control)', { id: 'place:' + GEM_ID, type: 'place' }, null],
] as const)('a Compass %s card opens its own page', async (_name, item, route) => {
  const push = jest.spyOn(router, 'push').mockImplementation(() => {});
  mockFeed.mockReturnValue({ compassEnabled: true, refresh: jest.fn(), data: { sections: [{ name: 'for_you',
    items: [{ category: 'food', title: 'Pick', ...item }] }], safeItems: [] } });
  const { view } = await mount();
  await fireEvent.press(await screen.findByText('card:Pick'));
  expect(push.mock.calls).toEqual(route ? [[route]] : []);
  expect(Boolean(screen.queryByTestId('sheet-add'))).toBe(!route);
  push.mockRestore();
  await view.unmount();
});

describe('the places of the list on the map, with Compass picks on the page', () => {
  const pick = { id: 'noodles', type: 'place', category: 'cafe', title: 'Compass noodles', data: {} };
  const picks = (...items: object[]) => ({ compassEnabled: true, refresh: jest.fn(), data: { sections: [{ name: 'for_you', items }], safeItems: [] } });
  const onMap = () => <ForYouTab destination="Cebu" onAddToPlan={jest.fn()} viewMode="map" />; // a new one each time, or React draws nothing
  let reader = 0;
  beforeEach(() => { mockFeed.mockReturnValue(picks(pick)); setDiscoveryViewerFromSession(`map-reader-${++reader}`); }); // what was sent away is kept for each account
  afterEach(() => { mockCommunity.now = mockNobody; });
  const pins = () => screen.queryAllByLabelText(/^pin /).map(pin => pin.props.accessibilityLabel);

  it('opens as what it is: a place of the list with its exposure, a pick of Compass without one', async () => {
    const { view, onAddToPlan } = await mount({ viewMode: 'map' });
    await act(async () => {});
    expect(pins()).toEqual(['pin noodles', 'pin bakery']);
    await fireEvent.press(screen.getByLabelText('pin bakery'));
    await tap('sheet-add');
    expect(onAddToPlan).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'bakery', recommendationId: exposure('B'), rankSurface: 'discovery' }));
    await fireEvent.press(screen.getByLabelText('pin noodles'));
    await tap('sheet-add');
    expect(onAddToPlan).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'noodles', rankSurface: null }));
    await view.unmount();
  });

  it('does not bring back on the map what was hidden in the list', async () => {
    const { view } = await mount();
    await screen.findByText('card:Compass noodles');
    await act(async () => mockMenus.get('noodles').onDismiss());
    await view.rerender(onMap());
    expect(pins()).toEqual(['pin bakery']);
    await view.unmount();
  });

  it.each([['its own row', 'db/' + GEM_ID, {}], ['a row of the map data', 'way/7', { canonicalPlaceId: GEM_ID }]])('nor when Compass names the same place in its own way (%s)', async (_which, id, more) => {
    mockFeed.mockReturnValue(picks({ ...pick, id: 'place:' + GEM_ID }));
    mockRead.mockResolvedValue({ ok: true, data: page({ ...row(id, exposure('N')), ...more }, row('bakery', exposure('B'))) });
    const { view } = await mount();
    await screen.findByText('card:Compass noodles');
    await act(async () => mockMenus.get('place:' + GEM_ID).onDismiss());
    await view.rerender(onMap());
    expect(pins()).toEqual(['pin bakery']);
    await view.unmount();
  });

  it('nor after Compass answered again without it, nor after the tab was left, but for another account', async () => {
    mockFeed.mockReturnValue(picks({ ...pick, id: 'place:' + GEM_ID }));
    mockRead.mockResolvedValue({ ok: true, data: page(row('db/' + GEM_ID, exposure('N')), { ...row('way/7', exposure('W')), canonicalPlaceId: GEM_ID } as never, row('bakery', exposure('B'))) });
    const { view } = await mount();
    await screen.findByText('card:Compass noodles');
    const menu = mockMenus.get('place:' + GEM_ID);
    await act(async () => menu.onDismiss());
    mockFeed.mockReturnValue(picks({ ...pick, id: 'elsewhere' })); // the list of places is not told by Compass
    await view.rerender(onMap());
    expect(pins()).toEqual(['pin bakery']);
    await view.unmount();
    const again = await mount({ viewMode: 'map' });
    await act(async () => {});
    expect(pins()).toEqual(['pin bakery']);
    mockFeed.mockReturnValue({ data: null, compassEnabled: true, refresh: jest.fn() }); // no answer is no offer
    await again.view.rerender(onMap());
    expect(pins()).toEqual(['pin bakery']);
    mockFeed.mockReturnValue(picks({ ...pick, id: 'place:' + GEM_ID })); // Compass offers it again: it was for now only, or never saved
    await again.view.rerender(onMap());
    expect(pins()).toEqual(['pin db/' + GEM_ID, 'pin bakery']);
    mockFeed.mockReturnValue(picks({ ...pick, id: 'elsewhere' }));
    await again.view.unmount();
    menu.onRestore('Could not save it'); // the answer of the server came late: nothing was sent away
    const restored = await mount({ viewMode: 'map' });
    await act(async () => {});
    expect(pins()).toEqual(['pin db/' + GEM_ID, 'pin bakery']);
    await restored.view.unmount();
    menu.onDismiss();
    setDiscoveryViewerFromSession('somebody-else');
    const other = await mount({ viewMode: 'map' });
    await act(async () => {});
    expect(pins()).toEqual(['pin db/' + GEM_ID, 'pin bakery']);
    await other.view.unmount();
  });

  it('draws a place once that travelers gave too, and takes both copies away', async () => {
    mockFeed.mockReturnValue(picks({ ...pick, id: 'place:' + GEM_ID }));
    mockCommunity.now = { ...mockNobody, places: [row('comm/' + GEM_ID, exposure('C')), row('comm/terrace', exposure('T'))] };
    mockRead.mockResolvedValue({ ok: true, data: page(row('db/' + GEM_ID, exposure('N')), row('bakery', exposure('B'))) });
    const { view } = await mount({ viewMode: 'map' });
    await act(async () => {});
    expect(pins()).toEqual(['pin db/' + GEM_ID, 'pin bakery', 'pin comm/terrace']);
    await view.rerender(<ForYouTab destination="Cebu" onAddToPlan={jest.fn()} />);
    await act(async () => mockMenus.get('place:' + GEM_ID).onDismiss());
    await view.rerender(onMap());
    expect(pins()).toEqual(['pin bakery', 'pin comm/terrace']);
    await view.unmount();
  });

  it('nor a place that was hidden before the picks came, or one of a hidden kind', async () => {
    mockFeed.mockReturnValue({ data: null, compassEnabled: false, refresh: jest.fn() });
    mockRead.mockResolvedValue({ ok: true, data: page(row('noodles', exposure('N')), row('bakery', exposure('B')), { ...row('late bar', exposure('L')), category: 'nightlife' }) });
    const { view } = await mount();
    await screen.findByText('card:bakery');
    await act(async () => mockMenus.get('bakery').onDismiss());
    mockFeed.mockReturnValue(picks({ ...pick, id: 'elsewhere' }));
    await view.rerender(onMap());
    expect(pins()).toEqual(['pin noodles', 'pin late bar']);
    await act(async () => { await hideChoice('category', 'nightlife'); });
    expect(pins()).toEqual(['pin noodles']);
    mockFeed.mockReturnValue(picks({ ...pick, category: 'nightlife' })); // Compass says that the noodles are a bar
    await view.rerender(<ForYouTab destination="Cebu" onAddToPlan={jest.fn()} viewMode="map" />);
    expect(pins()).toEqual([]);
    _resetHiddenChoices();
    await view.unmount();
  });

  it('does not open a pick that Compass has replaced since the pin was drawn', async () => {
    const push = jest.spyOn(router, 'push').mockImplementation(() => {});
    mockFeed.mockReturnValue(picks(pick, { ...pick, id: EVENT_ID, type: 'event' }));
    const { view } = await mount({ viewMode: 'map' });
    await act(async () => {});
    const late = mockSelect.current!;
    mockFeed.mockReturnValue(picks({ ...pick, id: 'elsewhere' }));
    await view.rerender(onMap());
    await act(async () => { late({ ...row('noodles', exposure('N')) }); late({ ...row(EVENT_ID, exposure('E')) }); });
    expect(screen.queryByTestId('sheet-add')).toBeNull();
    expect(push).not.toHaveBeenCalled(); // an event has a page of its own
    await act(async () => late({ ...row('bakery', exposure('B')) })); // a place of the list does not depend on the picks
    expect(screen.getByTestId('sheet-add')).toBeTruthy();
    push.mockRestore();
    await view.unmount();
  });
});

describe('hiding a place painted from the cache', () => {
  let answer!: (value: unknown) => void;
  beforeEach(() => {
    mockCached.mockReturnValue(page(row('noodles', exposure('N')), row('bakery', exposure('B'))));
    mockRead.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
  });
  const live = () => act(async () => answer({ ok: true, data: page(row('noodles', exposure('P')), row('bakery', exposure('Q'))) }));

  it('keeps it hidden when the live page lands, and hides nothing else', async () => {
    const { view } = await mount();
    await act(async () => mockMenus.get('noodles').onDismiss());
    expect(screen.queryByText('card:noodles')).toBeNull();
    await live();
    expect(screen.queryByText('card:noodles')).toBeNull();
    expect(screen.getByText('card:bakery')).toBeTruthy();
    await view.unmount();
  });

  it('puts it back when the server refuses the hide after the live page landed', async () => {
    const { view } = await mount();
    const menu = mockMenus.get('noodles');
    await act(async () => menu.onDismiss());
    await live();
    await act(async () => menu.onRestore());
    expect(screen.getByText('card:noodles')).toBeTruthy();
    expect(screen.getByText('card:bakery')).toBeTruthy();
    await view.unmount();
  });

  it('shows why a card came back, on that card only, until it is hidden again', async () => {
    const { view } = await mount();
    await live();
    await act(async () => mockMenus.get('noodles').onDismiss());
    await act(async () => mockMenus.get('noodles').onRestore('Synthetic refusal'));
    expect(screen.getAllByText('Synthetic refusal')).toHaveLength(1);
    await act(async () => mockMenus.get('bakery').onDismiss());
    await act(async () => mockMenus.get('bakery').onAccepted?.());
    expect(screen.getByText('Synthetic refusal')).toBeTruthy();
    await act(async () => mockMenus.get('noodles').onAccepted?.());
    expect(screen.queryByText('Synthetic refusal')).toBeNull();
    expect(mockMenus.get('noodles').sectionName).toBe('for_you');
    await act(async () => mockMenus.get('noodles').onRestore('Synthetic refusal'));
    expect(screen.getByText('Synthetic refusal')).toBeTruthy();
    await act(async () => mockMenus.get('noodles').onDismiss());
    expect(screen.queryByText('Synthetic refusal')).toBeNull();
    await view.unmount();
  });

  it.each(['before', 'after'])('does not show a refusal that arrived %s an account change to the next account', async when => {
    const { view } = await mount();
    const menu = mockMenus.get('noodles');
    await act(async () => menu.onDismiss());
    const refuse = () => act(async () => menu.onRestore('Synthetic refusal'));
    if (when === 'before') { await refuse(); expect(screen.getByText('Synthetic refusal')).toBeTruthy(); }
    mockCached.mockReturnValue(null);
    await act(async () => setDiscoveryViewerFromSession('traveler-b'));
    await live();
    if (when === 'after') await refuse();
    expect(screen.getByText('card:noodles')).toBeTruthy();
    expect(screen.queryByText('Synthetic refusal')).toBeNull();
    await view.unmount();
  });

  it('shows a refusal when only the token could not be refreshed', async () => {
    const observer = Symbol.for('portava.messagingOwnerRequest.observer');
    const registry = globalThis as unknown as Record<symbol, unknown>;
    const before = registry[observer];
    registry[observer] = { active: true, observed: true, revision: 0, identity: { ownerId: 'traveler-a', sessionId: 'login-1' } };
    try {
      const { view } = await mount();
      const menu = mockMenus.get('noodles');
      await act(async () => menu.onDismiss());
      await act(async () => { openDiscoveryLease(null); });
      await live();
      await act(async () => menu.onRestore('Synthetic refusal'));
      expect(screen.getByText('Synthetic refusal')).toBeTruthy();
      await view.unmount();
    } finally { registry[observer] = before; }
  });

  it('does not carry the hide into another account', async () => {
    const { view } = await mount();
    await act(async () => mockMenus.get('noodles').onDismiss());
    mockCached.mockReturnValue(null);
    await act(async () => setDiscoveryViewerFromSession('traveler-b'));
    await live();
    expect(screen.getByText('card:noodles')).toBeTruthy();
    await view.unmount();
  });
});

describe('screen reader focus', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); mockLeaving.id = undefined; });
  const hide = async (id: string) => {
    mockLeaving.id = id;
    mockLeaving.using?.(id);
    await act(async () => mockMenus.get(id).onDismiss());
    await act(async () => { jest.advanceTimersByTime(600); });
  };

  it('moves to the next card after a hide, and to the list label after the last one', async () => {
    const focus = jest.mocked(moveAccessibilityFocusTo);
    const { view } = await mount();
    await act(async () => {});
    await hide('noodles');
    expect(focus.mock.calls).toEqual([['button:bakery']]);
    focus.mockClear();
    await hide('bakery');
    expect(focus).toHaveBeenCalledTimes(1);
    expect((focus.mock.calls[0]![0] as any).props.testID).toBe('for-you-source');
    await view.unmount();
  });

  it('gives the Why sheet the button to return focus to, for one pick after another', async () => {
    mockFeed.mockReturnValue({ compassEnabled: true, refresh: jest.fn(), data: { sections: [{ name: 'for_you', items: ['a', 'b'].map(id => (
      { id, type: 'place', category: 'cafe', title: id, data: {}, recommendationToken: `token-${id}` })) }], safeItems: [] } });
    const { view } = await mount();
    await act(async () => {});
    for (const id of ['token-a', 'token-b']) {
      const opener = { current: null };
      await act(async () => { mockMenus.get(id).onWhyPress(opener); });
      expect(mockWhy.props).toMatchObject({ visible: true, recommendationId: id });
      expect(mockWhy.props.returnFocusRef).toBe(opener);
      await act(async () => { mockWhy.props.onClose(); });
      expect(mockWhy.props.visible).toBe(false);
    }
    await view.unmount();
  });
});
