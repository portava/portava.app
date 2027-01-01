/**
 * "Hide this category" and "Mute #topic" in the smaller sections: gems and picks of travellers in For You and the sheet of
 * its map, posts of events, Compass Home, the Live Pulse rail, events, gems, City Pulse and the daily brief.
 * Everywhere: the row is there, the choice is sent, the card is gone, undo brings it back.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Text } from 'react-native';
import { _resetHiddenChoices } from '../../../services/hiddenChoices.ts';
import { HiddenChoiceToast } from '../HiddenChoiceToast.tsx';
import { patchCompassPreferences, fetchCompassHome } from '../../../services/compass.ts';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { getCommunityPlaces, getDiscoveryFeed } from '../../../services/discovery.ts';
import { listEvents } from '../../../services/events.ts';
import { listGems } from '../../../services/hiddenGems.ts';
import { getLivePulseItems } from '../../../services/livePulse.ts';
import { ForYouTab } from '../../discovery/ForYouTab.tsx';
import { DiscoveryEventPostsRail } from '../../discovery/DiscoveryEventPostsRail.tsx';
import { CompassHome } from '../CompassHome.tsx';
import { LivePulseRail } from '../../LivePulseRail.tsx';
import { useLivePulse } from '../../../hooks/useLivePulse.ts';
import { FitsCard } from '../../PulseFits.tsx';
import { mapApiEvent } from '../../../hooks/cityPulseUtils.ts';
import { TelegraphFeedbackMenu } from '../../TelegraphFeedbackMenu.tsx';
import EventsListScreen from '../../../../app/events/list.tsx';
import EventsTab from '../../../../app/(tabs)/events.tsx';
import GemsScreen from '../../../../app/gems/index.tsx';
import { codeWords } from '../../../lib/codeWords.ts';
import { gemPriceWords } from '../../../lib/gemWords.ts';
import { gemConfidenceIndicator, gemStateLabel } from '../../../lib/gems/gemStateDisplay.ts';

jest.mock('../../../services/compass.ts', () => ({
  ...jest.requireActual('../../../services/compass.ts'), patchCompassPreferences: jest.fn(), fetchCompassHome: jest.fn(), postCompassFrontloadEvent: async () => undefined,
}));
jest.mock('../../../services/messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../../../services/messagingOwnerRequest.ts'), captureMessagingOwnerRequest: () => ({ ownerId: 'me', sessionId: 's', isCurrent: () => true, invalidate() {} }),
}));
jest.mock('../../../context/SessionContext.tsx', () => ({ ...jest.requireActual('../../../context/SessionContext.tsx'), useSession: () => ({ userId: 'me', isAuthed: true, configured: true }) }));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('../../../context/LocationContext.tsx', () => ({ ...jest.requireActual('../../../context/LocationContext.tsx'), useLocationContext: () => ({ locationState: { coords: null, permissionStatus: 'denied' }, openCityPicker() {} }) }));
jest.mock('../../../context/locationContextValue.ts', () => ({ ...jest.requireActual('../../../context/locationContextValue.ts'), useResolvedLocation: () => ({ coords: null, place: {} }) }));
jest.mock('../../../hooks/useNavBarCollapse.ts', () => ({ ...jest.requireActual('../../../hooks/useNavBarCollapse.ts'), useNavBarScrollHandler: () => undefined, NavBarFiller: () => null }));
// NOTE: navigation is not under test; a focused screen reads once.
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn() }, useRouter: () => ({ push: jest.fn(), back: jest.fn() }), useLocalSearchParams: () => ({}), useIsFocused: () => true,
  useFocusEffect: (run: () => void) => require('react').useEffect(run, [run]),
}));
jest.mock('../../../services/discovery.ts', () => ({
  ...jest.requireActual('../../../services/discovery.ts'), getCommunityPlaces: jest.fn(), getDiscoveryFeed: jest.fn(),
  getDiscoveryPlaces: async () => ({ ok: true, data: { places: [], total: 0, destination: 'Rome', cached: false } }), getCachedDiscoveryPlaces: () => null, getSavedPlaceIds: async () => ({ ok: true, ids: [] }),
}));
jest.mock('../../../services/events.ts', () => ({
  ...jest.requireActual('../../../services/events.ts'), listEvents: jest.fn(), listMyEvents: async () => ({ ok: true, data: { events: [] } }), listFollowingEvents: async () => ({ ok: true, data: { events: [] } }),
  listCircleEvents: async () => ({ ok: true, data: { events: [] } }), getSavedEvents: async () => ({ ok: true, data: { events: [] } }), readEventBookmarks: async (ids: string[]) => new Map(ids.map((id) => [id, false])),
  getMyDrafts: async () => ({ ok: true, data: { drafts: [] } }), getMyEventInvites: async () => ({ ok: true, data: { invites: [] } }),
}));
jest.mock('../../../services/hiddenGems.ts', () => ({ ...jest.requireActual('../../../services/hiddenGems.ts'), listGems: jest.fn() }));
jest.mock('../../../services/livePulse.ts', () => ({ ...jest.requireActual('../../../services/livePulse.ts'), getLivePulseItems: jest.fn() }));
// NOTE: intentional stubs. These open their own transports and show no card of this test.
jest.mock('../../../hooks/compass/useCompassFeed.ts', () => ({ useCompassFeed: () => ({ items: [], loading: false, refreshIfStale() {}, refresh() {} }) }));
// NOTE: intentional stub, as said above.
jest.mock('../CompassTravelerRow.tsx', () => ({ CompassTravelerRow: () => null }));
// NOTE: intentional stub, as said above.
jest.mock('../CompassPicksSection.tsx', () => ({ CompassPicksSection: () => null }));
// NOTE: intentional stub, as said above.
jest.mock('../CompassOnboardingCard.tsx', () => ({ CompassOnboardingCard: () => null }));
// NOTE: intentional stub, as said above.
jest.mock('../../../features/roam/CompassRoamOutings.tsx', () => ({ CompassRoamOutings: () => null }));
// NOTE: the native map hands back the pin it was given.
jest.mock('../../discovery/DiscoveryMapView', () => ({
  DiscoveryMapView: ({ places, onSelectPlace }: any) => { const { Text: T } = require('react-native'); return places.map((one: any) => <T key={one.id} onPress={() => onSelectPlace(one)}>{`pin ${one.name}`}</T>); },
}));

const save = patchCompassPreferences as jest.Mock;
beforeEach(() => { setDiscoveryViewerFromSession('me'); _resetHiddenChoices(); save.mockReset().mockResolvedValue({ ok: true }); });

const show = (screenOf: React.ReactElement) => render(<>{screenOf}<HiddenChoiceToast /></>);
const names = (name: string) => screen.queryAllByText(name).length;
/** The row of that card, what was sent, the card gone, and undo. */
async function proves(title: string, row: string, sent: object, stays?: string) {
  await waitFor(() => expect(names(title)).toBeGreaterThan(0));
  await fireEvent.press(screen.getAllByRole('button', { name: `Hide or mute from ${title}` })[0]!);
  await fireEvent.press(screen.getByText(row));
  await waitFor(() => expect(names(title)).toBe(0));
  expect(save.mock.calls.at(-1)![0].list_changes).toEqual(sent);
  if (stays) expect(names(stays)).toBeGreaterThan(0);
  await fireEvent.press(screen.getByRole('button', { name: /undo/i }));
  await waitFor(() => expect(names(title)).toBeGreaterThan(0));
}
const HIDE = (category: string) => ({ hidden_categories: { add: [category] } });
const soon = new Date(Date.now() + 3_600_000).toISOString();

const community = (id: string, name: string, more: object) => ({ id, name, category: 'food', placeType: 'hidden_gem', tag: null, neighborhood: null, city: 'Rome', lat: 1, lng: 1, submittedBy: null, savedCount: 0, createdAt: soon, verified: false, ...more });
const forYou = (more = {}) => <ForYouTab destination="Rome" onAddToPlan={jest.fn()} {...more} />;

describe('For You', () => {
  beforeEach(() => {
    (getDiscoveryFeed as jest.Mock).mockResolvedValue({ ok: false, error: 'not under test' });
    (getCommunityPlaces as jest.Mock).mockResolvedValue({ ok: true, cacheable: false, data: { items: [
      community('g1', 'Neon stairs', { category: 'nightlife' }), community('g2', 'Old well', {}), community('g3', 'No kind', { category: null }),
      community('p1', 'Ramen bar', { placeType: 'traveler_pick', tag: 'Ramen' }), community('p2', 'Park bench', { placeType: 'traveler_pick', category: 'activities' }),
    ] } });
  });
  it('a gem of a traveller', async () => {
    await show(forYou());
    // On a gem's poster the choice stands behind "More".
    await fireEvent.press(await screen.findByRole('button', { name: 'More for No kind' }));
    await fireEvent.press(screen.getByRole('button', { name: 'More for Neon stairs' }));
    await proves('Neon stairs', 'Hide this category (nightlife)', HIDE('nightlife'), 'Old well');
    expect(screen.queryByRole('button', { name: 'Hide or mute from No kind' })).toBeNull();
  });
  it('a pick of a traveller: its own category, not "for you"', async () => {
    await show(forYou());
    await proves('Ramen bar', 'Mute #ramen', { muted_hashtags: { add: ['ramen'] } }, 'Park bench');
  });
  it('the sheet of a pin on its map closes, and the pin is gone', async () => {
    await show(forYou({ viewMode: 'map' }));
    await fireEvent.press(await screen.findByText('pin Park bench'));
    await fireEvent.press(screen.getByRole('button', { name: 'Hide or mute from Park bench' }));
    await fireEvent.press(screen.getByText('Hide this category (activities)'));
    await waitFor(() => expect(screen.queryByText('pin Park bench')).toBeNull());
    expect(screen.queryByRole('button', { name: 'Close place details' })).toBeNull();
    expect(screen.getByText('pin Old well')).toBeTruthy();
  });
  it('a post of an event: its topics', async () => {
    const post = (id: string, content: string, hashtags: string[]) => ({ id, authorId: 'a', content, mediaUrls: [], venueName: null, locationCity: null, publicLat: null, publicLng: null, createdAt: soon, likeCount: 0, commentCount: 0, linkedEventId: null, linkedEventTitle: null, venueLabel: null, sourceKind: 'event_link', feedback: { category: null, hashtags } });
    (getDiscoveryFeed as jest.Mock).mockResolvedValue({ ok: true, data: { posts: [post('a', 'So loud', ['techno']), post('b', 'So calm', [])] } });
    await render(<DiscoveryEventPostsRail destination="Rome" />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Mute a topic of this post' }));
    await fireEvent.press(screen.getByText('Mute #techno'));
    await waitFor(() => expect(screen.queryByText('So loud')).toBeNull());
    expect(screen.getByText('So calm')).toBeTruthy();
  });
});

it('Compass Home: the best next move, an event that starts soon, and no headline that still counts it', async () => {
  const event = (id: string, title: string, category: string) => ({ id, title, city: 'Rome', country: 'IT', startsAt: soon, category });
  (fetchCompassHome as jest.Mock).mockResolvedValue({ ok: true, data: {
    compassEnabled: true, fallback: false, city: null, bestNextMove: { id: 'm', type: 'event', title: 'Rooftop set', category: 'music', city: 'Rome', data: null, explanationKey: null },
    startingSoon: [event('a', 'Run club', 'sports')], tonightVibe: { headline: '2 events on tonight', events: [event('b', 'Vinyl night', 'music'), event('c', 'Night swim', 'sports')] },
  } });
  await show(<CompassHome onAsk={jest.fn()} />);
  await proves('Rooftop set', 'Hide this category (music)', HIDE('music'), 'Run club');
  await fireEvent.press(screen.getByRole('button', { name: 'Hide or mute from Vinyl night' }));
  await fireEvent.press(screen.getByText('Hide this category (music)'));
  await waitFor(() => expect(names('Vinyl night')).toBe(0));
  expect(names('Night swim')).toBe(1);
  expect(names('2 events on tonight')).toBe(0);
});

it('the Live Pulse rail: a suggested gem has it, their own event has not', async () => {
  const card = (type: string, id: string, title: string, feedback?: object) => ({ id: `${type}:${id}`, item_type: type, item_id: id, status_label: 'My Plan', title, subtitle: null, city: null, starts_at: null, ends_at: null, people_count: null, user_relationship: 'joined', primary_action: null, secondary_action: null, reason_labels: [], expires_at: null, is_joinable: false, ...(feedback ? { feedback } : {}) });
  (getLivePulseItems as jest.Mock).mockResolvedValue({ ok: true, sessionId: null, items: [card('hidden_gem', 'g', 'Stairs', { category: 'viewpoint', hashtags: ['quiet'] }), card('event', 'e', 'My dinner')] });
  const Rail = () => <LivePulseRail pulse={useLivePulse()} />;
  await show(<Rail />);
  await proves('Stairs', 'Mute #quiet', { muted_hashtags: { add: ['quiet'] } }, 'My dinner');
  expect(screen.queryByRole('button', { name: 'Hide or mute from My dinner' })).toBeNull();
});

const listed = (id: string, title: string, category: string, more = {}) => ({ id, title, category, hostId: 'h', state: 'open', startsAt: soon, endsAt: null, visibility: 'public', goingCount: 1, waitlistCount: 0, myRsvp: null, priceType: 'free', ...more });

it('the list of events: one that they answered stays', async () => {
  (listEvents as jest.Mock).mockResolvedValue({ ok: true, data: { events: [listed('a', 'Pub quiz', 'Nightlife'), listed('b', 'My party', 'Nightlife', { myRsvp: 'going' }), listed('c', 'Museum', 'Arts')] } });
  await show(<EventsListScreen />);
  await proves('Pub quiz', 'Hide this category (nightlife)', HIDE('nightlife'), 'My party');
});

it('the events tab', async () => {
  (listEvents as jest.Mock).mockImplementation(async (params: { category?: string }) => ({ ok: true, data: { events: params.category ? [] : [listed('a', 'Pub quiz', 'Nightlife'), listed('c', 'Museum', 'Arts')] } }));
  await show(<EventsTab />);
  await proves('Pub quiz', 'Hide this category (nightlife)', HIDE('nightlife'), 'Museum');
});

it('the page of gems', async () => {
  const gem = (id: string, name: string, category: string) => ({ id, name, category, city: 'Rome', country: 'IT', neighborhood: null, description: '', lat: 1, lng: 1, coordsPrecision: 'exact', vibeTags: [], sensitivityLevel: 'public', verificationLevel: 'community', status: 'active', submittedBy: 'x', imageUrl: null, saveCount: 0, visitCount: 0 });
  (listGems as jest.Mock).mockResolvedValue([gem('a', 'Neon', 'nightlife'), gem('b', 'Well', 'viewpoint')]);
  await show(<GemsScreen />);
  await proves('Neon', 'Hide this category (nightlife)', HIDE('nightlife'), 'Well');
});

it('a card on the page of gems says the words it shows, not the codes behind them', async () => {
  (listGems as jest.Mock).mockResolvedValue([{ id: 'a', name: 'Neon', category: 'local_secret', city: 'Rome', country: 'IT', neighborhood: 'Monti', description: 'Up the stairs', lat: 1, lng: 1, coordsPrecision: 'exact', vibeTags: ['quiet'],
    sensitivityLevel: 'public', verificationLevel: 'community', status: 'active', submittedBy: 'x', imageUrl: null, saveCount: 7, visitCount: 0, priceRange: 'very_cheap', gemState: 'overcrowding_risk', gemConfidence: { score: 0.9, band: 'verified_current' } }]);
  await show(<GemsScreen />);
  const card = await screen.findByRole('button', { name: /^Neon/ });
  const spoken: string = card.props.accessibilityLabel;
  expect(spoken).not.toContain('_');
  for (const text of ['Up the stairs', 'Monti, Rome', '#quiet', '7 saved', codeWords('local_secret'), gemPriceWords('very_cheap'), gemStateLabel('overcrowding_risk')!, gemConfidenceIndicator({ score: 0.9, band: 'verified_current' })!.label]) expect(spoken).toContain(text);
});

it('a card of City Pulse: the category of the event, not the one it is drawn with', async () => {
  const card = mapApiEvent({ id: 'e', title: 'Picnic', startsAt: soon, category: null, tags: ['outdoors'] }, 'Rome', 'rome');
  await show(<FitsCard ev={card} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Hide or mute from Picnic' }));
  expect(screen.getByText('Mute #outdoors')).toBeTruthy();
  expect(screen.queryByText(/^Hide this category/)).toBeNull();
});

it('a suggestion of the daily brief', async () => {
  await render(<><Text>brief</Text><TelegraphFeedbackMenu recommendationId="r" category="nightlife" hideable={{ category: 'nightlife' }} /></>);
  await fireEvent.press(screen.getByRole('button', { name: 'Feedback options' }));
  await act(async () => { fireEvent.press(screen.getByText('Hide this category (nightlife)')); });
  expect(save.mock.calls.at(-1)![0].list_changes).toEqual(HIDE('nightlife'));
});
