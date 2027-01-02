/**
 * Choosing a place from a form that is itself a sheet. On an iPhone the search has to come up over the form, the
 * place has to arrive in it, and afterwards the phone still has to take touches: a sheet that closes under one that
 * is still open leaves an empty sheet above everything.
 *
 * The forms, the search and the review of a pasted booking are the real ones. Played are the server's answers and the
 * phone itself (iphoneSheets.tsx).
 */
import React from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';
import { fetchOwnedApi } from '../../services/ownedApiRequest.ts';
import { patchMeetingPoint } from '../../services/circle.ts';
import { MOVE_MS, phone, wait } from './iphoneSheets.tsx';
import { RouteBuilderSheet } from '../RouteBuilderSheet.tsx';
import { MeetingPointCard } from '../circle/MeetingPointCard.tsx';
import { GlobalPlacePicker } from '../selectors/GlobalPlacePicker.tsx';

// NOTE: intentional stub — sheets as an iPhone shows them.
jest.mock('react-native/Libraries/Modal/Modal', () => ({ __esModule: true, default: require('./iphoneSheets.tsx').IphoneModal }));
jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));
// NOTE: intentional stub — the transport of the route; its session rules have their own tests.
jest.mock('../../services/ownedApiRequest.ts', () => ({ fetchOwnedApi: jest.fn() }));
jest.mock('../../services/circle.ts', () => ({ ...jest.requireActual('../../services/circle.ts'), patchMeetingPoint: jest.fn() }));
// NOTE: intentional stub — the shared entry for a place needs the server; without it the place goes on as it was found.
jest.mock('../../lib/location/resolveCanonical.ts', () => ({ resolveCanonicalPlace: async (place: unknown) => place }));
const mockBooking = {
  id: 'event_location:places:hotel', context: 'event_location', type: 'entity', entityType: 'place', entityId: 'hotel', label: 'Sala Hotel', subtitle: 'Da Nang',
  source: 'canonical', confidence: 0.99, action: { type: 'open_entity', entityType: 'place', entityId: 'hotel' }, policyVersion: 'v1',
  structuredValue: { entityType: 'venue', venueId: 'hotel', venue: 'Sala Hotel', cityId: 'dad', city: 'Da Nang', country: 'Vietnam', countryCode: 'VN', lat: 16.06, lng: 108.24, timezone: 'Asia/Ho_Chi_Minh' },
};
jest.mock('../../platform/input-assistance/paste/pasteExtraction.ts', () => ({
  ...jest.requireActual('../../platform/input-assistance/paste/pasteExtraction.ts'),
  extractPastedEntities: async () => ({ ok: true, data: { requestId: 'paste', policyVersion: 'v1', context: 'event_location', fieldId: 'event.location', shape: 'single', truncated: false, mutated: false, items: [{
    index: 0, raw: 'Sala Hotel', source: 'text', query: 'Sala Hotel', lat: null, lng: null, timeHint: null, dayLabel: null, status: 'resolved', reason: null, partial: false, candidates: [mockBooking],
  }] } }),
}));

const SEARCH = 'Close place picker';
/** Only what is drawn in a sheet that is really on the screen is found. */
const sees = (words: string) => screen.queryByText(words) !== null;
const searching = () => screen.queryByLabelText(SEARCH) !== null;
const pressText = (words: string) => act(async () => { fireEvent.press(screen.getAllByText(words).at(-1)!); });
const pressLabel = (label: string) => act(async () => { fireEvent.press(screen.getByLabelText(label)); });
const pressId = (id: string) => act(async () => { fireEvent.press(screen.getByTestId(id)); });
const show = (what: React.ReactElement) => render(
  <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 44, bottom: 34, left: 0, right: 0 } }}>{what}</SafeAreaProvider>,
);
const now = () => [phone.page.up?.state ?? 'none', phone.frozen];
let answer: (value: unknown) => void;
const pending = () => new Promise(resolve => { answer = resolve; });

beforeEach(() => {
  jest.useFakeTimers();
  phone.reset();
  setDiscoveryViewerFromSession('owner');
  seedObservedOwnerSession('owner', 'session');
  globalThis.fetch = jest.fn(async () => { throw new Error('offline'); }) as never;
});
afterEach(async () => {
  await cleanup();
  await jest.runOnlyPendingTimersAsync();
  jest.useRealTimers();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
});

describe('building a route', () => {
  const made = jest.fn();
  const stops = ['Museum', 'Cafe'].map((title, i) => ({ id: `stop-${i}`, title, lat: i, lng: i, sourceType: 'plan_item', sourceId: `stop-${i}` })) as never;
  function Page() {
    const [open, setOpen] = React.useState(true);
    return <RouteBuilderSheet visible={open} onClose={() => setOpen(false)} onRouteCreated={() => { made(); setOpen(false); }} tripId="trip" initialStops={stops} />;
  }
  beforeEach(async () => {
    made.mockReset();
    await show(<Page />);
    await wait(MOVE_MS + 50);
  });

  it.each([['Set starting location'], ['Set ending location'], ['Add a stop']])('"%s" brings the search up, and the place arrives in the route', async opener => {
    await pressText(opener);
    await wait(MOVE_MS + 50);
    expect(searching()).toBe(true);
    await pressText('Tokyo');
    await wait(MOVE_MS + 50);
    expect([searching(), sees('Tokyo, Japan'), ...now()]).toEqual([false, true, 'open', false]);
  });

  it('while the route is made no search opens, and the phone takes touches afterwards', async () => {
    jest.mocked(fetchOwnedApi).mockReturnValue(pending() as never);
    await pressLabel('Generate Route');
    await pressText('Add a stop');
    await wait(MOVE_MS + 50);
    expect(searching()).toBe(false);
    await act(async () => { answer({ ok: true, status: 201, json: async () => ({ plan: { id: 'route' }, stops: [], legs: [] }) }); });
    await wait(2 * MOVE_MS);
    expect([made.mock.calls.length, ...now()]).toEqual([1, 'none', false]);
  });
});

describe('the meeting point of a circle', () => {
  const saved = jest.fn();
  beforeEach(async () => {
    saved.mockReset();
    const point = { id: 'p', venueLabel: 'Old Bar', approximateLabel: null, description: null, lat: null, lng: null } as never;
    await show(<MeetingPointCard meetingPoint={point} contextType="trip" contextId="trip" onUpdate={saved} showUpdateAction />);
    await pressLabel('Update meeting point');
    await wait(MOVE_MS + 50);
  });

  it('the search for the venue comes up over the form, and the place is saved with it', async () => {
    jest.mocked(patchMeetingPoint).mockImplementation((async (_t: string, _id: string, what: object) => ({ ok: true, data: { id: 'p', ...what } })) as never);
    await pressText('Old Bar');
    await wait(MOVE_MS + 50);
    expect(searching()).toBe(true);
    await pressText('Tokyo');
    await wait(MOVE_MS + 50);
    expect([searching(), sees('Tokyo, Japan')]).toEqual([false, true]);
    await pressLabel('Save meeting point');
    await wait(2 * MOVE_MS);
    expect(saved.mock.calls).toEqual([[expect.objectContaining({ venueLabel: 'Tokyo, Japan', lat: 35.689, lng: 139.691 })]]);
    expect(now()).toEqual(['none', false]);
  });

  it('while it is saved no search opens, and the phone takes touches afterwards', async () => {
    jest.mocked(patchMeetingPoint).mockReturnValue(pending() as never);
    await pressLabel('Save meeting point');
    await pressText('Old Bar');
    await wait(MOVE_MS + 50);
    expect(searching()).toBe(false);
    await act(async () => { answer({ ok: true, data: { id: 'p', venueLabel: 'Old Bar' } }); });
    await wait(2 * MOVE_MS);
    expect(now()).toEqual(['none', false]);
  });
});

it('the place of a pasted booking closes the review and the search together, and the phone still takes touches', async () => {
  const chosen = jest.fn();
  function Page() {
    const [open, setOpen] = React.useState(true);
    return <GlobalPlacePicker visible={open} title="Event location" assistContext="event_location" assistFieldId="event.location"
      onClose={() => setOpen(false)} onSelect={(place: { name: string }) => { chosen(place.name); setOpen(false); }} />;
  }
  await show(<Page />);
  await wait(MOVE_MS + 50);
  await pressId('place-paste');
  await wait(MOVE_MS + 50);
  await act(async () => { fireEvent.changeText(screen.getByTestId('paste-input'), 'Hotel: Sala Hotel'); });
  await pressId('paste-extract');
  await wait(40);
  await pressId('paste-confirm');
  await wait(3 * MOVE_MS);
  expect(chosen.mock.calls).toEqual([['Sala Hotel']]);
  expect(now()).toEqual(['none', false]);
});
