import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { PeopleYouMayKnow } from '../PeopleYouMayKnow.tsx';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import type { TravelerSearchResult } from '../../services/follows.ts';

let mockViewer = 'first';
let mockPeople: TravelerSearchResult[];
let mockUnavailable = false;
const mockRead = jest.fn();
const mockFollow = jest.fn();
// NOTE: mock the session and network boundaries, keeping the strip and its real visibility lifecycle mounted.
jest.mock('../../context/SessionContext.tsx', () => ({ useSession: () => ({ userId: mockViewer, isAuthed: true }) }));
jest.mock('../../services/follows.ts', () => ({
  getSuggestedTravelers: (...args: unknown[]) => mockRead(...args),
  getFollowStatus: async () => ({ ok: true, data: { followingCount: 1 } }),
  clearSuggestionsSeen: jest.fn(), followUser: (...args: unknown[]) => mockFollow(...args),
}));
// NOTE: native image decoding and navigation are outside the suggestion visibility contract.
jest.mock('../ui/DisplayMediaImage.tsx', () => ({ AvatarImage: () => null }));
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
// NOTE: this fixture only needs an ordinary signed-in account's storage key.
jest.mock('../../services/suggestedTravelersDismissal.ts', () => ({ resolveSuggestedTravelersDismissedKey: async () => mockViewer }));
const traveler = (id: string): TravelerSearchResult => ({ id, username: id.toLowerCase(), displayName: id, avatarUrl: null, followerCount: 0, isFollowing: false, isPrivate: false });
const tick = async (ms: number) => { await act(async () => { await jest.advanceTimersByTimeAsync(ms); }); };
const response = (ids?: string[]) => mockUnavailable ? {ok:false, data:null} :
  {ok:true, data:mockPeople.filter(row => !ids || ids.includes(row.id))};

beforeEach(() => {
  jest.useFakeTimers();
  mockViewer = 'first';
  setDiscoveryViewerFromSession(mockViewer);
  mockUnavailable = false;
  mockPeople = [traveler('River'), traveler('Sage')];
  mockRead.mockReset().mockImplementation(async (_limit, ids?: string[]) => response(ids));
  mockFollow.mockReset().mockResolvedValue({ok:true});
  (router.push as jest.Mock).mockClear();
});
afterEach(() => { jest.useRealTimers(); });

it('rechecks displayed profiles without another impression, retains a neighbor and withholds stale rows on failure', async () => {
  const view = await render(<PeopleYouMayKnow />);
  expect(screen.getByText('River')).toBeTruthy();
  mockPeople = [traveler('Sage'), traveler('New')];
  await tick(20_000);
  expect(screen.queryByText('River')).toBeNull();
  expect(screen.queryByText('New')).toBeNull();
  expect(screen.getByText('Sage')).toBeTruthy();
  expect(mockRead.mock.calls).toEqual([[5], [5, ['River', 'Sage']]]);
  mockUnavailable = true;
  await tick(20_000);
  expect(screen.queryByText('Sage')).toBeNull();
  mockUnavailable = false;
  await tick(20_000);
  expect(screen.getByText('Sage')).toBeTruthy();
  await view.unmount();
});

it('checks a profile again on press and before following; a newly Invisible person cannot be opened or followed', async () => {
  const view = await render(<PeopleYouMayKnow />);
  mockPeople = [traveler('Sage')];
  await fireEvent.press(screen.getByLabelText('Follow River'));
  expect(mockFollow).not.toHaveBeenCalled();
  expect(screen.queryByText('River')).toBeNull();
  await fireEvent.press(screen.getByLabelText('View Sage'));
  expect(router.push).toHaveBeenCalledWith('/u/sage');
  mockUnavailable = true;
  await fireEvent.press(screen.getByLabelText('View Sage'));
  expect(router.push).toHaveBeenCalledTimes(1);
  await view.unmount();
});

it('undoing a dismissal after withdrawal cannot restore the previously displayed identity', async () => {
  const view = await render(<PeopleYouMayKnow />);
  await fireEvent.press(screen.getByLabelText('Dismiss suggestion for River'));
  await tick(800);
  expect(screen.queryByText('River')).toBeNull();
  mockPeople = [traveler('Sage')];
  await fireEvent.press(screen.getByText('Undo'));
  expect(screen.queryByText('River')).toBeNull();
  expect(screen.getByText('Sage')).toBeTruthy();
  await view.unmount();
});

it('discards the previous account’s delayed response after the viewer changes', async () => {
  let complete: (value: {ok:boolean; data:TravelerSearchResult[]}) => void = () => {};
  mockRead.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  const view = await render(<PeopleYouMayKnow />);
  expect(mockRead).toHaveBeenCalledTimes(1);
  mockViewer = 'second'; mockPeople = [traveler('Second')];
  await act(async () => { setDiscoveryViewerFromSession(mockViewer); });
  expect(screen.getByText('Second')).toBeTruthy();
  await act(async () => { complete({ok:true, data:[traveler('River')]}); });
  expect(screen.queryByText('River')).toBeNull();
  expect(screen.getByText('Second')).toBeTruthy();
  await view.unmount();
});
