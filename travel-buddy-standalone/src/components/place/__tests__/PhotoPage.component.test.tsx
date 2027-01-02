/**
 * The photograph at the top of a page: a thing with a picture of its own never shows the city's, not under it and not in
 * its place when it does not load, for it would pass for a picture of the thing.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { Text } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { cityPhotoUri } from '../../../lib/visuals/cityPhotos.ts';
import { PhotoPage } from '../PhotoPage.tsx';

jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default);
// NOTE: intentionally exhaustive, a gradient is a native module; what matters is which pictures are asked for.
jest.mock('expo-linear-gradient', () => ({ LinearGradient: () => null }));
// NOTE: intentionally exhaustive, as above.
jest.mock('expo-image', () => { const { View } = jest.requireActual('react-native'); return { Image: (props: object) => <View testID="city-picture" {...props} /> }; });
// NOTE: a picture of its own, reduced to its address and to not loading.
jest.mock('../../CachedImage.tsx', () => { const { View } = jest.requireActual('react-native'); return { CachedImage: (props: object) => <View testID="own-picture" {...props} /> }; });

const own = 'https://example.test/lane.jpg';
const page = (photo: string | null) => <PhotoPage name="Golden Gai" photo={photo} city="Tokyo" onBack={jest.fn()}>{null}</PhotoPage>;

it('shows the city only where the thing has no picture of its own', async () => {
  expect(cityPhotoUri('Tokyo')).toBeTruthy();
  const view = await render(page(null));
  expect(screen.getByTestId('city-picture')).toBeTruthy();
  await view.rerender(page(own));
  expect(screen.getByTestId('own-picture').props.source).toEqual({ uri: own });
  expect(screen.queryByTestId('city-picture')).toBeNull();
});

it('does not put the city in the place of a picture that does not load', async () => {
  await render(page(own));
  await fireEvent(screen.getByTestId('own-picture'), 'error');
  expect(screen.queryByTestId('own-picture')).toBeNull();
  expect(screen.queryByTestId('city-picture')).toBeNull();
});

it('leads back before everything on the page, for a keyboard and a screen reader', async () => {
  await render(<PhotoPage name="Golden Gai" onBack={jest.fn()} foot={<Text accessibilityRole="button">Get Directions</Text>}><Text accessibilityRole="button">Read more</Text></PhotoPage>);
  expect(screen.getAllByRole('button').map(button => button.props.accessibilityLabel ?? button.props.children)).toEqual(['Back', 'Read more', 'Get Directions']);
});
