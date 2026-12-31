/**
 * What one can read and tap on a place card. On an iPhone 13 Pro the stamp button lay on the rating, and "Not interested",
 * the sixth action in a row for five, was cut off by the edge of the card.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { act, render, screen, within } from '@testing-library/react-native';
import type { DiscoveryPlace } from '../../../services/discovery.ts';

jest.mock('../../../services/discovery', () => ({
  ...jest.requireActual('../../../services/discovery'),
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

const ROOM = 320 - 2 * 16 - 2 * 4; // the narrowest phone less the margins of the card and of its words
const place = {
  id: 'p1', name: 'Place 1', category: 'cafe', type: null, description: null, distanceKm: null, lat: 41.4, lng: 2.17, tags: [],
  address: null, website: null, phone: null, openingHours: null, rating: 4.2, isOpenNow: null,
} as unknown as DiscoveryPlace;
const style = (id: string) => StyleSheet.flatten(screen.getByTestId(id).props.style);
const open = async () => {
  await render(<PlaceCard place={place} onPress={jest.fn()} onAddToPlan={jest.fn()} onAddToRoute={jest.fn()} rankSurface="discovery" onDismissed={jest.fn()} />);
  await act(async () => {});
};

it('the rating stands beside the stamp button, not under it', async () => {
  await open();
  const stamp = style('place-card-stamp-p1'), rating = style('place-card-rating-p1');
  expect(within(screen.getByTestId('place-card-rating-p1')).getByText('4.2')).toBeTruthy();
  expect(rating.right).toBeGreaterThanOrEqual(stamp.right + stamp.width);
});

it('the icons stay together and go to a row of their own when there is no room', async () => {
  await open();
  const icons = screen.getByTestId('place-card-dismiss-p1').parent!;
  expect(within(icons).getByTestId('place-card-save-p1')).toBeTruthy();
  expect(within(icons).getByTestId('place-card-wishlist-p1')).toBeTruthy();
  expect(within(icons).queryByTestId('place-card-directions-p1')).toBeNull();
  const row = StyleSheet.flatten(icons.parent!.props.style);
  expect(row.flexWrap).toBe('wrap');
  // The words take what they need, and a word that finds no room goes on below. The icons cannot shrink or part, so all
  // of them have to fit a row, on the narrowest phone too: with less, "Not interested" is cut off again.
  const three = 3 * style('place-card-save-p1').width;
  expect(three).toBeLessThanOrEqual(ROOM);
  expect(style('place-card-save-p1').width).toBeGreaterThanOrEqual(44);
});
