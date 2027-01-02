/**
 * The shared wide button keeps room for its label.
 *
 * It carried `flex: 1`, which shares the width of a row. In a footer or a sheet, where it stands alone or below another
 * one, that is a height of nothing plus padding: on a phone "Send offer" and "Save package" were empty strips of 26
 * points, and on a page with room to spare "Back to dashboard" filled the whole rest of it. A browser lays the same
 * style out by its content, so it never showed there. Jest computes no layout, so this pins the style that decides it.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { TravelButton } from '../primitives.tsx';

it.each(['primary', 'secondary', 'ghost'] as const)('a wide %s button takes the width and is as high as its label needs', async (variant) => {
  const press = jest.fn();
  await render(<TravelButton label="Send offer" variant={variant} full onPress={press} />);
  const style = StyleSheet.flatten(screen.getByRole('button').props.style);
  expect(style).toMatchObject({ width: '100%', flexShrink: 1 });
  expect([style.flex, style.flexGrow, style.flexBasis, style.height]).toEqual([undefined, undefined, undefined, undefined]);
  await fireEvent.press(screen.getByText('Send offer'));
  expect(press).toHaveBeenCalledTimes(1);
});

it('a button that is not wide stays as wide as its label', async () => {
  await render(<TravelButton label="Back" variant="ghost" />);
  const style = StyleSheet.flatten(screen.getByRole('button').props.style);
  expect([style.width, style.flex]).toEqual([undefined, undefined]);
});
