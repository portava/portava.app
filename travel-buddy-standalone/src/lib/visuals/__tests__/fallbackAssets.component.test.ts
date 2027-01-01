import { Image, Platform } from 'react-native';
import { fallbackUriFor } from '../fallbackAssets.ts';

// What Metro puts in the place of require('x.webp') on web: an object, or the bare path of a picture without a size.
// NOTE: intentionally exhaustive — a picture is one value, not a module with exports.
jest.mock('../../../../assets/fallbacks/beach.webp', () => ({ uri: '/assets/assets/fallbacks/beach.webp', width: 800, height: 600 }));
jest.mock('../../../../assets/fallbacks/cafe.webp', () => '/assets/assets/fallbacks/cafe.webp');
jest.mock('../../../../assets/fallbacks/hotel.webp', () => 7);

const os = Platform.OS;
afterEach(() => { Platform.OS = os; jest.restoreAllMocks(); });

it('on web gives the address the bundler serves the picture at', () => {
  Platform.OS = 'web';
  expect(fallbackUriFor('beach')).toBe('/assets/assets/fallbacks/beach.webp');
  expect(fallbackUriFor('cafe')).toBe('/assets/assets/fallbacks/cafe.webp');
});

it('gives nothing rather than an address that cannot open', () => {
  Platform.OS = 'web';
  expect(fallbackUriFor('hotel')).toBeNull();
  expect(fallbackUriFor('no-such-picture')).toBeNull();
});

it('on a phone asks React Native for the address', () => {
  Platform.OS = 'ios';
  jest.spyOn(Image, 'resolveAssetSource').mockReturnValue({ uri: 'file://hotel.webp', width: 1, height: 1, scale: 1 });
  expect(fallbackUriFor('hotel')).toBe('file://hotel.webp');
});
