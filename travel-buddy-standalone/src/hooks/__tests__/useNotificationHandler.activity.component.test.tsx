import { renderHook, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import type { NotificationResponse } from 'expo-notifications';
import { getLastNotificationResponseAsync, addNotificationResponseReceivedListener } from '../../lib/safeNotifications.ts';
import { useNotificationHandler } from '../useNotificationHandler.ts';

jest.mock('../../lib/safeNotifications.ts', () => ({
  ...jest.requireActual('../../lib/safeNotifications.ts'),
  getLastNotificationResponseAsync: jest.fn(),
  addNotificationResponseReceivedListener: jest.fn(),
}));

function tap(data: Record<string, unknown>, title = 'New activity'): NotificationResponse {
  return { notification: { request: { content: { data, title } } } } as NotificationResponse;
}

it('cold and live OS taps open Activity for neutral alerts and historical tags, including legacy Memory invitations', async () => {
  const push = jest.spyOn(router, 'push').mockImplementation(() => {});
  const remove = jest.fn();
  let live!: (response: NotificationResponse) => void;
  jest.mocked(getLastNotificationResponseAsync).mockResolvedValue(tap({ actionUrl: '/notifications' }));
  jest.mocked(addNotificationResponseReceivedListener).mockImplementation(cb => { live = cb; return { remove }; });
  const mounted = await renderHook(() => useNotificationHandler());
  try {
    await waitFor(() => expect(push).toHaveBeenCalledWith('/notifications'));
    for (const type of ['pulse.user_tagged', 'telegraph.mention', 'trip.memory_tagged']) {
      live(tap({ eventType: type, actionUrl: '/memory/old' }));
    }
    live(tap({ screen: 'memory', actionUrl: '/memory/old' }, 'You were tagged in a Memory'));
    live(tap({ actionUrl: '/notifications' }));
    live(tap({ eventType: 'telegraph.message', actionUrl: '/messages/ordinary' }));
    expect(push.mock.calls.map(call => call[0])).toEqual([
      '/notifications', '/notifications', '/notifications', '/notifications', '/notifications', '/notifications', '/messages/ordinary',
    ]);
  } finally {
    await mounted.unmount();
    push.mockRestore();
  }
  expect(remove).toHaveBeenCalledTimes(1);
});
