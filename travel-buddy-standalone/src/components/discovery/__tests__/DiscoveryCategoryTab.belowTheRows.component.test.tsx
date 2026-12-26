/**
 * The rows of the Discover tab (filters, "Featured", "Trails") float above the list, which leaves their height free. What
 * stands in for the list did not: on an iPhone "Trails" lay on "Singapore", and a tap on "Barcelona" did nothing.
 */
import React from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { getCachedDiscoveryPlaces, getDiscoveryPlaces } from '../../../services/discovery.ts';
import { DiscoveryCategoryTab } from '../DiscoveryCategoryTab.tsx';
import { PlaceSkeletonList } from '../PlaceSkeleton.tsx';

// NOTE: native GL is outside this test.
jest.mock('../DiscoveryMapView', () => ({ DiscoveryMapView: () => null }));
// NOTE: intentionally exhaustive — the real module imports Supabase.
jest.mock('../../../services/discovery', () => ({ getDiscoveryPlaces: jest.fn(), getCachedDiscoveryPlaces: jest.fn(() => null) }));
// NOTE: intentionally exhaustive — the real hook fetches from a remote API.
jest.mock('../../../hooks/usePopularCities', () => ({ usePopularCities: () => ({ places: [{ id: 'b', name: 'Barcelona' }], loading: false }) }));
// NOTE: intentional stubs — not under test; they pull native modules.
jest.mock('../PlaceCard', () => ({ __esModule: true, default: () => null }));
jest.mock('../../selectors/GlobalPlacePicker', () => ({ POPULAR: [], GlobalPlacePicker: () => null }));

const asked = getDiscoveryPlaces as jest.Mock;
let tree: TestRenderer.ReactTestRenderer;
const open = (destination: string) => act(async () => {
  tree = TestRenderer.create(
    <DiscoveryCategoryTab category="places" destination={destination} onSelectPlace={jest.fn()} onAddToPlan={jest.fn()}
      listTopInset={300} bottomInset={110} mapBottomInset={154} />,
  );
});
const says = (text: string) => JSON.stringify(tree.toJSON()).includes(JSON.stringify(text));
const free = () => {
  const { paddingTop, paddingBottom, flexGrow } = StyleSheet.flatten(tree.root.findByType(ScrollView).props.contentContainerStyle);
  return { above: paddingTop > 300, below: paddingBottom > 154, fills: flexGrow === 1 };
};
afterEach(() => { act(() => { tree.unmount(); }); });
beforeEach(() => { asked.mockReset(); (getCachedDiscoveryPlaces as jest.Mock).mockReturnValue(null); });

it('the cities to choose from stand below the rows and above the tab bar', async () => {
  await open('');
  expect(says('Barcelona')).toBe(true);
  expect(free()).toEqual({ above: true, below: true, fills: true });
});

it.each([
  ['nothing was found', { ok: true, data: { places: [], total: 0 } }, 'No places found'],
  ['it could not be loaded', { ok: false, error: 'offline' }, "Couldn't load places"],
])('so does the message when %s', async (_, answer, title) => {
  asked.mockResolvedValue(answer);
  await open('Paris');
  expect(says(title)).toBe(true);
  expect(free()).toEqual({ above: true, below: true, fills: true });
});

it('the grey cards while it loads begin where the list will', async () => {
  asked.mockReturnValue(new Promise(() => undefined));
  await open('Paris');
  const cards = tree.root.findByType(PlaceSkeletonList);
  expect(cards.props.top).toBe(300);
  expect(StyleSheet.flatten(cards.findAllByType(View)[0]!.props.style).paddingTop).toBeGreaterThan(300);
});
