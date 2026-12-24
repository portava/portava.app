/** The map of a plan shows a day's items by the day they stand on, also those stored without one. */
import React from 'react';
import { render, screen } from '@testing-library/react-native';

// NOTE: intentional stub — the native map is not under test; the items here have no coordinates.
jest.mock('@maplibre/maplibre-react-native', () => ({ Map: () => null, Camera: () => null, Marker: () => null }));

import { ItineraryMapView } from '../MapView';
import { ItineraryMapView as WebMapView } from '../MapView.web.tsx';

const item = (id: string, over: object) => ({ id, title: id, category: 'other', dayDate: null, startsAt: null, lat: null, lng: null, locationName: null, ...over }) as never;
const items = [
  item('Copied meetup', { sourceType: 'meetup', startsAt: '2031-05-10T19:00:00Z', timeKind: 'written', effectiveDay: '2031-05-10' }),
  item('Older server', { sourceType: 'meetup', startsAt: '2031-05-10T19:00:00Z' }),
  item('Someday', {}),
];

it.each([['phone', ItineraryMapView], ['web', WebMapView]])('on the %s', async (_name, Map) => {
  const view = await render(<Map items={items} onItemPress={() => {}} selectedDay="2031-05-10" />);
  expect(screen.getByText('Copied meetup')).toBeTruthy();
  expect(screen.getByText('Older server')).toBeTruthy();
  expect(screen.queryByText('Someday')).toBeNull();
  await view.rerender(<Map items={items} onItemPress={() => {}} selectedDay="__unscheduled__" />);
  expect(screen.getByText('Someday')).toBeTruthy();
  expect(screen.queryByText('Copied meetup')).toBeNull();
});
