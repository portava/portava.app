/**
 * Discovery audience lab — the Discovery Wall's saved-place state across a
 * change of traveler on one device (warm module, same process). The real
 * DiscoveryWall module and Discovery scope are mounted; only the save request
 * and native-only children are stubbed (the same seam as
 * DiscoveryWall.byline.component.test.tsx). Expectation: work/fixtures/expected.md M1.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';

// NOTE: exhaustive on purpose — the save request is the observed boundary; spreading requireActual would pull supabase.
const mockSaves: string[] = [];
jest.mock('../../services/discovery.ts', () => ({
  saveCommunityPlace: jest.fn(async (id: string) => { mockSaves.push(id); return { ok: true }; }),
  reportCommunityPlace: jest.fn(async () => ({ ok: true })),
  getPlaceLiveStatusCached: jest.fn(async () => null),
}));
// NOTE: exhaustive on purpose — the real provider needs navigation context; cards only call usePlanPicker.
jest.mock('../PlanPickerController.tsx', () => ({ usePlanPicker: () => ({ open: jest.fn(), isAdded: () => false }) }));
// NOTE: exhaustive on purpose — the real hook hits highlight services; null disables the ring.
jest.mock('../../hooks/useHighlightRingState.ts', () => ({ useHighlightRingState: () => null }));
jest.mock('../HighlightRing.tsx', () => {
  const React = require('react');
  const { View } = require('react-native');
  return { HighlightRing: ({ children }: { children?: React.ReactNode }) => React.createElement(View, null, children) };
});
// NOTE: exhaustive on purpose — modal viewer and share sheet are not under test.
jest.mock('../HighlightViewer.tsx', () => ({ HighlightViewer: () => null }));
jest.mock('../DiscoveryShareSheet.tsx', () => ({ DiscoveryShareSheet: () => null }));
// NOTE: exhaustive on purpose — only removeSaved is imported by DiscoveryWall.
jest.mock('../../services/discoveryBookmarks.ts', () => ({ removeSaved: jest.fn(async () => {}) }));

import { saveCommunityPlace } from '../../services/discovery.ts';
import { TravelerPickCard, prefillSavedPlaceIds } from '../DiscoveryWall.tsx';
import type { TravelerPick } from '../../data/discovery.ts';

const pick = (id: string): TravelerPick => ({
  id, user: { id: 'author-c', name: null, displayName: 'C', handle: 'c', avatarUrl: null } as unknown as TravelerPick['user'],
  place: 'Place ' + id, note: '', city: 'Lab City', rating: undefined, tag: 'Place', timeAgo: 'now',
  source: 'traveler', status: 'provisional', verified: false, lat: null, lng: null,
} as unknown as TravelerPick);

beforeEach(() => { mockSaves.length = 0; _resetDiscoveryViewerScopeForTests(); });

it('M1 traveler B does not inherit traveler A\'s saved places after sign-out and sign-in', async () => {
  setDiscoveryViewerFromSession('traveler-a');
  // A's own saved-ids read (ForYouTab prefill) and an explicit save by A.
  prefillSavedPlaceIds(['saved-by-a']);
  const aView = await render(<TravelerPickCard pick={pick('tapped-by-a')} />);
  await act(async () => { fireEvent.press(screen.getByText('Save')); });
  expect(mockSaves).toEqual(['tapped-by-a']);
  await aView.unmount();
  // Same device: A signs out, B signs in.
  setDiscoveryViewerFromSession(null);
  setDiscoveryViewerFromSession('traveler-b');
  const bView = await render(<><TravelerPickCard pick={pick('saved-by-a')} /><TravelerPickCard pick={pick('tapped-by-a')} /></>);
  const labels = screen.getAllByText(/^Saved?$/).map(n => n.props.children);
  // B owns no saves: both cards must offer Save, and B's tap must send B's own request.
  expect(labels).toEqual(['Save', 'Save']);
  await act(async () => { fireEvent.press(screen.getAllByText('Save')[0]!); });
  expect(mockSaves).toEqual(['tapped-by-a', 'saved-by-a']);
  await bView.unmount();
});

it('control: the same traveler keeps their own saved state across a remount', async () => {
  setDiscoveryViewerFromSession('traveler-a');
  prefillSavedPlaceIds(['mine']);
  const view = await render(<TravelerPickCard pick={pick('mine')} />);
  expect(screen.getByText('Saved')).toBeTruthy();
  await view.unmount();
  const again = await render(<TravelerPickCard pick={pick('mine')} />);
  expect(screen.getByText('Saved')).toBeTruthy();
  await again.unmount();
});

it('retires a mounted card and ignores the old save while the new traveler saves', async () => {
  let resolveFirst!: (value: { ok: true }) => void;
  const delayed = new Promise<{ ok: true }>(resolve => { resolveFirst = resolve; });
  jest.mocked(saveCommunityPlace).mockImplementationOnce(() => delayed);
  setDiscoveryViewerFromSession('traveler-a');
  prefillSavedPlaceIds(['preloaded']);
  const view = await render(<><TravelerPickCard pick={pick('preloaded')} /><TravelerPickCard pick={pick('pending')} /></>);
  await act(async () => { fireEvent.press(screen.getByText('Save')); });
  await act(async () => setDiscoveryViewerFromSession('traveler-b'));
  expect(screen.getAllByText('Save')).toHaveLength(2);
  await act(async () => { fireEvent.press(screen.getAllByText('Save')[1]!); });
  expect(mockSaves).toEqual(['pending']);
  await act(async () => resolveFirst({ ok: true }));
  expect(screen.getAllByText('Saved')).toHaveLength(1);
  expect(screen.getByText('Saved by 1 travelers')).toBeTruthy();
  await view.unmount();
});
