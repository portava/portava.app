/**
 * CompassChatBlocks — the actions inside a recommendation are separate from
 * opening the card.
 *
 * Accessibility inventory (reviewed checker at e4c0705cf): A11Y-08. The place card
 * was one Pressable around Data confidence (line 169), Add to plan (329),
 * Directions (342) and Why (357), so on iPhone none of them could be focused.
 * The event card wrapped the same confidence control.
 *
 * Mounts the real blocks with synthetic places and events. Navigation, the
 * "viewed" report, the plan callback, the map link and the Why service are spies.
 *
 * Checks:
 *  - the card's "View <place>" stop and each action inside it are separate stops;
 *  - Add to plan, Directions, Why and Data confidence each run exactly their own
 *    callback, and never open the card, report a view or reach another action;
 *  - Why and the confidence explanation never plan, navigate or open directions;
 *  - the card still opens on its own, by touch on its body and by the
 *    screen-reader action, through the same path;
 *  - actions that are unavailable are not offered, and a refused map link gives feedback;
 *  - labels carry no ids or recommendation tokens.
 */
import React from 'react';
import { AccessibilityInfo, Linking } from 'react-native';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { expectSeparateAction } from '../../../__fixtures__/accessibilityGroup.ts';
import { moveAccessibilityFocusTo } from '../../../platform/input-assistance/components/a11yFocus.ts';
import { CompassChatBlocks } from '../CompassChatBlocks.tsx';
import { fetchCompassWhy, reportCompassViewed, type CompassUiBlock, type CompassUiPlace } from '../../../services/compass.ts';

jest.mock('expo-router', () => {
  const push = jest.fn();
  return {
    ...jest.requireActual('expo-router'),
    __push: push,
    useRouter: () => ({ push, back: jest.fn(), replace: jest.fn() }),
  };
});
jest.mock('../../../services/compass.ts', () => ({
  ...jest.requireActual('../../../services/compass.ts'),
  reportCompassViewed: jest.fn(),
  fetchCompassWhy: jest.fn(),
}));
// NOTE: replace only the native focus bridge.
jest.mock('../../../platform/input-assistance/components/a11yFocus.ts', () => ({
  ...jest.requireActual('../../../platform/input-assistance/components/a11yFocus.ts'),
  moveAccessibilityFocusTo: jest.fn(() => true),
}));
// eslint-disable-next-line @typescript-eslint/no-var-requires
const pushMock = (require('expo-router') as { __push: jest.Mock }).__push;
const viewed = jest.mocked(reportCompassViewed);
const why = jest.mocked(fetchCompassWhy);

const TOKEN = 'synthetic-recommendation-token-0001';
const PLACE: CompassUiPlace = {
  id: 'synthetic-place-1', name: 'Cafe Uno', category: 'food', city: 'Cebu', neighborhood: 'IT Park',
  rating: 4.5, blurb: 'Synthetic blurb', lat: 10.3, lng: 123.9, recommendationToken: TOKEN,
  confidence: { sourceClass: 'community_reported', label: 'Community reported' },
} as CompassUiPlace;
const BARE: CompassUiPlace = { id: 'synthetic-place-2', name: 'Bar Dos', lat: null, lng: null } as unknown as CompassUiPlace;
const EVENT = {
  id: 'synthetic-event-1', title: 'Beach Meetup', city: 'Cebu', startsAt: '2026-08-01T10:00:00Z',
  lat: 10.31, lng: 123.91, recommendationToken: 'synthetic-recommendation-token-0002',
  confidence: { sourceClass: 'historical', label: 'Past listing' },
};

const button = (name: string) => screen.getByRole('button', { name });

/** `null` mounts without a plan callback, as a chat with no PlanPicker does. */
async function mount(blocks: CompassUiBlock[], onAddPlaceToPlan: jest.Mock | null = jest.fn()) {
  await render(<CompassChatBlocks blocks={blocks} onAddPlaceToPlan={onAddPlaceToPlan ?? undefined} />);
  return onAddPlaceToPlan ?? jest.fn();
}

let openURL: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  why.mockResolvedValue({ ok: true, explanation: 'Synthetic: near your saved cafes', factors: [] } as never);
  openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
});
afterEach(() => { jest.restoreAllMocks(); });

describe('CompassChatBlocks — place card actions', () => {
  it('offers the card and each action inside it as separate named stops', async () => {
    await mount([{ type: 'place_cards', places: [PLACE] }]);
    for (const name of [
      'View Cafe Uno',
      'Data confidence: Community reported. Tap to learn what this means.',
      'Add Cafe Uno to plan',
      'Directions to Cafe Uno',
      'Why am I seeing Cafe Uno?',
    ]) expectSeparateAction(button(name));
    // The card keeps its touch target, but is no longer one stop around them.
    expect(screen.getByTestId('compass-block-place-synthetic-place-1').props.accessible).toBe(false);
  });

  it('Add to plan runs only the plan callback with this place', async () => {
    const plan = await mount([{ type: 'place_cards', places: [PLACE, { ...PLACE, id: 'synthetic-place-3', name: 'Cafe Tres' }] }]);
    await fireEvent.press(button('Add Cafe Tres to plan'));
    expect(plan).toHaveBeenCalledTimes(1);
    expect(plan.mock.calls[0]![0]).toMatchObject({ id: 'synthetic-place-3' });
    expect(pushMock).not.toHaveBeenCalled();
    expect(viewed).not.toHaveBeenCalled();
    expect(openURL).not.toHaveBeenCalled();
  });

  it('Directions opens only the map link, and a refused link can be retried without navigation', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    const plan = await mount([{ type: 'place_cards', places: [PLACE] }]);
    await fireEvent.press(button('Directions to Cafe Uno'));
    expect(openURL).toHaveBeenCalledTimes(1);
    expect(openURL).toHaveBeenCalledWith('https://www.google.com/maps/dir/?api=1&destination=10.3,123.9');

    openURL.mockRejectedValueOnce(new Error('synthetic: no maps app'));
    await fireEvent.press(button('Directions to Cafe Uno'));
    await act(async () => {});
    expect(openURL).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Could not open directions. Try again.')).toBeTruthy();
    expect(announce).toHaveBeenCalledWith('Could not open directions. Try again.');
    expect(screen.queryByText(/no maps app/)).toBeNull();
    await fireEvent.press(button('Directions to Cafe Uno'));
    expect(openURL).toHaveBeenCalledTimes(3);
    expect(screen.queryByText('Could not open directions. Try again.')).toBeNull();
    expect(pushMock).not.toHaveBeenCalled();
    expect(viewed).not.toHaveBeenCalled();
    expect(plan).not.toHaveBeenCalled();
  });

  it('Why explains this place only, closes by name, and never plans, navigates or opens directions', async () => {
    const plan = await mount([{ type: 'place_cards', places: [PLACE] }]);
    await fireEvent.press(button('Why am I seeing Cafe Uno?'));
    expect(await screen.findByText('Synthetic: near your saved cafes')).toBeTruthy();
    expect(why).toHaveBeenCalledTimes(1);
    expect(why.mock.calls[0]![0]).toBe(TOKEN);
    await fireEvent.press(button('Close'));
    await waitFor(() => expect(screen.queryByText('Synthetic: near your saved cafes')).toBeNull());
    expect(plan).not.toHaveBeenCalled();
    expect(pushMock).not.toHaveBeenCalled();
    expect(viewed).not.toHaveBeenCalled();
    expect(openURL).not.toHaveBeenCalled();
  });

  it('Data confidence explains itself and closes without opening the card', async () => {
    const plan = await mount([{ type: 'place_cards', places: [PLACE] }]);
    await fireEvent.press(button('Data confidence: Community reported. Tap to learn what this means.'));
    expect(screen.getByTestId('compass-confidence-synthetic-place-1-sheet')).toBeTruthy();
    const gotIt = button('Close data confidence explanation');
    expectSeparateAction(gotIt);
    await fireEvent.press(gotIt);
    expect(screen.queryByTestId('compass-confidence-synthetic-place-1-sheet')).toBeNull();
    expect(pushMock).not.toHaveBeenCalled();
    expect(viewed).not.toHaveBeenCalled();
    expect(plan).not.toHaveBeenCalled();
  });

  it('the card still opens on its own, by touch on its body and by the screen-reader action', async () => {
    const plan = await mount([{ type: 'place_cards', places: [PLACE] }]);
    const target = { pathname: '/map', params: expect.objectContaining({ entry: 'compass', focusId: 'synthetic-place-1', lat: '10.3', lng: '123.9' }) };

    await fireEvent.press(screen.getByText('Synthetic blurb'));
    expect(pushMock).toHaveBeenCalledTimes(1);
    expect(pushMock).toHaveBeenLastCalledWith(target);
    expect(viewed).toHaveBeenCalledTimes(1);
    expect(viewed).toHaveBeenLastCalledWith(TOKEN, 'synthetic-place-1');

    await fireEvent(button('View Cafe Uno'), 'accessibilityAction', { nativeEvent: { actionName: 'activate' } });
    expect(pushMock).toHaveBeenCalledTimes(2);
    expect(pushMock).toHaveBeenLastCalledWith(target);
    expect(viewed).toHaveBeenCalledTimes(2);
    expect(plan).not.toHaveBeenCalled();
    expect(openURL).not.toHaveBeenCalled();
    expect(why).not.toHaveBeenCalled();
  });

  it('does not offer actions that are unavailable, and the card falls back to search', async () => {
    await mount([{ type: 'place_cards', places: [BARE] }], null);
    expectSeparateAction(button('View Bar Dos'));
    expect(screen.queryByRole('button', { name: /to plan$/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Directions to/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Why am I seeing/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Data confidence/ })).toBeNull();
    await fireEvent(button('View Bar Dos'), 'accessibilityAction', { nativeEvent: { actionName: 'activate' } });
    expect(pushMock).toHaveBeenCalledWith({ pathname: '/search', params: { q: 'Bar Dos', type: 'places' } });
  });

  it('labels carry no ids or recommendation tokens', async () => {
    await mount([{ type: 'place_cards', places: [PLACE] }, { type: 'event_cards', events: [EVENT] } as CompassUiBlock]);
    for (const el of screen.getAllByRole('button')) {
      expect(String(el.props.accessibilityLabel ?? '')).not.toMatch(/synthetic-|recommendation-token/);
    }
  });
});

describe('CompassChatBlocks — event card actions', () => {
  it('Data confidence, Map and Why are separate from opening the event', async () => {
    await mount([{ type: 'event_cards', events: [EVENT] } as CompassUiBlock]);
    const open = button('View event Beach Meetup');
    for (const el of [
      open,
      button('Data confidence: Past listing. Tap to learn what this means.'),
      button('View Beach Meetup on map'),
      button('Why am I seeing Beach Meetup?'),
    ]) expectSeparateAction(el);

    await fireEvent.press(button('Data confidence: Past listing. Tap to learn what this means.'));
    await fireEvent.press(button('Close data confidence explanation'));
    await fireEvent.press(button('Why am I seeing Beach Meetup?'));
    await screen.findByText('Synthetic: near your saved cafes');
    await fireEvent.press(button('Close'));
    expect(pushMock).not.toHaveBeenCalled();
    expect(viewed).not.toHaveBeenCalled();

    await fireEvent(button('View event Beach Meetup'), 'accessibilityAction', { nativeEvent: { actionName: 'activate' } });
    expect(pushMock).toHaveBeenCalledTimes(1);
    expect(pushMock).toHaveBeenCalledWith('/event/synthetic-event-1');
    expect(viewed).toHaveBeenCalledWith('synthetic-recommendation-token-0002', 'synthetic-event-1');

    await fireEvent.press(button('View Beach Meetup on map'));
    expect(pushMock).toHaveBeenCalledTimes(2);
    expect(pushMock).toHaveBeenLastCalledWith({ pathname: '/map', params: expect.objectContaining({ focusId: 'synthetic-event-1' }) });
  });
});

it('keeps confidence content open until an explicit dismissal or accessibility escape', async () => {
  await mount([{ type: 'place_cards', places: [PLACE] }]);
  const name = 'Data confidence: Community reported. Tap to learn what this means.';
  const id = 'compass-confidence-synthetic-place-1-sheet';
  await fireEvent.press(button(name));
  await fireEvent.press(screen.getByTestId(id));
  expect(screen.getByTestId(id).props.accessibilityViewIsModal).toBe(true);
  await fireEvent(screen.getByTestId(id), 'accessibilityEscape');
  expect(screen.queryByTestId(id)).toBeNull();
  await fireEvent.press(button(name));
  // The modal isolates assistive focus. Touch can still reach its sibling backdrop.
  expect(screen.queryByTestId(id + '-backdrop')).toBeNull();
  await fireEvent.press(screen.getByTestId(id + '-backdrop', { includeHiddenElements: true }));
  expect(screen.queryByTestId(id)).toBeNull();
  expect(pushMock).not.toHaveBeenCalled();
  expect(viewed).not.toHaveBeenCalled();
});

it('withholds directions for non-finite and out-of-range coordinates', async () => {
  await mount([{ type: 'place_cards', places: [
    { ...PLACE, lat: Number.NaN }, { ...PLACE, id: 'b', lat: 94 }, { ...PLACE, id: 'c', lng: -184 },
  ] }]);
  expect(screen.queryAllByRole('button', { name: /Directions to/ })).toHaveLength(0);
  expect(openURL).not.toHaveBeenCalled();
});

it('does not announce a late map failure after the card is removed', async () => {
  const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
  let refuse!: () => void;
  openURL.mockReturnValueOnce(new Promise((_resolve, reject) => { refuse = () => reject(new Error('unavailable')); }));
  await mount([{ type: 'place_cards', places: [PLACE] }]);
  const pending = fireEvent.press(button('Directions to Cafe Uno'));
  await waitFor(() => expect(openURL).toHaveBeenCalledTimes(1));
  await screen.rerender(<CompassChatBlocks blocks={[]} />);
  await act(async () => { refuse(); });
  await pending;
  expect(announce).not.toHaveBeenCalled();
});

it.each([
  ['place', { type: 'place_cards', places: [PLACE] }, 'Why am I seeing Cafe Uno?'],
  ['event', { type: 'event_cards', events: [EVENT] }, 'Why am I seeing Beach Meetup?'],
])('returns focus to the %s card\'s Why button when its sheet closes', async (_, block, name) => {
  const focus = jest.mocked(moveAccessibilityFocusTo);
  await mount([block as unknown as CompassUiBlock]);
  await fireEvent.press(button(name));
  await screen.findByText('Synthetic: near your saved cafes');
  const find = (node: any): any => !node || typeof node === 'string' ? null
    : node.props?.onRequestClose ? node : (node.children ?? []).map(find).find(Boolean);
  const { onDismiss } = find(screen.container).props;
  await fireEvent.press(button('Got it'));
  await act(async () => { onDismiss?.(); });
  expect(focus.mock.calls.map(([node]) => (node as any).props.accessibilityLabel)).toEqual([name]);
});
