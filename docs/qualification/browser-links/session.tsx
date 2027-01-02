// Appended to the integration's SessionProvider suite. The SDK event is synthetic.
import { browserSessionStore } from '../../lib/browserSessionStore.ts';
import { openInAppBrowser } from '../../lib/inAppBrowser.ts';
import { updatePreferences, trustedBrowserOrigin } from '../../lib/browserPreferences.ts';
import { router } from 'expo-router';

// The Expo native stub has no scheduled notifications in this test account.
jest.mock('expo-notifications', () => ({
  ...jest.requireActual('expo-notifications'),
  getAllScheduledNotificationsAsync: jest.fn(async () => []),
}));

it.each([null, 'user-y'])('clears the browser, remembered invite and pending handoff when the SDK publishes %s', async next => {
  await mountProvider();
  const origin = 'https://dinner.example';
  await updatePreferences('user-x', p => ({ ...p, trusted: [origin] }));
  expect(trustedBrowserOrigin(origin)).toBe(true);
  setPostAuthRedirect('/invite/old');
  expect(browserSessionStore.open(origin + '/menu')).toBe(true);
  const push = jest.spyOn(router, 'push').mockImplementation(() => {});
  jest.useFakeTimers();
  try {
    expect(await openInAppBrowser('https://rumazi.com/invite/old')).toBe(true);
    expect(push).not.toHaveBeenCalled();
    expect(browserSessionStore.getSnapshot()).toBeNull();
    // Also leave a website visible while the first route is waiting to push.
    expect(browserSessionStore.open(origin + '/guide')).toBe(true);
    await act(async () => {
      mockAuthCallback!(next);
      expect(browserSessionStore.getSnapshot()).toBeNull();
      expect(trustedBrowserOrigin(origin)).toBe(false);
      expect(postAuthDestination()).toBe('/(tabs)');
      await jest.advanceTimersByTimeAsync(321);
    });
    expect(push).not.toHaveBeenCalled();
    await expect(updatePreferences('user-x')).rejects.toThrow();
  } finally {
    browserSessionStore.invalidate();
    push.mockRestore();
    jest.useRealTimers();
  }
});
