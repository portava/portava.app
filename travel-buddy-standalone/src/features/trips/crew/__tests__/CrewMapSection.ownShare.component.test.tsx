import React from 'react';
import { getCrewMap } from '../tripCrewLocation.ts';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { CrewMapSection } from '../CrewMapSection.tsx';

// NOTE: intentionally exhaustive. No account writes.
jest.mock('../../../../services/blocks.ts', () => ({ blockUser: jest.fn(async () => ({ ok: true })) }));
// NOTE: intentionally exhaustive. The card hides itself after a confirmed block.
jest.mock('../../../../context/BlockedIdsContext.tsx', () => ({
  useBlockedIds: () => ({ blockedIds: new Set(), blockerIds: new Set(), addBlock: jest.fn(), isLoading: false }),
}));
const mockMember = (userId: string, name: string) => ({ userId, name, handle: userId, avatarUrl: null, statusLabel: 'not_shared',
  areaLabel: null, planCheckInStatus: null, safeReturnActive: false, liveShareActive: false, liveShareExpiresAt: null,
  ghostMode: false, updatedAt: '2026-12-16T12:00:00Z' });
const mockCrew = [
  { ...mockMember('a', 'Ana'), canReceiveLiveShare: true },
  { ...mockMember('b', 'Ben'), canReceiveLiveShare: false },
  mockMember('c', 'Unknown'),
];
// NOTE: intentionally exhaustive. Accepted, invited and unconfirmed members.
jest.mock('../../../../hooks/useTripCrewMap.ts', () => ({ useTripCrewMap: () => ({
  members: mockCrew, totalCount: mockCrew.length, featureEnabled: true, loading: false, error: null, refresh: jest.fn(),
}) }));
// NOTE: intentional stub. Not under test.
jest.mock('../../../../components/ui/Avatar.tsx', () => ({ Avatar: () => null }));
// NOTE: intentional stub. Reads the API.
jest.mock('../ArrivalBoard.tsx', () => ({ ArrivalBoard: () => null }));
// NOTE: intentional stub. Reads the API.
jest.mock('../CrewCallCard.tsx', () => ({ CrewCallCard: () => null }));
// NOTE: intentional stub. Reads the API.
jest.mock('../TripNearbyCard.tsx', () => ({ TripNearbyCard: () => null }));
jest.mock('../../../../hooks/usePrivateSurfaceKey.ts', () => ({
  usePrivateSurfaceKey: () => 'alice',
  usePrivateFocusEffect: (start: () => () => void) => require('react').useEffect(start, [start]),
}));
jest.mock('../../../../services/messagingOwnerRequest.ts', () => ({ ...jest.requireActual('../../../../services/messagingOwnerRequest.ts'),
  captureMessagingOwnerRequest: () => ({ ownerId: 'alice', isCurrent: () => true, invalidate: jest.fn() }),
}));
jest.mock('../../../../services/apiToken.ts', () => ({ ...jest.requireActual('../../../../services/apiToken.ts'), freshToken: async () => 'synthetic' }));

const prior = global.fetch;
let active = false;
let stopAllowed = false;
let unreadable = false;
const calls: string[] = [];
beforeEach(() => {
  active = stopAllowed = unreadable = false;
  calls.length = 0;
  global.fetch = jest.fn(async (path: any, options?: any) => {
    const route = options.method + ' ' + String(path).split('/crew/')[1];
    calls.push(route);
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    if (route === 'undefined map') return { ok: true, json: async () => ({
      members: [{ userId: 'a', areaLabel: 'Cebu City', liveShareActive: true, expiresAt, exactCoords: { lat: 10.3, lng: 123.9 } }],
      totalCount: 1, featureEnabled: true,
    }) };
    const session = { userId: 'alice', sessionId: 'share', expiresAt, allowedMemberIds: ['a'] };
    const answer = (data: unknown, status = 200) => ({ ok: status === 200, status, json: async () => data });
    if (route === 'undefined live-shares') return answer({ liveShares: active ? [session] : [] });
    if (route === 'undefined location-preferences' && !unreadable) return answer({ defaultVisibility: 'nearby', ghostModeEnabled: true });
    if (route === 'POST live-share/start') { active = true; return answer({ ...session, ok: true }); }
    if (route === 'POST live-share/stop' && stopAllowed) { active = false; return answer({ ok: true }); }
    return answer({ message: 'refused' }, 403);
  }) as any;
});
afterEach(() => { global.fetch = prior; });

it('starts sharing, retains the stop control on refusal and removes it after confirmation', async () => {
  await render(<CrewMapSection tripId="trip" />);
  await fireEvent.press(await screen.findByText('Share location temporarily'));
  await fireEvent.press(screen.getByLabelText('Start sharing'));
  expect(await screen.findByText(/Audience .*Ana/)).toBeTruthy();
  await fireEvent.press(screen.getByText('Stop sharing'));
  expect(await screen.findByText(/Could not confirm that sharing stopped/)).toBeTruthy();
  expect(calls.filter(x => x === 'POST live-share/stop')).toHaveLength(1);
  stopAllowed = true;
  await fireEvent.press(screen.getByText('Stop sharing'));
  expect(await screen.findByText('Share location temporarily')).toBeTruthy();
  expect(screen.queryByText('Stop sharing')).toBeNull();
});

it('loads a running share and keeps saved preferences when a change fails', async () => {
  active = true;
  await render(<CrewMapSection tripId="trip" />);
  expect(await screen.findByText('Stop sharing')).toBeTruthy();
  expect(screen.getByLabelText('Ghost Mode').props.value).toBe(true);
  await fireEvent.press(screen.getByText('Hidden'));
  expect(await screen.findByText(/Could not confirm the change/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Nearby' }).props.accessibilityState.selected).toBe(true);
});

it('a failed preference read cannot invent privacy settings or prevent stopping a share', async () => {
  active = unreadable = true;
  await render(<CrewMapSection tripId="trip" />);
  expect(await screen.findByText(/Could not load location settings/)).toBeTruthy();
  expect(screen.queryByLabelText('Ghost Mode')).toBeNull();
  expect(screen.getByText('Stop sharing')).toBeTruthy();
});

it('drops a legacy server pin before the map or crew list can retain it', async () => {
  const result = await getCrewMap('trip');
  expect(result.ok && result.data.members[0]).toMatchObject({ areaLabel: 'Cebu City', exactCoords: null });
});

it('only confirmed recipients appear in the count, picker and share request', async () => {
  await render(<CrewMapSection tripId="trip" />);
  await fireEvent.press(await screen.findByText('Share location temporarily'));
  const all = screen.getByLabelText('Share with all 1 crew member');
  await fireEvent(all, 'valueChange', false);
  expect(screen.getByLabelText('Share with Ana')).toBeTruthy();
  expect(screen.queryByLabelText('Share with Ben')).toBeNull();
  expect(screen.queryByLabelText('Share with Unknown')).toBeNull();
  await fireEvent(all, 'valueChange', true);
  await fireEvent.press(screen.getByLabelText('Start sharing'));
  await screen.findByText(/Audience .*Ana/);
  const sent = jest.mocked(fetch).mock.calls.find(([url]) => String(url).endsWith('/crew/live-share/start'));
  expect(JSON.parse(String(sent?.[1]?.body)).allowedMemberIds).toEqual(['a']);
});

it('offers only fixed durations without a plan end', async () => {
  await render(<CrewMapSection tripId="trip" />);
  await fireEvent.press(await screen.findByText('Share location temporarily'));
  expect(screen.queryByText('Until plan ends')).toBeNull();
  for (const label of ['15 minutes', '30 minutes', '1 hour']) expect(screen.getByText(label)).toBeTruthy();
});
