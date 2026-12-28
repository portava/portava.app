/** A guide's forms in which only something was chosen (a day, a preset, a length) ask before that is dropped. */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => ({}),
  useFocusEffect: (effect: () => void | (() => void)) => require('react').useEffect(effect, [effect]),
}));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
let mockDay: (day: string) => void = () => {};
jest.mock('../../../src/components/selectors/GlobalCalendarPicker', () => ({
  ...jest.requireActual('../../../src/components/selectors/GlobalCalendarPicker'),
  GlobalCalendarPicker: (p: { onConfirm: (day: string) => void }) => { mockDay = p.onConfirm; return null; },
}));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  getDashboardRequests: jest.fn(), getDashboardPackages: jest.fn(), getDashboardAddons: jest.fn(), getBuddyBlockedDates: jest.fn(), getBookingChangeRequests: jest.fn(),
}));
import * as service from '../../../src/services/rentABuddy';
import Requests from '../buddy-dashboard/requests';
import Packages from '../buddy-dashboard/packages';
import Addons from '../buddy-dashboard/addons';

const ok = (data: unknown) => ({ ok: true, data }) as never;
const booking = { id: 'bk-1', buddyId: 'buddy-77', status: 'pending', bookingDate: '2099-07-04', startTime: '10:00:00', durationH: 3, city: 'Lisbon', category: 'food', totalPriceUsd: 90, groupSize: 1, meetingPlace: null };
let alert: jest.SpyInstance;
beforeEach(() => {
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.mocked(service.getDashboardRequests).mockResolvedValue(ok({ requests: [booking] }));
  jest.mocked(service.getDashboardPackages).mockResolvedValue(ok({ packages: [] }));
  jest.mocked(service.getDashboardAddons).mockResolvedValue(ok({ addons: [] }));
  jest.mocked(service.getBuddyBlockedDates).mockResolvedValue(ok({ blocked: [] }));
  jest.mocked(service.getBookingChangeRequests).mockResolvedValue(ok({ changeRequests: [] }));
});
afterEach(() => jest.restoreAllMocks());

it.each([
  ['another day for a request', Requests, () => screen.findByText(/^Suggest/), async () => { await act(async () => mockDay('2099-07-05')); }],
  ['the length of a package', Packages, () => screen.findByLabelText('Add a package'), async () => { await fireEvent.press(screen.getByLabelText('Half an hour more')); }],
  ['a preset add-on', Addons, () => screen.findByLabelText(/^Add an? add-on/), async () => { await fireEvent.press((await screen.findAllByText(/^\$\d+/))[0]!); }],
] as const)('%s', async (_name, Page, opener, choose) => {
  await render(<Page />);
  await fireEvent.press(await opener());
  await fireEvent.press(await screen.findByLabelText('Close'));
  expect(alert).not.toHaveBeenCalled();
  expect(screen.queryByLabelText('Close')).toBeNull();
  await fireEvent.press(await opener());
  await choose();
  await fireEvent.press(await screen.findByLabelText('Close'));
  expect(alert.mock.calls.map(([title]) => title)).toEqual(['Discard your changes?']);
  expect(screen.getByLabelText('Close')).toBeTruthy();
});
