/**
 * Component-level tests for TripReadinessCard.
 *
 * Covers:
 *  - null response from fetchTripReadiness → renders nothing
 *  - critical items appear above the explanation
 *  - the explanation is rendered and no percentage / trend ever is (§8, TR142)
 *  - category rows rendered, each with its reason
 *  - actionRef tap navigates via router.push
 *
 * Run with: pnpm test:component
 *
 * RNTL v14: always await render().
 */

import React from 'react';
import { act, render, fireEvent, waitFor } from '@testing-library/react-native';
import { TripReadinessCard } from '../trip/TripReadinessCard.tsx';

// ── expo-router mock ──────────────────────────────────────────────────────────
// NOTE: exhaustive override — expo-router's actual `router` is a Proxy that
// throws in the test environment; we replace the whole object with a plain mock.
const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn() },
}));

// ── tripIntel service mock ────────────────────────────────────────────────────
jest.mock('../../services/tripIntel.ts', () => ({
  ...jest.requireActual('../../services/tripIntel.ts'),
  fetchTripReadiness: jest.fn(),
}));

// ── Fixtures ──────────────────────────────────────────────────────────────────

const TRIP_ID = 'trip-ready-test';

const CRITICAL_ITEM = {
  category: 'entry',
  status: 'action_needed' as const,
  severity: 'critical' as const,
  title: 'Visa required',
  detail: 'Apply at least 6 weeks before departure.',
  dueAt: null,
  actionRef: { href: '/trip/entry' },
};

const PLAN_ITEM = {
  category: 'plan',
  status: 'ready' as const,
  severity: 'normal' as const,
  title: 'Itinerary complete',
  detail: null,
  dueAt: null,
  actionRef: null,
};

const EXPLANATION = {
  headline: '1 critical item needs attention: Visa required',
  byCategory: [
    { category: 'plan', status: 'ready' as const, because: 'Nothing outstanding', nextAction: null },
    { category: 'stay', status: 'ready' as const, because: 'Nothing outstanding', nextAction: null },
    { category: 'transport', status: 'incomplete' as const, because: 'No way there yet', nextAction: { title: 'No way there yet', detail: null, dueAt: null, actionRef: null } },
    { category: 'budget', status: 'ready' as const, because: 'Nothing outstanding', nextAction: null },
    { category: 'entry', status: 'action_needed' as const, because: 'Visa required — Apply at least 6 weeks before departure.', nextAction: { title: 'Visa required', detail: 'Apply at least 6 weeks before departure.', dueAt: null, actionRef: { href: '/trip/entry' } } },
    { category: 'documents', status: 'ready' as const, because: 'Nothing outstanding', nextAction: null },
    { category: 'reservations', status: 'ready' as const, because: 'Nothing outstanding', nextAction: null },
  ],
  measured: 7,
  ready: 5,
};

const FULL_SUMMARY = {
  computedAt: '2026-07-23T00:00:00Z',
  explanation: EXPLANATION,
  score: 72, // integer (0–100) on the wire — the server's snapshot count; never rendered
  counts: { ready: 5, action_needed: 1, incomplete: 1, unknown: 0 },
  criticalItems: [CRITICAL_ITEM],
  categories: {
    plan: 'ready',
    stay: 'ready',
    transport: 'incomplete',
    budget: 'ready',
    entry: 'action_needed',
    documents: 'ready',
    reservations: 'ready',
  },
  items: [CRITICAL_ITEM, PLAN_ITEM],
};

// ── Helper ────────────────────────────────────────────────────────────────────

async function mountCard(props: Partial<React.ComponentProps<typeof TripReadinessCard>> = {}) {
  return render(<TripReadinessCard tripId={TRIP_ID} {...props} />);
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('TripReadinessCard', () => {
  let fetchTripReadiness: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    const tripIntel = require('../../services/tripIntel.ts');
    fetchTripReadiness = tripIntel.fetchTripReadiness;
    mockPush.mockReset();
    // Re-wire mockPush to the module's mock after clearAllMocks
    const { router } = require('expo-router');
    router.push = mockPush;
  });

  it("renders nothing when readiness is 'off' (not configured / flag off)", async () => {
    fetchTripReadiness.mockResolvedValue({ state: 'off' });

    const { queryByTestId, queryByText, toJSON } = await mountCard();

    await waitFor(() => {
      expect(queryByTestId('trip-readiness-card')).toBeNull();
    });

    // Entire card subtree must be absent — not just the container testID
    expect(queryByText(/Trip Readiness/)).toBeNull();
    // Score text
    expect(queryByText(/\d+%/)).toBeNull();
    // Category row labels
    expect(queryByText('Plan')).toBeNull();
    expect(queryByText('Stay')).toBeNull();
    expect(queryByText('Transport')).toBeNull();
    expect(queryByText('Budget')).toBeNull();
    expect(queryByText('Entry')).toBeNull();
    expect(queryByText('Documents')).toBeNull();
    expect(queryByText('Reservations')).toBeNull();
    // No child nodes at all
    expect(toJSON()).toBeNull();
  });

  // THIS TEST USED TO ASSERT THE DEFECT.
  //
  // It read "renders nothing when fetchTripReadiness throws (network error) —
  // throw is treated same as null", and it passed, because the card collapsed
  // a failed read into the feature-off state and disappeared. A readiness card
  // is a risk report; a trip with unmet critical items looked exactly like a
  // trip with none. The card must now SAY the check did not happen.
  it("says so, rather than vanishing, when the read is 'unavailable'", async () => {
    fetchTripReadiness.mockResolvedValue({ state: 'unavailable', detail: 'HTTP 503' });

    const { queryByTestId, findByText, queryByText } = await mountCard();

    expect(await findByText(/Readiness couldn't be checked/)).toBeTruthy();
    expect(queryByTestId('trip-readiness-unavailable')).not.toBeNull();

    // And it must not fabricate the report it could not read: no score, no
    // category verdicts.
    expect(queryByTestId('trip-readiness-card')).toBeNull();
    expect(queryByText(/\d+%/)).toBeNull();
    expect(queryByText('Plan')).toBeNull();
    expect(queryByText('Entry')).toBeNull();
  });

  it('does not vanish when the fetch itself throws unexpectedly', async () => {
    // fetchTripReadiness swallows its own errors, but the card must not turn an
    // unexpected throw back into "flag off" either.
    fetchTripReadiness.mockRejectedValue(new Error('Network request failed'));

    const { findByText } = await mountCard();
    expect(await findByText(/Readiness couldn't be checked/)).toBeTruthy();
  });

  it('shows critical items above the explanation', async () => {
    fetchTripReadiness.mockResolvedValue({ state: 'ok', summary: FULL_SUMMARY });

    const { findByTestId, findByText } = await mountCard();

    // Wait for card to appear
    await findByTestId('trip-readiness-card');

    // Critical item label
    const criticalTitle = await findByText('Visa required');
    expect(criticalTitle).toBeTruthy();

    // The explanation, in the server's words
    const headline = await findByTestId('trip-readiness-headline');
    expect(headline.props.children).toBe('1 critical item needs attention: Visa required');
    const count = await findByTestId('trip-readiness-count');
    expect(count).toBeTruthy();
  });

  // §8 / census-trips TR142: readiness is an explanatory projection, not a
  // gamified truth score. The wire still carries `score` and `previousScore`
  // (the server's snapshot count); the card renders neither.
  it('renders no percentage and no day-over-day trend, whatever the wire carries', async () => {
    fetchTripReadiness.mockResolvedValue({ state: 'ok', summary: { ...FULL_SUMMARY, score: 72, previousScore: 64 } });

    const { findByTestId, queryByText } = await mountCard();
    await findByTestId('trip-readiness-card');

    expect(queryByText(/\d+ ?%/)).toBeNull();
    expect(queryByText(/since yesterday/)).toBeNull();
    // The count is a count, said as one.
    expect(queryByText('5 of 7 checks ready')).toBeTruthy();
  });

  it('each category row carries its reason from the explanation', async () => {
    fetchTripReadiness.mockResolvedValue({ state: 'ok', summary: FULL_SUMMARY });

    const { findByTestId } = await mountCard();
    const entry = await findByTestId('readiness-because-entry');
    expect(entry.props.children).toBe('Visa required — Apply at least 6 weeks before departure.');
    const transport = await findByTestId('readiness-because-transport');
    expect(transport.props.children).toBe('No way there yet');
    const plan = await findByTestId('readiness-because-plan');
    expect(plan.props.children).toBe('Nothing outstanding');
  });

  it('says which checks could not be made — five ready of seven is not "ready"', async () => {
    const summary = {
      ...FULL_SUMMARY,
      explanation: { ...EXPLANATION, headline: 'Every check that could be made is ready; reservations could not be checked', measured: 6, ready: 6 },
      unmeasuredCategories: ['reservations'],
    };
    fetchTripReadiness.mockResolvedValue({ state: 'ok', summary });

    const { findByTestId, findByText } = await mountCard();
    await findByTestId('trip-readiness-card');
    expect(await findByText('1 of 7 not checked: reservations')).toBeTruthy();
    expect(await findByText('6 of 6 checks ready')).toBeTruthy();
  });

  it('an older server with no explanation gets the counts and the rows, and no invented sentence', async () => {
    const { explanation: _omit, ...withoutExplanation } = FULL_SUMMARY;
    fetchTripReadiness.mockResolvedValue({ state: 'ok', summary: withoutExplanation });

    const { findByTestId, queryByTestId, queryByText } = await mountCard();
    await findByTestId('trip-readiness-card');
    expect(queryByTestId('trip-readiness-headline')).toBeNull();
    expect(queryByTestId('readiness-because-entry')).toBeNull();
    expect(queryByText(/\d+ ?%/)).toBeNull();
    expect(queryByText('Entry')).toBeTruthy();
  });

  it('renders all seven category rows', async () => {
    fetchTripReadiness.mockResolvedValue({ state: 'ok', summary: FULL_SUMMARY });

    const { findByText } = await mountCard();

    await findByText('Plan');
    await findByText('Stay');
    await findByText('Transport');
    await findByText('Budget');
    await findByText('Entry');
    await findByText('Documents');
    await findByText('Reservations');
  });

  it('navigates via router.push when a critical item with actionRef is tapped', async () => {
    fetchTripReadiness.mockResolvedValue({ state: 'ok', summary: FULL_SUMMARY });

    const { findByRole } = await mountCard();

    // Wait for the critical item to appear
    const criticalRow = await findByRole('button', { name: /^Visa required/ });
    fireEvent.press(criticalRow);

    expect(mockPush).toHaveBeenCalledWith('/trip/entry');
  });

  it('does not replace a newer result or notify the header on a late failure', async () => {
    let fail!: (error: Error) => void;
    const first = jest.fn();
    const latest = jest.fn();
    fetchTripReadiness.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }))
      .mockResolvedValueOnce({ state: 'ok', summary: FULL_SUMMARY });
    const view = await mountCard({ onSummary: first });
    await view.rerender(<TripReadinessCard tripId={TRIP_ID} refresh onSummary={latest} />);
    expect(view.getByTestId('trip-readiness-card')).toBeTruthy();
    await act(async () => { fail(new Error('delayed error')); });
    expect(view.queryByTestId('trip-readiness-unavailable')).toBeNull();
    expect(view.getByTestId('trip-readiness-card')).toBeTruthy();
    expect(first).not.toHaveBeenCalled();
    expect(latest.mock.calls).toEqual([[{ state: 'ok', summary: FULL_SUMMARY }]]);
    expect(fetchTripReadiness).toHaveBeenCalledTimes(2);
  });

  it('accepts only the current trip and latest header callback during a pending read', async () => {
    let earlier!: (value: object) => void;
    let later!: (value: object) => void;
    fetchTripReadiness.mockImplementationOnce(() => new Promise(resolve => { earlier = resolve; }))
      .mockImplementationOnce(() => new Promise(resolve => { later = resolve; }));
    const oldHeader = jest.fn();
    const newHeader = jest.fn();
    const view = await mountCard({ onSummary: oldHeader });
    await view.rerender(<TripReadinessCard tripId="next-trip" onSummary={oldHeader} />);
    await view.rerender(<TripReadinessCard tripId="next-trip" onSummary={newHeader} />);
    await act(async () => { earlier({ state: 'ok', summary: FULL_SUMMARY }); });
    expect(view.queryByTestId('trip-readiness-card')).toBeNull();
    await act(async () => { later({ state: 'off' }); });
    expect(oldHeader).not.toHaveBeenCalled();
    expect(newHeader.mock.calls).toEqual([[{ state: 'off' }]]);
    expect(fetchTripReadiness.mock.calls).toEqual([[TRIP_ID, false], ['next-trip', false]]);
  });

  it('passes refresh=true to fetchTripReadiness when refresh prop is true', async () => {
    fetchTripReadiness.mockResolvedValue({ state: 'ok', summary: FULL_SUMMARY });

    await mountCard({ refresh: true });

    await waitFor(() => {
      expect(fetchTripReadiness).toHaveBeenCalledWith(TRIP_ID, true);
    });
  });
});
