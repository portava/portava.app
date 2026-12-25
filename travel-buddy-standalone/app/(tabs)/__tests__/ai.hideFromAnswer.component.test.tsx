/**
 * "Hide this category" and "Mute #topic" on the cards of a Compass answer, through the chat screen itself: the menu is
 * there, the choice is sent, the item leaves every block of the answer, Undo brings it back, and what somebody asks for
 * by name after hiding it is shown.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import AiChat from '../ai.tsx';
import { HiddenChoiceToast } from '../../../src/components/compass/HiddenChoiceToast.tsx';
import { _resetHiddenChoices, hideChoice } from '../../../src/services/hiddenChoices.ts';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { patchCompassPreferences, postCompassAskStream, reportCompassViewed } from '../../../src/services/compass.ts';

const mockPush = jest.fn();
// NOTE: intentionally exhaustive — expo-router needs a NavigationContainer; useFocusEffect runs once on mount.
jest.mock('expo-router', () => {
  const R = jest.requireActual('react');
  return {
    useRouter: () => ({ push: (...a: unknown[]) => mockPush(...a), back: jest.fn(), setParams: jest.fn(), replace: jest.fn(), canGoBack: () => true }),
    useLocalSearchParams: () => ({}), useFocusEffect: (cb: () => void) => R.useEffect(cb, []),
  };
});
jest.mock('../../../src/services/compass', () => ({
  ...jest.requireActual('../../../src/services/compass'), postCompassFrontloadEvent: async () => undefined,
  postCompassAskStream: jest.fn(), patchCompassPreferences: jest.fn(), reportCompassViewed: jest.fn(),
}));
jest.mock('../../../src/services/messagingOwnerRequest', () => ({
  ...jest.requireActual('../../../src/services/messagingOwnerRequest'), captureMessagingOwnerRequest: () => ({ ownerId: 'me', sessionId: 's', isCurrent: () => true, invalidate() {} }),
}));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentionally exhaustive — the scroll wrapper is a native keyboard-aware view; a plain View stands in.
jest.mock('../../../src/components/ui/KeyboardSafeView', () => ({ KeyboardSafeScrollView: jest.requireActual('react-native').View }));
jest.mock('../../../src/hooks/useNavBarCollapse', () => ({ ...jest.requireActual('../../../src/hooks/useNavBarCollapse'), useNavBarScrollHandler: () => () => undefined, NavBarFiller: () => null }));
// NOTE: intentional stub — the header, the layover sheet, Compass Home and the live session are not under test.
jest.mock('../../../src/components/ui/AppHeader', () => ({ AppHeader: () => null }));
// NOTE: intentional stub, as said above.
jest.mock('../../../src/components/layover/LayoverModeSheet', () => ({ LayoverModeSheet: () => null }));
// NOTE: intentional stub, as said above.
jest.mock('../../../src/components/compass/CompassHome', () => ({ CompassHome: () => null }));
// NOTE: intentional stub, as said above.
jest.mock('../../../src/components/compass/CompassLive', () => ({ CompassLive: () => null }));
// NOTE: intentionally exhaustive — the plan picker is not opened here.
jest.mock('../../../src/components/PlanPickerController', () => ({ usePlanPicker: () => ({ open: jest.fn() }) }));
// NOTE: intentionally exhaustive — no city, no flag, no writing assistance.
jest.mock('../../../src/context/LocationContext', () => ({ useLocationContext: () => ({ resolvedLocation: { place: { city: null } } }) }));
// NOTE: intentionally exhaustive, as said above.
jest.mock('../../../src/hooks/useRentABuddyFlag', () => ({ useRentABuddyFlag: () => ({ enabled: false, loading: false }) }));
// NOTE: intentionally exhaustive, as said above.
jest.mock('../../../src/hooks/useAiWritingAssist.ts', () => ({ useAiWritingAssist: () => ({ proposals: [], loading: false }) }));
// NOTE: intentionally exhaustive, as said above.
jest.mock('../../../src/context/FeatureFlagsContext.tsx', () => ({ useFeatureFlags: () => ({ isEnabled: () => false, loading: false }) }));
// NOTE: intentionally exhaustive, as said above.
jest.mock('../../../src/platform/input-assistance/hooks/useInputAssistance.ts', () => ({ useInputAssistance: () => ({ suggestions: [], loading: false }) }));
// NOTE: intentionally exhaustive — the four members the screen imports from the barrel.
jest.mock('../../../src/platform/input-assistance', () => ({
  CompassStarters: () => null, AiWritingAssist: () => null, startersFromSuggestions: () => [], COMPASS_FIELD_IDS: { compassPrompt: 'compass.prompt' },
}));

const save = patchCompassPreferences as jest.Mock, answers = postCompassAskStream as jest.Mock;
beforeEach(() => {
  setDiscoveryViewerFromSession('me'); _resetHiddenChoices(); mockPush.mockReset(); (reportCompassViewed as jest.Mock).mockReset();
  save.mockReset().mockResolvedValue({ ok: true }); answers.mockReset();
});

const place = (id: string, name: string, category: string | null, more = {}) => ({
  id, name, category, city: 'Rome', neighborhood: null, rating: null, blurb: null, verified: true, lat: 41.9, lng: 12.5,
  recommendationToken: `t-${id}`, feedback: { category, hashtags: [] }, ...more,
});
const BAR = place('bar', 'Da Mario', 'bar'), CAFE = place('cafe', 'Sole', 'cafe');
const event = (id: string, title: string, category: string, hashtags: string[]) => ({
  id, title, city: 'Rome', country: 'IT', startsAt: '2027-01-01T20:00:00Z', category, description: null, lat: 41.9, lng: 12.5, feedback: { category, hashtags },
});
const row = (one: any, kind = 'place') => ({ kind, id: one.id, label: one.name ?? one.title, values: ['x'], [kind]: one });
const VIEW_PLACE = { actionType: 'viewPlace', label: 'View place' };

let asked = 0;
async function ask(uiBlocks: unknown[], quickActions: unknown[] = []) {
  const message = `Answer ${++asked}`;
  answers.mockResolvedValueOnce({ ok: true, data: { message, quickActions, pendingProposals: [], uiBlocks, payload: null, conversationId: 'c' } });
  await fireEvent.changeText(screen.getByPlaceholderText(/./), 'question');
  await fireEvent.press(screen.getByRole('button', { name: /send|ask compass/i }));
  await screen.findByText(message);
}
const open = () => render(<><AiChat /><HiddenChoiceToast /></>);
const menu = (name: string) => screen.queryAllByRole('button', { name: `Hide or mute from ${name}` });
const choose = async (name: string, label: string) => { await fireEvent.press(menu(name)[0]!); await fireEvent.press(screen.getByText(label)); };
const undo = async () => { await fireEvent.press(screen.getByRole('button', { name: /undo/i })); };
const drawn = () => ['place', 'event', 'map', 'compare'].flatMap((kind) => ['bar', 'cafe', 'gig', 'tour'].filter((id) => screen.queryByTestId(`compass-block-${kind}-${id}`)).map((id) => `${kind} ${id}`));

it('a hidden place leaves its card, the map and the table together; Undo brings all back', async () => {
  await open();
  await ask([{ type: 'place_cards', places: [BAR, CAFE] }, { type: 'map', places: [BAR, CAFE] }, { type: 'comparison', columns: ['Price'], rows: [row(BAR), row(CAFE)] }], [VIEW_PLACE]);
  const all = ['place bar', 'place cafe', 'map bar', 'map cafe', 'compare bar', 'compare cafe'];
  expect(drawn()).toEqual(all);
  expect(menu('Da Mario')).toHaveLength(3);
  expect(screen.getByTestId('compass-block-compare-delta-0')).toBeTruthy();
  await choose('Da Mario', 'Hide this category (bar)');
  await waitFor(() => expect(drawn()).toEqual(['place cafe', 'map cafe', 'compare cafe']));
  expect(save.mock.calls[0]![0]).toEqual({ list_changes: { hidden_categories: { add: ['bar'] } } });
  expect(screen.queryByTestId('compass-block-compare-delta-0')).toBeNull();
  expect(mockPush).not.toHaveBeenCalled(); // neither the menu nor its row opens the card
  // "View place" means the one that is left, and opening it counts as before.
  await fireEvent.press(screen.getByText('View Place'));
  expect(mockPush.mock.calls[0]![0].params).toMatchObject({ focusId: 'cafe' });
  await fireEvent.press(screen.getByTestId('compass-block-compare-cafe'));
  expect((reportCompassViewed as jest.Mock).mock.calls).toEqual([['t-cafe', 'cafe'], ['t-cafe', 'cafe']]);
  await undo();
  await waitFor(() => expect(drawn()).toEqual(all));
  expect(save.mock.calls[1]![0]).toEqual({ list_changes: { hidden_categories: { remove: ['bar'] } } });
});

it('an event: its topic; an answer that has no card left keeps its text and no empty frame', async () => {
  await open();
  const gig = event('gig', 'Big night', 'Nightlife', ['techno']);
  await ask([{ type: 'event_cards', events: [gig] }, { type: 'comparison', columns: ['Price'], rows: [row(gig, 'event')] }]);
  await choose('Big night', 'Mute #techno');
  await waitFor(() => expect(drawn()).toEqual([]));
  expect(save.mock.calls[0]![0]).toEqual({ list_changes: { muted_hashtags: { add: ['techno'] } } });
  expect(screen.queryByText('Price')).toBeNull();
  expect(screen.queryByTestId('compass-block-event-map-preview')).toBeNull();
  expect(screen.getByText(`Answer ${asked}`)).toBeTruthy();
  await undo();
  await waitFor(() => expect(drawn()).toEqual(['event gig', 'compare gig']));
});

it('no heading of a map without rows', async () => {
  await open();
  await ask([{ type: 'map', places: [BAR] }]);
  expect(screen.getByText('ON THE MAP')).toBeTruthy();
  await choose('Da Mario', 'Hide this category (bar)');
  await waitFor(() => expect(screen.queryByText('ON THE MAP')).toBeNull());
});

it('a choice that could not be saved: the card is back', async () => {
  save.mockResolvedValue({ ok: false });
  await open();
  await ask([{ type: 'place_cards', places: [BAR] }]);
  await choose('Da Mario', 'Hide this category (bar)');
  await screen.findByText(/Could not hide bar/);
  expect(drawn()).toEqual(['place bar']);
});

it('asked for by name after it was hidden: shown there, not in the older answer; hidden again from that card it goes, and Undo keeps the first choice', async () => {
  await open();
  await ask([{ type: 'place_cards', places: [BAR, CAFE] }]);
  await choose('Da Mario', 'Hide this category (bar)');
  await waitFor(() => expect(drawn()).toEqual(['place cafe']));
  await ask([{ type: 'map', places: [BAR] }]);
  expect(drawn()).toEqual(['place cafe', 'map bar']);
  await choose('Da Mario', 'Hide this category (bar)');
  await waitFor(() => expect(drawn()).toEqual(['place cafe']));
  await undo();
  await waitFor(() => expect(drawn()).toEqual(['place cafe', 'map bar']));
  expect(save.mock.calls.every(([body]) => body.list_changes.hidden_categories.add)).toBe(true);
});

it('hidden in an earlier run of the app: Undo brings the card back and leaves that choice alone', async () => {
  const both = { ok: true, already: { hidden_categories: ['bar'] } };
  let answer = (_: unknown) => {};
  for (const late of [false, true]) {
    save.mockReset().mockResolvedValue({ ok: true });
    if (late) save.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; })); else save.mockResolvedValueOnce(both);
    const { unmount } = await open();
    await ask([{ type: 'place_cards', places: [BAR, CAFE] }]);
    await choose('Da Mario', 'Hide this category (bar)');
    await waitFor(() => expect(drawn()).toEqual(['place cafe']));
    await undo(); // also when it is pressed before the save has answered
    if (late) await act(async () => { answer(both); });
    await waitFor(() => expect(drawn()).toEqual(['place bar', 'place cafe']));
    await act(async () => { await hideChoice('topic', 'after'); });
    expect(save.mock.calls.map(([body]) => body.list_changes)).toEqual([{ hidden_categories: { add: ['bar'] } }, { muted_hashtags: { add: ['after'] } }]);
    await unmount();
  }
});

it('the answer to the first tap was lost: the second tap finds that one saved, and Undo takes it back', async () => {
  save.mockResolvedValueOnce({ ok: false, error: 'network_error' }).mockResolvedValueOnce({ ok: true, already: { hidden_categories: ['bar'] } });
  await open();
  await ask([{ type: 'place_cards', places: [BAR, CAFE] }]);
  await choose('Da Mario', 'Hide this category (bar)');
  await screen.findByText(/Could not hide bar/);
  await choose('Da Mario', 'Hide this category (bar)');
  await waitFor(() => expect(drawn()).toEqual(['place cafe']));
  await undo();
  await waitFor(() => expect(drawn()).toEqual(['place bar', 'place cafe']));
  await waitFor(() => expect(save.mock.calls.at(-1)![0]).toEqual({ list_changes: { hidden_categories: { remove: ['bar'] } } }));
});

it('hidden again, but not saved: only that tap is taken back', async () => {
  await open();
  await act(async () => { await hideChoice('category', 'bar'); });
  await ask([{ type: 'map', places: [BAR] }]);
  save.mockResolvedValue({ ok: false });
  await choose('Da Mario', 'Hide this category (bar)');
  await screen.findByText(/Could not hide bar/);
  expect(drawn()).toEqual(['map bar']);
  await ask([]);
  await act(async () => { await hideChoice('category', 'cafe'); });
  expect(drawn()).toEqual(['map bar']);
});

it('the question waits for the choice, so that the answer knows it', async () => {
  let saved = (_: unknown) => {};
  save.mockReturnValueOnce(new Promise((resolve) => { saved = resolve; }));
  await open();
  await act(async () => { void hideChoice('category', 'bar'); });
  await fireEvent.changeText(screen.getByPlaceholderText(/./), 'question');
  answers.mockResolvedValueOnce({ ok: true, data: { message: 'Late', quickActions: [], pendingProposals: [], uiBlocks: [], payload: null, conversationId: 'c' } });
  const sent = fireEvent.press(screen.getByRole('button', { name: /send|ask compass/i })); // ends with the answer
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(answers).not.toHaveBeenCalled();
  saved({ ok: true });
  await sent;
  await screen.findByText('Late');
  expect(answers).toHaveBeenCalledTimes(1);
});

it('no menu for a person, for their own, or from an older server; a card without one looks as before', async () => {
  await open();
  const old = { ...BAR, feedback: undefined };
  await ask([{ type: 'place_cards', places: [old, place('cafe', 'Sole', null)] }, { type: 'map', places: [old] }, { type: 'person_cards', people: [{ handle: 'ana', circleName: null }] }, { type: 'comparison', columns: ['Price'], rows: [row(old)] }]);
  expect(screen.queryAllByRole('button', { name: /^Hide or mute from/ })).toHaveLength(0);
  await act(async () => { await hideChoice('category', 'bar'); });
  expect(drawn()).toEqual(['place bar', 'place cafe', 'map bar', 'compare bar']);
});

it('44 by 44 points, beside the buttons of the card and never inside them', async () => {
  await open();
  await ask([{ type: 'place_cards', places: [BAR] }, { type: 'map', places: [BAR] }, { type: 'comparison', columns: ['Price'], rows: [row(BAR)] }]);
  for (const one of menu('Da Mario')) expect(StyleSheet.flatten(one.props.style)).toMatchObject({ width: 44, height: 44 });
  for (const id of ['compass-block-place-open-bar', 'compass-block-map-bar', 'compass-block-compare-bar']) {
    expect(within(screen.getByTestId(id)).queryByRole('button', { name: /^Hide or mute/ })).toBeNull();
  }
});
