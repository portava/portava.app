/** The clock over a page whose dark top, or whose tall photo, scrolls away. */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { DarkTop, PageClock, PhotoScroll, PhotoTop } from '../DarkPage.tsx';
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

it('puts the ground of the page behind the dark clock, so that no words run into it', async () => {
  await render(<PageClock past={false} />);
  expect(screen.queryByTestId('clock-ground')).toBeNull();
  await screen.rerender(<PageClock past />);
  expect(StyleSheet.flatten(screen.getByTestId('clock-ground').props.style)).toMatchObject({ position: 'absolute', top: 0, height: 47, backgroundColor: '#FFFFFF', pointerEvents: 'none' });
});

it('learns from the photo itself where it ends, and asks for one clock only', async () => {
  const seen: number[] = [];
  await render(<PhotoScroll testID="page" onScroll={(e) => seen.push(e.nativeEvent.contentOffset.y)}><View testID="photo"><PhotoTop /></View></PhotoScroll>);
  const scroll = (y: number) => fireEvent.scroll(screen.getByTestId('page'), { nativeEvent: { contentOffset: { x: 0, y } } });
  await scroll(900); // nobody has said yet how tall the photo is
  expect(screen.getAllByText(/clock/).map((c) => c.props.children)).toEqual(['light clock']);
  await fireEvent(screen.getByTestId('photo').children[0] as never, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 300 } } });
  await scroll(253);
  expect(screen.getByText('light clock')).toBeTruthy();
  await scroll(254);
  expect(screen.getAllByText(/clock/).map((c) => c.props.children)).toEqual(['dark clock']);
  expect(seen).toEqual([900, 253, 254]);
});

it('has a light clock of its own where the page does not look after it', async () => {
  await render(<PhotoTop />);
  expect(screen.getByText('light clock')).toBeTruthy();
});
