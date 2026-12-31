/** The three modes of Roam stand between "Mute" and "Create a post", also with large text of the phone. */
import React from 'react';
import { StyleSheet } from 'react-native';
import { render, screen } from '@testing-library/react-native';

let mockWindow = { width: 390, height: 844, scale: 2, fontScale: 1 };
// NOTE: intentional exhaustive stub, the size of the screen and of its text is under test.
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockWindow }));

import { MediaModeSelector } from '../MediaModeSelector.tsx';
import { modeRoom } from '../roamBars.ts';
import { displayWidth } from '../../../theme/brand.ts';

const MODES = [{ key: 'watch', label: 'Watch' }, { key: 'grid', label: 'Grid' }, { key: 'gems', label: 'Gems' }] as React.ComponentProps<typeof MediaModeSelector>['modes'];

it.each([[320, 1.35], [320, 2], [375, 2], [390, 2], [390, 3.1]])('at %d wide with text of %d the bar covers no neighbor', async (width, fontScale) => {
  mockWindow = { width, height: 844, scale: 2, fontScale };
  await render(<MediaModeSelector modes={MODES} selectedMode="watch" onSelect={jest.fn()} />);
  let wide = 0;
  for (const { key, label } of MODES) {
    const print = StyleSheet.flatten(screen.getByText(label).props.style).fontSize * fontScale, chip = StyleSheet.flatten(screen.getByTestId(`mode-chip-${key}`).props.style);
    expect(print).toBeGreaterThanOrEqual(15 - 0.01);
    // A browser drew the words with 0.96 of what `displayWidth` counts.
    wide += Math.max(chip.minWidth, displayWidth(label) * 0.96 * print + 2 * chip.paddingHorizontal);
  }
  expect(wide).toBeLessThanOrEqual(modeRoom(width) + 0.5);
});
