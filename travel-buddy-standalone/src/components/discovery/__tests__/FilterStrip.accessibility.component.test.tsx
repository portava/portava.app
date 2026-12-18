import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { DiscoveryFilters } from '../../../services/discovery.ts';
import { FilterStrip } from '../DiscoveryCategoryTab.tsx';

const initial: DiscoveryFilters = { radiusKm: 10, openNow: true, minRating: null, sortBy: null };
const names = [
  'Within 5 kilometers', 'Within 10 kilometers', 'Within 25 kilometers', 'Within 50 kilometers',
  'Any rating', '3 stars or higher', '4 stars or higher', '4.5 stars or higher',
  'Top rated', 'Nearest', 'Most popular',
];
const button = (name: string) => screen.getByRole('button', { name });
function expectSelection(...selected: string[]) {
  expect(screen.getAllByRole('button')).toHaveLength(11);
  for (const name of names) {
    expect(button(name).props.accessibilityState.selected).toBe(selected.includes(name));
  }
}

it('announces all eleven choices from the filters accepted by the parent', async () => {
  const onChange = jest.fn();
  const strip = (filters: DiscoveryFilters) => <FilterStrip filters={filters} onChange={onChange} />;
  const { rerender } = await render(strip(initial));
  expectSelection('Within 10 kilometers', 'Any rating');
  await fireEvent.press(button('Within 25 kilometers'));
  const farther = { ...initial, radiusKm: 25 };
  expect(onChange).toHaveBeenLastCalledWith(farther);
  expectSelection('Within 10 kilometers', 'Any rating');
  await rerender(strip(farther));
  expectSelection('Within 25 kilometers', 'Any rating');
  await fireEvent.press(button('4.5 stars or higher'));
  const higher = { ...farther, minRating: 4.5 };
  expect(onChange).toHaveBeenLastCalledWith(higher);
  await rerender(strip(higher));
  expectSelection('Within 25 kilometers', '4.5 stars or higher');
  await fireEvent.press(button('Most popular'));
  const popular = { ...higher, sortBy: 'popular' };
  expect(onChange).toHaveBeenLastCalledWith(popular);
  await rerender(strip(popular));
  expectSelection('Within 25 kilometers', '4.5 stars or higher', 'Most popular');
  await fireEvent.press(button('Most popular'));
  expect(onChange).toHaveBeenLastCalledWith(higher);
  await rerender(strip(higher));
  expectSelection('Within 25 kilometers', '4.5 stars or higher');
  await rerender(strip(initial));
  expectSelection('Within 10 kilometers', 'Any rating');
});

it('keeps the location action available and announces locating, denial and recovery', async () => {
  const onChange = jest.fn();
  const unavailable = jest.fn();
  const props = { filters: initial, onChange, hasUserLocation: false, onNearestUnavailable: unavailable };
  const { rerender } = await render(<FilterStrip {...props} />);
  await fireEvent.press(button('Nearest, location required'));
  await rerender(<FilterStrip {...props} nearestLocating />);
  const busy = button('Nearest, locating');
  expect(busy.props.accessibilityState).toMatchObject({ busy: true, selected: false });
  await fireEvent.press(busy);
  await rerender(<FilterStrip {...props} locationPermissionDenied />);
  const denied = button('Nearest, location permission denied');
  expect(denied.props.accessibilityState).toMatchObject({ busy: false, selected: false });
  await fireEvent.press(denied);
  expect(unavailable).toHaveBeenCalledTimes(3);
  expect(onChange).not.toHaveBeenCalled();
  await fireEvent.press(button('Top rated'));
  expect(onChange).toHaveBeenLastCalledWith({ ...initial, sortBy: 'rating' });
  await fireEvent.press(button('Most popular'));
  expect(onChange).toHaveBeenLastCalledWith({ ...initial, sortBy: 'popular' });
  await rerender(<FilterStrip {...props} nearestLocating hasUserLocation />);
  expect(button('Nearest').props.accessibilityState).toMatchObject({ busy: false, selected: false });
  await fireEvent.press(button('Nearest'));
  const nearest = { ...initial, sortBy: 'nearest' };
  expect(onChange).toHaveBeenLastCalledWith(nearest);
  await rerender(<FilterStrip {...props} filters={nearest} hasUserLocation />);
  expectSelection('Within 10 kilometers', 'Any rating', 'Nearest');
});
