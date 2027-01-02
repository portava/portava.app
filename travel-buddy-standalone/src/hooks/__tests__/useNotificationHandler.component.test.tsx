import { act, renderHook } from '@testing-library/react-native';
import { router } from 'expo-router';
import { useNotificationHandler } from '../useNotificationHandler.ts';
import { AppState } from 'react-native';
import { getLastNotificationResponseAsync, addNotificationResponseReceivedListener, shownAlertData } from '../../lib/safeNotifications.ts';
import { ensureReturnAlertChannel, serverReminderArrived } from '../../components/layover/layoverReturnAlerts.ts';
import type { NotificationResponse } from 'expo-notifications'; import { COVER_GONE_MS, coverOpened } from '../../lib/covers.ts';

const mockSession = { userId: 'owner', sessionRevision: 1, loading: false };
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn() } }));
// NOTE: intentional session stub. The root layout supplies this state while hydrating.
jest.mock('../../context/SessionContext', () => ({ useSession: () => mockSession }));
jest.mock('../../lib/safeNotifications.ts', () => ({
  ...jest.requireActual('../../lib/safeNotifications.ts'),
  getLastNotificationResponseAsync: jest.fn(),
  addNotificationResponseReceivedListener: jest.fn(),
  shownAlertData: jest.fn(async () => []),
}));
// NOTE: intentional stub — what these two do is proven in layoverReturnAlerts.serverReminders.component.test.ts.
jest.mock('../../components/layover/layoverReturnAlerts.ts', () => ({ ensureReturnAlertChannel: jest.fn(async () => true), serverReminderArrived: jest.fn(async () => {}) }));
const shown = jest.mocked(shownAlertData);
const last = jest.mocked(getLastNotificationResponseAsync);
const listen = jest.mocked(addNotificationResponseReceivedListener);
const remove = jest.fn();
let delivered = 123456789; // each tap in this file is a separate delivery
const tap = (data: Record<string, unknown>, identifier = 'notice') => ({
  notification: { date: ++delivered, request: { identifier, content: { data } } },
  actionIdentifier: 'default',
} as NotificationResponse);
const deliver = (notice: NotificationResponse) => listen.mock.calls.at(-1)![0](notice);

beforeEach(() => {
  jest.clearAllMocks();
  last.mockReset().mockResolvedValue(null);
  shown.mockReset().mockResolvedValue([]);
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

describe("the server's layover reminders take back the phone's own alert (roadmap line 342)", () => {
  const reminder = { actionUrl: '/airport/sessions/s1', layoverReminder: { layoverId: 's1', rung: 'RETURN_NOW', deadline: '2026-12-27T13:00:00.000Z' } };

  it('its channel is made ready, and one that came while the app was closed is seen at the start and whenever the app comes to the front', async () => {
    shown.mockResolvedValueOnce([reminder]).mockResolvedValue([{ actionUrl: '/event/e1' }]);
    const screen = await renderHook(useNotificationHandler);
    await act(async () => {});
    const onState = jest.mocked(AppState.addEventListener).mock.calls.at(-1)![1] as (state: string) => void; // React Native's own jest mock
    expect(ensureReturnAlertChannel).toHaveBeenCalledTimes(1);
    expect(jest.mocked(serverReminderArrived).mock.calls).toEqual([[reminder]]);
    await act(async () => { onState('background'); });
    expect(shown).toHaveBeenCalledTimes(1);
    await act(async () => { onState('active'); });
    expect(jest.mocked(serverReminderArrived).mock.calls).toEqual([[reminder], [{ actionUrl: '/event/e1' }]]);
    await screen.unmount();
  });

  it('a tapped one is no longer among the shown ones: the tap says it', async () => {
    await renderHook(useNotificationHandler);
    await act(async () => deliver(tap(reminder)));
    expect(jest.mocked(serverReminderArrived).mock.calls).toEqual([[reminder]]);
    expect(router.push).toHaveBeenCalledWith('/layover/s1');
  });
});

it('an alert that another account had set on this phone opens nothing; ones of this account and unmarked ones open', async () => {
  await renderHook(useNotificationHandler);
  await act(async () => {
    deliver(tap({ actionUrl: '/layover/old', forAccount: 'somebody-else' }, 'a'));
    deliver(tap({ actionUrl: '/layover/mine', forAccount: 'owner' }, 'b'));
    deliver(tap({ actionUrl: '/layover/plain' }, 'c'));
  });
  expect(jest.mocked(router.push).mock.calls).toEqual([['/layover/mine'], ['/layover/plain']]);
});

const FEATURED = { eventType: 'featured.permission_request', notificationId: 'note1', actionUrl: '/post/p1?featured_permission=1' };
for (const mode of ['cold', 'warm']) {
  it(mode + ' Featured permission tap opens the decision entry, not the post, from the notice id alone', async () => {
    // Push metadata is spread into data; none of it may reach the URL.
    const notice = tap({ ...FEATURED, featuredId: 'f1', postId: 'p1', category: 'food', body: 'private text' });
    if (mode === 'cold') last.mockResolvedValueOnce(notice);
    await renderHook(useNotificationHandler);
    if (mode === 'warm') await act(async () => { deliver(notice); deliver(notice); });
    expect(jest.mocked(router.push).mock.calls).toEqual([['/notifications?featuredRequest=note1']]);
  });
}
it('keeps the legacy marker working without a notice id and leaves ordinary post links alone', async () => {
  await renderHook(useNotificationHandler);
  await act(async () => {
    deliver(tap({ actionUrl: '/post/p1?featured_permission=1' }, 'legacy'));
    deliver(tap({ actionUrl: '/post/p2', eventType: 'comment', notificationId: 'c1' }, 'plain'));
  });
  expect(jest.mocked(router.push).mock.calls).toEqual([['/notifications?featuredPost=p1'], ['/post/p2']]);
});
it('does not open a Featured entry for a different account\'s late cold-start tap', async () => {
  let resolve!: (response: NotificationResponse) => void;
  last.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const screen = await renderHook(useNotificationHandler);
  mockSession.userId = 'other';
  mockSession.sessionRevision++;
  await screen.rerender(undefined);
  await act(async () => resolve(tap(FEATURED, 'old')));
  expect(router.push).not.toHaveBeenCalled();
});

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

describe('the gate unmounts the hook while an account signs in', () => {
  const sessionAs = async (userId: string | null, before?: { unmount: () => unknown }) => {
    await before?.unmount();
    Object.assign(mockSession, { userId, sessionRevision: mockSession.sessionRevision + 1 });
    return renderHook(useNotificationHandler);
  };

  it.each(['cold', 'warm'])('does not reopen a %s tap for the next account or the same one', async mode => {
    const notice = tap({ actionUrl: '/trip/a-private' });
    if (mode === 'cold') last.mockResolvedValue(notice);
    let screen = await renderHook(useNotificationHandler);
    if (mode === 'warm') await act(async () => deliver(notice));
    last.mockResolvedValue(notice);
    for (const next of [null, 'other', null, 'owner']) screen = await sessionAs(next, screen);
    expect(jest.mocked(router.push).mock.calls).toEqual([['/trip/a-private']]);
  });

  it('opens a tap made while signed out again after sign-in, once', async () => {
    const notice = tap({ actionUrl: '/event/e7' });
    mockSession.userId = null as never;
    let screen = await renderHook(useNotificationHandler);
    await act(async () => { deliver(notice); deliver(notice); });
    expect(router.push).toHaveBeenCalledTimes(1);
    last.mockResolvedValue(notice);
    screen = await sessionAs('owner', screen);
    expect(router.push).toHaveBeenCalledTimes(2);
    expect(router.push).toHaveBeenLastCalledWith('/event/e7');
    screen = await sessionAs(null, screen);
    await sessionAs('other', screen);
    expect(router.push).toHaveBeenCalledTimes(2);
  });

  it('still opens a new tap for the next account', async () => {
    const old = tap({ actionUrl: '/trip/a-private' });
    last.mockResolvedValue(old);
    const screen = await renderHook(useNotificationHandler);
    last.mockResolvedValue(tap({ actionUrl: '/trip/b-own' }));
    await sessionAs('other', screen);
    expect(jest.mocked(router.push).mock.calls).toEqual([['/trip/a-private'], ['/trip/b-own']]);
  });
});

it('a tapped notification closes the sheet that lies over the page, and its page opens once the sheet has left', async () => {
  jest.useFakeTimers();
  try {
    const back = jest.fn(() => leave());
    const leave = coverOpened(back);
    await renderHook(useNotificationHandler);
    await act(async () => { deliver(tap({ actionUrl: '/trip/trip1' })); });
    expect(back).toHaveBeenCalledTimes(1);
    expect(router.push).not.toHaveBeenCalled();
    await act(async () => { await jest.advanceTimersByTimeAsync(COVER_GONE_MS); });
    expect(jest.mocked(router.push).mock.calls).toEqual([['/trip/trip1']]);
  } finally { jest.useRealTimers(); }
});
