/**
 * A change that gets no answer is neither done nor failed: the person hears that it may have been made, the app reads
 * what the server holds, and it never sends it again by itself. Where the server would file a second press a second
 * time, the button stays shut until that has been read.
 */
import React from 'react';
import { Alert, StyleSheet } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { router } from 'expo-router';

let mockHandedOver: Record<string, string> = {};
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
  useLocalSearchParams: () => ({ requestId: 'req-1', id: 'bk-1', bookingId: 'bk-1', buddyId: 'buddy-77', ...mockHandedOver }),
  useFocusEffect: (effect: () => void | (() => void)) => require('react').useEffect(effect, [effect]),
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
/** The real pickers are full modals; each confirms one fixed value, and the one for the time this one. */
let mockTime = '10:00';
const mockPicker = (testID: string, choose: (props: any) => void) => (props: any) => {
  const { createElement } = require('react'), { Pressable } = require('react-native');
  return props.visible ? createElement(Pressable, { testID, onPress: () => choose(props) }) : null;
};
jest.mock('../../../src/components/selectors/GlobalCalendarPicker', () => ({
  ...jest.requireActual('../../../src/components/selectors/GlobalCalendarPicker'),
  GlobalCalendarPicker: (props: any) => mockPicker('pick-date', (p) => p.onConfirm('2099-06-01'))(props),
}));
jest.mock('../../../src/components/selectors/GlobalTimePicker', () => ({
  ...jest.requireActual('../../../src/components/selectors/GlobalTimePicker'),
  GlobalTimePicker: (props: any) => mockPicker('pick-time', (p) => p.onChange(mockTime))(props),
}));
jest.mock('../../../src/components/selectors/GlobalPlacePicker', () => ({
  ...jest.requireActual('../../../src/components/selectors/GlobalPlacePicker'),
  GlobalPlacePicker: (props: any) => mockPicker('pick-place', (p) => { p.onSelect({ city: 'Lisbon', name: 'Lisbon', lat: 1, lng: 1 }); p.onClose?.(); })(props),
}));
jest.mock('../../../src/components/DatePickerField', () => ({
  ...jest.requireActual('../../../src/components/DatePickerField'),
  DatePickerField: ({ onChange }: any) => mockPicker('pick-offer-date', () => onChange('2099-06-01'))({ visible: true }),
}));
jest.mock('../../../src/services/safeReturn', () => ({
  ...jest.requireActual('../../../src/services/safeReturn'), getActiveSession: jest.fn().mockResolvedValue({ session: null }),
}));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  getBooking: jest.fn(), addExtraTime: jest.fn(), rebookBooking: jest.fn(), findSentBooking: jest.fn(), completeBooking: jest.fn(), getBuddyBlockedDates: jest.fn(),
  getBuddyProfile: jest.fn(), createBooking: jest.fn(), checkoutAppointmentOptions: jest.fn(), createRequest: jest.fn(), findSentRequest: jest.fn(), createBuddyOffer: jest.fn(), submitOffer: jest.fn(), getPricingSuggestion: jest.fn(), findSentOffer: jest.fn(),
  submitReview: jest.fn(), getReviewRight: jest.fn(), getRequest: jest.fn(), getRequestOffers: jest.fn(), acceptOffer: jest.fn(), declineOffer: jest.fn(),
  getDashboardRequests: jest.fn(), acceptBooking: jest.fn(), suggestChanges: jest.fn(), getBookingChangeRequests: jest.fn(), listMyBuddySessions: jest.fn(), startBooking: jest.fn(),
  getDashboardPackages: jest.fn(), createPackage: jest.fn(), updatePackage: jest.fn(), getMySavedBuddies: jest.fn(), unsaveBuddy: jest.fn(), getMyRequests: jest.fn(), feelUnsafe: jest.fn(),
  getDashboardAddons: jest.fn(), createAddon: jest.fn(), joinWaitlist: jest.fn(), updateOffer: jest.fn(), getAvailabilitySettings: jest.fn(), getMyBuddyProfile: jest.fn(), setAvailableNow: jest.fn(),
  endBookingEarly: jest.fn(), saveMatchPreferences: jest.fn(), searchBuddies: jest.fn(), getAvailableNow: jest.fn(), getLaunchStatus: jest.fn(),
}));

import * as service from '../../../src/services/rentABuddy';
import Checkout from '../checkout';
import BookingDetail from '../booking/[id]';
import Active from '../active';
import RequestBuddy from '../request-buddy';
import BuddyOffer from '../buddy-dashboard/offer';
import OfferCreate from '../buddy-dashboard/offer-create';
import Review from '../review';
import Offers from '../offers';
import Requests from '../buddy-dashboard/requests';
import Sessions from '../buddy-dashboard/sessions';
import Packages from '../buddy-dashboard/packages';
import Saved from '../saved';
import Safety from '../buddy-dashboard/safety';
import Addons from '../buddy-dashboard/addons';
import Calendar from '../buddy-dashboard/availability-calendar';
import Waitlist from '../waitlist';
import { LayoverSpecialistDeclaration } from '../../../src/components/layover/LayoverSpecialistDeclaration';

const on = (name: string) => (service as unknown as Record<string, jest.Mock>)[name]!;
const ok = (data: unknown) => ({ ok: true, data });
/** What the shared request answers when nothing came within its limit: to a read, and to a change. */
const lost = { ok: false, error: 'network_error', transportFailed: true };
const unanswered = { ok: false, error: 'no_answer', transportFailed: true };
const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0)); });
const press = async (what: Parameters<typeof fireEvent.press>[0]) => { await fireEvent.press(what); await settle(); };
/** The pauses between two looks for something that may still arrive (findLate) are in the test's hands. */
let pauses: Array<() => void> = [];
const lookAgain = async () => { await act(async () => { for (const go of pauses.splice(0)) go(); }); await settle(); };
/** Until it can no longer arrive. */
const lookToTheEnd = async () => { let looks = 0; for (; pauses.length > 0 && looks < 20; looks += 1) await lookAgain(); return looks; };
const calls = () => (Alert.alert as unknown as jest.Mock).mock.calls;
const alerts = () => calls().map((c) => c.slice(0, 2).join(': '));
const answerAlert = async (text: string | RegExp) => { const b = (calls().at(-1)![2] as Array<{ text: string; onPress?: () => void }>).find((x) => (typeof text === 'string' ? x.text === text : text.test(x.text)))!; await act(async () => { b.onPress?.(); }); await settle(); };
/** Whether a control with this text is shut. */
const shut = (what: string | RegExp | object) => {
  for (let node: any = typeof what === 'string' || what instanceof RegExp ? screen.getAllByText(what).at(-1) : what; node; node = node.parent) if (node.props.accessibilityState?.disabled || node.props['aria-disabled']) return true;
  return false;
};

const row = (over: object = {}) => ({
  id: 'bk-1', buddyId: 'buddy-77', travelerId: 't', packageId: null, tripId: null, bookingDate: '2099-06-01', startTime: '10:00', durationH: 2, groupSize: 1, city: 'Lisbon', category: 'city',
  notes: null, totalUsd: 60, status: 'in_progress', cancelledAt: null, confirmedAt: null, completedAt: null, createdAt: '', updatedAt: '', routePlan: [], telegraphThreadId: null, ...over,
});
const booking = (over: object = {}) => ok({ booking: row(over) });
const buddy = {
  id: 'buddy-77', userId: 'user-77', displayName: 'Carlos', city: 'Lisbon', country: 'PT', categories: ['city'], languages: ['English'], verified: true, averageRating: 4.8, reviewCount: 18,
  hourlyRateUsd: 22, status: 'active', tagline: null, bio: null, coverPhotoUrl: null, responseTimeH: 1, distanceKm: null, buddyLevel: null, meetupBaseLat: null, meetupBaseLng: null, galleryUrls: [],
};

beforeEach(async () => {
  mockTime = '10:00';
  pauses = [];
  const wait = globalThis.setTimeout;
  jest.spyOn(globalThis, 'setTimeout').mockImplementation(((go: () => void, ms?: number) => (ms === 3_000 ? pauses.push(go) : wait(go, ms))) as never);
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  for (const f of Object.values(service)) if (jest.isMockFunction(f)) (f as unknown as jest.Mock).mockReset().mockResolvedValue(lost);
  (router.replace as jest.Mock).mockClear(); (router.push as jest.Mock).mockClear();
  await AsyncStorage.clear();
  await AsyncStorage.setItem('rab_safety_tutorial_shown', '1');
  on('getBuddyBlockedDates').mockResolvedValue(ok({ blocked: [] }));
});
afterEach(() => { jest.restoreAllMocks(); });

describe('booking page and live session', () => {
  it.each([['booking page', BookingDetail], ['live session', Active]] as const)('the %s keeps the booking on a failed read, and adds no second hour before the booking was read', async (_, Screen) => {
    on('getBooking').mockResolvedValue(booking());
    on('addExtraTime').mockResolvedValue(unanswered);
    await render(<Screen />); await settle();
    on('getBooking').mockResolvedValue(lost);
    await press(screen.getByText(/^Add (extra )?time$/));
    await press(screen.getByText(/^Add (1|\d) ?h/));
    expect(alerts()).toEqual([expect.stringMatching(/^No reply yet/)]);
    expect(screen.getByTestId('stale-note')).toBeTruthy();
    expect(shut(/^Add (extra )?time$/)).toBe(true);
    await press(screen.getByText(/^Add (extra )?time$/));
    expect(on('addExtraTime')).toHaveBeenCalledTimes(1);
    on('getBooking').mockResolvedValue(booking({ durationH: 3 }));
    await press(screen.getByText('Try again'));
    expect(screen.queryByTestId('stale-note')).toBeNull();
    expect(shut(/^Add (extra )?time$/)).toBe(false);
  });

  it.each([['booking page', BookingDetail], ['live session', Active]] as const)('the %s shows a failure with a retry when the booking was never read', async (_, Screen) => {
    await render(<Screen />); await settle();
    expect(screen.queryByText(/network_error/)).toBeNull();
    on('getBooking').mockResolvedValue(booking());
    await press(screen.getByText(/^(Try again|Retry)$/i));
    expect(screen.getByText(/^Add (extra )?time$/)).toBeTruthy();
  });

  it('a new booking without an answer is looked for before another can be sent', async () => {
    on('getBooking').mockResolvedValue(booking({ status: 'completed' }));
    on('rebookBooking').mockResolvedValue(unanswered);
    on('findSentBooking').mockResolvedValue(undefined);
    await render(<BookingDetail />); await settle();
    await press(screen.getByText('Book again'));
    await press(screen.getByText('Select date')); await press(screen.getByTestId('pick-date'));
    await press(screen.getByText('Select start time')); await press(screen.getByTestId('pick-time'));
    await press(screen.getByText('Book'));
    expect(on('findSentBooking')).toHaveBeenCalledWith({ buddyId: 'buddy-77', bookingDate: '2099-06-01', startTime: '10:00', durationH: 2, groupSize: 1, category: 'city', packageId: null, tripId: null, notes: null }, expect.any(Number));
    expect(shut('Book again')).toBe(true);
    on('findSentBooking').mockResolvedValue(null);
    await press(screen.getByText('Check again'));
    expect(shut('Book again')).toBe(true); // it may still arrive
    await lookToTheEnd();
    expect(shut('Book again')).toBe(false);
    expect(on('rebookBooking')).toHaveBeenCalledTimes(1);
  });

  it('a session whose end got no answer is not ended a second time when the server already did', async () => {
    on('getBooking').mockResolvedValueOnce(booking()).mockResolvedValue(booking({ status: 'completed' }));
    on('completeBooking').mockResolvedValue(unanswered);
    on('getReviewRight').mockResolvedValue(ok({ eligible: true, reviews: [] }));
    await render(<Active />); await settle();
    await press(screen.getByText('End session'));
    await press(screen.getAllByText('End session').at(-1)!);
    expect(on('completeBooking')).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/(rent-a-buddy)/review' }));
  });
});

/** The suggestions on the server: one row for each changed field. */
const stored = (sent: any, at: number) => ({ ...ok({ changeRequests: [['date', sent.proposedDate], ['start_time', sent.proposedTime], ['duration_h', sent.proposedDurationH]].map(([changeField, value]) => ({
  id: `c-${changeField}`, changeField, proposedValue: { [changeField]: value }, reason: sent.message ?? null, requestedByMe: true, status: 'pending', createdAt: new Date(at).toISOString(),
})) }), serverMs: Date.now() });

describe('what the server would file twice', () => {
  async function fill() {
    on('getBuddyProfile').mockResolvedValue(ok({ buddy, packages: [], addons: [], availability: [], reviews: [], savedByMe: false }));
    await render(<Checkout />); await settle();
    await press(screen.getByText('Select date')); await press(screen.getByTestId('pick-date'));
    await fireEvent.changeText(screen.getByPlaceholderText('e.g. Louvre main entrance, near the pyramid'), 'Rossio, by the fountain');
    await press(screen.getByText(/I confirm this booking is for cultural, social, or practical travel support only/));
  }
  const cases: Array<[string, string, string, () => Promise<void>, () => any]> = [
    ['a booking request without a key', 'createBooking', 'findSentBooking', fill, () => screen.getByTestId('checkout-confirm-btn')],
    ['a request to Buddies', 'createRequest', 'findSentRequest', async () => {
      await render(<RequestBuddy />); await settle();
      await press(screen.getByText('e.g. Tokyo, Barcelona…')); await press(screen.getByTestId('pick-place'));
    }, () => screen.getByText('Post Request')],
    ['an offer', 'createBuddyOffer', 'findSentOffer', async () => {
      await render(<BuddyOffer />); await settle();
      await press(screen.getAllByText(/food/i)[0]!);
      await fireEvent.changeText(screen.getByPlaceholderText('e.g. 75'), '40');
      await press(screen.getByTestId('pick-offer-date'));
    }, () => screen.getByText('Send offer')],
    ['an offer on the long form', 'submitOffer', 'findSentOffer', async () => {
      on('getRequest').mockResolvedValue(ok({ request: { id: 'req-1', city: 'Lisbon', category: 'food', durationMinutes: 120, groupSize: 1, notes: null } }));
      await render(<OfferCreate />); await settle();
      await fireEvent.changeText(screen.getByPlaceholderText('e.g. 80'), '40');
    }, () => screen.getByText('Send Offer')],
  ];
  /** The shared button of the short offer form has no such state: a press does nothing. */
  const isShut = (send: string, button: () => any) => { if (send !== 'createBuddyOffer') expect(shut(button())).toBe(true); };
  it.each(cases)('%s: shut while unknown, open again once it is known to be missing', async (_, send, find, open, button) => {
    on(send).mockResolvedValue(unanswered);
    on(find).mockResolvedValue(undefined);
    await open();
    await press(button());
    expect(StyleSheet.flatten(screen.getByTestId('sent-check').parent!.props.style)?.flexDirection).not.toBe('row'); // above the button: beside it, a phone has no room for both
    isShut(send, button);
    await press(button());
    expect(on(send)).toHaveBeenCalledTimes(1);
    on(find).mockResolvedValue(null);
    await press(screen.getByText('Check again'));
    await lookToTheEnd();
    expect(screen.getByText(/Rumazi does not have your .*You can send it again/)).toBeTruthy();
    expect(on(send)).toHaveBeenCalledTimes(1);
    expect(shut(button())).toBe(false);
    await press(button());
    expect(on(send)).toHaveBeenCalledTimes(2);
  });
  it.each(cases)('%s: one that is stored after the first look is found, and the button never opens', async (_, send, find, open, button) => {
    on(send).mockResolvedValue(unanswered);
    on(find).mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValue('found-1');
    await open();
    await press(button());
    for (let look = 0; look < 2; look += 1) {
      expect(screen.getByText(/Checking whether your .* was sent/)).toBeTruthy();
      expect(screen.queryByText(/does not have/)).toBeNull();
      const there = () => screen.queryByText(/^Sending…$/) ?? button(); // an offer's button says so meanwhile
      isShut(send, there);
      await press(there());
      await lookAgain();
    }
    expect(screen.getByText(/was sent. You do not need to send it again/)).toBeTruthy();
    expect([on(send).mock.calls.length, on(find).mock.calls.length, pauses.length]).toEqual([1, 3, 0]);
  });
  it.each(cases)('%s: nobody looks any more once the page is gone', async (_, send, find, open, button) => {
    on(send).mockResolvedValue(unanswered);
    on(find).mockResolvedValue(null);
    await open();
    await press(button());
    await screen.unmount();
    await lookToTheEnd();
    expect(on(find)).toHaveBeenCalledTimes(2);
  });
  it('a booking request: another time is another booking once the first was found, and not before', async () => {
    on('createBooking').mockResolvedValue(unanswered);
    on('findSentBooking').mockResolvedValue(undefined);
    await fill();
    const button = () => screen.getByTestId('checkout-confirm-btn');
    await press(button());
    await press(screen.getByText('Select time')); await press(screen.getByTestId('pick-time'));
    expect([screen.queryByTestId('sent-check') !== null, shut(button())]).toEqual([true, true]); // still not known
    on('findSentBooking').mockResolvedValue('found-1');
    await press(screen.getByText('Check again'));
    expect(shut(button())).toBe(true);
    await press(screen.getByRole('button', { name: /10:00/ })); await press(screen.getByTestId('pick-time')); // the same time again
    expect(shut(button())).toBe(true);
    mockTime = '11:00';
    await press(screen.getByRole('button', { name: /10:00/ })); await press(screen.getByTestId('pick-time'));
    expect([screen.queryByTestId('sent-check'), shut(button())]).toEqual([null, false]);
  });
  it.each(cases)('%s: shut for good once it was found', async (_, send, find, open, button) => {
    on(send).mockResolvedValue(unanswered);
    on(find).mockResolvedValue('found-1');
    await open();
    await press(button());
    expect(screen.getByText(/was sent. You do not need to send it again/)).toBeTruthy();
    await press(button());
    expect(on(send)).toHaveBeenCalledTimes(1);
  });

  it('a suggestion: the next press looks for the first one instead of sending another', async () => {
    on('getDashboardRequests').mockResolvedValue(ok({ requests: [row({ status: 'pending' })] }));
    on('suggestChanges').mockResolvedValue(unanswered);
    await render(<Requests />); await settle();
    await press(screen.getByText('Suggest changes'));
    await press(screen.getByText('Send suggestion'));
    expect(alerts().at(-1)).toMatch(/^No reply yet: .*could not be checked/);
    on('getBookingChangeRequests').mockResolvedValue(stored(on('suggestChanges').mock.calls[0]![1], Date.now()));
    await press(screen.getByText('Suggest changes'));
    expect(alerts().at(-1)).toMatch(/^Suggestion sent/);
    expect(on('suggestChanges')).toHaveBeenCalledTimes(1);
  });

  it('a suggestion: an earlier one is not called sent, and what was typed can be sent again', async () => {
    on('getDashboardRequests').mockResolvedValue(ok({ requests: [row({ status: 'pending' })] }));
    on('suggestChanges').mockResolvedValue(unanswered);
    on('getBookingChangeRequests').mockResolvedValue(stored({ proposedDate: '2099-05-05', proposedTime: '08:00', proposedDurationH: 1 }, Date.now() - 600_000));
    await render(<Requests />); await settle();
    await press(screen.getByText('Suggest changes'));
    await fireEvent.changeText(screen.getByPlaceholderText('Explain the suggested change…'), 'Rain in the morning');
    await press(screen.getByText('Send suggestion'));
    expect(screen.getByText(/Checking whether your suggestion was sent/)).toBeTruthy();
    await press(screen.getByText('Suggest changes')); // neither a second form nor a second look
    expect([screen.queryByText('Send suggestion'), pauses.length, alerts()]).toEqual([null, 1, []]);
    await lookToTheEnd();
    expect(screen.queryByText(/Checking whether your suggestion was sent/)).toBeNull();
    expect(alerts()).toEqual([expect.stringMatching(/^Suggestion not sent/)]);
    await answerAlert('Send it again');
    expect(screen.getByDisplayValue('Rain in the morning')).toBeTruthy();
    on('getBookingChangeRequests').mockResolvedValue(stored({ ...on('suggestChanges').mock.calls[0]![1] }, Date.now() - 600_000));
    await press(screen.getByText('Send suggestion'));
    expect(alerts().at(-1)).toMatch(/^Not known yet: .*may be an earlier one/);
    await answerAlert('Open booking');
    expect(router.push).toHaveBeenCalledWith({ pathname: '/(rent-a-buddy)/booking/[id]', params: { id: 'bk-1' } });
    expect(alerts().join()).not.toMatch(/Suggestion sent/);
  });

  it('a suggestion that is looked for keeps only its own request shut, and an answer that is on its way all of them', async () => {
    const other = row({ id: 'bk-2', status: 'pending', city: 'Porto' });
    on('getDashboardRequests').mockResolvedValue(ok({ requests: [row({ status: 'pending' }), other] }));
    on('getBookingChangeRequests').mockResolvedValue({ ...ok({ changeRequests: [] }), serverMs: Date.now() });
    let answer!: (value: unknown) => void;
    on('suggestChanges').mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const open = () => ['Decline', 'Suggest changes', 'Accept'].map((label) => screen.getAllByRole('button', { name: label }).map((b) => !b.props.accessibilityState?.disabled && !b.props['aria-disabled']));
    await render(<Requests />); await settle();
    expect(open()).toEqual([[true, true], [true, true], [true, true]]);
    await press(screen.getAllByText('Suggest changes')[0]!);
    await press(screen.getByText('Send suggestion'));
    expect(open()).toEqual([[false, false], [false, false], [false, false]]);
    await act(async () => { answer(unanswered); }); await settle();
    expect(screen.getByText(/Checking whether your suggestion was sent/)).toBeTruthy();
    expect(open()).toEqual([[false, true], [false, true], [false, true]]);
    expect(screen.getAllByRole('button', { name: 'Accept' }).map((b) => StyleSheet.flatten(b.props.style).opacity ?? 1)).toEqual([0.45, 1]); // and it looks shut
    on('acceptBooking').mockResolvedValue(ok({ booking: other }));
    await press(screen.getAllByText('Accept')[1]!);
    expect(on('acceptBooking').mock.calls).toEqual([['bk-2']]);
    expect([screen.getAllByText('Accept').length, screen.queryByText(/Checking whether your suggestion was sent/) !== null]).toEqual([1, true]);
    await lookToTheEnd();
    expect(alerts().at(-1)).toMatch(/^Suggestion not sent/);
    expect(open()).toEqual([[true], [true], [true]]);
  });

  it.each([
    ['another suggestion', 'Suggest changes', 'Explain the suggested change…', 'Send suggestion'],
    ['a refusal', 'Decline', 'Tell us more (optional)…', null],
  ] as const)('a suggestion that did not arrive does not take the place of an open form: %s', async (_, button, field, send) => {
    on('getDashboardRequests').mockResolvedValue(ok({ requests: [row({ status: 'pending' }), row({ id: 'bk-2', status: 'pending', bookingDate: '2099-07-07', durationH: 5, city: 'Porto' })] }));
    on('suggestChanges').mockResolvedValue(unanswered);
    on('getBookingChangeRequests').mockResolvedValue({ ...ok({ changeRequests: [] }), serverMs: Date.now() });
    await render(<Requests />); await settle();
    const write = async (nth: number, message: string) => { await press(screen.getAllByText('Suggest changes')[nth]!); await fireEvent.changeText(screen.getByPlaceholderText('Explain the suggested change…'), message); };
    await write(0, 'Rain in the morning'); await press(screen.getByText('Send suggestion'));
    await press(screen.getAllByText(button)[1]!); if (!send) await press(screen.getByText('Other'));
    await fireEvent.changeText(screen.getByPlaceholderText(field), 'For the second one');
    await lookToTheEnd();
    expect([alerts(), calls()[0]![2]]).toEqual([[expect.stringMatching(/^Suggestion not sent: .*That suggestion is kept\. Send or close this form first, then press “Suggest changes” on the request for Monday, Jun 1 at 10:00.AM\. If you close the form, what you typed in it is lost\.$/)], undefined]);
    expect(screen.getByDisplayValue('For the second one')).toBeTruthy();
    if (!send) return;
    await press(screen.getByText(send));
    expect(on('suggestChanges').mock.calls[1]).toEqual(['bk-2', expect.objectContaining({ proposedDate: '2099-07-07', proposedDurationH: 5, proposedLocation: undefined, message: 'For the second one' })]);
    await lookToTheEnd(); await answerAlert('Not now');
    await press(screen.getAllByText('Suggest changes')[0]!);
    expect(screen.getByDisplayValue('Rain in the morning')).toBeTruthy();
    await press(screen.getByText(send));
    expect(on('suggestChanges').mock.calls[2]).toEqual(['bk-1', expect.objectContaining({ proposedDate: '2099-06-01', proposedDurationH: 2, proposedLocation: undefined, message: 'Rain in the morning' })]);
  });

  it('a suggestion that may be an earlier one offers nothing over an open form; and of two answers only the first opens one', async () => {
    on('getDashboardRequests').mockResolvedValue(ok({ requests: [row({ status: 'pending' }), row({ id: 'bk-2', status: 'pending', bookingDate: '2099-07-07', durationH: 5, city: 'Porto' })] }));
    on('suggestChanges').mockResolvedValue(unanswered);
    const none = { ...ok({ changeRequests: [] }), serverMs: Date.now() };
    on('getBookingChangeRequests').mockResolvedValue(none);
    await render(<Requests />); await settle();
    for (const [nth, message] of [[0, 'Rain in the morning'], [1, 'For the second one']] as const) {
      await press(screen.getAllByText('Suggest changes')[nth]!); await fireEvent.changeText(screen.getByPlaceholderText('Explain the suggested change…'), message); await press(screen.getByText('Send suggestion'));
    }
    await lookToTheEnd();
    const again = calls().map((c) => (c[2] as Array<{ text: string; onPress?: () => void }>).find((x) => x.text === 'Send it again')!.onPress!);
    expect(again).toHaveLength(2);
    await act(async () => { again[1]!(); });
    await act(async () => { again[0]!(); });
    expect(screen.getByDisplayValue('For the second one')).toBeTruthy();
    expect(alerts().at(-1)).toMatch(/^Another form is open: That suggestion is kept\. Send or close this form first, .* the request for Monday, Jun 1 at 10:00.AM\. If you close the form, what you typed in it is lost\.$/);

    await press(screen.getByText('Send suggestion')); // of the second; the first is opened while it is looked for
    await press(screen.getAllByText('Suggest changes')[0]!);
    on('getBookingChangeRequests').mockResolvedValue(stored({ ...on('suggestChanges').mock.calls[1]![1] }, Date.now() - 600_000));
    await lookToTheEnd();
    expect([alerts().at(-1), calls().at(-1)![2]]).toEqual([expect.stringMatching(/^Not known yet: .* may be an earlier one\. Send or close this form first, .* the request for Tuesday, Jul 7 at 10:00.AM\. If you close the form, what you typed in it is lost\.$/), undefined]);
    expect(screen.getByDisplayValue('Rain in the morning')).toBeTruthy();
  });

  it('a suggestion that may be an earlier one can be sent once more as it was typed', async () => {
    on('getDashboardRequests').mockResolvedValue(ok({ requests: [row({ status: 'pending' })] }));
    on('suggestChanges').mockResolvedValue(unanswered);
    on('getBookingChangeRequests').mockResolvedValue({ ...ok({ changeRequests: [] }), serverMs: Date.now() });
    await render(<Requests />); await settle();
    await press(screen.getByText('Suggest changes')); await fireEvent.changeText(screen.getByPlaceholderText('Explain the suggested change…'), 'Rain in the morning'); await press(screen.getByText('Send suggestion'));
    on('getBookingChangeRequests').mockResolvedValue(stored({ ...on('suggestChanges').mock.calls[0]![1] }, Date.now() - 600_000));
    await lookToTheEnd();
    expect(alerts().at(-1)).toMatch(/^Not known yet/);
    await answerAlert('Send another');
    expect(screen.getByDisplayValue('Rain in the morning')).toBeTruthy();
  });

  it.each([['message', 'Explain the suggested change…', 'Rain in the morning'], ['length', 'e.g. 3', '6']])('a suggestion that did not arrive is open again: closing it asks before its %s goes', async (_, field, words) => {
    on('getDashboardRequests').mockResolvedValue(ok({ requests: [row({ status: 'pending' })] }));
    on('suggestChanges').mockResolvedValue(unanswered);
    on('getBookingChangeRequests').mockResolvedValue({ ...ok({ changeRequests: [] }), serverMs: Date.now() });
    await render(<Requests />); await settle();
    await press(screen.getByText('Suggest changes'));
    await press(screen.getByLabelText('Close')); // the length and the place of the booking are nothing typed
    expect(alerts()).toEqual([]);
    await press(screen.getByText('Suggest changes'));
    await fireEvent.changeText(screen.getByPlaceholderText(field), words);
    await press(screen.getByText('Send suggestion'));
    await lookToTheEnd(); await answerAlert('Send it again');
    await press(screen.getByLabelText('Close'));
    expect(alerts().at(-1)).toMatch(/^Stop writing\?/);
    expect(screen.getByPlaceholderText(field).props.value).toBe(words);
    await answerAlert('Stop');
    await press(screen.getByText('Suggest changes'));
    expect(screen.getByPlaceholderText(field).props.value).not.toBe(words);
  });

  it('of two requests on one day the hour says which one is meant', async () => {
    on('getDashboardRequests').mockResolvedValue(ok({ requests: [row({ status: 'pending' }), row({ id: 'bk-2', status: 'pending', startTime: '15:30:00' }), row({ id: 'bk-3', status: 'pending', startTime: null })] }));
    on('suggestChanges').mockResolvedValue(unanswered);
    on('getBookingChangeRequests').mockResolvedValue({ ...ok({ changeRequests: [] }), serverMs: Date.now() });
    await render(<Requests />); await settle();
    for (const nth of [1, 2]) { await press(screen.getAllByText('Suggest changes')[nth]!); await press(screen.getByText('Send suggestion')); }
    await press(screen.getAllByText('Suggest changes')[0]!);
    await lookToTheEnd();
    expect(alerts().map((a) => /on the request for (.*?)\. If you close the form/.exec(a)?.[1])).toEqual([expect.stringMatching(/^Monday, Jun 1 at 3:30.PM$/), 'Monday, Jun 1']);
  });

  it.each([['Not known yet', true], ['Suggestion not sent', false]] as const)('a page that was left with an open form does not speak of the form: %s', async (title, older) => {
    on('getDashboardRequests').mockResolvedValue(ok({ requests: [row({ status: 'pending' }), row({ id: 'bk-2', status: 'pending' })] }));
    on('suggestChanges').mockResolvedValue(unanswered);
    on('getBookingChangeRequests').mockResolvedValue({ ...ok({ changeRequests: [] }), serverMs: Date.now() });
    await render(<Requests />); await settle();
    await press(screen.getAllByText('Suggest changes')[0]!); await press(screen.getByText('Send suggestion'));
    await press(screen.getAllByText('Suggest changes')[1]!);
    expect(screen.getByText('Send suggestion')).toBeTruthy();
    if (older) on('getBookingChangeRequests').mockResolvedValue(stored({ ...on('suggestChanges').mock.calls[0]![1] }, Date.now() - 600_000));
    await screen.unmount();
    await lookToTheEnd();
    expect(alerts()).toEqual([expect.stringMatching(new RegExp(`^${title}`))]);
    expect(alerts()[0]).not.toMatch(/form/);
    expect(((calls()[0]![2] ?? []) as Array<{ text: string }>).map((b) => b.text)).toEqual(older ? ['Not now', 'Open booking'] : []); // nothing here can open a form
  });

  it('a suggestion that is stored after the first look was sent; and one that never comes is told without the form when the page is gone', async () => {
    on('getDashboardRequests').mockResolvedValue(ok({ requests: [row({ status: 'pending' })] }));
    on('suggestChanges').mockResolvedValue(unanswered);
    on('getBookingChangeRequests').mockResolvedValue({ ...ok({ changeRequests: [] }), serverMs: Date.now() });
    const suggest = async () => { await render(<Requests />); await settle(); await press(screen.getByText('Suggest changes')); await press(screen.getByText('Send suggestion')); };
    await suggest();
    await screen.unmount();
    await lookToTheEnd();
    expect(alerts()).toEqual([expect.stringMatching(/^Suggestion not sent/)]);
    expect(calls()[0]![2]).toBeUndefined();
    await suggest();
    on('getBookingChangeRequests').mockResolvedValue(stored(on('suggestChanges').mock.calls[1]![1], Date.now()));
    await lookAgain();
    expect(alerts().slice(1)).toEqual([expect.stringMatching(/^Suggestion sent/)]);
    expect(on('suggestChanges')).toHaveBeenCalledTimes(2);
  });

  it.each(cases)('%s: one that may be an earlier one is not called sent, and the person looks', async (_, send, find, open, button) => {
    on(send).mockResolvedValue(unanswered);
    on(find).mockResolvedValue({ like: 'old-1' });
    await open();
    await press(button());
    expect(screen.getByText(/It is not known whether your .* was sent.*may be an earlier one/)).toBeTruthy();
    expect(screen.queryByText(/You do not need to send it again/)).toBeNull();
    await press(button());
    expect(on(send)).toHaveBeenCalledTimes(1);
    await press(screen.getByText('Open it'));
    expect(router.push).toHaveBeenCalledTimes(1);
    expect(router.replace).not.toHaveBeenCalled(); // the form is still needed
    await press(screen.getByText('Let me send another one'));
    await press(button());
    expect(on(send)).toHaveBeenCalledTimes(2);
  });

  it.each(cases)('%s: what is looked for is what was sent, from the time it was sent', async (_, send, find, open, button) => {
    const before = Date.now();
    on(send).mockResolvedValue(unanswered);
    await open();
    await press(button());
    const at = on(find).mock.calls[0]!.at(-1);
    expect(at).toBeGreaterThanOrEqual(before);
    expect(at).toBeLessThanOrEqual(Date.now());
  });

  it('a request to Buddies: "sent" is said of the form that was sent, not of an edited one', async () => {
    on('createRequest').mockResolvedValue(unanswered);
    on('findSentRequest').mockResolvedValue('found-1');
    await cases[1]![3]();
    await press(screen.getByText('Post Request'));
    expect(screen.getByText(/was sent. You do not need/)).toBeTruthy();
    await fireEvent.changeText(screen.getByPlaceholderText(/Describe what you're looking for/), 'Another evening'); await settle();
    expect(screen.queryByTestId('sent-check')).toBeNull();
    await press(screen.getByText('Post Request'));
    expect(on('createRequest')).toHaveBeenCalledTimes(2);
    expect(on('createRequest').mock.calls[1]![0]).toMatchObject({ notes: 'Another evening' });
  });

  it('a package: found in the list, it is not saved again', async () => {
    on('getDashboardPackages').mockResolvedValueOnce(ok({ packages: [] })).mockResolvedValue(ok({ packages: [{ id: 'p1', title: 'Night market', category: 'food', durationH: 2, maxGroup: 4, priceUsd: 60, isActive: true, stops: [] }] }));
    on('createPackage').mockResolvedValue(unanswered);
    await render(<Packages />); await settle();
    await press(screen.getAllByText(/(Create|Add|New).*package/i).at(-1)!);
    await fireEvent.changeText(screen.getByPlaceholderText('e.g. Bangkok Night Market Tour'), 'Night market');
    await fireEvent.changeText(screen.getByPlaceholderText('e.g. 60'), '60');
    await press(screen.getByText('Save package'));
    expect(on('createPackage')).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Save package')).toBeNull();
    expect(screen.getByText('Night market')).toBeTruthy();
  });
});

it('an add-on that Rumazi does not have can be saved again, and one that could not be looked for is said to be unknown', async () => {
  on('getDashboardAddons').mockResolvedValueOnce(ok({ addons: [] }));
  on('createAddon').mockResolvedValue(unanswered);
  await render(<Addons />); await settle();
  await press(screen.getAllByText(/(Create|Add|New).*add-on/i).at(-1)!);
  await fireEvent.changeText(screen.getByPlaceholderText('e.g. VIP Club Access'), 'Pickup');
  await fireEvent.changeText(screen.getByPlaceholderText('e.g. 20'), '20');
  await press(screen.getByText('Save add-on'));
  expect(alerts().at(-1)).toMatch(/^No reply yet: .*could not be checked/);
  on('getDashboardAddons').mockResolvedValue(ok({ addons: [] }));
  await press(screen.getByText('Save add-on'));
  await lookToTheEnd();
  expect(alerts().at(-1)).toMatch(/^No reply yet: Rumazi does not have this add-on/);
  expect(on('createAddon')).toHaveBeenCalledTimes(2);
});

describe('what the server takes once', () => {
  it('the waitlist says that it is safe to press again', async () => {
    on('joinWaitlist').mockResolvedValue(unanswered);
    await render(<Waitlist />); await settle();
    await press(screen.getByText('Which city are you visiting?')); await press(screen.getByTestId('pick-place'));
    await press(screen.getByText('Notify me when a Buddy is matched'));
    expect(alerts()).toEqual([expect.stringMatching(/^No reply yet/)]);
    expect(screen.queryByRole('header', { name: "We'll find you a Buddy" })).toBeNull();
    expect(on('joinWaitlist')).toHaveBeenCalledTimes(1);
  });

  it('the waitlist takes over what the Match quiz asked: city, budget and answers', async () => {
    mockHandedOver = { city: 'Lisbon', budget: '40', notes: 'From Match quiz: food · slow' };
    try {
      on('joinWaitlist').mockResolvedValue({ ok: true, data: { ok: true } });
      await render(<Waitlist />); await settle();
      await press(screen.getByText('Notify me when a Buddy is matched'));
      expect(on('joinWaitlist').mock.calls.at(-1)).toEqual(['Lisbon', undefined, undefined, expect.objectContaining({ budgetUsd: 40, notes: 'From Match quiz: food · slow' })]);
    } finally { mockHandedOver = {}; }
  });

  it('the waitlist sends the budget that was chosen', async () => {
    on('joinWaitlist').mockResolvedValue({ ok: true, data: { ok: true } });
    await render(<Waitlist />); await settle();
    await press(screen.getByText('Which city are you visiting?')); await press(screen.getByTestId('pick-place'));
    await press(screen.getByText('$20 to $40/hr'));
    await press(screen.getByText('Notify me when a Buddy is matched'));
    expect(on('joinWaitlist').mock.calls[0][3]).toMatchObject({ budgetUsd: 40 });
    expect(screen.getByText(/You can leave the waitlist under My bookings/)).toBeTruthy();
  });

  it('the "available now" switch of the calendar shows what the server holds', async () => {
    on('getAvailabilitySettings').mockResolvedValue(ok({ settings: {} }));
    on('getMyBuddyProfile').mockResolvedValueOnce(ok({ profile: { availableNow: false } })).mockResolvedValue(ok({ profile: { availableNow: true } }));
    on('setAvailableNow').mockResolvedValue(unanswered);
    await render(<Calendar />); await settle();
    await press(screen.getByText('Turn On'));
    expect(on('setAvailableNow')).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Turn Off')).toBeTruthy();
    expect(alerts()).toEqual([expect.stringMatching(/shows what is saved now/)]);
  });

  it('the layover declaration reads the profile again', async () => {
    on('updateOffer').mockResolvedValue(unanswered);
    const saved = jest.fn();
    await render(<LayoverSpecialistDeclaration categories={['city'] as never} onSaved={saved} />);
    await fireEvent(screen.getByLabelText('Offer layover specialist services'), 'valueChange', true); await settle();
    expect(saved).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert')).toHaveTextContent(/may or may not/);
  });

  async function rate() {
    await render(<Review />); await settle();
    const stars = (node: any): any[] => (!node?.props ? [] : [...(node.props.onClick ? [node] : []), ...(node.children ?? []).flatMap(stars)]);
    await press(stars(screen.container)[1]);
  }
  it('a review that arrived is shown as received, one that did not can be submitted again', async () => {
    on('submitReview').mockResolvedValue(unanswered);
    await rate();
    await press(screen.getByText(/^Submit/));
    expect(alerts()).toEqual([expect.stringMatching(/^No reply yet: .*may or may not have been received/)]);
    on('getReviewRight').mockResolvedValue(ok({ reviews: [{ id: 'r', authored: true }] }));
    await press(screen.getByText(/^Submit/));
    expect(screen.getByRole('header', { name: 'Thank you for your review!' })).toBeTruthy();
    expect(alerts()).toHaveLength(1);
  });

  it('offers no anonymous review and sends no such wish: the other person sees whose it is', async () => {
    on('submitReview').mockResolvedValue(ok({ review: null }));
    await rate();
    expect(screen.queryByText(/anonym/i)).toBeNull();
    expect(screen.queryByText('Public')).toBeNull();
    expect(screen.getByText(/The other person on the booking can see that it is from you\./)).toBeTruthy();
    await press(screen.getByText(/^Submit/));
    const [id, sent] = on('submitReview').mock.calls[0]!;
    expect([id, Object.keys(sent).filter((key) => /public|anonym/i.test(key)), sent.rating > 0]).toEqual(['bk-1', [], true]);
  });

  it.each([
    ['verified_segment_required', /meeting that was confirmed in the app and a service that took place/],
    ['already_reviewed', /already reviewed this booking/],
    ['precondition_unavailable', /nothing was changed\. Please try again in a moment/],
  ])('a review refused with %s says why', async (error, words) => {
    on('submitReview').mockResolvedValue({ ok: false, error });
    await rate();
    await press(screen.getByText(/^Submit/));
    expect(alerts()).toEqual([expect.stringMatching(words)]);
    expect(alerts()[0]).not.toMatch(/on our side/);
    expect(screen.queryByRole('header', { name: 'Thank you for your review!' })).toBeNull();
  });

  it.each([[true, 'the first one arrived'], [false, 'CONTROL: there was one before']])('"already reviewed" after a press without an answer: %s, %s', async (after) => {
    if (after) on('submitReview').mockResolvedValueOnce(unanswered);
    on('submitReview').mockResolvedValue({ ok: false, error: 'already_reviewed' });
    await rate();
    if (after) await press(screen.getByText(/^Submit/)); // the reviews cannot be read either
    await press(screen.getByText(/^Submit/));
    expect(screen.queryByRole('header', { name: 'Thank you for your review!' }) !== null).toBe(after);
    expect(alerts()).toEqual([expect.stringMatching(after ? /^No reply yet/ : /^There was a problem/)]);
  });

  it('a proposal that could not be checked was not accepted', async () => {
    on('getRequest').mockResolvedValue(ok({ request: { id: 'req-1', city: 'Porto', category: 'food', durationMinutes: 60, status: 'open', expiresAt: '2099-01-01T00:00:00Z' } }));
    on('getRequestOffers').mockResolvedValue(ok({ offers: [{ id: 'a', requestId: 'req-1', proposedPriceUsd: 40, depositAmountUsd: 0, cashBalanceUsd: 0, meetupLocation: 'Rossio', includedServices: [], addonsOffered: [], paymentMode: 'full_in_app', expiresAt: '2099-01-01T00:00:00Z', status: 'pending', createdAt: '' }] }));
    await render(<Offers />); await settle();
    await press(screen.getByText(/^(Accept|Review)/));
    expect(alerts()).toEqual([expect.stringMatching(/nothing was accepted/)]);
    expect(router.push).not.toHaveBeenCalled();
    on('declineOffer').mockResolvedValue(unanswered);
    const before = on('getRequestOffers').mock.calls.length;
    await press(screen.getByText(/^Decline/));
    if ((calls().at(-1)![2] ?? []).length) await answerAlert(/^Decline/);
    expect(alerts().at(-1)).toMatch(/^No reply yet/);
    expect(on('getRequestOffers').mock.calls.length).toBeGreaterThan(before);
  });

  it('an accepted booking request: the list is read again, nothing is sent twice', async () => {
    on('getDashboardRequests').mockResolvedValueOnce(ok({ requests: [row({ status: 'pending' })] })).mockResolvedValue(ok({ requests: [] }));
    on('acceptBooking').mockResolvedValue(unanswered);
    await render(<Requests />); await settle();
    await press(screen.getByText('Accept'));
    if (calls().length && (calls().at(-1)![2] ?? []).length) await answerAlert(/accept/i);
    expect(on('acceptBooking')).toHaveBeenCalledTimes(1);
    expect(on('getDashboardRequests')).toHaveBeenCalledTimes(2);
    expect(alerts().at(-1)).toMatch(/^No reply yet: .*still in this list/);
    expect(screen.queryByText('Accept')).toBeNull();
  });

  it('a started session: the list is read again', async () => {
    on('listMyBuddySessions').mockResolvedValue(ok([row({ status: 'scheduled' })]));
    on('startBooking').mockResolvedValue(unanswered);
    await render(<Sessions />); await settle();
    await press(screen.getByTestId('session-start-bk-1'));
    await answerAlert('Start session');
    expect(on('startBooking')).toHaveBeenCalledTimes(1);
    expect(on('listMyBuddySessions')).toHaveBeenCalledTimes(2);
    expect(alerts().at(-1)).toMatch(/^No reply yet: .*may or may not have started/);
  });

  it('a Buddy who may have been removed from the saved ones: the list is read again', async () => {
    on('getMySavedBuddies').mockResolvedValue(ok({ saved: [buddy] }));
    on('unsaveBuddy').mockResolvedValue(unanswered);
    await render(<Saved />); await settle();
    await press(screen.getByText(/^(Remove|Unsave)/));
    if (calls().length) await answerAlert(/remove|unsave/i);
    expect(on('unsaveBuddy')).toHaveBeenCalledTimes(1);
    expect(on('getMySavedBuddies')).toHaveBeenCalledTimes(2);
    expect(alerts().at(-1)).toMatch(/^No reply yet/);
  });
});

describe('safety', () => {
  it('bookings that could not be read are not "no active booking", and the alert goes out without one', async () => {
    await render(<Safety />); await settle();
    await press(screen.getByText('Emergency'));
    await answerAlert('Notify safety team');
    expect(alerts().at(-1)).toMatch(/^No reply yet: Rumazi did not answer.*emergency services/);
    expect(on('feelUnsafe')).toHaveBeenCalledWith(null, 'Emergency button pressed from Safety Tools.');
  });
});

it.each([
  ['an add-on', Addons, 'getDashboardAddons', 'createAddon', 'addons', /(Create|Add|New).*add-on/i, 'e.g. VIP Club Access', 'e.g. 20', 'Save add-on'],
  ['a package', Packages, 'getDashboardPackages', 'createPackage', 'packages', /(Create|Add|New).*package/i, 'e.g. Bangkok Night Market Tour', 'e.g. 60', 'Save package'],
] as const)('%s that is stored after the first look is not saved twice, and its answer leaves another form alone', async (_, Page, read, create, list, add, title, price, save) => {
  on(read).mockResolvedValue(ok({ [list]: [] }));
  on(create).mockResolvedValue(unanswered);
  await render(<Page />); await settle();
  const fill = async (name: string) => {
    await press(screen.getAllByText(add).at(-1)!);
    await fireEvent.changeText(screen.getByPlaceholderText(title), name);
    await fireEvent.changeText(screen.getByPlaceholderText(price), '20');
  };
  await fill('Pickup');
  await press(screen.getByText(save));
  await press(screen.getByText('Checking whether it was saved…'));
  expect([on(create).mock.calls.length, screen.queryByText(save), alerts()]).toEqual([1, null, []]);
  await act(async () => { for (let node: any = screen.getByPlaceholderText(title); node; node = node.parent) if (node.props.onRequestClose) { node.props.onRequestClose(); break; } });
  await fill('Another one');
  on(read).mockResolvedValue(ok({ [list]: [{ id: 'new-1', title: 'Pickup', category: 'food', durationH: 2, maxGroup: 4, priceUsd: 20, isActive: true, stops: [] }] }));
  await lookAgain();
  expect(screen.getByDisplayValue('Another one')).toBeTruthy();
  expect([on(create).mock.calls.length, alerts(), pauses.length]).toEqual([1, [], 0]);
  await press(screen.getByText(save));
  expect(on(create)).toHaveBeenCalledTimes(2);
});

it.each([
  ['an add-on', Addons, 'getDashboardAddons', 'createAddon', 'addons', /(Create|Add|New).*add-on/i, 'e.g. VIP Club Access', 'e.g. 20', 'Save add-on'],
  ['a package', Packages, 'getDashboardPackages', 'createPackage', 'packages', /(Create|Add|New).*package/i, 'e.g. Bangkok Night Market Tour', 'e.g. 60', 'Save package'],
] as const)('%s is saved once by a double press, before the button could change', async (_, Page, read, create, list, add, title, price, save) => {
  on(read).mockResolvedValue(ok({ [list]: [] }));
  on(create).mockReturnValue(new Promise(() => {}));
  await render(<Page />); await settle();
  await press(screen.getAllByText(add).at(-1)!);
  await fireEvent.changeText(screen.getByPlaceholderText(title), 'Pickup');
  await fireEvent.changeText(screen.getByPlaceholderText(price), '20');
  let node: any = screen.getByText(save);
  while (!node.props.onPress && !node.props.onClick) node = node.parent;
  const go = node.props.onPress ?? node.props.onClick;
  await act(async () => { go({ stopPropagation() {} }); go({ stopPropagation() {} }); });
  expect(on(create)).toHaveBeenCalledTimes(1);
});

describe('a package as the server reviews it', () => {
  const kept = { id: 'p1', title: 'Night market', description: null, category: 'food', durationH: 2, maxGroup: 4, priceUsd: 60, isActive: true, stops: [], meetupRules: null };
  it.each([['approved', 'Active'], ['pending', 'Under review'], ['disabled', 'Taken down']])('%s is shown as %s', async (adminReviewStatus, label) => {
    on('getDashboardPackages').mockResolvedValue(ok({ packages: [{ ...kept, adminReviewStatus }] }));
    await render(<Packages />); await settle();
    expect(screen.getByText(label)).toBeTruthy();
    expect(screen.queryAllByText(/cannot see or book it/)).toHaveLength(adminReviewStatus === 'approved' ? 0 : 1);
  });

  it('another service is checked again: said before it is saved, and shown afterwards', async () => {
    on('getDashboardPackages').mockResolvedValue(ok({ packages: [{ ...kept, adminReviewStatus: 'approved' }] }));
    on('updatePackage').mockResolvedValue(ok({ ok: true, adminReviewStatus: 'pending' }));
    await render(<Packages />); await settle();
    await press(screen.getByLabelText('Edit Night market'));
    expect(screen.queryByText(/checks a changed service again/)).toBeNull();
    await press(screen.getByText('Nightlife'));
    expect(screen.getByText(/checks a changed service again/)).toBeTruthy();
    await press(screen.getByText('Save package'));
    expect(on('updatePackage')).toHaveBeenCalledWith('p1', expect.objectContaining({ category: 'nightlife' }));
    expect(screen.getByText('Under review')).toBeTruthy();
  });

  it.each([['approved for four people', 4, 1], ['approved for a large group', 6, 0]])('more than four people, %s: a check is announced only where there is one', async (_, maxGroup, said) => {
    on('getDashboardPackages').mockResolvedValue(ok({ packages: [{ ...kept, maxGroup, adminReviewStatus: 'approved' }] }));
    on('updatePackage').mockResolvedValue(ok({ ok: true, ...(said ? { adminReviewStatus: 'pending' } : {}) }));
    await render(<Packages />); await settle();
    await press(screen.getByLabelText('Edit Night market'));
    expect(screen.queryByText(/for more than 4 people first/)).toBeNull();
    await press(screen.getByLabelText('One person more'));
    expect(screen.queryAllByText(/for more than 4 people first/)).toHaveLength(said);
    await press(screen.getByText('Save package'));
    expect(on('updatePackage')).toHaveBeenCalledWith('p1', expect.objectContaining({ maxGroup: maxGroup + 1 }));
    expect(screen.getByText(said ? 'Under review' : 'Active')).toBeTruthy();
  });
});
