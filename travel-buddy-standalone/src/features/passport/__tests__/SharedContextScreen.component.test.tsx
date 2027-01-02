/**
 * Component tests for SharedContextScreen — the "Shared Context · YOU TWO"
 * Passport surface (spec §17/§18, TABLE 17/18).
 *
 * Covers the contract points for this screen:
 *   1. Explainable overlap facts render (label + coarse detail), with the
 *      qualitative summary label ("Strong travel overlap").
 *   2. §18 / TABLE 18 — NO dating-style numeric match score is ever rendered
 *      (no percentage, no "/100", no "N% match").
 *   3. The "See What You Could Do" CTA is present and WIRED to the Compass
 *      handoff: pressing it hands the shared-context seed to the Compass ask
 *      surface (`/(tabs)/ai`) through an opaque reference.
 *   4. Empty-overlap state — no facts, no CTA.
 *   5. (bonus) Error + retry state machine.
 *
 * NOTE: render() is awaited (RNTL 14 + React 19 + jest-expo) or the screen
 * stays unbound and queries throw "render not called".
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import SharedContextScreen from '../SharedContextScreen.tsx';
import { getPassportProjection } from '../../../services/passportProjection.ts';
import { router } from 'expo-router';
import { takePassportPlan, reviewPassportPlan } from '../passportPlanHandoff.ts';

// NOTE: intentionally exhaustive — simulated SDK events drive the real session observer.
jest.mock('../../../lib/supabase.ts', () => require('../../../services/__tests__/observedAuthStub.ts'));
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';
beforeEach(() => {
  setDiscoveryViewerFromSession('me');
  seedObservedOwnerSession('me', 'initial');
});
afterEach(async () => {
  await require('@testing-library/react-native').cleanup();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
});

// NOTE: intentionally exhaustive — the §29 response carries both facts and permissions.
jest.mock('../../../services/passportProjection', () => ({
  getPassportProjection: jest.fn(),
  _setTestAuthToken: jest.fn(),
}));

// NOTE: expo-router requires Expo native navigation modules unavailable in the
// jest-expo env — exhaustive stub of the two members this screen touches.
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn() },
}));

// NOTE: react-native-safe-area-context needs a provider that isn't mounted in
// these unit renders — return fixed insets so the screen lays out.
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

const mockGetPassportProjection = getPassportProjection as jest.Mock;
const mockPush = router.push as jest.Mock;

/** Return a single owner-bound read with independent action eligibility. */
function projectionWithMakePlan(canMakePlan: boolean, payload: ReturnType<typeof overlapPayload | typeof emptyPayload> = overlapPayload()) {
  const overlap = payload.sharedContext;
  const userId = overlap.ownerId;
  return { ok: true, overlap, data: { userId, identity: { userId, name: 'Mai' }, actions: { can_make_plan: canMakePlan } } };
}

// ── Fixtures ─────────────────────────────────────────────────────────────────

function overlapPayload() {
  return {
    sharedContext: {
      viewerId: 'me',
      ownerId: 'them',
      summaryLabel: 'Strong travel overlap',
      facts: [
        { key: 'both_in_city', label: 'Both in the same city', detail: 'Da Nang', magnitude: null },
        { key: 'both_free_tonight', label: 'Both free tonight', detail: null, magnitude: null },
        { key: 'mutual_follows', label: '3 mutual follows', detail: null, magnitude: 3 },
        { key: 'shared_cities', label: '2 shared cities', detail: 'Bangkok, Tokyo', magnitude: 2 },
        { key: 'intent_overlap', label: 'Shared interests', detail: 'Nightlife · Food', magnitude: 2 },
        { key: 'both_going_to', label: 'Both heading to the same place', detail: 'Bangkok', magnitude: 1 },
      ],
      compassHandoff: {
        eligible: true,
        city: 'Da Nang',
        overlapWindow: { status: 'open', expiresAt: null },
        sharedIntents: ['nightlife', 'food'],
        reasons: ['shared_context_present'],
      },
    },
  };
}

function emptyPayload() {
  return {
    sharedContext: {
      viewerId: 'me',
      ownerId: 'them',
      summaryLabel: 'No overlap yet',
      facts: [],
      compassHandoff: {
        eligible: false,
        city: null,
        overlapWindow: null,
        sharedIntents: [],
        reasons: ['insufficient_overlap'],
      },
    },
  };
}

beforeEach(() => {
  mockGetPassportProjection.mockReset();
  mockPush.mockReset();
  // Default: the server permits a make-plan (can_make_plan true). Individual
  // tests override to prove the CTA is gated on the SERVER capability (§30).
  mockGetPassportProjection.mockResolvedValue(projectionWithMakePlan(true));
});

/** Every word on the page and every word it speaks. The drawings of the cover are full of decimals of their own, so a number is looked for in these. */
function words(node: unknown): string {
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(words).join('\n');
  if (!node || typeof node !== 'object') return '';
  const { props = {}, children } = node as { props?: Record<string, unknown>; children?: unknown };
  const value = props.accessibilityValue as { text?: string } | undefined;
  return [props.accessibilityLabel, props.accessibilityHint, value?.text, props.placeholder, words(children)].filter(Boolean).join('\n');
}

describe('SharedContextScreen', () => {
  it('renders explainable overlap facts and the qualitative summary label', async () => {

    await render(<SharedContextScreen userId="them" otherName="Mai" />);

    // Qualitative label (NOT a numeric score)
    await waitFor(() => expect(screen.getByText('Strong travel overlap')).toBeTruthy());

    // Contributing facts (TABLE 17) — labels + coarse detail
    expect(screen.getByText('Both in the same city')).toBeTruthy();
    expect(screen.getByText('Da Nang')).toBeTruthy();
    expect(screen.getByText('Both free tonight')).toBeTruthy();
    expect(screen.getByText('3 mutual follows')).toBeTruthy(); // counts ARE allowed
    expect(screen.getByText('2 shared cities')).toBeTruthy();
    expect(screen.getByText('Nightlife · Food')).toBeTruthy();
    expect(screen.getByText('Both heading to the same place')).toBeTruthy();
  });

  it('never renders a dating-style numeric match score (§18 / TABLE 18)', async () => {

    await render(<SharedContextScreen userId="them" otherName="Mai" />);
    await waitFor(() => expect(screen.getByText('Strong travel overlap')).toBeTruthy());

    const treeText = words(screen.toJSON());
    // No percentage, no "/100", no "N% match" compatibility number anywhere.
    expect(treeText).not.toMatch(/\d+\s*%/);
    expect(treeText).not.toContain('/100');
    expect(treeText.toLowerCase()).not.toMatch(/\d+\s*%?\s*match/);
  });

  it('shows the "See What You Could Do" CTA wired to the Compass handoff (§18)', async () => {

    await render(<SharedContextScreen userId="them" otherName="Mai" />);

    const cta = await waitFor(() => screen.getByText('See What You Could Do'));
    fireEvent.press(cta);

    // Hands the seed to the Compass ask surface through an opaque reference.
    expect(mockPush).toHaveBeenCalledTimes(1);
    const arg = mockPush.mock.calls[0][0];
    expect(arg.pathname).toBe('/(tabs)/ai');
    expect(arg.params).toEqual({ passportPlan: expect.any(String) });
    const plan = takePassportPlan(arg.params.passportPlan);
    expect(plan).toBeTruthy();
    expect(await reviewPassportPlan(plan!)).toContain('Da Nang');
    expect(takePassportPlan(arg.params.passportPlan)).toBeNull();
  });

  it('withholds the make-plan CTA when the server capability can_make_plan is false (§30)', async () => {
    // Overlap is present AND the Compass handoff is eligible, but the SERVER
    // says this viewer may not make a plan. The action must NOT be offered — the
    // client never recreates the policy from the fact set (§30).
    mockGetPassportProjection.mockResolvedValue(projectionWithMakePlan(false));

    await render(<SharedContextScreen userId="them" otherName="Mai" />);

    // The overlap still renders…
    await waitFor(() => expect(screen.getByText('Strong travel overlap')).toBeTruthy());
    // …but the make-plan CTA is withheld because the capability is false.
    expect(screen.queryByText('See What You Could Do')).toBeNull();
  });

  it('shows the empty-overlap state with no CTA when there are no shared facts', async () => {
    mockGetPassportProjection.mockResolvedValue(projectionWithMakePlan(false, emptyPayload()));

    await render(<SharedContextScreen userId="them" otherName="Mai" />);

    await waitFor(() => expect(screen.getByText('No shared context yet')).toBeTruthy());
    // No facts, and no Compass CTA in the empty state.
    expect(screen.queryByText('See What You Could Do')).toBeNull();
    expect(screen.queryByText('Both in the same city')).toBeNull();
  });

  it('shows an error card and recovers on retry', async () => {
    mockGetPassportProjection.mockResolvedValueOnce({ ok: false, message: 'Network error' });

    await render(<SharedContextScreen userId="them" otherName="Mai" />);

    await waitFor(() =>
      expect(screen.getByText("Couldn't load shared context")).toBeTruthy(),
    );

    // Retry resolves with an empty (but valid) overlap → empty state.
    mockGetPassportProjection.mockResolvedValueOnce(projectionWithMakePlan(false, emptyPayload()));
    fireEvent.press(screen.getByText('Tap to retry'));

    await waitFor(() =>
      expect(screen.getByText('No shared context yet')).toBeTruthy(),
    );
  });
});
