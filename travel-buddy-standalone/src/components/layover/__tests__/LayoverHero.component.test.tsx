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
    expect(view.getByText('Back by')).toBeTruthy();
  });

// The large number runs out at the instant of "Back by". A label that says "head back" would send somebody off at zero, too late.
test('the large number counts to being back, not to setting off', async () => {
  const view = await render(<LayoverHero {...props} verdict="yes" />);
  expect(view.getByText('Time until you must be back')).toBeTruthy();
  expect(view.queryByText(/must head back/)).toBeNull();
  expect(view.getAllByText('3h').length).toBeGreaterThan(0);
});

// Past the hour there is nothing left of it: the largest number must not go on with the time to the departure.
test('past the return time it says to head back, not how long until the flight', async () => {
  const late = Date.parse('2027-03-01T07:20:00.000Z');
  const window = { ...(props as any).window, usableMinutes: 0 };
  const view = await render(<LayoverHero {...props} window={window} nowMs={late} verdict="yes" due />);
  expect(view.getByText('Head back now')).toBeTruthy();
  expect(view.queryByText(/You can make one/)).toBeNull();
  expect(view.queryByText(/Time until departure/)).toBeNull();
  expect(view.queryByText('3h 40m')).toBeNull();
});

// "I'm back at the airport" has been reported. The hour to be back by has done its work, and what counts is the flight.
test('back at the airport past the return time it counts to the flight and sends nobody back', async () => {
  const late = Date.parse('2027-03-01T07:20:00.000Z');
  const session = { ...(props as any).session, status: 'returning' };
  const view = await render(<LayoverHero {...props} session={session} nowMs={late} verdict="yes" due back />);
  expect(view.queryByText('Head back now')).toBeNull();
  expect(view.getByText('Time until departure')).toBeTruthy();
  expect(view.getAllByText('3h 40m').length).toBeGreaterThan(0);
});

test('when the flight has gone it does not send anybody back either, and offers no trip out', async () => {
  const gone = Date.parse('2027-03-01T11:05:00.000Z');
  const view = await render(<LayoverHero {...props} nowMs={gone} verdict="yes" due />);
  expect(view.getByText('Departed')).toBeTruthy();
  expect(view.queryByText('Head back now')).toBeNull();
  expect(view.queryByText(/You can make one/)).toBeNull();
});

test('on the way back it offers no trip out, also with hours in hand', async () => {
  const session = { ...(props as any).session, status: 'returning' };
  const view = await render(<LayoverHero {...props} session={session} verdict="yes" />);
  expect(view.getByText('Back by')).toBeTruthy();
  expect(view.queryByText(/You can make one/)).toBeNull();
});

// Somebody who hears of a delay at the gate finds the way to report it under the flight times, wherever the clock counts to.
test('the short way to a changed flight stands under the flight times', async () => {
  const { Text } = require('react-native');
  const view = await render(<LayoverHero {...props} verdict="yes" flightNews={<Text>The short way</Text>} />);
  const said = JSON.stringify(view.toJSON());
  expect(said.indexOf('The short way')).toBeGreaterThan(said.indexOf('Departure'));
  expect(said.indexOf('The short way')).toBeLessThan(said.indexOf('You can make one'));
});

test('back at the airport and after the end it offers no trip out, and the hour that has passed is no order', async () => {
  const back = await render(<LayoverHero {...props} verdict="yes" back />);
  expect(back.getByText('If you go out again, you have')).toBeTruthy();
  expect(back.queryByText('Time until you must be back')).toBeNull(); // they are back
  expect(back.queryByText(/You can make one/)).toBeNull();
  await back.unmount();
  const ended = await render(<LayoverHero {...props} session={{ ...(props as any).session, status: 'completed' }} verdict="yes" />);
  expect(ended.queryByText(/You can make one/)).toBeNull();
  await ended.unmount();
  const late = await render(<LayoverHero {...props} nowMs={Date.parse('2027-03-01T07:20:00.000Z')} verdict="yes" due />);
  expect(late.getByText('You had to be back by')).toBeTruthy();
  expect(late.queryByText('Back by')).toBeNull();
});

test('a cancelled flight has no time until it departs, and the return hour keeps the clock while it counts', async () => {
  const stay = { ...props, session: { ...(props as any).session, wantsToLeave: false } } as typeof props;
  const off = await render(<LayoverHero {...stay} verdict="yes" off />);
  expect(off.getByText('Your flight is recorded as')).toBeTruthy();
  expect(off.getAllByText('Cancelled').length).toBeGreaterThan(0);
  expect(off.queryByText('Time until departure')).toBeNull();
  expect(off.queryByText('Departure')).toBeNull(); // nor on the line below
  await off.unmount();
  const out = await render(<LayoverHero {...props} verdict="yes" off />);
  expect(out.getByText('Time until you must be back')).toBeTruthy();
  expect(out.getAllByText('3h').length).toBeGreaterThan(0);
});

test('with a delay recorded nothing has departed at the hour we have: out it says to head back, and back it says delayed', async () => {
  const gone = Date.parse('2027-03-01T11:05:00.000Z');
  const out = await render(<LayoverHero {...props} nowMs={gone} verdict="no" due late />);
  expect(out.getByText('Head back now')).toBeTruthy();
  expect(out.queryByText('Departed')).toBeNull();
  await out.unmount();
  const back = await render(<LayoverHero {...props} nowMs={gone} verdict="no" due late back />);
  expect(back.getByText('Delayed')).toBeTruthy();
  expect(back.queryByText('Departed')).toBeNull();
  expect(back.queryByText('Head back now')).toBeNull();
});

test('an hour to be back by that is not today is said with its day', async () => {
  const hard = Date.parse((props as any).window.hardReturnTime), out = await render(<LayoverHero {...props} nowMs={hard - 26 * 3_600_000} verdict="yes" />);
  expect(out.getByText('Back tomorrow by')).toBeTruthy();
  await out.unmount();
  const today = await render(<LayoverHero {...props} nowMs={hard - 3_600_000} verdict="yes" />);
  expect(today.getByText('Back by')).toBeTruthy();
});
