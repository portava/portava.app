// NOTE: this screen fixture is mounted without a navigator; focus is stable here.
jest.mock('@react-navigation/native', () => ({ ...jest.requireActual('@react-navigation/native'), useIsFocused: () => true }));
/**
 * FullScreenMapScreen — the §16 layer decision reaches a DRAWN marker.
 *
 * ## The defect
 *
 * The screen ran the whole spec pipeline — §16 layers, §3 chip, §17 zoom band,
 * §15 temporal, §31 collision — into `renderResult`, and then read exactly one
 * field off it (`collisionDroppedCount`). The renderer was handed `entities`,
 * the unfiltered legacy list, so markers were filtered ONLY by the legacy
 * five-value `enabledLayers` set. `filterByLayers` was imported at the top of
 * the file and never called: every preference the §16 Layers sheet wrote landed
 * on nothing a user could see.
 *
 * ## Why this file leads with "markers still render"
 *
 * The obvious repair — hand the renderer `renderResult.kept` — would blank the
 * map. `kept` is `MapObject[]`; `entities` is `MapEntity[]` and carries two
 * populations the pipeline never evaluates at all: discovery places and passport
 * stamps. (The results of Compass were a third until 2027-01-01; they are judged
 * now like every other pin.) So the first and most important assertion here
 * is that a normal map still draws its markers, and the pass-through cases are
 * tested as carefully as the filtering case.
 *
 * ## Covered
 *
 *  1. Both markers render under the default layer state (the anti-blanking
 *     assertion — this is the one that fails loudest if the filter is wrong).
 *  2. An explicit §16 "off" removes that marker and leaves the others.
 *  3. An explicit §16 "off" for a layer the legacy sheet also has ON still
 *     wins — the sheet is not overridden by the legacy seed.
 *  4. Entities with no corresponding MapObject (passport stamps) pass through
 *     untouched, so a mode the pipeline knows nothing about cannot be emptied.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native'; import { projectCompassResult } from '../../../src/features/map/projection/clientProjection.ts';
import FullScreenMapScreen from '../index.tsx';
import { point, type MapObject } from '../../../src/types/mapObjects.ts';
import { mapObjectsToEntities, type MapEntity } from '../../../src/types/mapTypes.ts'; import { buddyObject, meetingPointObject, memoryObject, placeObject, safetyNoticeObject, savedPlaceObject } from '../../../src/__fixtures__/mapEntities.ts';

// ── Shared test data ──────────────────────────────────────────────────────────
// Real MapObjects, converted with the real `mapObjectsToEntities`, so the
// object↔entity id relationship the filter depends on is the production one
// rather than one this file invented.

const EVENT: MapObject = {
  id: 'event:e1',
  kind: 'event',
  geometry: point(14.5, 120.9),
  title: 'Rooftop set',
  privacyClass: 'place_level',
  renderingPriority: 60,
};

const GEM: MapObject = {
  id: 'gem:g1',
  kind: 'hidden_gem',
  geometry: point(14.6, 121.0),
  title: 'Back-alley noodles',
  privacyClass: 'place_level',
  renderingPriority: 40,
};

const OBJECTS: MapObject[] = [EVENT, GEM];
const ENTITIES = mapObjectsToEntities(OBJECTS);

/** Stamps exist only as entities — no MapObject anywhere describes them. */
const STAMP_ENTITIES = [
  { id: 'stamp:PH', type: 'stamps' as const, lat: 12.8, lng: 121.7, payload: {} },
];

// Mutable per-test knobs, read by the mock factories below.
const knobs: {
  params: Record<string, string>;
  layerPrefs: Record<string, 'on' | 'off'>;
  enabledLayers: string[];
  entities: unknown[];
  objects: MapObject[];
  flags: Record<string, boolean>;
  ask?: (entities: unknown[], query: string) => void;
  /** What the screen hands to the map, and what runs when the screen gets the focus. */
  map?: { onSelectEntity?: (e: unknown) => void; onCameraChange?: (c: { zoom: number; center: { lat: number; lng: number } }) => void; zoneObjects?: MapObject[] };
  focus?: () => void;
  arrivalPicks?: MapObject[] | null;
  /** Where the position comes from; only 'gps' is one. */
  source?: string;
} = {
  params: {},
  layerPrefs: {},
  enabledLayers: ['buddies', 'events', 'gems', 'trips', 'friends'],
  entities: ENTITIES,
  objects: OBJECTS,
  flags: {},
};

// ── expo-router ───────────────────────────────────────────────────────────────
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router:               { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), dismiss: jest.fn() },
  useRouter:            () => ({ push: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => knobs.params,
  usePathname:          () => '/',
  useSegments:          () => [],
  useFocusEffect: (cb: () => (() => void) | void) => {
    const React = require('react');
    knobs.focus = cb;
    React.useEffect(() => {
      const cleanup = cb();
      return typeof cleanup === 'function' ? cleanup : undefined;
    }, []);
  },
  useNavigation: () => ({
    navigate: jest.fn(), goBack: jest.fn(), setOptions: jest.fn(),
    addListener: (_e: unknown, _cb: unknown) => () => {},
  }),
  Link:     ({ children }: { children: React.ReactNode }) => children,
  Redirect: () => null,
  Stack:    { Screen: () => null },
  Tabs:     { Screen: () => null },
}));

// NOTE: intentional stub — not under test here.
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/passportStamps', () => ({
  getPassportMap:    jest.fn().mockResolvedValue({ ok: false }),
  _setTestAuthToken: jest.fn(),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/discovery', () => ({
  getDiscoveryPlaces: jest.fn().mockResolvedValue({ ok: false }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/livePulse', () => ({
  getLivePulseItems: jest.fn().mockResolvedValue({ ok: true, items: [] }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/context/LocationContext', () => ({
  useLocationContext: () => ({
    locationState: {
      coords: { lat: 14.5995, lng: 120.9842 },
      place: { city: 'Manila', country: 'Philippines' },
      permissionStatus: 'granted', source: knobs.source,
    },
    resolvedLocation: {
      place: { city: 'Manila', country: 'Philippines' },
      coords: { lat: 14.5995, lng: 120.9842 },
      source: 'home',
      freshness: 'live',
    },
    requireLocation: jest.fn(),
  }),
}));

// The LEGACY layer toggle. Its stored value is one half of the composed layer
// decision under test, so it is driven from `knobs` rather than stubbed empty.
// NOTE: intentionally exhaustive — MapFilterSheet's real module reads
// AsyncStorage at import; only these two exports are used by the screen.
jest.mock('../../../src/components/map/MapFilterSheet', () => ({
  MapFilterSheet:    () => null,
  loadEnabledLayers: jest.fn(() => Promise.resolve(knobs.enabledLayers)),
}));

// The §16 sheet. `loadLayerPreferences` is the OTHER half — the preferences
// that previously reached no drawn marker at all.
// NOTE: intentionally exhaustive — same reason as MapFilterSheet above.
jest.mock('../../../src/components/map/LayersSheet', () => ({
  LayersSheet:          () => null,
  loadLayerPreferences: jest.fn(() => Promise.resolve(knobs.layerPrefs)),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/map/MapTopControls', () => ({
  MapTopControls: () => null,
}));

// NOTE: partial — a question is not looked up anywhere, so no test reaches the network.
jest.mock('../../../src/services/mapCompassCommands', () => ({ ...jest.requireActual('../../../src/services/mapCompassCommands'), flyToCompassQuery: async () => {} }));

// NOTE: partial — which picks the question on arrival is asked about is read here; whether someone has arrived is not.
jest.mock('../../../src/features/map/arrival/arrivalPromptModel', () => ({
  ...jest.requireActual('../../../src/features/map/arrival/arrivalPromptModel'),
  detectArrivalPick: (_at: unknown, picks: MapObject[] | null) => { knobs.arrivalPicks = picks; return null; },
}));

// NOTE: intentionally exhaustive — the switches are inputs here.
jest.mock('../../../src/context/FeatureFlagsContext', () => ({
  useFeatureFlags: () => ({ isEnabled: (k: string) => knobs.flags[k] === true, isLivePlacesEnabled: () => false, loading: false }),
}));

// NOTE: intentional stub — hands its results to the screen as the real bar does.
jest.mock('../../../src/components/map/AskCompassBar', () => ({
  AskCompassBar: (p: { onResults: (e: unknown[], q: string) => void }) => { knobs.ask = p.onResults; return null; },
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/lib/countryCentroids', () => ({
  COUNTRY_CENTROIDS: { PH: [12.8, 121.7] },
}));

// ── DiscoveryMapView — writes the marker ids it is handed into the tree ───────
// Not a spy: the assertions read rendered output, which is what "a marker was
// drawn" actually means for this screen. `entities` is the prop EntityMapLayers
// draws pins from.
jest.mock('../../../src/components/discovery/DiscoveryMapView', () => {
  const React = require('react');
  const { View, Text } = require('react-native');
  const { hasPin } = require('../../../src/components/map/pinName');
  return {
    DiscoveryMapView: (props: { entities?: MapEntity[]; enabledEntityLayers?: string[]; transportLayerOn?: boolean; onSelectEntity?: (e: unknown) => void }) => { knobs.map = props; return (
      <View testID="map-view">
        <Text testID="map-marker-ids">
          {(props.entities ?? []).filter((e) => hasPin(e, props.enabledEntityLayers ?? [])).map((e) => e.id).join(',') || 'none'}
        </Text>
        <Text testID="map-transport">{props.transportLayerOn === true ? 'on' : 'off'}</Text>
      </View>
    ); },
  };
});

// NOTE: intentional stub — the carousel's own behaviour is covered elsewhere.
jest.mock('../../../src/components/map/MapCarousel', () => {
  const React = require('react');
  const { View, Text } = require('react-native');
  const MapCarousel = React.forwardRef(
    (props: { entities?: { id: string }[] }, ref: React.Ref<unknown>) => {
      React.useImperativeHandle(ref, () => ({ scrollToIndex: jest.fn() }));
      return (
        <View testID="map-carousel">
          <Text testID="map-card-ids">
            {(props.entities ?? []).map((e) => e.id).join(',') || 'none'}
          </Text>
        </View>
      );
    },
  );
  MapCarousel.displayName = 'MapCarousel';
  return { MapCarousel };
});

// NOTE: intentionally exhaustive — the hook is the object/entity SOURCE under
// test here; requireActual would fetch over the network.
jest.mock('../../../src/hooks/useMapEntities', () => ({
  useMapEntities: () => ({
    entities: knobs.entities,
    objects: knobs.objects,
    liveEnrichment: null,
    loading: false,
    error: null,
    refresh: () => {},
    source: 'gateway',
  }),
}));

// ── Helpers ───────────────────────────────────────────────────────────────────

function markerIds(): string[] {
  const raw = screen.getByTestId('map-marker-ids').props.children as string;
  return raw === 'none' ? [] : raw.split(',');
}

function cardIds(): string[] {
  const raw = screen.getByTestId('map-card-ids').props.children as string;
  return raw === 'none' ? [] : raw.split(',');
}

async function mount() {
  await render(<FullScreenMapScreen />);
  await waitFor(() => expect(screen.getByTestId('map-view')).toBeTruthy());
}

beforeEach(() => {
  knobs.params = {};
  knobs.layerPrefs = {};
  knobs.enabledLayers = ['buddies', 'events', 'gems', 'trips', 'friends'];
  knobs.entities = ENTITIES;
  knobs.objects = OBJECTS;
  knobs.flags = {};
  knobs.source = undefined;
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('FullScreenMapScreen — the map still draws its markers', () => {
  it('renders every marker under the default layer state', async () => {
    // THE anti-blanking assertion. §16's own defaults have Hidden Gems OFF, so
    // a filter that ignored the legacy toggle would silently delete the gem pin
    // here — and, from the Gems tab's "View on map", every pin on the screen.
    await mount();

    await waitFor(() => expect(markerIds()).toEqual(['event:e1', 'gem:g1']));
  });

  it('gives the carousel the same list it gives the markers', async () => {
    // One list drives both, so a card can never advertise a pin that is not
    // drawn.
    await mount();

    await waitFor(() => expect(cardIds()).toEqual(markerIds()));
  });
});

describe('FullScreenMapScreen — §16 preferences reach a drawn marker', () => {
  it('removes the marker for a layer the user switched off', async () => {
    // Pre-fix this preference was written to storage, read into `layerPrefs`,
    // fed to a pipeline whose result was discarded, and changed nothing on
    // screen.
    knobs.layerPrefs = { hidden_gems: 'off' };
    await mount();

    await waitFor(() => expect(markerIds()).toEqual(['event:e1']));
  });

  it('lets an explicit sheet choice outrank the legacy toggle', async () => {
    // The legacy sheet has Events ON. The §16 sheet is the newer and more
    // specific control, and `layerPrefs` only ever holds keys the user actually
    // touched, so its explicit `off` must win.
    knobs.enabledLayers = ['buddies', 'events', 'gems', 'trips', 'friends'];
    knobs.layerPrefs = { events: 'off' };
    await mount();

    await waitFor(() => expect(markerIds()).toEqual(['gem:g1']));
  });

  it('keeps both markers when the sheet has no opinion', async () => {
    // Absence of a key is the automatic state, not an implicit "off".
    knobs.layerPrefs = {};
    await mount();

    await waitFor(() => expect(markerIds()).toEqual(['event:e1', 'gem:g1']));
  });
});

describe('FullScreenMapScreen — entities the pipeline never evaluated', () => {
  it('passes stamp markers through with no MapObject to judge them by', async () => {
    // Passport mode's entities are synthesised from getPassportMap; no
    // MapObject describes them. Filtering to the pipeline's KEPT set would
    // delete every one of them and blank the surface outright, which is exactly
    // why the filter drops by an explicit HIDDEN set instead.
    knobs.entities = STAMP_ENTITIES;
    knobs.objects = OBJECTS;
    knobs.layerPrefs = { hidden_gems: 'off', events: 'off' };
    await mount();

    await waitFor(() => expect(markerIds()).toEqual(['stamp:PH']));
  });

  it('draws nothing extra when there are no objects at all', async () => {
    // The legacy path (gateway off, per-layer fetches only) still supplies
    // entities. With no objects the filter must be a no-op, not a wipe.
    knobs.objects = [];
    knobs.params = { zoom: '16', lat: '14.5', lng: '120.9' };
    knobs.layerPrefs = { hidden_gems: 'off', events: 'off' };
    await mount();

    await waitFor(() => expect(markerIds()).toEqual(['event:e1', 'gem:g1']));
  });
});

// census-map M122 (lead ruling D-36a): the §16 Transport layer is base-map
// styling. The screen resolves it like every other layer and hands the answer to
// the map; DiscoveryMapView.transportLayer.component.test.tsx proves the map
// restyles on it.
describe('FullScreenMapScreen — the Transport layer reaches the map', () => {
  it('is off by default (§16), and the map is told so', async () => {
    await mount();
    await waitFor(() => expect(screen.getByTestId('map-transport').props.children).toBe('off'));
  });

  it('switched on in the Layers sheet, the map is told to draw it', async () => {
    knobs.layerPrefs = { transport: 'on' };
    await mount();
    await waitFor(() => expect(screen.getByTestId('map-transport').props.children).toBe('on'));
  });
});

// The four kinds that the legend explains and that had no pin of their own (EntityMarkers.ownSigns.component.test.tsx
// proves the pin): the layers decide whether they reach the map, and nothing can take a safety notice away.
describe('FullScreenMapScreen — safety, saved places, memories and meeting points', () => {
  const FOUR = [safetyNoticeObject(), savedPlaceObject(), memoryObject(), meetingPointObject()];
  const [SAFETY, SAVED, MEMORY, MEETING] = FOUR.map((o) => o.id);
  const drawn = async (ids: string[]) => {
    knobs.params = { zoom: '16' };
    knobs.objects = FOUR;
    knobs.entities = mapObjectsToEntities(FOUR);
    await mount();
    await waitFor(() => expect(markerIds().sort()).toEqual([...ids].sort()));
  };

  it('without a choice: all but the memories, which wait to be asked for', () => drawn([SAFETY, SAVED, MEETING]));

  it('memories come when they are switched on', async () => {
    knobs.layerPrefs = { memories: 'on' };
    await drawn([SAFETY, SAVED, MEMORY, MEETING]);
  });

  it('with the other layers off the safety notice stays', async () => {
    knobs.layerPrefs = { saved: 'off', trip: 'off', memories: 'off' };
    await drawn([SAFETY]);
  });
});

// Owner decision, 2026-12-31: a saved place stays gold where an ordinary place stands at the same spot.
describe('FullScreenMapScreen — one venue, saved and in the list of places', () => {
  const SAVED = savedPlaceObject(), PLACE = placeObject({ geometry: SAVED.geometry, title: SAVED.title });
  const both = async () => {
    knobs.params = { zoom: '16' };
    knobs.objects = [PLACE, SAVED];
    knobs.entities = mapObjectsToEntities(knobs.objects);
    await mount();
  };

  it('draws the gold pin, and both keep their card', async () => {
    await both();
    await waitFor(() => expect(markerIds()).toEqual([SAVED.id]));
    expect(cardIds()).toEqual([PLACE.id, SAVED.id]);
  });

  it('draws the ordinary pin when saved places are switched off', async () => {
    knobs.layerPrefs = { saved: 'off' };
    await both();
    await waitFor(() => expect(markerIds()).toEqual([PLACE.id]));
  });
});

describe('FullScreenMapScreen — the Saved switch and the Passport', () => {
  it('leaves the stamps on the map when saved places are switched off', async () => {
    knobs.entities = [...STAMP_ENTITIES, ...mapObjectsToEntities([savedPlaceObject()])];
    knobs.objects = [savedPlaceObject()];
    knobs.layerPrefs = { saved: 'off' };
    await mount();
    await waitFor(() => expect(markerIds()).toEqual(['stamp:PH']));
  });
});

// The stops of a trip, for the map that is opened from it.
// NOTE: intentionally partial — only the itinerary is an input here.
jest.mock('../../../src/features/trips/planning/tripPlan', () => ({
  ...jest.requireActual('../../../src/features/trips/planning/tripPlan'),
  fetchTripPlanMap: jest.fn(() => Promise.resolve(mockStops)),
}));
const mockStops = [['s1', 14.55, 121.0], ['s2', 14.59, 120.97]].map(([id, lat, lng], sortOrder) => ({
  id, lat, lng, sortOrder, title: `Stop ${id}`, locationName: 'Manila', locationIsPrivate: false, lockType: 'flexible', startsAt: null, endsAt: null,
}));

// A chip narrows the objects, and on the map of a trip they are those of the trip. The pins on the map stay, so each of
// them has to be judged all the same. The pin of an ordinary place could stand on the shield and cover it.
describe('FullScreenMapScreen — where a safety notice stands, it stands alone', () => {
  const SHIELD = safetyNoticeObject();
  const here = { geometry: SHIELD.geometry };
  const PLACE = placeObject(here), SHOW: MapObject = { ...EVENT, ...here }, FAR = placeObject({ id: 'place:far', geometry: point(16.09, 108.25) });
  const open = async (objects: MapObject[], params: Record<string, string> = {}) => {
    knobs.params = { zoom: '16', lat: '16.0605', lng: '108.2215', ...params };
    knobs.objects = objects;
    knobs.entities = mapObjectsToEntities(objects);
    await mount();
  };
  const press = (chip: string) => fireEvent.press(screen.getByRole('button', { name: new RegExp(`^${chip}(,|$)`) }));
  const more = (n: number) => screen.queryByLabelText(`${n} more nearby. Zoom in to see them`);

  it.each(['For You', 'Live', 'People', 'Events', 'Gems'])('under the chip %s', async (chip) => {
    await open([PLACE, SHOW, SHIELD, FAR]);
    await press(chip);
    await waitFor(() => expect(markerIds()).toEqual([SHIELD.id, FAR.id]));
    expect(cardIds()).toEqual([PLACE.id, SHOW.id, SHIELD.id, FAR.id]);
    expect(more(2)).toBeTruthy();
  });

  it('on the map of a trip', async () => {
    await open([PLACE, SHIELD, FAR], { tripId: 'trip-1' });
    await waitFor(() => expect(screen.getByText('Optimize today')).toBeTruthy());
    expect(markerIds()).toEqual([SHIELD.id, FAR.id]);
    expect(cardIds()).toEqual([PLACE.id, SHIELD.id, FAR.id]);
  });

  /** `dx` points to the right of the shield at zoom 16. */
  const beside = (dx: number) => ({ geometry: point(16.0605, 108.2215 + (dx * 360) / (512 * 2 ** 16)) });

  it.each(['For You', 'Events'])('a pin that only overlapped one that gave way is drawn, under the chip %s', async (chip) => {
    const near: MapObject = { ...EVENT, id: 'event:near', distanceKm: 1, ...beside(40) }, next: MapObject = { ...EVENT, id: 'event:next', distanceKm: 2, ...beside(80) };
    await open([SHIELD, near, next]);
    await press(chip);
    await waitFor(() => expect(markerIds()).toEqual([SHIELD.id, next.id]));
    expect(more(1)).toBeTruthy();
  });

  it.each(['For You', 'Events'])('of two notices at one spot one is drawn, and the other is counted, under the chip %s', async (chip) => {
    await open([SHIELD, safetyNoticeObject({ id: 'safety:second' })]);
    await press(chip);
    await waitFor(() => expect(more(1)).toBeTruthy());
    expect(markerIds()).toHaveLength(1);
  });

  it.each(['For You', 'Events'])('what has no pin is not counted as hidden, under the chip %s', async (chip) => {
    knobs.layerPrefs = { world_intelligence: 'on' };
    await open([SHIELD, { ...PLACE, id: 'citymodel:dad', kind: 'city_model' }]);
    await waitFor(() => expect(cardIds()).toEqual([SHIELD.id, 'citymodel:dad']));
    await press(chip);
    await waitFor(() => expect(markerIds()).toEqual([SHIELD.id]));
    expect(more(1)).toBeNull();
  });

  it.each([['For You', true], ['Events', true], ['For You', false], ['Events', false]])('a meeting point that gave way is counted only with Trips on: %s, %s', async (chip, on) => {
    if (!on) knobs.enabledLayers = ['buddies', 'events', 'gems', 'friends'];
    const MEET = meetingPointObject(here);
    await open([SHIELD, MEET]);
    await press(chip);
    await waitFor(() => expect(markerIds()).toEqual([SHIELD.id]));
    expect(cardIds()).toEqual([SHIELD.id, MEET.id]);
    expect(more(1) !== null).toBe(on);
  });

  it('and where there is none, a chip takes no place off the map', async () => {
    await open([PLACE, FAR]);
    await press('Events');
    expect(markerIds()).toEqual([PLACE.id, FAR.id]);
    expect(more(1)).toBeNull();
  });
});

// Section 31: "Hide lower-priority objects when collisions occur." Until 2027-01-01 that held under For You alone: what a
// chip leaves out was drawn without being judged, and so was almost every pin on the map of a trip, and every Buddy.
describe('FullScreenMapScreen — of two pins that overlap one is drawn, whatever the chip', () => {
  const CHIPS = ['For You', 'Live', 'People', 'Events', 'Gems'] as const;
  const AT = point(16.0605, 108.2215);
  const PLACE = placeObject({ geometry: AT, freshness: undefined, confidence: undefined }), FAR = placeObject({ id: 'place:far', geometry: point(16.09, 108.25) });
  const SHOW: MapObject = { ...EVENT, geometry: AT }, SECRET: MapObject = { ...GEM, geometry: AT };
  const HOST = buddyObject({ meetupBaseLat: 16.0605, meetupBaseLng: 108.2215 } as never);
  const LIVE: MapObject = { ...PLACE, id: 'place:live', freshness: 'live', confidence: 'live', expiresAt: undefined };
  const open = async (objects: MapObject[], params: Record<string, string> = {}) => {
    knobs.params = { zoom: '16', lat: '16.0605', lng: '108.2215', ...params };
    knobs.objects = objects;
    knobs.entities = mapObjectsToEntities(objects);
    await mount();
  };
  const press = (chip: string) => fireEvent.press(screen.getByRole('button', { name: new RegExp(`^${chip}(,|$)`) }));
  const more = (n: number) => screen.queryByLabelText(`${n} more nearby. Zoom in to see them`);
  const tap = async (id: string) => { await act(async () => { knobs.map!.onSelectEntity!(screenEntity(id)); }); };
  const screenEntity = (id: string) => (knobs.map as { entities: MapEntity[] }).entities.find((e) => e.id === id)!;
  /** The phone reports where the camera stands, and that goes before the zoom a chosen pin asks for. */
  const standAt = async (zoom: number) => { await act(async () => { knobs.map!.onCameraChange!({ zoom, center: { lat: 16.0605, lng: 108.2215 } }); }); };
  const right = (px: number) => point(16.0605, 108.2215 + (px * 360) / (512 * 2 ** 16));

  it.each(CHIPS)('an event and an ordinary place, under the chip %s', async (chip) => {
    await open([PLACE, SHOW, FAR]);
    await press(chip);
    await waitFor(() => expect(markerIds()).toEqual([SHOW.id, FAR.id]));
    expect(cardIds()).toEqual([PLACE.id, SHOW.id, FAR.id]);
    expect(more(1)).toBeTruthy();
  });

  it.each(CHIPS)('a Buddy and an event, and the chip %s says which', async (chip) => {
    await open([HOST, SHOW]);
    await press(chip);
    await waitFor(() => expect(markerIds()).toEqual([chip === 'People' ? HOST.id : SHOW.id]));
    expect(more(1)).toBeTruthy();
  });

  it('what the chip asks for stands there, and not what it leaves out', async () => {
    await open([PLACE, SHOW, SECRET, HOST, LIVE]);
    for (const [chip, id] of [['For You', SHOW.id], ['Gems', SECRET.id], ['People', HOST.id], ['Live', LIVE.id], ['Events', SHOW.id]]) {
      await press(chip);
      await waitFor(() => expect(markerIds()).toEqual([id]));
      expect(more(4)).toBeTruthy();
    }
  });

  it.each(CHIPS)('a saved place stays gold beside an ordinary one, under the chip %s', async (chip) => {
    const SAVED = savedPlaceObject({ geometry: AT });
    await open([LIVE, SAVED]);
    await press(chip);
    await waitFor(() => expect(markerIds()).toEqual([SAVED.id]));
  });

  it.each(CHIPS)('pins that do not overlap all stay, under the chip %s', async (chip) => {
    const apart = [PLACE, SHOW, SECRET, HOST].map((o, i) => ({ ...o, geometry: point(16.0605 + i * 0.01, 108.2215) }));
    await open(apart);
    await press(chip);
    expect(markerIds()).toEqual(apart.map((o) => o.id));
    expect(more(1)).toBeNull();
  });

  it.each(CHIPS)('an ordinary place waits for the same zoom, under the chip %s', async (chip) => {
    await open([SHOW, FAR], { zoom: '11' });
    await press(chip);
    await waitFor(() => expect(markerIds()).toEqual([SHOW.id]));
    expect(more(1)).toBeNull();
  });

  // The server rounds where a Buddy meets to about 100 m, so no zoom parts those who share a place.
  describe('Buddies that meet at one place', () => {
    const MEET = ['a', 'b', 'c'].map((id) => ({ ...HOST, id: `buddy:${id}` }));

    it.each(CHIPS)('three stay one bubble with their number, under the chip %s', async (chip) => {
      await open(MEET);
      await press(chip);
      expect(markerIds()).toEqual(MEET.map((o) => o.id));
      expect(more(1)).toBeNull();
      expect(more(2)).toBeNull();
    });

    it.each(CHIPS)('of two one is drawn, under the chip %s', async (chip) => {
      await open(MEET.slice(0, 2));
      await press(chip);
      await waitFor(() => expect(more(1)).toBeTruthy());
      expect(markerIds()).toHaveLength(1);
    });

    it('and the bubble as a whole gives way, or something else gives way to it', async () => {
      await open([...MEET, SHOW]);
      await waitFor(() => expect(markerIds()).toEqual([SHOW.id]));
      expect(more(3)).toBeTruthy();
      await press('People');
      await waitFor(() => expect(markerIds()).toEqual(MEET.map((o) => o.id)));
      expect(more(1)).toBeTruthy();
    });

    it('a Buddy that is drawn before the district zoom opens when it is pressed', async () => {
      await open([HOST], { zoom: '11.6' });
      await standAt(11.6);
      await waitFor(() => expect(markerIds()).toEqual([HOST.id]));
      expect(knobs.map!.zoneObjects).toEqual([]); // and its area waits for that zoom
      await tap(HOST.id);
      const off = (action: string) => screen.getByTestId(`map-rail-${action}`).props.accessibilityState.disabled;
      expect(off('add_to_trip')).toBe(!HOST.interaction!.actions.includes('add_to_trip')); // what it offers itself, not what a result of Compass does
      expect(HOST.interaction!.actions).not.toContain('add_to_trip');
    });
  });

  it('a place whose pin waits for a closer zoom does not open before it', async () => {
    await open([PLACE], { zoom: '11' });
    await standAt(11);
    await act(async () => { knobs.map!.onSelectEntity!(mapObjectsToEntities([PLACE])[0]); });
    expect(markerIds()).toEqual([]);
    expect(screen.queryByTestId('map-bottom-actions')).toBeNull();
    await standAt(13);
    expect(markerIds()).toEqual([PLACE.id]);
    expect(screen.getByTestId('map-bottom-actions')).toBeTruthy();
  });

  it.each(CHIPS)('a saved place stays gold where places are switched on and come earlier, under the chip %s', async (chip) => {
    const SAVED = savedPlaceObject({ geometry: AT });
    knobs.layerPrefs = { relevant_places: 'on' };
    await open([PLACE, SAVED], { zoom: '11.6' });
    await press(chip);
    await waitFor(() => expect(markerIds()).toEqual([SAVED.id]));
  });

  it('on the map of a trip an ordinary place waits for the same zoom', async () => {
    await open([SHOW, FAR], { tripId: 'trip-1', zoom: '11' });
    await waitFor(() => expect(screen.getByText('Optimize today')).toBeTruthy());
    expect(markerIds()).toEqual([SHOW.id]);
  });

  it('on the map of a trip', async () => {
    await open([PLACE, SHOW, FAR], { tripId: 'trip-1' });
    await waitFor(() => expect(screen.getByText('Optimize today')).toBeTruthy());
    expect(markerIds()).toEqual([SHOW.id, FAR.id]);
    expect(more(1)).toBeTruthy();
  });

  it('a stop of the trip, which has no pin, hides none', async () => {
    const AT_STOP: MapObject = { ...EVENT, id: 'event:at-stop', geometry: point(14.55, 121.0) };
    await open([AT_STOP], { tripId: 'trip-1' });
    await waitFor(() => expect(screen.getByText('Optimize today')).toBeTruthy());
    expect(markerIds()).toEqual([AT_STOP.id]);
    expect(more(1)).toBeNull();
  });

  describe('an answer of Compass', () => {
    // The server names an event `x`, a place `place:x` and a gem `gem:x`.
    const answer = (id: string, over: Partial<MapObject>) => ({ ...PLACE, id, ...over });
    const ask = async (found: MapObject[]) => { await act(async () => { knobs.ask!(mapObjectsToEntities(found), 'noodles'); }); };
    beforeEach(() => { knobs.flags = { map_search_enabled: true }; });

    it('is drawn at every zoom, and of two results that overlap one is drawn', async () => {
      await open([FAR], { zoom: '11' });
      await ask([answer('place:a', { distanceKm: 1 }), answer('place:b', { distanceKm: 2 }), answer('place:c', { geometry: point(16.3, 108.6) })]);
      await waitFor(() => expect(markerIds()).toEqual(['place:a', 'place:c']));
      expect(cardIds()).toEqual(['place:a', 'place:b', 'place:c']);
      expect(more(1)).toBeTruthy();
    });

    it('keeps a pick before a later result, under a chip that asks for neither', async () => {
      // Five are picks. The sixth is none: equal results stand in the order of their names.
      const four = ['b', 'c', 'd', 'e'].map((id, i) => answer(`place:${id}`, { title: id, geometry: point(16.07 + i * 0.01, 108.2215) }));
      for (const first of [answer('place:a', { title: 'a' }), answer('gem:a', { title: 'a', kind: 'hidden_gem' })]) {
        await open([FAR]);
        await ask([first, ...four, answer('f', { title: 'f', kind: 'event' })]);
        for (const chip of ['For You', 'People', 'Live']) {
          await press(chip);
          await waitFor(() => expect(markerIds()).toEqual([first.id, ...four.map((o) => o.id)]));
        }
        await screen.unmount();
      }
    });

    it('opens a place that is pressed at city zoom', async () => {
      await open([FAR], { zoom: '11' });
      await ask(['a', 'b', 'c'].map((id, i) => answer(`place:${id}`, { geometry: point(16.0605 + i, 108.2215) })));
      await standAt(11);
      await waitFor(() => expect(markerIds()).toHaveLength(3));
      await tap('place:a');
      expect(screen.getByTestId('map-bottom-actions')).toBeTruthy();
    });

    it('counts every opened result as one of Compass, also after the picks', async () => {
      const told = jest.spyOn(jest.requireActual('../../../src/features/map/telemetry/mapTelemetry.ts') as { emitMapEvent: (name: string, of: { source?: string }) => void }, 'emitMapEvent');
      await open([FAR]);
      await ask(['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => answer(id, { title: id, kind: 'event', geometry: point(16.0605 + i, 108.2215) })));
      await waitFor(() => expect(markerIds()).toHaveLength(6));
      for (const id of ['a', 'f']) await tap(id);
      expect(told.mock.calls.filter(([name]) => name === 'place_opened').map(([, of]) => of.source)).toEqual(['compass_pick', 'compass_pick']);
      told.mockRestore();
    });

    it('opens every result whose pin is drawn: an event, a gem, and one that is no pick any more', async () => {
      const found = ['event:', 'hidden_gem:gem:', 'place:place:', 'place:place:', 'place:place:', 'place:place:', 'event:'].map((name, i) => {
        const [type, prefix] = name.split(':'), id = `${i}1111111-1111-4111-8111-111111111111`;
        return projectCompassResult({ id: prefix ? `${prefix}:${id}` : id, type, title: `result ${i}`, data: { id, lat: 16.0605 + i, lng: 108.2215 } })!;
      });
      for (const zoom of [11, 16]) for (const chip of ['For You', 'People']) {
        await open([FAR]);
        await ask(found);
        await press(chip);
        await standAt(zoom);
        await waitFor(() => expect(markerIds()).toHaveLength(7));
        for (const { id, title } of found) {
          await tap(id);
          expect(screen.getByTestId('map-bottom-actions')).toBeTruthy();
          expect(within(screen.getByTestId('live-place-sheet')).getAllByText(title).length).toBeGreaterThan(0);
          const off = ['ask_compass', 'meet_here', 'add_to_trip', 'navigate'].filter((action) => screen.getByTestId(`map-rail-${action}`).props.accessibilityState.disabled);
          expect([title, off]).toEqual([title, id.startsWith('gem:') ? ['meet_here', 'navigate'] : []]); // where a gem is, is only told roughly
        }
        await screen.unmount();
      }
    });

    it('is over when the traveler comes back to the map: what is pressed then opens', async () => {
      await open([FAR]);
      await ask(['a', 'b', 'c'].map((id, i) => answer(`place:${id}`, { geometry: point(16.0605 + i, 108.2215) })));
      await act(async () => { knobs.focus!(); });
      await waitFor(() => expect(markerIds()).toEqual([FAR.id]));
      await tap(FAR.id);
      expect(screen.getByTestId('map-bottom-actions')).toBeTruthy();
    });

    it('but the question on arrival still knows what was picked', async () => {
      knobs.flags = { map_search_enabled: true, map_contributions_enabled: true, intel_capture_quick_signal: true };
      knobs.source = 'gps';
      await open([FAR]);
      await ask(['a', 'b', 'c'].map((id, i) => answer(`place:${id}`, { geometry: point(16.0605 + i, 108.2215) })));
      await act(async () => { knobs.focus!(); });
      await waitFor(() => expect(markerIds()).toEqual([FAR.id]));
      expect(knobs.arrivalPicks?.map((o) => o.id)).toEqual(['place:a', 'place:b', 'place:c']);
    });

    it('follows the chip too', async () => {
      await open([FAR]);
      await ask([answer('show', { kind: 'event' }), answer('gem:g', { kind: 'hidden_gem' }), answer('place:p', { geometry: right(300) })]);
      await waitFor(() => expect(cardIds()).toEqual(['show', 'gem:g', 'place:p']));
      for (const [chip, id] of [['Gems', 'gem:g'], ['Events', 'show']]) {
        await press(chip);
        await waitFor(() => expect(markerIds()).toEqual([id, 'place:p']));
      }
    });
  });
});
