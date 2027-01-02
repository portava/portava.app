/**
 * "Safety preferences" of the checkout: a switch is there only for what the server
 * does, and what it shows is what goes over the wire. Until 2026-12-24 three switches
 * were drawn from a state that no request had in it, so all three did nothing.
 *
 * The booking client is the shipped one and only `fetch` is replaced: what is read
 * here is the body the server gets. That the server keeps it, and asks at the end of
 * the session, is artifacts/api-server/src/test/db/rentBuddyCheckout.db.test.ts.
 */
import React from 'react';
import { Alert } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { router, useLocalSearchParams } from 'expo-router';
import Checkout from '../checkout';
import * as api from '../../../src/services/rentABuddy';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: jest.fn(),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// The form reads the module's `default`, which the shared mock does not have.
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true, default: jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
}));
jest.mock('../../../src/hooks/useBottomInset', () => ({
  ...jest.requireActual('../../../src/hooks/useBottomInset'),
  useStickyBarInset: () => ({ inset: 100, onBarLayout: () => {} }), useBottomInset: () => 100, usePlainBottomInset: () => 100,
}));
// NOTE: intentional stub — the real picker is a full modal; this one confirms one fixed day.
jest.mock('../../../src/components/selectors/GlobalCalendarPicker', () => ({
  ...jest.requireActual('../../../src/components/selectors/GlobalCalendarPicker'),
  GlobalCalendarPicker: ({ visible, onConfirm }: { visible: boolean; onConfirm: (v: string) => void }) => {
    const { createElement } = require('react'), { Pressable } = require('react-native');
    return visible ? createElement(Pressable, { testID: 'pick-date', onPress: () => onConfirm('2099-06-01') }) : null;
  },
}));
jest.mock('../../../src/services/adminApi.ts', () => ({
  ...jest.requireActual('../../../src/services/adminApi.ts'), freshToken: jest.fn().mockResolvedValue(null),
}));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  getBuddyProfile: jest.fn(), getBuddyBlockedDates: jest.fn(), checkoutAppointmentOptions: jest.fn(),
}));

const on = (name: keyof typeof api) => api[name] as unknown as jest.Mock;
const buddy = {
  id: 'buddy-77', userId: 'user-77', displayName: 'Carlos', city: 'Lisbon', country: 'PT', categories: ['city'], languages: ['English'], verified: true,
  averageRating: 4.8, reviewCount: 18, hourlyRateUsd: 22, status: 'active', tagline: null, bio: null, coverPhotoUrl: null, responseTimeH: 1,
  distanceKm: null, buddyLevel: null, meetupBaseLat: null, meetupBaseLng: null,
};
const PLACE = 'Rossio, by the fountain';
let request: jest.SpiedFunction<typeof fetch>;
const answers = (body: object) => request.mockResolvedValue({ ok: true, status: 201, json: async () => body } as Response);
const alerts = () => (Alert.alert as unknown as jest.Mock).mock.calls.map((c) => c.slice(0, 2).join(': '));
/** The bodies of the booking requests, as the server gets them. */
const sent = () => request.mock.calls.filter(([url]) => /\/api\/rent-a-buddy\/bookings$/.test(String(url))).map(([, init]) => JSON.parse(String(init!.body)));

beforeEach(async () => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  request = jest.spyOn(global, 'fetch');
  answers({ booking: { id: 'bk-9', meetingPlace: PLACE }, safeReturnStored: true });
  (router.replace as jest.Mock).mockClear();
  await AsyncStorage.clear();
  await AsyncStorage.setItem('rab_safety_tutorial_shown', '1');
  on('getBuddyProfile').mockResolvedValue({ ok: true, data: { buddy, packages: [], addons: [], availability: [], reviews: [], savedByMe: false } });
  on('getBuddyBlockedDates').mockResolvedValue({ ok: true, data: { blocked: [] } });
});
afterEach(() => { jest.restoreAllMocks(); });

const safeReturn = () => screen.getByRole('switch', { name: /Safe Return check-in/ });
async function fill(params: object = {}) {
  (useLocalSearchParams as jest.Mock).mockReturnValue({ buddyId: buddy.id, ...params });
  await render(<Checkout />);
  await fireEvent.press(await screen.findByText('Select date'));
  await fireEvent.press(screen.getByTestId('pick-date'));
  await fireEvent.changeText(screen.getByPlaceholderText('e.g. Louvre main entrance, near the pyramid'), PLACE);
  await fireEvent.press(screen.getByText(/I confirm this booking is for cultural, social, or practical travel support only/));
}
async function book() {
  await fireEvent.press(screen.getByTestId('checkout-confirm-btn'));
  await waitFor(() => expect(router.replace).toHaveBeenCalledTimes(1));
}

it('Safe Return check-in: what the switch shows is what the server gets', async () => {
  await fill();
  expect(safeReturn()).toBeChecked();
  await book();
  expect(sent()).toEqual([expect.objectContaining({ buddyId: buddy.id, safeReturnEnabled: true })]);
  expect(alerts()).toEqual([]);
});

it('switched off, the request says so', async () => {
  await fill();
  await fireEvent.press(safeReturn());
  expect(safeReturn()).not.toBeChecked();
  await book();
  expect(sent()).toEqual([expect.objectContaining({ safeReturnEnabled: false })]);
});

it('an exact offer carries it too', async () => {
  on('checkoutAppointmentOptions').mockResolvedValue({ ok: true, data: { options: [{
    termsDigest: 'a'.repeat(64), sourceVersion: 7, placeId: 'station', meetingPlace: PLACE, required: {}, preferred: {}, budgetMinor: null, radiusM: 5000, requireEta: false,
  }] } });
  await fill({ exactTime: '10:00', timezone: 'UTC' });
  await fireEvent.press(screen.getByTestId('checkout-confirm-btn'));
  await fireEvent.press(await screen.findByText('Request this offer'));
  await waitFor(() => expect(router.replace).toHaveBeenCalledTimes(1));
  expect(sent()).toEqual([expect.objectContaining({ appointmentProtocol: 1, safeReturnEnabled: true })]);
});

it.each([
  ['the server could not keep it', { safeReturnStored: false }],
  ['an older server says nothing about it', {}],
])('%s: the person is told that nobody will ask', async (_why, answer) => {
  answers({ booking: { id: 'bk-9', meetingPlace: PLACE }, ...answer });
  await fill();
  await book();
  expect(alerts()).toEqual([expect.stringMatching(/^Not everything was saved: Your booking request was sent\. We could not save the Safe Return check-in, and we will not ask you/)]);
});

it('says nothing about a reminder that was not wanted', async () => {
  answers({ booking: { id: 'bk-9', meetingPlace: PLACE } });
  await fill();
  await fireEvent.press(safeReturn());
  await book();
  expect(alerts()).toEqual([]);
});

it('says when it counts, and shows no switch for what the server cannot do', async () => {
  await fill();
  expect(screen.getByText(/Without a start time it counts from when your Buddy starts the session/)).toBeTruthy();
  expect(screen.getAllByRole('switch')).toHaveLength(1);
  expect(screen.queryByText('Public zones only')).toBeNull();
  // Sharing the location is said to be done later, and is not a button here.
  expect(screen.getByTestId('checkout-share-location-help')).toHaveTextContent(/You do this when you meet, not here\..*tap Choose next to “Share location with Trusted Circle”/);
  // The rule for the meeting place stays on the page. The server holds every booking to it.
  expect(screen.getByText('All initial meetups must be in public, accessible locations.')).toBeTruthy();
});

it('the meeting place goes with the request, and a server that does not keep it is not passed over', async () => {
  answers({ booking: { id: 'bk-9' }, safeReturnStored: true });
  await fill();
  await book();
  expect(sent()).toEqual([expect.objectContaining({ meetupLocation: PLACE })]);
  expect(alerts()).toEqual(['Not everything was saved: Your booking request was sent. We could not save the meeting place with it. When your Buddy accepts, tell them in the chat of the booking where you want to meet.']);
});

it('says both in one message', async () => {
  answers({ booking: { id: 'bk-9' } });
  await fill();
  await book();
  expect(alerts()).toEqual([expect.stringMatching(/meeting place with it\..*Safe Return check-in/)]);
});

it('the place of a layover is in its notes, so nothing is said about it', async () => {
  answers({ booking: { id: 'bk-9' }, safeReturnStored: true });
  await fill({ layoverSessionId: 'layover-1', exactTime: '10:00', timezone: 'UTC' });
  await book();
  expect(sent()).toEqual([expect.objectContaining({ layoverSessionId: 'layover-1', meetupLocation: PLACE })]);
  expect(alerts()).toEqual([]);
});

it('a private meeting place is refused in words that say what to do', async () => {
  request.mockResolvedValue({ ok: false, status: 400, json: async () => ({ error: 'invalid_location' }) } as Response);
  await fill();
  await fireEvent.press(screen.getByTestId('checkout-confirm-btn'));
  await waitFor(() => expect(alerts()).toEqual([expect.stringMatching(/public place, such as a hotel lobby.*Choose another place/)]));
  expect(router.replace).not.toHaveBeenCalled();
});
