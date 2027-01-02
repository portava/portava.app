/**
 * The menu of a long press stays on the screen with all its rows.
 *
 * It was placed by an estimate of 50 points for a row, while a row with a reason on two lines takes 64: near the bottom
 * of the map its last row ran off the screen, and with large text more of them did, with no way to reach them.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { MapLongPressMenu } from '../MapLongPressMenu.tsx';

const mockWindow = { width: 390, height: 844, scale: 3, fontScale: 1 };
// NOTE: intentional stub — the module has this one export.
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockWindow }));
const mockInsets = { top: 47, bottom: 34, left: 0, right: 0 };
// NOTE: intentional stub — the menu only reads the safe area.
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => mockInsets }));

/** The menu for a bare spot, pressed at this height, after it was measured. */
async function open(y: number, height: number) {
  await render(<MapLongPressMenu visible target={{ kind: 'coordinate', lat: 30.28, lng: -97.75 }} anchor={{ x: 160, y }} onSelect={jest.fn()} onClose={jest.fn()} />);
  const menu = screen.getByTestId('map-long-press-menu');
  const most = StyleSheet.flatten(menu.props.style).maxHeight as number;
  await fireEvent(menu, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 252, height: Math.min(height, most ?? height) } } });
  const { top } = StyleSheet.flatten(screen.getByTestId('map-long-press-menu').props.style) as { top: number };
  return { top, bottom: top + Math.min(height, most ?? height) };
}

it.each([
  ['an iPhone 13 Pro', 844, 47, 34, 500],
  ['an iPhone SE', 667, 20, 0, 500],
  ['an iPhone SE with the largest text', 667, 20, 0, 1100],
  ['a wide window', 390, 0, 21, 500],
])('on %s, wherever the finger is', async (_, height, top, bottom, tall) => {
  Object.assign(mockWindow, { height }); Object.assign(mockInsets, { top, bottom });
  for (const y of [top + 10, height / 2, height - 60]) {
    const at = await open(y, tall);
    expect(at.top).toBeGreaterThanOrEqual(top);
    expect(at.bottom).toBeLessThanOrEqual(height - bottom);
    await screen.unmount();
  }
});

it('opens beside the finger where there is room', async () => {
  Object.assign(mockWindow, { height: 844 }); Object.assign(mockInsets, { top: 47, bottom: 34 });
  expect((await open(150, 400)).top).toBe(150 + 14);
  await screen.unmount();
  expect((await open(700, 400)).bottom).toBe(700 - 14);
});

it('scrolls its seven rows', async () => {
  await open(300, 500);
  const rows = screen.getByTestId('map-long-press-rows');
  expect(rows.type).toBe('RCTScrollView');
  expect(within(rows).getAllByRole('menuitem')).toHaveLength(7);
});
