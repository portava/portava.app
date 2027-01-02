/**
 * The bookmark of a place that only the map data knows (`node/123`): the real card, sheet and services, against a
 * server that takes nothing but a uuid into collections. The place stands in the general place list instead, and every
 * card and sheet of it shows the same state.
 *
 * Also what a pick that is no place must not offer: a bookmark, and the button that puts a place into a trip.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

// NOTE: the sheet is a Modal; the stand-in renders synchronously.
jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  const R = require('react');
  const MockModal = ({ children, visible }: { children?: React.ReactNode; visible?: boolean }) =>
    visible ? R.createElement(actual.View, null, children) : null;
  return new Proxy(actual, { get: (target, prop, receiver) => prop === 'Modal' ? MockModal : Reflect.get(target, prop, receiver) });
});
jest.mock('../../../lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: { listeners, onAuthStateChange: (listener: unknown) => {
    listeners.add(listener); return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
  } } } };
});
jest.mock('../../../services/apiToken.ts', () => ({ ...jest.requireActual('../../../services/apiToken.ts'), freshToken: jest.fn() }));
const mockReportSave = jest.fn();
// NOTE: intentionally exhaustive — the wire is covered by useRankOutcome's own suites.
jest.mock('../../../hooks/useRankOutcome', () => ({ useRankOutcome: () => ({ reportTap: jest.fn(), reportSave: mockReportSave }) }));
// NOTE: intentionally exhaustive — live status and descriptions are not under test.
jest.mock('../../../services/discovery', () => ({
  getPlaceLiveStatusCached: async () => null, getPlaceLiveStatus: async () => null, getWikidataEnrichment: async () => null,
}));
jest.mock('../../../hooks/useFsqPhoto', () => ({ ...jest.requireActual('../../../hooks/useFsqPhoto'), useFsqPhoto: () => null }));
// NOTE: exhaustive by design; the real controller renders its whole picker tree.
jest.mock('../../PlanPickerController', () => ({ usePlanPicker: () => ({ open: jest.fn(), isAdded: () => false }) }));
// NOTE: not under test.
jest.mock('../TripWishlistPicker', () => ({ TripWishlistPicker: () => null }));
// NOTE: intentional stub — safe-area native module.
jest.mock('../../../hooks/useBottomInset', () => ({ usePlainBottomInset: () => 0 }));
// NOTE: intentional stub — native image module.
jest.mock('../../ui/DisplayMediaImage.tsx', () => ({ DisplayMediaImage: () => null, MediaFallback: () => null }));
// NOTE: intentional stub — location is not under test.
jest.mock('../../../context/locationContextValue.ts', () => ({
  useResolvedLocation: () => ({ coords: null, source: 'none', freshness: 'unavailable', place: null }),
}));

import { PlaceCard } from '../PlaceCard.tsx';
import { PlaceDetailSheet } from '../PlaceDetailSheet.tsx';
import { toggleSave } from '../../../services/discoveryBookmarks.ts';
import { invalidateDiscoveryCaches } from '../../../services/discoveryViewerScope.ts';
import type { DiscoveryPlace } from '../../../services/discovery.ts';
import { savedPlaceServer, signIn, signOut } from '../../../services/__tests__/savedPlaceServerFixture.ts';

const ME = '10000000-0000-4000-a000-000000000001';
const OTHER = '20000000-0000-4000-a000-000000000002';
const UUID = 'aaaaaaaa-0000-4000-8000-000000000001';
const LIST = 'GET /api/wishlist?list=global';
const place = (id: string, name: string): DiscoveryPlace => ({
  id, name, category: 'food', type: 'cafe', description: null, distanceKm: null, lat: 10, lng: 120, tags: [], address: null,
  website: null, phone: null, openingHours: null, rating: null, isOpenNow: null, recommendationId: `receipt-${id}`,
});
const NOODLES = place('node/123', 'Noodles');
const PARK = place('way/7', 'Park');

const card = (of: DiscoveryPlace, key: string = of.id, more: object = {}) =>
  <PlaceCard key={key} place={of} onPress={jest.fn()} onAddToPlan={jest.fn()} rankSurface="discovery" {...more} />;
const sheet = (of: DiscoveryPlace, more: object = {}) =>
  <PlaceDetailSheet key="sheet" place={of} visible onClose={jest.fn()} onAddToPlan={jest.fn()} rankSurface="discovery" {...more} />;
/** Two cards of one place, one of another, and the sheet of the first. */
const everywhere = () => <>{card(NOODLES, 'one')}{card(NOODLES, 'two')}{card(PARK)}{sheet(NOODLES)}</>;

const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await new Promise(resolve => setTimeout(resolve, 0)); });
const onCards = (name: string) => screen.getAllByRole('button', { name: new RegExp(`^(Save ${name}|Remove ${name} from saved)$`) });
/** What each card of the place shows, in order. */
const saved = (name: string) => onCards(name).map(button => button.props.accessibilityState.selected);
const savedOnSheet = () => screen.getByTestId('place-sheet-save').props.accessibilityLabel === 'Remove place from saved';
/** `fireEvent.press` ends with the save, so nothing here waits for it: the answer to a save may be held back. */
const press = async (...buttons: Array<Parameters<typeof fireEvent.press>[0]>) => {
  await act(async () => { for (const button of buttons) void fireEvent.press(button); });
  await settle();
};
const tap = (name = 'Noodles') => press(onCards(name)[0]!);
const tapSheet = () => press(screen.getByTestId('place-sheet-save'));

const setItem = jest.mocked(AsyncStorage.setItem), write = setItem.getMockImplementation()!;
let endWrite: (kept: boolean) => void = () => {};
/** The phone's next write is under way until `endWrite` says whether it was kept. */
function holdNextWrite() {
  const kept = new Promise<boolean>(resolve => { endWrite = resolve; });
  setItem.mockImplementationOnce(async (...args) => { if (!(await kept)) throw new Error('disk full'); await write(...args); });
}

let server: ReturnType<typeof savedPlaceServer>;
/** What the app holds in memory ends with the login, so the next one begins with nothing, as after a new start. */
async function startAgain(ui: React.ReactElement) {
  await act(async () => { signOut(); });
  await screen.unmount();
  await act(async () => { signIn(ME); });
  await render(ui); await settle();
}

const base = process.env.EXPO_PUBLIC_API_BASE_URL;
beforeEach(async () => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  server = savedPlaceServer();
  jest.spyOn(globalThis, 'fetch').mockImplementation(server.fetch as typeof fetch);
  await AsyncStorage.clear();
  signIn(ME);
});
afterEach(async () => {
  endWrite(true); server.releaseAnswers(); await settle();
  await act(async () => { signOut(); });
  jest.restoreAllMocks(); jest.clearAllMocks(); setItem.mockReset().mockImplementation(write);
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = base;
});

describe('the bookmark of a map place', () => {
  it('stands on every card and on the sheet after a new start, from one request for all of them', async () => {
    server.putInList(ME, NOODLES.id, NOODLES.name);
    const more = Array.from({ length: 10 }, (_, i) => card(place(`node/${900 + i}`, `Place ${i}`)));
    await render(<>{everywhere()}{more}</>); await settle();
    expect(saved('Noodles')).toEqual([true, true]);
    expect(savedOnSheet()).toBe(true);
    expect(saved('Park')).toEqual([false]);
    expect(server.requests).toEqual([LIST]);
  });

  it('is stored, shows on the other cards and on the sheet, outlives a new start and can be taken back', async () => {
    await render(everywhere()); await settle();
    await tap();
    expect(server.inList(ME)).toEqual([NOODLES.id]);
    expect([saved('Noodles'), savedOnSheet(), saved('Park')]).toEqual([[true, true], true, [false]]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(mockReportSave.mock.calls).toEqual([[NOODLES.id, NOODLES.recommendationId]]);

    await startAgain(everywhere());
    expect([saved('Noodles'), savedOnSheet()]).toEqual([[true, true], true]);
    await tapSheet();
    expect(server.inList(ME)).toEqual([]);
    expect([saved('Noodles'), savedOnSheet()]).toEqual([[false, false], false]);
    await tapSheet();
    expect(server.inList(ME)).toEqual([NOODLES.id]);
    expect(saved('Noodles')).toEqual([true, true]);
    expect(mockReportSave).toHaveBeenCalledTimes(2);
    expect(server.requests.filter(request => request.includes('/saves'))).toEqual([]);
  });

  it('is kept without a connection, says that it waits, and goes out with the next card', async () => {
    await render(everywhere()); await settle();
    server.offline = true;
    await tap();
    expect([saved('Noodles'), savedOnSheet()]).toEqual([[true, true], true]);
    expect(screen.getAllByText('Waiting to sync')).toHaveLength(3);
    expect(screen.queryByRole('alert')).toBeNull();
    await startAgain(card(NOODLES));
    expect(saved('Noodles')).toEqual([true]);
    expect(screen.getByText('Waiting to sync')).toBeTruthy();
    expect(server.inList(ME)).toEqual([]);
    expect(mockReportSave).not.toHaveBeenCalled();

    server.offline = false;
    await screen.rerender(<>{card(NOODLES)}{card(PARK)}</>); await settle();
    expect(server.inList(ME)).toEqual([NOODLES.id]);
    expect(saved('Noodles')).toEqual([true]);
    expect(screen.queryByText('Waiting to sync')).toBeNull();

    server.offline = true;
    await tap();
    expect(saved('Noodles')).toEqual([false]);
    server.offline = false;
    await screen.rerender(<>{card(NOODLES)}{card(PARK)}{card(PARK, 'next')}</>); await settle();
    expect(server.inList(ME)).toEqual([]);
    expect([saved('Noodles'), screen.queryByText('Waiting to sync')]).toEqual([[false], null]);
    expect(mockReportSave).not.toHaveBeenCalled();
  });

  it('ignores a second tap while the first is on its way, on whichever card or sheet', async () => {
    await render(everywhere()); await settle();
    server.holdAnswersTo(/^POST/);
    await press(...onCards('Noodles'), screen.getByTestId('place-sheet-save'));
    await tap();
    await tapSheet();
    expect(onCards('Noodles').map(button => button.props.accessibilityState.busy)).toEqual([true, true]);
    expect(screen.getByTestId('place-sheet-save').props.accessibilityState.disabled).toBe(true);
    expect(screen.queryByText('Waiting to sync')).toBeNull();
    server.releaseAnswers(); await settle();
    expect(server.requests.slice(1)).toEqual([`POST /api/wishlist ${NOODLES.id}`]);
    expect([saved('Noodles'), savedOnSheet()]).toEqual([[true, true], true]);
    expect(mockReportSave).toHaveBeenCalledTimes(1);
  });

  it.each([['before', /GET/, /POST/], ['after', /POST/, /GET/]])('is not undone by a list that was asked for before the tap and arrives %s its answer', async (_when, first, second) => {
    server.holdAnswersTo(/^/);
    await render(everywhere()); await settle();
    await tap();
    for (const answer of [first, second]) {
      server.releaseAnswers(answer); await settle();
      expect([saved('Noodles'), savedOnSheet()]).toEqual([[true, true], true]);
    }
    expect(server.requests).toEqual([LIST, `POST /api/wishlist ${NOODLES.id}`]);
    expect(onCards('Noodles').map(button => button.props.accessibilityState.busy)).toEqual([false, false]);
  });

  it('is not undone by a list that comes while the phone still writes the change down', async () => {
    server.holdAnswersTo(/^GET/);
    await render(everywhere()); await settle();
    holdNextWrite();
    await tap();
    server.releaseAnswers(); await settle();
    expect([saved('Noodles'), savedOnSheet(), server.requests]).toEqual([[true, true], true, [LIST]]);
    endWrite(true); await settle();
    expect([saved('Noodles'), savedOnSheet(), server.inList(ME)]).toEqual([[true, true], true, [NOODLES.id]]);
  });

  it('that still waits is not undone by the list, which cannot know it', async () => {
    server.offline = /^POST/;
    await render(everywhere()); await settle();
    await tap();
    server.requests.length = 0;
    await screen.rerender(<>{everywhere()}{card(PARK, 'next')}</>); await settle();
    expect(server.requests).toEqual([`POST /api/wishlist ${NOODLES.id}`, LIST]);
    expect([saved('Noodles'), savedOnSheet()]).toEqual([[true, true], true]);
    expect(screen.getAllByText('Waiting to sync')).toHaveLength(3);
  });

  it('is asked for once a minute at most, while more cards come or the sheet shows another place', async () => {
    const now = jest.spyOn(Date, 'now'), start = Date.now();
    await render(card(NOODLES)); await settle();
    now.mockReturnValue(start + 50_000);
    await screen.rerender(<>{card(NOODLES)}{card(PARK)}</>); await settle();
    expect(server.requests).toEqual([LIST]);
    server.putInList(ME, NOODLES.id, NOODLES.name); // on another phone
    now.mockReturnValue(start + 70_000);
    await screen.rerender(<>{card(NOODLES)}{card(PARK)}{card(PARK, 'next')}</>); await settle();
    expect(server.requests).toEqual([LIST, LIST]);
    expect(saved('Noodles')).toEqual([true]);

    await screen.rerender(sheet(NOODLES)); await settle();
    now.mockReturnValue(start + 140_000);
    await screen.rerender(sheet(PARK)); await settle();
    expect(server.requests).toEqual([LIST, LIST, LIST]);
  });

  it('belongs to one account: the next one neither sees it nor takes it back', async () => {
    await render(everywhere()); await settle();
    await tap();
    server.holdAnswersTo(/^GET/);
    await act(async () => { invalidateDiscoveryCaches(); }); await settle();
    await act(async () => { signIn(OTHER); });
    expect([saved('Noodles'), savedOnSheet()]).toEqual([[false, false], false]);
    server.releaseAnswers(); await settle();
    expect([saved('Noodles'), savedOnSheet()]).toEqual([[false, false], false]);
    await tap();
    expect([server.inList(ME), server.inList(OTHER)]).toEqual([[NOODLES.id], [NOODLES.id]]);
    expect(saved('Noodles')).toEqual([true, true]);
  });

  it('is not reported, and does not show for the next account, when the account changes during the tap', async () => {
    await render(everywhere()); await settle();
    server.offline = new RegExp(PARK.id);
    await tap('Park');
    server.holdAnswersTo(/^POST/);
    await tap();
    await act(async () => { signIn(OTHER); }); await settle();
    server.releaseAnswers(); await settle();
    expect([saved('Noodles'), savedOnSheet(), saved('Park')]).toEqual([[false, false], false, [false]]);
    expect(screen.queryByText('Waiting to sync')).toBeNull();
    expect(onCards('Noodles').map(button => button.props.accessibilityState.busy)).toEqual([false, false]);
    expect(mockReportSave).not.toHaveBeenCalled();
    expect([server.inList(ME), server.inList(OTHER)]).toEqual([[NOODLES.id], []]);
  });

  it('leaves no notice for the next account when the phone cannot keep the change after all', async () => {
    await render(everywhere()); await settle();
    holdNextWrite();
    await tap();
    await act(async () => { signIn(OTHER); }); await settle();
    endWrite(false); await settle();
    expect([saved('Noodles'), savedOnSheet(), screen.queryByRole('alert')]).toEqual([[false, false], false, null]);
  });

  it('is not set by a trip that waits to get the place', async () => {
    server.offline = true;
    await render(everywhere()); await settle();
    await act(async () => { await toggleSave({ ...NOODLES, savedAt: 1 }, 'trip-1'); }); await settle();
    expect([saved('Noodles'), savedOnSheet()]).toEqual([[false, false], false]);
    expect(screen.queryByText('Waiting to sync')).toBeNull();
  });

  it('shows what it was when the phone cannot keep the change, and says so until something changes', async () => {
    server.putInList(ME, NOODLES.id, NOODLES.name);
    await render(everywhere()); await settle();
    const tapInVain = async () => {
      setItem.mockRejectedValueOnce(new Error('disk full'));
      await tap();
      expect([saved('Noodles'), savedOnSheet(), screen.getAllByRole('alert').length]).toEqual([[true, true], true, 2]);
    };
    await tapInVain();
    await act(async () => { invalidateDiscoveryCaches(); }); await settle();
    expect([saved('Noodles'), screen.queryByRole('alert')]).toEqual([[true, true], null]);
    await tapInVain();
    await act(async () => { await toggleSave({ ...NOODLES, savedAt: 1 }, 'global', false); }); await settle(); // on another screen
    expect([saved('Noodles'), screen.queryByRole('alert')]).toEqual([[false, false], null]);
    await tap();
    await tapInVain();
    await tap();
    expect([saved('Noodles'), server.inList(ME), screen.queryByRole('alert')]).toEqual([[false, false], [], null]);
  });

  it('stays through a block or a mute, after which the list is read again', async () => {
    await render(everywhere()); await settle();
    await tap();
    server.requests.length = 0;
    await act(async () => { invalidateDiscoveryCaches(); });
    expect(saved('Noodles')).toEqual([true, true]);
    await settle();
    expect(server.requests).toEqual([LIST]);
    expect(saved('Noodles')).toEqual([true, true]);
  });

  it('is not undone by a list from before a block that comes after the next one was asked for', async () => {
    server.holdAnswersTo(/^GET/);
    await render(everywhere()); await settle();
    await act(async () => { invalidateDiscoveryCaches(); }); await settle();
    await tap();
    expect(server.requests).toEqual([LIST, LIST, `POST /api/wishlist ${NOODLES.id}`]);
    server.releaseAnswers(); await settle();
    expect([saved('Noodles'), savedOnSheet()]).toEqual([[true, true], true]);
  });

  it('is refused without a login, and nothing stays on the phone', async () => {
    await act(async () => { signOut(); });
    await render(card(NOODLES)); await settle();
    await tap();
    expect(saved('Noodles')).toEqual([false]);
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
    await act(async () => { signIn(ME); }); await settle();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(server.inList(ME)).toEqual([]);
  });

  it('is not counted among the trips a place is saved to', async () => {
    await AsyncStorage.setItem('discovery_bookmarks_v1', JSON.stringify([{ id: PARK.id, listId: 'trip-1' }]));
    await render(<>{card(NOODLES)}{card(PARK)}</>); await settle();
    await tap(); await tap('Park');
    await act(async () => { invalidateDiscoveryCaches(); });
    expect(await screen.findByText('Saved to 1 trip', undefined, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByText(/^Saved to \d+ trips$/)).toBeNull();
    expect(screen.getAllByText('Saved to 1 trip')).toHaveLength(1);
  });
});

describe('the bookmark of a community place', () => {
  it.each([UUID, `db/${UUID}`, `place:${UUID}`, `db/${UUID.toUpperCase()}`])('goes to collections under its uuid when it is served as %s', async id => {
    const bakery = place(id, 'Bakery');
    await render(<>{card(bakery)}{sheet(bakery)}</>); await settle();
    await tap('Bakery');
    expect(server.inCollections(ME)).toEqual([UUID]);
    expect(mockReportSave.mock.calls).toEqual([[id, bakery.recommendationId]]);
    await startAgain(<>{card(bakery)}{sheet(bakery)}</>);
    expect([saved('Bakery'), savedOnSheet()]).toEqual([[true], true]);
    await tapSheet();
    expect(server.inCollections(ME)).toEqual([]);
    expect(savedOnSheet()).toBe(false);
    expect(server.requests.filter(request => request.includes('/wishlist'))).toEqual([]);
  });
});

describe('a pick that is no place', () => {
  const tripButton = () => screen.queryByRole('button', { name: 'Add Noodles to a trip wishlist' });

  it('offers neither a bookmark nor a trip on its card and on its sheet', async () => {
    await render(<>{card(NOODLES, 'pick', { saveId: null })}{sheet(NOODLES, { saveId: null })}</>); await settle();
    expect(screen.getAllByText('Noodles').length).toBeGreaterThan(1);
    expect(screen.queryByRole('button', { name: 'Save Noodles' })).toBeNull();
    expect(screen.queryByTestId('place-sheet-save')).toBeNull();
    expect(tripButton()).toBeNull();
    expect(screen.queryByText('Save to Trip')).toBeNull();
    expect(server.requests).toEqual([]);
  });

  it('while a place offers both', async () => {
    await render(<>{card(NOODLES)}{sheet(NOODLES)}</>); await settle();
    expect(tripButton()).toBeTruthy();
    expect(screen.getByText('Save to Trip')).toBeTruthy();
    expect(saved('Noodles')).toEqual([false]);
  });
});
