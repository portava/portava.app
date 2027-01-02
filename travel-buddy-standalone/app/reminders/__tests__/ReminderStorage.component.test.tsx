import '../../../__mocks__/reminderSessionFixture.ts';
import React from 'react';
import { Alert } from 'react-native';
import { act, render, fireEvent, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { router } from 'expo-router';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { emitObservedAuthEvent, observedOwnerSession, seedObservedOwnerSession } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';
import { _setTestNotifier, createReminder, getReminder, reconcileReminderNotifications } from '../../../src/services/reminders.ts';
import List from '../index';
import Detail from '../[id]';
import NewReminder from '../new';

let mockHistory = true;
let mockSignedIn = true;
let mockViewer = 'user-1';
let mockId = '';
// NOTE: intentionally exhaustive — only the active auth user is needed by these screens.
jest.mock('../../../src/context/SessionContext', () => ({
  useSession: () => ({ userId: mockViewer, isAuthed: mockSignedIn, configured: true }),
}));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { back: jest.fn(), push: jest.fn(), replace: jest.fn(), canGoBack: () => mockHistory },
  useLocalSearchParams: () => ({ id: mockId }),
}));
// NOTE: intentionally exhaustive — no device keyboard in this test.
jest.mock('../../../src/components/ui/KeyboardSafeView.tsx', () => ({
  KeyboardSafeView: require('react-native').View,
}));
// NOTE: intentionally exhaustive — date picker is native.
jest.mock('../../../src/components/DateTimePickerField.tsx', () => ({ DatePickerField: () => null }));
// NOTE: intentionally exhaustive — fixture insets.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

const alerts = new Map<string, string>();
let cancelWorks = true;
beforeEach(async () => {
  mockHistory = true;
  mockSignedIn = true;
  mockViewer = 'user-1';
  alerts.clear();
  cancelWorks = true;
  jest.clearAllMocks();
  await AsyncStorage.clear();
  _setTestNotifier({
    async pending() { return new Map(alerts); },
    async scheduleAt(_date, content) {
      alerts.set('device-id', String(content.data?.reminderId));
      return 'device-id';
    },
    async cancel(id) { if (id && cancelWorks) alerts.delete(id); },
  });
  const saved = await createReminder({
    title: 'Private hotel', note: 'Room 37', targetType: 'custom', remindAt: new Date(Date.now() + 86_400_000).toISOString(),
  });
  mockId = saved.id;
});
afterEach(() => {
  _setTestNotifier(null);
  jest.restoreAllMocks();
});

it('denies a new list and a retained notification route after an account switch and allows the owner to return', async () => {
  const first = await render(<List />);
  expect(await first.findByText('Private hotel')).toBeTruthy();
  await first.unmount();
  mockViewer = 'user-2';
  setDiscoveryViewerFromSession(mockViewer);
  seedObservedOwnerSession(mockViewer, 'other');
  await reconcileReminderNotifications(mockViewer);
  expect(alerts.size).toBe(0);
  const list = await render(<List />);
  expect(list.queryByText('Private hotel')).toBeNull();
  await list.unmount();
  const detail = await render(<Detail />);
  expect(await detail.findByText('This reminder no longer exists.')).toBeTruthy();
  expect(detail.queryByText('Room 37')).toBeNull();
  await detail.unmount();
  mockViewer = 'user-1';
  setDiscoveryViewerFromSession(mockViewer);
  seedObservedOwnerSession(mockViewer, 'return');
  await reconcileReminderNotifications(mockViewer);
  const returned = await render(<Detail />);
  expect(await returned.findByText('Room 37')).toBeTruthy();
  expect(alerts.size).toBe(1);
});

it('does not dispatch a delayed read for a retired session even on the same account', async () => {
  const pending = getReminder(mockId);
  emitObservedAuthEvent('SIGNED_IN', observedOwnerSession(mockViewer, 'new-login'));
  expect(await pending).toBeNull();
  expect((await getReminder(mockId))?.title).toBe('Private hotel');
});

it('keeps the detail visible when cancellation is uncertain and lets the user retry', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = await render(<Detail />);
  const remove = async () => {
    await fireEvent.press((await view.findByTestId('icon-Trash2')).parent!);
    const confirm = alert.mock.calls.at(-1)?.[2]?.find(item => item.style === 'destructive');
    expect(confirm).toBeDefined();
    await act(async () => { await confirm!.onPress!(); });
  };
  cancelWorks = false;
  await remove();
  expect(router.back).not.toHaveBeenCalled();
  expect(alert).toHaveBeenLastCalledWith('Could not update reminder', expect.any(String));
  expect(view.getByText('Room 37')).toBeTruthy();
  cancelWorks = true;
  await remove();
  await waitFor(() => expect(router.back).toHaveBeenCalledTimes(1));
  expect(await getReminder(mockId)).toBeNull();
});

describe.each([
  ['list', List, '/(tabs)/passport'],
  ['detail', Detail, '/reminders'],
  ['new', NewReminder, '/reminders'],
] as const)('%s navigation', (_name, Screen, fallback) => {
  it('returns to the previous page when opened inside the app', async () => {
    const view = await render(<Screen />);
    await fireEvent.press(await view.findByRole('button', { name: 'Back' }));
    expect(router.back).toHaveBeenCalledTimes(1);
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('leaves a direct link even without a previous page', async () => {
    mockHistory = false;
    const view = await render(<Screen />);
    await fireEvent.press(await view.findByRole('button', { name: 'Back' }));
    expect(router.replace).toHaveBeenCalledWith(fallback);
    expect(router.back).not.toHaveBeenCalled();
  });

  it('can leave a signed-out direct link without carrying private parameters', async () => {
    mockHistory = false;
    mockSignedIn = false;
    const view = await render(<Screen />);
    expect(view.getByText(/^Sign in to/)).toBeTruthy();
    expect(view.queryByText('Private hotel')).toBeNull();
    await fireEvent.press(view.getByRole('button', { name: 'Back' }));
    expect(router.replace).toHaveBeenCalledWith('/');
    expect(router.back).not.toHaveBeenCalled();
  });
});

it('leaves an expired reminder link', async () => {
  mockHistory = false;
  mockId = 'missing';
  const view = await render(<Detail />);
  expect(await view.findByText('This reminder no longer exists.')).toBeTruthy();
  await fireEvent.press(view.getByRole('button', { name: 'Back' }));
  expect(router.replace).toHaveBeenCalledWith('/reminders');
});

it('leaves a direct link after a confirmed deletion', async () => {
  mockHistory = false;
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = await render(<Detail />);
  await fireEvent.press(await view.findByRole('button', { name: 'Delete reminder' }));
  const confirm = alert.mock.calls.at(-1)?.[2]?.find(item => item.style === 'destructive');
  await act(async () => { await confirm!.onPress!(); });
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/reminders'));
  expect(await getReminder(mockId)).toBeNull();
});
