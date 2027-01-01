/**
 * Who can see me — the trips and events come from the API. The screen used to read them from the
 * database by columns that do not exist (trips.destination, events.name), so it always showed
 * "No one can see you right now", to people who were visible.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Alert } from 'react-native';
import { router } from 'expo-router';
import WhoCanSeeMeScreen from '../who-can-see-me.tsx';

jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn(), back: jest.fn() } }));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../../src/hooks/useNavBarCollapse', () => ({ useNavBarScrollHandler: () => jest.fn() }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../../src/hooks/useBottomInset', () => ({ PlainBottomFiller: () => null }));
// NOTE: intentional stub — a signed-in person.
jest.mock('../../../../src/context/SessionContext', () => ({ useSession: () => ({ isAuthed: true, configured: true, userId: 'me' }) }));

const mockTrips = jest.fn(); const mockEventPage = jest.fn(); const mockWatchers = jest.fn(); const mockSettings = jest.fn(); const mockPause = jest.fn();
jest.mock('../../../../src/lib/supabase', () => ({ ...jest.requireActual('../../../../src/lib/supabase'), isSupabaseConfigured: true }));
jest.mock('../../../../src/services/trips', () => ({ ...jest.requireActual('../../../../src/services/trips'), listMyTrips: () => mockTrips() }));
jest.mock('../../../../src/services/apiToken', () => ({ ...jest.requireActual('../../../../src/services/apiToken'), freshToken: async () => 'tok' }));
jest.mock('../../../../src/services/circle', () => ({
  ...jest.requireActual('../../../../src/services/circle'),
  getCircleSettings: () => mockSettings(),
  pauseAllCircleSharing: () => mockPause(),
  getWhoCanSeeMe: (...a: unknown[]) => mockWatchers(...a),
}));

const realFetch = global.fetch;
afterEach(() => { global.fetch = realFetch; });
beforeEach(() => {
  mockSettings.mockReset().mockResolvedValue({ ok: true, data: { globalEnabled: true, isPaused: false } });
  mockPause.mockReset().mockResolvedValue({ ok: true, data: { globalEnabled: true, isPaused: true } });
  mockTrips.mockReset().mockResolvedValue([
    { id: 't1', title: 'Da Nang weekend', destinationCity: 'Da Nang', endDate: null }, { id: 't2', title: 'Over', endDate: '2020-01-01' },
  ]);
  mockEventPage.mockReset().mockReturnValue([{ id: 'e1', title: 'Beach walk', endsAt: null }, { id: 'e2', title: 'Past walk', endsAt: '2020-01-01T00:00:00Z' }]);
  mockWatchers.mockReset().mockResolvedValue({ ok: true, data: { members: [{ userId: 'w1', displayName: 'Ana', username: 'ana', avatarUrl: null }] } });
  global.fetch = jest.fn(async (url: string) => {
    const events = mockEventPage(new URL(url, 'http://api').searchParams.get('page'));
    return { ok: events !== null, status: events === null ? 503 : 200, json: async () => ({ events }) };
  }) as any;
});

it('asks about the current trips and events, by their names', async () => {
  await render(<WhoCanSeeMeScreen />);
  expect(await screen.findByText('Da Nang weekend')).toBeTruthy();
  expect(screen.getByText('Beach walk')).toBeTruthy();
  expect(mockWatchers.mock.calls).toEqual([['trip', 't1'], ['event', 'e1']]);
});

it('opens the profile of who can see', async () => {
  await render(<WhoCanSeeMeScreen />);
  await fireEvent.press((await screen.findAllByRole('button', { name: /@ana/ }))[0]!);
  expect(router.push).toHaveBeenCalledWith('/u/ana');
});

it('names somebody without a shown name as @handle, once in each list (291)', async () => {
  mockWatchers.mockResolvedValue({ ok: true, data: { members: [{ userId: 'w1', displayName: null, username: 'lab_ana', avatarUrl: null }] } });
  await render(<WhoCanSeeMeScreen />);
  await screen.findByText('Beach walk');
  expect(await screen.findAllByText('@lab_ana')).toHaveLength(2); // the trip and the event
  expect(screen.queryByText('lab_ana')).toBeNull();
});

it('reads every page of events', async () => {
  mockEventPage.mockImplementation((page: string) => (page === '1'
    ? Array.from({ length: 50 }, (_, i) => ({ id: `old${i}`, title: 'Past', endsAt: '2020-01-01T00:00:00Z' })) : [{ id: 'e51', title: 'Page two', endsAt: null }]));
  await render(<WhoCanSeeMeScreen />);
  expect(await screen.findByText('Page two')).toBeTruthy();
});

it.each([
  ['trips', () => mockTrips.mockRejectedValue(new Error('down'))],
  ['events', () => mockEventPage.mockReturnValue(null)],
])('%s that cannot be read are an error, never "no one can see you"', async (_name, fail) => {
  fail();
  await render(<WhoCanSeeMeScreen />);
  expect(await screen.findByText('Failed to load. Check your connection.')).toBeTruthy();
  expect(screen.queryByText('No one can see you right now')).toBeNull();
});

/** What the server sends for an event that is closed to the person while the others there still see them: no more than this. */
const CLOSED = { id: 'e9', title: 'An event that is not open to you' };

it('an event that is not open any more is listed with who sees the person there, and can be turned off', async () => {
  mockTrips.mockResolvedValue([]);
  mockEventPage.mockReturnValue([CLOSED]);
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  await render(<WhoCanSeeMeScreen />);
  expect(await screen.findByText(CLOSED.title)).toBeTruthy();
  expect(screen.getByText('Ana')).toBeTruthy();
  expect(screen.getByText('1 co-traveler can currently see your status.')).toBeTruthy();
  expect(screen.queryByText('No one can see you right now')).toBeNull();
  expect(mockWatchers.mock.calls).toEqual([['event', 'e9']]);
  await fireEvent.press(screen.getByLabelText(`Turn off sharing for ${CLOSED.title}`));
  expect(alert).toHaveBeenLastCalledWith('Turn off for this event?', 'You will stop appearing to the others in this event. You cannot turn it back on while the event is not open to you.', expect.anything());
  alert.mockRestore();
});

it('a circle that could not be read is never "no co-travelers can see you", and can be asked again', async () => {
  mockWatchers.mockImplementation(async (type: string) => (type === 'trip' ? { ok: false, error: 'boom', status: 500 } : { ok: true, data: { members: [] } }));
  await render(<WhoCanSeeMeScreen />);
  expect(await screen.findByText('Could not check who can see you in this trip.')).toBeTruthy();
  expect(screen.getByText('We could not check everyone who can see your status.')).toBeTruthy();
  expect(screen.queryByText('No co-travelers can see your status right now.')).toBeNull();
  expect(screen.queryByText('No co-travelers can see you in this trip yet.')).toBeNull();
  expect(screen.getByText('No co-travelers can see you in this event yet.')).toBeTruthy();
  mockWatchers.mockResolvedValue({ ok: true, data: { members: [] } });
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('No co-travelers can see your status right now.')).toBeTruthy();
});

it('names nobody as seeing the person once all sharing is paused', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  await render(<WhoCanSeeMeScreen />);
  // Ana is in the trip and in the event, and is one person.
  expect(await screen.findByText('1 co-traveler can currently see your status.')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Pause all sharing' }));
  mockSettings.mockResolvedValue({ ok: true, data: { globalEnabled: true, isPaused: true } });
  mockWatchers.mockResolvedValue({ ok: true, data: { members: [] } });
  const pause = (alert.mock.calls[0]![2] as { text: string; onPress?: () => unknown }[]).find((button) => button.text === 'Pause sharing')!;
  await act(async () => { await pause.onPress!(); });
  expect(mockPause).toHaveBeenCalledTimes(1);
  expect(screen.getByText('All sharing paused. No co-traveler can see you right now.')).toBeTruthy();
  expect(screen.queryByText('Ana')).toBeNull();
  expect(screen.queryByText(/can currently see your status/)).toBeNull();
  alert.mockRestore();
});

it('a pause that failed leaves the page as it was', async () => {
  mockPause.mockResolvedValue({ ok: false, error: 'down' });
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  await render(<WhoCanSeeMeScreen />);
  await screen.findByText('Beach walk');
  await fireEvent.press(screen.getByRole('button', { name: 'Pause all sharing' }));
  const pause = (alert.mock.calls[0]![2] as { text: string; onPress?: () => unknown }[]).find((button) => button.text === 'Pause sharing')!;
  await act(async () => { await pause.onPress!(); });
  expect(alert).toHaveBeenLastCalledWith('There was a problem', 'Could not pause sharing. Try again.');
  expect(screen.queryByText('All sharing paused. No co-traveler can see you right now.')).toBeNull();
  expect(screen.getByText('1 co-traveler can currently see your status.')).toBeTruthy();
  alert.mockRestore();
});
