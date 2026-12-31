/**
 * A trip begins and ends on days. Every page names those days, also west of UTC, where `new Date('2027-03-01')` is still in February,
 * and a trip goes on until its last day is over where the phone is.
 *
 * @jest-environment ./src/jest.timeZoneEnv.js
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

let mockCity = '';
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true }, useLocalSearchParams: () => ({ city: mockCity, token: 'link' }), useFocusEffect: () => undefined,
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../src/services/trips', () => ({ ...jest.requireActual('../../src/services/trips'), listMyTrips: jest.fn(), previewInviteLink: jest.fn() }));
jest.mock('../../src/services/passportStamps', () => ({ ...jest.requireActual('../../src/services/passportStamps'), getMyPassportStamps: jest.fn(async () => ({ ok: true, data: [] })) }));
// NOTE: intentional stub — the hook reads the whole passport; the page needs one memory in the city.
jest.mock('../../src/hooks/usePassport', () => ({
  ...jest.requireActual('../../src/hooks/usePassport'),
  usePassport: () => ({ memories: [{ id: 'm1', userId: 'me', city: 'Cebu', country: null, title: 'A memory', description: null, photoUrl: null, earnedAt: '2024-05-01T00:00:00Z' }], stamps: [], postcards: [], loading: false, sectionLoading: { memories: false, stamps: false, postcards: false } }),
}));
jest.mock('../../src/services/entryRequirements', () => ({ ...jest.requireActual('../../src/services/entryRequirements'), fetchTripEntryRequirements: jest.fn(async () => ({ travelers: [{ self: true, status: 'VISA_FREE' }], disclaimer: null })) }));
jest.mock('../../src/services/countryEssentials', () => ({ ...jest.requireActual('../../src/services/countryEssentials'), getTripEssentials: jest.fn(async () => null) }));
jest.mock('../../src/services/profileTabs', () => ({ ...jest.requireActual('../../src/services/profileTabs'), getProfileTabPage: jest.fn() }));
// NOTE: intentional stubs — a signed-in person without events, whom somebody on each trip can see.
jest.mock('../../src/context/SessionContext', () => ({ ...jest.requireActual('../../src/context/SessionContext'), useSession: () => ({ isAuthed: true, configured: true, userId: 'me' }) }));
jest.mock('../../src/hooks/useNavBarCollapse', () => ({ ...jest.requireActual('../../src/hooks/useNavBarCollapse'), useNavBarScrollHandler: () => jest.fn() }));
jest.mock('../../src/lib/supabase', () => ({ ...jest.requireActual('../../src/lib/supabase'), isSupabaseConfigured: true }));
jest.mock('../../src/services/events', () => ({ ...jest.requireActual('../../src/services/events'), listAllJoinedEvents: jest.fn(async () => ({ ok: true, data: { events: [] } })) }));
jest.mock('../../src/services/circle', () => ({
  ...jest.requireActual('../../src/services/circle'), getCircleSettings: jest.fn(async () => ({ ok: true, data: { globalEnabled: true } })),
  getWhoCanSeeMe: jest.fn(async () => ({ ok: true, data: { members: [{ userId: 'w1', displayName: 'Ana', username: 'ana', avatarUrl: null }] } })),
}));

import { listMyTrips, previewInviteLink } from '../../src/services/trips';
import { TripHero } from '../../src/components/TripPage';
import { PassportTravelInfoSection } from '../../src/components/passport/PassportTravelInfoSection';
import { mockTripDetail } from '../../src/__fixtures__/tripDetail';
import { encodeDestinationKey } from '../../src/utils/destinationGrouping';
import { resolveAvailabilityChip } from '../../src/lib/availabilityChip';
import { resolveStatus } from '../../src/lib/availability';
import { toISODate } from '../../src/lib/dateTime/formatters';
import TravelHistoryScreen from '../profile/travel-history';
import WhoCanSeeMeScreen from '../profile/edit/who-can-see-me';
import DestinationDetailScreen from '../destinations/[city]';
import InviteLinkScreen from '../invite/[token]';
import { getProfileTabPage } from '../../src/services/profileTabs';
import { setDiscoveryViewerFromSession } from '../../src/services/discoveryViewerScope';
import { ProfileActivityTab } from '../../src/components/profile/ProfileActivityTab';
import { MapEntityCard } from '../../src/components/map/MapCarousel';
import { MapEntityPreviewCard } from '../../src/components/map/MapEntityPreviewCard';
import { MapStoreProvider } from '../../src/stores/mapStore';
import { tripEntity } from '../../src/__fixtures__/mapEntities';

const trip = (over: Record<string, unknown>) => ({ id: String(over.title), status: 'planning', destinationCity: 'Cebu', destinationCountry: null, startDate: null, endDate: null, coverUrl: null, ...over });
const trips = (...list: Record<string, unknown>[]) => (listMyTrips as jest.Mock).mockResolvedValue(list.map(trip));
const daysFromNow = (days: number) => { const at = new Date(); at.setDate(at.getDate() + days); return toISODate(at); };

it('the history of trips names their days, and lists a trip once its last day is over', async () => {
  trips(
    { title: 'Cebu', status: 'completed', startDate: '2027-03-01', endDate: '2027-03-05' }, { title: 'Hanoi', status: 'completed', startDate: '2026-12-30', endDate: '2027-01-01' }, { title: 'One way', status: 'completed', startDate: '2027-06-01' },
    { title: 'Until yesterday', endDate: daysFromNow(-1) }, { title: 'Until today', endDate: daysFromNow(0) },
  );
  await render(<TravelHistoryScreen />);
  expect(await screen.findByText('Mar 1, 2027 to Mar 5, 2027')).toBeTruthy();
  expect(screen.getByText('Dec 30, 2026 to Jan 1, 2027')).toBeTruthy();
  expect(screen.getByText('Jun 1, 2027')).toBeTruthy();
  expect(screen.getByText('Until yesterday')).toBeTruthy();
  expect(screen.queryByText('Until today')).toBeNull();
});

it('the page of a destination names the month in which a trip there begins', async () => {
  mockCity = encodeDestinationKey('cebu|');
  trips({ title: 'Cebu', startDate: '2027-03-01', endDate: '2027-03-05' });
  await render(<DestinationDetailScreen />);
  expect(await screen.findByText('Mar 2027 · planning')).toBeTruthy();
});

it('the head of a trip names the year in which it ends', async () => {
  await render(<TripHero trip={{ ...mockTripDetail, startDate: '2026-12-30', endDate: '2027-01-01' }} />);
  // Both days stand on the pass, one at each end, and are read out as one range.
  expect(screen.getByLabelText(/^Dec 30 to Jan 1, 2027/)).toBeTruthy();
  expect(screen.getByText('Dec 30')).toBeTruthy();
  expect(screen.getByText('Jan 1')).toBeTruthy();
  expect(screen.getByText('Fri, 2027')).toBeTruthy(); // in short, because the letters are large here
});

it('an invitation names the days of its trip', async () => {
  setDiscoveryViewerFromSession('me');
  (previewInviteLink as jest.Mock).mockResolvedValue({ data: { tripId: 't1', tripTitle: 'Cebu', startDate: '2027-03-01', endDate: '2027-03-05' } });
  await render(<InviteLinkScreen />);
  // The two days stand on the pass one beside the other, each with its weekday and year, and are read out as one range.
  expect(await screen.findByLabelText('Mar 1, 2027 to Mar 5, 2027')).toBeTruthy();
  expect(screen.getByText('Mar 1')).toBeTruthy();
  expect(screen.getByText('Monday, 2027')).toBeTruthy();
  expect(screen.getByText('Mar 5')).toBeTruthy();
  expect(screen.getByText('Friday, 2027')).toBeTruthy();
});

it('a profile names the days of a trip, and the day a post was written here', async () => {
  (getProfileTabPage as jest.Mock).mockImplementation(async (kind: string) => ({ status: 'ok', nextCursor: null, items: kind === 'trips'
    ? [trip({ title: 'Cebu', startDate: '2027-03-01', endDate: '2027-03-05' }), trip({ title: 'Hanoi', startDate: '2027-06-01' })]
    : [{ id: 'p1', content: 'Sunset', mediaUrls: [], locationCity: null, locationCountry: null, tripId: null, createdAt: new Date(2027, 1, 28, 20).toISOString() }] }));
  await render(<ProfileActivityTab username="ann" />);
  expect(await screen.findByText(/Feb 28, 2027/)).toBeTruthy();
  await fireEvent.press(screen.getByText('Trips'));
  expect(await screen.findByText(/Mar 1, 2027 to Mar 5, 2027/)).toBeTruthy();
  expect(screen.getByText(/Jun 1, 2027/)).toBeTruthy();
});

it.each(['card', 'preview'])('a trip on the map names its days: %s', async (which) => {
  const entity = tripEntity({ startDate: '2027-03-01', endDate: '2027-03-05' });
  await render(<MapStoreProvider>{which === 'card' ? <MapEntityCard entity={entity} index={0} scrollX={{ value: 0 } as never} onPress={jest.fn()} /> : <MapEntityPreviewCard entity={entity} onClose={jest.fn()} />}</MapStoreProvider>);
  expect(screen.getByText(/Mar 1 to Mar 5/)).toBeTruthy();
});

describe('from the first minute of a trip here to the last', () => {
  const RealDate = Date;
  const at = (iso: string) => { jest.useFakeTimers({ now: new RealDate(iso), doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask'] }); };
  afterEach(() => { jest.useRealTimers(); });
  const window = { id: 'w', citySlug: 'cebu', startDate: '2027-03-01', endDate: '2027-03-05' };
  /** The last minute before it, its first, its last, and the first after it, all on the clock of the phone, whatever its zone. */
  const MINUTES: [string, boolean][] = [['2027-02-28T23:59:00', false], ['2027-03-01T00:01:00', true], ['2027-03-05T23:58:00', true], ['2027-03-06T00:01:00', false]];

  it.each(MINUTES)('%s: in the city of the trip is %s', (nowISO, there) => {
    const chip = resolveAvailabilityChip({ openToMeet: true, quickStatus: null, trips: [{ ...window, blocks: [] }], homeCity: null, showHomeCity: false, nowISO });
    expect(chip!.secondary !== undefined).toBe(there);
  });

  it.each(MINUTES)('%s: the trip counts as under way is %s', (nowISO, there) => {
    expect(resolveStatus({ trips: [{ ...window, blocks: [] }], openToMeet: true }, nowISO, 'cebu')).toBe(there ? 'trip_active' : 'open_to_meet');
  });

  it.each([['2027-03-01T20:00:00', true], ['2027-03-03T12:00:00', false]])('%s: what to know before a trip of 1 March is shown is %s', async (now, shown) => {
    at(now);
    await render(<PassportTravelInfoSection trips={[trip({ title: 'Cebu trip', startDate: '2027-03-01', endDate: '2027-03-05' })] as never} />);
    if (shown) expect(await screen.findByText('Cebu trip')).toBeTruthy();
    else expect(screen.queryByText('Cebu trip')).toBeNull();
  });

  it('who can see me: the trip is asked about to the end of its last day', async () => {
    at('2027-03-05T23:58:00');
    trips({ title: 'Until the 5th', endDate: '2027-03-05' }, { title: 'Until the 4th', endDate: '2027-03-04' });
    await render(<WhoCanSeeMeScreen />);
    expect(await screen.findByText('Until the 5th')).toBeTruthy();
    expect(screen.queryByText('Until the 4th')).toBeNull();
  });
});
