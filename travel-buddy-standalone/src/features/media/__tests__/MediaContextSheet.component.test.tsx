/**
 * MediaContextSheet (§7), the viewer's ••• that opens it, the §14 Map opener,
 * and the Media Timeline screen — rendered (census-media §19: MD314 · MD92 ·
 * MD26).
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { MediaContextSheet } from '../components/MediaContextSheet.tsx';
import { MediaPerspectiveViewerScreen } from '../screens/MediaPerspectiveViewerScreen.tsx';
import { MediaTimelineScreen } from '../screens/MediaTimelineScreen.tsx';
import { openClusterOrPlacePage, openClusterPerspectives, openExperienceOrItsPage, openPersonOrTheirPage, openPlaceOrItsPage } from '../services/perspectiveOpeners.ts';
import { getPerspectiveViewerContext, clearPerspectiveViewerContext } from '../state/perspectiveViewerContext.ts';
import type { MediaProjection } from '../types/media.ts';

const METRICS = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } };
const SafeArea = ({ children }: { children: React.ReactNode }) => (
  <SafeAreaProvider initialMetrics={METRICS}>{children}</SafeAreaProvider>
);

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: (href: unknown) => mockPush(href), back: () => {}, replace: () => {} },
}));

const mockContextRefs = jest.fn();
const mockPlaceView = jest.fn();
const mockTimeline = jest.fn();
jest.mock('../services/mediaProjection.ts', () => ({
  ...jest.requireActual('../services/mediaProjection.ts'),
  fetchMediaContextRefs: (...a: unknown[]) => mockContextRefs(...a),
  fetchPlaceView: (...a: unknown[]) => mockPlaceView(...a),
  fetchTimeline: (...a: unknown[]) => mockTimeline(...a),
}));
// NOTE: intentionally exhaustive — imagery is not under test.
jest.mock('../../../components/CachedImage.tsx', () => {
  const { View } = require('react-native');
  return { CachedImage: () => <View testID="mock-cached-image" /> };
});
// NOTE: intentionally exhaustive — stamp controls are outside this suite.
jest.mock('../../../components/stamps/StampButton.tsx', () => ({ StampButton: () => null }));
// NOTE: intentionally exhaustive — the action rail makes its own network call and is not under test.
jest.mock('../components/MediaActionRail.tsx', () => ({ MediaActionRail: () => null }));

const PLACE = '11111111-1111-1111-1111-111111111111';

function media(over: Partial<MediaProjection> = {}): MediaProjection {
  return {
    id: 'm1',
    mediaType: 'image',
    thumbnailUrl: 'https://cdn.example.test/m1.jpg',
    observationClass: 'observed',
    freshness: 'fresh',
    capturedAt: '2026-09-03T21:40:00Z',
    contributor: { id: 'u1', displayName: 'Maya', username: 'maya', verified: true },
    place: { id: PLACE, name: 'An Thuong' },
    ...over,
  };
}

beforeEach(() => {
  mockPush.mockReset();
  mockContextRefs.mockReset();
  mockPlaceView.mockReset();
  mockTimeline.mockReset();
  clearPerspectiveViewerContext();
});

describe('MediaContextSheet (§7)', () => {
  it('shows the server-resolved graph — including the Shared Moment edge — and links each edge to its home', async () => {
    // The RAW `GET /media/:id/actions` body, run through the real context mapper —
    // the mapper is what keeps the §28 Shared Moment kind the rail's mapper narrows.
    const { mapContextRefs } = jest.requireActual('../state/mediaContextGraph.ts');
    mockContextRefs.mockResolvedValue({
      ok: true,
      data: mapContextRefs({
        mediaId: 'm1',
        entityRefs: [
          { kind: 'media', id: 'm1', label: null },
          { kind: 'place', id: PLACE, label: 'An Thuong' },
          { kind: 'trip', id: 't1', label: 'Vietnam' },
          { kind: 'shared_moment', id: 'sm1', label: 'Sunset crew' },
        ],
        actions: [],
      }),
    });
    const onNavigate = jest.fn();
    const onClose = jest.fn();
    await render(
      <SafeArea>
        <MediaContextSheet visible media={media()} onClose={onClose} onNavigate={onNavigate} />
      </SafeArea>,
    );
    await waitFor(() => expect(screen.getByTestId('media-context-edge-shared_moment')).toBeTruthy());
    expect(mockContextRefs).toHaveBeenCalledWith('m1', expect.anything());
    for (const k of ['person', 'place', 'trip', 'shared_moment', 'time']) {
      expect(screen.getByTestId(`media-context-edge-${k}`)).toBeTruthy();
    }
    expect(screen.queryByTestId('media-context-edge-event')).toBeNull();
    await fireEvent.press(screen.getByTestId('media-context-edge-shared_moment'));
    expect(onNavigate).toHaveBeenCalledWith('/shared-moments/sm1');
    await fireEvent.press(screen.getByTestId('media-context-where-taken'));
    expect(onNavigate).toHaveBeenLastCalledWith('/media-search?mediaId=m1');
  });

  it('draws no edge the server did not send, and says so when the refs could not be read', async () => {
    mockContextRefs.mockResolvedValue({ ok: false, data: null, errorKind: 'server', message: 'HTTP 503' });
    await render(
      <SafeArea>
        <MediaContextSheet visible media={media()} onClose={() => {}} />
      </SafeArea>,
    );
    await waitFor(() => expect(screen.getByTestId('media-context-unreadable')).toBeTruthy());
    expect(screen.queryByTestId('media-context-edge-trip')).toBeNull();
    expect(screen.queryByTestId('media-context-edge-shared_moment')).toBeNull();
    expect(screen.getByTestId('media-context-edge-place')).toBeTruthy(); // the projection's own place
  });
});

describe('the contextual viewer\'s ••• opens the §7 sheet', () => {
  it('pressing ••• shows "What this is part of" for the media on screen', async () => {
    mockContextRefs.mockResolvedValue({ ok: true, data: [] });
    await render(
      <SafeArea>
        <MediaPerspectiveViewerScreen
          input={{ kind: 'place', entityId: PLACE, entityLabel: 'An Thuong', groups: [], media: [media()] }}
          initialMediaId="m1"
          onClose={() => {}}
          onNavigate={() => {}}
        />
      </SafeArea>,
    );
    expect(screen.queryByText('What this is part of')).toBeNull();
    await fireEvent.press(screen.getByTestId('perspective-viewer-context'));
    await waitFor(() => expect(screen.getByText('What this is part of')).toBeTruthy());
    expect(mockContextRefs).toHaveBeenCalledWith('m1', expect.anything());
  });
});

describe('§14 Map → current geographic cluster (openClusterPerspectives)', () => {
  it('reads the cluster\'s place through the gated place view and stages kind `map`', async () => {
    const { mapPlaceCurrentView } = jest.requireActual('../services/mediaProjection.ts');
    mockPlaceView.mockResolvedValue({
      ok: true,
      data: mapPlaceCurrentView({
        place: { id: PLACE, name: 'An Thuong' },
        perspectives: { totalPerspectives: 1, groups: [{ key: 'nightlife', label: 'Nightlife', perspectiveCount: 1, media: [{ id: 'c1', mediaType: 'image', observationClass: 'observed', placeId: PLACE }] }] },
      }),
    });
    const opened = await openClusterPerspectives({ placeId: PLACE, label: 'An Thuong', perspectiveCount: 1, freshness: 'fresh' });
    expect(mockPlaceView).toHaveBeenCalledWith(PLACE);
    expect(opened).toBe(true);
    const staged = getPerspectiveViewerContext();
    expect(staged?.input.kind).toBe('map');
    expect(staged?.input.entityId).toBe(PLACE);
    expect(mockPush).toHaveBeenCalledWith(`/media-perspective/${staged?.initialMediaId}`);
  });

  it('a cluster whose place view cannot be read opens NOTHING (no empty viewer)', async () => {
    mockPlaceView.mockResolvedValue({ ok: false, data: null, errorKind: 'server', message: 'x' });
    const opened = await openClusterPerspectives({ placeId: PLACE, label: 'An Thuong', perspectiveCount: 1, freshness: 'fresh' });
    expect(opened).toBe(false);
    expect(mockPush).not.toHaveBeenCalled();
    expect(getPerspectiveViewerContext()).toBeNull();
  });
});

describe('a card without anything for the viewer opens its own page', () => {
  it.each([
    ['cluster', () => openClusterOrPlacePage({ placeId: PLACE, label: 'An Thuong', perspectiveCount: 0, freshness: 'fresh' })],
    ['place', () => openPlaceOrItsPage(PLACE)],
  ])('%s: the place, also when the read breaks off', async (_, open) => {
    mockPlaceView.mockResolvedValue({ ok: false, data: null, errorKind: 'server', message: 'x' });
    await open();
    expect(mockPush.mock.calls).toEqual([[`/place/${PLACE}`]]);
    mockPlaceView.mockRejectedValue(new Error('offline'));
    await open();
    expect(mockPush).toHaveBeenCalledTimes(2);
  });

  it('an event, a trip and a person', () => {
    const none = { heroMedia: [], perspectiveCount: 0 };
    openExperienceOrItsPage({ ...none, id: 'x', kind: 'event', eventId: 'e1' } as never);
    openExperienceOrItsPage({ ...none, id: 't1', kind: 'trip', tripId: null } as never);
    openPersonOrTheirPage({ contributor: { id: 'p1', displayName: 'Ana', username: 'ana' }, media: [] } as never);
    expect(mockPush.mock.calls).toEqual([['/event/e1'], ['/trip/t1'], ['/u/ana']]);
  });
});

describe('MediaTimelineScreen (§4 Media Timeline / Time Rail)', () => {
  it('asks for the PLACE-scoped timeline and shows the rail plus the observed Earlier perspectives', async () => {
    const { mapTimeline } = jest.requireActual('../services/mediaProjection.ts');
    mockTimeline.mockResolvedValue({
      ok: true,
      data: mapTimeline({
        bands: {
          earlier: {
            items: [{ renderClass: 'observed', itemKind: 'media', media: { id: 'e1', mediaType: 'image', thumbnailUrl: 't', observationClass: 'observed', capturedAt: '2026-09-25T10:00:00Z' } }],
          },
        },
      }),
    });
    const onOpenMedia = jest.fn();
    await render(<MediaTimelineScreen placeId={PLACE} label="An Thuong" onOpenMedia={onOpenMedia} />);
    await waitFor(() => expect(screen.getByTestId('media-timeline-screen')).toBeTruthy());
    expect(mockTimeline).toHaveBeenCalledWith(expect.objectContaining({ placeId: PLACE }));
    expect(screen.getByLabelText('An Thuong · over time')).toBeTruthy();
    expect(screen.getByText('Earlier perspectives')).toBeTruthy();
    await fireEvent.press(screen.getAllByLabelText('Perspective')[0]!);
    expect(onOpenMedia).toHaveBeenCalledWith(expect.objectContaining({ id: 'e1' }));
  });

  it('a label-only place (no canonical UUID) makes no request and renders the empty rail', async () => {
    await render(<MediaTimelineScreen placeId="not-a-uuid" />);
    await waitFor(() => expect(screen.getByTestId('media-timeline-screen')).toBeTruthy());
    expect(mockTimeline).not.toHaveBeenCalled();
  });
});

// ── View Place follows the media on screen, never the collection's bare id ────
// Appended at the tail so nothing above moves. Every handoff below is built by
// the real §14 builders over bodies run through the real projection mappers.
import { Dimensions } from 'react-native';
import { experienceHandoff, mapClusterHandoff, personHandoff, placeHandoff } from '../state/entryContextHandoffs.ts';
import type { BuildPerspectiveCollectionInput } from '../state/perspectiveViewer.ts';

const mockReputation = jest.fn();
jest.mock('../services/viewRequest.ts', () => ({
  ...jest.requireActual('../services/viewRequest.ts'),
  fetchContributorReputation: (...a: unknown[]) => mockReputation(...a),
}));
let mockTrustChipsOn = false;
jest.mock('../../../context/FeatureFlagsContext.tsx', () => ({
  ...jest.requireActual('../../../context/FeatureFlagsContext.tsx'),
  useFeatureFlags: () => ({
    isEnabled: (key: string) => mockTrustChipsOn && key === 'media_request_a_view_enabled',
    isLivePlacesEnabled: () => false,
    loading: false,
  }),
}));

const OTHER_PLACE = '22222222-2222-2222-2222-222222222222';
const EVENT_ID = '44444444-4444-4444-4444-444444444444';
const TRIP_ID = '33333333-3333-3333-3333-333333333333';
const PERSON_ID = '77777777-7777-7777-7777-777777777777';
const actualProjection = () => jest.requireActual('../services/mediaProjection.ts');

/** What the server sends for a media item's place (mediaProjection.ts: `placeId` is null unless it may be disclosed). */
const KNOWN = { placeId: PLACE, placeLabel: 'An Thuong' };
const MISSING = {};
const WITHHELD = { placeId: null, placeLabel: 'Da Nang' };

type RawMedia = Record<string, unknown>;
const raw = (id: string, place: RawMedia): RawMedia => ({
  id, mediaType: 'image', thumbnailUrl: 't', contributor: { id: PERSON_ID, name: 'Maya', username: 'maya' }, ...place,
});

const placeView = (items: RawMedia[]) =>
  actualProjection().mapPlaceCurrentView({
    place: { id: PLACE, name: 'An Thuong' },
    perspectives: { groups: [{ key: 'nightlife', label: 'Nightlife', perspectiveCount: items.length, media: items }] },
  });
const experience = (kind: 'event' | 'trip', id: string, items: RawMedia[]) =>
  // `placeIds` names exactly one place: still no licence to say this ITEM is there.
  actualProjection().mapExperienceProjection({ id, kind, title: 'An outing', available: true, placeIds: [PLACE], heroMedia: items });

const ENTRIES: Record<string, (items: RawMedia[]) => BuildPerspectiveCollectionInput> = {
  place: (items) => placeHandoff(placeView(items))!.input,
  map: (items) =>
    mapClusterHandoff({ placeId: PLACE, label: 'An Thuong', perspectiveCount: 1, freshness: 'fresh' }, placeView(items))!.input,
  people: (items) =>
    personHandoff(actualProjection().mapPeopleProjection({ people: [{ contributor: { id: PERSON_ID, name: 'Maya' }, media: items }] }).people[0])!.input,
  trip: (items) => experienceHandoff(experience('trip', TRIP_ID, items))!.input,
  event: (items) => experienceHandoff(experience('event', EVENT_ID, items))!.input,
  // No builder stages the generic kind; the viewer still accepts it.
  experience: (items) => ({ kind: 'experience', entityId: EVENT_ID, entityLabel: 'An outing', groups: null, media: items.map((m) => actualProjection().mapMediaProjection(m)) }),
};

async function openViewer(input: BuildPerspectiveCollectionInput) {
  const onViewPlace = jest.fn();
  const onAskCompass = jest.fn();
  const onNavigate = jest.fn();
  await render(
    <SafeArea>
      <MediaPerspectiveViewerScreen input={input} initialMediaId={input.media[0]!.id} onClose={() => {}} onViewPlace={onViewPlace} onAskCompass={onAskCompass} onNavigate={onNavigate} />
    </SafeArea>,
  );
  return { onViewPlace, onAskCompass, onNavigate };
}

/** Tap View Place if it is offered; the destinations it asked for since the last tap. */
async function viewPlaceDestinations(onViewPlace: jest.Mock): Promise<unknown[]> {
  onViewPlace.mockClear();
  const button = screen.queryByLabelText('View place');
  if (button) await fireEvent.press(button);
  return onViewPlace.mock.calls.map(([id]) => id);
}

/** Swipe to a page and wait until THAT item's own note is on screen (the pager renders cells in batches). */
async function pageTo(index: number, items: RawMedia[]) {
  const { width, height } = Dimensions.get('window');
  await waitFor(async () => {
    const inPager = screen.getAllByTestId('mock-cached-image')[0]!;
    await fireEvent(inPager, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width, height } } });
    await fireEvent(inPager, 'contentSizeChange', width * items.length, height);
    await fireEvent.scroll(inPager, {
      nativeEvent: { contentOffset: { x: width * index, y: 0 }, contentSize: { width: width * items.length, height }, layoutMeasurement: { width, height } },
    });
    expect(screen.getByText(new RegExp(String(items[index]!.note)))).toBeTruthy();
  });
}

describe('the contextual viewer\'s View Place', () => {
  beforeEach(() => {
    mockTrustChipsOn = false;
    mockReputation.mockReset();
    mockReputation.mockResolvedValue({ ok: false, data: null, errorKind: 'empty', message: '' });
    mockContextRefs.mockResolvedValue({ ok: true, data: [] });
  });

  it.each([
    // kind, what the server said about the item's place, expected destinations
    ['place', 'known', KNOWN, [PLACE]],
    ['place', 'missing', MISSING, [PLACE]],
    ['place', 'withheld', WITHHELD, []],
    ['map', 'known', KNOWN, [PLACE]],
    ['map', 'missing', MISSING, [PLACE]],
    ['map', 'withheld', WITHHELD, []],
    ['people', 'known', KNOWN, [PLACE]],
    ['people', 'missing', MISSING, []],
    ['people', 'withheld', WITHHELD, []],
    ['trip', 'known', KNOWN, [PLACE]],
    ['trip', 'missing', MISSING, []],
    ['trip', 'withheld', WITHHELD, []],
    ['event', 'known', KNOWN, [PLACE]],
    ['event', 'missing', MISSING, []],
    ['event', 'withheld', WITHHELD, []],
    ['experience', 'known', KNOWN, [PLACE]],
    ['experience', 'missing', MISSING, []],
    ['experience', 'withheld', WITHHELD, []],
  ])('%s entry, %s place', async (kind, _state, place, expected) => {
    const { onViewPlace, onAskCompass } = await openViewer(ENTRIES[kind]!([raw('m1', place)]));
    const offered = screen.queryByLabelText('View place') !== null;
    expect(await viewPlaceDestinations(onViewPlace)).toEqual(expected);
    expect(offered).toBe(expected.length > 0);
    await fireEvent.press(screen.getByLabelText('Ask Compass')); // still the entry entity, whatever its kind
    expect(onAskCompass).toHaveBeenCalledWith({ place: PLACE, map: PLACE, people: PERSON_ID, trip: TRIP_ID }[kind as string] ?? EVENT_ID);
  });

  it('decides by kind, not by the id\'s text: an event and a place sharing one id', async () => {
    const asEvent = (place: RawMedia) => experienceHandoff(experience('event', PLACE, [raw('m1', place)]))!.input;
    const unplaced = await openViewer(asEvent(MISSING));
    expect(await viewPlaceDestinations(unplaced.onViewPlace)).toEqual([]);
    await screen.unmount();
    const placed = await openViewer(asEvent(KNOWN));
    expect(await viewPlaceDestinations(placed.onViewPlace)).toEqual([PLACE]);
  });

  it('tracks the active item while paging, and scopes the reputation read to the same place', async () => {
    mockTrustChipsOn = true;
    const items = [
      raw('a', KNOWN),
      raw('b', { placeId: OTHER_PLACE, placeLabel: 'Son Tra' }),
      raw('c', MISSING),
      raw('d', WITHHELD),
    ].map((item) => ({ ...item, note: `note-${item.id}` }));
    const { onViewPlace, onAskCompass, onNavigate } = await openViewer(ENTRIES.event!(items));
    const lastSubject = () => (mockReputation.mock.calls.at(-1) as [string, { subjectId: string | null }])[1].subjectId;
    const seen: unknown[] = [];
    const look = async () => seen.push([await viewPlaceDestinations(onViewPlace), lastSubject()]);
    await look();
    for (const index of [1, 2, 3, 0]) {
      await pageTo(index, items);
      await look();
    }
    expect(seen).toEqual([
      [[PLACE], PLACE],
      [[OTHER_PLACE], OTHER_PLACE],
      [[], null],
      [[], null],
      [[PLACE], PLACE],
    ]);
    expect(new Set(mockReputation.mock.calls.map(([who]) => who))).toEqual(new Set([PERSON_ID]));
    await fireEvent.press(screen.getByLabelText('Ask Compass'));
    expect(onAskCompass).toHaveBeenLastCalledWith(EVENT_ID);
    // The §7 sheet keeps the Event edge the entry context supplies.
    await fireEvent.press(screen.getByTestId('perspective-viewer-context'));
    await waitFor(() => expect(screen.getByTestId('media-context-edge-event')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('media-context-edge-event'));
    expect(onNavigate).toHaveBeenCalledWith(`/event/${EVENT_ID}`);
  });
});
