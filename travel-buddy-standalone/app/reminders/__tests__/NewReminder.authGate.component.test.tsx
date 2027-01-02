/**
 * New-reminder screen (app/reminders/new.tsx) — auth gate.
 *
 * This screen has NO inherited auth guard from a parent layout — useSession()
 * gating inside the component is the ONLY thing that keeps an unauthenticated
 * user off the create form. Pins that an unauthenticated/unconfigured session
 * shows a sign-in prompt instead of the form, and never touches createReminder
 * or any of the attachment-picker services.
 *
 * Run with: pnpm test:component
 */
import '../../../__mocks__/reminderSessionFixture.ts';
import { emitObservedAuthEvent, observedOwnerSession } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';
import React from 'react';
import { render, act, screen, fireEvent } from '@testing-library/react-native';


let mockSessionValue: { isAuthed: boolean; configured: boolean; userId: string | null } = {
  isAuthed: true,
  configured: true,
  userId: 'user-1',
};
jest.mock('../../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../../src/context/SessionContext'),
  useSession: () => mockSessionValue,
}));

const mockCreateReminder = jest.fn(async (..._args: Parameters<typeof import('../../../src/services/reminders.ts').createReminder>) => ({ id: 'r-1' }));
jest.mock('../../../src/services/reminders.ts', () => ({
  ...jest.requireActual('../../../src/services/reminders.ts'),
  createReminder: (...args: Parameters<typeof mockCreateReminder>) => mockCreateReminder(...args),
}));

const mockListMyTrips = jest.fn(async (..._args: Parameters<typeof import('../../../src/services/trips.ts').listMyTrips>) => []);
jest.mock('../../../src/services/trips.ts', () => ({
  ...jest.requireActual('../../../src/services/trips.ts'),
  listMyTrips: (...args: Parameters<typeof mockListMyTrips>) => mockListMyTrips(...args),
}));

const mockFetchTripPlan = jest.fn(async (..._args: Parameters<typeof import('../../../src/features/trips/planning/tripPlan.ts').fetchTripPlan>) => ({ items: [] }));
jest.mock('../../../src/features/trips/planning/tripPlan.ts', () => ({
  ...jest.requireActual('../../../src/features/trips/planning/tripPlan.ts'),
  fetchTripPlan: (...args: Parameters<typeof mockFetchTripPlan>) => mockFetchTripPlan(...args),
}));

const mockListSaved = jest.fn(async (..._args: Parameters<typeof import('../../../src/services/discoveryBookmarks.ts').listSaved>) => []);
jest.mock('../../../src/services/discoveryBookmarks.ts', () => ({
  ...jest.requireActual('../../../src/services/discoveryBookmarks.ts'),
  listSaved: (...args: Parameters<typeof mockListSaved>) => mockListSaved(...args),
}));

const mockLoadSavedPlaces = jest.fn(async (): Promise<import('../../../src/services/savedPlaces.ts').SavedPlaceRead> => ({ state: 'ready', places: [], unavailableSources: [] }));
jest.mock('../../../src/services/savedPlaces.ts', () => ({
  ...jest.requireActual('../../../src/services/savedPlaces.ts'),
  loadSavedPlaces: () => mockLoadSavedPlaces(),
}));

// NOTE: intentional stub — keyboard-avoidance chrome, not under test here.
jest.mock('../../../src/components/ui/KeyboardSafeView.tsx', () => {
  const { View } = require('react-native');
  return { KeyboardSafeView: ({ children }: any) => <View>{children}</View> };
});

// NOTE: intentional stub — native date/time picker UI, not under test here.
jest.mock('../../../src/components/DateTimePickerField.tsx', () => ({
  DatePickerField: () => null,
}));

// NOTE: intentional stub — not under test here.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

import NewReminderScreen from '../new.tsx';

it('saved places that could not be read are not called none, and are asked for again', async () => {
  mockSessionValue = { isAuthed: true, configured: true, userId: 'user-1' };
  mockListSaved.mockRejectedValueOnce(new Error('storage'));
  await render(<NewReminderScreen />);
  await act(async () => { fireEvent.press(screen.getByText('Saved place')); });
  expect(screen.queryByText('No saved places yet.')).toBeNull();
  await act(async () => { fireEvent.press(screen.getByText('Your saved places could not be loaded. Tap to try again.')); });
  expect(screen.getByText('No saved places yet.')).toBeTruthy();
});

it('an empty list that only means a failed read is not called none either', async () => {
  mockSessionValue = { isAuthed: true, configured: true, userId: 'user-1' };
  // listSaved itself never fails: without an answer it gives what this device holds, here nothing.
  mockLoadSavedPlaces.mockResolvedValueOnce({ state: 'unavailable', places: [], unavailableSources: ['wishlist', 'community', 'collections'] })
    .mockResolvedValueOnce({ state: 'partial', places: [], unavailableSources: ['wishlist'] });
  await render(<NewReminderScreen />);
  await act(async () => { fireEvent.press(screen.getByText('Saved place')); });
  expect(screen.queryByText('No saved places yet.')).toBeNull();
  await act(async () => { fireEvent.press(screen.getByText('Your saved places could not be loaded. Tap to try again.')); });
  expect(screen.queryByText('No saved places yet.')).toBeNull();
  await act(async () => { fireEvent.press(screen.getByText('Your saved places could not be loaded. Tap to try again.')); });
  expect(screen.getByText('No saved places yet.')).toBeTruthy();
});

describe('NewReminderScreen — auth gate', () => {
  it('shows a sign-in prompt and never fetches attachment pickers or creates a reminder when unauthenticated', async () => {
    mockSessionValue = { isAuthed: false, configured: true, userId: null };
    mockCreateReminder.mockClear();
    mockListMyTrips.mockClear();
    mockListSaved.mockClear();

    await act(async () => { render(<NewReminderScreen />); });

    expect(screen.getByText('Sign in to create reminders.')).toBeTruthy();
    expect(screen.queryByText('New reminder')).toBeNull();
    expect(mockListMyTrips).not.toHaveBeenCalled();
    expect(mockListSaved).not.toHaveBeenCalled();
    expect(mockCreateReminder).not.toHaveBeenCalled();
  });

  it('shows the same sign-in prompt when session is not configured', async () => {
    mockSessionValue = { isAuthed: true, configured: false, userId: 'user-1' };

    await act(async () => { render(<NewReminderScreen />); });

    expect(screen.getByText('Sign in to create reminders.')).toBeTruthy();
  });

  it('renders the create form once authenticated and configured', async () => {
    mockSessionValue = { isAuthed: true, configured: true, userId: 'user-1' };

    await act(async () => { render(<NewReminderScreen />); });

    expect(screen.getByText('New reminder')).toBeTruthy();
    expect(screen.queryByText('Sign in to create reminders.')).toBeNull();
  });
});

it('removes an unfinished private draft when the viewer changes', async () => {
  mockSessionValue = { isAuthed: true, configured: true, userId: 'user-1' };
  const view = await render(<NewReminderScreen />);
  await fireEvent.changeText(screen.getByPlaceholderText('Any extra detail'), 'private note');
  expect(screen.getByDisplayValue('private note')).toBeTruthy();
  mockSessionValue = { ...mockSessionValue, userId: 'user-2' };
  await view.rerender(<NewReminderScreen />);
  expect(screen.queryByDisplayValue('private note')).toBeNull();
});

it('preserves a note on token refresh but retires it on a new session for the same viewer', async () => {
  mockSessionValue = { isAuthed: true, configured: true, userId: 'user-1' };
  await render(<NewReminderScreen />);
  await fireEvent.changeText(screen.getByPlaceholderText('Any extra detail'), 'draft note');
  await act(async () => { emitObservedAuthEvent('TOKEN_REFRESHED', observedOwnerSession('user-1', 'first')); });
  expect(screen.getByDisplayValue('draft note')).toBeTruthy();
  await act(async () => { emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('user-1', 'next')); });
  expect(screen.queryByDisplayValue('draft note')).toBeNull();
  expect(screen.getByRole('button', { name: 'Go back' })).toBeTruthy();
});

it('says that the trips could not be loaded, and reads them again on a tap', async () => {
  mockSessionValue = { isAuthed: true, configured: true, userId: 'user-1' };
  mockListMyTrips.mockRejectedValueOnce(new Error('offline'));
  await render(<NewReminderScreen />);
  await act(async () => { fireEvent.press(screen.getByText('Trip')); });
  expect(screen.queryByText('No trips yet.')).toBeNull();

  mockListMyTrips.mockResolvedValueOnce([{ id: 't-1', title: 'Hue weekend' }] as never);
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: /could not be loaded/ })); });
  expect(screen.getByText('Hue weekend')).toBeTruthy();

  // A later read that fails leaves the list that is there.
  mockListMyTrips.mockRejectedValueOnce(new Error('offline'));
  await act(async () => { fireEvent.press(screen.getByText('Plan item')); });
  expect(screen.getByText('Hue weekend')).toBeTruthy();
});

it('says that there are no trips only when the read answered so', async () => {
  mockSessionValue = { isAuthed: true, configured: true, userId: 'user-1' };
  await render(<NewReminderScreen />);
  await act(async () => { fireEvent.press(screen.getByText('Trip')); });
  expect(screen.getByText('No trips yet.')).toBeTruthy();
});

it('lets the title follow the chosen place until somebody writes their own', async () => {
  mockSessionValue = { isAuthed: true, configured: true, userId: 'user-1' };
  mockListSaved.mockResolvedValue([{ id: 'p-1', name: 'Tea house' }, { id: 'p-2', name: 'Night market' }] as never);
  try {
    await render(<NewReminderScreen />);
    const title = () => screen.getByPlaceholderText("What's this reminder for?").props.value;
    await fireEvent.press(screen.getByText('Saved place'));
    expect(screen.getByRole('button', { name: 'Saved place', selected: true })).toBeTruthy();
    await fireEvent.press(await screen.findByText('Tea house'));
    expect(title()).toBe('Tea house');
    await fireEvent.press(screen.getByText('Night market'));
    expect(title()).toBe('Night market');
    expect(screen.getByRole('button', { name: 'Night market', selected: true })).toBeTruthy();
    await fireEvent.changeText(screen.getByPlaceholderText("What's this reminder for?"), 'Buy lanterns');
    await fireEvent.press(screen.getByText('Tea house'));
    expect(title()).toBe('Buy lanterns');
    await fireEvent.changeText(screen.getByPlaceholderText("What's this reminder for?"), '');
    await fireEvent.press(screen.getByText('Tea house'));
    await fireEvent.press(screen.getByText('Nothing'));
    expect(title()).toBe('');
  } finally { mockListSaved.mockResolvedValue([]); }
});

it('says that the plan could not be loaded, not that it is empty', async () => {
  mockSessionValue = { isAuthed: true, configured: true, userId: 'user-1' };
  mockListMyTrips.mockResolvedValueOnce([{ id: 't-1', title: 'Hue weekend' }] as never);
  mockFetchTripPlan.mockRejectedValueOnce(new Error('offline'));
  await render(<NewReminderScreen />);
  await fireEvent.press(screen.getByText('Plan item'));
  await fireEvent.press(await screen.findByText('Hue weekend'));
  const again = await screen.findByRole('button', { name: /plan could not be loaded/ });
  expect(screen.queryByText(/No plan items/)).toBeNull();
  mockFetchTripPlan.mockResolvedValueOnce({ items: [{ id: 'i-1', title: 'Boat at nine' }] } as never);
  await fireEvent.press(again);
  expect(await screen.findByText('Boat at nine')).toBeTruthy();
});
