/** The clock over a page whose dark top, or whose tall photo, scrolls away. */
import React from 'react';
import { StyleSheet, Text } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { DarkTop, PhotoScroll } from '../DarkPage.tsx';
import { color } from '../../../theme/tokens.ts';

jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }) }));
// The real one draws nothing: it tells the phone. Here it shows which clock was asked for.
jest.mock('expo-status-bar', () => ({ StatusBar: ({ style }: { style: string }) => { const { Text: Clock } = jest.requireActual('react-native'); return <Clock>{`${style} clock`}</Clock>; } }));

it('keeps the ground under a light clock dark, as high as the clock is', async () => {
  const { toJSON } = await render(<DarkTop />);
  expect(screen.getByText('light clock')).toBeTruthy();
  const strip = toJSON() as unknown as { props: { style: object; pointerEvents: string } };
  expect(StyleSheet.flatten(strip.props.style)).toMatchObject({ position: 'absolute', top: 0, height: 47, backgroundColor: color.ink });
  expect(strip.props.pointerEvents).toBe('none');
});

it('shows a light clock while the photo lies under it and a dark one after it', async () => {
  await render(<PhotoScroll photoHeight={300} testID="page"><Text>Buddy</Text></PhotoScroll>);
  const scroll = (y: number) => fireEvent.scroll(screen.getByTestId('page'), { nativeEvent: { contentOffset: { x: 0, y } } });
  expect(screen.getByText('light clock')).toBeTruthy();
  await scroll(253); // the photo still ends under the clock
  expect(screen.getByText('light clock')).toBeTruthy();
  await scroll(254);
  expect(screen.getByText('dark clock')).toBeTruthy();
  expect(screen.queryByText('light clock')).toBeNull();
  await scroll(0);
  expect(screen.getByText('light clock')).toBeTruthy();
});
