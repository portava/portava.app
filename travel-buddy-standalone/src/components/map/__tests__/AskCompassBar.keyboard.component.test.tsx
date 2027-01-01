/** The Compass bar and "Meet here" hang at the bottom of the map. Without the room of the shared wrapper the keyboard covers them. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { Keyboard, Platform, StyleSheet, TextInput } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { KeyboardRoom } from '../../ui/KeyboardSafeView.tsx';
import { AskCompassBar } from '../AskCompassBar.tsx';
import { MeetHereSheet } from '../MeetHereSheet.tsx';

// NOTE: only the request behind the bar is replaced; the bar and its wrapper are real.
jest.mock('../../../services/compass.ts', () => ({ fetchCompassRecommendations: jest.fn() }));

function drawn(node: React.ReactElement) {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => { tree = TestRenderer.create(node); });
  return tree;
}
afterEach(() => { jest.restoreAllMocks(); });
const lifted = (tree: TestRenderer.ReactTestRenderer) => {
  const { props } = tree.root.findByType(KeyboardRoom);
  expect(props).toMatchObject({ behavior: 'padding', pointerEvents: 'box-none' });
  expect(StyleSheet.flatten(props.style) ?? {}).not.toHaveProperty('flex');
};

it('the bar on the map is lifted above the keyboard, and says when it is in use', () => {
  const onAsking = jest.fn();
  const tree = drawn(<AskCompassBar onResults={jest.fn()} onClear={jest.fn()} city="Lisbon" onAsking={onAsking} />);
  lifted(tree);
  act(() => { tree.root.findByType(TextInput).props.onFocus(); });
  act(() => { tree.root.findByType(TextInput).props.onBlur(); });
  expect(onAsking.mock.calls).toEqual([[true], [false]]); // the map draws no zoom buttons for that long
  act(() => { tree.unmount(); });
});

it('takes no touch in the empty room below it, where the map has its credit and "Center map on my location"', () => {
  const tree = drawn(<AskCompassBar onResults={jest.fn()} onClear={jest.fn()} city="Lisbon" bottomInset={34} />);
  const frame = tree.root.findAllByProps({ testID: 'ask-compass-frame' })[0]!;
  expect(StyleSheet.flatten(frame.props.style)).toMatchObject({ paddingBottom: 34 });
  expect(frame.props.pointerEvents).toBe('box-none');
  act(() => { tree.unmount(); });
});

it('takes the cursor when "Ask Compass" is chosen elsewhere on the map, once for each time', () => {
  jest.useFakeTimers();
  const bar = (askNow?: number) => <AskCompassBar onResults={jest.fn()} onClear={jest.fn()} city="Lisbon" askNow={askNow} />;
  const tree = drawn(bar(0));
  const focus = jest.spyOn(tree.root.findByType(TextInput).instance, 'focus'); focus.mockClear();
  const wait = () => act(() => { jest.advanceTimersByTime(1000); });
  wait(); expect(focus).not.toHaveBeenCalled(); // the map has only opened
  act(() => { tree.update(bar(1)); });
  expect(focus).not.toHaveBeenCalled(); // the menu is still closing, and would take the keyboard down with it
  wait(); expect(focus).toHaveBeenCalledTimes(1);
  act(() => { tree.update(bar(1)); }); wait(); expect(focus).toHaveBeenCalledTimes(1);
  act(() => { tree.update(bar(2)); }); wait(); expect(focus).toHaveBeenCalledTimes(2);
  act(() => { tree.update(bar(3)); tree.unmount(); }); wait(); expect(focus).toHaveBeenCalledTimes(2);
  jest.useRealTimers();
});

/** The most that the server takes of a field, read from its own rule. */
function serverMost(field: 'limit' | 'q'): number {
  const route = readFileSync(join(process.cwd(), '../artifacts/api-server/src/routes/compass.ts'), 'utf8');
  const rule = route.slice(route.indexOf('const recommendationsQuerySchema')).split('\n').find((line) => line.trim().startsWith(`${field}:`));
  const most = /\.max\((\d+)\)/.exec(rule ?? '');
  if (!most) throw new Error(`No maximum for "${field}" in recommendationsQuerySchema (routes/compass.ts): read it anew here`);
  return Number(most[1]);
}

it('asks for no more than the server gives or takes, which refuses the whole question otherwise', async () => {
  const { fetchCompassRecommendations: request } = jest.requireMock('../../../services/compass.ts') as { fetchCompassRecommendations: jest.Mock };
  request.mockClear(); request.mockResolvedValueOnce({ ok: true, data: { recommendations: [] } });
  const tree = drawn(<AskCompassBar onResults={jest.fn()} onClear={jest.fn()} city="Lisbon" />);
  act(() => { tree.root.findByType(TextInput).props.onChangeText('beaches'); });
  await act(async () => { tree.root.findByType(TextInput).props.onSubmitEditing(); });
  expect(request.mock.calls).toEqual([[expect.objectContaining({ q: 'beaches', city: 'Lisbon', surface: 'map', limit: 20 })]]);
  expect(20).toBeLessThanOrEqual(serverMost('limit'));
  expect(tree.root.findByType(TextInput).props.maxLength).toBeLessThanOrEqual(serverMost('q'));
  act(() => { tree.unmount(); });
});

it('says that a question is sent before its answer comes', async () => {
  const told: string[] = [];
  let answer!: (value: unknown) => void;
  (jest.requireMock('../../../services/compass.ts') as { fetchCompassRecommendations: jest.Mock }).fetchCompassRecommendations.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
  const tree = drawn(<AskCompassBar onAsk={() => told.push('asked')} onResults={() => told.push('answered')} onClear={jest.fn()} city="Lisbon" />);
  act(() => { tree.root.findByType(TextInput).props.onChangeText('beaches'); });
  await act(async () => { tree.root.findByType(TextInput).props.onSubmitEditing(); });
  expect(told).toEqual(['asked']);
  await act(async () => { answer({ ok: true, data: { recommendations: [] } }); });
  expect(told).toEqual(['asked', 'answered']);
  act(() => { tree.unmount(); });
});

it.each(['android', 'ios'] as const)('on %s a keyboard that is closed with "back" ends the asking on Android only', (os) => {
  jest.replaceProperty(Platform, 'OS', os);
  const stop = jest.fn();
  const listen = jest.spyOn(Keyboard, 'addListener').mockImplementation(() => ({ remove: stop }) as never);
  const tree = drawn(<AskCompassBar onResults={jest.fn()} onClear={jest.fn()} city="Lisbon" />);
  const blur = jest.spyOn(tree.root.findByType(TextInput).instance, 'blur');
  blur.mockClear(); // the stand-in of React Native shares one between all fields
  listen.mock.calls.filter(([name]) => name === 'keyboardDidHide').forEach(([, hidden]) => act(() => { hidden({ endCoordinates: { screenX: 0, screenY: 844, width: 390, height: 0 } } as never); }));
  // Android leaves the field in use when its keyboard is closed; on an iPhone the field itself ends it, and a "hidden" may come before "shown".
  expect(blur).toHaveBeenCalledTimes(os === 'android' ? 1 : 0);
  act(() => { tree.unmount(); });
  expect(stop.mock.calls.length).toBe(listen.mock.calls.length);
});

it('"Meet here" is lifted above the keyboard, with its button', () => {
  const tree = drawn(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, bottom: 34, left: 0, right: 0 } }}>
      <MeetHereSheet target={{ kind: 'coordinate', lat: 38.7, lng: -9.1 }} onClose={jest.fn()} />
    </SafeAreaProvider>,
  );
  lifted(tree);
  expect(tree.root.findByType(KeyboardRoom).findAll((n) => n.props.accessibilityLabel === 'Create the meeting point').length).toBeGreaterThan(0);
  act(() => { tree.unmount(); });
});
