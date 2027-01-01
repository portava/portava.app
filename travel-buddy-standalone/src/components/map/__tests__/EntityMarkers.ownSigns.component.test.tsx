/**
 * The map draws the pins its legend shows (Map spec section 6): a shield for a safety notice, the gold marker for a saved
 * place and a memory, the checkpoint pin for a meeting point.
 *
 * The server sent all four and the legend explained them, but the first three share the type `places` with a place and
 * got no pin, and a meeting point was drawn with the plane of a trip. Each is drawn where the server puts it, and says
 * no more than the server does: a memory comes as an area, so its pin has no point below it and no name.
 */
import React from 'react';
import { Platform, StyleSheet } from 'react-native';
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { EntityMapLayers, buddyBubbles, clusterEntities } from '../EntityMarkers.tsx';
import { LayersSheet } from '../LayersSheet.tsx';
import { LEGEND_MEANINGS } from '../../../features/map/layers/layerModel.ts';
import { centroidOf, type MapObject } from '../../../types/mapObjects.ts';
import { mapObjectToEntity, type MapEntity, type ToggleableEntityType } from '../../../types/mapTypes.ts';
import { buddyObject, meetingPointObject, memoryObject, placeObject, safetyNoticeObject, savedPlaceObject, tripObject } from '../../../__fixtures__/mapEntities.ts';

// NOTE: intentional stub — CachedImage does disk I/O and native image decoding.
jest.mock('../../CachedImage.tsx', () => ({ CachedImage: () => null }));
// NOTE: intentional stub — viewport measurement is native.
jest.mock('../../../features/eventMenu/useVisibleEvent.ts', () => ({ useVisibleEvent: () => ({ current: null }) }));
// NOTE: intentional stub — no signed-in viewer in this test.
jest.mock('../../../services/messagingOwnerRequest.ts', () => ({ captureMessagingOwnerRequest: () => null }));

const pinOf = (obj: MapObject): MapEntity => mapObjectToEntity(obj)!;
type Options = { layers?: ToggleableEntityType[]; zoom?: number; selected?: string; onSelect?: jest.Mock; onLongPress?: jest.Mock };
const map = (objects: MapObject[], { layers = ['trips'], zoom = 16, selected, onSelect = jest.fn(), onLongPress }: Options = {}) => (
  <EntityMapLayers entities={objects.map(pinOf)} enabledLayers={layers} zoom={zoom} selectedEntityId={selected} onSelectEntity={onSelect} onLongPressEntity={onLongPress} onPressCluster={jest.fn()} />
);
const markers = () => screen.queryAllByTestId('MLRNPointAnnotation');
/** The colour of the ring around a pin, which is the first thing drawn in it. */
const ringOf = (testID: string) => StyleSheet.flatten((screen.getByTestId(testID).children[0] as unknown as { props: { style: object } }).props.style) as { borderColor?: string };
/** Several objects of one kind at one spot. */
const several = (make: (over: Partial<MapObject>) => MapObject, count: number) => Array.from({ length: count }, (_, i) => make({ id: `${make({}).kind}:${i}` }));

const PINS = [
  ['a safety notice', safetyNoticeObject, 'entity-pin-safety'],
  ['a saved place', savedPlaceObject, 'entity-pin-saved'],
  ['a memory', memoryObject, 'entity-pin-memory'],
  ['a meeting point', meetingPointObject, 'entity-pin-meeting-point'],
] as const;

describe.each(PINS)('%s', (_what, make, testID) => {
  it('has one pin, exactly where the server puts it', async () => {
    await render(map([make()]));
    expect(screen.getByTestId(testID)).toBeTruthy();
    expect(markers()).toHaveLength(1);
    const { lat, lng } = centroidOf(make().geometry)!;
    expect(markers()[0].props.lngLat).toEqual([lng, lat]);
  });

  it('opens with a tap, and its menu with a long press', async () => {
    const onSelect = jest.fn(), onLongPress = jest.fn(), entity = pinOf(make());
    await render(map([make()], { onSelect, onLongPress }));
    await fireEvent.press(screen.getByTestId(`entity-pin-${entity.id}`));
    expect(onSelect).toHaveBeenCalledWith(entity);
    await fireEvent(screen.getByTestId(`entity-pin-${entity.id}`), 'longPress', { nativeEvent: { pageX: 10, pageY: 20 } });
    expect(onLongPress).toHaveBeenCalledWith(entity, { x: 10, y: 20 });
  });
});

describe('the legend and the map show the same sign', () => {
  const inLegend = (meaning: string, icon: string) =>
    within(screen.getByText(meaning).parent as never).getByTestId(icon).props.color as string;

  it('the shield', async () => {
    await render(<><LayersSheet visible onClose={jest.fn()} preferences={{}} onChangePreferences={jest.fn()} />{map([safetyNoticeObject()])}</>);
    expect(within(screen.getByTestId('entity-pin-safety')).getByTestId('icon-Shield')).toBeTruthy();
    expect(ringOf('entity-pin-safety').borderColor).toBe(inLegend(LEGEND_MEANINGS.shield, 'icon-Shield'));
  });

  it.each([['a saved place', savedPlaceObject, 'entity-pin-saved'], ['a memory', memoryObject, 'entity-pin-memory']] as const)('the gold marker: %s', async (_what, make, testID) => {
    await render(<><LayersSheet visible onClose={jest.fn()} preferences={{}} onChangePreferences={jest.fn()} />{map([make()])}</>);
    const gold = inLegend(LEGEND_MEANINGS.gold_marker, 'icon-MapPin');
    expect(ringOf(testID).borderColor).toBe(gold);
    expect(within(screen.getByTestId(testID)).getByTestId('icon-MapPin').props.color).toBe(gold);
  });

  it('the checkpoint pin', async () => {
    await render(<><LayersSheet visible onClose={jest.fn()} preferences={{}} onChangePreferences={jest.fn()} />{map([meetingPointObject()])}</>);
    expect(ringOf('entity-pin-meeting-point').borderColor).toBe(inLegend(LEGEND_MEANINGS.checkpoint_pin, 'icon-MapPin'));
  });

  it('an ordinary place is not gold', async () => {
    await render(map([placeObject(), savedPlaceObject()]));
    const sign = (testID: string) => within(screen.getByTestId(testID)).getByTestId('icon-MapPin').props.color;
    expect(sign('entity-pin-place')).not.toBe(sign('entity-pin-saved'));
  });
});

describe('a pin says no more than the server does', () => {
  it('a memory comes as an area: no point below it, and no name', async () => {
    await render(map([memoryObject()]));
    expect(screen.queryByTestId('pin-foot')).toBeNull();
    expect(screen.queryByLabelText(/My Khe/)).toBeNull();
    expect(screen.queryByText(/My Khe/)).toBeNull();
  });

  it.each([['a safety notice', safetyNoticeObject], ['a saved place', savedPlaceObject]] as const)('%s stands at its place, and not when only an area is known', async (_what, make) => {
    const view = await render(map([make()]));
    expect(screen.getByTestId('pin-foot')).toBeTruthy();
    await view.rerender(map([make({ privacyClass: 'approximate' })]));
    expect(screen.queryByTestId('pin-foot')).toBeNull();
    expect(screen.queryByLabelText(new RegExp(make().title))).toBeNull();
  });

  it('a meeting point of which only an area is known has no stem and no title', async () => {
    await render(map([meetingPointObject({ privacyClass: 'approximate' })]));
    expect(screen.getByTestId('entity-pin-meeting-point')).toBeTruthy();
    expect(screen.queryByTestId('checkpoint-stem')).toBeNull();
    expect(screen.queryByText(/Dragon Bridge/)).toBeNull();
  });
});

describe('a meeting point', () => {
  it('is the checkpoint pin and not the plane, which stays the sign of a trip', async () => {
    const view = await render(map([meetingPointObject()]));
    expect(screen.getByTestId('checkpoint-stem')).toBeTruthy();
    expect(screen.queryByTestId('icon-Plane')).toBeNull();
    await view.rerender(map([tripObject()]));
    expect(screen.getByTestId('icon-Plane')).toBeTruthy();
    expect(screen.queryByTestId('entity-pin-meeting-point')).toBeNull();
  });

  it('has its title below it from street level on, and not while its card says it', async () => {
    const view = await render(map([meetingPointObject()], { zoom: 15 }));
    expect(screen.getByText('Dragon Bridge, east side')).toBeTruthy();
    await view.rerender(map([meetingPointObject()], { zoom: 14.5 }));
    expect(screen.queryByText('Dragon Bridge, east side')).toBeNull();
    await view.rerender(map([meetingPointObject()], { zoom: 15, selected: meetingPointObject().id }));
    expect(screen.queryByText('Dragon Bridge, east side')).toBeNull();
    expect(screen.getByTestId('entity-pin-meeting-point')).toBeTruthy();
  });

  it('goes with the trips, when they are switched off', async () => {
    await render(map([meetingPointObject()], { layers: [] }));
    expect(markers()).toHaveLength(0);
  });
});

describe('several at one spot', () => {
  it('a safety notice is never one of a count, and neither is a meeting point', async () => {
    await render(map([...several(placeObject, 3), ...several(safetyNoticeObject, 1), ...several(savedPlaceObject, 3)].map((o) => ({ ...o, geometry: placeObject().geometry }))));
    expect(screen.getByTestId('entity-pin-safety')).toBeTruthy();
    expect(clusterEntities(several(safetyNoticeObject, 4).map(pinOf), 3)).toHaveLength(4);
    expect(clusterEntities(several(meetingPointObject, 4).map(pinOf), 3)).toHaveLength(4);
  });

  it('saved places, memories and places are counted apart, each under its own name and colour', async () => {
    await render(map([...several(placeObject, 3), ...several(savedPlaceObject, 4), ...several(memoryObject, 5)].map((o) => ({ ...o, geometry: placeObject().geometry }))));
    expect(screen.getAllByRole('button').map((n) => n.props.accessibilityLabel)).toEqual(
      expect.arrayContaining(['3 Places', '4 Saved places', '5 Memories']));
    expect(markers()).toHaveLength(3);
  });

  it('the ring of a chosen pin has the colour of the pin', async () => {
    await render(map([safetyNoticeObject()], { selected: safetyNoticeObject().id }));
    const ring = StyleSheet.flatten(screen.getByTestId('entity-pin-selected').props.style) as { borderColor?: string };
    expect(ring.borderColor).toBe(ringOf('entity-pin-safety').borderColor);
  });
});

// Owner decision, 2026-12-31: the stamp artwork is enough for a Passport stamp.
describe('a Passport stamp', () => {
  const stamp = { id: 'stamp:JP', type: 'stamps', lat: 35.7, lng: 139.7, payload: { country: 'Japan', stampCount: 1, cities: ['Tokyo'] } } as unknown as MapEntity;

  it('is drawn as its stamp, and the legend does not promise gold for it', async () => {
    await render(<>
      <LayersSheet visible onClose={jest.fn()} preferences={{}} onChangePreferences={jest.fn()} />
      <EntityMapLayers entities={[stamp]} enabledLayers={[]} zoom={5} onSelectEntity={jest.fn()} onPressCluster={jest.fn()} />
    </>);
    expect(markers()).toHaveLength(1);
    const pin = within(screen.getByTestId('entity-pin-stamp:JP'));
    expect(pin.getByLabelText('Tokyo, Tokyo stamp', { includeHiddenElements: true })).toBeTruthy(); // the artwork of the city
    expect(pin.queryByTestId('icon-MapPin')).toBeNull();
    expect(screen.getByText('Saved / Memory')).toBeTruthy();
    expect(screen.getByText('Places you saved')).toBeTruthy(); // the switch of that layer leaves the stamps alone
    expect(screen.queryByText(/Passport/)).toBeNull();
  });
});

describe('a safety notice stands in front', () => {
  afterEach(() => { jest.restoreAllMocks(); });
  const inFront = (testID: string) => screen.getAllByTestId(testID).map(({ props }) => (StyleSheet.flatten(props.style) as { zIndex?: number } | undefined)?.zIndex);

  // iOS stacks the other markers by 90 minus their latitude, which is never more than 180; on Android they have no height.
  it.each([['ios', 'MLRNPointAnnotation'], ['android', 'MLRNMarkerView']] as const)('of every other pin, on %s', async (os, marker) => {
    jest.replaceProperty(Platform, 'OS', os);
    await render(map([safetyNoticeObject(), placeObject(), savedPlaceObject(), meetingPointObject()]));
    const [shield, ...others] = inFront(marker);
    expect(shield).toBeGreaterThan(180);
    expect(others).toEqual([undefined, undefined, undefined]);
  });

  it('and so does the count of several places stay behind it', async () => {
    await render(map([safetyNoticeObject(), ...several(placeObject, 3)]));
    expect(inFront('MLRNPointAnnotation')).toEqual([expect.any(Number), undefined]);
  });
});

// The map screen lets the pins of one bubble stand together (`bubbleOf`), so it has to know the very bubbles that are drawn.
describe('the bubbles of Buddies that the map screen knows are those that are drawn', () => {
  const meeting = (count: number, lat: number, apart = 0) => Array.from({ length: count }, (_, i) => buddyObject({ id: `${lat}-${i}`, meetupBaseLat: lat + i * apart, meetupBaseLng: 108.22 } as never));
  const numbers = () => screen.queryAllByLabelText(/^\d+ Buddies/).filter((e) => e.props.testID !== 'MLRNPointAnnotation').map((e) => String(e.props.accessibilityLabel).split(' ')[0]);

  it.each([12, 14.3, 16, 19])('three at one place, and not two, nor what is no Buddy, at zoom %s', async (zoom) => {
    const pins = [...meeting(3, 16.06), ...meeting(2, 16.5), ...several(placeObject, 3)];
    const bubbles = buddyBubbles(pins, zoom);
    expect([...bubbles.keys()]).toEqual(pins.slice(0, 3).map((o) => o.id));
    expect(new Set(bubbles.values()).size).toBe(1);
    await render(map(pins.slice(0, 5), { layers: ['buddies'], zoom }));
    expect(markers()).toHaveLength(3);
    expect(numbers()).toEqual(['3']);
  });

  it('and they part at the same zoom', async () => {
    const pins = meeting(3, 16.0602, 0.0004);
    const known: boolean[] = [], drawn: boolean[] = [];
    await render(map(pins, { layers: ['buddies'], zoom: 11 }));
    for (let zoom = 11; zoom <= 17; zoom += 0.2) {
      await screen.rerender(map(pins, { layers: ['buddies'], zoom }));
      known.push(buddyBubbles(pins, zoom).size > 0);
      drawn.push(numbers().length > 0);
    }
    expect(known).toEqual(drawn);
    expect(new Set(drawn).size).toBe(2);
  });
});
