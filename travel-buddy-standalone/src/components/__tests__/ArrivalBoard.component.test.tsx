/**
 * ArrivalBoard — RNTL component tests
 *
 * Covers three scenarios:
 *  1. fetchArrivalBoard returns rows with arrival data → member name + time shown
 *  2. fetchArrivalBoard returns rows but no arrival data → service note shown
 *  3. fetchArrivalBoard returns null → component renders nothing
 *
 * Run with: pnpm test:component
 */

import React from 'react';
import { render, waitFor } from '@testing-library/react-native';

// ── Service mock ──────────────────────────────────────────────────────────────
// NOTE: exhaustive by design — ArrivalBoard only imports fetchArrivalBoard
// from tripIntel; no other exports are used by this component.
jest.mock('../../services/tripIntel.ts', () => ({
  fetchArrivalBoard: jest.fn(),
}));

import { ArrivalBoard } from '../../features/trips/crew/ArrivalBoard.tsx';
import { fetchArrivalBoard } from '../../services/tripIntel.ts';

const mockFetch = fetchArrivalBoard as jest.Mock;

const TRIP_ID = 'trip-arrival-test';

// ── Fixtures ──────────────────────────────────────────────────────────────────

// A future date so the label is "In N days" or "Today at Hpm" (not "Arrived")
const FUTURE_ISO = new Date(Date.now() + 2 * 86_400_000).toISOString();

const BOARD_WITH_ARRIVALS = {
  arrivals: [
    { userId: 'u-1', arrival: { time: FUTURE_ISO, label: 'Alice' } },
    { userId: 'u-2', arrival: { time: FUTURE_ISO, label: 'Bob' } },
  ],
  note: 'Arrival times shown are estimates.',
};

const BOARD_NO_ARRIVAL_DATA = {
  arrivals: [
    { userId: 'u-1', arrival: null },
    { userId: 'u-2', arrival: null },
  ],
  note: 'No arrival information has been shared yet.',
};

const BOARD_EMPTY = {
  arrivals: [],
  note: 'No arrival information available.',
};

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('ArrivalBoard', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('renders member names and arrival times when board has arrival data', async () => {
    mockFetch.mockResolvedValue(BOARD_WITH_ARRIVALS);

    const { getByTestId, getByText } = await render(<ArrivalBoard tripId={TRIP_ID} />);

    await waitFor(() => {
      expect(getByTestId('arrival-board')).toBeTruthy();
    });

    expect(getByText('Alice')).toBeTruthy();
    expect(getByText('Bob')).toBeTruthy();
    expect(mockFetch).toHaveBeenCalledWith(TRIP_ID);
  });

  it('names somebody without a shown name as @handle, with or without their crew card (291)', async () => {
    mockFetch.mockResolvedValue({ arrivals: [
      { userId: 'u-1', handle: 'lab_ana', arrival: { time: FUTURE_ISO, label: 'Flight to Lisbon' } },
      { userId: 'u-2', handle: 'ben', arrival: { time: FUTURE_ISO, label: 'Flight to Porto' } },
      { userId: 'u-3', handle: null, arrival: { time: FUTURE_ISO, label: 'Flight to Faro' } },
    ] });
    const { findByText, getByText, queryByText } = await render(<ArrivalBoard tripId={TRIP_ID} members={[{ userId: 'u-1', name: null, handle: 'lab_ana', avatarUrl: null }] as any} />);
    expect(await findByText('@lab_ana')).toBeTruthy();
    expect(getByText('@ben')).toBeTruthy();
    expect(getByText('Flight to Faro')).toBeTruthy(); // as before, where nobody is known
    expect(queryByText('lab_ana')).toBeNull();
  });

  it('shows the service note when rows have no arrival data', async () => {
    mockFetch.mockResolvedValue(BOARD_NO_ARRIVAL_DATA);

    const { getByTestId, getByText } = await render(<ArrivalBoard tripId={TRIP_ID} />);

    await waitFor(() => {
      expect(getByTestId('arrival-board-note')).toBeTruthy();
    });

    expect(getByText('No arrival information has been shared yet.')).toBeTruthy();
  });

  it('shows the service note when board is empty', async () => {
    mockFetch.mockResolvedValue(BOARD_EMPTY);

    const { getByTestId, getByText } = await render(<ArrivalBoard tripId={TRIP_ID} />);

    await waitFor(() => {
      expect(getByTestId('arrival-board-note')).toBeTruthy();
    });

    expect(getByText('No arrival information available.')).toBeTruthy();
  });

  it('renders nothing when fetchArrivalBoard returns null', async () => {
    mockFetch.mockResolvedValue(null);

    const { toJSON } = await render(<ArrivalBoard tripId={TRIP_ID} />);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalled();
    });

    // After the fetch resolves to null, the component returns null
    expect(toJSON()).toBeNull();
  });

  it('shows an hour that is only written as it is, on any phone, and never "Arrived"', async () => {
    mockFetch.mockResolvedValue({ arrivals: [
      { userId: 'u-1', arrival: { time: '2020-05-10T18:05:00', label: 'Alice' } }, { userId: 'u-2', arrival: { time: '2020-05-11', label: 'Bob' } }, { userId: 'u-3', arrival: { time: '2020-05-12T18:05:00.000Z', label: 'Cem' } },
    ] });
    const { getByText, queryByText } = await render(<ArrivalBoard tripId={TRIP_ID} />);
    await waitFor(() => expect(getByText('10 May at 6:05 PM, as booked')).toBeTruthy());
    expect(getByText('11 May, as booked')).toBeTruthy();
    expect(queryByText(/your phone's clock/)).toBeNull(); // these are as they were written
    expect(getByText(/^Was due on 1[23] May$/)).toBeTruthy(); // the one whose moment is known: booked, not seen
    expect(queryByText(/Arrived/)).toBeNull();
  });

  it('a landing time that has passed says when it was due, and never that somebody arrived', async () => {
    jest.useFakeTimers({ now: new Date(2026, 11, 23, 12, 0), advanceTimers: true });
    try {
      const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 0).toISOString();
      mockFetch.mockResolvedValue({ arrivals: [['u-1', 23, 10], ['u-2', 22, 23], ['u-3', 20, 9], ['u-4', 23, 14], ['u-5', 24, 1], ['u-6', 26, 9]].map(([userId, day, hour]) =>
        ({ userId, arrival: { time: at(day as number, hour as number), label: String(userId) } })) });
      const { getByText, queryByText } = await render(<ArrivalBoard tripId={TRIP_ID} />);
      await waitFor(() => expect(getByText(/^Was due at 10/)).toBeTruthy());
      for (const text of [/^Was due yesterday at 11/, 'Was due on 20 Dec', /^Today at 2/, /^Tomorrow/, 'In 3 days']) expect(getByText(text)).toBeTruthy();
      expect(getByText("Hours are on your phone's clock.")).toBeTruthy(); // the server sends the moment, not the zone of the airport
      expect(queryByText(/Arrived/)).toBeNull();
    } finally { jest.useRealTimers(); }
  });
});
