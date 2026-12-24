/** Once a login has ended, nothing is left but the sign-in page. */
import * as React from 'react';
import { Alert, Text } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';
import {
  createNavigationContainerRef, createNavigatorFactory, NavigationContainer, StackActions, StackRouter, useNavigation, useNavigationBuilder,
} from '@react-navigation/native';
import { onlySignIn } from '../onlySignIn.ts';
import { useLeaveQuestion } from '../../hooks/useLeaveQuestion.ts';

let mockAuthed = true;
const mockListeners = new Set<() => void>();
// NOTE: exhaustive by design: only whether somebody is signed in counts here.
jest.mock('../../context/SessionContext.tsx', () => {
  const { useSyncExternalStore } = require('react');
  const useSession = () => ({
    configured: true, loading: false,
    isAuthed: useSyncExternalStore((l: () => void) => { mockListeners.add(l); return () => mockListeners.delete(l); }, () => mockAuthed),
  });
  return { useSession };
});
const { useSession } = jest.requireMock<{ useSession: () => { isAuthed: boolean } }>('../../context/SessionContext.tsx');

/** A stack with the real rules that draws every page it holds, as the phone's does. */
function Pages(props: { children: React.ReactNode }) {
  const { state, descriptors, NavigationContent } = useNavigationBuilder(StackRouter, props);
  return <NavigationContent>{state.routes.map((route) => <React.Fragment key={route.key}>{descriptors[route.key]!.render()}</React.Fragment>)}</NavigationContent>;
}
const stack = () => (createNavigatorFactory(Pages as never) as unknown as () => { Navigator: React.ComponentType<{ children: React.ReactNode }>; Screen: React.ComponentType<{ name: string; component: React.ComponentType }> })();
const Outer = stack(), Inner = stack();

const page = (name: string) => () => <Text>{name}</Text>;
function Tabs() {
  const navigation = useNavigation(), { isAuthed } = useSession();
  React.useEffect(() => { if (!isAuthed) void Promise.resolve().then(() => navigation.dispatch(onlySignIn as never)); }, [isAuthed, navigation]); // as app/(tabs)/_layout.tsx does
  return <Text>tabs</Text>;
}
function Edits() {
  useLeaveQuestion(true, () => Alert.alert('Discard changes?'));
  return <Text>edits</Text>;
}
const Auth = () => <Inner.Navigator><Inner.Screen name="onboarding" component={Onboarding} /><Inner.Screen name="sign-in" component={SignIn} /></Inner.Navigator>;
const Settings = page('settings'), Create = page('create'), SignIn = page('sign-in'), Onboarding = page('onboarding');
const names = () => screen.queryAllByText(/./).map((line) => line.props.children);

async function app() {
  mockAuthed = true;
  const ref = createNavigationContainerRef();
  await render(
    <NavigationContainer ref={ref}>
      <Outer.Navigator>
        <Outer.Screen name="(tabs)" component={Tabs} />
        <Outer.Screen name="settings" component={Settings} />
        <Outer.Screen name="edits" component={Edits} />
        <Outer.Screen name="create" component={Create} />
        <Outer.Screen name="(auth)" component={Auth} />
      </Outer.Navigator>
    </NavigationContainer>,
  );
  const seen: string[] = [];
  ref.addListener('state', () => { seen.push(ref.getRootState().routes.map(({ name }) => name).join(' > ')); });
  const go = (action: Parameters<typeof ref.dispatch>[0]) => act(async () => { ref.dispatch(action); });
  const signedIn = (now: boolean) => act(async () => { mockAuthed = now; mockListeners.forEach((l) => l()); });
  return { ref, go, seen, signedIn };
}
let asked: jest.SpyInstance;
beforeEach(() => { asked = jest.spyOn(Alert, 'alert').mockImplementation(() => {}); });
afterEach(() => { asked.mockRestore(); });

it('puts the sign-in page in the place of all pages, in one step', async () => {
  const { ref, go, seen, signedIn } = await app();
  await go(StackActions.push('settings')); await go(StackActions.push('create'));
  seen.length = 0;
  await signedIn(false);
  expect(names()).toEqual(['sign-in']);
  expect([...new Set(seen)]).toEqual(['(auth)']);
  expect(ref.canGoBack()).toBe(false);
});

it('leaves one set of tabs after signing in again', async () => {
  const { go, signedIn } = await app();
  await go(StackActions.push('settings'));
  await signedIn(false);
  await signedIn(true); await go(StackActions.replace('(tabs)'));
  expect(names()).toEqual(['tabs']);
});

it('does the same when the tabs themselves are in front', async () => {
  const { signedIn } = await app();
  await signedIn(false);
  expect(names()).toEqual(['sign-in']);
});

it('is not held up by a page with unsaved edits, in front or below', async () => {
  const { go, signedIn } = await app();
  await go(StackActions.push('edits'));
  await signedIn(false);
  expect([names(), asked.mock.calls]).toEqual([['sign-in'], []]);

  const again = await app();
  await again.go(StackActions.push('edits')); await again.go(StackActions.push('settings'));
  await again.signedIn(false);
  expect([names(), asked.mock.calls]).toEqual([['sign-in'], []]);
});
