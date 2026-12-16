import { act, renderHook } from '@testing-library/react-native';
import { router } from 'expo-router';
import { useNotificationHandler } from '../useNotificationHandler.ts';
import { getLastNotificationResponseAsync, addNotificationResponseReceivedListener } from '../../lib/safeNotifications.ts';
import type { NotificationResponse } from 'expo-notifications';

const mockSession = { userId: 'owner', sessionRevision: 1, loading: false };
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn() } }));
// NOTE: intentional session stub. The root layout supplies this state while hydrating.
jest.mock('../../context/SessionContext', () => ({ useSession: () => mockSession }));
jest.mock('../../lib/safeNotifications.ts', () => ({
  ...jest.requireActual('../../lib/safeNotifications.ts'),
  getLastNotificationResponseAsync: jest.fn(),
  addNotificationResponseReceivedListener: jest.fn(),
}));
const last = jest.mocked(getLastNotificationResponseAsync);
const listen = jest.mocked(addNotificationResponseReceivedListener);
const remove = jest.fn();
const tap = (data: Record<string, unknown>, identifier = 'notice') => ({
  notification: { date: 123456789, request: { identifier, content: { data } } },
  actionIdentifier: 'default',
} as NotificationResponse);
const deliver = (notice: NotificationResponse) => listen.mock.calls.at(-1)![0](notice);

beforeEach(() => {
  jest.clearAllMocks();
  last.mockReset().mockResolvedValue(null);
  listen.mockReturnValue({ remove });
  Object.assign(mockSession, { userId: 'owner', sessionRevision: 1, loading: false });
});

for (const mode of ['cold', 'warm']) {
  it.each([
    [{ url: '/event/e1' }, '/event/e1'],
    [{ url: '/layover/session-1', rung: 'RETURN_NOW' }, '/layover/session-1'],
    [{ url: '/layover/session-2' }, '/layover/session-2'],
    [{ tripId: 'trip1', tripReminderId: 'rem1' }, '/trip/trip1'],
    [{ actionUrl: '/trip/trip1', tripId: 'trip1', tripReminderId: 'rem1' }, '/trip/trip1'],
    [{ actionUrl: '/event/e2', url: '/event/e1' }, '/event/e2'],
    [{ actionUrl: '/airport/sessions/layover1' }, '/layover/layover1'],
    [{ actionUrl: '/reminders/rr' }, '/reminders/rr'],
    [{ screen: 'availability', tripId: 'trip1' }, '/trip/trip1'],
    [{ screen: 'meetup', meetupId: 'm1' }, '/meetup/m1'],
  ] as const)(mode + ' response routes %p once', async (data, path) => {
    const notice = tap(data);
    if (mode === 'cold') last.mockResolvedValueOnce(notice);
    const screen = await renderHook(useNotificationHandler);
    if (mode === 'warm') await act(async () => deliver(notice));
    expect(router.push).toHaveBeenCalledTimes(1);
    expect(router.push).toHaveBeenCalledWith(path);
    await screen.unmount();
    expect(remove).toHaveBeenCalledTimes(1);
  });
}

it.each([
  { url: '/admin' }, { url: '//stranger.invalid' }, { url: 'https://stranger.invalid/event/a' },
  { url: '/event/../other' }, { url: '/layover/a%2fb' }, { url: '/event/a?admin=true' },
  { tripId: 'trip-only' }, { tripId: 'a', tripReminderId: '' }, { tripId: 'a/b', tripReminderId: 'r' },
  { actionUrl: 'file:///test', url: '/event/e1' }, { screen: 'availability', tripId: 'a/other' },
  { screen: 'meetup', meetupId: 'm?next=/admin' },
])('ignores malformed or unrelated local data %p', async data => {
  await renderHook(useNotificationHandler);
  await act(async () => deliver(tap(data)));
  expect(router.push).not.toHaveBeenCalled();
});

it('handles the same tap from startup and the live listener once, keeping later reminders', async () => {
  const notice = tap({ actionUrl: '/trip/trip1' });
  last.mockResolvedValueOnce(notice);
  await renderHook(useNotificationHandler);
  await act(async () => {
    deliver(notice);
    deliver(tap({ url: '/event/new' }, 'later'));
  });
  expect(jest.mocked(router.push).mock.calls).toEqual([['/trip/trip1'], ['/event/new']]);
});

it.each(['unmount', 'later tap', 'different account', 'new login'])(
  'ignores a late initial response after %s', async reason => {
    let resolve!: (response: NotificationResponse) => void;
    last.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const screen = await renderHook(useNotificationHandler);
    if (reason === 'unmount') await screen.unmount();
    if (reason === 'later tap') await act(async () => deliver(tap({ url: '/event/current' }, 'new')));
    if (reason === 'different account' || reason === 'new login') {
      if (reason === 'different account') mockSession.userId = 'other';
      mockSession.sessionRevision++;
      await screen.rerender(undefined);
    }
    await act(async () => resolve(tap({ actionUrl: '/trip/old' }, 'old')));
    expect(jest.mocked(router.push).mock.calls).toEqual(reason === 'later tap' ? [['/event/current']] : []);
    expect(last).toHaveBeenCalledTimes(1);
  });

it('waits for initial session hydration before opening the last alert', async () => {
  mockSession.loading = true;
  last.mockResolvedValueOnce(tap({ actionUrl: '/trip/trip1' }));
  const screen = await renderHook(useNotificationHandler);
  expect(router.push).not.toHaveBeenCalled();
  mockSession.loading = false;
  await screen.rerender(undefined);
  expect(router.push).toHaveBeenCalledWith('/trip/trip1');
});
