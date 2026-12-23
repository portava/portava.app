/**
 * CompassPicksSection + CompassFeedbackMenu — a pick's explanation, main action
 * and feedback menu work without opening the whole card.
 *
 * Accessibility inventory (reviewed checker at e4c0705cf): A11Y-08. The pick card
 * (line 175) was one Pressable around More options (CompassFeedbackMenu 227), the
 * explanation pill (242) and the action button (261).
 *
 * Uses the same local harness as the visibility suite: a retained, signed page
 * from a mocked feed, a local sign-in, and fetchOwnedApi as the only way out.
 *
 * Checks:
 *  - the title, More options, the explanation and the action are separate stops;
 *  - the explanation opens Why for this pick only and never navigates or sends feedback;
 *  - the action button opens the pick once and names where it goes (View event,
 *    View); what each button does is pinned in CompassPicksSection.buttons;
 *  - the title opens the pick by touch on the card and by the screen-reader action;
 *  - feedback goes to the pick whose menu was opened, never its neighbour;
 *  - Cancel, the tap-away layer, system back and the escape gesture send nothing;
 *  - the outcome toast is said to a screen reader;
 *  - feedback, Why and dismissal never save, add, follow or navigate;
 *  - labels carry no ids or recommendation tokens.
 */
import React from 'react';
import { AccessibilityInfo, AppState, Platform } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { expectSeparateAction } from '../../../__fixtures__/accessibilityGroup.ts';
import { CompassPicksSection } from '../CompassPicksSection.tsx';
import { useCompassFeed } from '../../../hooks/compass/useCompassFeed.ts';
import { fetchOwnedApi } from '../../../services/ownedApiRequest.ts';
import { moveAccessibilityFocusTo } from '../../../platform/input-assistance/components/a11yFocus.ts';
import { _resetMenuAnnouncementsForTests } from '../../interaction/menuAnnouncements.ts';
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

// NOTE: replace only the native focus bridge.
jest.mock('../../../platform/input-assistance/components/a11yFocus.ts', () => ({
  ...jest.requireActual('../../../platform/input-assistance/components/a11yFocus.ts'),
  moveAccessibilityFocusTo: jest.fn(() => true),
}));

const post = jest.mocked(fetchOwnedApi);
const analytics = jest.mocked(postCompassAnalyticsEvent);
const push = jest.mocked(router.push);
const initialObserver = globalThis.IntersectionObserver;
const initialState = AppState.currentState;
const base = process.env.EXPO_PUBLIC_API_BASE_URL;
const ok = { ok: true, status: 204, json: async () => ({}) };

const EVENT = { id: 'synthetic-event-a', type: 'event', title: 'Night market', category: 'food',
  reason: 'Popular with food lovers nearby', recommendationToken: 'a'.repeat(36) };
const GEM = { id: 'gem:synthetic-cafe', type: 'hidden_gem', title: 'Cafe', category: 'food',
  recommendationToken: 'b'.repeat(36), data: { id: 'synthetic-cafe' } };

function login(session: string) {
  seedObservedOwnerSession('alice', session);
  setDiscoveryViewerFromSession('alice');
}
function page(items: Array<Record<string, unknown>> = [EVENT, GEM]) {
  jest.mocked(useCompassFeed).mockReturnValue({
    owner: captureMessagingOwnerRequest(), compassEnabled: true, loading: false, refreshing: false,
    fallback: false, error: null, refresh: jest.fn(), refreshIfStale: jest.fn(),
    data: { sections: [{ name: 'compass_picks', total: items.length, items }], nextCursor: null, fallback: false },
  } as never);
}
const button = (name: string) => screen.getByRole('button', { name });
/** Paths posted, apart from rank visibility, which only the visibility suite drives. */
const posted = () => post.mock.calls.map((c) => c[0]);
/** The nearest host that handles a touch, walking up from an element. */
function touchTarget(el: ReturnType<typeof screen.getByText>) {
  let node: typeof el | null = el;
  while (node && !node.props.onClick && !node.props.onResponderRelease) node = node.parent;
  if (!node) throw new Error('no touch target');
  return node;
}
function hostWith(prop: string) {
  const stack: unknown[] = [screen.container]; // the Why sheet is a sibling of the section
  while (stack.length) {
    const node = stack.pop() as { props?: Record<string, unknown>; children?: unknown[] } | string | null;
    if (!node || typeof node === 'string') continue;
    if (typeof node.props?.[prop] === 'function') return node as Parameters<typeof fireEvent>[0];
    stack.push(...(node.children ?? []));
  }
  throw new Error(`No host with ${prop}`);
}
/** Choose Why in an open menu, then let iOS report that the menu has gone. */
async function chooseWhy() {
  const dismissed = (hostWith('onRequestClose') as unknown as { props: { onDismiss?: () => void } }).props.onDismiss;
  await fireEvent.press(button('Why am I seeing this?'));
  if (Platform.OS === 'ios') await act(async () => { dismissed?.(); });
}
function expectNoSaveAddFollowOrFeedback() {
  for (const path of posted()) {
    expect(path).not.toMatch(/feedback|follow|save|plan|trip|rsvp|join|report/i);
  }
}

beforeEach(() => {
  jest.useFakeTimers();
  _resetMenuAnnouncementsForTests();
  jest.mocked(moveAccessibilityFocusTo).mockClear();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  AppState.currentState = 'active';
  post.mockReset().mockResolvedValue(ok as never);
  analytics.mockClear();
  push.mockClear();
  _resetReportedOutcomes();
  globalThis.IntersectionObserver = class {
    observe() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
  login('a1');
  page();
});
afterEach(() => {
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = base;
  globalThis.IntersectionObserver = initialObserver;
  AppState.currentState = initialState;
  disposeObservedOwnerSession();
  _resetDiscoveryViewerScopeForTests();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('CompassPicksSection — separate pick actions', () => {
  it('offers the title, More options, the explanation and the action as separate stops', async () => {
    await render(<CompassPicksSection city="Paris" enabled />);
    const title = button('Night market');
    expect(title.props.accessibilityHint).toBe('Opens the event');
    expect(button('Cafe').props.accessibilityHint).toBe('Opens the hidden gem');
    for (const el of [
      title,
      button('Why am I seeing Night market? Popular with food lovers nearby'),
      button('View event Night market'),
      screen.getAllByRole('button', { name: 'More options' })[0]!,
      button('Why am I seeing Cafe? Recommended for you'),
      button('View Cafe'),
    ]) expectSeparateAction(el);
    for (const el of screen.getAllByRole('button')) {
      expect(String(el.props.accessibilityLabel ?? '')).not.toMatch(/synthetic-|aaaa|bbbb/);
    }
  });

  it('the explanation opens Why for this pick only, and never navigates or sends feedback', async () => {
    await render(<CompassPicksSection city="Paris" enabled />);
    await fireEvent.press(button('Why am I seeing Cafe? Recommended for you'));
    await act(async () => {});
    expect(posted()).toEqual(['/api/compass/why/' + GEM.recommendationToken]);
    expect(push).not.toHaveBeenCalled();
    expect(analytics).not.toHaveBeenCalled();
    await fireEvent.press(button('Close'));
    expect(screen.queryByRole('button', { name: 'Got it' })).toBeNull();
    expect(push).not.toHaveBeenCalled();
    expectNoSaveAddFollowOrFeedback();
  });

  it('the action button opens this pick once and records the tap, as before', async () => {
    await render(<CompassPicksSection city="Paris" enabled />);
    await fireEvent.press(button('View event Night market'));
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith('/event/synthetic-event-a');
    expect(analytics).toHaveBeenCalledTimes(1);
    expect(analytics).toHaveBeenCalledWith(expect.objectContaining({ event_name: 'compass_card_tapped', item_id: 'synthetic-event-a' }),
      expect.objectContaining({ sessionId: 'a1' }));
    // "View event" opens the event; joining happens there, under its rules.
    expect(posted()).toEqual(['/api/compass/outcomes']);
  });

  it('the title opens the pick by the screen-reader action and the card by touch, with no tap event', async () => {
    await render(<CompassPicksSection city="Paris" enabled />);
    await fireEvent(button('Cafe'), 'accessibilityAction', { nativeEvent: { actionName: 'activate' } });
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenLastCalledWith('/gems/synthetic-cafe');
    // A touch on the card body still opens it.
    push.mockClear();
    await fireEvent.press(touchTarget(button('Night market')));
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith('/event/synthetic-event-a');
    expect(analytics).not.toHaveBeenCalled();
    expectNoSaveAddFollowOrFeedback();
  });
});

describe('CompassFeedbackMenu in a pick — target and dismissal', () => {
  it('sends feedback for the pick whose menu was opened, and says the outcome, refused or accepted', async () => {
    const announce = jest.mocked(AccessibilityInfo.announceForAccessibilityWithOptions).mockClear();
    await render(<CompassPicksSection city="Paris" enabled />);

    // Refused: an empty receipt is not an update.
    await fireEvent.press(screen.getAllByRole('button', { name: 'More options' })[1]!);
    await fireEvent.press(button('More like this'));
    await act(async () => {});
    expect(posted()).toEqual(['/api/compass/feedback']);
    expect(post.mock.calls[0]![1]).toEqual(expect.objectContaining({
      body: expect.objectContaining({ action: 'show_more', recommendationId: GEM.recommendationToken, servedItemId: GEM.id }),
    }));
    await act(async () => { jest.advanceTimersByTime(1500); });
    expect(announce).toHaveBeenLastCalledWith('Could not update your picks. Try again.', { queue: true });
    expect(analytics).not.toHaveBeenCalled();
    await act(async () => { jest.advanceTimersByTime(3000); });

    // Accepted.
    post.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ updated: true }) } as never);
    await fireEvent.press(screen.getAllByRole('button', { name: 'More options' })[1]!);
    await fireEvent.press(button('More like this'));
    await act(async () => {});
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[1]![1]).toEqual(expect.objectContaining({
      body: expect.objectContaining({ action: 'show_more', recommendationId: GEM.recommendationToken, servedItemId: GEM.id }),
    }));
    await act(async () => { jest.advanceTimersByTime(1500); });
    expect(announce).toHaveBeenLastCalledWith('Got it — showing more like this', { queue: true });
    expect(analytics).toHaveBeenCalledTimes(1);
    expect(analytics).toHaveBeenCalledWith(expect.objectContaining({ event_name: 'compass_feedback_submitted' }), expect.anything());
    expect(push).not.toHaveBeenCalled();
    expect(screen.getByText('Night market')).toBeTruthy();
    expect(screen.getByText('Cafe')).toBeTruthy();
  });

  it('Cancel, the tap-away layer, system back and the escape gesture close the menu and send nothing', async () => {
    await render(<CompassPicksSection city="Paris" enabled />);
    const more = () => screen.getAllByRole('button', { name: 'More options' })[0]!;
    const isOpen = () => screen.queryByText('Feedback') !== null;

    await fireEvent.press(more());
    expect(isOpen()).toBe(true);
    await fireEvent.press(button('Cancel'));
    expect(isOpen()).toBe(false);

    await fireEvent.press(more());
    await fireEvent.press(hostWith('onAccessibilityEscape'));          // tap-away layer
    expect(isOpen()).toBe(false);

    await fireEvent.press(more());
    await fireEvent(hostWith('onRequestClose'), 'requestClose');       // Android back
    expect(isOpen()).toBe(false);

    await fireEvent.press(more());
    await fireEvent(hostWith('onAccessibilityEscape'), 'accessibilityEscape'); // VoiceOver escape
    expect(isOpen()).toBe(false);

    await act(async () => {});
    expect(post).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    expect(analytics).not.toHaveBeenCalled();
    expect(screen.getByText('Night market')).toBeTruthy();
    expect(screen.getByText('Cafe')).toBeTruthy();
  });

  it('Why from the menu explains this pick and never saves, adds, follows or navigates', async () => {
    await render(<CompassPicksSection city="Paris" enabled />);
    await fireEvent.press(screen.getAllByRole('button', { name: 'More options' })[0]!);
    await chooseWhy();
    await act(async () => {});
    expect(posted()).toEqual(['/api/compass/why/' + EVENT.recommendationToken]);
    await fireEvent.press(button('Got it'));
    expect(push).not.toHaveBeenCalled();
    expect(analytics).not.toHaveBeenCalled();
    expectNoSaveAddFollowOrFeedback();
  });

  it('a refused dismissal brings the pick back and opens nothing', async () => {
    let finish!: (value: unknown) => void;
    post.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }) as never);
    await render(<CompassPicksSection city="Paris" enabled />);
    await fireEvent.press(screen.getAllByRole('button', { name: 'More options' })[0]!);
    await fireEvent.press(button('Not now'));
    expect(screen.queryByText('Night market')).toBeNull();
    await act(async () => finish({ ...ok, ok: false, status: 503 }));
    expect(screen.getByText('Night market')).toBeTruthy();
    expect(push).not.toHaveBeenCalled();
    expect(analytics).not.toHaveBeenCalled();
  });
});

describe.each(['ios', 'android'] as const)('screen reader focus after a Compass sheet closes on %s', (os) => {
  const native = Platform.OS;
  // One pick, so More options names a single button. (Comparing hosts prints the whole tree.)
  beforeEach(() => { Platform.OS = os; page([GEM]); });
  afterEach(() => { Platform.OS = native; });
  const focus = jest.mocked(moveAccessibilityFocusTo);
  const focused = () => focus.mock.calls.map(([node]) => (node as { props: { accessibilityLabel: string } }).props.accessibilityLabel);
  /** Close with `name`, then deliver what the platform reports once the sheet has gone. */
  async function closeWith(name: string) {
    const dismissed = (hostWith('onRequestClose') as unknown as { props: { onDismiss?: () => void } }).props.onDismiss;
    await fireEvent.press(button(name));
    expect(focus).not.toHaveBeenCalled();
    if (os === 'ios') await act(async () => { dismissed?.(); });
    else await act(async () => { jest.advanceTimersByTime(1800); });
  }
  const more = () => button('More options');

  it('returns to More options after Cancel', async () => {
    await render(<CompassPicksSection city="Paris" enabled />);
    await fireEvent.press(more());
    await closeWith('Cancel');
    expect(focused()).toEqual(['More options']);
  });

  it('returns to More options after feedback, then says the outcome', async () => {
    const announce = jest.mocked(AccessibilityInfo.announceForAccessibilityWithOptions).mockClear();
    post.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ updated: true }) } as never);
    await render(<CompassPicksSection city="Paris" enabled />);
    await fireEvent.press(more());
    await closeWith('More like this');
    expect(focused()).toEqual(['More options']);
    expect(announce).not.toHaveBeenCalled();
    await act(async () => { jest.advanceTimersByTime(1500); });
    expect(announce).toHaveBeenCalledWith('Got it — showing more like this', { queue: true });
  });

  it('returns from Why to the control that opened it', async () => {
    await render(<CompassPicksSection city="Paris" enabled />);
    const pill = 'Why am I seeing Cafe? Recommended for you';
    await fireEvent.press(button(pill));
    await closeWith('Got it');
    expect(focused()).toEqual([pill]);

    focus.mockClear();
    await fireEvent.press(more());
    await chooseWhy();
    await closeWith('Close');
    expect(focused()).toEqual(['More options']);
  });
});

describe.each(['ios', 'android'] as const)('a pick that leaves the list on %s', (os) => {
  const native = Platform.OS;
  const focus = jest.mocked(moveAccessibilityFocusTo);
  const announce = jest.mocked(AccessibilityInfo.announceForAccessibilityWithOptions);
  beforeEach(() => { Platform.OS = os; announce.mockClear(); });
  afterEach(() => { Platform.OS = native; });
  const later = () => act(async () => { jest.advanceTimersByTime(4000); });
  const targets = () => focus.mock.calls.map(([node]) => (node as { props: { accessibilityLabel: string } }).props.accessibilityLabel);

  it('moves focus to the next pick, then says what happened', async () => {
    post.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ updated: true }) } as never);
    await render(<CompassPicksSection city="Paris" enabled />);
    await fireEvent.press(screen.getAllByRole('button', { name: 'More options' })[0]!);
    await fireEvent.press(button('Hide this'));
    expect(screen.queryByText('Night market')).toBeNull();
    await later();
    expect(targets()).toEqual(['More options']);
    expect(announce.mock.calls).toEqual([['This item will be hidden', { queue: true }]]);
    expect(announce.mock.invocationCallOrder[0]).toBeGreaterThan(focus.mock.invocationCallOrder[0]!);
  });

  it('moves focus to the heading after the last pick', async () => {
    post.mockResolvedValue({ ok: true, status: 200, json: async () => ({ updated: true }) } as never);
    await render(<CompassPicksSection city="Paris" enabled />);
    while (screen.queryAllByRole('button', { name: 'More options' }).length) {
      focus.mockClear();
      await fireEvent.press(screen.getAllByRole('button', { name: 'More options' })[0]!);
      await fireEvent.press(button('Hide this'));
      await later();
    }
    expect(focus.mock.calls.map(([node]) => (node as any).props.children)).toEqual(['Compass Picks']);
  });

  it('says so when a refused change brings the pick back', async () => {
    post.mockResolvedValueOnce({ ...ok, ok: false, status: 503 } as never);
    await render(<CompassPicksSection city="Paris" enabled />);
    await fireEvent.press(screen.getAllByRole('button', { name: 'More options' })[0]!);
    await fireEvent.press(button('Not now'));
    await later();
    expect(screen.getByText('Night market')).toBeTruthy();
    expect(announce.mock.calls).toEqual([['Could not update your picks. Try again.', { queue: true }]]);
  });
});

it('opens Why from the menu only after iOS has closed the menu, and again for the next pick', async () => {
  await render(<CompassPicksSection city="Paris" enabled />);
  await fireEvent.press(screen.getAllByRole('button', { name: 'More options' })[0]!);
  const dismissed = (hostWith('onRequestClose') as unknown as { props: { onDismiss?: () => void } }).props.onDismiss;
  await fireEvent.press(button('Why am I seeing this?'));
  expect(screen.queryByRole('button', { name: 'Got it' })).toBeNull();
  await act(async () => { dismissed?.(); });
  await fireEvent.press(button('Got it'));
  await fireEvent.press(screen.getAllByRole('button', { name: 'More options' })[1]!);
  await chooseWhy();
  expect(posted()).toEqual([EVENT, GEM].map(item => '/api/compass/why/' + item.recommendationToken));
  expect(button('Got it')).toBeTruthy();
});

describe('the same picks under new receipts', () => {
  const PLACE = { id: 'place:synthetic-bistro', type: 'place', title: 'Bistro', category: 'food', recommendationToken: 'c'.repeat(36) };
  const OTHER_PLACE = { id: 'place:synthetic-bakery', type: 'place', title: 'Bakery', category: 'food', recommendationToken: 'd'.repeat(36) };
  const again = (items: Array<{ recommendationToken: string }>) => items.map((item, i) => ({ ...item, recommendationToken: String(i + 1).repeat(36) }));
  const pairs = [['events and gems', [EVENT, GEM]], ['places', [PLACE, OTHER_PLACE]]] as const;
  async function mount(items: ReadonlyArray<typeof PLACE | typeof EVENT>) {
    page([...items]);
    const view = await render(<CompassPicksSection city="Paris" enabled />);
    return async () => { page(again([...items])); await view.rerender(<CompassPicksSection city="Paris" enabled />); };
  }
  const targets = () => jest.mocked(moveAccessibilityFocusTo).mock.calls.map(([node]) => (node as any).props.accessibilityLabel ?? (node as any).props.children);

  it.each(pairs)('keep an open menu of %s, which then sends the new receipt', async (_name, items) => {
    const refresh = await mount(items);
    await fireEvent.press(screen.getAllByRole('button', { name: 'More options' })[0]!);
    await refresh();
    expect(screen.queryByText('Feedback')).toBeTruthy();
    await fireEvent.press(button('More like this'));
    await act(async () => {});
    expect(post.mock.calls.filter(([path]) => path === '/api/compass/feedback').map(([, sent]) => (sent as any).body)).toEqual([
      expect.objectContaining({ action: 'show_more', recommendationId: '1'.repeat(36), servedItemId: items[0]!.id })]);
  });

  it.each(pairs)('keep the buttons of %s that a screen reader may be on', async (_name, items) => {
    const refresh = await mount(items);
    const before = screen.getAllByRole('button');
    await refresh();
    const after = screen.getAllByRole('button');
    expect(after.map((el, i) => (el === before[i] ? 'same' : el.props.accessibilityLabel))).toEqual(before.map(() => 'same'));
  });

  it.each([
    ...pairs.map(([name, items]) => [name, items, 'More options'] as const),
    ['the last event', [EVENT], 'Compass Picks'] as const, ['the last place', [PLACE], 'Compass Picks'] as const,
  ])('move focus on after hiding from a menu opened before: %s', async (_name, items, target) => {
    post.mockResolvedValue({ ok: true, status: 200, json: async () => ({ updated: true }) } as never);
    const refresh = await mount(items);
    await fireEvent.press(screen.getAllByRole('button', { name: 'More options' })[0]!);
    await refresh();
    await fireEvent.press(button('Not interested'));
    await act(async () => { jest.advanceTimersByTime(4000); });
    expect(screen.queryByText(items[0]!.title)).toBeNull();
    expect(targets()).toEqual([target]);
  });

  it('a press that began on the old page does nothing, and the next one opens the pick under its new receipt', async () => {
    const refresh = await mount([EVENT, GEM]);
    const names = ['View event Night market', 'Why am I seeing Night market? Popular with food lovers nearby'];
    const at = (name: string) => screen.getAllByRole('button', { name })[0]!;
    const card = () => touchTarget(at('Night market'));
    for (const target of [...names.map(name => () => at(name)), card]) await fireEvent(target(), 'pressIn');
    await refresh();
    for (const target of [...names.map(name => () => at(name)), card]) await fireEvent.press(target());
    await act(async () => {});
    expect(push).not.toHaveBeenCalled();
    expect(analytics).not.toHaveBeenCalled();
    expect(posted()).toEqual([]);
    expect(screen.queryByText('Feedback')).toBeNull();

    await fireEvent(at(names[0]!), 'pressIn');
    await fireEvent.press(at(names[0]!));
    expect(push.mock.calls).toEqual([['/event/synthetic-event-a']]);
    expect(post.mock.calls.map(([path, sent]) => [path, (sent as any).body.recommendationId])).toEqual([['/api/compass/outcomes', '1'.repeat(36)]]);
  });

  it('a press that was given up on the old page does not cost the next screen reader activation', async () => {
    const refresh = await mount([EVENT, GEM]);
    await fireEvent(button('View event Night market'), 'pressIn');
    await fireEvent(button('View event Night market'), 'pressOut');
    await act(async () => { jest.advanceTimersByTime(200); });
    await refresh();
    await fireEvent.press(button('View event Night market')); // no press-in: how a screen reader activates it
    expect(push).toHaveBeenCalledTimes(1);
  });
});
