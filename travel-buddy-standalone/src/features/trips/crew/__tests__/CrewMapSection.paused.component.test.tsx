/**
 * While Settings hide the person, the crew section says that nobody sees them, keeps Stop, and shows the refusal of a
 * new share as what it is. An older server says nothing about it, and then nothing changes here.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { CrewMapSection } from '../CrewMapSection.tsx';

// NOTE: intentionally exhaustive. No account writes.
jest.mock('../../../../services/blocks.ts', () => ({ blockUser: jest.fn(async () => ({ ok: true })) }));
// NOTE: intentionally exhaustive. Nobody is blocked.
jest.mock('../../../../context/BlockedIdsContext.tsx', () => ({ useBlockedIds: () => ({ blockedIds: new Set(), blockerIds: new Set(), addBlock: jest.fn(), isLoading: false }) }));
const mockCrew = [{ userId: 'a', name: 'Ana', handle: 'a', avatarUrl: null, statusLabel: 'not_shared', areaLabel: null, planCheckInStatus: null, safeReturnActive: false,
  liveShareActive: false, liveShareExpiresAt: null, ghostMode: false, updatedAt: null, canReceiveLiveShare: true }];
// NOTE: intentionally exhaustive. One crew member.
jest.mock('../../../../hooks/useTripCrewMap.ts', () => ({ useTripCrewMap: () => ({ members: mockCrew, totalCount: 1, featureEnabled: true, loading: false, error: null, refresh: jest.fn() }) }));
// NOTE: intentional stub. Not under test.
jest.mock('../../../../components/ui/Avatar.tsx', () => ({ Avatar: () => null }));
// NOTE: intentional stub. Reads the API.
jest.mock('../ArrivalBoard.tsx', () => ({ ArrivalBoard: () => null }));
// NOTE: intentional stub. Reads the API.
jest.mock('../CrewCallCard.tsx', () => ({ CrewCallCard: () => null }));
// NOTE: intentional stub. Reads the API.
jest.mock('../TripNearbyCard.tsx', () => ({ TripNearbyCard: () => null }));
// NOTE: intentionally exhaustive. The section is on screen all the time.
jest.mock('../../../../hooks/usePrivateSurfaceKey.ts', () => ({ usePrivateSurfaceKey: () => 'alice', usePrivateFocusEffect: (start: () => () => void) => require('react').useEffect(start, [start]) }));
jest.mock('../../../../services/messagingOwnerRequest.ts', () => ({ ...jest.requireActual('../../../../services/messagingOwnerRequest.ts'),
  captureMessagingOwnerRequest: () => ({ ownerId: 'alice', isCurrent: () => true, invalidate: jest.fn() }) }));
jest.mock('../../../../services/apiToken.ts', () => ({ ...jest.requireActual('../../../../services/apiToken.ts'), freshToken: async () => 'synthetic' }));

const TEXT = 'Your location sharing is paused in Settings, so nothing can be shared.';
const prior = global.fetch;
let runs = false, paused: { sharingPaused?: boolean | null } = {}, ghost = false, down = false;
const calls: string[] = [];
beforeEach(() => {
  runs = ghost = down = false; paused = {}; calls.length = 0;
  global.fetch = jest.fn(async (url: any, init?: any) => {
    const path = String(url).split('/crew/')[1]!, answer = (data: unknown, status = 200) => ({ ok: status < 300, status, json: async () => data });
    if (init?.method) calls.push(`${init.method} ${path}`);
    if (path === 'live-shares') return down ? answer({}, 503) : answer({ liveShares: runs ? [{ userId: 'alice', sessionId: 's', expiresAt: new Date(Date.now() + 60_000).toISOString(), secondsRemaining: 60, allowedMemberIds: ['a'] }] : [], ...paused });
    if (path === 'location-preferences') return answer({ defaultVisibility: 'neighborhood', ghostModeEnabled: ghost });
    if (path === 'live-share/start') return answer({ error: 'conflict', message: TEXT, reason: 'sharing_paused' }, 409);
    if (path === 'live-share/stop') { runs = false; return answer({ ok: true }); }
    return answer({}, 404);
  }) as any;
});
afterEach(() => { global.fetch = prior; });
const open = async () => { await render(<CrewMapSection tripId="trip" />); await screen.findByLabelText('Ghost Mode'); };
const NOBODY = /Nobody sees this share now\. If you turn sharing on again before it ends, .*Ana.* can see it again\./;
const textOf = (node: { props: Record<string, unknown> }) => [node.props.children].flat(9).join('');

it('a share that runs while sharing is paused: nobody sees it, its end is there, and Stop works', async () => {
  runs = true; ghost = true; paused = { sharingPaused: true };
  await open();
  expect(textOf(screen.getByText(NOBODY))).toContain('Location sharing is paused or off in Settings.');
  expect(screen.queryByText(/Audience/)).toBeNull();
  expect(screen.queryByText(/until you turn it off/)).toBeNull(); // Ghost Mode is not the only thing that hides it
  expect(screen.getByText(/Ends at/)).toBeTruthy();
  await act(async () => { fireEvent.press(screen.getByText('Stop sharing')); });
  expect(calls).toEqual(['POST live-share/stop']);
  expect(screen.queryByText('Stop sharing')).toBeNull();
});

it('the crew setting does not claim that the crew sees the area, and can still be chosen', async () => {
  paused = { sharingPaused: true };
  await open();
  expect(screen.queryByText('Shows district or area')).toBeNull();
  expect(screen.getByText(/The crew does not see your area, and your choice here counts when you turn sharing on again\./)).toBeTruthy();
  await act(async () => { fireEvent.press(screen.getByText('City only')); });
  expect(calls).toEqual(['PUT location-preferences']);
});

it('sharing is on again: the section says who sees the share, as before', async () => {
  runs = true; paused = { sharingPaused: true };
  await open();
  paused = { sharingPaused: false };
  await act(async () => { fireEvent.press(screen.getByLabelText('Refresh crew map')); });
  expect(screen.getByText(/Audience .*Ana/)).toBeTruthy();
  expect(screen.queryByText(NOBODY)).toBeNull();
  expect(screen.getByText('Shows district or area')).toBeTruthy();
});

it('an older server says nothing of it, and nothing is claimed; an answer that could not be found out is said', async () => {
  runs = true;
  await open();
  expect(screen.getByText(/Audience .*Ana/)).toBeTruthy();
  expect(screen.queryByText(/in Settings/)).toBeNull();
  paused = { sharingPaused: null };
  await act(async () => { fireEvent.press(screen.getByLabelText('Refresh crew map')); });
  expect(screen.getByText('Could not check whether location sharing is paused in Settings.')).toBeTruthy();
});

it('a later read without an answer does not keep saying "paused"', async () => {
  paused = { sharingPaused: true };
  await open();
  down = true;
  await act(async () => { fireEvent.press(screen.getByLabelText('Refresh crew map')); });
  expect(screen.queryByText(/paused or off in Settings/)).toBeNull();
  expect(screen.getByText(/Could not check your active shares/)).toBeTruthy();
});

it('a new share is refused in the server\'s words, and is not one that may still arrive', async () => {
  paused = { sharingPaused: true };
  await open();
  await fireEvent.press(screen.getByText('Share location temporarily'));
  await act(async () => { fireEvent.press(screen.getByLabelText('Start sharing')); });
  expect(screen.getByText(TEXT)).toBeTruthy();
  expect(screen.queryByText(/not confirmed yet|may still arrive|You may be visible/)).toBeNull();
  expect(screen.queryByText('Stop sharing')).toBeNull();
  expect(calls).toEqual(['POST live-share/start']);
});
