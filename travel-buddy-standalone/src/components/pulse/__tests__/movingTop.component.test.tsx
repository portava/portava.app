/**
 * The moving top of Pulse as a whole: it moves only where it may, a tap does what the card does, the words follow the
 * minute, and a serve that is drawn in two places is reported once.
 */
import React from 'react';
import { AccessibilityInfo, AppState, Text } from 'react-native';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { NavigationContext } from '@react-navigation/native';
import { PulseHero } from '../PulseHero.tsx';
import { FitsCard } from '../../PulseFits.tsx';
import { LivePulseCard } from '../../LivePulseCard.tsx';
import { LivePulseRail } from '../../LivePulseRail.tsx';
import { ServeOnce, useOutcomeOnce } from '../serveOnce.tsx';
import { useBeatMotion } from '../useBeatMotion.ts';
import { useMinuteClock } from '../useMinuteClock.ts';
import { activitiesAround, collectActivities, MINUTE } from '../cityBeat.ts';
import type { UseLivePulseResult } from '../../../hooks/useLivePulse.ts';
import type { LivePulseItem } from '../../../services/livePulse.ts';
import type { CityEvent } from '../../../types/models.ts';

const mockSetActive = jest.fn();
jest.mock('react-native-reanimated', () => ({
  __esModule: true,
  ...jest.requireActual('react-native-reanimated'),
  useFrameCallback: (step: (frame: { timeSincePreviousFrame: number }) => void) => { mockStep = step; return mockFrames; },
}));
let mockStep: (frame: { timeSincePreviousFrame: number }) => void = () => {};
const mockFrames = { setActive: (on: boolean) => { mockSetActive(on); }, isActive: false, callbackId: 1 };

let mockReduced = false;
jest.mock('../../../features/wall/hooks/useReducedMotionSetting.ts', () => ({
  ...jest.requireActual('../../../features/wall/hooks/useReducedMotionSetting.ts'), useReducedMotionSetting: () => mockReduced,
}));
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn() } }));

/** What each card would report, and the way to say "this one was seen". */
const mockSeen: Array<{ id: string; response?: string; publish?: (id: string, response: string) => Promise<unknown> }> = [];
jest.mock('../../../features/eventMenu/useVisibleEvent.ts', () => ({
  ...jest.requireActual('../../../features/eventMenu/useVisibleEvent.ts'),
  useVisibleEvent: (id: string, response?: string, publish?: (id: string, response: string) => Promise<unknown>) => {
    mockSeen.push({ id, response, publish });
    return { current: null };
  },
}));
const mockEvidence = jest.fn();
jest.mock('../../../services/eventMenuEvidence.ts', () => ({
  ...jest.requireActual('../../../services/eventMenuEvidence.ts'), recordCardEvidence: (...args: unknown[]) => mockEvidence(...args),
}));
jest.mock('../../../services/messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../../../services/messagingOwnerRequest.ts'),
  captureMessagingOwnerRequest: () => ({ ownerId: 'me', sessionId: 's', isCurrent: () => true, invalidate: () => {} }),
}));
const mockApi = jest.fn();
jest.mock('../../../services/ownedApiRequest.ts', () => ({
  ...jest.requireActual('../../../services/ownedApiRequest.ts'), fetchOwnedApi: (...args: unknown[]) => mockApi(...args),
}));

const NOW = Date.parse('2026-12-30T09:00:00Z');
const at = (minutes: number) => new Date(NOW + minutes * MINUTE).toISOString();
const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e', TOKEN = 'abcdefghijklmnopqrstuv';
const live = (id: string, minutes: number, more: Partial<LivePulseItem> = {}) => ({
  id, item_id: id, item_type: 'event', status_label: 'Upcoming', title: `Live ${id}`, subtitle: 'Ebisu', city: 'Tokyo', starts_at: at(minutes), ends_at: null,
  reason_labels: [], recommendationId: TOKEN, primary_action: { label: 'View', type: 'navigate_event' }, ...more,
}) as unknown as LivePulseItem;
const city = (id: string, minutes: number, more: Partial<CityEvent> = {}) => ({
  id, title: `Event ${id}`, startAt: at(minutes), city: 'Tokyo', timezone: 'Asia/Tokyo', attendeeCount: 3, evidenceResponse: `serve-${id}`, ...more,
}) as CityEvent;

const top = (items: LivePulseItem[], events: CityEvent[] = [], more: Partial<React.ComponentProps<typeof PulseHero>> = {}) => (
  <PulseHero activeCity="Tokyo" focused onChooseCity={() => {}} activities={activitiesAround(collectActivities(items, events), NOW)} now={NOW} zone="Asia/Tokyo"
    inSight calm={null} liveSession={SESSION} citySession="city-session" {...more}><Text>header</Text></PulseHero>
);

beforeEach(() => {
  jest.clearAllMocks();
  mockSeen.length = 0;
  mockReduced = false;
  mockEvidence.mockResolvedValue(true);
  mockApi.mockResolvedValue({ ok: true });
});

describe('what moves', () => {
  it('runs while the page is in front, and stops for good when it leaves', async () => {
    const view = await render(top([live('a', 10), live('b', 20)]));
    expect(mockSetActive).toHaveBeenLastCalledWith(true);
    await view.rerender(top([live('a', 10), live('b', 20)], [], { inSight: false }));
    expect(mockSetActive).toHaveBeenLastCalledWith(false);
    await view.rerender(top([live('a', 10), live('b', 20)]));
    expect(mockSetActive).toHaveBeenLastCalledWith(true);
    await view.unmount();
    expect(mockSetActive).toHaveBeenLastCalledWith(false);
  });

  it('leaves the rail alone while a ticket has the keyboard, so that this ticket stays where it is', async () => {
    const { result } = await renderHook(() => useBeatMotion(7, 390, true));
    const { offset, over } = result.current, written: number[] = [];
    let at = 0;
    Object.defineProperty(offset, 'value', { get: () => at, set: (next: number) => { at = next; written.push(next); } });
    mockStep({ timeSincePreviousFrame: 16 });
    expect(written).toHaveLength(1); // it drifts
    over.value = true;
    mockStep({ timeSincePreviousFrame: 16 });
    expect(written).toHaveLength(1); // it stands still
    over.value = false;
    mockStep({ timeSincePreviousFrame: 16 });
    expect(written).toHaveLength(2);
  });

  it('stops when another page is opened, and when the app goes to the background', async () => {
    const heard: Record<string, () => void> = {}, focus = { is: true };
    let state: (next: string) => void = () => {};
    const listen = jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, next: (value: string) => void) => { state = next; return { remove: () => {} }; }) as never);
    try {
      const navigation = { isFocused: () => focus.is, addListener: (name: string, tell: () => void) => { heard[name] = tell; return () => {}; } };
      const page = <NavigationContext.Provider value={navigation as never}>{top([live('a', 10)])}</NavigationContext.Provider>;
      await render(page);
      expect(mockSetActive).toHaveBeenLastCalledWith(true);
      focus.is = false;
      await act(async () => { heard.blur!(); });
      expect(mockSetActive).toHaveBeenLastCalledWith(false);
      focus.is = true;
      await act(async () => { heard.focus!(); });
      expect(mockSetActive).toHaveBeenLastCalledWith(true);
      await act(async () => { state('background'); });
      expect(mockSetActive).toHaveBeenLastCalledWith(false);
    } finally { listen.mockRestore(); }
  });

  it.each(['reduced motion', 'a screen reader'])('lies still with %s, and every ticket can still be swiped to', async why => {
    mockReduced = why === 'reduced motion';
    const reader = jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(why === 'a screen reader');
    try {
      await render(top([live('a', 10), live('b', 20), live('c', 200)]));
      await act(async () => {});
      expect(mockSetActive).toHaveBeenLastCalledWith(false);
      expect(screen.queryByTestId('beat-rail')).toBeNull();
      expect(screen.getByTestId('beat-rail-still').props.horizontal).toBe(true);
      expect(screen.getAllByRole('button', { name: /^Live / })).toHaveLength(3);
    } finally { reader.mockRestore(); }
  });

  it('draws every ticket once, also on the moving rail', async () => {
    await render(top([live('a', 10), live('b', 20), live('c', 200)], [city('a', 10), city('d', 30)]));
    expect(screen.getByTestId('beat-rail')).toBeTruthy();
    for (const title of ['Live a', 'Live b', 'Live c', 'Event d']) expect(screen.getAllByText(title)).toHaveLength(1);
    expect(screen.queryByText('Event a')).toBeNull();
  });
});

describe('a tap', () => {
  it('does what the main button of the Live Pulse card does', async () => {
    await render(top([live('a', 10)]));
    await fireEvent.press(screen.getByRole('button', { name: /^Live a/ }));
    const fromTicket = (router.push as jest.Mock).mock.calls;
    expect(fromTicket).toHaveLength(1);
    await render(<LivePulseCard item={live('a', 10)} sessionId={SESSION} />);
    await fireEvent.press(screen.getByRole('button', { name: /View/ }));
    expect(fromTicket[1]).toEqual(fromTicket[0]);
  });

  it('opens an event of the city list as its card does', async () => {
    const event = city('d', 30);
    await render(top([], [event]));
    await fireEvent.press(screen.getByRole('button', { name: /^Event d/ }));
    await render(<FitsCard ev={event} sessionId="city-session" />);
    await fireEvent.press(screen.getByRole('button', { name: /View event/ }));
    const [ticket, card] = (router.push as jest.Mock).mock.calls;
    expect(ticket[0]).toContain('/event/d');
    expect(card).toEqual(ticket);
  });

  it('says it all in one breath to a screen reader', async () => {
    await render(top([live('a', 15, { user_relationship: 'joined' } as Partial<LivePulseItem>)], [city('a', 15)]));
    expect(screen.getByRole('button', { name: /^Live a, Starts soon, In 15 min, .*Ebisu, You are going, 3 going, View$/ })).toBeTruthy();
  });
});

describe('the minute', () => {
  afterEach(() => jest.useRealTimers());
  function Clock({ active }: { active: boolean }) { return <Text testID="clock">{useMinuteClock(active) - NOW}</Text>; }
  const shown = () => Number(screen.getByTestId('clock').props.children);

  it('turns on the minute, stands still behind another page, and is right again on return', async () => {
    jest.useFakeTimers({ now: NOW + 20_000 });
    const view = await render(<Clock active />);
    expect(shown()).toBe(20_000);
    await act(async () => { jest.advanceTimersByTime(39_000); });
    expect(shown()).toBe(20_000);
    await act(async () => { jest.advanceTimersByTime(1_000); });
    expect(shown()).toBe(MINUTE);
    await act(async () => { jest.advanceTimersByTime(MINUTE); });
    expect(shown()).toBe(2 * MINUTE);
    await view.rerender(<Clock active={false} />);
    await act(async () => { jest.advanceTimersByTime(5 * MINUTE + 5_000); });
    expect(shown()).toBe(2 * MINUTE);
    await view.rerender(<Clock active />);
    expect(shown()).toBe(7 * MINUTE + 5_000);
  });
});

describe('one report for one serve', () => {
  const reporting = (id: string) => {
    // The last drawing of each place: what it would report now.
    const last = new Map<string, (typeof mockSeen)[number]>();
    mockSeen.filter(one => one.id === id).slice(-2).forEach((one, i) => last.set(`${i}`, one));
    return [...last.values()];
  };

  it('an event of the city list, at the top and as a card below', async () => {
    const event = city('d', 30);
    await render(<ServeOnce>{top([], [event])}<FitsCard ev={event} sessionId="city-session" /></ServeOnce>);
    const [first, second] = reporting('d');
    expect([first!.response, second!.response]).toEqual(['serve-d', 'serve-d']);
    await act(async () => { await first!.publish!('d', 'serve-d'); });
    expect(mockEvidence).toHaveBeenCalledTimes(1);
    expect(reporting('d').filter(one => one.response)).toHaveLength(1);
    // One that was on its way at that moment does not report either.
    await act(async () => { await second!.publish!('d', 'serve-d'); });
    expect(mockEvidence).toHaveBeenCalledTimes(1);
  });

  it('the next answer of the server is reported again', async () => {
    const page = (event: CityEvent) => <ServeOnce>{top([], [event])}<FitsCard ev={event} sessionId="city-session" /></ServeOnce>;
    const view = await render(page(city('d', 30)));
    await act(async () => { await reporting('d')[0]!.publish!('d', 'serve-d'); });
    await view.rerender(page(city('d', 30, { evidenceResponse: 'serve-2' })));
    expect(reporting('d').map(one => one.response)).toEqual(['serve-2', 'serve-2']);
  });

  it('a report that failed leaves the serve open for the other place', async () => {
    mockEvidence.mockResolvedValue(false);
    await render(<ServeOnce>{top([], [city('d', 30)])}<FitsCard ev={city('d', 30)} sessionId="city-session" /></ServeOnce>);
    await act(async () => { await reporting('d')[0]!.publish!('d', 'serve-d'); });
    expect(reporting('d').map(one => one.response)).toEqual(['serve-d', 'serve-d']);
  });

  it('an item of Live Pulse, at the top and as a card below', async () => {
    const items = [live('a', 10)];
    const pulse = { items, sessionId: SESSION, loading: false, error: null, refresh: jest.fn(), dismiss: jest.fn(), changeContext: jest.fn() } as unknown as UseLivePulseResult;
    await render(<ServeOnce>{top(items)}<LivePulseRail pulse={pulse} cityPickerInHeader /></ServeOnce>);
    const [first] = reporting('a');
    expect(reporting('a').map(one => one.response)).toEqual([TOKEN, TOKEN]);
    await act(async () => { await first!.publish!('a', TOKEN); });
    expect(mockApi).toHaveBeenCalledTimes(1);
    expect(mockApi.mock.calls[0]![1].body).toEqual({ item_id: 'a', recommendation_id: TOKEN, session_id: SESSION, surface: 'live_pulse' });
    expect(reporting('a').filter(one => one.response)).toHaveLength(1);
  });

  it('a button that did its work at the top does not report it once more from the card', async () => {
    function Two() { const top = useOutcomeOnce(), card = useOutcomeOnce(); return <Text testID="answers">{[top('a going'), card('a going'), card('a saved')].join()}</Text>; }
    const twice = await render(<ServeOnce><Two /></ServeOnce>);
    expect(twice.getByTestId('answers').props.children).toBe('true,false,true');
    await twice.unmount();
    expect((await render(<Two />)).getByTestId('answers').props.children).toBe('true,true,true');
  });

  it('alone, a card reports for itself as it always did', async () => {
    await render(<FitsCard ev={city('d', 30)} sessionId="city-session" />);
    expect(reporting('d')[0]).toMatchObject({ response: 'serve-d', publish: undefined });
  });
});

describe('while nothing is on the line', () => {
  it('says why and offers one thing to do', async () => {
    const press = jest.fn();
    await render(top([], [], { calm: { title: 'City events are not loading', text: 'Check your connection and try again.', action: { label: 'Try again', onPress: press } } }));
    expect(screen.getByText('City events are not loading')).toBeTruthy();
    expect(screen.queryByTestId('beat-rail')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(press).toHaveBeenCalledTimes(1);
  });
});

describe('Live Pulse below the moving top', () => {
  const pulse = (items: LivePulseItem[]) => ({ items, sessionId: SESSION, loading: false, error: null, refresh: jest.fn(), dismiss: jest.fn(), changeContext: jest.fn() }) as unknown as UseLivePulseResult;

  it('begins with what the top does not show', async () => {
    const trip = live('t', 0, { item_type: 'trip', title: 'A trip', primary_action: { label: 'Open trip', type: 'navigate_trip' } } as Partial<LivePulseItem>);
    await render(<LivePulseRail pulse={pulse([live('a', 10), trip])} above={new Set(['a'])} cityPickerInHeader />);
    const names = screen.getAllByText(/^(Live a|A trip)$/).map(one => one.props.children);
    expect(names).toEqual(['A trip', 'Live a']);
  });

  it('is closed at first when it could only repeat the top, and opens with all its cards', async () => {
    await render(<LivePulseRail pulse={pulse([live('a', 10)])} above={new Set(['a'])} cityPickerInHeader />);
    expect(screen.queryByText('Live a')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Live Pulse' }));
    expect(screen.getByText('Live a')).toBeTruthy();
  });
});
