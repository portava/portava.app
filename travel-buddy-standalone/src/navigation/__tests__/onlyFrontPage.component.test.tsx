/** Signing out and in again must not leave the tabs of the person before below those of the next one. */
import * as React from 'react';
import { Text } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';
import {
  createNavigationContainerRef, createNavigatorFactory, NavigationContainer, StackActions, StackRouter, useNavigationBuilder,
} from '@react-navigation/native';
import { onlyFrontPage } from '../onlyFrontPage.ts';

/** A stack with the real rules that draws every page it holds, as the phone's does. */
function Pages(props: { children: React.ReactNode }) {
  const { state, descriptors, NavigationContent } = useNavigationBuilder(StackRouter, props);
  return <NavigationContent>{state.routes.map((route) => <React.Fragment key={route.key}>{descriptors[route.key]!.render()}</React.Fragment>)}</NavigationContent>;
}
const { Navigator, Screen } = (createNavigatorFactory(Pages as never) as unknown as () => { Navigator: React.ComponentType<{ children: React.ReactNode }>; Screen: React.ComponentType<{ name: string; component: React.ComponentType }> })();

const page = (name: string) => () => <Text>{name}</Text>;
const Tabs = page('tabs'), Settings = page('settings'), Booking = page('booking'), SignIn = page('sign-in');
const names = () => screen.queryAllByText(/./).map((line) => line.props.children);

async function app() {
  const ref = createNavigationContainerRef();
  await render(
    <NavigationContainer ref={ref}>
      <Navigator>
        <Screen name="tabs" component={Tabs} />
        <Screen name="settings" component={Settings} />
        <Screen name="booking" component={Booking} />
        <Screen name="sign-in" component={SignIn} />
      </Navigator>
    </NavigationContainer>,
  );
  const go = (action: Parameters<typeof ref.dispatch>[0]) => act(async () => { ref.dispatch(action); });
  return { ref, go };
}

it('leaves one set of tabs after signing out from Settings and in again', async () => {
  const { go } = await app();
  await go(StackActions.push('settings'));
  expect(names()).toEqual(['tabs', 'settings']);
  await go(onlyFrontPage as never);
  expect(names()).toEqual(['settings']);
  await go(StackActions.replace('sign-in'));
  await go(StackActions.replace('tabs'));
  expect(names()).toEqual(['tabs']);
});

it('drops every page below the one in front, which stays the same page', async () => {
  const { ref, go } = await app();
  await go(StackActions.push('booking')); await go(StackActions.push('settings'));
  const front = ref.getRootState().routes[2]!.key;
  await go(onlyFrontPage as never);
  expect(ref.getRootState().routes.map(({ key }) => key)).toEqual([front]);
  expect(ref.canGoBack()).toBe(false);
});

it('changes nothing when the tabs themselves are in front', async () => {
  const { ref, go } = await app();
  const before = ref.getRootState().routes;
  await go(onlyFrontPage as never);
  expect(ref.getRootState().routes).toEqual(before);
  expect(names()).toEqual(['tabs']);
});
