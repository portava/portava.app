/**
 * Forms that close themselves once the server has answered. A date, a place or a photo asked for in between would be
 * a sheet over a form that is about to leave, and on an iPhone that leaves an empty sheet above everything: no touch
 * gets through any more. So what opens such a sheet rests while the form is being sent.
 *
 * The forms are the real ones. Played are the server's answers and the phone itself (iphoneSheets.tsx).
 */
import React from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { MOVE_MS, phone, wait } from './iphoneSheets.tsx';
import { LayoverModeSheet } from '../layover/LayoverModeSheet.tsx';
import { CreateMemoryModal, MemoriesTab } from '../MemoriesTab.tsx';
import { SubmitPlaceSheet } from '../discovery/SubmitPlaceSheet.tsx';
import { GeofenceSettingsSheet } from '../itinerary/GeofenceSettingsSheet.tsx';

// NOTE: intentional stub — sheets as an iPhone shows them.
jest.mock('react-native/Libraries/Modal/Modal', () => ({ __esModule: true, default: require('./iphoneSheets.tsx').IphoneModal }));

const mockAnswer: { arrives: (value: unknown) => void } = { arrives: () => {} };
const mockPending = () => new Promise(resolve => { mockAnswer.arrives = resolve; });
const mockAirport = { id: 'tpe', iataCode: 'TPE', name: 'Taoyuan International', city: 'Taoyuan', country: 'Taiwan', countryCode: 'TW', timezone: 'Asia/Taipei', lat: 25, lng: 121, domesticBufferMin: 60, internationalBufferMin: 120, verified: true };
jest.mock('../../services/layover.ts', () => ({
  ...jest.requireActual('../../services/layover.ts'), createLayoverSession: () => mockPending(),
  searchAirports: async () => ({ ok: true, airports: [mockAirport], featureEnabled: true, degraded: false }),
}));
jest.mock('../../services/passportStamps.ts', () => ({ ...jest.requireActual('../../services/passportStamps.ts'), createPassportMemory: () => mockPending(), updatePassportMemory: () => mockPending() }));
jest.mock('../../services/discovery.ts', () => ({ ...jest.requireActual('../../services/discovery.ts'), submitCommunityPlace: () => mockPending() }));
jest.mock('../../services/geofence.ts', () => ({ ...jest.requireActual('../../services/geofence.ts'), setGeofence: () => mockPending() }));

const pressText = (words: string | RegExp, which = -1) => act(async () => { fireEvent.press(screen.getAllByText(words).at(which)!); });
const pressId = (id: string) => act(async () => { fireEvent.press(screen.getByTestId(id)); });
const pressLabel = (label: string) => act(async () => { fireEvent.press(screen.getByLabelText(label)); });
const type = (hint: string | RegExp, words: string) => act(async () => { fireEvent.changeText(screen.getByPlaceholderText(hint), words); });
const closed = jest.fn();
function Page({ of }: { of: (open: boolean, close: () => void) => React.ReactElement | null }) {
  const [open, setOpen] = React.useState(true);
  return of(open, () => { closed(); setOpen(false); });
}
const show = async (of: (open: boolean, close: () => void) => React.ReactElement | null) => {
  await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 44, bottom: 34, left: 0, right: 0 } }}><Page of={of} /></SafeAreaProvider>);
  await wait(MOVE_MS + 50);
};
const memory = { id: 'm', title: 'Sunset', description: null, city: null, country: null, category: 'city', visibility: 'private', photoUrl: null, mediaType: null, createdAt: '2026-06-01T10:00:00.000Z', occurredAt: null } as never;
const area = { locationName: 'Bar', city: 'Paris', neighborhood: null, venueName: null, publicPreviewLevel: 'neighborhood', checkInRadiusM: 150, hostEnabled: true } as never;

beforeEach(() => {
  jest.useFakeTimers();
  phone.reset();
  closed.mockReset();
  globalThis.fetch = jest.fn(async () => { throw new Error('offline'); }) as never;
});
afterEach(async () => {
  await cleanup();
  await jest.runOnlyPendingTimersAsync();
  jest.useRealTimers();
});

// Right after it was asked for, and once it has long been open.
describe.each([200, 1500])('the answer arrives %i ms after another sheet was asked for', delay => {
  /** The form leaves with the answer, and the page takes touches again. */
  const answered = async (value: unknown) => {
    await wait(delay);
    await act(async () => { mockAnswer.arrives(value); });
    await wait(6 * MOVE_MS);
    expect([phone.page.up?.state ?? 'none', phone.frozen]).toEqual(['none', false]);
  };

  it.each([['a date', /Jun 10/], ['a time', /8:00 AM/]])('a layover is made: %s', async (_what, opener) => {
    jest.setSystemTime(new Date('2026-06-10T06:00:00'));
    await show((open, close) => <LayoverModeSheet visible={open} onClose={close} />);
    await type(/Airport, city or IATA code/, 'TPE');
    await wait(600);
    await pressText('Taoyuan International');
    await pressText('Date', 0); await wait(MOVE_MS + 50);
    await pressText('Today'); await pressText('Confirm'); await wait(MOVE_MS + 50);
    for (const time of ['Morning', 'Late Night']) { await pressText('Time', 0); await wait(MOVE_MS + 50); await pressText(time); await wait(MOVE_MS + 50); }
    await pressText('Start layover');
    await pressText(opener, 0);
    await answered({ ok: true, session: { id: 'layover' }, safeReturnSuggested: false, safeReturnReasons: [] });
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('a memory is written: its place', async () => {
    await show((open, close) => <CreateMemoryModal visible={open} onClose={close} onCreated={() => {}} />);
    await type('A memorable moment…', 'Sunset');
    await pressLabel('Save Memory');
    await pressId('memory-create-pick-place');
    await answered({ ok: true, data: memory });
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('a memory is changed: its place', async () => {
    await show(() => <MemoriesTab memories={[memory]} loading={false} onReload={() => {}} trips={[]} />);
    await pressLabel('Edit memory, Sunset');
    await wait(MOVE_MS + 50);
    await type('City', 'Cebu');
    await pressLabel('Save');
    await pressId('memory-edit-pick-place');
    await answered({ ok: true, data: memory });
  });

  it.each([['Pick on map', pressText], ['Add photo', pressLabel]] as const)('a place is suggested: %s', async (opener, press) => {
    await show((open, close) => <SubmitPlaceSheet visible={open} city="Paris" onClose={close} onSubmitted={close /* as the Discovery page does */} />);
    await type('e.g. Secret rooftop bar', 'Blue Door');
    await pressText('Set exact location (optional)');
    await pressLabel('Submit Place');
    await press(opener);
    await answered({ ok: true, geocoded: false });
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it.each(['Pick on map', 'Search for a place'])('the check-in area of a trip is saved: %s', async opener => {
    await show((open, close) => (open ? <GeofenceSettingsSheet tripId="trip" isOwner featureEnabled existing={area} onClose={close} onSaved={() => {}} /> : null));
    if (opener === 'Pick on map') await pressText('Change'); // of the stored place
    await pressText('Save');
    await pressText(opener);
    await answered({ ok: true });
    expect(closed).toHaveBeenCalledTimes(1);
  });
});
