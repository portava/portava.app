/**
 * The headline and the tabs of Discover float above the list, which leaves their height free, and the rows under them
 * ("Featured", "Trails") stand in it. What stands in for the list did not leave that room: on an iPhone "Trails" lay on
 * "Singapore", and a tap on "Barcelona" did nothing.
 */
import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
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
const open = (destination: string, pick = jest.fn(), away = jest.fn()) => act(async () => {
  tree = TestRenderer.create(
    <DiscoveryCategoryTab category="places" destination={destination} onSelectPlace={jest.fn()} onAddToPlan={jest.fn()}
      onPickDestination={pick} onListScroll={away} strips={<Text>rows above the list</Text>}
      listTopInset={300} bottomInset={110} mapBottomInset={154} />,
  );
});
const rowsIn = (list: TestRenderer.ReactTestInstance) => list.findAll(n => n.type === Text && n.props.children === 'rows above the list').length;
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
  expect(rowsIn(tree.root.findByType(ScrollView))).toBe(1);
  expect(free()).toEqual({ above: true, below: true, fills: true });
});

it('says how far it has scrolled, back at the top too, and picks the tapped city', async () => {
  const pick = jest.fn();
  const away = jest.fn();
  await open('', pick, away);
  const scroll = tree.root.findByType(ScrollView);
  act(() => scroll.props.onScroll({ nativeEvent: { contentOffset: { y: 28 } } }));
  expect(away).toHaveBeenLastCalledWith(28);
  act(() => scroll.props.onScroll({ nativeEvent: { contentOffset: { y: 0 } } }));
  expect(away).toHaveBeenLastCalledWith(0);
  act(() => tree.root.findByProps({ accessibilityRole: 'button' }).props.onPress());
  expect(pick).toHaveBeenCalledWith({ id: 'b', name: 'Barcelona' });
});

it.each([
  ['nothing was found', { ok: true, data: { places: [], total: 0 } }, 'No places found'],
  ['it could not be loaded', { ok: false, error: 'offline' }, "Couldn't load places"],
])('so does the message when %s', async (_, answer, title) => {
  asked.mockResolvedValue(answer);
  await open('Paris');
  expect(says(title)).toBe(true);
  expect(rowsIn(tree.root.findByType(ScrollView))).toBe(1);
  expect(free()).toEqual({ above: true, below: true, fills: true });
});

it('the grey cards while it loads begin where the list will', async () => {
  asked.mockReturnValue(new Promise(() => undefined));
  await open('Paris');
  const cards = tree.root.findByType(PlaceSkeletonList);
  // The list opens with its places and the rows follow the third of them, so there is nothing to draw above the grey cards.
  expect(rowsIn(cards)).toBe(0);
  expect(cards.props.top).toBe(300);
  expect(StyleSheet.flatten(cards.findAllByType(View)[0]!.props.style).paddingTop).toBeGreaterThan(300);
});
