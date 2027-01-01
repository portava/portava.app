import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import BuddyAppointments from '../appointments';
import {
  appointmentCriteria,
  findExactBuddies,
  getPublishedAppointments,
  getLaterBuddyTimes,
  type PublishedAppointment,
} from '../../../src/services/rentABuddy';

let mockParams: Record<string,string> = {};
beforeEach(() => { mockParams = {}; });
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { back: jest.fn(), push: jest.fn() },
  useLocalSearchParams: () => mockParams,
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
  getLaterBuddyTimes: jest.fn(), changeSlotAlert:jest.fn(), openSlotAlert:jest.fn(), listSlotAlerts:jest.fn(),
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
  await fireEvent.press(await screen.findByRole('button', { name: /Lisbon · city · .*UTC/ }));
  return request;
}

it('shows the published factors and uses catalog labels for priority sorting', async () => {
  const request = await open('USD');
  await screen.findByText('78.89% match');
  expect(screen.getByText('Maria')).toBeTruthy();
  await fireEvent.press(screen.getByText('Why this match?'));
  expect(screen.getByText('Language fit · 100.00%')).toBeTruthy();
  expect(screen.getByText('Arrival margin unknown · scored at 50.00%.')).toBeTruthy();
  expect(screen.queryByText(/Expertise fit/)).toBeNull();
  expect(screen.getByText('Review offer')).toBeTruthy();
  await fireEvent.press(screen.getByText('Prioritize English'));
  expect(findExactBuddies).toHaveBeenLastCalledWith(request, 'priority', 'lang:en', 0, undefined);
  await screen.findByText('78.89% match');
  expect(screen.getByText('Maria')).toBeTruthy();
});

it('displays a foreign-currency quote in search without opening a mismatched checkout', async () => {
  await open('EUR');
  await screen.findByText('USD 40.00');
  expect(screen.queryByText('Review offer')).toBeNull();
});

it('keeps the original results and opens only the explicitly reviewed later quote', async () => {
  mockParams = { buddyId: 'buddy', tripId: 'trip' };
  const original = await open('USD');
  const later = { ...original, termsDigest: 'later', sourceVersion: 7, appointment: {
    ...original.appointment, start: original.appointment.start + 86400, end: original.appointment.end + 86400,
  } };
  const match = { buddyId: 'buddy', displayName: 'Maria', scoreBp: 7889, quoteMinor: 4200, currency: 'USD',
    timeZone: 'UTC', meetingPlace: 'Station', arrivalKnown: true, features: {} };
  jest.mocked(getLaterBuddyTimes).mockResolvedValueOnce({ ok: true, data: { options: [], next: 'page2' } })
    .mockResolvedValueOnce({ ok: true, data: { options: [{ request: later, match, validUntil: Math.floor(Date.now()/1000)+60 }], next: null } });
  await fireEvent.press(screen.getByText('Find later times for this Buddy'));
  expect(getLaterBuddyTimes).toHaveBeenCalledWith('buddy', original, undefined);
  await fireEvent.press(await screen.findByText('Check more published times'));
  expect(getLaterBuddyTimes).toHaveBeenLastCalledWith('buddy', original, 'page2');
  expect(await screen.findByText('USD 42.00')).toBeTruthy();
  expect(screen.getByText('USD 40.00')).toBeTruthy();
  const { router } = require('expo-router');
  await fireEvent.press(screen.getByText('Review later offer'));
  expect(router.push).toHaveBeenLastCalledWith(expect.objectContaining({ params: expect.objectContaining({
    buddyId: 'buddy', tripId: 'trip', marketCity: 'Lisbon', exactDigest: 'later', exactSourceVersion: '7', exactPriceMinor: '4200',
  }) }));
  await fireEvent.press(screen.getByText('Review offer'));
  expect(router.push).toHaveBeenLastCalledWith(expect.objectContaining({ params: expect.objectContaining({ exactDigest: 'digest' }) }));
});

it('keeps the slot alert separate from booking and refuses a stale inbox link',async()=>{
  mockParams={buddyId:'buddy',alertId:'watch'};
  const rab=require('../../../src/services/rentABuddy'),{router}=require('expo-router');
  router.push.mockClear();
  rab.changeSlotAlert.mockResolvedValue({ok:true,data:{watchId:'watch'}});
  rab.openSlotAlert.mockResolvedValue({ok:false,error:'inventory_refresh_required'});
  await open('USD');
  await fireEvent.press(screen.getByText('Alert me about this Buddy at the original time'));
  expect(rab.changeSlotAlert).toHaveBeenCalledWith('watch','buddy','digest',2);
  await fireEvent.press(screen.getByText('Review the alerted appointment'));
  expect(await screen.findByText('This slot is no longer verified. Check the current appointments.')).toBeTruthy();
  expect(router.push).not.toHaveBeenCalled();
});

it('displays partial publication for the selected window without mixing other requests',async()=>{
  mockParams={requested:'1',occurrences:'picked,pending'};
  jest.mocked(appointmentCriteria).mockResolvedValue({ok:true,data:{criteria:[]}});
  jest.mocked(getPublishedAppointments).mockResolvedValue({ok:true,data:{appointments:[
    {termsDigest:'picked',sourceVersion:2,appointment},
    {termsDigest:'unrelated',sourceVersion:2,appointment:{...appointment,market:'Another market'}},
  ],next:null}});
  await render(<BuddyAppointments/>);
  expect(await screen.findByText('Published results for 1 of 2 requested starts. Refresh to check the others.')).toBeTruthy();
  expect(screen.queryByText(/Another market/)).toBeNull();
});

it('a new alert without an answer is not called failed, and matches stay when more could not be loaded', async () => {
  mockParams = { buddyId: 'buddy' };
  const rab = require('../../../src/services/rentABuddy');
  rab.changeSlotAlert.mockReset().mockResolvedValue({ ok: false, error: 'no_answer', transportFailed: true });
  await open('USD');
  await fireEvent.press(screen.getByText('Alert me about this Buddy at the original time'));
  expect(await screen.findByText(/may or may not/)).toBeTruthy();
  expect(screen.queryByText(/could not be saved/)).toBeNull();
  expect(rab.changeSlotAlert).toHaveBeenCalledTimes(1);
  expect(screen.getByText('USD 40.00')).toBeTruthy();
});
