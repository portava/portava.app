/**
 * The approach to a meetup is read every three seconds, and each read asks the
 * sign-in service. A read that gets no answer must not end the approach or the
 * Buddy's own sharing; a refusal must.
 */
import React from 'react';
import { AppState } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import * as Location from 'expo-location';
import { ApproachPanel } from '../ApproachPanel.tsx';
import { approachAction, type BuddyBooking } from '../../../services/rentABuddy.ts';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';

const mockFocus: { leave?: () => void; enter?: () => void } = {};
// NOTE: only the focus event is replaced; the panel is on screen unless a test leaves it.
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'),
  useFocusEffect: (start: () => undefined | (() => void)) => jest.requireActual('react').useEffect(() => {
    let stop = start();
    mockFocus.leave = () => { stop?.(); stop = undefined; };
    mockFocus.enter = () => { stop = start(); };
    return () => stop?.();
  }, [start]) }));
jest.mock('../../../services/rentABuddy.ts', () => ({ ...jest.requireActual('../../../services/rentABuddy.ts'), approachAction: jest.fn() }));
jest.mock('expo-location', () => ({ ...jest.requireActual('expo-location'),
  requestForegroundPermissionsAsync: jest.fn(async () => ({ status: 'granted' })), watchPositionAsync: jest.fn() }));

const NOW = Date.parse('2026-12-22T10:00:00Z');
const booking = { id: 'b', travelerId: 't', viewerIsTraveler: false, startsAt: new Date(NOW).toISOString(), durationH: 2, city: 'Lisbon' } as BuddyBooking;
const act_ = approachAction as jest.Mock;
const unanswered = { ok: false, error: 'degraded_unavailable', httpStatus: 503 };
const ticks = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const grant = () => ({ ok: true, data: { state: 'current', grant: 'g', expiresAt: new Date(NOW + 60_000).toISOString(),
  validUntil: new Date(NOW + 30_000).toISOString(), measuredAt: new Date(NOW).toISOString(), latitude: 1, longitude: 2, accuracy: 10 } });
let remove: jest.Mock;

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
  remove = jest.fn();
  (Location.watchPositionAsync as jest.Mock).mockReset().mockResolvedValue({ remove });
  act_.mockReset().mockResolvedValue(grant());
});
afterEach(() => { jest.useRealTimers(); });

async function sharing() {
  await render(<ApproachPanel booking={booking} />);
  await ticks(0);
  await fireEvent.press(screen.getByText('Share while this screen is open'));
  await ticks(0);
  expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);
}

it('reads and sends that get no answer leave the approach and the sharing running', async () => {
  await sharing();
  act_.mockResolvedValue(unanswered);
  await act(async () => { await (Location.watchPositionAsync as jest.Mock).mock.calls[0][1]({ coords: { latitude: 1, longitude: 2, accuracy: 5 }, timestamp: NOW }); });
  await ticks(9_000);
  expect(remove).not.toHaveBeenCalled();
  expect(screen.getByText('Open current position in Maps')).toBeTruthy();
  expect(screen.getByText('Stop approach sharing')).toBeTruthy();
  expect(screen.getByText('Could not refresh the approach. Trying again.')).toBeTruthy();
  await ticks(24_000); // the position is over 30 seconds old
  expect(screen.queryByText('Open current position in Maps')).toBeNull();
  expect(remove).not.toHaveBeenCalled();
  await ticks(30_000); // the grant itself has ended
  expect(remove).toHaveBeenCalled();
  expect(screen.queryByText('Stop approach sharing')).toBeNull();
});

it('a read without an answer does not end them on a phone that is an hour ahead either', async () => {
  jest.setSystemTime(NOW + 3_600_000);
  act_.mockResolvedValue({ ok: true, data: { ...grant().data, secondsRemaining: 60 } });
  await sharing();
  act_.mockResolvedValue(unanswered);
  await ticks(57_000);
  expect(remove).not.toHaveBeenCalled();
  expect(screen.getByText('Stop approach sharing')).toBeTruthy();
  await ticks(6_000); // the grant itself has ended
  expect(remove).toHaveBeenCalled();
});

it('a refusal ends both at once', async () => {
  await sharing();
  act_.mockResolvedValue({ ok: false, error: 'forbidden', httpStatus: 403 });
  await ticks(3_000);
  expect(remove).toHaveBeenCalled();
  expect(screen.queryByText('Open current position in Maps')).toBeNull();
  expect(screen.getByText('Approach sharing is unavailable. Use the agreed meeting point.')).toBeTruthy();
});

it('an answer that takes longer than the three seconds between reads still counts', async () => {
  act_.mockImplementation(() => new Promise((yes) => { setTimeout(() => yes(grant()), 4_000); }));
  await render(<ApproachPanel booking={booking} />);
  await ticks(4_500);
  expect(screen.getByText('Open current position in Maps')).toBeTruthy();
});

describe('Stop is always usable', () => {
  let toState: (state: string) => Promise<void>;
  beforeEach(() => {
    const heard = jest.spyOn(AppState, 'addEventListener');
    toState = (state) => act(async () => {
      Object.defineProperty(AppState, 'currentState', { value: state, configurable: true });
      for (const [name, handler] of heard.mock.calls) if (name === 'change') (handler as (s: string) => void)(state);
    });
  });
  afterEach(() => { jest.restoreAllMocks(); });
  const stops = () => act_.mock.calls.filter(([, action]) => action === 'stop').length;
  /** Every action but reads waits until it is released. */
  function hold(action: string) {
    let release!: (answer: unknown) => void;
    const answer = new Promise((yes) => { release = yes; });
    act_.mockImplementation((_id, asked) => (asked === action ? answer : Promise.resolve(grant())));
    return release;
  }

  it.each([['fails', { ok: false, error: 'network_error' }], ['worked', { ok: true, data: { state: 'stopped' } }]] as const)(
    'when the answer that it %s comes while the app is away', async (how, answer) => {
      const release = hold('stop');
      await render(<ApproachPanel booking={booking} />);
      await ticks(0);
      await fireEvent.press(screen.getByText('Stop approach sharing'));
      await toState('background');
      await act(async () => { release(answer); });
      await toState('active');
      await ticks(0);
      if (how === 'worked') { expect(screen.queryByText('Retry stopping the grant')).toBeNull(); return; }
      await fireEvent.press(screen.getByText('Retry stopping the grant'));
      expect(stops()).toBe(2);
    });

  it('an offer whose answer comes while the app is away does not block it', async () => {
    const release = hold('offer');
    act_.mockResolvedValueOnce({ ok: true, data: { state: 'off' } });
    await render(<ApproachPanel booking={booking} />);
    await ticks(0);
    await fireEvent.press(screen.getByText('Offer location sharing'));
    await toState('background');
    await act(async () => { release(grant()); });
    await toState('active');
    await ticks(0);
    await fireEvent.press(screen.getByText('Stop approach sharing'));
    expect(stops()).toBe(1);
  });

  it('while the phone is still asking for permission to share', async () => {
    (Location.requestForegroundPermissionsAsync as jest.Mock).mockReturnValueOnce(new Promise(() => {}));
    await render(<ApproachPanel booking={booking} />);
    await ticks(0);
    await fireEvent.press(screen.getByText('Share while this screen is open'));
    await fireEvent.press(screen.getByText('Stop approach sharing'));
    expect(stops()).toBe(1);
  });
});

describe('no position stays past its limit', () => {
  it('when the phone\'s clock runs behind and no answer comes', async () => {
    await render(<ApproachPanel booking={booking} />);
    await ticks(0);
    act_.mockImplementation(() => new Promise(() => {}));
    jest.setSystemTime(NOW - 600_000);
    await ticks(24_000);
    expect(screen.getByText('Open current position in Maps')).toBeTruthy();
    await ticks(9_000);
    expect(screen.queryByText('Open current position in Maps')).toBeNull();
  });

  it('after signing out, although no answer comes', async () => {
    setDiscoveryViewerFromSession('buddy');
    await render(<ApproachPanel booking={booking} />);
    await ticks(0);
    act_.mockImplementation(() => new Promise(() => {}));
    expect(screen.getByText('Open current position in Maps')).toBeTruthy();
    await act(async () => { setDiscoveryViewerFromSession(null); });
    expect(screen.queryByText('Open current position in Maps')).toBeNull();
  });
});

describe('a Stop or another action that gets no answer', () => {
  const lost = { ok: false, error: 'network_error', transportFailed: true };
  const sent = (action: string) => act_.mock.calls.filter(([, asked]) => asked === action).map(([, , data]) => data.grant);
  /** The server keeps one grant for a booking. A Stop deletes only the grant that it names. */
  function server(answers: { stop?: unknown[]; offer?: unknown[] } = {}, arrives = true) {
    const now = { grant: 'g1' as string | null };
    act_.mockImplementation(async (_id, action, data) => {
      if (action === 'stop') {
        if (arrives && data.grant === now.grant) now.grant = null;
        return answers.stop?.shift() ?? { ok: true, data: { state: 'stopped' } };
      }
      if (action === 'offer') { const answer = answers.offer?.shift(); if (answer) return answer; now.grant = 'g2'; }
      return now.grant ? { ok: true, data: { ...grant().data, grant: now.grant } } : { ok: true, data: { state: 'off' } };
    });
    return now;
  }
  const open = async () => { await render(<ApproachPanel booking={booking} />); await ticks(0); };

  it('Stop ends the grant on screen, not the one of an earlier Stop whose answer was lost', async () => {
    const now = server({ stop: [lost] });
    await open();
    await fireEvent.press(screen.getByText('Stop approach sharing'));
    await ticks(0);
    expect(screen.getByText('Portava did not answer. Sharing may still be on. Try again.')).toBeTruthy();
    expect(screen.getByText('Retry stopping the grant')).toBeTruthy();
    await ticks(3_000); // the next read says that nothing runs
    expect(screen.queryByText('Retry stopping the grant')).toBeNull();
    await fireEvent.press(screen.getByText('Offer location sharing'));
    await ticks(0);
    expect(now.grant).toBe('g2');
    await fireEvent.press(screen.getByText('Stop approach sharing'));
    await ticks(3_000);
    expect(sent('stop')).toEqual(['g1', 'g2']);
    expect(now.grant).toBeNull();
    expect(screen.queryByText('Stop approach sharing')).toBeNull();
  });

  it('Retry stays, and names the same grant, while that grant still runs', async () => {
    const now = server({ stop: [lost] }, false);
    await open();
    await fireEvent.press(screen.getByText('Stop approach sharing'));
    await ticks(6_000);
    expect(now.grant).toBe('g1');
    await fireEvent.press(screen.getByText('Retry stopping the grant'));
    await ticks(0);
    expect(sent('stop')).toEqual(['g1', 'g1']);
    expect(screen.queryByText('Retry stopping the grant')).toBeNull();
  });

  it('another grant in its place shows that the stopped one is gone', async () => {
    const now = server({ stop: [lost] });
    await open();
    await fireEvent.press(screen.getByText('Stop approach sharing'));
    await ticks(0);
    expect(screen.getByText('Retry stopping the grant')).toBeTruthy(); // CONTROL
    now.grant = 'g2'; // offered from the other phone
    await ticks(3_000);
    expect(screen.queryByText('Retry stopping the grant')).toBeNull();
    expect(sent('stop')).toEqual(['g1']);
  });

  const mayBeOn = 'Portava did not answer. Sharing may still be on. Try again.';
  const unavailable = 'Approach sharing is unavailable. Use the agreed meeting point.';

  it.each([['fail', true], ['still show the grant', false]] as const)('the warning stays with Retry while the reads %s', async (_how, offline) => {
    server({ stop: offline ? [] : [lost] }, false);
    const online = act_.getMockImplementation()!;
    await open();
    if (offline) act_.mockImplementation(async () => lost);
    await fireEvent.press(screen.getByText('Stop approach sharing'));
    await ticks(0);
    for (const _ of [3_000, 6_000]) {
      await ticks(3_000);
      expect(screen.getByText(mayBeOn)).toBeTruthy();
      expect(screen.getByText('Retry stopping the grant')).toBeTruthy();
      expect(screen.queryByText(unavailable)).toBeNull();
    }
    act_.mockImplementation(online);
    await fireEvent.press(screen.getByText('Retry stopping the grant')); // this one is confirmed
    await ticks(0);
    for (const gone of [mayBeOn, 'Retry stopping the grant', unavailable]) expect(screen.queryByText(gone)).toBeNull();
  });

  it.each(['off', 'closed'])('a Stop that arrived but gets no answer warns of nothing once a read says %s', async (state) => {
    act_.mockImplementation((_id, action) => (action === 'stop' ? new Promise((yes) => { setTimeout(() => yes(lost), 10_000); })
      : Promise.resolve(act_.mock.calls.some(([, asked]) => asked === 'stop') ? { ok: true, data: { state } } : grant())));
    await open();
    await fireEvent.press(screen.getByText('Stop approach sharing'));
    await ticks(3_000);
    expect(screen.queryByText('Retry stopping the grant')).toBeNull();
    await ticks(7_000); // the Stop itself is given up now, between two reads
    expect(screen.queryByText(/Sharing may still be on/)).toBeNull();
    expect(screen.queryByText(/did not answer/)).toBeNull();
  });

  it('nothing is claimed about a Stop that is still on its way, also after leaving the screen and coming back', async () => {
    let release!: (answer: unknown) => void;
    act_.mockImplementation((_id, action) => (action === 'stop' ? new Promise((yes) => { release = yes; }) : Promise.resolve(lost)));
    act_.mockResolvedValueOnce(grant());
    await open();
    await fireEvent.press(screen.getByText('Stop approach sharing'));
    await ticks(3_000);
    expect(screen.queryByText(unavailable)).toBeNull();
    await act(async () => { mockFocus.leave!(); });
    await act(async () => { mockFocus.enter!(); });
    await ticks(3_000);
    expect(screen.queryByText(mayBeOn)).toBeNull();
    await act(async () => { mockFocus.leave!(); });
    await act(async () => { release(lost); }); // its end is not lost while the screen is away
    await act(async () => { mockFocus.enter!(); });
    await ticks(0);
    expect(screen.getByText(mayBeOn)).toBeTruthy();
    await fireEvent.press(screen.getByText('Retry stopping the grant'));
    expect(sent('stop')).toEqual(['g', 'g']);
  });

  describe('offline, the warning ends with the grant itself', () => {
    const HOUR = 3_600_000, warned = () => screen.queryByText(mayBeOn) !== null && screen.queryByText('Retry stopping the grant') !== null;
    /** The grant is answered once, and nothing after that. */
    async function stopOffline(data: object = grant().data) {
      act_.mockReset().mockResolvedValue(lost).mockResolvedValueOnce({ ok: true, data });
      await open();
      await fireEvent.press(screen.getByText('Stop approach sharing'));
      await ticks(0);
    }

    it('and not before; also when Retry was pressed', async () => {
      await stopOffline();
      await ticks(30_000);
      await fireEvent.press(screen.getByText('Retry stopping the grant'));
      await ticks(27_000);
      expect(warned()).toBe(true);
      await ticks(6_000);
      expect(screen.queryByText(/may still be on/)).toBeNull();
      expect(screen.queryByText('Retry stopping the grant')).toBeNull();
      expect(screen.getByText(unavailable)).toBeTruthy();
    });

    it.each([['an hour ahead', HOUR], ['an hour behind', -HOUR]])('although the phone\'s clock is %s', async (_how, wrong) => {
      jest.setSystemTime(NOW + wrong);
      await stopOffline();
      await ticks(57_000);
      expect(warned()).toBe(true);
      await ticks(6_000);
      expect(warned()).toBe(false);
    });

    it('although the phone\'s clock is set forward meanwhile', async () => {
      await stopOffline();
      jest.setSystemTime(NOW + HOUR);
      await ticks(57_000);
      expect(warned()).toBe(true);
      await ticks(6_000);
      expect(warned()).toBe(false);
    });

    it('a later answer about the same grant does not move the end', async () => {
      act_.mockReset().mockResolvedValue(lost).mockResolvedValueOnce(grant());
      await open();
      await ticks(27_000);
      act_.mockResolvedValueOnce({ ok: true, data: { ...grant().data, state: 'stale' } }); // the position is still the old one
      await ticks(3_000);
      await fireEvent.press(screen.getByText('Stop approach sharing'));
      await ticks(27_000);
      expect(warned()).toBe(true);
      await ticks(6_000);
      expect(warned()).toBe(false);
    });

    it.each([['offered', { expiresAt: new Date(NOW + 300_000).toISOString() }], ['new_device', {}]])(
      'without a position (%s) it lasts at least as long as the longest grant, on a phone that is an hour ahead', async (state, end) => {
        jest.setSystemTime(NOW + HOUR);
        await stopOffline({ state, grant: 'g', ...end });
        await ticks(300_000);
        expect(warned()).toBe(true);
        await ticks(66_000);
        expect(warned()).toBe(false);
      });

    it.each([['an hour ahead', HOUR], ['an hour behind', -HOUR]])('without a position too when the server says how long, on a phone that is %s', async (_how, wrong) => {
      jest.setSystemTime(NOW + wrong);
      await stopOffline({ state: 'offered', grant: 'g', expiresAt: new Date(NOW + 60_000).toISOString(), secondsRemaining: 60 });
      await ticks(57_000);
      expect(warned()).toBe(true);
      await ticks(6_000);
      expect(warned()).toBe(false);
    });

    it('a position tells more about the end than a guess before it', async () => {
      const end = new Date(NOW + 20 * 60_000).toISOString();
      jest.setSystemTime(NOW + HOUR);
      act_.mockReset().mockResolvedValue(lost).mockResolvedValueOnce({ ok: true, data: { state: 'awaiting_position', grant: 'g', expiresAt: end } });
      await open();
      act_.mockResolvedValueOnce({ ok: true, data: { ...grant().data, expiresAt: end } });
      await ticks(3_000);
      await fireEvent.press(screen.getByText('Stop approach sharing'));
      await ticks(19 * 60_000);
      expect(warned()).toBe(true);
      await ticks(66_000);
      expect(warned()).toBe(false);
    });
  });

  it('a Stop that was turned away does not say that nobody answered', async () => {
    server({ stop: [{ ok: false, error: 'plan_changed', httpStatus: 409 }] }, false);
    await open();
    await fireEvent.press(screen.getByText('Stop approach sharing'));
    await ticks(6_000);
    expect(screen.getByText('Portava did not accept the Stop. Sharing may still be on. Refresh the booking or try again.')).toBeTruthy();
    expect(screen.getByText('Retry stopping the grant')).toBeTruthy();
    expect(screen.queryByText(mayBeOn)).toBeNull();
  });

  it('an offer without an answer does not claim that anything changed; a refusal still does', async () => {
    const now = server({ offer: [lost, { ok: false, error: 'grant_changed', httpStatus: 409 }] });
    now.grant = null;
    await open();
    await fireEvent.press(screen.getByText('Offer location sharing'));
    await ticks(0);
    expect(screen.getByText('Portava did not answer. Try again.')).toBeTruthy();
    await fireEvent.press(screen.getByText('Offer location sharing'));
    await ticks(0);
    expect(screen.getByText('The assignment or device changed. Refresh the booking.')).toBeTruthy();
  });
});
