// Appended to the integrated invite screen suite in the disposable tree.
import { openInAppBrowser } from '../../../src/lib/inAppBrowser.ts';
import { beginSignInRoute, routeSignedInViewer } from '../../../src/lib/postAuthRedirect.ts';

it.each(['https://rumazi.com', 'https://www.rumazi.com', 'travelbuddy://'])('returns a signed-out %s invitation to the same preview without accepting', async origin => {
  session(null);
  const navigation = require('expo-router').router;
  navigation.push = jest.fn();
  expect(await openInAppBrowser(origin + '/invite/link-b?redirect=ignored')).toBe(true);
  expect(navigation.push).toHaveBeenCalledWith('/invite/link-b');
  const path = navigation.push.mock.calls[0][0];
  mockInvite = path.split('/').at(-1);
  const ui = await render(<InviteLinkScreen />);
  await fireEvent.press(ui.getByText('Sign in'));
  expect(mockReplace).toHaveBeenCalledWith('/(auth)/sign-in');
  expect(request).not.toHaveBeenCalled();
  const finish = beginSignInRoute();
  const replace = jest.fn();
  routeSignedInViewer('alex', replace);
  finish({ userId: 'alex', onboarding: false });
  await Promise.resolve();
  expect(replace).toHaveBeenCalledWith(path);
  request.mockResolvedValueOnce(preview('River trip'));
  await act(async () => { session('alex'); });
  await ui.rerender(<InviteLinkScreen />);
  expect(await ui.findByText('River trip')).toBeTruthy();
  expect(postAuthDestination()).toBe('/(tabs)');
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][1]?.method ?? 'GET').toBe('GET');
});
