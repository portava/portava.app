/**
 * CompassPicksSection — every pick's button does what it says.
 *
 * Before: an event's button said Join, a traveler's Follow, a place's Save and
 * a buddy's Connect, and every one of them only opened a page (a buddy's and a
 * trip's opened the Compass tab). Nothing was joined, followed, saved or
 * connected.
 *
 * Now:
 *  - a place's Save saves the place through the service Discovery's place card
 *    uses, shows Saved only after the server acknowledged it, and a second
 *    press removes it; it never opens anything;
 *  - every other pick's button names where it opens (View event, View profile,
 *    View, Open Discovery, Open Compass) and opens exactly that, the same place
 *    as the card and its title;
 *  - a buddy opens their profile, not the Compass tab;
 *  - joining an event stays on the event, where its rules are applied; no pick
 *    button RSVPs, follows or books.
 *
 * Same local harness as the visibility and actions suites: a retained, signed
 * page from a mocked feed, a local sign-in, fetchOwnedApi as the only way out,
 * and the saves service observed with controlled receipts. Synthetic data only.
 */
import React from 'react';
import { AccessibilityInfo, AppState, StyleSheet } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { expectSeparateAction } from '../../../__fixtures__/accessibilityGroup.ts';
import { CompassPicksSection } from '../CompassPicksSection.tsx';
import { useCompassFeed } from '../../../hooks/compass/useCompassFeed.ts';
import { fetchOwnedApi } from '../../../services/ownedApiRequest.ts';
import { checkSavedPlaces, checkSaved, saveItem, unsaveItem } from '../../../services/collections.ts';
import { captureMessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts';
import { _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';
import { _resetReportedOutcomes, postCompassAnalyticsEvent } from '../../../services/compass.ts';

// NOTE: Observe navigation without the device stack.
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
// NOTE: Drive a retained, signed page without the network.
jest.mock('../../../hooks/compass/useCompassFeed.ts', () => ({ useCompassFeed: jest.fn() }));
// NOTE: Exercise the real service response handling with controlled receipts.
jest.mock('../../../services/ownedApiRequest.ts', () => ({ fetchOwnedApi: jest.fn() }));
// NOTE: Observe the saves service Discovery's place card uses, with controlled receipts.
jest.mock('../../../services/collections.ts', () => ({ checkSavedPlaces: jest.fn(), checkSaved: jest.fn(), saveItem: jest.fn(), unsaveItem: jest.fn() }));
jest.mock('../../../services/compass.ts', () => ({
  ...jest.requireActual('../../../services/compass.ts'), postCompassAnalyticsEvent: jest.fn(),
}));
// NOTE: Supply local sign-in changes to the real session observer.
jest.mock('../../../lib/supabase.ts', () => {
  const listeners = new Set<unknown>();
  return { isSupabaseConfigured: true, supabase: { auth: { listeners, onAuthStateChange(listener: unknown) {
    listeners.add(listener);
    return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
  } } } };
});

const post = jest.mocked(fetchOwnedApi);
const analytics = jest.mocked(postCompassAnalyticsEvent);
const push = jest.mocked(router.push);
const read = jest.mocked(checkSaved);
const batch = jest.mocked(checkSavedPlaces);
const save = jest.mocked(saveItem);
const remove = jest.mocked(unsaveItem);
const initialObserver = globalThis.IntersectionObserver;
const initialState = AppState.currentState;
const base = process.env.EXPO_PUBLIC_API_BASE_URL;
const ok = { ok: true, status: 204, json: async () => ({}) };

const PLACE_ID = '11111111-2222-4333-8444-555555555555';
const BUDDY_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const PLACE = { id: `place:${PLACE_ID}`, type: 'place', title: 'Harbour Lookout', category: 'viewpoint',
  recommendationToken: 'p'.repeat(36), data: { id: PLACE_ID, name: 'Harbour Lookout', neighborhood: 'Old Quarter' } };
const EVENT = { id: 'synthetic-event-a', type: 'event', title: 'Night market', category: 'food', recommendationToken: 'a'.repeat(36) };
const GEM = { id: 'gem:synthetic-cafe', type: 'hidden_gem', title: 'Cafe', category: 'food',
  recommendationToken: 'b'.repeat(36), data: { id: 'synthetic-cafe' } };
const TRAVELER = { id: 'synthetic-user-t', type: 'traveler', title: 'Tam', category: 'traveler',
  recommendationToken: 'c'.repeat(36), data: { userId: 'synthetic-user-t', username: 'tam_walks' } };
const PRIVATE_TRAVELER = { id: 'synthetic-user-q', type: 'traveler', title: null, category: 'traveler',
  recommendationToken: 'd'.repeat(36), data: { userId: 'synthetic-user-q', username: null, isPrivate: true } };
const BUDDY = { id: BUDDY_ID, type: 'buddy', category: 'buddy', recommendationToken: 'e'.repeat(36) };
const POST = { id: 'synthetic-post-p', type: 'post', title: 'Rooftop view', category: 'post', recommendationToken: 'f'.repeat(36) };
const TRIP = { id: 'synthetic-trip-r', type: 'trip', title: 'Coast week', category: 'trip', recommendationToken: 'g'.repeat(36) };

function login(session: string) {
  seedObservedOwnerSession('alice', session);
  setDiscoveryViewerFromSession('alice');
}
function page(items: Array<Record<string, unknown>>) {
  jest.mocked(useCompassFeed).mockReturnValue({
    owner: captureMessagingOwnerRequest(), compassEnabled: true, loading: false, refreshing: false,
    fallback: false, error: null, refresh: jest.fn(), refreshIfStale: jest.fn(),
    data: { sections: [{ name: 'compass_picks', total: items.length, items }], nextCursor: null, fallback: false },
  } as never);
}
const button = (name: string) => screen.getByRole('button', { name });
const posted = () => post.mock.calls.map((c) => c[0]);
/** The nearest host that handles a touch, walking up from an element. */
function touchTarget(el: ReturnType<typeof screen.getByText>) {
  let node: typeof el | null = el;
  while (node && !node.props.onClick && !node.props.onResponderRelease) node = node.parent;
  if (!node) throw new Error('no touch target');
  return node;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
function expectNoFollowRsvpOrBooking() {
  for (const path of posted()) expect(path).not.toMatch(/follow|rsvp|join|book|request|saves/i);
}

beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  AppState.currentState = 'active';
  post.mockReset().mockResolvedValue(ok as never);
  batch.mockReset().mockResolvedValue(new Set());
  read.mockReset().mockResolvedValue({ ok: true, saved: false, collectionIds: [] });
  save.mockReset().mockResolvedValue(true);
  remove.mockReset().mockResolvedValue(true);
  analytics.mockClear();
  push.mockClear();
  _resetReportedOutcomes();
  globalThis.IntersectionObserver = class {
    observe() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
  login('a1');
});
afterEach(() => {
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = base;
  globalThis.IntersectionObserver = initialObserver;
  AppState.currentState = initialState;
  disposeObservedOwnerSession();
  _resetDiscoveryViewerScopeForTests();
  jest.restoreAllMocks();
});

it.each(['accepted','refused','new serving'])('links only a confirmed visible place save to its original recommendation (%s)', async result => {
  let visible!: () => void;
  globalThis.IntersectionObserver = class {
    constructor(private notify: (entries: Partial<IntersectionObserverEntry>[]) => void) {}
    observe(target: Element) {
      visible = () => this.notify([{target, isIntersecting: true, intersectionRatio: 0.8,
        intersectionRect: {width: 20, height: 10} as DOMRectReadOnly}]);
    }
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
  const receipt = deferred<boolean>();
  save.mockReturnValueOnce(receipt.promise);
  page([PLACE]);
  const view = await render(<CompassPicksSection city="Paris" enabled />);
  await act(async () => { visible(); });
  expect(posted()).toContain('/api/rank-events/visible');
  await fireEvent.press(button('Save Harbour Lookout'));
  expect(posted()).not.toContain('/api/compass/outcomes');
  if (result === 'new serving') {
    page([{ ...PLACE, recommendationToken: 'x'.repeat(36) }]);
    await view.rerender(<CompassPicksSection city="Paris" enabled />);
    expect(screen.getByText('Saving…')).toBeTruthy();
  }
  await act(async () => receipt.resolve(result !== 'refused'));
  const outcomes = post.mock.calls.filter(([path]) => path === '/api/compass/outcomes');
  if (result === 'accepted') {
    expect(outcomes).toEqual([['/api/compass/outcomes', expect.objectContaining({
      owner: expect.objectContaining({sessionId: 'a1'}), body: {itemId: PLACE.id, recommendationId: PLACE.recommendationToken, stage: 'saved'},
    })]]);
  } else expect(outcomes).toHaveLength(0);
  if (result !== 'refused') expect(button('Saved Harbour Lookout')).toBeTruthy();
});

describe('CompassPicksSection — a button that opens says where', () => {
  const OPENERS: Array<[string, Record<string, unknown>, string, string, string]> = [
    // [case, pick, button name, hint, destination]
    ['an event (was Join)', EVENT, 'View event Night market', 'Opens the event', '/event/synthetic-event-a'],
    ['a hidden gem', GEM, 'View Cafe', 'Opens the hidden gem', '/gems/synthetic-cafe'],
    ['a traveler with a handle (was Follow)', TRAVELER, 'View profile Tam', 'Opens their profile', '/u/tam_walks'],
    ['a traveler without a handle (was Follow)', PRIVATE_TRAVELER, 'Open Discovery Traveler', 'Opens Discovery', '/(tabs)/discovery'],
    ['a buddy (was Connect, opened Compass)', BUDDY, 'View profile Buddy', 'Opens their profile', `/u/${BUDDY_ID}`],
    ['a post', POST, 'View Rooftop view', 'Opens the post', '/post/synthetic-post-p'],
    ['a trip (was View, opened Compass)', TRIP, 'Open Compass Coast week', 'Opens Compass', '/(tabs)/ai'],
  ];

  it.each(OPENERS)('%s: the button names its destination and opens only that', async (_case, pick, name, hint, path) => {
    page([pick]);
    await render(<CompassPicksSection city="Paris" enabled />);
    const action = button(name);
    expectSeparateAction(action);
    expect(action.props.accessibilityHint).toBe(hint);
    await fireEvent.press(action);
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith(path);
    expect(analytics).toHaveBeenCalledTimes(1);
    expect(analytics).toHaveBeenCalledWith(expect.objectContaining({ event_name: 'compass_card_tapped', item_id: pick.id }), expect.anything());
    expect(save).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expectNoFollowRsvpOrBooking();
  });

  it.each(OPENERS)('%s: the card and its title open the same place as the button', async (_case, pick, name, hint, path) => {
    page([pick]);
    await render(<CompassPicksSection city="Paris" enabled />);
    const titleName = name.replace(/^(View event|View profile|View|Open Discovery|Open Compass) /, '');
    const title = button(titleName);
    expect(title.props.accessibilityHint).toBe(hint);
    await fireEvent(title, 'accessibilityAction', { nativeEvent: { actionName: 'activate' } });
    await fireEvent.press(touchTarget(title));
    expect(push.mock.calls).toEqual([[path], [path]]);
    expect(analytics).not.toHaveBeenCalled();
  });

  it('no pick still offers Join, Follow or Connect', async () => {
    page([EVENT, GEM, TRAVELER, PRIVATE_TRAVELER, BUDDY, POST, TRIP, PLACE]);
    await render(<CompassPicksSection city="Paris" enabled />);
    for (const words of ['Join', 'Follow', 'Connect']) expect(screen.queryByText(words)).toBeNull();
    for (const el of screen.getAllByRole('button')) {
      expect(String(el.props.accessibilityLabel ?? '')).not.toMatch(/^(Join|Follow|Connect)\b/);
    }
  });
});

describe('CompassPicksSection — a place pick saves', () => {
  it('opens the reviewed place from the card without changing its saved state', async () => {
    page([PLACE]);
    await render(<CompassPicksSection city="Paris" enabled />);
    await fireEvent.press(screen.getByText(PLACE.title));
    expect(push).toHaveBeenCalledWith('/(tabs)/discovery?compassPlaceId='+PLACE_ID);
    expect(remove).not.toHaveBeenCalled();
  });

  const places = Array.from({ length: 10 }, (_, index) => {
    const id = `11111111-2222-4333-8444-55555555555${index}`;
    return {
      ...PLACE, id: 'place:' + id, data: { id, name: 'Pier ' + index }, title: 'Pier ' + index,
      recommendationToken: String(index).repeat(36),
    };
  });

  it('checks only the eight displayed places in one read, even with a repeated card and a relayout', async () => {
    batch.mockResolvedValue(new Set([places[3].data.id]));
    page([places[0], ...places]);
    const view = await render(<CompassPicksSection city="Paris" enabled />);
    await act(async () => {});
    await view.rerender(<CompassPicksSection city="Paris" enabled />);
    expect(read.mock.calls.length + batch.mock.calls.length).toBe(1);
    expect(batch).toHaveBeenCalledWith(places.slice(0, 8).map(x => x.data.id));
    expect(button('Saved Pier 3').props.accessibilityState.selected).toBe(true);
    expect(button('Save Pier 2').props.accessibilityState.selected).toBe(false);
    await fireEvent.press(button('Saved Pier 3'));
    expect(remove).toHaveBeenCalledWith('place', places[3].data.id);
    expect(read).not.toHaveBeenCalled();
  });

  it('a slow first page cannot undo a saved place or disturb its neighbors', async () => {
    const first = deferred<Set<string>>();
    batch.mockReturnValueOnce(first.promise);
    page(places);
    await render(<CompassPicksSection city="Paris" enabled />);
    await fireEvent.press(button('Save Pier 0'));
    expect(button('Saved Pier 0')).toBeTruthy();
    await act(async () => first.resolve(new Set([places[3].data.id])));
    expect(button('Saved Pier 0')).toBeTruthy();
    expect(button('Saved Pier 3')).toBeTruthy();
    expect(save).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
  });

  it('does not keep a batch across login changes even when the card identifiers repeat', async () => {
    const first = deferred<Set<string>>();
    batch.mockReturnValueOnce(first.promise).mockResolvedValueOnce(new Set([places[1].data.id]));
    page(places);
    const view = await render(<CompassPicksSection city="Paris" enabled />);
    await act(async () => {});
    login('a2');
    page(places);
    await view.rerender(<CompassPicksSection city="Paris" enabled />);
    await act(async () => first.resolve(new Set([places[0].data.id])));
    expect(button('Save Pier 0')).toBeTruthy();
    expect(button('Saved Pier 1')).toBeTruthy();
    expect(batch).toHaveBeenCalledTimes(2);
    expect(read).not.toHaveBeenCalled();
  });

  it('never expands a refused batch into per-card reads and reconciles only the tapped place', async () => {
    batch.mockResolvedValueOnce(null);
    save.mockResolvedValueOnce(false);
    read.mockResolvedValueOnce({ ok: true, saved: true, collectionIds: [] });
    page(places);
    await render(<CompassPicksSection city="Paris" enabled />);
    await act(async () => {});
    expect(read).not.toHaveBeenCalled();
    await fireEvent.press(button('Save Pier 1'));
    expect(batch).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith('place', places[1].data.id);
    expect(button('Saved Pier 1')).toBeTruthy();
    expect(screen.queryByText('Could not save. Try again.')).toBeNull();
  });

  it('does not read saved places when disabled or when the only place has conflicting identities', async () => {
    page(places);
    const view = await render(<CompassPicksSection city="Paris" enabled={false} />);
    page([EVENT, { ...PLACE, data: places[1].data }]);
    await view.rerender(<CompassPicksSection city="Paris" enabled />);
    expect(batch).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(screen.queryByText('Harbour Lookout')).toBeNull();
  });

  it('a refreshed page with the same items replaces a pending stale read', async () => {
    const stale = deferred<Set<string>>();
    batch.mockReturnValueOnce(stale.promise).mockResolvedValueOnce(new Set([places[0].data.id]));
    page(places);
    const view = await render(<CompassPicksSection city="Paris" enabled />);
    page([...places]);
    await view.rerender(<CompassPicksSection city="Paris" enabled />);
    await act(async () => stale.resolve(new Set([places[1].data.id])));
    expect(batch).toHaveBeenCalledTimes(2);
    expect(button('Saved Pier 0')).toBeTruthy();
    expect(button('Save Pier 1')).toBeTruthy();
  });

  it('a page refresh cannot re-enable a pending action or clear its last confirmed state', async () => {
    const answer = deferred<boolean>();
    remove.mockReturnValueOnce(answer.promise);
    batch.mockResolvedValue(new Set([places[0].data.id]));
    page(places);
    const view = await render(<CompassPicksSection city="Paris" enabled />);
    await act(async () => {});
    await fireEvent.press(button('Saved Pier 0'));
    page(places.map((item,index) => ({ ...item, recommendationToken: 'r'.repeat(36) + index })));
    await view.rerender(<CompassPicksSection city="Paris" enabled />);
    expect(screen.getByText('Removing…')).toBeTruthy();
    await fireEvent.press(button('Saved Pier 0'));
    expect(remove).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
    await act(async () => answer.resolve(true));
    expect(button('Save Pier 0')).toBeTruthy();
  });

  it('a Save press that began before a refresh saves nothing, and the next press does', async () => {
    batch.mockResolvedValue(new Set());
    page(places);
    const view = await render(<CompassPicksSection city="Paris" enabled />);
    await act(async () => {});
    await fireEvent(button('Save Pier 0'), 'pressIn');
    page(places.map((item,index) => ({ ...item, recommendationToken: 'r'.repeat(36) + index })));
    await view.rerender(<CompassPicksSection city="Paris" enabled />);
    await fireEvent.press(button('Save Pier 0'));
    expect(save).not.toHaveBeenCalled();
    await fireEvent(button('Save Pier 0'), 'pressIn');
    await fireEvent.press(button('Save Pier 0'));
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('labels the city switch and settings independently, with 44 point targets', async () => {
    const change = jest.fn();
    page([EVENT]);
    const view = await render(<CompassPicksSection city="Paris" enabled onSwitchCity={change} />);
    for (const name of ['Change city, Paris', 'Compass settings']) {
      const target = button(name);
      expect(StyleSheet.flatten(target.props.style).minHeight).toBeGreaterThanOrEqual(44);
      expect(StyleSheet.flatten(target.props.style).minWidth).toBeGreaterThanOrEqual(44);
      await fireEvent.press(target);
    }
    expect(change).toHaveBeenCalledTimes(1);
    expect(push.mock.calls).toEqual([['/compass-preferences']]);
    await view.rerender(<CompassPicksSection city="Paris" enabled />);
    expect(screen.queryByRole('button', { name: 'Change city, Paris' })).toBeNull();
    expect(screen.getByText('Paris')).toBeTruthy();
  });

  it('a delayed initial read cannot undo a confirmed Save', async () => {
    const old = deferred<Awaited<ReturnType<typeof checkSaved>>>();
    read.mockReturnValueOnce(old.promise);
    save.mockResolvedValueOnce(true);
    page([PLACE]);
    await render(<CompassPicksSection city="Paris" enabled />);
    await act(async () => {});
    expect(read).toHaveBeenCalledTimes(1);
    await fireEvent.press(button('Save Harbour Lookout'));
    expect(button('Saved Harbour Lookout')).toBeTruthy();
    await act(async () => old.resolve({ ok: true, saved: false, collectionIds: [] }));
    expect(button('Saved Harbour Lookout')).toBeTruthy();
  });

  it('reconciliation clears a misleading retry after a confirmed lost response', async () => {
    save.mockRejectedValueOnce(new Error('lost reply'));
    read.mockResolvedValueOnce({ ok: true, saved: false, collectionIds: [] })
      .mockResolvedValueOnce({ ok: true, saved: true, collectionIds: ['synthetic-collection'] });
    page([PLACE]);
    await render(<CompassPicksSection city="Paris" enabled />);
    await act(async () => {});
    await fireEvent.press(button('Save Harbour Lookout'));
    await act(async () => {});
    expect(button('Saved Harbour Lookout')).toBeTruthy();
    expect(screen.queryByText('Could not save. Try again.')).toBeNull();
  });

  it('a late failure reread cannot undo a successful retry', async () => {
    const old = deferred<Awaited<ReturnType<typeof checkSaved>>>();
    read.mockResolvedValueOnce({ ok: true, saved: false, collectionIds: [] })
      .mockReturnValueOnce(old.promise);
    save.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    page([PLACE]);
    await render(<CompassPicksSection city="Paris" enabled />);
    await act(async () => {});
    await fireEvent.press(button('Save Harbour Lookout'));
    expect(read).toHaveBeenCalledTimes(2);
    await fireEvent.press(button('Save Harbour Lookout'));
    expect(button('Saved Harbour Lookout')).toBeTruthy();
    await act(async () => old.resolve({ ok: true, saved: false, collectionIds: [] }));
    expect(button('Saved Harbour Lookout')).toBeTruthy();
  });

  it('Save saves this place once, through the saves service, and opens nothing', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    const receipt = deferred<boolean>();
    save.mockReturnValueOnce(receipt.promise);
    page([PLACE, EVENT]);
    await render(<CompassPicksSection city="Paris" enabled />);
    await act(async () => {});
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith('place', PLACE_ID);

    const saveButton = button('Save Harbour Lookout');
    expectSeparateAction(saveButton);
    expect(saveButton.props.accessibilityHint).toBe('Adds it to your saved places');
    expect(saveButton.props.accessibilityState).toEqual(expect.objectContaining({ selected: false, busy: false }));

    await fireEvent.press(saveButton);
    // Pending: says so, and a second press sends nothing.
    expect(screen.getByText('Saving…')).toBeTruthy();
    expect(button('Save Harbour Lookout').props.accessibilityState).toEqual(expect.objectContaining({ busy: true }));
    await fireEvent.press(button('Save Harbour Lookout'));
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith('place', PLACE_ID);

    await act(async () => receipt.resolve(true));
    const saved = button('Saved Harbour Lookout');
    expect(screen.getByText('Saved')).toBeTruthy();
    expect(saved.props.accessibilityState).toEqual(expect.objectContaining({ selected: true, busy: false }));
    expect(saved.props.accessibilityHint).toBe('Removes it from your saved places');
    expect(announce).toHaveBeenLastCalledWith('Saved Harbour Lookout');

    expect(push).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    // The tap is recorded as before; nothing was opened, so no "viewed" outcome.
    expect(analytics).toHaveBeenCalledTimes(1);
    expect(analytics).toHaveBeenCalledWith(expect.objectContaining({ event_name: 'compass_card_tapped', item_id: PLACE.id }), expect.anything());
    expect(posted()).not.toContain('/api/compass/outcomes');
  });

  it('Saved removes it on a second press', async () => {
    read.mockResolvedValueOnce({ ok: true, saved: true, collectionIds: ['synthetic-collection'] });
    const receipt = deferred<boolean>();
    remove.mockReturnValueOnce(receipt.promise);
    page([PLACE]);
    await render(<CompassPicksSection city="Paris" enabled />);
    await act(async () => {});
    await fireEvent.press(button('Saved Harbour Lookout'));
    expect(screen.getByText('Removing…')).toBeTruthy();
    await act(async () => receipt.resolve(true));
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith('place', PLACE_ID);
    expect(save).not.toHaveBeenCalled();
    expect(button('Save Harbour Lookout').props.accessibilityState).toEqual(expect.objectContaining({ selected: false }));
    expect(push).not.toHaveBeenCalled();
  });

  it('a refused save stays unsaved, says so, and asks again for the real state', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    save.mockResolvedValueOnce(false);
    page([PLACE]);
    await render(<CompassPicksSection city="Paris" enabled />);
    await act(async () => {});
    await fireEvent.press(button('Save Harbour Lookout'));
    await act(async () => {});
    expect(screen.getByText('Could not save. Try again.')).toBeTruthy();
    expect(screen.getByText('Save')).toBeTruthy();
    expect(button('Save Harbour Lookout').props.accessibilityState).toEqual(expect.objectContaining({ selected: false, busy: false }));
    expect(announce).toHaveBeenLastCalledWith('Harbour Lookout: Could not save. Try again.');
    expect(read).toHaveBeenCalledTimes(2);
    expect(push).not.toHaveBeenCalled();
  });

  it('a lost reply that was in fact applied shows Saved once the state is read again', async () => {
    save.mockRejectedValueOnce(new Error('lost reply'));
    read.mockResolvedValueOnce({ ok: true, saved: false, collectionIds: [] })
      .mockResolvedValueOnce({ ok: true, saved: true, collectionIds: ['synthetic-collection'] });
    page([PLACE]);
    await render(<CompassPicksSection city="Paris" enabled />);
    await act(async () => {});
    await fireEvent.press(button('Save Harbour Lookout'));
    await act(async () => {});
    expect(button('Saved Harbour Lookout').props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));
  });

  it('an unreadable saved state shows Save and is not taken as saved', async () => {
    read.mockResolvedValueOnce({ ok: false, saved: true, collectionIds: [] });
    page([PLACE]);
    await render(<CompassPicksSection city="Paris" enabled />);
    await act(async () => {});
    expect(button('Save Harbour Lookout').props.accessibilityState).toEqual(expect.objectContaining({ selected: false }));
  });

  it('a press that lands after a sign-in change saves nothing', async () => {
    page([PLACE]);
    await render(<CompassPicksSection city="Paris" enabled />);
    await act(async () => {});
    let host: ReturnType<typeof screen.getByText> | null = button('Save Harbour Lookout');
    while (host && !host.props.onPress && !host.props.onClick) host = host.parent;
    const press = (host!.props.onPress ?? host!.props.onClick) as () => void;
    login('a2');
    await act(async () => press());
    expect(save).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(analytics).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it('a receipt that arrives after the viewer changed is not shown to the next viewer', async () => {
    const receipt = deferred<boolean>();
    save.mockReturnValueOnce(receipt.promise);
    page([PLACE]);
    const view = await render(<CompassPicksSection city="Paris" enabled />);
    await act(async () => {});
    await fireEvent.press(button('Save Harbour Lookout'));
    expect(save).toHaveBeenCalledTimes(1);

    login('a2');
    page([PLACE]);
    await view.rerender(<CompassPicksSection city="Paris" enabled />);
    await act(async () => receipt.resolve(true));
    expect(screen.queryByText('Saved')).toBeNull();
    expect(button('Save Harbour Lookout').props.accessibilityState).toEqual(expect.objectContaining({ selected: false, busy: false }));
    // The next viewer's own state is read for them, and their press is theirs.
    expect(read).toHaveBeenCalledTimes(2);
    await fireEvent.press(button('Save Harbour Lookout'));
    await act(async () => {});
    expect(save).toHaveBeenCalledTimes(2);
    expect(button('Saved Harbour Lookout')).toBeTruthy();
    expect(push).not.toHaveBeenCalled();
  });
});
