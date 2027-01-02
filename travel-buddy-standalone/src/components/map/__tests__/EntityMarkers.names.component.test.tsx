/** Each pin has a name: its kind and its title, and no title where the map only shows an area. */
import React from 'react';
import { render, screen } from '@testing-library/react-native';
import { EntityMapLayers } from '../EntityMarkers.tsx';
import type { MapEntity, ToggleableEntityType } from '../../../types/mapTypes.ts';
import { mapObjectToEntity } from '../../../types/mapTypes.ts';
import { buddyEntity, eventEntity, gemEntity, meetingPointObject, placeEntity, tripEntity } from '../../../__fixtures__/mapEntities.ts';

// NOTE: intentional stub — @maplibre/maplibre-react-native needs a native module
// that jest-expo does not provide; requireActual crashes the suite.
jest.mock('@maplibre/maplibre-react-native', () => {
  const RN = jest.requireActual('react-native');
  return { Map: RN.View, Camera: RN.View, Marker: ({ children }: { children?: React.ReactNode }) => <RN.View>{children}</RN.View> };
});
// NOTE: intentional stub — CachedImage does disk I/O and native image decoding.
jest.mock('../../CachedImage.tsx', () => ({ CachedImage: () => null }));
// NOTE: intentional stub — viewport measurement is native.
jest.mock('../../../features/eventMenu/useVisibleEvent.ts', () => ({ useVisibleEvent: () => ({ current: null }) }));
// NOTE: intentional stub — no signed-in viewer in this test.
jest.mock('../../../services/messagingOwnerRequest.ts', () => ({ captureMessagingOwnerRequest: () => null }));

const LAYERS: ToggleableEntityType[] = ['buddies', 'events', 'gems', 'trips', 'friends'];
const show = (entity: MapEntity) => render(
  <EntityMapLayers entities={[entity]} enabledLayers={LAYERS} zoom={18} onSelectEntity={jest.fn()} onPressCluster={jest.fn()} />,
);

it.each([
  ['a buddy', () => buddyEntity(), 'Buddy: Ana Costa'],
  ['an event', () => eventEntity({ title: 'Rooftop set' }), 'Event: Rooftop set'],
  ['a trip', () => tripEntity(), 'Trip: Songkran'],
  ['a hidden gem', () => gemEntity(), 'Hidden gem: Rooftop stairwell'],
  ['a place', () => placeEntity({ title: 'Bến Xuân Café' }), 'Place: Bến Xuân Café'],
  ['a meeting point', () => mapObjectToEntity(meetingPointObject({ title: 'North gate' }))!, 'Meeting point: North gate'],
] as const)('%s', async (_what, make, name) => {
  await show(make());
  expect(screen.getByRole('button', { name })).toBeTruthy();
});

it('the pin whose card is shown says that it is selected, as a cluster does, and another says that it is not', async () => {
  const pins = [{ ...placeEntity({ id: 'a', title: 'First' }), lat: 10, lng: 10 }, { ...eventEntity({ id: 'b', title: 'Second' }), lat: 40, lng: 40 }];
  const layers = (selected: string | null) => <EntityMapLayers entities={pins} enabledLayers={LAYERS} zoom={18} selectedEntityId={selected} onSelectEntity={jest.fn()} onPressCluster={jest.fn()} />;
  const view = await render(layers('a'));
  expect(screen.getByTestId('entity-pin-selected')).toBeTruthy(); // the ring
  expect(screen.getByRole('button', { name: 'Place: First', selected: true })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Event: Second', selected: false })).toBeTruthy();
  await view.rerender(layers(pins[1].id));
  expect(screen.getByRole('button', { name: 'Place: First', selected: false })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Event: Second', selected: true })).toBeTruthy();
});

it('a gem or place whose position is approximate gives no name, only that it is near', async () => {
  const view = await show(gemEntity({ coordsPrecision: 'approximate' } as never));
  expect(screen.getByRole('button', { name: 'Hidden gem, approximate location' })).toBeTruthy();
  await view.rerender(<EntityMapLayers entities={[placeEntity({ title: 'Clinic', privacyClass: 'approximate' })]} enabledLayers={LAYERS} zoom={18} onSelectEntity={jest.fn()} onPressCluster={jest.fn()} />);
  expect(screen.getByRole('button', { name: 'Place, approximate location' })).toBeTruthy();
  expect(screen.queryByLabelText(/Clinic/)).toBeNull();
});

it.each([
  ['a gem at its place', () => gemEntity(), true],
  ['a gem given as an area', () => gemEntity({ coordsPrecision: 'approximate' } as never), false],
  ['a place at its place', () => placeEntity({ title: 'Clinic' }), true],
  ['a place given as an area', () => placeEntity({ title: 'Clinic', privacyClass: 'approximate' }), false],
  ['a buddy, who is always an area', () => buddyEntity(), false],
] as const)('the point below a pin stands only where the thing itself is: %s', async (_what, make, exact) => {
  await show(make());
  expect(screen.queryAllByTestId('pin-foot')).toHaveLength(exact ? 1 : 0);
});

it('a person below the rung that may show a face is not named', async () => {
  const buddy = buddyEntity();
  await show({ ...buddy, payload: { ...(buddy.payload as object), privacyClass: 'aggregate_only' } } as MapEntity);
  expect(screen.getByRole('button', { name: 'Buddy' })).toBeTruthy();
});

it('a country of the passport, with its stamps', async () => {
  const stamp = (stampCount: number) => ({ id: `s${stampCount}`, type: 'stamps', lat: 1, lng: 1, payload: { country: 'Japan', stampCount, cities: [] } }) as unknown as MapEntity;
  const layers = (entity: MapEntity) => <EntityMapLayers entities={[entity]} enabledLayers={['stamps'] as never} zoom={18} onSelectEntity={jest.fn()} onPressCluster={jest.fn()} />;
  const view = await render(layers(stamp(3)));
  expect(screen.getByRole('button', { name: 'Japan, 3 stamps' })).toBeTruthy();
  await view.rerender(layers(stamp(1)));
  expect(screen.getByRole('button', { name: 'Japan, 1 stamp' })).toBeTruthy();
});
