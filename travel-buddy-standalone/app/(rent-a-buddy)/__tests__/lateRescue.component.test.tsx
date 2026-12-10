import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react-native';
import { router } from 'expo-router';
import { LateRescuePanel } from '../../../src/components/rentabuddy/LateRescuePanel';
import {
  getLateRescue,
  changeLateRescue,
  type BuddyBooking,
  type LateRescue,
} from '../../../src/services/rentABuddy';
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn() } }));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  getLateRescue: jest.fn(),
  changeLateRescue: jest.fn(),
}));
const booking = {
  id: 'original',
  viewerIsTraveler: true,
  status: 'scheduled',
  startsAt: new Date(Date.now() - 60000).toISOString(),
  durationH: 2,
  totalUsd: 80,
  category: 'city',
  groupSize: 2,
  timeZone: 'UTC',
} as BuddyBooking;
const start = Math.floor(Date.now() / 1000) + 600;
const report: LateRescue = {
  outcome: 'waiting',
  revision: 2,
  generation: 1,
  eta: null,
  finish: new Date((start + 6600) * 1000).toISOString(),
  cutoff: new Date((start + 300) * 1000).toISOString(),
  options: [
    {
      buddyId: 'next',
      name: 'Maria',
      scoreBp: 8200,
      totalMinor: 4000,
      start,
      reviewBy: start - 120,
      end: start + 3600,
      termsDigest: 'digest',
      meetingPlace: 'Station',
      timeZone: 'UTC',
    },
  ],
};
beforeEach(() => jest.clearAllMocks());
it('shows the changed duration and amount before checkout and keeps the assignment while comparing', async () => {
  jest.mocked(getLateRescue).mockResolvedValue({ ok: true, data: report });
  await render(<LateRescuePanel booking={booking} reload={jest.fn()} />);
  await fireEvent.press(await screen.findByText('Compare revised offers'));
  expect(screen.getByText('Arrival time unknown')).toBeTruthy();
  const offer = await screen.findByText(/Maria.*60 min.*USD 40.00.*original USD 80.00/);
  expect(changeLateRescue).not.toHaveBeenCalled();
  await fireEvent.press(offer);
  expect(router.push).toHaveBeenCalledWith(
    expect.objectContaining({
      params: expect.objectContaining({
        rescueId: 'original',
        rescueRevision: '2',
        exactDuration: '3600',
        exactDigest: 'digest',
      }),
    }),
  );
});
it('shows release or refund status after offline closure', async () => {
  jest.mocked(getLateRescue).mockResolvedValue({
    ok: true,
    data: { ...report, outcome: 'closed', financeState: 'released', options: [] },
  });
  await render(<LateRescuePanel booking={{ ...booking, status: 'cancelled' }} reload={jest.fn()} />);
  expect(await screen.findByText(/unpaid obligation was cleared/)).toBeTruthy();
  expect(screen.queryByText('Compare revised offers')).toBeNull();
});

it('shows how much service fits at the reported ETA', async () => {
  const eta = start + 120;
  jest
    .mocked(getLateRescue)
    .mockResolvedValue({
      ok: true,
      data: {
        ...report,
        eta: new Date(eta * 1000).toISOString(),
        finish: new Date((eta + 1800) * 1000).toISOString(),
      },
    });
  await render(<LateRescuePanel booking={booking} reload={jest.fn()} />);
  expect(
    await screen.findByText(/At the reported arrival, 30 minutes remain.*120-minute service.*no longer fits/),
  ).toBeTruthy();
});

it('lets the traveler shorten the firm return and stamps the reviewed case revision', async () => {
  jest.mocked(getLateRescue).mockResolvedValue({ ok: true, data: report });
  jest.mocked(changeLateRescue).mockResolvedValue({ ok: true, data: { ok: true } });
  await render(<LateRescuePanel booking={booking} reload={jest.fn()} />);
  await fireEvent.changeText(await screen.findByLabelText('Minutes until required return'), '5');
  const before = Date.now();
  await fireEvent.press(screen.getByText('Set earlier return'));
  const call = jest.mocked(changeLateRescue).mock.calls[0]!;
  expect(call.slice(0, 4)).toEqual(['original', 'shorten', 1, 2]);
  expect(Date.parse(call[4]!)).toBeGreaterThanOrEqual(before + 300000);
  expect(Date.parse(call[4]!)).toBeLessThanOrEqual(Date.now() + 300000);
});
