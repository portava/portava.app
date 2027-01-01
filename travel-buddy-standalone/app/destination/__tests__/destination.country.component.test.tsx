/**
 * Destination page — country guides from Search.
 *
 * A country result opens /destination/:slug?kind=country&cc=XX. The guide must
 * ask the existing Gems, Events and Pulse owners for THE COUNTRY (countryCode),
 * not for a city named like it, and show what they return. These cases check
 * the actual requests and the actual cards, not only titles.
 */
import React from 'react';
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react-native';

const mockParams = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() },
  useLocalSearchParams: () => mockParams(),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

const mockListGems = jest.fn();
const mockListEvents = jest.fn();
const mockGetPulse = jest.fn();
const mockConfidence = jest.fn();
const mockFsq = jest.fn();
jest.mock('../../../src/services/hiddenGems', () => ({
  ...jest.requireActual('../../../src/services/hiddenGems'),
  listGems: (...a: unknown[]) => mockListGems(...a),
}));
jest.mock('../../../src/services/events', () => ({
  ...jest.requireActual('../../../src/services/events'),
  listEvents: (...a: unknown[]) => mockListEvents(...a),
}));
jest.mock('../../../src/services/pulse', () => ({
  ...jest.requireActual('../../../src/services/pulse'),
  getPulseData: (...a: unknown[]) => mockGetPulse(...a),
}));
jest.mock('../../../src/services/compass', () => ({
  ...jest.requireActual('../../../src/services/compass'),
  fetchCityConfidence: (...a: unknown[]) => mockConfidence(...a),
}));
jest.mock('../../../src/components/trip/TripFsqPlacesSection', () => ({
  ...jest.requireActual('../../../src/components/trip/TripFsqPlacesSection'),
  TripFsqPlacesSection: (p: unknown) => { mockFsq(p); return null; },
}));

import Destination from '../[slug].tsx';

const ICELAND = { slug: 'iceland', kind: 'country', cc: 'IS', country: 'Iceland' };
const gem = (id: string, name: string) => ({ id, name });
const ev = (id: string, title: string) => ({ id, title, startsAt: null, locationName: null, coverUrl: null });

beforeEach(() => {
  jest.clearAllMocks();
  mockParams.mockReturnValue(ICELAND);
  mockListGems.mockResolvedValue([]);
  mockListEvents.mockResolvedValue({ ok: true, data: { events: [] } });
  mockGetPulse.mockResolvedValue({ ok: true, data: { posts: [] } });
  mockConfidence.mockResolvedValue({ ok: false });
});
afterEach(async () => { await act(async () => {}); });

describe('country guide', () => {
  it('asks each owner for the country once, by code, and shows cards from several cities', async () => {
    mockListGems.mockResolvedValue([gem('g1', 'Reykjavik Bathhouse'), gem('g2', 'Akureyri Garden')]);
    mockListEvents.mockResolvedValue({ ok: true, data: { events: [ev('e1', 'Reykjavik Jazz'), ev('e2', 'Akureyri Folk Night')] } });
    mockGetPulse.mockResolvedValue({ ok: true, data: { posts: [{ id: 'p1', mediaUrls: ['https://x.test/1.jpg'] }, { id: 'p2', mediaUrls: ['https://x.test/2.jpg'] }] } });
    await render(<Destination />);

    expect(await screen.findByText('Reykjavik Bathhouse')).toBeTruthy();
    expect(screen.getByText('Akureyri Garden')).toBeTruthy();
    expect(screen.getByText('Reykjavik Jazz')).toBeTruthy();
    expect(screen.getByText('Akureyri Folk Night')).toBeTruthy();
    expect(screen.getAllByLabelText('Traveler post')).toHaveLength(2);

    expect(mockListGems.mock.calls).toEqual([[{ countryCode: 'IS', limit: 10 }]]);
    expect(mockListEvents.mock.calls).toEqual([[{ countryCode: 'IS', limit: 10 }]]);
    expect(mockGetPulse.mock.calls).toEqual([[{ scope: 'destination', countryCode: 'IS', limit: 12 }]]);
    for (const call of [...mockListGems.mock.calls, ...mockListEvents.mock.calls, ...mockGetPulse.mock.calls]) {
      expect(JSON.stringify(call)).not.toMatch(/"city"/);
    }
  });

  it('keeps city confidence and Foursquare city lookups off a country page', async () => {
    await render(<Destination />);
    await waitFor(() => expect(mockListGems).toHaveBeenCalledTimes(1));
    expect(mockConfidence).not.toHaveBeenCalled();
    expect(mockFsq).not.toHaveBeenCalled();
    expect(screen.getByText('Traveler guide to Iceland')).toBeTruthy();
  });

  it.each([['Iceland', 'IS'], ['Singapore', 'SG'], ['Philippines', 'PH']])('%s: the request carries %s, never the name as a city', async (name, code) => {
    mockParams.mockReturnValue({ slug: name.toLowerCase(), kind: 'country', cc: code, country: name });
    await render(<Destination />);
    await waitFor(() => expect(mockGetPulse).toHaveBeenCalledTimes(1));
    expect(mockListGems).toHaveBeenCalledWith({ countryCode: code, limit: 10 });
    expect(mockListEvents).toHaveBeenCalledWith({ countryCode: code, limit: 10 });
    expect(mockGetPulse).toHaveBeenCalledWith({ scope: 'destination', countryCode: code, limit: 12 });
  });

  it('a country with no authoritative code asks for nothing and says it is not guessing', async () => {
    mockParams.mockReturnValue({ slug: 'narnia', kind: 'country', country: 'Narnia' });
    await render(<Destination />);
    expect(await screen.findByText(/isn't matched to a country yet/)).toBeTruthy();
    expect(mockListGems).not.toHaveBeenCalled();
    expect(mockListEvents).not.toHaveBeenCalled();
    expect(mockGetPulse).not.toHaveBeenCalled();
    expect(screen.queryByText(/Quiet in/)).toBeNull();
  });

  it('a failed section keeps its own retry and never claims "no activity"; the others still render', async () => {
    mockListGems.mockResolvedValue([gem('g1', 'Reykjavik Bathhouse')]);
    mockListEvents.mockResolvedValueOnce({ ok: false, message: 'boom' });
    await render(<Destination />);
    expect(await screen.findByText('Reykjavik Bathhouse')).toBeTruthy();
    expect(await screen.findByText(/Couldn't load/)).toBeTruthy();
    expect(screen.queryByText(/Quiet in/)).toBeNull();
    mockListEvents.mockResolvedValueOnce({ ok: true, data: { events: [ev('e1', 'Reykjavik Jazz')] } });
    await act(async () => { fireEvent.press(screen.getByRole('button', { name: /Try again/ })); });
    expect(await screen.findByText('Reykjavik Jazz')).toBeTruthy();
    expect(mockListEvents).toHaveBeenCalledTimes(2);
    expect(mockListEvents).toHaveBeenLastCalledWith({ countryCode: 'IS', limit: 10 });
    expect(mockListGems).toHaveBeenCalledTimes(1);
  });

  it('no matches anywhere: an honest empty state naming the country', async () => {
    await render(<Destination />);
    expect(await screen.findByText('Quiet in Iceland, for now')).toBeTruthy();
  });

  it('posts without a picture leave no heading over nothing, and the page says that it is quiet without denying them', async () => {
    mockGetPulse.mockResolvedValue({ ok: true, data: { posts: [{ id: 'p1', mediaUrls: [] }, { id: 'p2', media: [{ url: null }] }] } });
    await render(<Destination />);
    expect(await screen.findByText('Quiet in Iceland, for now')).toBeTruthy();
    expect(screen.queryByText('From Travelers')).toBeNull();
    expect(screen.queryByText(/traveler posts here yet/)).toBeNull();
    expect(screen.getByText('No gems, events, or photos from travelers here yet.')).toBeTruthy();
  });

  it('keeps a written post with a broken photo and does not call its country empty', async () => {
    mockGetPulse.mockResolvedValue({ ok: true, data: { posts: [{ id: 'p1', media: [{ url: null }], content: 'A night at the harbor' }] } });
    await render(<Destination />);
    expect(await screen.findByText('A night at the harbor')).toBeTruthy();
    expect(screen.getByText('From Travelers')).toBeTruthy();
    expect(screen.queryByLabelText('Traveler post')).toBeNull();
    expect(screen.queryByText(/Quiet in/)).toBeNull();
  });

  it('of posts with and without a picture only the pictures are shown, under the heading', async () => {
    mockGetPulse.mockResolvedValue({ ok: true, data: { posts: [{ id: 'p1', mediaUrls: [] }, { id: 'p2', mediaUrls: ['https://x.test/2.jpg'] }] } });
    await render(<Destination />);
    expect(await screen.findByText('From Travelers')).toBeTruthy();
    expect(screen.getAllByLabelText('Traveler post')).toHaveLength(1);
    expect(screen.queryByText(/Quiet in/)).toBeNull();
  });

  it('a late answer for the previous guide never lands on the next one', async () => {
    let lateIceland!: () => void;
    mockListGems.mockReturnValueOnce(new Promise((res) => { lateIceland = () => res([gem('g1', 'Reykjavik Bathhouse')]); }));
    const view = await render(<Destination />);
    mockParams.mockReturnValue({ slug: 'japan', kind: 'country', cc: 'JP', country: 'Japan' });
    mockListGems.mockResolvedValue([gem('g9', 'Kyoto Teahouse')]);
    await act(async () => { view.rerender(<Destination />); });
    expect(await screen.findByText('Kyoto Teahouse')).toBeTruthy();
    await act(async () => lateIceland());
    expect(screen.queryByText('Reykjavik Bathhouse')).toBeNull();
    expect(screen.getByText('Kyoto Teahouse')).toBeTruthy();
  });
});

describe('city guide is unchanged', () => {
  it('asks by city name; posts are now scoped to the city; confidence and Foursquare still run', async () => {
    mockParams.mockReturnValue({ slug: 'lisbon', country: 'Portugal' });
    mockListGems.mockResolvedValue([gem('g1', 'Alfama Viewpoint')]);
    await render(<Destination />);
    expect(await screen.findByText('Alfama Viewpoint')).toBeTruthy();
    expect(mockListGems.mock.calls).toEqual([[{ city: 'Lisbon', limit: 10 }]]);
    expect(mockListEvents.mock.calls).toEqual([[{ city: 'Lisbon', limit: 10 }]]);
    expect(mockGetPulse.mock.calls).toEqual([[{ scope: 'destination', city: 'Lisbon', limit: 12 }]]);
    expect(mockConfidence).toHaveBeenCalled();
    expect(mockFsq).toHaveBeenCalledWith({ cityKey: expect.any(String) });
  });

  it('a synthetic Singapore CITY and the Singapore COUNTRY ask for different things', async () => {
    mockParams.mockReturnValue({ slug: 'singapore', country: 'Singapore' });
    await render(<Destination />);
    await waitFor(() => expect(mockGetPulse).toHaveBeenCalledTimes(1));
    expect(mockListGems).toHaveBeenCalledWith({ city: 'Singapore', limit: 10 });
    expect(mockListGems).not.toHaveBeenCalledWith(expect.objectContaining({ countryCode: expect.anything() }));
  });

  it.each([
    [{ slug: 'iceland', cc: 'IS' }],
    [{ slug: 'iceland', kind: 'Country', cc: 'IS' }],
    [{ slug: 'iceland', kind: ['country', 'country'], cc: 'IS' }],
  ])('legacy / malformed kind %j is never promoted to a country page', async (p) => {
    mockParams.mockReturnValue(p);
    await render(<Destination />);
    await waitFor(() => expect(mockListGems).toHaveBeenCalledTimes(1));
    expect(mockListGems).toHaveBeenCalledWith({ city: 'Iceland', limit: 10 });
  });
});
