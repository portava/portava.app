/**
 * Discovery Trending, user-facing (owner decision 2026-10-04). SHOWN RED FIRST:
 * the view did not exist at `2e46835263`. Off, no-run and failed are each said
 * in words; none is drawn as "nothing is trending"; rows carry no number.
 */
import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react-native';
import { TrendingView } from '../TrendingView.tsx';
import { DiscoveryExploreLinks, exploreHref } from '../../DiscoveryExploreLinks.tsx';

import { noteDiscoveryViewer } from '../../../../services/discoveryViewerScope.ts';
import { _resetHiddenChoices, hideChoice, showAgain } from '../../../../services/hiddenChoices.ts';
import { patchCompassPreferences } from '../../../../services/compass.ts';

jest.mock('../../../../services/compass.ts', () => ({ ...jest.requireActual('../../../../services/compass.ts'), patchCompassPreferences: jest.fn() }));
jest.mock('../../../../services/messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../../../../services/messagingOwnerRequest.ts'), captureMessagingOwnerRequest: () => ({ ownerId: 'me', sessionId: 's', isCurrent: () => true }),
}));

const reason = { code: 'gaining_independent_groups', text: 'More separate groups are visiting than before.' };
const list = (over: Record<string, unknown> = {}) => ({
  state: 'ok', data: { action: 'places', destination: 'lisbon', places: [{ placeId: 'p1', state: 'trending', reason }], areas: [], trails: [], unavailable: null, trailsUnavailable: null, basis: null, ...over },
});
const placeName = jest.fn().mockResolvedValue({ state: 'ok', data: { name: 'Time Out Market', category: 'food' } });

it('reads the city it opened on, names each place, gives the server\'s reason, and links the place', async () => {
  const load = jest.fn().mockResolvedValue(list());
  const onNavigate = jest.fn();
  await render(<TrendingView initialDestination="Lisbon" onNavigate={onNavigate} load={load} loadPlaceName={placeName} />);
  await waitFor(() => screen.getByText('Time Out Market'));
  expect(load).toHaveBeenCalledWith('places', 'Lisbon');
  expect(screen.getByText(`Trending · ${reason.text}`)).toBeTruthy();
  await fireEvent.press(screen.getByTestId('trending-place-p1'));
  expect(onNavigate).toHaveBeenCalledWith('/place/p1');
});

it('switching tab reads that list; emerging Trails link to the Trail', async () => {
  const load = jest.fn().mockImplementation(async (a: string) => a === 'emerging'
    ? list({ action: 'emerging', places: [], trails: [{ trailId: 't1', state: 'emerging', reason }] })
    : list());
  const onNavigate = jest.fn();
  await render(<TrendingView initialDestination="Lisbon" onNavigate={onNavigate} load={load} loadPlaceName={placeName} />);
  await waitFor(() => screen.getByTestId('trending-place-p1'));
  await fireEvent.press(screen.getByTestId('trending-tab-emerging'));
  await waitFor(() => screen.getByTestId('trending-trail-t1'));
  await fireEvent.press(screen.getByTestId('trending-trail-t1'));
  expect(onNavigate).toHaveBeenCalledWith('/trails/t1');
});

it('off, a list with no current run, and a failed read are each said — none is "nothing is trending"', async () => {
  await render(<TrendingView initialDestination="Lisbon" onNavigate={jest.fn()} load={jest.fn().mockResolvedValue({ state: 'off' })} loadPlaceName={placeName} />);
  await waitFor(() => screen.getByText("Trending isn't available yet."));
  expect(screen.queryByTestId('trending-empty')).toBeNull();

  await render(<TrendingView initialDestination="Lisbon" onNavigate={jest.fn()} load={jest.fn().mockResolvedValue(list({ places: [], unavailable: 'no_snapshot' }))} loadPlaceName={placeName} />);
  await waitFor(() => screen.getByTestId('trending-list-unavailable'));
  expect(screen.queryByTestId('trending-empty')).toBeNull();

  const retry = jest.fn().mockResolvedValueOnce({ state: 'unavailable', detail: 'HTTP 503' }).mockResolvedValue(list());
  await render(<TrendingView initialDestination="Lisbon" onNavigate={jest.fn()} load={retry} loadPlaceName={placeName} />);
  await waitFor(() => screen.getByTestId('trending-retry'));
  await fireEvent.press(screen.getByTestId('trending-retry'));
  await waitFor(() => screen.getByTestId('trending-place-p1'));
});

it('no city: asks for one and makes no request', async () => {
  const load = jest.fn();
  await render(<TrendingView onNavigate={jest.fn()} load={load} loadPlaceName={placeName} />);
  await waitFor(() => screen.getByTestId('trending-no-city'));
  expect(load).not.toHaveBeenCalled();
});

it('the Discovery tab links carry the city into both screens', async () => {
  expect(exploreHref('trails', 'Ho Chi Minh City')).toBe('/trails?destination=Ho%20Chi%20Minh%20City');
  expect(exploreHref('trending', null)).toBe('/trending');
  const onNavigate = jest.fn();
  await render(<DiscoveryExploreLinks city="Lisbon" onNavigate={onNavigate} />);
  await fireEvent.press(screen.getByTestId('discovery-link-trending'));
  expect(onNavigate).toHaveBeenCalledWith('/trending?destination=Lisbon');
});

// NOTE: intentionally exhaustive — the Discovery tab's Trending chip exists only while both trending flags are on
// (both are off in production); the last case is about the chip's link, so they are on here. The gate itself:
// DiscoveryExploreLinks.trendingGate.component.test.tsx.
jest.mock('../../../../context/FeatureFlagsContext', () => ({
  useFeatureFlags: () => ({ isEnabled: (k: string) => k === 'discovery_trending_api_enabled' || k === 'discovery_trend_lists_enabled', loading: false }),
}));

it('drops an in-flight personalized result when the viewer changes', async()=>{
  noteDiscoveryViewer('u:first');
  let finish!: (v: unknown)=>void;
  const load=jest.fn().mockResolvedValueOnce(list()).mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}))
    .mockResolvedValueOnce({state:'off'});
  await render(<TrendingView initialDestination="Lisbon" onNavigate={()=>{}} load={load} loadPlaceName={placeName}/>);
  await screen.findByText('Time Out Market');
  await fireEvent.press(screen.getByText('For you'));
  await act(()=>noteDiscoveryViewer('u:second'));
  await act(()=>finish(list({action:'for-you',basis:'affinity'})));
  expect(await screen.findByText("Trending isn't available yet.")).toBeTruthy();
  expect(screen.queryByText('Time Out Market')).toBeNull();
});

describe('the ⋯ menu of a place', () => {
  const feedback = { category: 'nightlife', hashtags: [] };
  const show = async (places: unknown[]) => render(<TrendingView initialDestination="Lisbon" onNavigate={jest.fn()} load={jest.fn().mockResolvedValue(list({ places }))} loadPlaceName={placeName} />);
  beforeEach(() => { noteDiscoveryViewer('u:me'); _resetHiddenChoices(); (patchCompassPreferences as jest.Mock).mockReset().mockResolvedValue({ ok: true }); });

  it('hides its category at once, saves it, leaves the others, and brings it back', async () => {
    await show([{ placeId: 'p1', state: 'trending', reason, feedback }, { placeId: 'p2', state: 'trending', reason, feedback: { category: 'food', hashtags: [] } }]);
    await waitFor(() => screen.getByTestId('trending-place-p1'));
    await fireEvent.press(screen.getAllByLabelText('Hide this category')[0]);
    await fireEvent.press(await screen.findByText(/^Hide this category \(/));
    await waitFor(() => expect(screen.queryByTestId('trending-place-p1')).toBeNull());
    expect(screen.getByTestId('trending-place-p2')).toBeTruthy();
    expect(patchCompassPreferences).toHaveBeenCalledWith({ list_changes: { hidden_categories: { add: ['nightlife'] } } }, expect.anything());
    await act(async () => { showAgain('category', 'nightlife'); });
    expect(screen.getByTestId('trending-place-p1')).toBeTruthy();
  });

  it('says it when all of them are hidden, and never "nothing is gaining"', async () => {
    await show([{ placeId: 'p1', state: 'trending', reason, feedback }]);
    await waitFor(() => screen.getByTestId('trending-place-p1'));
    await act(async () => { await hideChoice('category', 'nightlife'); });
    expect(screen.getByTestId('trending-all-hidden')).toBeTruthy();
    expect(screen.queryByTestId('trending-empty')).toBeNull();
  });

  it('is not there for a server that sends no category', async () => {
    await show([{ placeId: 'p1', state: 'trending', reason }]);
    await waitFor(() => screen.getByTestId('trending-place-p1'));
    expect(screen.queryByLabelText('Hide this category')).toBeNull();
  });
});
