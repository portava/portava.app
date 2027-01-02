/**
 * Leaving a sheet in which only something was chosen: a date, a category, a photo, a place, a switch.
 * Each sheet is mounted in its real Modal. Untouched it closes at once; with a choice it asks, whichever way it is left.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { TripPlanItem } from '../../types/models.ts';
import { AddToPlanSheet } from '../AddToPlanSheet.tsx';
import { PlanItemSheet } from '../itinerary/PlanItemSheet.tsx';
import { GeofenceSettingsSheet } from '../itinerary/GeofenceSettingsSheet.tsx';
import { SubmitPlaceSheet } from '../discovery/SubmitPlaceSheet.tsx';
import { HighlightComposer } from '../HighlightComposer.tsx';
import { SuggestedMemoryModal } from '../SuggestedMemoryModal.tsx';
import { CreateMemoryModal, EditMemoryModal } from '../MemoriesTab.tsx';
import { RouteBuilderSheet, type RouteStopDraft } from '../RouteBuilderSheet.tsx';
import { MeetingPointCard } from '../circle/MeetingPointCard.tsx';
import { NeighborhoodMatchSheet } from '../trip/NeighborhoodMatchSheet.tsx';

// NOTE: intentionally exhaustive — only who is signed in matters here.
jest.mock('../../context/SessionContext.tsx', () => ({ useSession: () => ({ userId: 'me', isAuthed: true, configured: true }) }));
jest.mock('../../services/observedOwnerSnapshot.ts', () => ({ ...jest.requireActual('../../services/observedOwnerSnapshot.ts'), captureObservedOwnerSnapshot: () => ({ isCurrent: () => true }) }));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
type Picker = { mode?: string; onChange: (d: Date) => void };
const mockPickers: { day?: Picker; time?: Picker } = {};
// NOTE: intentional stub — the native picker is replaced by its props, so a test can choose a day or an hour.
jest.mock('../DateTimePickerField', () => ({ DatePickerField: (props: Picker) => { mockPickers[props.mode === 'time' ? 'time' : 'day'] = props; return null; } }));
const mockPhoto: { pick?: (asset: object) => void } = {};
// NOTE: intentional stub — the photo library; it hands back a photo.
jest.mock('../ui/MediaSourceSheet', () => ({ MediaSourceSheet: (p: { onResult: (asset: object) => void }) => { mockPhoto.pick = p.onResult; return null; } }));
const mockPlace: { pick?: (place: object) => void } = {};
// NOTE: intentional stub — the place search has its own suites; here it hands back a place.
jest.mock('../selectors/GlobalPlacePicker.tsx', () => ({ GlobalPlacePicker: (p: { onSelect: (place: object) => void }) => { mockPlace.pick = p.onSelect; return null; } }));
// NOTE: intentional stub — the shared entry for a place needs the server.
jest.mock('../../lib/location/resolveCanonical.ts', () => ({ resolveCanonicalPlace: async (place: unknown) => place }));
// NOTE: lifetime catalog reads are outside this test.
jest.mock('../../features/highlights/HighlightLifetimePicker.tsx', () => ({ HighlightLifetimePicker: () => null }));
// NOTE: delayed posting is off here.
jest.mock('../../hooks/compass/useDelayedPosting.ts', () => ({ useDelayedPosting: () => 'off' }));
// NOTE: intentional stub — the person's usual visibility is another one than the first in the list, and arrives late.
jest.mock('../../services/passportStamps.ts', () => ({
  ...jest.requireActual('../../services/passportStamps.ts'),
  getPassportVisibilityPrefs: async () => ({ ok: true, data: { defaultMemoryVisibility: 'public' } }),
}));

const item = {
  id: 'i1', tripId: 't1', creatorId: 'me', title: 'Dinner', category: 'dining', status: 'tentative', sourceType: 'manual', sourceId: null,
  dayDate: '2031-05-10', startsAt: '2031-05-10T19:00:00+00:00', endsAt: null, timeKind: 'written', timeZone: 'UTC', effectiveDay: '2031-05-10',
  locationName: null, notes: null, sortOrder: 1, visibility: 'members', lat: null, lng: null, locationIsPrivate: false, lockType: 'flexible', warnings: [],
  createdAt: '2031-01-01T00:00:00Z', updatedAt: '2031-01-01T00:00:00Z',
} as unknown as TripPlanItem;
const memory = { id: 'm1', title: 'Old town', description: null, city: 'Hoi An', country: 'Vietnam', photoUrl: 'https://x.test/a.jpg', mediaType: 'image' } as never;
const noCity = { id: 'm2', title: 'Somewhere', description: null, city: null, country: null, photoUrl: null, mediaType: null } as never;
const stops = [0, 1].map((n): RouteStopDraft => ({ id: `s${n}`, title: `Stop ${n}`, lat: n, lng: n, sourceType: 'place', sourceId: `s${n}` } as RouteStopDraft));

const tap = async (text: string | RegExp) => { await fireEvent.press(screen.getByText(text)); };
const tapName = async (name: string | RegExp) => { await fireEvent.press(screen.getByLabelText(name)); };
type Case = [string, (close: () => void) => React.ReactElement, choose: () => Promise<void>, close: string | RegExp];
const CASES: Case[] = [
  ['Add to Plan, a day', (close) => <AddToPlanSheet visible tripId="t1" onClose={close} onAdded={() => {}} />, async () => { await act(async () => mockPickers.day!.onChange(new Date(2040, 5, 1))); }, 'Close Add to Plan'],
  ['Add to Plan, a category', (close) => <AddToPlanSheet visible tripId="t1" onClose={close} onAdded={() => {}} />, async () => { await tap('Activity'); await tap(/^Dining|^Food/); }, 'Close Add to Plan'],
  ['a plan item, another day', (close) => <PlanItemSheet item={item} tripId="t1" currentUserId="me" isOwner canEdit startInEditMode onClose={close} onUpdated={() => {}} onRemoved={() => {}} />, async () => { await act(async () => mockPickers.day!.onChange(new Date(2040, 5, 1))); }, 'Close plan item'],
  ['a meeting place, its distance', (close) => <GeofenceSettingsSheet tripId="trip" isOwner featureEnabled existing={{ id: 'p', publicPreviewLevel: 'neighborhood', hostEnabled: true, locationName: 'Bar', city: 'Cebu', checkInRequired: true, checkInRadiusM: 150 } as never} onClose={close} onSaved={() => {}} />, () => tap('250 m'), 'Close'],
  ['Share a Place, a rating', (close) => <SubmitPlaceSheet visible city="Cebu" onClose={close} onSubmitted={() => {}} {...({} as object)} />, () => tapName(/^4 /), 'Close place submission'],
  ['Share a Place, a photo', (close) => <SubmitPlaceSheet visible city="Cebu" onClose={close} />, async () => { await act(async () => mockPhoto.pick!({ uri: 'file:///a.jpg', mimeType: 'image/jpeg' })); }, 'Close place submission'],
  ['a Highlight, who sees it', (close) => <HighlightComposer visible onClose={close} />, () => tap(/^Private|^Only me/), 'Close new highlight'],
  ['a suggested memory, who sees it', (close) => <SuggestedMemoryModal visible suggestion={{ id: 's', title: 'A day', type: 'place' } as never} onClose={close} onAccepted={() => {}} onDismissed={() => {}} {...({} as object)} />, () => tap(/^Public/), 'Close suggested memory'],
  ['a new memory, a category', (close) => <CreateMemoryModal visible onClose={close} onCreated={() => {}} />, () => tap(/Food/), 'Close new memory'],
  ['a new memory, a photo', (close) => <CreateMemoryModal visible onClose={close} onCreated={() => {}} />, async () => { await act(async () => mockPhoto.pick!({ uri: 'file:///a.jpg', mimeType: 'image/jpeg' })); }, 'Close new memory'],
  ['a new memory, its city', (close) => <CreateMemoryModal visible onClose={close} onCreated={() => {}} />, async () => { await tap('Search for a place'); await act(async () => mockPlace.pick!({ name: 'Porto', displayName: 'Porto', city: 'Porto', country: 'Portugal' })); }, 'Close new memory'],
  ['a memory, the city it had none of', (close) => <EditMemoryModal visible memory={noCity} onClose={close} onSaved={() => {}} />, async () => { await tap('Search for a place'); await act(async () => mockPlace.pick!({ name: 'Porto', displayName: 'Porto', city: 'Porto', country: 'Portugal' })); }, 'Close memory editor'],
  ['a memory, another photo', (close) => <EditMemoryModal visible memory={memory} onClose={close} onSaved={() => {}} />, async () => { await act(async () => mockPhoto.pick!({ uri: 'file:///b.jpg', mimeType: 'image/jpeg' })); }, 'Close memory editor'],
  ['a route, its style', (close) => <RouteBuilderSheet visible onClose={close} onRouteCreated={() => {}} initialStops={stops} />, () => tapName('Scenic'), 'Close route builder'],
  ['Where should I stay, the nights', (close) => <NeighborhoodMatchSheet visible tripId="t1" onClose={close} />, () => tap('Inside the Action'), 'Close'],
];

let alert: jest.SpyInstance;
beforeEach(() => { alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {}); });
afterEach(() => jest.restoreAllMocks());
const answer = async (text: string) => { await act(async () => { alert.mock.calls.at(-1)![2].find((b: { text: string }) => b.text === text)!.onPress(); }); };
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

describe.each(CASES)('%s', (_name, ui, choose, closeName) => {
  it('closes at once when nothing was chosen', async () => {
    const close = jest.fn();
    await render(ui(close)); await settle();
    await fireEvent.press(screen.getAllByLabelText(closeName)[0]!);
    expect(alert).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('asks once before the choice is dropped', async () => {
    const close = jest.fn();
    await render(ui(close)); await settle();
    await choose();
    await fireEvent.press(screen.getAllByLabelText(closeName)[0]!);
    expect(alert.mock.calls.map(([title]) => title)).toEqual(['Discard your changes?']);
    await answer('Keep editing');
    expect(close).not.toHaveBeenCalled();
    await fireEvent.press(screen.getAllByLabelText(closeName)[0]!);
    await answer('Discard');
    expect(close).toHaveBeenCalledTimes(1);
  });
});

it('a meeting point asks before a venue that was found is dropped', async () => {
  await render(<MeetingPointCard meetingPoint={null} contextType="trip" contextId="t1" onUpdate={() => {}} showUpdateAction />);
  await tapName('Set meeting point');
  await tapName('Close meeting point editor');
  expect(alert).not.toHaveBeenCalled();
  await tapName('Set meeting point');
  await tapName('Search for a venue');
  await act(async () => { mockPlace.pick!({ name: 'Old Bar', displayName: 'Old Bar', lat: 1, lng: 2 }); });
  await tapName('Close meeting point editor');
  expect(alert.mock.calls.map(([title]) => title)).toEqual(['Discard your changes?']);
});
