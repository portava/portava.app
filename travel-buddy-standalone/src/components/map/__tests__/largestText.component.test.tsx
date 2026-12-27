/**
 * The largest text size of the phone makes words more than three times as large. The bars of the map and of the pages
 * have one height, so words in them were cut in half: the city, the chips, the title of Messages. They now grow as far
 * as their bar allows. What a person reads scrolls instead (MapCarousel.cardHeight).
 */
import React from 'react';
import { StyleSheet, type TextStyle } from 'react-native';
import { render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { MapHeader, MAP_HEADER_HEIGHT } from '../MapHeader.tsx';
import { MapFilterChips, MAP_FILTER_CHIPS_HEIGHT } from '../MapFilterChips.tsx';
import { AppHeader, OVERLAY_HEADER_HEIGHT } from '../../ui/AppHeader.tsx';

/** How high the lines of these words become at the most; without a limit there is no most. */
const height = (...words: string[]) => words.reduce((sum, word) => {
  const { style, maxFontSizeMultiplier } = screen.getByText(word).props as { style: TextStyle; maxFontSizeMultiplier?: number };
  const { lineHeight, marginTop } = StyleSheet.flatten(style);
  return sum + (lineHeight as number) * (maxFontSizeMultiplier ?? Infinity) + Number(marginTop ?? 0);
}, 0);

it('the city of the map stays whole in its bar, with and without a district', async () => {
  const view = await render(<MapHeader city="Austin" />);
  expect(height('Austin')).toBeLessThan(MAP_HEADER_HEIGHT);
  expect(screen.getByText('Austin').props.maxFontSizeMultiplier).toBeGreaterThanOrEqual(1.5); // and still grows
  await view.rerender(<MapHeader city="Austin" area="Downtown" />);
  expect(height('Austin', 'Downtown')).toBeLessThan(MAP_HEADER_HEIGHT);
});

it('so do the chips and their numbers', async () => {
  await render(<MapFilterChips active="for_you" counts={{ for_you: 4 }} />);
  expect(height('For You')).toBeLessThan(MAP_FILTER_CHIPS_HEIGHT - 4);
  expect(height('4')).toBeLessThan(MAP_FILTER_CHIPS_HEIGHT - 4);
});

it('and the title of a page in its bar', async () => {
  await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, bottom: 34, left: 0, right: 0 } }}><AppHeader variant="detail" title="Messages" onBack={() => {}} /></SafeAreaProvider>);
  expect(height('Messages')).toBeLessThan(OVERLAY_HEADER_HEIGHT);
});
