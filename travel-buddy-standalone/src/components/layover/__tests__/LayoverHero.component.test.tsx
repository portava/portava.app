/** The header of the layover page never sends a traveller out above an answer that keeps them in. */
import React from 'react';
import { render } from '@testing-library/react-native';
import { LayoverHero } from '../LayoverHero.tsx';

const AT = Date.parse('2027-03-01T04:00:00.000Z');
const props = {
  airport: { iataCode: 'HND', name: 'Tokyo Haneda Airport', city: 'Tokyo', country: 'Japan', timezone: 'Asia/Tokyo' },
  session: { status: 'active', wantsToLeave: true, arrivalTime: '2027-03-01T03:00:00.000Z', departureTime: '2027-03-01T11:00:00.000Z' },
  window: { tier: 'quick_city', tierLabel: 'Quick City', tierBlurb: 'You can make one focused trip out — pick something close.', usableMinutes: 181, hardReturnTime: '2027-03-01T07:00:00.000Z', overnight: false },
  localTimes: { arrivalLocal: '12:00', departureLocal: '20:00' },
  nowMs: AT,
} as unknown as Omit<React.ComponentProps<typeof LayoverHero>, 'verdict'>;

test('with a yes it shows what the clock allows', async () => {
  const view = await render(<LayoverHero {...props} verdict="yes" />);
  expect(view.getByText('Quick City')).toBeTruthy();
  expect(view.getByText(/^You can make one focused trip out/)).toBeTruthy();
});

test.each([['no', 'Airport only'], ['entry_unverified', 'Entry unconfirmed'], ['stay_airside', 'Airport only'], [undefined, 'Not confirmed']])(
  'with %p it does not, and keeps the time to head back', async (verdict, chip) => {
    const view = await render(<LayoverHero {...props} verdict={verdict} />);
    expect(view.getByText(chip as string)).toBeTruthy();
    expect(view.queryByText('Quick City')).toBeNull();
    expect(view.queryByText(/You can make one/)).toBeNull();
    expect(view.getByText('BACK BY')).toBeTruthy();
  });
