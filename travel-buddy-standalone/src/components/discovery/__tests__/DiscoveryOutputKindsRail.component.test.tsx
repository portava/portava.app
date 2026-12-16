/**
 * DiscoveryOutputKindsRail — the client asks for `01` §4's three output kinds
 * only behind the server's own flag (census-discovery §94, lane W11-X2;
 * §91.7 item 2; DC-01).
 *
 *   O1  flag OFF: nothing renders and NO request is sent (the For You tab is
 *       unchanged)
 *   O2  signed out, or emerging discoveries with no destination: no request
 *   O3  flag ON: the server's page, in the server's order
 *   O4  a failed read (503 → unavailable) is never silence: the browse list's
 *       no-rows sentence (register D-W10-S1-2)
 *   O5  an empty page, a 404 and a transport failure render nothing
 *   O6  ForYouTab renders the rail for all three kinds (wiring), with the tab's refreshKey; O7 (§97) a new key refetches a failed rail
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { readFileSync } from 'fs';
import { join } from 'path';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { Share } from 'react-native';
import * as linking from 'expo-linking';
import * as service from '../../../services/rentABuddy.ts';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { DiscoveryOutputKindsRail } from '../DiscoveryOutputKindsRail.tsx';

jest.mock('expo-linking', () => ({ ...jest.requireActual('expo-linking'), createURL: jest.fn() }));

let mockFlags: Record<string, boolean> = {};
// NOTE: intentionally exhaustive — the provider fetches /api/feature-flags;
// this file sets the flags directly.
jest.mock('../../../context/FeatureFlagsContext', () => ({
  useFeatureFlags: () => ({ isEnabled: (k: string) => mockFlags[k] === true, isLivePlacesEnabled: () => false, loading: false }),
}));

const mockGet = jest.fn();
jest.mock('../../../services/discoveryRecommendations', () => ({
  ...jest.requireActual('../../../services/discoveryRecommendations'),
  getOutputKindRecommendations: (...args: unknown[]) => mockGet(...(args as [])),
}));

beforeEach(() => { jest.clearAllMocks(); mockFlags = {}; setDiscoveryViewerFromSession('viewer'); });

const trails = [{ id: 't2', title: 'Rooftops of Miami', destination: 'miami' }, { id: 't1', title: 'Beach mornings', destination: 'miami' }];

describe('DiscoveryOutputKindsRail (§94)', () => {
  it('O1 flag OFF: renders nothing and sends no request', async () => {
    mockGet.mockResolvedValue({ ok: true, kind: 'trails', rankedBy: 'pde', items: trails });
    const { toJSON } = await render(<DiscoveryOutputKindsRail kind="trails" destination="Miami" enabled />);
    await new Promise((r) => setTimeout(r, 20));
    expect(mockGet).not.toHaveBeenCalled();
    expect(toJSON()).toBeNull();
  });

  it('O2 signed out, or emerging discoveries with no destination: no request', async () => {
    mockFlags = { discovery_output_kinds_enabled: true };
    mockGet.mockResolvedValue({ ok: true, kind: 'trails', rankedBy: 'pde', items: trails });
    await render(<DiscoveryOutputKindsRail kind="trails" destination="Miami" enabled={false} />);
    await render(<DiscoveryOutputKindsRail kind="emerging_discoveries" destination={null} enabled />);
    await new Promise((r) => setTimeout(r, 20));
    expect(mockGet).not.toHaveBeenCalled();
  });

  it("O3 flag ON: the server's page, in the server's order", async () => {
    mockFlags = { discovery_output_kinds_enabled: true };
    mockGet.mockResolvedValue({ ok: true, kind: 'trails', rankedBy: 'pde', items: trails });
    const { findByTestId, getAllByTestId, queryByText } = await render(<DiscoveryOutputKindsRail kind="trails" destination="Miami" enabled />);
    expect(await findByTestId('discovery-output-kind-trails')).toBeTruthy();
    expect(mockGet).toHaveBeenCalledWith('trails', { destination: 'Miami' });
    expect(getAllByTestId(/^discovery-output-kind-item-/).map((n) => n.props.testID)).toEqual(['discovery-output-kind-item-t2', 'discovery-output-kind-item-t1']);
    expect(queryByText('Rooftops of Miami')).not.toBeNull();
  });

  it('O4 a failed read is never silence: the browse list no-rows sentence', async () => {
    mockFlags = { discovery_output_kinds_enabled: true };
    mockGet.mockResolvedValue({ ok: false, reason: 'unavailable' });
    const { findByTestId, queryByText } = await render(<DiscoveryOutputKindsRail kind="trails" destination="Miami" enabled />);
    expect(await findByTestId('discovery-output-kind-trails-unavailable')).toBeTruthy();
    expect(queryByText('Some trails couldn’t be loaded just now')).not.toBeNull();
    expect(queryByText('This is on our side, not your filters. Try again in a moment.')).not.toBeNull();
  });

  for (const [name, answer] of [
    ['an empty page', { ok: true, kind: 'trails', rankedBy: 'pde', items: [] }],
    ['a 404 (flag off at the server)', { ok: false, reason: 'disabled' }],
    ['a transport failure', { ok: false, reason: 'network' }],
  ] as const) {
    it(`O5 ${name} renders nothing`, async () => {
      mockFlags = { discovery_output_kinds_enabled: true };
      mockGet.mockResolvedValue(answer);
      const { toJSON } = await render(<DiscoveryOutputKindsRail kind="trails" destination="Miami" enabled />);
      await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1));
      await new Promise((r) => setTimeout(r, 10));
      expect(toJSON()).toBeNull();
    });
  }

  it('O6 ForYouTab renders the rail for all three kinds, gated on the viewer being signed in', () => {
    const src = readFileSync(join(__dirname, '..', 'ForYouTab.tsx'), 'utf8');
    expect(src).toContain("import { DiscoveryOutputKindsRail } from './DiscoveryOutputKindsRail.tsx';");
    // Restated by §98 (register D-W11X2-16): the rails also take the tab's pull, so the wiring now carries refreshKey.
    expect(src).toContain("{(['trails', 'shared_moments', 'emerging_discoveries'] as const).map((k) => <DiscoveryOutputKindsRail key={k} kind={k} destination={destination} enabled={isAuthed} refreshKey={railRefreshKey} />)}");
  });

  it('O7 (§98) a failed rail refetches on a new refreshKey, the tab\'s pull, and not on a re-render with the same key', async () => {
    mockFlags = { discovery_output_kinds_enabled: true };
    mockGet.mockResolvedValue({ ok: false, reason: 'unavailable' });
    const r = await render(<DiscoveryOutputKindsRail kind="trails" destination="Miami" enabled refreshKey={0} />);
    expect(await r.findByTestId('discovery-output-kind-trails-unavailable')).toBeTruthy();
    const before = mockGet.mock.calls.length;

    await r.rerender(<DiscoveryOutputKindsRail kind="trails" destination="Miami" enabled refreshKey={0} />);
    await new Promise((res) => setTimeout(res, 10));
    expect(mockGet.mock.calls.length).toBe(before);

    mockGet.mockResolvedValue({ ok: true, kind: 'trails', rankedBy: 'pde', items: trails });
    await r.rerender(<DiscoveryOutputKindsRail kind="trails" destination="Miami" enabled refreshKey={1} />);
    expect(await r.findByTestId('discovery-output-kind-trails')).toBeTruthy();
    expect(mockGet.mock.calls.length).toBeGreaterThan(before);
    expect(r.queryByTestId('discovery-output-kind-trails-unavailable')).toBeNull();

    // Every pull, not only the first: the next key refetches again.
    const afterFirst = mockGet.mock.calls.length;
    mockGet.mockResolvedValue({ ok: false, reason: 'unavailable' });
    await r.rerender(<DiscoveryOutputKindsRail kind="trails" destination="Miami" enabled refreshKey={2} />);
    expect(await r.findByTestId('discovery-output-kind-trails-unavailable')).toBeTruthy();
    expect(mockGet.mock.calls.length).toBeGreaterThan(afterFirst);
  });
});

describe('pilot tour sharing', () => {
  afterEach(() => jest.restoreAllMocks());

  it('uses the selected signed Trail recommendation and shares only its opaque listing link', async () => {
    const issue = jest.spyOn(service, 'issueBuddyReferralLinks').mockResolvedValue({ ok: true, data: { links: [
      { linkId: 'first-link', buddyId: 'first-host', label: 'First tour' },
      { linkId: 'chosen-link', buddyId: 'second-host', label: 'Second tour' },
    ] } });
    const url = jest.mocked(linking.createURL).mockReturnValue('travelbuddy://buddy/second-host?referralLink=chosen-link');
    const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' });
    mockGet.mockResolvedValue({ ok: true, kind: 'trails', rankedBy: 'pde', items: [
      { id: 'trail-one', title: 'Synthetic Trail', recommendationId: 'served-token' },
    ] });
    mockFlags = { discovery_output_kinds_enabled: true };
    const screen = await render(<DiscoveryOutputKindsRail kind="trails" destination={null} enabled={true} />);
    await screen.findByText('Synthetic Trail');
    expect(screen.queryByText('Share a tour')).toBeNull();
    expect(issue).not.toHaveBeenCalled();
    mockFlags.discovery_booking_referral_pilot = true;
    await screen.rerender(<DiscoveryOutputKindsRail kind="trails" destination={null} enabled={true} />);
    await fireEvent.press(screen.getByText('Share a tour'));
    await fireEvent.press(await screen.findByText('Second tour'));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(issue).toHaveBeenCalledWith('trail', 'trail-one', 'served-token');
    expect(url).toHaveBeenCalledWith('buddy/second-host', { queryParams: { referralLink: 'chosen-link' } });
    expect(share).toHaveBeenCalledWith({ message: 'travelbuddy://buddy/second-host?referralLink=chosen-link' });
  });

  it('hides an old listing picker and rechecks the selected tour before native sharing', async () => {
    const first = { linkId: 'first', buddyId: 'first-host', label: 'First tour' };
    const second = { linkId: 'second', buddyId: 'second-host', label: 'Second tour' };
    const issue = jest.spyOn(service, 'issueBuddyReferralLinks').mockResolvedValue({ ok: true, data: { links: [first, second] } });
    const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' });
    mockFlags = { discovery_output_kinds_enabled: true, discovery_booking_referral_pilot: true };
    mockGet.mockResolvedValue({ ok: true, kind: 'trails', rankedBy: 'pde', items: [
      { id: 'trail-one', title: 'Synthetic Trail', recommendationId: 'served-token' },
    ] });
    jest.useFakeTimers();
    try {
      const screen = await render(<DiscoveryOutputKindsRail kind="trails" destination={null} enabled />);
      await fireEvent.press(await screen.findByText('Share a tour'));
      await screen.findByText('Second tour');
      await act(async () => { await jest.advanceTimersByTimeAsync(20_000); });
      expect(screen.queryByText('Second tour')).toBeNull();
      await fireEvent.press(screen.getByText('Share a tour'));
      issue.mockResolvedValueOnce({ ok: true, data: { links: [first] } });
      await fireEvent.press(await screen.findByText('Second tour'));
      expect(share).not.toHaveBeenCalled();
      expect(screen.queryByText('Second tour')).toBeNull();
      expect(await screen.findByText('That tour is no longer available to share.')).toBeTruthy();
    } finally { jest.useRealTimers(); }
  });

});

it('clears accepted Shared Moments on an account switch and discards responses from the previous account', async () => {
  mockFlags = { discovery_output_kinds_enabled: true };
  const page = (title: string) => ({ ok: true, kind: 'shared_moments', rankedBy: 'pde', items: [{ id: title, title, city: null }] });
  let releaseRefresh!: (result: ReturnType<typeof page>) => void;
  let releaseSecond!: (result: ReturnType<typeof page>) => void;
  mockGet.mockResolvedValueOnce(page('First moment'))
    .mockImplementationOnce(() => new Promise(resolve => { releaseRefresh = resolve; }))
    .mockImplementationOnce(() => new Promise(resolve => { releaseSecond = resolve; }));
  const rail = (refreshKey: number) => <DiscoveryOutputKindsRail kind="shared_moments" destination={null} enabled refreshKey={refreshKey} />;
  const view = await render(rail(0));
  await view.findByText('First moment');
  await view.rerender(rail(1));
  await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2));
  await act(async () => setDiscoveryViewerFromSession('second'));
  expect(view.queryByText('First moment')).toBeNull();
  await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(3));
  await act(async () => releaseRefresh(page('Late first moment')));
  expect(view.queryByText('Late first moment')).toBeNull();
  await act(async () => releaseSecond(page('Second moment')));
  await view.findByText('Second moment');
  await act(async () => setDiscoveryViewerFromSession(null));
  expect(view.queryByText('Second moment')).toBeNull();
  expect(mockGet).toHaveBeenCalledTimes(3);
  await view.unmount();
});
