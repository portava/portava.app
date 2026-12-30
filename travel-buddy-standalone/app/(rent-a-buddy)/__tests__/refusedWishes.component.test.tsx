/**
 * A request, a search for an appointment and an application that the server refuses: the person hears the reason, what
 * they typed stays, and where a page clears it they can go there. Nothing says that it was posted.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => ({ bookingDate: '2099-11-03' }),
  useFocusEffect: (effect: () => void | (() => void)) => require('react').useEffect(effect, [effect]),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
const mockChoice = (title: string, choose: (props: any) => void) => (props: any) =>
  props.visible ? require('react').createElement(require('react-native').Button, { title, onPress: () => { choose(props); props.onClose?.(); } }) : null;
jest.mock('../../../src/components/selectors/GlobalPlacePicker', () => ({
  ...jest.requireActual('../../../src/components/selectors/GlobalPlacePicker'),
  GlobalPlacePicker: (props: any) => mockChoice('Use station', (p) => p.onSelect({ canonicalId: 'station', name: 'Station', city: 'Lisbon', timezone: 'UTC', lat: 1, lng: 1 }))(props),
}));
jest.mock('../../../src/components/selectors/GlobalTimePicker', () => ({
  ...jest.requireActual('../../../src/components/selectors/GlobalTimePicker'),
  GlobalTimePicker: (props: any) => mockChoice('Use 09:00', (p) => p.onChange('09:00'))(props),
}));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  createRequest: jest.fn(), findSentRequest: jest.fn(), appointmentCriteria: jest.fn(), requestAppointmentInventory: jest.fn(),
}));
import { appointmentCriteria, createRequest, findSentRequest, requestAppointmentInventory } from '../../../src/services/rentABuddy';
import RequestBuddy from '../request-buddy';
import RequestAppointment from '../request-appointment';

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 0)); });
const press = async (words: string | RegExp) => { await fireEvent.press(screen.getByText(words)); await settle(); };
const alerts = () => jest.mocked(Alert.alert).mock.calls;

beforeEach(() => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.mocked(router.push).mockClear(); jest.mocked(router.replace).mockClear();
  jest.mocked(appointmentCriteria).mockResolvedValue({ ok: true, data: { criteria: [] } });
  for (const one of [createRequest, findSentRequest, requestAppointmentInventory]) jest.mocked(one as jest.Mock).mockReset();
});
afterEach(() => { jest.restoreAllMocks(); });

const REASONS: [string, string | undefined, RegExp][] = [
  ['verification_unavailable', undefined, /isn't open yet.*identity verification/],
  ['feature_disabled', 'disable_rab_bookings', /paused at the moment/],
  ['globally_paused', undefined, /paused at the moment/],
  ['city_not_available', undefined, /isn't open in this city yet/],
  ['access_limited', undefined, /Your account has a limit/],
  ['restrictions_unavailable', undefined, /couldn't check whether Rent a Buddy is open here/],
  ['age_requirement', undefined, /don't meet the age requirement/],
  ['age_verification_unavailable', undefined, /couldn't check your age just now/],
  ['location_unavailable', undefined, /isn't open for this place/],
];

describe('a posted request', () => {
  it.each(REASONS)('%s (%s) says why, and keeps the form', async (error, gate, words) => {
    jest.mocked(createRequest).mockResolvedValue({ ok: false, error, httpStatus: 403, ...(gate && { gate }) } as never);
    await render(<RequestBuddy />); await settle();
    await press('e.g. Tokyo, Barcelona…'); await press('Use station');
    await press('Post Request');
    const [title, text] = alerts().at(-1)!;
    expect(title).toBe('Request not posted');
    expect(text).toMatch(words);
    expect(text).toMatch(/What you entered is still here\./);
    expect(text).not.toMatch(/_|went wrong/);
    expect(screen.getByText('Lisbon')).toBeTruthy();
    expect(router.replace).not.toHaveBeenCalled();
    expect(findSentRequest).not.toHaveBeenCalled();
    await press('Post Request');
    expect(jest.mocked(createRequest).mock.calls[1]).toEqual(jest.mocked(createRequest).mock.calls[0]);
  });

  it('names the page that clears it, and opens it over the form', async () => {
    jest.mocked(createRequest).mockResolvedValue({ ok: false, error: 'verification_required', httpStatus: 403 } as never);
    await render(<RequestBuddy />); await settle();
    await press('e.g. Tokyo, Barcelona…'); await press('Use station'); await press('Post Request');
    const buttons = alerts().at(-1)![2]!;
    expect(buttons.map((one) => one.text)).toEqual(['Not now', 'Verify my ID']);
    buttons[1]!.onPress!();
    expect(router.push).toHaveBeenCalledWith('/profile/verification');
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('is posted as before where a booking could follow', async () => {
    jest.mocked(createRequest).mockResolvedValue({ ok: true, data: { request: { id: 'r1' } } } as never);
    await render(<RequestBuddy />); await settle();
    await press('e.g. Tokyo, Barcelona…'); await press('Use station'); await press('Post Request');
    expect(alerts().at(-1)![0]).toBe('Request Posted!');
  });
});

describe('a search for an appointment', () => {
  const send = async () => {
    await render(<RequestAppointment />); await settle();
    await press('Select public meeting place'); await press('Use station');
    await press('Select local time'); await press('Use 09:00');
    await press('Request matching offers');
  };
  it.each(REASONS)('%s (%s) says why, on the page', async (error, gate, words) => {
    jest.mocked(requestAppointmentInventory).mockResolvedValue({ ok: false, error, httpStatus: 403, ...(gate && { gate }) } as never);
    await send();
    expect(screen.getByText(words)).toBeTruthy();
    expect(screen.queryByText(/could not be recorded/)).toBeNull();
    expect(screen.getByText('Station')).toBeTruthy();
    expect(router.replace).not.toHaveBeenCalled();
  });
  it('offers the page that clears it, until the next try', async () => {
    jest.mocked(requestAppointmentInventory).mockResolvedValueOnce({ ok: false, error: 'verification_required', httpStatus: 403 } as never).mockResolvedValueOnce({ ok: false, error: 'globally_paused', httpStatus: 503 } as never);
    await send();
    await press('Verify my ID');
    expect(router.push).toHaveBeenCalledWith('/profile/verification');
    await press('Request matching offers');
    expect(screen.queryByText('Verify my ID')).toBeNull();
  });
  it('an error without a reason keeps its words', async () => {
    jest.mocked(requestAppointmentInventory).mockResolvedValue({ ok: false, error: 'invalid_flexible_window', httpStatus: 400 } as never);
    await send();
    expect(screen.getByText(/could not be recorded. Check the details/)).toBeTruthy();
  });
});
