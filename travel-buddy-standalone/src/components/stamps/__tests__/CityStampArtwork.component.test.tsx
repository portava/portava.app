import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { UniversalStampArtwork } from '../UniversalStampArtwork.tsx';
import { StampArtwork } from '../../StampArtwork.tsx';
import { PassportShareCard } from '../../PassportShareCard.tsx';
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

it('keeps a known city distinct even when its award has shared catalog art', async () => {
  const full = 'https://cdn.example/cebu.png';
  const thumb = 'https://cdn.example/cebu-thumb.png';
  const stamp = toLegacyStamp({ ...row, activeArtworkUrl: full });
  await render(<UniversalStampArtwork stamp={stamp} activeArtworkUrl={full} thumbnailUrl={thumb} />);
  expect(screen.queryByTestId('stamp-artwork-image')).toBeNull();
  expectIllustration();
});

it('keeps catalog thumbnails and full artwork for other awards', async () => {
  const full = 'https://cdn.example/gem.png';
  const thumb = 'https://cdn.example/gem-thumb.png';
  const stamp = { ...toLegacyStamp(row), city: null, kind: 'gem' as const, label: 'Hidden gem' };
  await render(<UniversalStampArtwork stamp={stamp} activeArtworkUrl={full} thumbnailUrl={thumb} />);
  const image = () => screen.getByTestId('stamp-artwork-image');
  expect(image().props.source.uri).toBe(thumb);
  await fireEvent(image(), 'error');
  expect(image().props.source.uri).toBe(full);
  await fireEvent(image(), 'error');
  expect(screen.queryByTestId('stamp-artwork-image')).toBeNull();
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

it('lays out up to three detailed public prints on a shared Passport and clears the strip on reset', async () => {
  const stamp = toLegacyStamp(row);
  const prints = ['First visit', 'Second day', 'Bus ride', 'Extra'].map((inscription, i) => ({
    ...stamp, id: String(i), personalStyle: { light: 'night' as const, activity: 'none' as const, district: '', inscription },
  }));
  const props = { username: 'ava', displayName: null, avatarUrl: null, tripCount: 2, stampCount: 4 };
  const tree = await render(<PassportShareCard {...props} prints={prints} />);
  expect(screen.getAllByTestId('city-stamp-artwork')).toHaveLength(3);
  expect(screen.getByLabelText(/Second day/)).toBeTruthy();
  expect(screen.queryByLabelText(/Extra/)).toBeNull();
  await tree.rerender(<PassportShareCard {...props} />);
  expect(screen.queryByTestId('city-stamp-artwork')).toBeNull();
});
