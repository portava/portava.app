/** The language of the app and the language that posts are translated into are two settings. Each page leads to the right one. */
import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { router } from 'expo-router';
import EditSettingsHub from '../index';
import ContentLanguageScreen from '../content-language';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

beforeEach(() => { jest.spyOn(router, 'push').mockImplementation(() => {}); });
afterEach(() => { jest.restoreAllMocks(); });

it.each([['the settings page', EditSettingsHub], ['the page for posts and messages', ContentLanguageScreen]])('%s leads to the language of the app', async (_name, Page) => {
  await render(<Page />);
  const row = screen.getByTestId('app-language');
  expect(within(row).getByText('App language')).toBeTruthy();
  expect(within(row).getByText('English')).toBeTruthy(); // the language it is in, by its own name
  await fireEvent.press(row);
  expect(jest.mocked(router.push).mock.calls).toEqual([['/settings/language']]);
});

it('the page for posts and messages no longer calls itself the display language', async () => {
  await render(<ContentLanguageScreen />);
  expect(screen.queryByText(/display language/i)).toBeNull();
  expect(screen.getByText('Translate posts and messages into')).toBeTruthy();
});

it('shows the language of the app apart from the list of languages for posts and messages', async () => {
  await render(<ContentLanguageScreen />);
  const page = JSON.stringify(screen.toJSON());
  const at = ['App language', 'Translate posts and messages into', 'Select language'].map((text) => page.indexOf(text));
  expect(at).not.toContain(-1);
  expect(at).toEqual([...at].sort((a, b) => a - b));
});
