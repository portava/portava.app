/**
 * TRIP-F22: TripPostTripCard — memory candidates and the passport preview.
 */
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { TripPostTripCard, dayOf } from '../TripPostTripCard.tsx'; import { phoneDate } from '../../../../lib/__tests__/phoneClock.ts';

jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn() } }));

const draft = { tripId: 't1', title: 'Hoi An', placeId: null, startsAt: null, endsAt: null, locationCity: 'Hoi An', locationCountry: 'Vietnam' };
const memory = (candidates: unknown[], unread: string[] = []) => ({ state: 'ok' as const, data: { tripId: 't1', candidates, realizedCount: 0, media: null, unrecordedDonePlanIds: [], unread, reading: '' } as any });
const passport = { state: 'ok' as const, data: { tripId: 't1', completed: true, countries: ['Vietnam'], cities: ['Hoi An'], stamps: [], unread: [], reading: '' } };

it('shows the passport preview and the candidates; "keep" sends the draft and reports only what came back', async () => {
  const keep = jest.fn().mockResolvedValueOnce({ ok: false, message: 'HTTP 500' }).mockResolvedValue({ ok: true, memoryId: 'm9' });
  await render(<TripPostTripCard tripId="t1"
    loadMemory={jest.fn().mockResolvedValue(memory([
      { id: 'plan:p1', kind: 'place_visited', title: 'Hoi An', occurredAt: null, evidence: { source: 'outcome', ids: ['o1'] }, memoryDraft: draft, realized: null },
      { id: 'plan:p2', kind: 'activity_completed', title: 'Cooking', occurredAt: null, evidence: { source: 'plan_status', ids: ['p2'] }, memoryDraft: null, realized: { memoryId: 'm1', mediaCount: 2 } },
    ], ['trip_outcomes']))}
    loadPassport={jest.fn().mockResolvedValue(passport)}
    keep={keep} />);
  await waitFor(() => screen.getByTestId('trip-posttrip-passport'));
  expect(screen.getByText('Nothing from this trip is in your Passport. Stamps come the morning after the trip, if you checked in on it')).toBeTruthy();
  expect(screen.getByTestId('trip-posttrip-open-plan:p2')).toBeTruthy();
  expect(screen.getByTestId('trip-posttrip-unread')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('trip-posttrip-keep-plan:p1'));
  await waitFor(() => screen.getByText('Not saved. Try again.'));
  await fireEvent.press(screen.getByTestId('trip-posttrip-keep-plan:p1'));
  await waitFor(() => screen.getByTestId('trip-posttrip-kept-plan:p1'));
  expect(keep).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Hoi An', state: 'draft', operationId: 'trip-memory:t1:plan:p1' }));
});

it('a failed candidates read is not "no candidates"', async () => {
  await render(<TripPostTripCard tripId="t1"
    loadMemory={jest.fn().mockResolvedValue({ state: 'unavailable', detail: 'HTTP 503' })}
    loadPassport={jest.fn().mockResolvedValue({ state: 'unavailable', detail: 'HTTP 503' })} />);
  await waitFor(() => screen.getByTestId('trip-posttrip-memory-unavailable'));
  expect(screen.queryByTestId('trip-posttrip-empty')).toBeNull();
  expect(screen.getByTestId('trip-posttrip-passport-unavailable')).toBeTruthy();
});

it('a Passport that could not be read can be asked for alone, and with both unread there is one button', async () => {
  const lost = { state: 'unavailable', detail: 'HTTP 503' };
  const loadPassport = jest.fn().mockResolvedValueOnce(lost).mockResolvedValue(passport);
  await render(<TripPostTripCard tripId="t1" loadMemory={jest.fn().mockResolvedValue(memory([]))} loadPassport={loadPassport} />);
  await waitFor(() => screen.getByTestId('trip-posttrip-passport-unavailable'));
  await fireEvent.press(screen.getByRole('button', { name: 'Try again to load your Passport' }));
  await waitFor(() => screen.getByTestId('trip-posttrip-passport'));
  await screen.unmount();
  await render(<TripPostTripCard tripId="t1" loadMemory={jest.fn().mockResolvedValue(lost)} loadPassport={jest.fn().mockResolvedValue(lost)} />);
  await waitFor(() => screen.getByTestId('trip-posttrip-memory-unavailable'));
  expect(screen.getAllByRole('button')).toHaveLength(1);
  expect(screen.queryByText(/candidate/i)).toBeNull();
});

it('a memory that was sent without an answer is not said to be "Not saved"', async () => {
  const keep = jest.fn().mockResolvedValueOnce({ ok: false, message: 'Network request failed' }).mockResolvedValue({ ok: false, message: 'HTTP 500' });
  await render(<TripPostTripCard tripId="t1" keep={keep} loadPassport={jest.fn().mockResolvedValue(passport)} loadMemory={jest.fn().mockResolvedValue(memory([
    { id: 'plan:p1', kind: 'place_visited', title: 'Hoi An', occurredAt: null, evidence: { source: 'plan_status', ids: ['p1'] }, memoryDraft: draft, realized: null },
  ]))} />);
  await waitFor(() => screen.getByTestId('trip-posttrip-keep-plan:p1'));
  await fireEvent.press(screen.getByTestId('trip-posttrip-keep-plan:p1'));
  await waitFor(() => screen.getByText('We could not confirm that this was saved. Check your connection and try again.'));
  expect(screen.getByRole('alert')).toBeTruthy(); expect(screen.queryByText(/Not saved/)).toBeNull();
  await fireEvent.press(screen.getByTestId('trip-posttrip-keep-plan:p1'));
  await waitFor(() => screen.getByText('Not saved. Try again.'));
});

it('an empty projection says there is nothing yet', async () => {
  await render(<TripPostTripCard tripId="t1" loadMemory={jest.fn().mockResolvedValue(memory([]))} loadPassport={jest.fn().mockResolvedValue(passport)} />);
  await waitFor(() => screen.getByTestId('trip-posttrip-empty'));
});

// `realized.mediaCount` is the number of
// memory_items rows of the kept Memory (TripPostTripProjections counts rows, photo or video, and sends no
// kind; TR382's own word is "memory items ... counted"). So the link says "items", never "photos" it
// cannot know. Each case below that names a kind was "N photo(s)" on main.
describe('a kept candidate counts its Memory\'s items, not photos', () => {
  const showKept = async (mediaCount: number) => {
    await render(<TripPostTripCard tripId="t1"
      loadMemory={jest.fn().mockResolvedValue(memory([
        { id: 'plan:k', kind: 'place_visited', title: 'Night market', occurredAt: null, evidence: { source: 'outcome', ids: ['o9'] }, memoryDraft: draft, realized: { memoryId: 'm7', mediaCount } },
      ]))}
      loadPassport={jest.fn().mockResolvedValue(passport)} />);
    await waitFor(() => screen.getByTestId('trip-posttrip-open-plan:k'));
  };

  it('a kept Memory of 3 photos and 1 video says "4 items", not "4 photos"', async () => {
    await showKept(4);
    expect(screen.getByText('Kept as a memory, 4 items. Open')).toBeTruthy();
    expect(screen.queryByText(/photo|video/)).toBeNull();
  });

  it('a kept Memory of 2 videos says "2 items", never "2 photos"', async () => {
    await showKept(2);
    expect(screen.getByText('Kept as a memory, 2 items. Open')).toBeTruthy();
  });

  it('a kept Memory of 3 photos also says "3 items": no kinds are sent, so none is guessed', async () => {
    await showKept(3);
    expect(screen.getByText('Kept as a memory, 3 items. Open')).toBeTruthy();
  });

  it('one item is "1 item"; none prints no count', async () => {
    await showKept(1);
    expect(screen.getByText('Kept as a memory, 1 item. Open')).toBeTruthy();
    await showKept(0);
    expect(screen.getByText('Kept as a memory. Open')).toBeTruthy();
  });
});

// A plan with only a day is sent as the last second of that day in UTC (TripCloseoutService): east of UTC it was shown
// as the day after. A day alone would be shown as the day before, west of it.
describe('the day something happened', () => {
  const RealDate = Date;
  afterEach(() => { globalThis.Date = RealDate; });

  it.each(['America/Los_Angeles', 'Pacific/Pago_Pago', 'UTC', 'Asia/Tokyo', 'Pacific/Kiritimati'])('on a phone in %s a plan of the 10th is shown on the 10th', async (phone) => {
    globalThis.Date = phoneDate(phone);
    const days = ['2026-06-10T23:59:59.000Z', '2026-06-10T23:59:59+00:00', '2026-06-10T23:59:59Z', '2026-06-10'];
    expect(days.map((day) => dayOf(day))).toEqual(days.map(() => '10 Jun 2026'));
    expect(days.map((day) => dayOf(day, 'Asia/Tokyo'))).toEqual(days.map(() => '10 Jun 2026'));
    await render(<TripPostTripCard tripId="t1" loadPassport={jest.fn().mockResolvedValue(passport)} loadMemory={jest.fn().mockResolvedValue(memory([
      { id: 'plan:d', kind: 'place_visited', title: 'Meiji Shrine', occurredAt: days[0], evidence: { source: 'plan_status', ids: ['d'] }, memoryDraft: null, realized: null },
    ]))} />);
    await waitFor(() => screen.getByTestId('trip-posttrip-candidate-plan:d'));
    expect(screen.getByText('Place you went, 10 Jun 2026')).toBeTruthy();
  });

  it('a moment is named by the clock of the trip, and by the phone\'s while that is not known', () => {
    globalThis.Date = phoneDate('America/Los_Angeles');
    const breakfast = '2026-06-10T00:30:00.000Z'; // 9:30 on the 10th in Tokyo, the evening of the 9th in Los Angeles
    expect([dayOf(breakfast, 'Asia/Tokyo'), dayOf(breakfast), dayOf(breakfast, null), dayOf(breakfast, 'Mars/Base')]).toEqual(['10 Jun 2026', '9 Jun 2026', '9 Jun 2026', '9 Jun 2026']);
  });

  it('what is no date is left out, not shown as "Invalid Date"', () => {
    expect(dayOf('soon')).toBe('');
  });
});
