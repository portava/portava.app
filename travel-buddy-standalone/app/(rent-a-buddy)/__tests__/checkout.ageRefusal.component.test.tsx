/**
 * checkout.tsx — an AGE refusal reaches the traveller as what it is
 * (census-trust §31, TV-5b).
 *
 * The class of a refusal is decided in src/services/rentABuddyBookingErrors.ts
 * and pinned there. This file pins the SCREEN half, which nothing pinned:
 *
 *   - a verified minor refused with 403 `age_requirement` sees a persistent
 *     "Age requirement" banner — before §31 every unmapped code reached the
 *     "Booking failed" alert reading "Something went wrong on our side … Please
 *     try again", which invites exactly the retry the age gate exists to stop;
 *   - a traveller with no date of birth found (403 `age_verification_required`)
 *     is given the way to add one;
 *   - CONTROL: an unreadable age check (503 `age_verification_unavailable`) is
 *     still a failure, where retrying is the honest advice.
 *
 * The classifier is the REAL one; only the screen's network calls are stubbed.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { Alert, StyleSheet } from 'react-native';
import { render, fireEvent, waitFor, screen, cleanup, act } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

// NOTE: intentional stub — expo-router is mocked so router.push can be asserted.
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: jest.fn(() => ({ buddyId: 'buddy-77' })),
  useFocusEffect: (cb: () => unknown) => { require('react').useEffect(cb, []); },
  useRouter: () => ({ push: jest.fn() }),
}));

import { router, useLocalSearchParams } from 'expo-router';
const routerPush = router.push as jest.Mock;

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// NOTE: intentional stub — the sticky-bar inset is layout, not under test.
jest.mock('../../../src/hooks/useBottomInset', () => ({
  useStickyBarInset:     () => ({ inset: 100, onBarLayout: () => {} }),
  usePlainBottomInset:   () => 100,
  PlainBottomFiller:     () => null,
  BOTTOM_BREATHING_ROOM: 24,
  useKeyboardVisible:    () => false,
  useBottomInset:        () => 100,
  useLayoverAwareBottomInset: () => 100,
}));

// NOTE: intentional stub — the real picker is a full calendar modal; this one
// confirms one fixed future date, which is all the form needs to submit.
jest.mock('../../../src/components/selectors/GlobalCalendarPicker', () => ({
  GlobalCalendarPicker: ({ visible, onConfirm }: { visible: boolean; onConfirm: (v: string | null) => void }) => {
    const { createElement } = require('react');
    const { Pressable, Text } = require('react-native');
    return visible
      ? createElement(Pressable, { testID: 'pick-date', onPress: () => onConfirm('2099-06-01') }, createElement(Text, null, 'pick'))
      : null;
  },
}));

// NOTE: intentional stub — the screen's three network calls. The refusal
// classifier is the shipped one, so the class under test is the real class.
jest.mock('../../../src/services/rentABuddy', () => ({
  appointmentCriteria:jest.fn(), findExactBuddies:jest.fn(), getPublishedAppointments:jest.fn(),
  getBuddyProfile: jest.fn(),
  getBooking: jest.fn(),
  getBuddyBlockedDates: jest.fn(),
  createBooking: jest.fn(),
  checkoutAppointmentOptions: jest.fn(),
  classifyBookingRefusal: jest.requireActual('../../../src/services/rentABuddyBookingErrors').classifyBookingRefusal,
}));

jest.mock('../../../src/services/adminApi.ts', () => ({
  ...jest.requireActual('../../../src/services/adminApi.ts'),
  freshToken: jest.fn().mockResolvedValue(null),
}));

import { appointmentCriteria, getBooking, getBuddyProfile, getBuddyBlockedDates, createBooking, checkoutAppointmentOptions, type BuddyPackage } from '../../../src/services/rentABuddy';
import { color } from '../../../src/theme/tokens.ts';
import RentABuddyCheckout from '../checkout';

const BUDDY = {
  id: 'buddy-77', userId: 'user-77', displayName: 'Carlos', city: 'Mexico City', country: 'Mexico',
  categories: ['city', 'nightlife'], languages: ['English'], verified: true, averageRating: 4.8, reviewCount: 18,
  hourlyRateUsd: 22, status: 'active', tagline: null, bio: null, coverPhotoUrl: null, responseTimeH: 1,
  distanceKm: null, buddyLevel: null, meetupBaseLat: null, meetupBaseLng: null,
};

const PACKAGES: BuddyPackage[] = [
  { id: 'nightlife-package', buddyId: BUDDY.id, title: 'Nightlife walk', category: 'nightlife', priceUsd: 44, durationH: 2, maxGroup: 4, isActive: true, description: null, createdAt: '', updatedAt: '' },
  { id: 'city-package', buddyId: BUDDY.id, title: 'City walk', category: 'city', priceUsd: 66, durationH: 3, maxGroup: 4, isActive: true, description: null, createdAt: '', updatedAt: '' },
];

async function fillForm(experience?: string | RegExp) {
  await render(<RentABuddyCheckout />);
  await waitFor(() => expect(screen.getByText('Select date')).toBeTruthy());
  if (experience) await fireEvent.press(choice(experience));
  await fireEvent.press(screen.getByText('Select date'));
  await fireEvent.press(screen.getByTestId('pick-date'));
  await fireEvent.changeText(screen.getByPlaceholderText('e.g. Louvre main entrance, near the pyramid'), 'Zócalo, by the flagpole');
  await fireEvent.press(screen.getByText(/I confirm this booking is for cultural, social, or practical travel support only/));
}

/** A package is a button named by its title, price and length; a kind of experience is found by its words. */
const choice = (name: string | RegExp) => screen.queryByRole('button', { name }) ?? screen.getByText(name);
async function fillAndBook(experience?: string | RegExp) {
  await fillForm(experience);
  await fireEvent.press(screen.getByTestId('checkout-confirm-btn'));
  await waitFor(() => expect(createBooking).toHaveBeenCalledTimes(1));
}

beforeEach(async () => {
  (useLocalSearchParams as jest.Mock).mockReturnValue({ buddyId: 'buddy-77' });
  await AsyncStorage.setItem('rab_safety_tutorial_shown', '1');
  (getBuddyProfile as jest.Mock).mockResolvedValue({
    ok: true,
    data: { buddy: BUDDY, packages: [], addons: [], availability: [], reviews: [], savedByMe: false },
  });
  (getBuddyBlockedDates as jest.Mock).mockResolvedValue({ ok: true, data: { blocked: [] } });
});

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
  jest.restoreAllMocks();
});

it('the button keeps readable words while the booking cannot be sent, and its own look when it can', async () => {
  await render(<RentABuddyCheckout />);
  await waitFor(() => expect(screen.getByText('Request Booking')).toBeTruthy());
  const ink = () => StyleSheet.flatten(screen.getByText('Request Booking').props.style).color;
  expect(ink()).toBe(color.mute); // on a haze fill, where color.onInk cannot be read
  await fireEvent.press(screen.getByText(/I confirm this booking is for cultural, social, or practical travel support only/));
  expect(ink()).toBe(color.ink); // the words of an orange button are ink
});

describe('checkout package price review', () => {
  it('refreshes changed terms and waits for another explicit booking request', async () => {
    const packageRow = { ...PACKAGES[1], priceUsd: 80 };
    const profile = (priceUsd: number) => ({ ok: true, data: {
      buddy: BUDDY, packages: [{ ...packageRow, priceUsd }], addons: [], availability: [], reviews: [], savedByMe: false,
    } });
    (getBuddyProfile as jest.Mock).mockResolvedValueOnce(profile(80)).mockResolvedValue(profile(85));
    (createBooking as jest.Mock).mockResolvedValue({ ok: false, error: 'booking_terms_changed' });
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    await fillAndBook(/City walk ·/);
    expect(createBooking).toHaveBeenCalledWith(expect.objectContaining({ packageId: packageRow.id, reviewedTotalMinor: 8000 }));
    await waitFor(() => expect(screen.getByText('USD 85.00 for your group')).toBeTruthy());
    expect(createBooking).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByTestId('checkout-confirm-btn'));
    await waitFor(() => expect(createBooking).toHaveBeenCalledTimes(2));
    expect(createBooking).toHaveBeenLastCalledWith(expect.objectContaining({ reviewedTotalMinor: 8500 }));
  });
});

describe('checkout — census-trust §31 (TV-5b): age refusals are named on the screen', () => {
  it('a VERIFIED MINOR (403 age_requirement) gets a persistent age banner, not "Booking failed … try again"', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    (createBooking as jest.Mock).mockResolvedValue({ ok: false, error: 'age_requirement' });
    await fillAndBook();
    await waitFor(() => expect(screen.getByTestId('booking-ineligible-banner')).toBeTruthy());
    expect(screen.getByText('Age requirement')).toBeTruthy();
    expect(screen.getByText(/don't meet the age requirement/i)).toBeTruthy();
    expect(alert).not.toHaveBeenCalled();
    expect(screen.queryByTestId('booking-action-btn')).toBeNull();
    expect(screen.getByTestId('checkout-confirm-btn')).toBeDisabled();
    await fireEvent.press(screen.getByTestId('checkout-confirm-btn'));
    expect(createBooking).toHaveBeenCalledTimes(1);
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('no date of birth found (403 age_verification_required) is given the way to add one', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    (createBooking as jest.Mock).mockResolvedValue({ ok: false, error: 'age_verification_required' });
    await fillAndBook();
    await waitFor(() => expect(screen.getByTestId('booking-action-banner')).toBeTruthy());
    expect(screen.getByText(/couldn't find a date of birth on your profile/i)).toBeTruthy();
    expect(screen.getByText('Add my date of birth')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('booking-action-btn'));
    expect(routerPush).toHaveBeenCalledWith('/profile/edit/identity');
    expect(alert).not.toHaveBeenCalled();
  });

  it('CONTROL — an unreadable age check (503) is still a failure, where retrying is honest', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    (createBooking as jest.Mock).mockResolvedValue({ ok: false, error: 'age_verification_unavailable' });
    await fillAndBook();
    await waitFor(() => expect(alert).toHaveBeenCalledWith('Booking failed', expect.stringMatching(/couldn't check your age/i)));
    expect(screen.queryByTestId('booking-ineligible-banner')).toBeNull();
  });
});

describe('checkout — current identity refusal through the real booking client', () => {
  beforeEach(() => {
    (createBooking as jest.Mock).mockImplementation(jest.requireActual('../../../src/services/rentABuddy').createBooking);
  });

  it.each(['identity_verification_required', 'verification_required'])('%s preserves the form and offers verification without claiming a booking', async (code) => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const request = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: false, status: 403,
      json: async () => ({ error: code, side: 'traveler', message: 'Please verify your identity to continue.' }),
    } as Response);
    await fillAndBook();
    await waitFor(() => expect(screen.getByTestId('booking-action-banner')).toBeTruthy());
    expect(screen.getByText('Verification needed')).toBeTruthy();
    expect(screen.getByTestId('checkout-confirm-btn')).not.toBeDisabled();
    expect(screen.getByPlaceholderText('e.g. Louvre main entrance, near the pyramid').props.value).toBe('Zócalo, by the flagpole');
    expect(screen.queryByTestId('booking-ineligible-banner')).toBeNull();
    expect(screen.queryByTestId('booking-unavailable-banner')).toBeNull();
    expect(alert).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledWith(expect.stringMatching(/\/api\/rent-a-buddy\/bookings$/), expect.objectContaining({ method: 'POST' }));

    await fireEvent.press(screen.getByTestId('booking-action-btn'));
    expect(routerPush).toHaveBeenCalledWith('/profile/verification');
    expect(request).toHaveBeenCalledTimes(1);
    request.mockResolvedValueOnce({ ok: true, status: 201, json: async () => ({ booking: { id: 'booking-after-verification' } }) } as Response);
    await fireEvent.press(screen.getByTestId('checkout-confirm-btn'));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith({
      pathname: '/(rent-a-buddy)/booking/[id]', params: { id: 'booking-after-verification', fromCheckout: '1' },
    }));
    expect(screen.queryByTestId('booking-action-banner')).toBeNull();
    expect(request.mock.calls[1]![1]!.body).toBe(request.mock.calls[0]![1]!.body);
  });

  it.each(['age_requirement', 'verification_unavailable', 'age_verification_unavailable', 'buddy_unavailable'])('a subsequent %s replaces the earlier verification action', async (code) => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const request = jest.spyOn(global, 'fetch').mockResolvedValueOnce({
      ok: false, status: 403, json: async () => ({ error: 'verification_required' }),
    } as Response).mockResolvedValueOnce({
      ok: false, status: ['verification_unavailable', 'age_verification_unavailable'].includes(code) ? 503 : 403, json: async () => ({ error: code }),
    } as Response);
    await fillAndBook();
    await waitFor(() => expect(screen.getByTestId('booking-action-banner')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('checkout-confirm-btn'));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByTestId('booking-action-banner')).toBeNull());
    expect(screen.queryByTestId('booking-action-btn')).toBeNull();
    expect(router.replace).not.toHaveBeenCalled();
    if (code === 'age_requirement') {
      expect(screen.getByTestId('booking-ineligible-banner')).toBeTruthy();
      expect(screen.getByTestId('checkout-confirm-btn')).toBeDisabled();
      expect(alert).not.toHaveBeenCalled();
    } else if (code === 'verification_unavailable') {
      expect(screen.getByTestId('booking-unavailable-banner')).toBeTruthy();
      expect(screen.getByTestId('checkout-confirm-btn')).toBeDisabled();
      expect(alert).not.toHaveBeenCalled();
    } else {
      expect(alert).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('checkout-confirm-btn')).not.toBeDisabled();
    }
  });
});

describe('checkout — age refusals apply only to the age-relevant request context', () => {
  beforeEach(() => {
    (createBooking as jest.Mock).mockImplementation(jest.requireActual('../../../src/services/rentABuddy').createBooking);
    (getBuddyProfile as jest.Mock).mockResolvedValue({
      ok: true,
      data: { buddy: BUDDY, packages: PACKAGES, addons: [], availability: [], reviews: [], savedByMe: false },
    });
  });

  it.each([
    { selection: 'category', nightlife: 'Nightlife Guide', city: 'City Explorer', packageId: undefined },
    { selection: 'package', nightlife: /Nightlife walk/, city: /City walk/, packageId: 'city-package' },
  ])('changing $selection from nightlife to city permits a new server decision', async ({ nightlife, city, packageId }) => {
    const request = jest.spyOn(global, 'fetch').mockResolvedValueOnce({
      ok: false, status: 403, json: async () => ({ error: 'age_requirement', message: 'Nightlife bookings require you to be at least 21 years old.' }),
    } as Response).mockResolvedValueOnce({
      ok: true, status: 201, json: async () => ({ booking: { id: 'city-booking' } }),
    } as Response);
    await fillAndBook(nightlife);
    await waitFor(() => expect(screen.getByTestId('booking-ineligible-banner')).toBeTruthy());
    expect(JSON.parse(request.mock.calls[0]![1]!.body as string).category).toBe('nightlife');
    await fireEvent.press(choice(nightlife));
    await fireEvent.changeText(screen.getByPlaceholderText("Tell your Buddy what you're hoping to experience…"), 'Architecture and public squares');
    await fireEvent.changeText(screen.getByPlaceholderText('e.g. Louvre main entrance, near the pyramid'), 'Museum entrance');
    expect(screen.getByTestId('checkout-confirm-btn')).toBeDisabled();
    await fireEvent.press(screen.getByTestId('checkout-confirm-btn'));
    expect(request).toHaveBeenCalledTimes(1);
    expect(router.replace).not.toHaveBeenCalled();

    await fireEvent.press(choice(city));
    expect(screen.queryByTestId('booking-ineligible-banner')).toBeNull();
    expect(screen.getByTestId('checkout-confirm-btn')).not.toBeDisabled();
    expect(request).toHaveBeenCalledTimes(1);
    expect(router.replace).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('checkout-confirm-btn'));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith({
      pathname: '/(rent-a-buddy)/booking/[id]', params: { id: 'city-booking', fromCheckout: '1' },
    }));
    expect(request).toHaveBeenCalledTimes(2);
    expect(JSON.parse(request.mock.calls[1]![1]!.body as string)).toMatchObject({
      category: 'city', bookingDate: '2099-06-01', meetupLocation: 'Museum entrance', notes: 'Architecture and public squares',
    });
    expect(JSON.parse(request.mock.calls[1]![1]!.body as string).packageId).toBe(packageId);
  });

  it('a package change with the same category does not clear the age refusal', async () => {
    const request = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: false, status: 403, json: async () => ({ error: 'age_requirement' }),
    } as Response);
    await fillAndBook('Nightlife Guide');
    await waitFor(() => expect(screen.getByTestId('booking-ineligible-banner')).toBeTruthy());
    await fireEvent.press(screen.getByText(/Nightlife walk/));
    expect(screen.getByTestId('booking-ineligible-banner')).toBeTruthy();
    expect(screen.getByTestId('checkout-confirm-btn')).toBeDisabled();
    await fireEvent.press(screen.getByTestId('checkout-confirm-btn'));
    await fireEvent.press(screen.getByText('Hourly rate ($22/hr)'));
    expect(screen.getByTestId('checkout-confirm-btn')).toBeDisabled();
    await fireEvent.press(screen.getByTestId('checkout-confirm-btn'));
    expect(request).toHaveBeenCalledTimes(1);
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('changing category keeps the submitting guard and ignores a late refusal for the old category', async () => {
    let finishRequest!: (response: Response) => void;
    const request = jest.spyOn(global, 'fetch').mockImplementationOnce(() => new Promise<Response>((resolve) => { finishRequest = resolve; }))
      .mockResolvedValueOnce({ ok: true, status: 201, json: async () => ({ booking: { id: 'city-after-pending-nightlife' } }) } as Response);
    await fillForm('Nightlife Guide');
    const pendingPress = fireEvent.press(screen.getByTestId('checkout-confirm-btn'));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    await fireEvent.press(screen.getByText('City Explorer'));
    expect(screen.getByTestId('checkout-confirm-btn')).toBeDisabled();
    await fireEvent.press(screen.getByTestId('checkout-confirm-btn'));
    expect(request).toHaveBeenCalledTimes(1);
    await act(async () => {
      finishRequest({ ok: false, status: 403, json: async () => ({ error: 'age_requirement' }) } as Response);
      await pendingPress;
    });
    expect(screen.queryByTestId('booking-ineligible-banner')).toBeNull();
    expect(screen.getByTestId('checkout-confirm-btn')).not.toBeDisabled();
    expect(router.replace).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('checkout-confirm-btn'));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith({
      pathname: '/(rent-a-buddy)/booking/[id]', params: { id: 'city-after-pending-nightlife', fromCheckout: '1' },
    }));
    expect(JSON.parse(request.mock.calls[1]![1]!.body as string).category).toBe('city');
  });

  it('changing category does not clear an unavailable refusal', async () => {
    const request = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: false, status: 503, json: async () => ({ error: 'verification_unavailable' }),
    } as Response);
    await fillAndBook('Nightlife Guide');
    await waitFor(() => expect(screen.getByTestId('booking-unavailable-banner')).toBeTruthy());
    await fireEvent.press(screen.getByText('City Explorer'));
    expect(screen.getByTestId('booking-unavailable-banner')).toBeTruthy();
    expect(screen.getByTestId('checkout-confirm-btn')).toBeDisabled();
    await fireEvent.press(screen.getByTestId('checkout-confirm-btn'));
    expect(request).toHaveBeenCalledTimes(1);
    expect(router.replace).not.toHaveBeenCalled();
  });
});

// NOTE: intentional stub — selecting an airport-local time is the only picker interaction under test here.
jest.mock('../../../src/components/selectors/GlobalTimePicker', () => ({
 GlobalTimePicker: ({visible,onChange}:{visible:boolean;onChange:(value:string)=>void}) => {
  const React=require('react'),{Pressable,Text}=require('react-native');return visible?React.createElement(Pressable,{testID:'pick-time',onPress:()=>onChange('09:00')},React.createElement(Text,null,'Choose time')):null;
 },
}));
it('layover checkout shows airport time, keeps its specialism, and sends the session context through the actual booking client',async()=>{
 (useLocalSearchParams as jest.Mock).mockReturnValue({buddyId:'buddy-77',layoverSessionId:'session-123',bookingStartsAt:'2099-06-01T01:00:00Z',bookingEndsBy:'2099-06-01T06:00:00Z',timezone:'Asia/Singapore'});
 (createBooking as jest.Mock).mockImplementation(jest.requireActual('../../../src/services/rentABuddy').createBooking);
 const request=jest.spyOn(global,'fetch').mockResolvedValue({ok:false,status:409,json:async()=>({error:'layover_booking_crosses_deadline'})} as Response),alert=jest.spyOn(Alert,'alert').mockImplementation(()=>{});
 await fillForm();expect(screen.getByTestId('layover-booking-window')).toHaveTextContent(/Singapore time/);expect(screen.queryByText('Type of experience')).toBeNull();
 await fireEvent.press(screen.getByText('Select time'));await fireEvent.press(screen.getByTestId('pick-time'));await fireEvent.press(screen.getByTestId('checkout-confirm-btn'));
 await waitFor(()=>expect(request).toHaveBeenCalledTimes(1));const body=JSON.parse(String(request.mock.calls[0][1]?.body));expect(body).toMatchObject({category:'layover',layoverSessionId:'session-123',startTime:'09:00'});expect(body).not.toHaveProperty('bookingEndsBy');expect(body).not.toHaveProperty('packageId');await waitFor(()=>expect(alert).toHaveBeenCalledWith('Booking failed',expect.stringMatching(/outside the confirmed time of your layover/i)));expect(router.replace).not.toHaveBeenCalled();
});

describe('the kinds of service at the checkout',()=>{
  const open=async(categories:string[])=>{
    (useLocalSearchParams as jest.Mock).mockReturnValue({buddyId:BUDDY.id});
    (getBuddyProfile as jest.Mock).mockResolvedValue({ok:true,data:{buddy:{...BUDDY,categories},packages:[],addons:[],availability:[],reviews:[],savedByMe:false}});
    await render(<RentABuddyCheckout />);await screen.findByText('Type of experience');
  };
  it('are the ones this Buddy offers, and a wish of one\'s own',async()=>{
    await open(['shopping','language']);
    ['Language Bridge','Shopping Helper','Custom'].forEach(kind=>expect(screen.getByText(kind)).toBeTruthy());
    ['City Explorer','Nightlife Guide','Airport Arrival'].forEach(kind=>expect(screen.queryByText(kind)).toBeNull());
  });
  it('stay open when the Buddy has named none',async()=>{
    await open([]);
    ['City Explorer','Nightlife Guide','Custom'].forEach(kind=>expect(screen.getByText(kind)).toBeTruthy());
  });
});

describe('fixed appointment consent',()=>{
  it('requires the milestone prices to match the fixed service total before showing an offer', async()=>{
    (useLocalSearchParams as jest.Mock).mockReturnValue({buddyId:BUDDY.id,packageId:PACKAGES[1].id,exactTime:'10:00',timezone:'UTC'});
    (getBuddyProfile as jest.Mock).mockResolvedValue({ok:true,data:{buddy:BUDDY,packages:PACKAGES,addons:[],availability:[],reviews:[],savedByMe:false}});
    const option={termsDigest:'a'.repeat(64),sourceVersion:7,placeId:'station',meetingPlace:'Station',required:{},preferred:{},budgetMinor:null,radiusM:5000};
    (checkoutAppointmentOptions as jest.Mock).mockResolvedValue({ok:true,data:{options:[option]}});
    (createBooking as jest.Mock).mockResolvedValue({ok:false,error:'network_error'});
    const alert=jest.spyOn(Alert,'alert').mockImplementation(()=>{});
    await fillForm();
    await fireEvent.press(screen.getByText('Add a priced milestone'));
    await fireEvent.changeText(screen.getByLabelText('Milestone 1 name'),'Arrival');
    await fireEvent.changeText(screen.getByLabelText('Milestone 1 price in USD'),'11.07');
    await fireEvent.press(screen.getByTestId('checkout-confirm-btn'));
    expect(alert.mock.calls[0]?.[0]).toBe('Check the amounts');
    expect(checkoutAppointmentOptions).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('Add a priced milestone'));
    await fireEvent.changeText(screen.getByLabelText('Milestone 2 name'),'Walk');
    await fireEvent.changeText(screen.getByLabelText('Milestone 2 price in USD'),'54.93');
    await fireEvent.press(screen.getByTestId('checkout-confirm-btn'));
    await fireEvent.press(await screen.findByText('Request this offer'));
    expect((createBooking as jest.Mock).mock.calls[0][0].settlementTerms).toEqual({buddyId:BUDDY.id,currency:'USD',serviceMinor:6600,tipMinor:0,
      milestones:[{id:'m1',label:'Arrival',amountMinor:1107},{id:'m2',label:'Walk',amountMinor:5493}]});
  });
  it.each([['2.25'],['2,25']])('shows the scoped offer before creating it and reuses the open key after a lost response, with a tip typed as %s',async(typedTip)=>{
    (useLocalSearchParams as jest.Mock).mockReturnValue({buddyId:BUDDY.id,exactTime:'10:00',timezone:'UTC'});
    const option={termsDigest:'a'.repeat(64),sourceVersion:7,placeId:'station',meetingPlace:'Zócalo, by the flagpole',
      required:{'transport:car':5},preferred:{},budgetMinor:null,radiusM:5000,requireEta:false};
    (checkoutAppointmentOptions as jest.Mock).mockResolvedValue({ok:true,data:{options:[option]}});
    (createBooking as jest.Mock).mockResolvedValue({ok:false,error:'network_error'});
    jest.spyOn(Alert,'alert').mockImplementation(()=>{});
    jest.mocked(appointmentCriteria).mockResolvedValue({ok:true,data:{criteria:[{key:'transport:car',label:'Has a car'}]}});
    await fillForm();
    await fireEvent.changeText(screen.getByLabelText('Designated tip in USD'), typedTip);
    for(let attempt=0;attempt<2;attempt++){
      await fireEvent.press(screen.getByTestId('checkout-confirm-btn'));
      await waitFor(()=>expect(screen.getByText('Request this offer')).toBeTruthy());
      // Said in words: no code, no meters, no "5/5" for something one has or has not.
      expect(screen.getByText('Required: Has a car')).toBeTruthy();
      expect(screen.getByText('Service radius 5 km')).toBeTruthy();
      expect(createBooking).toHaveBeenCalledTimes(attempt);
      await fireEvent.press(screen.getByText('Request this offer'));
      await waitFor(()=>expect(createBooking).toHaveBeenCalledTimes(attempt+1));
    }
    const [first,second]=(createBooking as jest.Mock).mock.calls;
    expect(first[0]).toMatchObject({appointmentProtocol:1,termsDigest:option.termsDigest,sourceVersion:7,placeId:'station',reviewedTotalMinor:4400});
    expect(first[0].settlementTerms).toEqual({buddyId:BUDDY.id,serviceMinor:4400,currency:"USD",tipMinor:225,milestones:[]});
    expect(first[0].openKey).toBeTruthy();
    expect(second[0].openKey).toBe(first[0].openKey);
  });
  it.each([
    ['4200', 7, 'Appointment changed'],
    ['4400', 8, 'Appointment unavailable'],
  ] as const)('requires a fresh selection after a later offer changes (%s, %s)', async (price, currentVersion, title) => {
    const digest = 'a'.repeat(64);
    (useLocalSearchParams as jest.Mock).mockReturnValue({ buddyId: BUDDY.id, exactTime: '10:00', timezone: 'UTC',
      exactDigest: digest, exactPriceMinor: price, exactSourceVersion: '7' });
    (checkoutAppointmentOptions as jest.Mock).mockResolvedValue({ok:true,data:{options:[{termsDigest:digest,sourceVersion:currentVersion}]}});
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    await fillForm();
    await fireEvent.press(screen.getByTestId('checkout-confirm-btn'));
    await waitFor(() => expect(alert).toHaveBeenCalledWith(title, expect.any(String)));
    expect(createBooking).not.toHaveBeenCalled();
  });

  it('refuses a timed booking when there is no verified offer',async()=>{
    (useLocalSearchParams as jest.Mock).mockReturnValue({buddyId:BUDDY.id,exactTime:'10:00',timezone:'UTC'});
    (checkoutAppointmentOptions as jest.Mock).mockResolvedValue({ok:true,data:{options:[]}});
    const alert=jest.spyOn(Alert,'alert').mockImplementation(()=>{});
    await fillForm();
    await fireEvent.press(screen.getByTestId('checkout-confirm-btn'));
    await waitFor(()=>expect(alert).toHaveBeenCalledWith('Appointment unavailable',expect.any(String)));
    expect(createBooking).not.toHaveBeenCalled();
  });
});

it('requires another review when the original assignment changes before replacement checkout', async () => {
  (useLocalSearchParams as jest.Mock).mockReturnValue({
    buddyId: BUDDY.id, replacesId: 'original', expectedQuote: '2', expectedGeneration: '1',
  });
  (getBooking as jest.Mock).mockResolvedValue({ ok: true, data: { booking: {
    viewerIsTraveler: true, quoteVersion: 3, generation: 2, status: 'cancelled_by_buddy',
  } } });
  await render(<RentABuddyCheckout />);
  await screen.findByText('The appointment changed. Return to the booking to review current offers.');
  expect(createBooking).not.toHaveBeenCalled();
});

jest.mock('../../../src/services/compass', () => ({
  ...jest.requireActual('../../../src/services/compass'),
  fetchCompassSettings: jest.fn(),
  fetchCompassBuddyMatches: jest.fn(),
}));
it('carries a Compass choice through profile, exact offer review and booking receipt', async () => {
  const { CompassBuddyRow } = require('../../../src/components/compass/CompassBuddyRow');
  const compass = require('../../../src/services/compass');
  const rab = require('../../../src/services/rentABuddy');
  const Profile = require('../buddy/[id]').default;
  const Appointments = require('../appointments').default;
  const fixture = process.env.RAB_COMPASS_FIXTURE ? JSON.parse(process.env.RAB_COMPASS_FIXTURE) : null;
  const buddy = {
    ...BUDDY,
    id: fixture?.buddyId ?? BUDDY.id,
    city: 'Tokyo',
    country: 'JP',
    hourlyRateUsd: 25,
  };
  (getBuddyProfile as jest.Mock).mockResolvedValue({
    ok: true,
    data: { buddy, packages: [], addons: [], availability: [], reviews: [], savedByMe: false },
  });
  // The connected offer's digest covers its exact start. Use that instant throughout the screen flow.
  const start = fixture ? fixture.start : Date.UTC(new Date().getUTCFullYear() + 2, 11, 10, 13) / 1000;
  const bookingDate = new Date(start * 1000).toISOString().slice(0, 10);
  const appointment = {
    market: buddy.city,
    service: 'city',
    start,
    end: start + 7200,
    party: 1,
    preferred: {},
    required: {},
    currency: 'USD',
  };
  const termsDigest = fixture?.digest ?? 'b'.repeat(64);
  compass.fetchCompassSettings.mockResolvedValue({ ok: true, data: { show_buddy_recommendations: true } });
  compass.fetchCompassBuddyMatches.mockResolvedValue({
    ok: true,
    data: [
      {
        id: buddy.id,
        title: buddy.displayName,
        city: buddy.city,
        category: 'city',
        reason: 'Private recommendation reason',
        data: buddy,
      },
    ],
  });
  rab.appointmentCriteria.mockResolvedValue({ ok: true, data: { criteria: [] } });
  rab.getPublishedAppointments.mockResolvedValue({
    ok: true,
    data: { appointments: [{ termsDigest, sourceVersion: 4, appointment }], next: null },
  });
  rab.findExactBuddies.mockResolvedValue({
    ok: true,
    data: {
      total: 1,
      snapshot: 'review',
      results: [
        {
          buddyId: buddy.id,
          displayName: buddy.displayName,
          scoreBp: 8000,
          timeZone: 'UTC',
          meetingPlace: 'Station',
          quoteMinor: 5000,
          currency: 'USD',
          features: {},
        },
      ],
    },
  });
  (checkoutAppointmentOptions as jest.Mock).mockResolvedValue({
    ok: true,
    data: {
      options: [
        {
          termsDigest,
          sourceVersion: 4,
          placeId: 'station',
          meetingPlace: 'Station',
          required: {},
          preferred: {},
          budgetMinor: null,
          radiusM: 100,
          requireEta: false,
        },
      ],
    },
  });
  (createBooking as jest.Mock).mockResolvedValue({ ok: true, data: { booking: { id: 'local-receipt' } } });
  let receiptId = 'local-receipt';
  if (fixture) {
    const endpoint = new URL(fixture.base);
    expect(endpoint.hostname).toBe('127.0.0.1');
    const http = require('node:http') as typeof import('node:http');
    (createBooking as jest.Mock).mockImplementation(
      jest.requireActual('../../../src/services/rentABuddy').createBooking,
    );
    jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
      expect(String(url)).toMatch(/\/api\/rent-a-buddy\/bookings$/);
      const response = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = http.request(
          new URL('/api/rent-a-buddy/bookings', endpoint).href,
          {
            method: init?.method,
            headers: { 'content-type': 'application/json', authorization: 'Bearer ' + fixture.token },
          },
          (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (data) => {
              body += data;
            });
            res.on('end', () => resolve({ status: res.statusCode!, body }));
          },
        );
        req.on('error', reject);
        req.end(String(init?.body));
      });
      expect(response.status).toBe(201);
      const body = JSON.parse(response.body);
      receiptId = body.booking.id;
      return { ok: true, json: async () => body } as Response;
    });
  }
  let view = await render(<CompassBuddyRow city={buddy.city} />);
  await fireEvent.press(await screen.findByText(buddy.displayName));
  const path = routerPush.mock.lastCall![0];
  expect(path).toBe('/(rent-a-buddy)/buddy/' + buddy.id);
  await view.unmount();
  (useLocalSearchParams as jest.Mock).mockReturnValue({ id: path.split('/').pop() });
  view = await render(<Profile />);
  await fireEvent.press(await screen.findByText('Compare appointment times for this Buddy'));
  expect(routerPush.mock.lastCall![0].params).toEqual({ buddyId: buddy.id, market: buddy.city });
  await view.unmount();
  (useLocalSearchParams as jest.Mock).mockReturnValue(routerPush.mock.lastCall![0].params);
  view = await render(<Appointments />);
  await fireEvent.press(await screen.findByRole('button', { name: new RegExp(bookingDate) }));
  await fireEvent.press(await screen.findByText('Review offer'));
  const selected = routerPush.mock.lastCall![0].params;
  expect(selected).toMatchObject({
    buddyId: buddy.id,
    exactDigest: termsDigest,
    exactPriceMinor: '5000',
    exactSourceVersion: '4',
  });
  await view.unmount();
  (useLocalSearchParams as jest.Mock).mockReturnValue(selected);
  await render(<RentABuddyCheckout />);
  await fireEvent.press(await screen.findByText(/I confirm this booking is for cultural/));
  await fireEvent.press(screen.getByTestId('checkout-confirm-btn'));
  expect(createBooking).not.toHaveBeenCalled();
  await fireEvent.press(await screen.findByText('Request this offer'));
  await waitFor(() =>
    expect(router.replace).toHaveBeenCalledWith({
      pathname: '/(rent-a-buddy)/booking/[id]',
      params: { id: receiptId, fromCheckout: '1' },
    }),
  );
  const payload = (createBooking as jest.Mock).mock.lastCall![0];
  expect(payload).toMatchObject({
    buddyId: buddy.id,
    bookingDate,
    startTime: '13:00',
    termsDigest,
    sourceVersion: 4,
    reviewedTotalMinor: 5000,
    appointmentProtocol: 1,
  });
  expect(JSON.stringify(payload)).not.toContain('Private recommendation reason');
});
