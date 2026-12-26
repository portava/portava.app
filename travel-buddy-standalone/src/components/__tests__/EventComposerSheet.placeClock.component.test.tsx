/**
 * EventComposerSheet: an event happens on the clock of its place.
 *
 * THE DEFECT. The sheet cut the hour out of the stored UTC text and stored a typed one the same way, so an evening in
 * Tokyo stood there as a morning, and 7 PM typed here was read as another hour on every other page. A newly picked
 * place changed the name only: the pin of the old one stayed.
 *
 * @jest-environment ./src/jest.timeZoneEnv.js
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { EventComposerSheet } from '../EventComposerSheet.tsx';
import { createEvent, updateEvent, type EventSummary } from '../../services/events.ts';

// NOTE: intentionally exhaustive — expo-image-picker requires native modules unavailable in jest-expo.
jest.mock('expo-image-picker', () => ({ MediaTypeOptions: { Images: 'Images', Videos: 'Videos', All: 'All' } }));
// NOTE: intentionally exhaustive — uploadMedia calls the API server and Supabase auth stack.
jest.mock('../../services/media.ts', () => ({ uploadMedia: jest.fn() }));
// NOTE: intentionally exhaustive — createEvent/updateEvent hit the API server.
jest.mock('../../services/events.ts', () => ({ createEvent: jest.fn(), updateEvent: jest.fn() }));
// NOTE: intentionally exhaustive — useFeatureFlags imports the Supabase client and async-storage.
jest.mock('../../context/FeatureFlagsContext.tsx', () => ({ useFeatureFlags: () => ({ isEnabled: () => false }) }));
// NOTE: intentionally exhaustive — MediaSourceSheet launches a native picker.
jest.mock('../ui/MediaSourceSheet.tsx', () => ({ MediaSourceSheet: () => null }));
// NOTE: intentionally exhaustive — the picker imports generation/fetch code that is not under test.
jest.mock('../visuals/GeneratedHeaderPicker.tsx', () => ({ GeneratedHeaderPicker: () => null }));
let mockDay: Record<string, (iso: string) => void> = {};
// NOTE: intentionally exhaustive — picker components import native modal/gesture modules unavailable in jest-expo.
jest.mock('../selectors/GlobalCalendarPicker.tsx', () => ({ GlobalCalendarPicker: (p: any) => { mockDay[p.title] = p.onConfirm; return null; } }));
let mockTime: Record<string, (hhmm: string | null) => void> = {};
// NOTE: intentionally exhaustive — picker components import native modal/gesture modules unavailable in jest-expo.
jest.mock('../selectors/GlobalTimePicker.tsx', () => ({ GlobalTimePicker: (p: any) => { mockTime[p.title] = p.onChange; return null; } }));
let mockPick: ((place: unknown) => void) | null = null;
// NOTE: intentionally exhaustive — GlobalPlacePicker imports MapLibre native modules unavailable in jest-expo.
jest.mock('../selectors/GlobalPlacePicker.tsx', () => ({ GlobalPlacePicker: (p: any) => { mockPick = p.onSelect; return null; } }));
// NOTE: intentionally exhaustive — VideoThumbnail imports expo-image, a native module unavailable in jest-expo.
jest.mock('../ui/VideoThumbnail.tsx', () => ({ VideoThumbnail: () => null }));
// NOTE: intentionally exhaustive — KeyboardAvoidingView's native keyboard metrics crash jest-expo.
jest.mock('../ui/KeyboardSafeView.tsx', () => ({
  KeyboardSafeScrollView: ({ children }: React.PropsWithChildren) => {
    const { View } = jest.requireActual<typeof import('react-native')>('react-native');
    return <View>{children}</View>;
  },
}));

const TOKYO = { lat: 35.66, lng: 139.7 };
const event = (over = {}) => ({
  id: 'ev-1', title: 'Rooftop drinks', state: 'open', visibility: 'public',
  startsAt: '2031-05-10T10:00:00+00:00', endsAt: '2031-05-10T13:00:00+00:00', timezone: 'Asia/Tokyo',
  locationName: 'Bar Moga', locationLat: TOKYO.lat, locationLng: TOKYO.lng, city: 'Tokyo', country: 'Japan',
  chatEnabled: true, waitlistEnabled: true, priceType: 'free', coverUrl: null, coverMediaType: null, ...over,
}) as unknown as EventSummary;
const place = (over = {}) => ({
  id: 'p', type: 'place', name: 'Le Bar', displayName: 'Le Bar, Paris', city: 'Paris', country: 'France',
  lat: 48.85, lng: 2.35, timezone: 'Europe/Paris', source: 'google', ...over,
});
const next = () => fireEvent.press(screen.getByText('Next'));
const update = updateEvent as jest.Mock;
const create = createEvent as jest.Mock;

async function edit(over = {}) {
  await render(<EventComposerSheet onDismiss={jest.fn()} onCreated={jest.fn()} onUpdated={jest.fn()} initialEvent={event(over)} />);
}

beforeEach(() => {
  mockDay = {}; mockTime = {}; mockPick = null;
  update.mockReset().mockResolvedValue({ ok: true, data: event() });
  create.mockReset().mockResolvedValue({ ok: true, data: event() });
});

it('shows the hour of the place, and an untouched hour is not sent', async () => {
  await edit();
  expect(screen.getByText(/^0?7:00.PM$/)).toBeTruthy();
  expect(screen.getByText('Times are Tokyo time.')).toBeTruthy();
  await fireEvent.changeText(screen.getByDisplayValue('Rooftop drinks'), 'Rooftop evening');
  await next(); await next(); await next();
  expect(screen.getByText(/^Sat, May 10 · 7:00.PM \(Tokyo time\)$/)).toBeTruthy();
  await fireEvent.press(screen.getByText('Save changes'));
  await waitFor(() => expect(update).toHaveBeenCalledWith('ev-1', { title: 'Rooftop evening' }));
});

it('a changed hour is stored as that hour at the place', async () => {
  await edit();
  await act(async () => { mockTime['Start time']('20:30'); });
  await next(); await next(); await next();
  await fireEvent.press(screen.getByText('Save changes'));
  await waitFor(() => expect(update).toHaveBeenCalledWith('ev-1', { startsAt: '2031-05-10T11:30:00.000Z' }));
});

it('another place takes its pin along, and the chosen hours are meant there', async () => {
  await edit({ city: null, country: null });
  await next();
  await act(async () => { mockPick!(place()); });
  await next(); await next();
  await fireEvent.press(screen.getByText('Save changes'));
  await waitFor(() => expect(update).toHaveBeenCalledWith('ev-1', {
    locationName: 'Le Bar, Paris', locationLat: 48.85, locationLng: 2.35, city: 'Paris', country: 'France',
    startsAt: '2031-05-10T17:00:00.000Z', endsAt: '2031-05-10T20:00:00.000Z',
  }));
});

it('a place without a point takes the old pin away, not the hour', async () => {
  await edit();
  await next();
  await act(async () => { mockPick!(place({ displayName: 'My roof', city: 'Tokyo', country: 'Japan', lat: null, lng: null, timezone: null })); });
  await next(); await next();
  await fireEvent.press(screen.getByText('Save changes'));
  await waitFor(() => expect(update).toHaveBeenCalledWith('ev-1', { locationName: 'My roof', locationLat: null, locationLng: null }));
});

it('a new event keeps the hour typed before its place was picked', async () => {
  await render(<EventComposerSheet onDismiss={jest.fn()} onCreated={jest.fn()} />);
  await fireEvent.changeText(screen.getByPlaceholderText(/Sunset hike/), 'Wine');
  await act(async () => { mockDay['Start date']('2031-05-10'); mockTime['Start time']('19:00'); });
  await next();
  await act(async () => { mockPick!(place()); });
  await next(); await next();
  expect(screen.getByText(/^Sat, May 10 · 7:00.PM \(Paris time\)$/)).toBeTruthy();
  await fireEvent.press(screen.getAllByText(/Publish|Save as draft/i)[0]);
  await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({
    startsAt: '2031-05-10T17:00:00.000Z', locationLat: 48.85, locationLng: 2.35,
  })));
});

it('an end day without an hour says what is missing', async () => {
  await edit({ endsAt: null });
  await act(async () => { mockDay['End date']('2031-05-10'); });
  await next();
  expect(screen.getByText('Pick an end time too, or a later end date.')).toBeTruthy();
});
