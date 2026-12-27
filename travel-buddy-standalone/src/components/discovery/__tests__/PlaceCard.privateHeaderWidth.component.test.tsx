/**
 * Mount the real PlaceCard and DisplayMediaImage with a stubbed batch signer.
 * Private headers request the window width on both attempts. Provider URLs
 * pass through unchanged.
 */
import React from 'react';
import { Dimensions, PixelRatio } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

const mockImageLoads: string[] = [];
// NOTE: native image double — one entry for each native load.
jest.mock('expo-image', () => {
  const R = require('react') as typeof import('react');
  const { View } = require('react-native');
  return { Image: (props: { source: { uri: string }; onError?: () => void }) => {
    R.useEffect(() => { mockImageLoads.push(props.source.uri); }, [props.source.uri]);
    return <View {...props} />;
  } };
});

import type { DiscoveryPlace } from '../../../services/discovery.ts';
import type { batchSignUrls } from '../../../lib/batchSignMedia.ts';

let serial = 0;
const mockSign = jest.fn(async (urls: string[], _transform?: Parameters<typeof batchSignUrls>[1]) => {
  serial++;
  return new Map(urls.map(u => [u, `https://storage.example.test/signed/${encodeURIComponent(u)}?token=${serial}`]));
});
jest.mock('../../../lib/batchSignMedia', () => ({
  ...jest.requireActual('../../../lib/batchSignMedia'),
  batchSignUrls: (...args: Parameters<typeof batchSignUrls>) => mockSign(...args),
}));
jest.mock('../../../services/discovery', () => ({
  ...jest.requireActual('../../../services/discovery'),
  getDiscoveryPlaces: jest.fn(),
  getCachedDiscoveryPlaces: () => null,
  getPlaceLiveStatusCached: () => Promise.resolve(null),
}));
const Null = () => null;
jest.mock('../../../services/collections', () => ({
  ...jest.requireActual('../../../services/collections'),
  checkSaved: jest.fn().mockResolvedValue({ saved: false }),
  saveItem: jest.fn().mockResolvedValue(true),
  unsaveItem: jest.fn().mockResolvedValue(true),
}));
jest.mock('../../../services/discoveryBookmarks', () => ({
  ...jest.requireActual('../../../services/discoveryBookmarks'),
  getSavedListIds: jest.fn().mockResolvedValue(new Set()),
}));
jest.mock('../../PlanPickerController', () => ({
  ...jest.requireActual('../../PlanPickerController'),
  usePlanPicker: () => ({ open: jest.fn(), isAdded: () => false }),
}));
jest.mock('../TripWishlistPicker', () => ({
  ...jest.requireActual('../TripWishlistPicker'),
  TripWishlistPicker: Null,
}));

import { PlaceCard } from '../PlaceCard.tsx';

const PRIVATE_HEADER = 'post-media/owner-1/upload.jpg';
const PUBLIC_HEADER = 'https://img.example.test/provider.jpg';
const place = (headerImageUrl: string, headerImageSource: DiscoveryPlace['headerImageSource']): DiscoveryPlace => ({
  id: 'p1', name: 'Place 1', category: 'cafe', type: null, description: null,
  distanceKm: null, lat: null, lng: null, tags: [], address: null, website: null,
  phone: null, openingHours: null, rating: null, isOpenNow: null,
  headerImageUrl, headerImageSource,
});

const headerWidth = () => PixelRatio.getPixelSizeForLayoutSize(Dimensions.get('window').width);
const boundUris = () =>
  screen.container.queryAll(el => typeof el.props?.source?.uri === 'string').map(el => el.props.source.uri);

beforeEach(() => { mockSign.mockClear(); mockImageLoads.length = 0; });
afterEach(async () => { await act(async () => {}); });

it('signs a private header for the window width instead of the original', async () => {
  await render(<PlaceCard place={place(PRIVATE_HEADER, 'user_upload')} onPress={jest.fn()} onAddToPlan={jest.fn()} />);
  await act(async () => {});
  expect(headerWidth()).toBeGreaterThan(0);
  expect(mockSign).toHaveBeenCalledWith([PRIVATE_HEADER], { width: headerWidth(), quality: 80 });
  expect(mockSign.mock.calls.every(([, transform]) => transform?.width === headerWidth())).toBe(true);
  expect(boundUris()).toEqual([expect.stringContaining('/signed/')]);
});

it('re-signs after a failed load with the same rendition', async () => {
  await render(<PlaceCard place={place(PRIVATE_HEADER, 'user_upload')} onPress={jest.fn()} onAddToPlan={jest.fn()} />);
  await act(async () => {});
  const first = boundUris()[0];
  const [image] = screen.container.queryAll(el => el.props?.source?.uri === first);
  await act(async () => { await fireEvent(image, 'error'); });
  expect(mockSign).toHaveBeenCalledTimes(2);
  expect(mockSign.mock.calls[1]).toEqual([[PRIVATE_HEADER], { width: headerWidth(), quality: 80 }]);
  // The fresh signature is bound in place of the one that failed.
  expect(boundUris()).toHaveLength(1);
  expect(boundUris()[0]).not.toBe(first);
});

it('leaves a public header URL unsigned and unchanged', async () => {
  await render(<PlaceCard place={place(PUBLIC_HEADER, 'provider')} onPress={jest.fn()} onAddToPlan={jest.fn()} />);
  await act(async () => {});
  expect(mockSign).not.toHaveBeenCalled();
  expect(boundUris()).toEqual([PUBLIC_HEADER]);
});

describe('when the window gets another width, as after a turn of the device', () => {
  const original = { window: Dimensions.get('window'), screen: Dimensions.get('screen') };
  const widen = () => act(async () => {
    Dimensions.set({ ...original, window: { ...original.window, width: original.window.width + 300 } });
  });
  afterEach(async () => { await act(async () => { Dimensions.set(original); }); });

  it('keeps a public header, whose address holds no width', async () => {
    await render(<PlaceCard place={place(PUBLIC_HEADER, 'provider')} onPress={jest.fn()} onAddToPlan={jest.fn()} />);
    await act(async () => {});
    await widen();
    expect(mockImageLoads).toEqual([PUBLIC_HEADER]);
  });

  it('asks for a private header again at the new width', async () => {
    await render(<PlaceCard place={place(PRIVATE_HEADER, 'user_upload')} onPress={jest.fn()} onAddToPlan={jest.fn()} />);
    await act(async () => {});
    const before = headerWidth();
    await widen();
    expect(headerWidth()).toBeGreaterThan(before);
    expect(mockSign.mock.calls.map(([, transform]) => transform?.width)).toEqual([before, headerWidth()]);
    expect(mockImageLoads).toHaveLength(2);
  });
});
