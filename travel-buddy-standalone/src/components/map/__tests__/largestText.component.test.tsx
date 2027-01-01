/**
 * The largest text size of the phone makes words more than three times as large. The bars of the map and of the pages
 * have one height, so words in them were cut in half: the city, the chips, the title of Messages. They now grow as far
 * as their bar allows, and the bar of a page grows with its name. What a person reads scrolls instead (MapCarousel.cardHeight).
 */
import React from 'react';
import { StyleSheet, type TextStyle } from 'react-native';
import { render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { displayWidth } from '../../../theme/brand.ts';
import { MapHeader, MAP_HEADER_HEIGHT } from '../MapHeader.tsx';
import { MapFilterChips, MAP_FILTER_CHIPS_HEIGHT } from '../MapFilterChips.tsx';
import { AppHeader } from '../../ui/AppHeader.tsx';

let mockFontScale = 1;
// NOTE: intentionally exhaustive — the module has this one hook, and the test sets what it answers.
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => ({ width: 390, height: 844, scale: 3, fontScale: mockFontScale }) }));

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

describe('and the name of a page in its bar', () => {
  afterEach(() => { mockFontScale = 1; });
  const open = (title: string, fontScale: number) => {
    mockFontScale = fontScale;
    return render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, bottom: 34, left: 0, right: 0 } }}><AppHeader variant="detail" title={title} onBack={() => {}} /></SafeAreaProvider>);
  };
  const beside = 390 - 2 * 20 - 44 - 12; // the screen without its edges, the back button and the gap after it

  it.each([1, 1.5, 3.1])('one word, with text %s times as large', async (fontScale) => {
    await open('Messages', fontScale);
    const drawn = StyleSheet.flatten(screen.getByText('Messages').props.style as TextStyle).fontSize! * fontScale;
    expect(drawn * displayWidth('Messages')).toBeLessThanOrEqual(beside + 1);
    expect(drawn).toBeGreaterThanOrEqual(28); // and never smaller than it is for everybody else
    expect(drawn).toBeLessThanOrEqual(28 * 1.7);
  });

  it('a long name takes two lines instead of being cut', async () => {
    await open("Maximiliane Featherstonehaugh's Followers", 3.1);
    const name = screen.getByText("Maximiliane Featherstonehaugh's Followers");
    expect(name.props.numberOfLines).toBe(2);
    expect(name.props.accessibilityRole).toBe('header');
  });
});
