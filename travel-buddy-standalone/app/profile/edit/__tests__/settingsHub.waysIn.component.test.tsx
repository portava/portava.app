/**
 * Pages a traveler can only open from Edit & Settings. The older /settings
 * hub used to be their only way in, and no current page opens that hub.
 *
 * The rows are pressed inside a real stack: a row that is missing, or that
 * pushes a path without a page, does not land.
 */
import '../../../../__mocks__/reminderSessionFixture.ts';
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { NavigationContainer, createNavigationContainerRef } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { ...jest.requireActual('expo-router').router, push: (href: unknown) => mockPush(href) },
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../../../src/context/SessionContext'),
  useSession: () => ({ isAuthed: true, configured: true, userId: 'user-1' }),
}));
const mockReminder = {
  id: 'r-1', title: 'Pack the adapter', note: null, remindAt: new Date(Date.now() + 3_600_000).toISOString(),
  targetType: 'custom', targetId: null, tripId: null, targetLabel: null, status: 'upcoming',
  notificationId: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
};
jest.mock('../../../../src/services/reminders.ts', () => ({
  ...jest.requireActual('../../../../src/services/reminders.ts'),
  loadReminders: async () => [mockReminder],
}));

import EditSettingsHub from '../index';
import RemindersScreen from '../../../reminders/index';
import PrivacyInformationScreen from '../../../settings/privacy-policy';
import { PORTAVA_ROUTES } from '../../../../src/navigation/portavaRoutes';

const nav = createNavigationContainerRef<any>();
const Stack = createNativeStackNavigator<any>();

async function openHub() {
  mockPush.mockReset();
  mockPush.mockImplementation((href: string) => nav.navigate(href));
  await render(
    <NavigationContainer ref={nav}>
      <Stack.Navigator screenOptions={{ headerShown: false }}>
        <Stack.Screen name="/profile/edit" component={EditSettingsHub} />
        <Stack.Screen name="/reminders" component={RemindersScreen} />
        <Stack.Screen name="/settings/privacy-policy" component={PrivacyInformationScreen} />
      </Stack.Navigator>
    </NavigationContainer>,
  );
}

it('opens the reminders list, where a reminder can be changed or deleted', async () => {
  await openHub();
  await act(async () => { await fireEvent.press(screen.getByRole('button', { name: /^Reminders/ })); });
  expect(nav.getCurrentRoute()?.name).toBe('/reminders');
  const reminder = await screen.findByText('Pack the adapter');
  mockPush.mockReset();
  await fireEvent.press(reminder);
  expect(mockPush).toHaveBeenCalledWith('/reminders/r-1');
});

it('opens the privacy information page', async () => {
  await openHub();
  await act(async () => { await fireEvent.press(screen.getByRole('button', { name: /^Privacy information/ })); });
  expect(nav.getCurrentRoute()?.name).toBe('/settings/privacy-policy');
  expect(await screen.findByTestId('privacy-information-content')).toBeTruthy();
});

it('names pages the route registry knows', () => {
  const paths = PORTAVA_ROUTES.map(route => route.path);
  expect(paths).toEqual(expect.arrayContaining(['reminders/index', 'settings/privacy-policy']));
});

it.each([
  ['https://policy.privacy-fixture.com/privacy', 'Privacy policy and identity checks', 'Privacy policy'],
  ['https://placeholder.example.org/privacy', 'How identity checks work', 'About identity checks'],
])('keeps the profile entry and privacy page consistent with %s', async (policy, summary, heading) => {
  const oldPolicy = process.env.EXPO_PUBLIC_PRIVACY_POLICY_URL;
  try {
    process.env.EXPO_PUBLIC_PRIVACY_POLICY_URL = policy;
    await openHub();
    expect(screen.getByText(summary)).toBeTruthy();
    expect(screen.queryByText(/approval pending/i)).toBeNull();
    await act(async () => { await fireEvent.press(screen.getByRole('button', { name: /^Privacy information/ })); });
    expect(await screen.findByText(heading)).toBeTruthy();
  } finally {
    if (oldPolicy === undefined) delete process.env.EXPO_PUBLIC_PRIVACY_POLICY_URL;
    else process.env.EXPO_PUBLIC_PRIVACY_POLICY_URL = oldPolicy;
  }
});
