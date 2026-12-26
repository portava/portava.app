/**
 * For You, with the real card, detail sheet and feedback menu.
 *
 *   - Save on a Compass place uses the id the saves service knows, on the card
 *     and on the sheet; a pick that is not a place offers no place bookmark and no trip;
 *   - a background answer with the same picks and new receipts keeps the cards:
 *     an open menu stays open and sends the new receipt, and screen reader focus
 *     still finds the next card after a hide;
 *   - a place saved elsewhere, in Picks or on the sheet, shows as saved on its
 *     card: the state is read again and stays as it is until the answer is in.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

const mockCollections = { checkSaved: jest.fn(), saveItem: jest.fn(), unsaveItem: jest.fn(), toggleSave: jest.fn() };
// NOTE: exhaustive by design; the bookmark calls the card and the sheet make.
jest.mock('../../../services/collections', () => ({
  checkSaved: (...a: unknown[]) => mockCollections.checkSaved(...a), saveItem: (...a: unknown[]) => mockCollections.saveItem(...a),
  unsaveItem: (...a: unknown[]) => mockCollections.unsaveItem(...a), toggleSave: (...a: unknown[]) => mockCollections.toggleSave(...a),
}));
const mockSend = jest.fn();
// NOTE: the choice and the receipt it carries are what is checked; the wire has its own suite.
jest.mock('../../../hooks/compass/useCompassFeedback', () => ({ useCompassFeedback: () => ({ sendFeedback: mockSend }) }));
// NOTE: intentionally exhaustive — the real module imports Supabase.
jest.mock('../../../services/discovery', () => ({
  getDiscoveryPlaces: async () => ({ ok: true, data: { places: [], total: 0, destination: 'Cebu', cached: false } }), getCachedDiscoveryPlaces: () => null,
  getSavedPlaceIds: async () => ({ ok: true, ids: [] }), getDiscoveryFeed: async () => ({ ok: false, error: 'not under test' }),
  getPlaceLiveStatusCached: async () => null, getPlaceLiveStatus: async () => null, getWikidataEnrichment: async () => null,
}));
// NOTE: intentionally exhaustive — the real module imports Supabase.
jest.mock('../../../services/compass', () => ({
  postCompassFrontloadEvent: jest.fn(async () => undefined), postCompassContext: jest.fn(async () => undefined), postCompassAnalyticsEvent: jest.fn(),
  fetchCompassSettings: jest.fn(async () => ({})), fetchCompassPreferences: jest.fn(async () => ({})), COMPASS_ENGINE_VERSION: 'test',
}));
// NOTE: intentional stub — the account is a precondition here.
jest.mock('../../../context/SessionContext', () => ({ useSession: () => ({ isAuthed: true, userId: 'traveler-a' }) }));
// NOTE: intentional stub — flags stay at their default, off.
jest.mock('../../../context/FeatureFlagsContext', () => ({ useFeatureFlags: () => ({ isEnabled: () => false, isLivePlacesEnabled: () => false, loading: false }) }));
const mockFeed = jest.fn();
// NOTE: intentionally exhaustive — the real hook opens the Compass transport.
jest.mock('../../../hooks/compass/useCompassFeed', () => ({ useCompassFeed: () => mockFeed() }));
// NOTE: intentionally exhaustive — the real hook fetches community posts.
jest.mock('../../../hooks/useCommunityDiscovery', () => ({ useCommunityDiscovery: () => ({ gems: [], picks: [], places: [], loading: false, refused: false }) }));
// NOTE: exhaustive by design; the reporting wire is useRankOutcome's own suite.
jest.mock('../../../hooks/useRankOutcome', () => ({
  useRankOutcome: () => ({ reportTap: jest.fn(), reportSave: jest.fn(), reportDismiss: jest.fn(), reportJoin: jest.fn(), reportRsvp: jest.fn(), reportTripAdd: jest.fn() }),
}));
jest.mock('../../../hooks/useFsqPhoto', () => ({ ...jest.requireActual('../../../hooks/useFsqPhoto'), useFsqPhoto: () => null }));
// NOTE: exhaustive by design; no device bookmarks in this suite.
jest.mock('../../../services/discoveryBookmarks', () => ({ getSavedListIds: async () => new Set() }));
// NOTE: exhaustive by design; the real controller renders its whole picker tree.
jest.mock('../../PlanPickerController', () => ({ usePlanPicker: () => ({ open: jest.fn(), isAdded: () => false }) }));
// NOTE: exhaustive by design; safe-area native measurements.
jest.mock('../../../hooks/useBottomInset', () => ({ usePlainBottomInset: () => 0 }));
// NOTE: replace only the native focus bridge.
jest.mock('../../../platform/input-assistance/components/a11yFocus.ts', () => ({
  ...jest.requireActual('../../../platform/input-assistance/components/a11yFocus.ts'), moveAccessibilityFocusTo: jest.fn(() => true),
}));
const Null = () => null;
// NOTE: expo-image pulls in native modules that crash under jest-expo.
jest.mock('../../ui/DisplayMediaImage.tsx', () => ({ DisplayMediaImage: Null, MediaFallback: Null }));
// NOTE: not under test.
jest.mock('../TripWishlistPicker', () => ({ TripWishlistPicker: Null }));
// NOTE: not under test.
jest.mock('../../DiscoveryShareSheet', () => ({ DiscoveryShareSheet: Null }));
// NOTE: not under test.
jest.mock('../DiscoveryMapView', () => ({ DiscoveryMapView: Null }));
// NOTE: not under test.
jest.mock('../PlaceSkeleton', () => ({ PlaceSkeletonList: Null }));
// NOTE: not under test.
jest.mock('../../compass/CompassWhySheet', () => ({ CompassWhySheet: Null }));
// NOTE: not under test.
jest.mock('../../compass/CompassTravelerRow', () => ({ CompassTravelerRow: Null }));
// NOTE: not under test.
jest.mock('../../compass/CompassPicksSection', () => ({ CompassPicksSection: Null }));
// NOTE: not under test.
jest.mock('../../icons/TelegraphSendIcon', () => ({ TelegraphSendIcon: Null }));
// NOTE: not under test.
jest.mock('../../DiscoveryWall', () => ({ HiddenGemsSection: Null, TravelerPicksSection: Null, prefillSavedPlaceIds: jest.fn() }));

import { ForYouTab } from '../ForYouTab.tsx';
import { ResolvedLocationContext } from '../../../context/locationContextValue.ts';
import { moveAccessibilityFocusTo } from '../../../platform/input-assistance/components/a11yFocus.ts';
import { _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const pick = (id: string, type: string, title: string, extra: object = {}) => ({ id, type, title, category: 'food', data: {}, ...extra });
const PLACES = [pick('place:' + A, 'place', 'Noodles'), pick('place:' + B, 'place', 'Bakery')];
/** One response: the same picks, each under a receipt of its own. */
function serve(items: object[], delivery: string) {
  mockFeed.mockReturnValue({ compassEnabled: true, refresh: jest.fn(), data: { safeItems: [],
    sections: [{ name: 'for_you', items: items.map((item, i) => ({ ...item, recommendationToken: `receipt-${delivery}-${i}` })) }] } });
}
const tab = () => (
  <ResolvedLocationContext.Provider value={{} as any}><ForYouTab destination="Cebu" onAddToPlan={jest.fn()} /></ResolvedLocationContext.Provider>
);
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
async function open(items: object[] = PLACES) {
  serve(items, 'one');
  const view = await render(tab());
  await settle();
  return { view, refresh: async () => { serve(items, 'two'); await view.rerender(tab()); await settle(); } };
}
const more = () => screen.getAllByRole('button', { name: 'More options' });

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  _resetDiscoveryViewerScopeForTests();
  setDiscoveryViewerFromSession('traveler-a');
  mockCollections.checkSaved.mockResolvedValue({ ok: true, saved: false, collectionIds: [] });
  mockCollections.saveItem.mockResolvedValue(true);
  mockCollections.unsaveItem.mockResolvedValue(true);
  mockCollections.toggleSave.mockResolvedValue(true);
  mockSend.mockResolvedValue(true);
});
afterEach(() => { jest.useRealTimers(); });

describe('saving a Compass place', () => {
  it('saves and removes the place by its own id, from the bookmark and the stamp', async () => {
    const { view } = await open();
    expect(mockCollections.checkSaved.mock.calls).toEqual([['place', A], ['place', B]]);
    await fireEvent.press(screen.getByRole('button', { name: 'Save Noodles' })); await settle();
    expect(mockCollections.saveItem.mock.calls).toEqual([['place', A]]);
    await fireEvent.press(screen.getByRole('button', { name: 'Remove Noodles from saved' })); await settle();
    expect(mockCollections.unsaveItem.mock.calls).toEqual([['place', A]]);
    await fireEvent.press(screen.getAllByRole('button', { name: 'Stamp this place' })[1]!); await settle();
    expect(mockCollections.saveItem.mock.calls).toEqual([['place', A], ['place', B]]);
    await view.unmount();
  });

  it('shows a place that is already saved as saved', async () => {
    mockCollections.checkSaved.mockImplementation(async (_type: string, id: string) => ({ ok: true, saved: id === B, collectionIds: [] }));
    const { view } = await open();
    expect(screen.getByRole('button', { name: 'Save Noodles' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove Bakery from saved' })).toBeTruthy();
    await view.unmount();
  });

  it('uses the same id on the detail sheet', async () => {
    const { view } = await open();
    await fireEvent.press(screen.getByTestId('place-card-place:' + A)); await settle();
    mockCollections.checkSaved.mock.calls.forEach(call => expect(call).toEqual(['place', expect.not.stringContaining(':')]));
    await fireEvent.press(screen.getByTestId('place-sheet-save')); await settle();
    expect(mockCollections.toggleSave.mock.calls).toEqual([['place', A, false]]);
    await view.unmount();
  });

  it.each([
    ['an event', pick(A, 'event', 'Pick')],
    ['a hidden gem', pick('gem:' + A, 'hidden_gem', 'Pick')],
    ['a place with no id of its own', pick('place:editorial-1', 'place', 'Pick')],
  ])('offers no place bookmark and no trip on %s', async (_name, item) => {
    const { view } = await open([item]);
    expect(screen.getByText('Pick')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save Pick' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Stamp this place' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add Pick to a trip wishlist' })).toBeNull();
    expect(mockCollections.checkSaved).not.toHaveBeenCalled();
    await view.unmount();
  });
});

describe('the same picks under new receipts', () => {
  const targets = () => jest.mocked(moveAccessibilityFocusTo).mock.calls.map(([node]) => (node as any).props.accessibilityLabel ?? (node as any).props.testID);

  it.each([['places', PLACES], ['events', [pick(A, 'event', 'Noodles'), pick(B, 'event', 'Bakery')]]])(
    'keep an open menu of %s, which then sends the new receipt', async (_name, items) => {
      const { view, refresh } = await open(items);
      const title = screen.getByText('Noodles');
      await fireEvent.press(more()[0]!);
      await refresh();
      expect(screen.queryByText('Feedback')).toBeTruthy();
      expect(screen.getByText('Noodles') === title).toBe(true);
      await fireEvent.press(screen.getByRole('button', { name: 'More like this' })); await settle();
      expect(mockSend.mock.calls).toEqual([['show_more', expect.objectContaining({ recommendationId: 'receipt-two-0', servedItemId: items[0]!.id })]]);
      await view.unmount();
    });

  const savedNow = (name: string) => screen.queryByRole('button', { name: `Remove ${name} from saved` }) !== null;
  /** From now on each read waits until the test answers it. */
  function holdReads() {
    const answers: Array<(saved: boolean | null) => Promise<void>> = [];
    mockCollections.checkSaved.mockClear();
    mockCollections.checkSaved.mockImplementation(() => new Promise(resolve => answers.push(async saved => {
      resolve({ ok: saved !== null, saved: saved === true, collectionIds: [] }); await settle();
    })));
    return answers;
  }

  it('read the saved state again, and show the last one until the answer is in', async () => {
    const { view, refresh } = await open();
    await fireEvent.press(screen.getByRole('button', { name: 'Save Noodles' })); await settle();
    await fireEvent.press(more()[0]!);
    const answers = holdReads();
    await refresh();
    expect(mockCollections.checkSaved.mock.calls).toEqual([['place', A], ['place', B]]);
    expect([savedNow('Noodles'), savedNow('Bakery')]).toEqual([true, false]);
    // Bakery was saved in Picks, Noodles removed there. The open menu is not disturbed.
    await answers[0]!(false); await answers[1]!(true);
    expect([savedNow('Noodles'), savedNow('Bakery')]).toEqual([false, true]);
    expect(screen.queryByText('Feedback')).toBeTruthy();
    await view.unmount();
  });

  it('keep the last saved state when it cannot be read again', async () => {
    const { view, refresh } = await open();
    await fireEvent.press(screen.getByRole('button', { name: 'Save Noodles' })); await settle();
    const answers = holdReads();
    await refresh();
    await answers[0]!(null); await answers[1]!(null);
    expect([savedNow('Noodles'), savedNow('Bakery')]).toEqual([true, false]);
    await view.unmount();
  });

  it('drop the notice of a failed save once the state is known again, so it does not ask to remove the place', async () => {
    const { view, refresh } = await open();
    mockCollections.saveItem.mockImplementationOnce(async () => false);
    await fireEvent.press(screen.getByRole('button', { name: 'Save Noodles' })); await settle();
    const notice = () => screen.queryByText('Bookmark update could not be confirmed. Tap to try again.') !== null;
    expect([savedNow('Noodles'), notice()]).toEqual([false, true]);
    // Unreadable: nothing is known, the notice stays. Then it was saved in Picks.
    let answers = holdReads();
    await refresh();
    await answers[0]!(null);
    expect(notice()).toBe(true);
    answers = holdReads();
    await refresh();
    await answers[0]!(true);
    expect([savedNow('Noodles'), notice()]).toEqual([true, false]);
    await view.unmount();
  });

  it('leave a save that is still running alone, and a late answer does not undo it', async () => {
    const { view, refresh } = await open();
    let acknowledge!: (ok: boolean) => void;
    mockCollections.saveItem.mockImplementationOnce(() => new Promise(resolve => { acknowledge = resolve; }));
    await act(async () => { void fireEvent.press(screen.getByRole('button', { name: 'Save Noodles' })); });
    const answers = holdReads();
    await refresh();
    expect(mockCollections.checkSaved.mock.calls).toEqual([['place', B]]);
    expect(savedNow('Noodles')).toBe(true);
    // Bakery is read again; a save pressed before the answer wins over it.
    await fireEvent.press(screen.getByRole('button', { name: 'Save Bakery' })); await settle();
    await answers[0]!(false);
    await act(async () => { acknowledge(true); }); await settle();
    expect([savedNow('Noodles'), savedNow('Bakery')]).toEqual([true, true]);
    await view.unmount();
  });

  it('show a place saved on its sheet as saved once the sheet is closed, reading only that card', async () => {
    const { view } = await open();
    await fireEvent.press(screen.getByTestId('place-card-place:' + A)); await settle();
    await fireEvent.press(screen.getByTestId('place-sheet-save')); await settle();
    const answers = holdReads();
    await fireEvent.press(screen.getByRole('button', { name: 'Close place details' })); await settle();
    expect(mockCollections.checkSaved.mock.calls).toEqual([['place', A]]);
    await answers[0]!(true);
    expect([savedNow('Noodles'), savedNow('Bakery')]).toEqual([true, false]);
    await view.unmount();
  });

  it.each([['the next card', PLACES, 'More options'], ['the list label', PLACES.slice(0, 1), 'for-you-source']])(
    'move focus to %s after a hide from a menu opened before', async (_name, items, target) => {
      const { view, refresh } = await open(items);
      await fireEvent.press(more()[0]!);
      await refresh();
      await fireEvent.press(screen.getByRole('button', { name: 'Not interested' })); await settle();
      await act(async () => { jest.advanceTimersByTime(4000); });
      expect(screen.queryByText('Noodles')).toBeNull();
      expect(targets()).toEqual([target]);
      await view.unmount();
    });
});
