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
