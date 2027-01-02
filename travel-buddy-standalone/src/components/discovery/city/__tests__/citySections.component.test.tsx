/**
 * The sections of the city page: each starts when it comes near the screen, asks for itself, and only it is missing
 * when its read fails.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { Text, View } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { DiscoveryPlace } from '../../../../services/discovery.ts';
import { CityNeighborhoods } from '../CityNeighborhoods.tsx';
import { CityOpenNow } from '../CityOpenNow.tsx';
import { CityToday } from '../CityToday.tsx';
import { CityPeople } from '../CityBuddies.tsx';
import { CityMapPanel, cityMapHref } from '../CityMapPanel.tsx';
import { createScrollTrack, NearScreen } from '../NearScreen.tsx';
import { invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../../../../services/discoveryViewerScope.ts';

const mockPush = jest.fn();
// NOTE: intentionally exhaustive, only the navigation of the sections matters.
jest.mock('expo-router', () => ({ router: { push: (...args: unknown[]) => mockPush(...args) } }));
const mockPlaces = jest.fn(), mockEvents = jest.fn(), mockBuddies = jest.fn();
let mockBuddiesOn: boolean;
// NOTE: intentionally exhaustive, the real modules import Supabase; each case sets the answers.
jest.mock('../../../../services/discovery', () => ({ getDiscoveryPlaces: (...args: unknown[]) => mockPlaces(...args) }));
// NOTE: intentionally exhaustive, as above.
jest.mock('../../../../services/events', () => ({ listEvents: (...args: unknown[]) => mockEvents(...args) }));
// NOTE: intentionally exhaustive, as above.
jest.mock('../../../../services/rentABuddy', () => ({ searchBuddies: (...args: unknown[]) => mockBuddies(...args) }));
// NOTE: intentionally exhaustive, the real hook fetches the flag.
jest.mock('../../../../hooks/useRentABuddyFlag', () => ({ useRentABuddyFlag: () => ({ enabled: mockBuddiesOn, loading: false }) }));
// NOTE: intentional stub, returning to the page is tested with the hook itself.
jest.mock('../../../../hooks/useRefreshOnReturn', () => ({ useReturns: () => 0 }));
// NOTE: intentional stub, the re-check has its own tests.
jest.mock('../../../../hooks/useGivenPlaceRecheck', () => ({ isWithdrawn: () => false, useGivenPlaceRecheck: jest.fn() }));
const mockReported = jest.fn();
// NOTE: the frame that reports an impression, reduced to what it was told.
jest.mock('../../VisibleRecommendation', () => ({ VisibleRecommendation: ({ item, token, children }: { item: string; token?: string; children: React.ReactNode }) => { mockReported(item, token); return children; } }));
// NOTE: a ticket that shows its title and its state.
jest.mock('../../../events/EventTicket', () => {
  const { Pressable, Text: Line } = jest.requireActual('react-native');
  return { EventTicketsWaiting: () => null, EventTicket: ({ title, state, onPress }: { title: string; state: string; onPress: () => void }) => <Pressable onPress={onPress}><Line>{`${title} ${state}`}</Line></Pressable> };
});

const place = (id: string, name: string, more: Partial<DiscoveryPlace> = {}) => ({ id, name, category: 'food', type: 'cafe', tags: [], isOpenNow: null, recommendationId: `token-${id}`, ...more }) as DiscoveryPlace;
const nothingListed = new Set<string>();
beforeEach(() => { jest.clearAllMocks(); mockBuddiesOn = true; });

describe('NearScreen', () => {
  const measured = (View as unknown as { prototype: { measureInWindow: jest.Mock } }).prototype.measureInWindow;
  afterEach(() => { measured.mockReset(); jest.useRealTimers(); });

  it('starts its section when a scroll brings it near, once, and not before', async () => {
    jest.useFakeTimers();
    let at: [top: number, width: number] = [9_000, 343];
    measured.mockImplementation((told: (...box: number[]) => void) => told(0, at[0], at[1], 200));
    const track = createScrollTrack(), started = jest.fn();
    const Section = () => { React.useEffect(started, []); return <Text>the section</Text>; };
    const scrolled = () => act(async () => { track.moved(); await jest.advanceTimersByTimeAsync(200); });
    await render(<NearScreen track={track}><Section /></NearScreen>);
    await scrolled();
    expect(started).not.toHaveBeenCalled();
    at = [300, 0]; // its page is behind another one
    await scrolled();
    expect(started).not.toHaveBeenCalled();
    at = [300, 343];
    await scrolled();
    expect(screen.getByText('the section')).toBeTruthy();
    at = [-9_000, 343];
    await scrolled();
    expect(started).toHaveBeenCalledTimes(1);
  });
});

describe('Likely open now', () => {
  const band = (listed: ReadonlySet<string> = nothingListed, onOpen = jest.fn()) => <CityOpenNow city="Tokyo" refreshKey={0} listed={listed} onOpen={onOpen} />;

  it('asks with the filter of the page and shows only what the server says is open', async () => {
    mockPlaces.mockResolvedValue({ ok: true, data: { places: [place('1', 'Golden Gai', { isOpenNow: true }), place('2', 'Closed Cafe', { isOpenNow: false }), place('3', 'Hours Unknown')], total: 3 } });
    const onOpen = jest.fn();
    await render(band(nothingListed, onOpen));
    await fireEvent.press(await screen.findByText('Golden Gai'));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: '1' }));
    expect(screen.queryByText('Closed Cafe')).toBeNull();
    expect(screen.queryByText('Hours Unknown')).toBeNull();
    expect(mockPlaces.mock.calls[0].slice(0, 3)).toEqual(['Tokyo', 'for_you', expect.objectContaining({ openNow: true })]);
  });

  it('reports a place here only when the list of the page does not', async () => {
    mockPlaces.mockResolvedValue({ ok: true, data: { places: [place('1', 'Golden Gai', { isOpenNow: true }), place('2', 'Meiji Jingu', { isOpenNow: true })], total: 2 } });
    await render(band(new Set(['1'])));
    await screen.findByText('Meiji Jingu');
    expect(mockReported).toHaveBeenCalledWith('1', undefined);
    expect(mockReported).toHaveBeenCalledWith('2', 'token-2');
    expect(mockReported).not.toHaveBeenCalledWith('1', 'token-1');
  });

  it('says that it could not check, and asks again', async () => {
    mockPlaces.mockResolvedValueOnce({ ok: false, error: 'offline' }).mockResolvedValueOnce({ ok: true, data: { places: [place('1', 'Golden Gai', { isOpenNow: true })], total: 1 } });
    await render(band());
    expect(await screen.findByText('We could not check what is open now.')).toBeTruthy();
    await fireEvent.press(screen.getByText('Try again'));
    expect(await screen.findByText('Golden Gai')).toBeTruthy();
  });

  it('takes a refused answer for no answer, and half an answer for half', async () => {
    mockPlaces.mockResolvedValueOnce({ ok: true, data: { places: [], total: 0, refusal: { coverage: 'nothing' } } });
    const refused = await render(band());
    expect(await screen.findByTestId('city-open-now-missing')).toBeTruthy();
    await refused.unmount();
    mockPlaces.mockResolvedValueOnce({ ok: true, data: { places: [], total: 0, refusal: { coverage: 'partial' } } });
    const empty = await render(band());
    expect(await screen.findByText(/^Some places couldn’t be loaded just now, so we cannot say what is open/)).toBeTruthy();
    expect(screen.getByText('Try again')).toBeTruthy();
    await empty.unmount();
    mockPlaces.mockResolvedValueOnce({ ok: true, data: { places: [place('1', 'Golden Gai', { isOpenNow: true })], total: 1, refusal: { coverage: 'partial' } } });
    await render(band());
    expect(await screen.findByText('Golden Gai')).toBeTruthy();
    expect(screen.getByText('Some places couldn’t be loaded just now, so this list may be incomplete.')).toBeTruthy();
  });

  it('says that it is an estimate, and never that a place is open right now', async () => {
    mockPlaces.mockResolvedValue({ ok: true, data: { places: [place('1', 'Golden Gai', { isOpenNow: true })], total: 1 } });
    await render(band());
    expect(await screen.findByText('Likely open now')).toBeTruthy();
    expect(screen.getByText('An estimate from the opening hours each place lists.')).toBeTruthy();
    expect(screen.queryByText(/right now/i)).toBeNull();
  });

  it('does not go on saying that a place is open when a later read fails', async () => {
    mockPlaces.mockResolvedValueOnce({ ok: true, data: { places: [place('1', 'Golden Gai', { isOpenNow: true })], total: 1 } }).mockRejectedValueOnce(new Error('offline'));
    const view = await render(band());
    await screen.findByText('Golden Gai');
    await view.rerender(<CityOpenNow city="Tokyo" refreshKey={1} listed={nothingListed} onOpen={jest.fn()} />);
    expect(await screen.findByTestId('city-open-now-missing')).toBeTruthy();
    expect(mockPlaces).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Golden Gai')).toBeNull();
  });

  it('reads again when somebody was blocked, and drops everything at once for another account', async () => {
    mockPlaces.mockResolvedValueOnce({ ok: true, data: { places: [place('1', 'Golden Gai', { isOpenNow: true })], total: 1 } })
      .mockResolvedValueOnce({ ok: true, data: { places: [place('2', 'Meiji Jingu', { isOpenNow: true })], total: 1 } })
      .mockReturnValueOnce(new Promise(() => {}));
    setDiscoveryViewerFromSession('me');
    await render(band());
    await screen.findByText('Golden Gai');
    await act(async () => { invalidateDiscoveryCaches(); });
    expect(await screen.findByText('Meiji Jingu')).toBeTruthy();
    expect(screen.queryByText('Golden Gai')).toBeNull();
    await act(async () => { setDiscoveryViewerFromSession('somebody else'); });
    expect(screen.queryByText('Meiji Jingu')).toBeNull();
    expect(mockPlaces).toHaveBeenCalledTimes(3);
  });
});

describe('On today', () => {
  const hours = (from: number) => new Date(Date.now() + from * 3_600_000).toISOString();

  it('shows what is on, and opens the event', async () => {
    mockEvents.mockResolvedValue({ ok: true, data: { events: [
      { id: 'e1', title: 'Night market', startsAt: hours(-1), endsAt: hours(2), timezone: 'UTC', state: 'open' },
      { id: 'e2', title: 'Last week', startsAt: hours(-9), endsAt: hours(-8), timezone: 'UTC', state: 'open' },
    ] } });
    await render(<CityToday city="Tokyo" refreshKey={0} />);
    await fireEvent.press(await screen.findByText('Night market started'));
    expect(mockPush).toHaveBeenCalledWith('/event/e1');
    expect(screen.queryByText(/Last week/)).toBeNull();
    expect(mockEvents).toHaveBeenCalledWith(expect.objectContaining({ city: 'Tokyo' }));
  });

  it('takes no room on a day without events, and says so when they did not load', async () => {
    mockEvents.mockResolvedValue({ ok: true, data: { events: [] } });
    const view = await render(<CityToday city="Tokyo" refreshKey={0} />);
    await waitFor(() => expect(view.toJSON()).toBeNull());
    await view.unmount();
    mockEvents.mockResolvedValue({ ok: false, error: 'offline' });
    await render(<CityToday city="Tokyo" refreshKey={0} />);
    expect(await screen.findByTestId('city-today-missing')).toBeTruthy();
  });
});

describe('the Buddies of the city', () => {
  const buddy = (id: string, displayName: string) => ({ id, displayName, languages: [], coverPhotoUrl: null, availableNow: false });

  it('says how many the server counts and leads to all of them in this city', async () => {
    mockBuddies.mockResolvedValue({ ok: true, data: { buddies: [buddy('b1', 'Haruka'), buddy('b2', 'Aiko')], total: 9 } });
    await render(<CityPeople city="Tokyo" signedIn refreshKey={0} />);
    expect(await screen.findByText('9 Buddies in Tokyo')).toBeTruthy();
    await fireEvent.press(screen.getByText('See all Buddies'));
    expect(mockPush).toHaveBeenLastCalledWith({ pathname: '/(rent-a-buddy)/marketplace', params: { city: 'Tokyo' } });
    await fireEvent.press(screen.getByLabelText('Haruka'));
    expect(mockPush).toHaveBeenLastCalledWith('/(rent-a-buddy)/buddy/b1');
    await fireEvent.press(screen.getByText('Find travelers'));
    expect(mockPush).toHaveBeenLastCalledWith('/discover');
  });

  it('says to the server that nobody asked for them, so that it leaves out who does not want to be suggested', async () => {
    mockBuddies.mockResolvedValue({ ok: true, data: { buddies: [buddy('b1', 'Haruka')], total: 1 } });
    await render(<CityPeople city="Tokyo" signedIn refreshKey={0} />);
    expect(await screen.findByText('1 Buddy in Tokyo')).toBeTruthy();
    expect(mockBuddies.mock.calls).toEqual([[{ city: 'Tokyo', perPage: 8, suggested: true }]]);
  });

  it('says that they did not load when the server could not tell, and asks again', async () => {
    mockBuddies.mockResolvedValueOnce({ ok: false, error: 'degraded_unavailable', httpStatus: 503 }).mockResolvedValueOnce({ ok: true, data: { buddies: [buddy('b1', 'Haruka')], total: 1 } });
    await render(<CityPeople city="Tokyo" signedIn={false} refreshKey={0} />);
    expect(await screen.findByText('The Buddies of Tokyo did not load.')).toBeTruthy();
    await fireEvent.press(screen.getByText('Try again'));
    expect(await screen.findByLabelText('Haruka')).toBeTruthy();
    expect(mockBuddies.mock.calls.map(([asked]) => asked.suggested)).toEqual([true, true]);
  });

  it('takes no room when there is nobody to suggest, whatever the marketplace counts', async () => {
    for (const total of [0, 3]) {
      mockBuddies.mockResolvedValueOnce({ ok: true, data: { buddies: [], total } });
      const view = await render(<CityPeople city="Tokyo" signedIn={false} refreshKey={0} />);
      await waitFor(() => expect(view.toJSON()).toBeNull());
      await view.unmount();
    }
  });

  it('asks nothing while Rent a Buddy is switched off, and offers other travelers only to somebody signed in', async () => {
    mockBuddiesOn = false;
    const view = await render(<CityPeople city="Tokyo" signedIn refreshKey={0} />);
    expect(screen.getByText('Find travelers')).toBeTruthy();
    await view.rerender(<CityPeople city="Tokyo" signedIn={false} refreshKey={0} />);
    expect(screen.queryByText('Find travelers')).toBeNull();
    expect(mockBuddies).not.toHaveBeenCalled();
  });
});

it('a neighborhood opens the places loaded for it, reports only those that no list of the page draws, and searches for more', async () => {
  const onOpen = jest.fn();
  const places = [place('1', 'Golden Gai', { neighborhood: 'Shinjuku' }), place('2', 'Shinjuku Gyoen', { neighborhood: 'Shinjuku' }), place('3', 'Senso-ji', { neighborhood: 'Asakusa' })];
  await render(<CityNeighborhoods city="Tokyo" places={places} listed={new Set(['1'])} onOpen={onOpen} />);
  expect(screen.queryByText('Asakusa')).toBeNull(); // one place names no neighborhood
  expect(screen.queryByText('Golden Gai')).toBeNull();
  await fireEvent.press(screen.getByLabelText('Shinjuku, 2 places'));
  await fireEvent.press(screen.getByText('Shinjuku Gyoen'));
  expect(onOpen).toHaveBeenCalledWith(places[1]);
  expect(mockReported.mock.calls).toEqual(expect.arrayContaining([['1', undefined], ['2', 'token-2']]));
  await fireEvent.press(screen.getByText('Search Shinjuku'));
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/search', params: { q: 'Shinjuku Tokyo', type: 'places' } });
});

it('the map panel opens the map page on this city, also while no place has a position', async () => {
  await render(<CityMapPanel city="Da Nang" lat={16.05} lng={108.2} places={[]} />);
  await fireEvent.press(screen.getByTestId('city-map-panel'));
  expect(mockPush).toHaveBeenCalledWith('/map?entry=unknown&title=Da%20Nang&lat=16.05&lng=108.2&zoom=12');
  expect(cityMapHref('Da Nang')).toBe('/map?entry=unknown&title=Da%20Nang');
});

describe('when a part of the places did not load', () => {
  const listNotice = 'Some places couldn’t be loaded just now, so this list may be incomplete.';
  const mapNotice = 'Some places couldn’t be loaded just now, so this map may be incomplete.';
  const places = [place('1', 'Golden Gai', { neighborhood: 'Shinjuku', lat: 35.69, lng: 139.7 }), place('2', 'Shinjuku Gyoen', { neighborhood: 'Shinjuku', lat: 35.68, lng: 139.71 })];
  const areas = (more: Partial<React.ComponentProps<typeof CityNeighborhoods>>) => <CityNeighborhoods city="Tokyo" places={places} listed={nothingListed} onOpen={jest.fn()} {...more} />;

  it('the neighborhoods stay and say that the list may be incomplete', async () => {
    const view = await render(areas({ partial: true }));
    expect(screen.getByLabelText('Shinjuku, 2 places')).toBeTruthy();
    expect(screen.getByText(listNotice)).toBeTruthy();
    await view.rerender(areas({}));
    expect(screen.queryByText(listNotice)).toBeNull();
  });

  it('no neighborhood in half an answer is said, with a way to ask again, and only once nothing is on its way', async () => {
    const onRetry = jest.fn();
    const view = await render(areas({ places: [], partial: true, waiting: true, onRetry }));
    expect(view.toJSON()).toBeNull();
    await view.rerender(areas({ places: [], partial: true, onRetry }));
    expect(screen.getByText('Some places couldn’t be loaded just now, so we cannot list the neighborhoods.')).toBeTruthy();
    await fireEvent.press(screen.getByText('Try again'));
    expect(onRetry).toHaveBeenCalledTimes(1);
    // A city whose places name no part of it takes no room here.
    await view.rerender(areas({ places: [], onRetry }));
    expect(view.toJSON()).toBeNull();
  });

  it('the dots say that some are missing, also to a screen reader, and a panel without dots claims nothing', async () => {
    const view = await render(<CityMapPanel city="Tokyo" places={places} partial />);
    expect(screen.getByText(mapNotice)).toBeTruthy();
    expect(screen.getByTestId('city-map-panel').props.accessibilityLabel).toBe(`See all of Tokyo on the map. ${mapNotice}`);
    await view.rerender(<CityMapPanel city="Tokyo" places={places} />);
    expect(screen.queryByText(mapNotice)).toBeNull();
    expect(screen.getByTestId('city-map-panel').props.accessibilityLabel).toBe('See all of Tokyo on the map');
    await view.rerender(<CityMapPanel city="Tokyo" places={[]} partial />);
    expect(screen.queryByText(mapNotice)).toBeNull();
  });
});
