// Appended to BrowserHost's native boundary fixture. Keep real UI and preferences.
import * as secure from 'expo-secure-store';
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(async () => {}), WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
}));

it('declines tools and cancels an invitation without losing the page or recording browsing data', async () => {
  await openHost();
  await currentPage({ title: 'Cafe guide' });
  await fireEvent.changeText(screen.getByTestId('test-website-form'), 'My table');
  await fireEvent.press(screen.getByTestId('browser-overflow'));
  await fireEvent.press(screen.getByText('Travel tools & privacy'));
  await fireEvent.press(screen.getByText('Browser privacy'));
  expect(screen.getByText('Link history · Off')).toBeTruthy();
  expect(screen.getByText('Personalize sponsored cards · Off')).toBeTruthy();
  await fireEvent.press(screen.getByText('Done'));
  await act(() => { expect(page().onRequest('https://rumazi.com/invite/test-token')).toBe(false); });
  await fireEvent.press(screen.getByText('Stay on this page'));
  expect(screen.queryByText('Open in Rumazi')).toBeNull();
  expect(screen.getByTestId('test-website-form').props.value).toBe('My table');
  expect(secure.setItemAsync).not.toHaveBeenCalled();
  expect(router.push).not.toHaveBeenCalled();
  expect(Linking.openURL).not.toHaveBeenCalled();
});
