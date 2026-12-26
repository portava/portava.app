/** The events list: an event can be saved and its host opened from the card, and the city is asked for once per pause. */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn() }, useLocalSearchParams: () => ({}),
  useFocusEffect: (effect: () => void) => { const R = require('react'); R.useEffect(effect, [effect]); },
}));
// NOTE: intentional exhaustive stub — insets are not under test.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentional exhaustive stub — insets are not under test.
jest.mock('../../../src/hooks/useBottomInset', () => ({ usePlainBottomInset: () => 0 }));
// NOTE: intentional exhaustive stub — a signed-in traveler.
jest.mock('../../../src/context/SessionContext', () => ({ useSession: () => ({ isAuthed: true, configured: true, userId: 'me' }) }));
// NOTE: intentional exhaustive stub — creating has its own suites.
jest.mock('../../../src/components/EventComposerSheet', () => ({ EventComposerSheet: () => null }));
jest.mock('../../../src/services/events', () => ({
  ...jest.requireActual('../../../src/services/events'), listEvents: jest.fn(), saveEvent: jest.fn(), unsaveEvent: jest.fn(),
}));

import { listEvents, saveEvent, unsaveEvent } from '../../../src/services/events';
import EventsScreen from '../list';

const event = (id: string, isSaved: boolean | null) => ({
  id, title: `Event ${id}`, state: 'open', startsAt: '2099-01-01T10:00:00Z', endsAt: null, category: null, hostId: 'host-1', hostHandle: 'ana', hostName: 'Ana',
  hostAvatarUrl: null, city: 'Lisbon', goingCount: 0, maybeCount: 0, attendeeCount: 0, myRsvp: null, isSaved, tags: [], coverUrl: null,
});
const answer = (...events: unknown[]) => ({ ok: true, data: { events } }) as never;
let alert: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.mocked(listEvents).mockResolvedValue(answer(event('one', false)));
});
afterEach(() => { alert.mockRestore(); jest.useRealTimers(); });

it('saves an event from its card and takes it back', async () => {
  jest.mocked(saveEvent).mockResolvedValue({ ok: true, data: { ok: true } } as never);
  jest.mocked(unsaveEvent).mockResolvedValue({ ok: true, data: { ok: true } } as never);
  await render(<EventsScreen />);
  await fireEvent.press(await screen.findByLabelText('Save event'));
  expect(saveEvent).toHaveBeenCalledWith('one');
  await fireEvent.press(await screen.findByLabelText('Remove from saved'));
  expect(unsaveEvent).toHaveBeenCalledWith('one');
  expect(await screen.findByLabelText('Save event')).toBeTruthy();
  expect(alert).not.toHaveBeenCalled();
});

it('says when it could not be saved, and shows no button where that is not known', async () => {
  jest.mocked(listEvents).mockResolvedValue(answer(event('one', false), event('two', null)));
  jest.mocked(saveEvent).mockResolvedValue({ ok: false, error: 'db_error' } as never);
  await render(<EventsScreen />);
  await screen.findByText('Event two');
  expect(screen.getAllByLabelText('Save event')).toHaveLength(1);
  await fireEvent.press(screen.getByLabelText('Save event'));
  await waitFor(() => expect(alert.mock.calls.map((call) => call[0])).toEqual(['Could not save this event']));
  expect(screen.getByLabelText('Save event')).toBeTruthy();
});

it('opens the host', async () => {
  await render(<EventsScreen />);
  await fireEvent.press(await screen.findByLabelText("View Ana's profile"));
  expect(router.push).toHaveBeenCalledWith('/u/ana');
});

it('asks once when the typing pauses, and an earlier answer does not replace a later one', async () => {
  let late!: (value: never) => void;
  jest.mocked(listEvents).mockReturnValueOnce(new Promise((resolve) => { late = resolve; }));
  await render(<EventsScreen />);
  jest.mocked(listEvents).mockResolvedValue(answer(event('porto', false)));
  for (const text of ['P', 'Po', 'Porto']) await fireEvent.changeText(screen.getByPlaceholderText('City…'), text);
  expect(await screen.findByText('Event porto')).toBeTruthy();
  expect(jest.mocked(listEvents).mock.calls.map(([options]) => options?.city)).toEqual([undefined, 'Porto']);
  await act(async () => { late(answer(event('old', false))); });
  expect(screen.queryByText('Event old')).toBeNull();
  expect(screen.getByText('Event porto')).toBeTruthy();
});
