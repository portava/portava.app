import React from 'react';
import { StyleSheet } from 'react-native';
import { render, screen } from '@testing-library/react-native';
import { AvatarImage } from '../DisplayMediaImage.tsx';
import { color } from '../../../theme/tokens.ts';
import { brand } from '../../../theme/brand.ts';

const shown = () => StyleSheet.flatten(screen.getByTestId('face').props.style);

it('keeps the dark background under the white initials when the caller styles the circle with a pale one', async () => {
  await render(<AvatarImage testID="face" size={28} user={{ handle: 'lab_ana' }} style={{ backgroundColor: color.haze, marginLeft: 4 }} />);
  expect(screen.getByText('LA')).toBeTruthy();
  expect(shown()).toMatchObject({ backgroundColor: brand.ink, marginLeft: 4, width: 28 });
});
it('takes another background only as its own property', async () => {
  await render(<AvatarImage testID="face" size={28} user={{ handle: 'lab_ana' }} bg={color.ink} />);
  expect(shown().backgroundColor).toBe(color.ink);
});
