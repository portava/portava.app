/**
 * Booking checkout fixture for the timing benchmark: the form of
 * checkout.ageRefusal, with an accepted reply the benchmark releases itself.
 */
import { jest } from '@jest/globals';
import type { ComponentType } from 'react';
import { timedHook } from './timingProbe.tsx';

const SRC = '../../../../src';
const exists = (path: string) => { try { require.resolve(path); return true; } catch { return false; } };

export const createBooking = jest.fn<(...args: any[]) => any>();
export const checkoutAppointmentOptions = jest.fn<(...args: any[]) => any>();
export const replaceRoute = jest.fn<(...args: any[]) => any>();
export const goBack = jest.fn<(...args: any[]) => any>();
export let routeParams: Record<string, string> = { buddyId: 'buddy-77' };
export const setRouteParams = (params: Record<string, string>) => { routeParams = params; };

const BUDDY = {
  id: 'buddy-77', userId: 'user-77', displayName: 'Carlos', city: 'Mexico City', country: 'Mexico',
  categories: ['city'], languages: ['English'], verified: true, averageRating: 4.8, reviewCount: 18,
  hourlyRateUsd: 22, status: 'active', tagline: null, bio: null, coverPhotoUrl: null, responseTimeH: 1,
  distanceKm: null, buddyLevel: null, meetupBaseLat: null, meetupBaseLng: null,
};
export const OFFER = {
  termsDigest: 'a'.repeat(64), sourceVersion: 7, placeId: 'station', meetingPlace: 'Zócalo, by the flagpole',
  required: {}, preferred: {}, budgetMinor: null, radiusM: 5000, requireEta: false,
};

export function loadCheckout(): ComponentType {
  jest.doMock('expo-router', () => ({
    router: { push: jest.fn(), back: goBack, replace: replaceRoute, canGoBack: () => true },
    useLocalSearchParams: () => routeParams, useRouter: () => ({ push: jest.fn() }),
    useFocusEffect: (callback: () => (() => void) | void) => { require('react').useEffect(() => callback(), []); },
  }));
  jest.doMock('react-native-safe-area-context', () => ({
    ...jest.requireActual<object>('react-native-safe-area-context'),
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  }));
  jest.doMock(`${SRC}/hooks/useBottomInset`, () => ({
    useStickyBarInset: () => ({ inset: 100, onBarLayout: () => {} }), usePlainBottomInset: () => 100, PlainBottomFiller: () => null,
    BOTTOM_BREATHING_ROOM: 24, useKeyboardVisible: () => false, useBottomInset: () => 100, useLayoverAwareBottomInset: () => 100,
  }));
  // A calendar that confirms one fixed future date, as in the checkout suites.
  jest.doMock(`${SRC}/components/selectors/GlobalCalendarPicker`, () => ({
    GlobalCalendarPicker: ({ visible, onConfirm }: { visible: boolean; onConfirm: (date: string) => void }) => {
      const { createElement } = require('react');
      const { Pressable, Text } = require('react-native');
      return visible ? createElement(Pressable, { testID: 'pick-date', onPress: () => onConfirm('2099-06-01') }, createElement(Text, null, 'pick')) : null;
    },
  }));
  jest.doMock(`${SRC}/services/rentABuddy`, () => ({
    getBuddyProfile: async () => ({ ok: true, data: { buddy: BUDDY, packages: [], addons: [], availability: [], reviews: [], savedByMe: false } }),
    getBuddyBlockedDates: async () => ({ ok: true, data: { blocked: [] } }),
    getBooking: jest.fn(), createBooking, checkoutAppointmentOptions,
    classifyBookingRefusal: jest.requireActual<Record<string, unknown>>(`${SRC}/services/rentABuddyBookingErrors`).classifyBookingRefusal,
  }));
  if (exists(`${SRC}/hooks/useOneAtATime`)) {
    const actual = jest.requireActual<Record<string, any>>(`${SRC}/hooks/useOneAtATime`);
    jest.doMock(`${SRC}/hooks/useOneAtATime`, () => ({ useOneAtATime: timedHook(actual.useOneAtATime) }));
  }
  return require('../../../(rent-a-buddy)/checkout.tsx').default;
}
