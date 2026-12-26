/** Once a login has ended, nothing is left but the sign-in page. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as React from 'react';
import { Alert, Platform, Text } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';
import {
  createNavigationContainerRef, createNavigatorFactory, NavigationContainer, StackActions, StackRouter, useNavigation, useNavigationBuilder,
} from '@react-navigation/native';
import { EndedLogin } from '../EndedLogin.tsx';
import { onlySignIn } from '../onlySignIn.ts';
import { useLeaveQuestion } from '../../hooks/useLeaveQuestion.ts';
import { onceNoPickerIsOpen, phonePicker } from '../../lib/media/phonePicker.ts';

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
let mockContainer: unknown;
jest.mock('expo-router', () => ({ ...jest.requireActual<object>('expo-router'), useNavigationContainerRef: () => mockContainer }));
const { useSession } = jest.requireMock<{ useSession: () => { isAuthed: boolean } }>('../../context/SessionContext.tsx');

/** A stack with the real rules that draws every page it holds, as the phone's does. */
function Pages(props: { children: React.ReactNode }) {
  const { state, descriptors, NavigationContent } = useNavigationBuilder(StackRouter, props);
  return <NavigationContent>{state.routes.map((route) => <React.Fragment key={route.key}>{descriptors[route.key]!.render()}</React.Fragment>)}</NavigationContent>;
}
const stack = () => (createNavigatorFactory(Pages as never) as unknown as () => { Navigator: React.ComponentType<{ children: React.ReactNode; initialRouteName?: string }>; Screen: React.ComponentType<{ name: string; component: React.ComponentType }> })();
const Whole = stack(), Outer = stack(), Inner = stack();

const page = (name: string) => () => <Text>{name}</Text>;
function Tabs() {
  const navigation = useNavigation(), { isAuthed } = useSession();
  React.useEffect(() => (isAuthed ? undefined : onceNoPickerIsOpen(() => navigation.dispatch(onlySignIn as never))), [isAuthed, navigation]); // as app/(tabs)/_layout.tsx does
  return <Text>tabs</Text>;
}
function Edits() {
  useLeaveQuestion(true, () => Alert.alert('Discard changes?'));
  return <Text>edits</Text>;
}
const Auth = () => <Inner.Navigator><Inner.Screen name="onboarding" component={Onboarding} /><Inner.Screen name="sign-in" component={SignIn} /></Inner.Navigator>;
const Settings = page('settings'), Create = page('create'), SignIn = page('sign-in'), Onboarding = page('onboarding');
const names = () => screen.queryAllByText(/./).map((line) => line.props.children);

/** `first`: the page the app begins with. A link opens one of its own, with no tabs below. */
async function app(first = '(tabs)', signedIn = true) {
  mockAuthed = signedIn;
  const ref = createNavigationContainerRef(); mockContainer = ref;
  const Root = () => ( // expo-router puts the pages of app/_layout.tsx into a stack of its own, too
    <>
      <Outer.Navigator initialRouteName={first}>
        <Outer.Screen name="(tabs)" component={Tabs} />
        <Outer.Screen name="settings" component={Settings} />
        <Outer.Screen name="edits" component={Edits} />
        <Outer.Screen name="create" component={Create} />
        <Outer.Screen name="(auth)" component={Auth} />
      </Outer.Navigator>
      <EndedLogin />
    </>
  );
  await render(<NavigationContainer ref={ref}><Whole.Navigator><Whole.Screen name="__root" component={Root} /></Whole.Navigator></NavigationContainer>);
  const seen: string[] = [], pages = () => ref.getRootState().routes[0]!.state!;
  ref.addListener('state', () => { seen.push(pages().routes.map(({ name }) => name).join(' > ')); });
  const go = (action: Parameters<typeof ref.dispatch>[0]) => act(async () => { ref.dispatch(action); });
  const signedInNow = (now: boolean) => act(async () => { mockAuthed = now; mockListeners.forEach((l) => l()); });
  return { ref, go, seen, pages, signedIn: signedInNow };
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

describe('in an app that a link had opened, with no tabs below', () => {
  it('the end of the login leads to the sign-in page as well', async () => {
    const { ref, go, seen, signedIn } = await app('settings');
    await go(StackActions.push('edits')); await go(StackActions.push('create'));
    seen.length = 0;
    await signedIn(false);
    expect([names(), asked.mock.calls]).toEqual([['sign-in'], []]);
    expect([...new Set(seen)]).toEqual(['(auth)']);
    expect(ref.canGoBack()).toBe(false);
    await signedIn(true); await go(StackActions.replace('settings')); await signedIn(false); // and once more
    expect(names()).toEqual(['sign-in']);
  });

  it('a page that somebody without a login has opened stays', async () => {
    const { signedIn } = await app('settings', false);
    await signedIn(false);
    expect(names()).toEqual(['settings']);
  });
});

it.each(['(tabs)', 'settings'])('a sign-in page that is in front already stays as it is, alone (above %s)', async (first) => {
  const { go, pages, signedIn } = await app(first);
  await go(StackActions.push('(auth)'));
  const front = pages().routes[1]!.key;
  await signedIn(false);
  expect(pages().routes.map(({ key }) => key)).toEqual([front]);
});

it('the root layout has that step beside its pages', () => {
  expect(readFileSync(join(__dirname, '../../../app/_layout.tsx'), 'utf8')).toMatch(/<\/Stack>\s*<RecoveryNavigation [^>]*\/><EndedLogin \/>/);
});

describe('with the camera or the photo library open', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });
  const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  /** Opens the library; the answer closes it, and an iPhone then needs a moment to put it away. */
  const library = () => { let close!: () => void; const answer = phonePicker(new Promise<void>((done) => { close = done; })); return async () => { close(); await act(async () => { await answer; }); }; };

  it.each(['(tabs)', 'settings'])('the pages stay until it is gone (above %s)', async (first) => {
    const { go, signedIn } = await app(first);
    await go(StackActions.push('create'));
    const pages = names(), close = library();
    await signedIn(false); await wait(60_000);
    expect(names()).toEqual(pages);
    await close(); await wait(500);
    expect(names()).toEqual(pages);
    await wait(300);
    expect(names()).toEqual(['sign-in']);
  });

  it('also when the login ends in the moment after the pick', async () => {
    const { signedIn } = await app(), close = library();
    await close(); await wait(100);
    await signedIn(false);
    expect(names()).toEqual(['tabs']);
    await wait(700);
    expect(names()).toEqual(['sign-in']);
  });

  it('nothing happens to somebody who is signed in again by then, and a failed picker holds nobody up', async () => {
    const { signedIn } = await app(), close = library();
    await signedIn(false); await signedIn(true); await close(); await wait(1000);
    expect(names()).toEqual(['tabs']);
    await expect(phonePicker(Promise.reject(new Error('no camera')))).rejects.toThrow('no camera');
    await wait(1000); await signedIn(false);
    expect(names()).toEqual(['sign-in']);
  });

  it('Android opens it as an app of its own, so nobody waits there', async () => {
    const platform = jest.replaceProperty(Platform, 'OS', 'android');
    const { signedIn } = await app(), close = library();
    await signedIn(false);
    expect(names()).toEqual(['sign-in']);
    platform.restore(); await close(); await wait(1000);
  });
});
