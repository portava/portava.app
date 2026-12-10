import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import BuddyAppointments from '../appointments';
import {
  appointmentCriteria,
  findExactBuddies,
  getPublishedAppointments,
  type PublishedAppointment,
} from '../../../src/services/rentABuddy';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { back: jest.fn(), push: jest.fn() },
  useLocalSearchParams: () => ({}),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, left: 0, bottom: 0, right: 0 }),
}));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  appointmentCriteria: jest.fn(),
  findExactBuddies: jest.fn(),
  getPublishedAppointments: jest.fn(),
}));

const appointment = {
  market: 'Lisbon',
  service: 'city',
  place_id: 'station',
  start: 2_000_000_000,
  end: 2_000_003_600,
  radius_m: 500,
  party: 1,
  currency: 'USD',
  required: {},
  preferred: { 'lang:en': 3 },
  budget_minor: null,
  require_eta: false,
};
async function open(currency: string) {
  const request: PublishedAppointment = {
    termsDigest: 'digest',
    sourceVersion: 2,
    appointment: { ...appointment, currency },
  };
  jest
    .mocked(getPublishedAppointments)
    .mockResolvedValue({ ok: true, data: { appointments: [request], next: null } });
  jest
    .mocked(appointmentCriteria)
    .mockResolvedValue({ ok: true, data: { criteria: [{ key: 'lang:en', label: 'English' }] } });
  jest.mocked(findExactBuddies).mockResolvedValue({
    ok: true,
    data: {
      total: 1,
      snapshot: 'current',
      results: [
        {
          buddyId: 'buddy',
          displayName: 'Maria',
          scoreBp: 7889,
          quoteMinor: 4000,
          currency: 'USD',
          timeZone: 'UTC',
          meetingPlace: 'Station',
          arrivalKnown: false,
          features: { arrival: 5000, language: 10000, reliability: 8000 },
        },
      ],
    },
  });
  await render(<BuddyAppointments />);
  await fireEvent.press(await screen.findByText(/Lisbon · city · .*UTC/));
  return request;
}

it('shows the published factors and uses catalog labels for priority sorting', async () => {
  const request = await open('USD');
  await screen.findByText('Maria · 78.89% match');
  await fireEvent.press(screen.getByText('Why this match?'));
  expect(screen.getByText('Language fit · 100.00%')).toBeTruthy();
  expect(screen.getByText('Arrival margin unknown · scored at 50.00%.')).toBeTruthy();
  expect(screen.queryByText(/Expertise fit/)).toBeNull();
  expect(screen.getByText('Review offer')).toBeTruthy();
  await fireEvent.press(screen.getByText('Prioritize English'));
  expect(findExactBuddies).toHaveBeenLastCalledWith(request, 'priority', 'lang:en', 0, undefined);
  await screen.findByText('Maria · 78.89% match');
});

it('displays a foreign-currency quote in search without opening a mismatched checkout', async () => {
  await open('EUR');
  await screen.findByText('USD 40.00');
  expect(screen.queryByText('Review offer')).toBeNull();
});
