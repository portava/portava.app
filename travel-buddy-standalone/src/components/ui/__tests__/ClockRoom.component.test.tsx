/** The room for the clock: always in a window of its own, in a page sheet only where the phone has no such sheets. */
import React from 'react';
import { Platform, StyleSheet } from 'react-native';
import { render, screen } from '@testing-library/react-native';
import { ClockRoom } from '../ClockRoom.tsx';

jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 24, bottom: 0, left: 0, right: 0 }) }));
const own = Platform.OS;
afterEach(() => { Platform.OS = own; });

it.each([
  ['ios', false, 24], ['android', false, 24],
  ['ios', true, 0], ['android', true, 24],
] as const)('%s, page sheet %s: %d points', async (os, sheet, points) => {
  Platform.OS = os;
  await render(<ClockRoom sheet={sheet} ground="#000" />);
  const room = screen.queryByTestId('clock-room');
  expect(room ? StyleSheet.flatten(room.props.style) : { height: 0 }).toEqual(points ? { height: points, backgroundColor: '#000' } : { height: 0 });
});
