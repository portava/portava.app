/** The clock over the search page: light on the photograph, dark on paper, also beside the column of a wide screen. */
import React from 'react';
import { Text } from 'react-native';
import { render, screen } from '@testing-library/react-native';
import { COLUMN, SearchTop } from '../SearchParts.tsx';

let mockWidth = 390;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, ...jest.requireActual('react-native/Libraries/Utilities/useWindowDimensions'), default: () => ({ width: mockWidth, height: 844, fontScale: 1, scale: 1 }) }));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }) }));
// NOTE: the real one draws nothing, it tells the phone. Here it shows which clock was asked for.
jest.mock('expo-status-bar', () => ({ StatusBar: ({ style }: { style: string }) => { const { Text: Clock } = jest.requireActual('react-native'); return <Clock>{`${style} clock`}</Clock>; } }));

it.each([
  ['light on the photograph of a phone', 390, true, 'light clock'],
  ['dark once somebody types', 390, false, 'dark clock'],
  ['dark on a screen wider than the page', COLUMN + 80, true, 'dark clock'],
])('is %s', async (_what, width, start, clock) => {
  mockWidth = width;
  await render(<SearchTop start={start}><Text>Field</Text></SearchTop>);
  expect(screen.getByText(clock)).toBeTruthy();
});
