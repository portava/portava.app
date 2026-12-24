/** The bar hangs at the bottom of the map. React Native's own wrapper counted from the bar's box and made no room, so the keyboard covered it. */
import React from 'react';
import { StyleSheet } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { KeyboardRoom } from '../../ui/KeyboardSafeView.tsx';
import { AskCompassBar } from '../AskCompassBar.tsx';

// NOTE: only the request behind the bar is replaced; the bar and its wrapper are real.
jest.mock('../../../services/compass.ts', () => ({ fetchCompassRecommendations: jest.fn() }));

it('the bar on the map is lifted above the keyboard', () => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => { tree = TestRenderer.create(<AskCompassBar onResults={jest.fn()} onClear={jest.fn()} city="Lisbon" />); });
  const { props } = tree.root.findByType(KeyboardRoom);
  expect(props).toMatchObject({ behavior: 'padding', pointerEvents: 'box-none' });
  expect(StyleSheet.flatten(props.style) ?? {}).not.toHaveProperty('flex');
  act(() => { tree.unmount(); });
});
