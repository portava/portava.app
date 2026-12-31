/**
 * A day of the plan that is over does not say "Nothing planned yet.": nothing can be planned on it any more. It is over
 * when it is over where the trip is, and not only on the phone.
 */
import React from 'react';
import { render, screen } from '@testing-library/react-native';
import { firstDayLeft, TimelineView } from '../TimelineView.tsx';

// NOTE: stub: only the rows that lead somewhere use it.
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn() }, useFocusEffect: () => {} }));

const NOW = '2026-09-10T03:00:00Z'; // the 10th in Tokyo and in UTC, still the 9th in Honolulu
const plan = (day: string, timeZone: string | null) => ({
  id: 'a', tripId: 'trip', creatorId: 'me', title: 'Museum', category: 'activity', status: 'confirmed', sourceType: 'manual', sourceId: null, dayDate: day,
  startsAt: null, endsAt: null, timeKind: 'written', timeZone, effectiveDay: day, locationName: null, notes: null, sortOrder: 0,
  visibility: 'members', lat: null, lng: null, locationIsPrivate: false, warnings: [], createdAt: NOW, updatedAt: NOW,
}) as any;
const DAYS = ['2026-09-08', '2026-09-09', '2026-09-10', '2026-09-11', '2026-09-12'];
const timeline = (props: object = {}, zone: string | null = null) => (
  <TimelineView buckets={DAYS.map((key) => ({ key, items: key === '2026-09-12' ? [plan(key, zone)] : [] }))} tripId="trip" currentUserId="me" isOwner canEdit onItemPress={jest.fn()} onEditPress={jest.fn()} onItemsChanged={jest.fn()} {...props} />
);
const empty = () => [screen.queryAllByText('No plans on this day.').length, screen.queryAllByText('Nothing planned yet.').length];
beforeEach(() => { jest.useFakeTimers({ now: new Date(NOW) }); });
afterEach(() => { jest.useRealTimers(); });

it('says that nothing was planned on the days that are over, and "not yet" on today and later', async () => {
  await render(timeline({ timezone: 'Asia/Tokyo' }));
  const phone = [new Date().getFullYear(), String(new Date().getMonth() + 1).padStart(2, '0'), String(new Date().getDate()).padStart(2, '0')].join('-');
  expect(empty()).toEqual(phone < '2026-09-10' ? [1, 3] : [2, 2]); // the phone of the test may still have the 9th
});

it('goes by the calendar of the trip and by the zones of its plans, and without both by the last place where it is yesterday', async () => {
  await render(timeline({ timezone: 'Pacific/Honolulu' }));
  expect(empty()).toEqual([1, 3]);
  await screen.unmount();
  await render(timeline({}, 'Pacific/Honolulu'));
  expect(empty()).toEqual([1, 3]);
  await screen.unmount();
  await render(timeline());
  expect(empty()).toEqual([1, 3]);
});

it('a day is over only when it is over on the phone and at the trip', () => {
  const now = Date.parse(NOW);
  expect(firstDayLeft([], 'Pacific/Honolulu', now)).toBe('2026-09-09');
  expect(firstDayLeft([{ timeZone: 'Asia/Tokyo' }, { timeZone: 'Pacific/Honolulu' }, { timeZone: null }], null, now)).toBe('2026-09-09');
  expect(firstDayLeft([{ timeZone: 'Pacific/Honolulu' }], 'Asia/Tokyo', Date.parse('2026-09-10T12:00:00Z'))).toBe('2026-09-10');
  expect(firstDayLeft([], null, Date.parse('2026-09-10T11:59:00Z'))).toBe('2026-09-09');
  // The zone of a trip is the one of its first city: on a trip that goes on to Honolulu the 9th is not over yet there.
  const late = Date.parse('2026-09-10T08:00:00Z'); // the 10th on nearly every phone, 22:00 on the 9th in Honolulu
  expect(firstDayLeft([{ timeZone: 'Asia/Tokyo' }, { timeZone: 'Pacific/Honolulu' }], 'Asia/Tokyo', late)).toBe('2026-09-09');
  expect(firstDayLeft([{ timeZone: 'Asia/Tokyo' }], 'Asia/Tokyo', late)).toBe('2026-09-10');
});

it('a phone that does not know a zone calls no day over that may still go on there', () => {
  const real = Intl.DateTimeFormat; // iOS does not list "Etc/GMT+12"; a list without the zone of the trip is the same case
  const few = function (locale?: string, options?: Intl.DateTimeFormatOptions) {
    if (options?.timeZone && !['UTC', 'Asia/Tokyo'].includes(options.timeZone)) throw new RangeError('Invalid time zone');
    return new real(locale, options);
  };
  const spy = jest.spyOn(Intl, 'DateTimeFormat').mockImplementation(few as never);
  try {
    const morning = Date.parse('2026-09-10T11:59:00Z');
    expect(firstDayLeft([], null, morning)).toBe('2026-09-09');
    expect(firstDayLeft([], 'Pacific/Honolulu', morning)).toBe('2026-09-09');
    expect(firstDayLeft([{ timeZone: 'Asia/Tokyo' }, { timeZone: 'Pacific/Honolulu' }], null, morning)).toBe('2026-09-09');
    expect(firstDayLeft([], 'Asia/Tokyo', Date.parse('2026-09-10T12:00:00Z'))).toBe('2026-09-10');
  } finally { spy.mockRestore(); }
});

it('a day that only looks empty because one kind of plan is chosen is not said to be empty', async () => {
  await render(timeline({ timezone: 'Asia/Tokyo', categoryFiltered: true }));
  expect(empty()).toEqual([0, 0]);
  expect(screen.getAllByText('No plans of this kind.')).toHaveLength(4);
});
