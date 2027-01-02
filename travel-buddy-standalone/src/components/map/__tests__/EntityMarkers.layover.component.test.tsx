/**
 * The marker of the viewer's own layover on their trip's map (census-trips TR425).
 *
 * Every other pin of the Trips layer is a disc with a plane on it. A layover drawn as one of those would look like a trip
 * to London. So this one says what it is, and it is never folded into a count.
 */
import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react-native';

import { EntityMapLayers, clusterEntities } from '../EntityMarkers.tsx';
import { layoverMapObject } from '../../../features/trips/map/tripLayoverPoints.ts';
import { mapObjectToEntity, type MapEntity, type ToggleableEntityType } from '../../../types/mapTypes.ts';
import { point, type MapObject } from '../../../types/mapObjects.ts';

// NOTE: intentionally exhaustive — the native map; Marker renders its children, so that what is drawn can be read and pressed.
jest.mock('@maplibre/maplibre-react-native', () => {
  const RN = jest.requireActual('react-native');
  return { Marker: ({ offset, children }: { offset?: number[]; children?: React.ReactNode }) => <RN.View testID={`map-marker${offset ? ` moved ${offset.join(',')}` : ''}`}>{children}</RN.View> };
});

const LAYERS: ToggleableEntityType[] = ['buddies', 'events', 'gems', 'trips', 'friends'];
const layoverAt = (sessionId: string, lat = 51.47) => mapObjectToEntity(layoverMapObject('t1', { sessionId, title: 'Your layover in London (LHR)', lat, lng: -0.4543, endsAt: null, underWay: false }))!;
const layover = layoverAt('s1');
const trip = (id: string): MapEntity => mapObjectToEntity({
  id: `trip:${id}`, kind: 'trip_stop', title: 'A trip to London', geometry: point(51.5, -0.12), privacyClass: 'place_level', renderingPriority: 80, payload: { visibility: 'members' },
} as MapObject)!;

const draw = (entities: MapEntity[], over: Partial<React.ComponentProps<typeof EntityMapLayers>> = {}) =>
  render(<EntityMapLayers entities={entities} enabledLayers={LAYERS} zoom={10} onSelectEntity={jest.fn()} onPressCluster={jest.fn()} {...over} />);

it('reads "Your layover in London (LHR)", for the eye and for a screen reader, and a tap hands it over', async () => {
  const onSelectEntity = jest.fn();
  await draw([layover], { onSelectEntity });
  expect(screen.getByText('Your layover in London (LHR)')).toBeTruthy();
  const marker = screen.getByLabelText('Your layover in London (LHR)');
  expect(marker.props.accessibilityRole).toBe('button');
  await fireEvent.press(marker);
  expect(onSelectEntity.mock.calls).toEqual([[layover]]);
});

it('leaves the other pins of the Trips layer as they were', async () => {
  await draw([trip('a')]);
  expect(screen.queryByTestId('entity-pin-layover')).toBeNull();
  expect(screen.queryByText(/London/)).toBeNull();
  expect(screen.getByTestId('entity-pin-trip:a')).toBeTruthy();
});

it('is never one of a count: with three trips to the same city it still reads, and the count is of the trips', async () => {
  await draw([trip('a'), layover, trip('b'), trip('c')], { zoom: 1 });
  expect(screen.getByText('Your layover in London (LHR)')).toBeTruthy();
  expect(screen.getByText('3')).toBeTruthy();
  expect(clusterEntities([trip('a'), layover, trip('b')], 1).map((c) => c.items.length)).toEqual([1, 1, 1]);
});

it('two at one airport lie under each other and not one on the other; every other marker is where it was', async () => {
  await draw([trip('a'), layover, trip('b'), layoverAt('s2'), layoverAt('s3', 25.27)]);
  const moved = Object.fromEntries(['entity-pin-trip:a', 'entity-pin-trip_layover:s1', 'entity-pin-trip:b', 'entity-pin-trip_layover:s2', 'entity-pin-trip_layover:s3']
    .map((id) => [id, screen.getAllByTestId(/^map-marker/).find((m) => within(m).queryByTestId(id))?.props.testID]));
  expect(moved).toEqual({
    'entity-pin-trip:a': 'map-marker', 'entity-pin-trip_layover:s1': 'map-marker', 'entity-pin-trip:b': 'map-marker',
    'entity-pin-trip_layover:s2': 'map-marker moved 0,56', 'entity-pin-trip_layover:s3': 'map-marker',
  });
  // Two lines at this size are 52 px high, so that the next one lies under them and not on them, and they hold a city and a day.
  for (const words of screen.getAllByText('Your layover in London (LHR)')) expect([words.props.numberOfLines, words.props.maxFontSizeMultiplier]).toEqual([2, 1.3]);
});

it('goes with the Trips layer', async () => {
  await draw([layover], { enabledLayers: ['events'] });
  expect(screen.queryByTestId('entity-pin-layover')).toBeNull();
});
