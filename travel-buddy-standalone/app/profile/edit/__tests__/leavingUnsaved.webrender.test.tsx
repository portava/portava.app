/** Leaving a page with unsaved edits in a browser: the browser's own question decides (useUnsavedGuard). On a phone see leavingUnsaved.component. */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Text } from 'react-native';
import { NavigationContainer, createNavigationContainerRef } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import AboutScreen from '../about.tsx';

const mockNav = createNavigationContainerRef<any>();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useNavigation: () => jest.requireActual('@react-navigation/native').useNavigation(),
  router: { canGoBack: () => mockNav.canGoBack(), back: () => mockNav.goBack() },
}));
// NOTE: the real context imports the Supabase client; only useSession is read.
jest.mock('../../../../src/context/SessionContext.tsx', () => ({ useSession: () => ({ configured: true, loading: false, isAuthed: true }) }));
// NOTE: the real module imports the Supabase client; these are all that the page and the save flow use of it.
jest.mock('../../../../src/services/profile', () => ({
  getMyProfile: jest.fn(async () => ({ ok: true, data: { interests: ['Food'], travelStyles: [], travelStyle: null } })),
  updateMyProfile: jest.fn(),
}));

// jsdom has none, and the page's size is not under test.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

const Stack = createNativeStackNavigator<any>();
const Home = () => <Text>Home</Text>;
let root: Root;
beforeEach(async () => {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => {
    root.render(
      <NavigationContainer ref={mockNav}>
        <Stack.Navigator>
          <Stack.Screen name="tabs" component={Home} />
          <Stack.Screen name="about" component={AboutScreen} />
        </Stack.Navigator>
      </NavigationContainer>,
    );
  });
  await act(async () => { mockNav.navigate('about'); });
});
afterEach(async () => { await act(async () => { root.unmount(); }); document.body.innerHTML = ''; });

const page = () => mockNav.getCurrentRoute()?.name;
const press = (selector: string, text = '') => act(async () => {
  Array.from(document.querySelectorAll<HTMLElement>(selector)).find(node => node.textContent === text)!.click();
});

it('asks once for each try, stays on Cancel and leaves on OK', async () => {
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
  await press('[role="checkbox"]', 'Music');
  await press('[aria-label="Go back"]');
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(page()).toBe('about');
  confirm.mockReturnValue(true);
  await press('[aria-label="Go back"]');
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(page()).toBe('tabs');
});
