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

// NOTE: only the focus event is replaced; the panel is on screen throughout.
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'),
  useFocusEffect: (start: () => void | (() => void)) => jest.requireActual('react').useEffect(start, [start]) }));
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
