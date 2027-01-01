/**
 * The posters of the hidden gems carry everything their old cards did: open, save, plan, route, report, hide, and who
 * shared them.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { DiscoveryItem } from '../../../../data/discovery.ts';
import { CityGems } from '../CityGems.tsx';

const mockPush = jest.fn(), mockSave = jest.fn(), mockReport = jest.fn(), mockLive = jest.fn(), mockSeen = jest.fn();
// NOTE: intentionally exhaustive, only the navigation matters.
jest.mock('expo-router', () => ({ router: { push: (...args: unknown[]) => mockPush(...args) } }));
// NOTE: intentionally exhaustive, the real module imports Supabase.
jest.mock('../../../../services/discovery', () => ({
  saveCommunityPlace: (...args: unknown[]) => mockSave(...args), reportCommunityPlace: (...args: unknown[]) => mockReport(...args),
  getPlaceLiveStatusCached: (...args: unknown[]) => mockLive(...args),
}));
// NOTE: intentional stub, it binds an action to the signed-in account and has its own tests.
jest.mock('../../../../services/forThisAccount', () => ({ forThisAccount: (run: unknown) => run }));
// NOTE: intentional stub, reads the network.
jest.mock('../../../../hooks/useHighlightRingState', () => ({ useHighlightRingState: () => null }));
const mockViews = new Map<string, () => Promise<unknown>>();
// NOTE: intentional stub, watching a card has its own tests; a case brings a poster into view with mockViews.
jest.mock('../../../../features/eventMenu/useVisibleEvent', () => ({ useVisibleEvent: (id: string, about: string | undefined, ask: (id: string, about: string) => Promise<unknown>) => {
  if (about) mockViews.set(id, () => ask(id, about)); else mockViews.delete(id);
  return { current: null };
} }));
// NOTE: the frame that reports an impression, reduced to what it was told.
jest.mock('../../VisibleRecommendation', () => ({ VisibleRecommendation: ({ item, token, children }: { item: string; token?: string; children: React.ReactNode }) => { mockSeen(item, token); return children; } }));
// NOTE: intentional stubs, each has its own tests; they stand for the actions the poster has to keep.
jest.mock('../../../PlaceQuickActions', () => { const { Text } = jest.requireActual('react-native'); return { PlaceQuickActions: ({ recommendationId }: { recommendationId?: string }) => <Text>{`plan ${recommendationId}`}</Text> }; });
// NOTE: as above.
jest.mock('../../../compass/HideCardMenu', () => { const { Text } = jest.requireActual('react-native'); return { HideCardMenu: ({ label }: { label: string }) => <Text>{label}</Text> }; });
// NOTE: intentional stub, pulls the video player.
jest.mock('../../../HighlightViewer', () => ({ HighlightViewer: () => null }));

const gem = { id: 'g1', name: 'Staircase bar', neighborhood: 'Shimokitazawa', placeType: 'hidden_gem', category: 'nightlife', recommendationId: 'token-g1', submittedBy: { id: 'u1', handle: 'seo', displayName: 'Seo' } } as unknown as DiscoveryItem;
const open = jest.fn(), saved = jest.fn(), route = jest.fn();
const rail = (savedIds: ReadonlySet<string> = new Set()) => <CityGems gems={[gem]} savedIds={savedIds} onSaved={saved} onOpen={open} onAddToRoute={route} />;
beforeEach(() => { jest.clearAllMocks(); mockViews.clear(); mockLive.mockResolvedValue({ available: false }); });

it('opens the gem, leads to all gems, and is reported once with its own token', async () => {
  await render(rail());
  await fireEvent.press(screen.getByLabelText('Staircase bar, Shimokitazawa'));
  expect(open).toHaveBeenCalledWith('g1');
  await fireEvent.press(screen.getByLabelText('All hidden gems'));
  expect(mockPush).toHaveBeenCalledWith('/gems');
  expect(mockSeen).toHaveBeenCalledWith('g1', 'token-g1');
});

it('a double tap of VoiceOver opens the gem while its tools lie over the middle', async () => {
  await render(rail());
  await fireEvent.press(screen.getByLabelText('More for Staircase bar'));
  await fireEvent(screen.getByLabelText('Staircase bar, Shimokitazawa'), 'accessibilityTap');
  expect(open.mock.calls).toEqual([['g1']]);
  expect(route).not.toHaveBeenCalled();
});

it('saves only when the server took it, and shows what is saved already', async () => {
  mockSave.mockResolvedValueOnce({ ok: true });
  const view = await render(rail());
  await fireEvent.press(screen.getByLabelText('Save Staircase bar'));
  await waitFor(() => expect(saved).toHaveBeenCalledWith('g1'));
  await view.rerender(rail(new Set(['g1'])));
  expect(screen.getByLabelText('Saved Staircase bar').props.accessibilityState).toEqual(expect.objectContaining({ selected: true, disabled: true }));
});

it('counts the save of the person who sees it, and never less than the server', async () => {
  const counted = (savedCount: number, ids: ReadonlySet<string> = new Set()) => <CityGems gems={[{ ...gem, savedCount } as DiscoveryItem]} savedIds={ids} onSaved={saved} onOpen={open} onAddToRoute={route} />;
  mockSave.mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true });
  const told = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = await render(counted(4));
  await fireEvent.press(screen.getByLabelText('Save Staircase bar'));
  await waitFor(() => expect(told).toHaveBeenCalled());
  expect(screen.getByText(/Saved by 4/)).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Save Staircase bar'));
  await waitFor(() => expect(saved).toHaveBeenCalledWith('g1'));
  await view.rerender(counted(4, new Set(['g1'])));
  expect(screen.getByText(/Saved by 5/)).toBeTruthy();
  // The next answer of the server has it, and others too.
  await view.rerender(counted(7, new Set(['g1'])));
  expect(screen.getByText(/Saved by 7/)).toBeTruthy();
  // Others took theirs back: the number of before is not held on to.
  await view.rerender(counted(3, new Set(['g1'])));
  expect(screen.getByText(/Saved by 3/)).toBeTruthy();
  told.mockRestore();
});

it('does not claim to have saved what the server refused', async () => {
  const told = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  mockSave.mockResolvedValueOnce({ ok: false, error: 'offline' });
  await render(rail());
  await fireEvent.press(screen.getByLabelText('Save Staircase bar'));
  await waitFor(() => expect(told).toHaveBeenCalled());
  expect(saved).not.toHaveBeenCalled();
  told.mockRestore();
});

it('keeps planning, the route, the report and hiding behind one button', async () => {
  const asked = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  mockReport.mockResolvedValue({ ok: true });
  await render(rail());
  expect(screen.queryByText('Route')).toBeNull();
  await fireEvent.press(screen.getByLabelText('More for Staircase bar'));
  expect(screen.getByText('plan token-g1')).toBeTruthy();
  expect(screen.getByText('Hide or mute from Staircase bar')).toBeTruthy();
  await fireEvent.press(screen.getByText('Route'));
  expect(route).toHaveBeenCalledWith(expect.objectContaining({ id: 'g1', sourceType: 'hidden_gem', lat: null, lng: null }));
  await fireEvent.press(screen.getByLabelText('Report gem'));
  const [title, , reasons] = asked.mock.calls[0]!;
  expect(title).toBe('Report this place');
  expect(reasons!.map(reason => reason.text)).toEqual(['Spam', 'Offensive', 'Inaccurate', 'Unsafe', 'Duplicate', 'Other', 'Cancel']);
  await act(async () => { reasons![3]!.onPress!(); });
  expect(mockReport).toHaveBeenCalledWith('g1', 'unsafe');
  expect(await screen.findByLabelText('Gem reported')).toBeTruthy();
  asked.mockRestore();
});

it('says who shared it, and that leads to their profile', async () => {
  await render(rail());
  await fireEvent.press(screen.getByText(/^Shared by (?!travelers)/));
  expect(mockPush).toHaveBeenCalledWith('/u/seo');
});

it('asks whether it is open when it comes into view, and shows only a confirmed answer', async () => {
  const placed = { ...gem, lat: 35.66, lng: 139.66 } as DiscoveryItem;
  const rail = () => <CityGems gems={[placed]} savedIds={new Set()} onSaved={saved} onOpen={open} />;
  mockLive.mockRejectedValueOnce(new Error('offline'));
  await render(rail());
  expect(mockLive).not.toHaveBeenCalled();
  await act(async () => { await mockViews.get('g1')!(); });
  expect(screen.queryByTestId('gem-open-now-g1')).toBeNull();
  mockLive.mockResolvedValueOnce({ available: true, openNow: true });
  await act(async () => { await mockViews.get('g1')!(); });
  expect(mockLive).toHaveBeenLastCalledWith('Staircase bar', { lat: 35.66, lng: 139.66 });
  expect(screen.getByLabelText('Open now, checked live')).toBeTruthy();
});

it('asks nothing about a gem whose place on the map is not known', async () => {
  await render(rail());
  expect(mockViews.has('g1')).toBe(false);
});

it('shows a photograph only when the gem has one of its own, never one of its kind', async () => {
  const pictures = () => JSON.stringify(screen.toJSON()).match(/https?:[^"]+|assets\/fallbacks[^"]*|testUri/g) ?? [];
  const view = await render(rail());
  expect(pictures()).toEqual([]);
  const own = 'https://example.test/staircase.jpg';
  await view.rerender(<CityGems gems={[{ ...gem, imageUrl: own }]} savedIds={new Set()} onSaved={saved} onOpen={open} onAddToRoute={route} />);
  expect(pictures().some((uri) => uri.startsWith(own))).toBe(true);
});
