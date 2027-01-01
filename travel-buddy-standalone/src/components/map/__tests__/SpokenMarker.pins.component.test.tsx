/**
 * What VoiceOver says for a pin. On iOS a pin is one native element that hides what is in it and takes its name from the
 * `title` of the marker and its value from `snippet` (SpokenMarker.tsx). So each kind of pin gives the words that its
 * button has. On Android the button itself is read, and the marker gets neither.
 */
import React from 'react';
import { Platform } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';
import { EntityMapLayers } from '../EntityMarkers.tsx';
import { UserPositionMarker } from '../UserPositionMarker.tsx';
import { TravelerClusterMarkers } from '../../discovery/TravelerMapLayer.tsx';
import { createMapLive } from '../../../features/map/live/mapLivePosition.ts';
import { mapObjectToEntity, type MapEntity, type ToggleableEntityType } from '../../../types/mapTypes.ts';
import { buddyEntity, eventEntity, friendEntity, gemEntity, meetingPointObject, memoryObject, placeEntity, safetyNoticeObject, savedPlaceObject, tripEntity } from '../../../__fixtures__/mapEntities.ts';

const mockLive = createMapLive();
// NOTE: intentional stub — only the live position of the store is used here.
jest.mock('../../../stores/mapStore.tsx', () => ({ useOptionalMapStore: () => ({ live: mockLive }) }));
// NOTE: intentional stub — CachedImage does disk I/O and native image decoding.
jest.mock('../../CachedImage.tsx', () => ({ CachedImage: () => null }));
// NOTE: intentional stub — viewport measurement is native.
jest.mock('../../../features/eventMenu/useVisibleEvent.ts', () => ({ useVisibleEvent: () => ({ current: null }) }));
// NOTE: intentional stub — no signed-in viewer in this test.
jest.mock('../../../services/messagingOwnerRequest.ts', () => ({ captureMessagingOwnerRequest: () => null }));
jest.mock('../../../services/mediaUrl.ts', () => ({ ...jest.requireActual('../../../services/mediaUrl.ts'), useHydratedMedia: () => ({ resolved: {} }) }));

const LAYERS: ToggleableEntityType[] = ['buddies', 'events', 'gems', 'trips', 'friends'];
const at = (entity: MapEntity, id: string, place: number): MapEntity => ({ ...entity, id, lat: place, lng: place });
const layers = (entities: MapEntity[], selected: string | null = null) => (
  <EntityMapLayers entities={entities} enabledLayers={LAYERS} zoom={18} selectedEntityId={selected} onSelectEntity={jest.fn()} onPressCluster={jest.fn()} />
);
const three = [at(eventEntity(), 'a', 10), at(eventEntity(), 'b', 10), at(eventEntity(), 'c', 10)];
const stamps = { id: 's', type: 'stamps', lat: 1, lng: 1, payload: { country: 'Japan', stampCount: 3, cities: [] } } as unknown as MapEntity;
const traveler = (id: string, freshness: string, lat: number) => ({ id, handle: id, displayName: id, avatarUrl: null, verified: false, openToMeet: false, city: null, country: null, freshness, precision: 'area', lat, lng: 0 }) as never;
const travelers = (list: never[]) => <TravelerClusterMarkers travelers={list} zoom={12} onPressTraveler={jest.fn()} onPressCluster={jest.fn()} />;

/** The native elements of the pins, with what each of them says. */
const pins = () => screen.getAllByTestId('MLRNPointAnnotation').map(({ props }) => [props.title, props.snippet]);

const KINDS: Array<[what: string, drawn: React.ReactElement, says: Array<[name: string, value: string | undefined]>]> = [
  ['a buddy', layers([buddyEntity()]), [['Buddy: Ana Costa', undefined]]],
  ['an event', layers([eventEntity({ title: 'Rooftop set' })]), [['Event: Rooftop set', undefined]]],
  ['a trip', layers([tripEntity()]), [['Trip: Songkran', undefined]]],
  ['a hidden gem', layers([gemEntity()]), [['Hidden gem: Rooftop stairwell', undefined]]],
  ['a gem that is only near there', layers([gemEntity({ coordsPrecision: 'approximate' } as never)]), [['Hidden gem, approximate location', undefined]]],
  ['a place', layers([placeEntity({ title: 'Clinic' })]), [['Place: Clinic', undefined]]],
  ['a saved place', layers([mapObjectToEntity(savedPlaceObject())!]), [['Saved place: Con Market', undefined]]],
  ['a memory, which is only near there', layers([mapObjectToEntity(memoryObject())!]), [['Memory, approximate location', undefined]]],
  ['a safety notice', layers([mapObjectToEntity(safetyNoticeObject())!]), [['Safety notice: Unsafe crowd density reported', undefined]]],
  ['a meeting point', layers([mapObjectToEntity(meetingPointObject({ title: 'North gate' }))!]), [['Meeting point: North gate', undefined]]],
  ['a country of the passport', layers([stamps]), [['Japan, 3 stamps', undefined]]],
  ['the selected pin, beside another', layers([at(placeEntity({ title: 'First' }), 'a', 10), at(eventEntity({ title: 'Second' }), 'b', 40)], 'a'), [['Place: First', 'selected'], ['Event: Second', undefined]]],
  ['several at one place', layers(three), [['3 Events', undefined]]],
  ['several, the selected one among them', layers(three, 'b'), [['3 Events', 'selected']]],
  ['travelers', travelers([traveler('Rae', 'live', 0), traveler('Kim', 'recent', 40)]), [['Rae', 'Active now'], ['Kim', 'Recently active']]],
  ['several travelers at one place', travelers([traveler('Rae', 'live', 0), traveler('Kim', 'recent', 0)]), [['2 travelers here', undefined]]],
  ['the viewer', <UserPositionMarker lat={38.7} lng={-9.1} />, [['Your position', undefined]]],
];

beforeEach(() => mockLive.setFix(null));
afterEach(() => { jest.restoreAllMocks(); });

it.each(KINDS)('on iOS: %s', async (_what, drawn, says) => {
  await render(drawn);
  expect(pins()).toEqual(says);
});

it('on iOS the words of the marker are the ones of the button in it', async () => {
  await render(layers([friendEntity()]));
  const [name] = pins()[0]!;
  expect(name).toBeTruthy();
  expect(screen.getAllByLabelText(name).map((n) => n.props.testID)).toEqual(['MLRNPointAnnotation', expect.stringMatching(/^entity-pin-/)]);
});

it('on iOS a friend whose name is blank still has a name', async () => {
  await render(layers([friendEntity({ name: ' ' })]));
  expect(pins()[0]![0]).toMatch(/^Friend/);
});

it('on iOS a pin that is no longer selected no longer says so', async () => {
  const two = [at(placeEntity({ title: 'First' }), 'a', 10), at(eventEntity({ title: 'Second' }), 'b', 40)];
  const view = await render(layers(two, 'a'));
  await view.rerender(layers(two, 'b'));
  expect(pins()).toEqual([['Place: First', undefined], ['Event: Second', 'selected']]);
});

it('on iOS the arrow beside the viewer, which cannot be hidden, says the way it points', async () => {
  mockLive.setFix({ lat: 38.7, lng: -9.1, course: 50 });
  await render(<UserPositionMarker />);
  expect(pins()).toEqual([['The way you are moving', 'northeast'], ['Your position', undefined]]);
  await act(async () => mockLive.setFix({ lat: 38.7, lng: -9.1, course: 350 }));
  expect(pins()[0]).toEqual(['The way you are moving', 'north']);
});

it.each(KINDS)('on Android the marker gets no name and its content has it: %s', async (_what, drawn, says) => {
  jest.replaceProperty(Platform, 'OS', 'android');
  await render(drawn);
  const markers = screen.getAllByTestId('MLRNMarkerView');
  expect(markers).toHaveLength(says.length);
  for (const { props } of markers) for (const prop of ['title', 'snippet', 'name', 'value', 'selected']) expect(props).not.toHaveProperty(prop);
  for (const [name] of says) expect(screen.getByLabelText(name)).toBeTruthy();
});
