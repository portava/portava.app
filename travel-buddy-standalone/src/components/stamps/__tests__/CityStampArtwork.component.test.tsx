import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { UniversalStampArtwork } from '../UniversalStampArtwork.tsx';
import { StampArtwork } from '../../StampArtwork.tsx';
import { StampShareCard } from '../../StampShareCard.tsx';
import { mapStamp, toLegacyStamp } from '../../../services/passportStampMappers.ts';
import { stampToLegacy } from '../../../services/stampShareUtils.ts';
import { scenes } from '../../../lib/cityStamps/catalog.ts';

jest.mock('expo-image', () => ({ ...jest.requireActual('expo-image'), Image: require('react-native').View }));

function expectIllustration() {
  const paths = JSON.stringify(screen.toJSON()).match(/"type":"RNSVGPath"/g);
  expect(paths?.length).toBeGreaterThan(8);
}

const row = mapStamp({
  id: 'a', city: 'Cebu City', country: 'Philippines', sourceType: 'posts', verificationLevel: 'verified',
  definition: { stamp_type: 'location', name: 'City Explorer', slug: 'city_explorer' },
});

it('renders the same city in a chip, grid, enlarged detail and the public share card', async () => {
  const stamp = toLegacyStamp(row);
  const press = jest.fn();
  const view = await render(<StampArtwork stamp={stamp} size={44} onPress={press} />);
  expectIllustration();
  await fireEvent.press(screen.getByRole('button'));
  expect(press).toHaveBeenCalledTimes(1);
  for (const size of [80, 180]) {
    await view.rerender(<StampArtwork stamp={stamp} size={size} />);
    expect(screen.getByTestId('city-stamp-artwork')).toBeTruthy();
    expect(StyleSheet.flatten(screen.getByTestId('city-stamp-artwork').props.style).width).toBe(size);
  }
  const shared = stampToLegacy(row);
  await view.rerender(<StampShareCard stamp={shared} />);
  expect(screen.getByTestId('city-stamp-artwork')).toBeTruthy();
  await view.rerender(<StampShareCard stamp={{ ...shared, universalArtworkUrl: 'https://cdn.example/cebu' }} visibility="private" />);
  expect(screen.queryByTestId('city-stamp-artwork')).toBeNull();
  expect(screen.queryByText('City Explorer')).toBeNull();
});

it('shows approved art first and switches directly to the city scene if both image sizes fail', async () => {
  const full = 'https://cdn.example/cebu.png';
  const thumb = 'https://cdn.example/cebu-thumb.png';
  const stamp = toLegacyStamp({ ...row, activeArtworkUrl: full });
  await render(<UniversalStampArtwork stamp={stamp} activeArtworkUrl={full} thumbnailUrl={thumb} />);
  const image = () => screen.getByTestId('stamp-artwork-image');
  expect(image().props.source.uri).toBe(thumb);
  await fireEvent(image(), 'error');
  expect(image().props.source.uri).toBe(full);
  await fireEvent(image(), 'error');
  expect(screen.getByTestId('city-stamp-artwork')).toBeTruthy();
  expectIllustration();
});

it('parses every illustrated plate in the actual React Native SVG renderer', async () => {
  const draw = (city: string, country: string) => (
    <StampArtwork stamp={{ ...toLegacyStamp(row), city, country }} size={180} />
  );
  const view = await render(draw('Tokyo', 'JP'));
  for (const { city, country } of scenes) {
    await view.rerender(draw(city, country));
    expectIllustration();
  }
});
