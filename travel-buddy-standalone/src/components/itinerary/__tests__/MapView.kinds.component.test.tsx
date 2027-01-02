/** A pin of the plan's map tells its kind by its colour alone. So the kind is spoken, on the map and in the lists. */
import React from 'react';
import { render, screen } from '@testing-library/react-native';

// NOTE: intentional stub — the native map needs a native module that jest-expo does not provide.
jest.mock('@maplibre/maplibre-react-native', () => {
  const { View } = jest.requireActual('react-native');
  return { Map: View, Camera: () => null, Marker: ({ children }: { children?: React.ReactNode }) => <View>{children}</View> };
});

import { ItineraryMapView } from '../MapView';
import { ItineraryMapView as WebMapView } from '../MapView.web.tsx';

const KINDS = [['accommodation', 'Stay'], ['dining', 'Dining'], ['transport', 'Transport'], ['meeting_point', 'Meetup']] as const;
const items = (over: object) => KINDS.map(([category]) => ({ id: category, title: `Stop ${category}`, category, dayDate: '2031-05-10', startsAt: null, lat: null, lng: null, locationName: null, ...over })) as never;

it.each([
  ['on the map', { lat: 38.7, lng: -9.1 }, ''],
  ['in the list of what has no position', {}, ''],
  ['in that list, with its place', { locationName: 'Alfama' }, ', Alfama'],
])('the kind is spoken %s', async (_where, over, place) => {
  await render(<ItineraryMapView items={items(over)} onItemPress={() => {}} selectedDay="2031-05-10" />);
  for (const [category, word] of KINDS) expect(screen.getByRole('button', { name: `Stop ${category}`, value: { text: word + place } })).toBeTruthy();
});

it('and in the list a browser has instead of the map', async () => {
  await render(<WebMapView items={items({ locationName: 'Alfama' })} onItemPress={() => {}} selectedDay="2031-05-10" />);
  for (const [category, word] of KINDS) expect(screen.getByRole('button', { name: `Stop ${category}, ${word}, Alfama` })).toBeTruthy();
});
