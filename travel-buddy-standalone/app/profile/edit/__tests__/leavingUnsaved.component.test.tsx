/**
 * Leaving a page with unsaved edits (useUnsavedGuard), with a real page in the library's real native stack, nested as
 * in the app. In a browser see leavingUnsaved.webrender.
 */
import { swipeBack } from '../../../../src/components/__tests__/iphoneSwipeBack.ts';
import React, { useEffect } from 'react';
import { Alert, Text } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { CommonActions, NavigationContainer, StackActions, createNavigationContainerRef, useNavigation } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { router } from 'expo-router';
import AboutScreen from '../about.tsx';
import { useSession } from '../../../../src/context/SessionContext.tsx';
import { getMyProfile, updateMyProfile } from '../../../../src/services/profile.ts';

const mockNav = createNavigationContainerRef<any>();
let mockSession = { configured: true, loading: false, isAuthed: true };
const mockSessionReaders = new Set<() => void>();

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useNavigation: () => jest.requireActual('@react-navigation/native').useNavigation(),
  router: {
    canGoBack: () => mockNav.canGoBack(),
    back: () => mockNav.goBack(),
    // As in the app, where the router's queue runs after the commit that asked for the step.
    replace: (page: string) => queueMicrotask(() => mockNav.dispatch(jest.requireActual('@react-navigation/native').StackActions.replace(page))),
  },
}));
jest.mock('../../../../src/context/SessionContext.tsx', () => ({
  ...jest.requireActual('../../../../src/context/SessionContext.tsx'),
  useSession: () => jest.requireActual('react').useSyncExternalStore((changed: () => void) => {
    mockSessionReaders.add(changed);
    return () => { mockSessionReaders.delete(changed); };
  }, () => mockSession),
}));
jest.mock('../../../../src/services/profile.ts', () => ({
  ...jest.requireActual('../../../../src/services/profile.ts'),
  getMyProfile: jest.fn(),
  updateMyProfile: jest.fn(),
}));

const Root = createNativeStackNavigator<any>();
const Edit = createNativeStackNavigator<any>();

/** As the tab bar does after a sign-out: every page below the one in front goes at once, and that one makes way for the sign-in page. */
function Tabs() {
  const { configured, loading, isAuthed } = useSession();
  const navigation = useNavigation();
  useEffect(() => {
    if (!configured || loading || isAuthed) return;
    navigation.dispatch(state => CommonActions.reset({ ...state, index: 0, routes: state.routes.slice(state.index, state.index + 1) } as any));
    router.replace('sign-in');
  }, [configured, loading, isAuthed, navigation]);
  return <Text>Home</Text>;
}
const Help = () => <Text>Help</Text>;
const EditPages = () => <Edit.Navigator><Edit.Screen name="about" component={AboutScreen} /></Edit.Navigator>;
const SignIn = () => <Text>Sign in</Text>;

const alert = jest.spyOn(Alert, 'alert');
const page = () => mockNav.getCurrentRoute()?.name;
const chosen = (interest: string) => screen.getByRole('checkbox', { name: interest }).props.accessibilityState.selected;
const answer = (text: string) => act(async () => {
  alert.mock.calls.at(-1)![2]!.find(button => button.text === text)!.onPress?.();
});

async function signOut() {
  await act(async () => {
    mockSession = { ...mockSession, isAuthed: false };
    for (const changed of [...mockSessionReaders]) changed();
  });
  await act(async () => {}); // the step to the sign-in page
}

beforeEach(async () => {
  alert.mockReset();
  mockSession = { configured: true, loading: false, isAuthed: true };
  jest.mocked(getMyProfile).mockResolvedValue({ ok: true, data: { interests: ['Food'], travelStyles: [], travelStyle: null } } as any);
  jest.mocked(updateMyProfile).mockReset().mockResolvedValue({ ok: true, data: {} } as any);
  await render(
    <NavigationContainer ref={mockNav}>
      <Root.Navigator>
        <Root.Screen name="tabs" component={Tabs} />
        <Root.Screen name="edit" component={EditPages} />
        <Root.Screen name="help" component={Help} />
        <Root.Screen name="sign-in" component={SignIn} />
      </Root.Navigator>
    </NavigationContainer>,
  );
  await act(async () => { mockNav.navigate('edit'); });
  await screen.findByText('Interests');
});

const edit = (interest = 'Music') => fireEvent.press(screen.getByRole('checkbox', { name: interest }));

it('leaves at once when nothing was changed', async () => {
  expect(await swipeBack('edit')).toBe(false);
  expect(page()).toBe('tabs');
  expect(alert).not.toHaveBeenCalled();
});

it('asks before a swipe takes the page away, and Keep editing keeps it with the edits', async () => {
  await edit();
  expect(await swipeBack('edit')).toBe(true);
  expect(alert).toHaveBeenCalledTimes(1);
  expect(alert.mock.calls[0][0]).toBe('Discard changes?');
  await answer('Keep editing');
  expect(page()).toBe('about');
  expect(chosen('Music')).toBe(true);

  // Asked again the next time, and Discard goes back.
  expect(await swipeBack('edit')).toBe(true);
  await answer('Discard');
  expect(page()).toBe('tabs');
  expect(alert).toHaveBeenCalledTimes(2);
});

it('asks for the header button and for Android\'s back button, which go the same way', async () => {
  await edit();
  await fireEvent.press(screen.getByLabelText('Go back'));
  expect(alert).toHaveBeenCalledTimes(1);
  expect(page()).toBe('about');
  await answer('Discard');
  expect(page()).toBe('tabs');
});

it('goes back after a save without a question', async () => {
  await edit();
  await fireEvent.press(screen.getByText('Save changes'));
  expect(updateMyProfile).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(page()).toBe('tabs'), { timeout: 3000 });
  expect(alert).not.toHaveBeenCalled();
});

it('can save again what was changed while "Saved" was shown', async () => {
  await edit();
  await fireEvent.press(screen.getByText('Save changes'));
  await screen.findByText('Saved');
  await edit('Art');
  await waitFor(() => expect(alert).toHaveBeenCalledTimes(1), { timeout: 3000 });
  await answer('Keep editing');
  await fireEvent.press(await screen.findByText('Save changes', {}, { timeout: 3000 }));
  expect(updateMyProfile).toHaveBeenLastCalledWith({ interests: ['Food', 'Music', 'Art'] });
});

it('never holds up a sign-out', async () => {
  await edit();
  await signOut();
  expect(alert).not.toHaveBeenCalled();
  expect(page()).toBe('sign-in');
});

it('never holds up a sign-out with edits on a page below the one in front', async () => {
  await edit();
  await act(async () => { mockNav.dispatch(StackActions.push('help')); });
  expect(page()).toBe('help');
  await signOut();
  expect(alert).not.toHaveBeenCalled();
  expect(mockNav.getRootState().routes.map((route: { name: string }) => route.name)).toEqual(['sign-in']);
});

it('takes no other page away when the question is answered after a sign-out', async () => {
  await edit();
  await fireEvent.press(screen.getByLabelText('Go back'));
  await signOut();
  expect(page()).toBe('sign-in');
  await answer('Discard');
  expect(page()).toBe('sign-in');
  expect(alert).toHaveBeenCalledTimes(1);
});
