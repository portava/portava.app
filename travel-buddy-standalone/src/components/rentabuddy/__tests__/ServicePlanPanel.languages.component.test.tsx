/** Several bookings put together into one plan: the meeting place of each is stored in English and read in one's own language. */
import React from 'react';
import { inLanguage } from '../../../i18n/testing/inLanguage.ts';

jest.mock('../../../services/rentABuddy.ts', () => ({
  ...jest.requireActual('../../../services/rentABuddy.ts'), bookingServicePlans: jest.fn(), listMyBookings: jest.fn(),
}));

const PLACE = { en: 'Hotel lobby (your accommodation)', vi: 'Sảnh khách sạn (nơi bạn ở)' } as const;

describe.each(['en', 'vi'] as const)('a plan of several bookings in %s', (locale) => {
  const app = inLanguage(locale, () => ({
    ...(require('../ServicePlanPanel.tsx') as typeof import('../ServicePlanPanel.tsx')),
    api: jest.mocked(require('../../../services/rentABuddy.ts') as typeof import('../../../services/rentABuddy.ts')),
    tr: (require('../../../i18n/index.ts') as typeof import('../../../i18n/index.ts')).tr,
  }));

  it('names a suggested meeting place in this language, and a typed one as it was typed', async () => {
    const { ServicePlanPanel, api, tr, render, screen, fireEvent } = app();
    const booking = {
      id: 'booked', viewerIsTraveler: true, status: 'scheduled', timeZone: 'UTC', buddyId: 'one', travelerId: 't', tripId: null, city: 'Hanoi', groupSize: 1, category: 'city',
      bookingDate: '2040-07-01', startTime: '10:00', startsAt: '2040-07-01T10:00:00Z', durationH: 1, totalMinor: 4000, quoteVersion: 1, meetingPlace: 'Hotel lobby (your accommodation)',
    };
    const other = { ...booking, id: 'next', status: 'requested', buddyAccepted: false, bookingDate: '2040-07-02', startsAt: '2040-07-02T10:00:00Z', meetingPlace: 'The blue door' };
    api.bookingServicePlans.mockResolvedValue({ ok: true, data: [] });
    api.listMyBookings.mockResolvedValue({ ok: true, data: { bookings: [other] } } as never);
    await render(<ServicePlanPanel booking={booking as never} reload={jest.fn() as never} />);
    await fireEvent.press(await screen.findByText(tr('buddyHost.reviewMultipleBookingDates')));
    await fireEvent.press(await screen.findByText(new RegExp('^' + tr('common.select'))));
    expect(screen.getByText(new RegExp(PLACE[locale].replace(/[()]/g, '\\$&') + '$'))).toBeTruthy();
    expect(screen.getByText(/The blue door$/)).toBeTruthy();
  });
});
