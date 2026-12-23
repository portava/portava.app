import React from 'react';
import { getCrewMap } from '../tripCrewLocation.ts';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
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
let clockAhead = false;
let active = false;
let stopAllowed = false;
let unreadable = false;
let ghost = true, arrivedOnly = false;
let startReply: 'lost' | 'malformed' | 'not there' | null = null;
/** Holds the next answer to this route until it is released. */
const held = new Map<string, Promise<void>>();
function hold(route: string) { let release!: () => void; held.set(route, new Promise<void>(done => { release = done; })); return release; }
const calls: string[] = [];
beforeEach(() => {
  clockAhead = active = stopAllowed = unreadable = arrivedOnly = false; ghost = true; startReply = null; held.clear();
  calls.length = 0;
  global.fetch = jest.fn(async (path: any, options?: any) => {
    const route = options.method + ' ' + String(path).split('/crew/')[1];
    calls.push(route);
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    if (route === 'undefined map') return { ok: true, json: async () => ({
      members: [{ userId: 'a', areaLabel: 'Cebu City', liveShareActive: true, expiresAt, exactCoords: { lat: 10.3, lng: 123.9 } }],
      totalCount: 1, featureEnabled: true,
    }) };
    const session = { userId: 'alice', sessionId: 'share', expiresAt: clockAhead ? new Date(Date.now() - 60_000).toISOString() : expiresAt, allowedMemberIds: ['a'] };
    const answer = (data: unknown, status = 200) => ({ ok: status === 200, status, json: async () => data });
    if (route === 'undefined live-shares') return answer({ liveShares: active ? [session] : [] });
    if (route === 'undefined location-preferences' && !unreadable) {
      const saved = { defaultVisibility: arrivedOnly ? 'arrived_only' : 'nearby', ghostModeEnabled: ghost }, wait = held.get(route);
      held.delete(route); await wait;
      return answer(saved);
    }
    if (route === 'POST ghost-mode/disable') { ghost = false; await held.get(route); return answer({ ok: true }); }
    if (route === 'POST live-share/start' && startReply === 'not there') throw new TypeError('Network request failed'); // it may still arrive
    if (route === 'POST live-share/start') {
      active = true;
      if (startReply === 'lost') throw new TypeError('Network request failed');
      return answer(startReply === 'malformed' ? { ok: true } : { ...session, ok: true });
    }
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
  expect(await screen.findByText('Your last change is not in effect. The settings below are current.')).toBeTruthy(); // it was refused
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

it.each(['lost', 'malformed'] as const)('offers Stop for a share that started although its reply was %s', async reply => {
  startReply = reply;
  await render(<CrewMapSection tripId="trip" />);
  await fireEvent.press(await screen.findByText('Share location temporarily'));
  await fireEvent.press(screen.getByLabelText('Start sharing'));
  expect(await screen.findByText('Stop sharing')).toBeTruthy();
  expect(calls.filter(x => x === 'POST live-share/start')).toHaveLength(1);
});

it('a settings read that began before a confirmed change cannot undo it', async () => {
  await render(<CrewMapSection tripId="trip" />);
  await screen.findByLabelText('Ghost Mode');
  const confirm = hold('POST ghost-mode/disable');
  ghost = true;
  const deliver = hold('undefined location-preferences');
  await fireEvent(screen.getByLabelText('Ghost Mode'), 'valueChange', false);
  ghost = true; // what the read below still sees
  await fireEvent.press(screen.getByLabelText('Refresh crew map'));
  await act(async () => { ghost = false; confirm(); });
  await waitFor(() => expect(screen.getByLabelText('Ghost Mode').props.value).toBe(false));
  await act(async () => { deliver(); });
  expect(screen.getByLabelText('Ghost Mode').props.value).toBe(false);
});

it('can stop a server-active share even when the device clock is past its end', async () => {
  clockAhead = active = stopAllowed = true;
  await render(<CrewMapSection tripId="trip" />);
  await screen.findByText(/Audience/);
  await fireEvent.press(screen.getByText('Stop sharing'));
  expect(calls.filter(route => route === 'POST live-share/stop')).toHaveLength(1);
  expect(screen.queryByText('Stop sharing')).toBeNull();
});

it('while an earlier start may still arrive, a second one is not sent, and a listed share is no reason to be silent', async () => {
  startReply = 'not there';
  await render(<CrewMapSection tripId="trip" />);
  await fireEvent.press(await screen.findByText('Share location temporarily'));
  await fireEvent.press(screen.getByLabelText('Start sharing'));
  startReply = null;
  await fireEvent.press(screen.getByLabelText('Start sharing'));
  expect(await screen.findByText(/Your earlier request to share may still arrive, so this one was not sent/)).toBeTruthy();
  expect(calls.filter(x => x === 'POST live-share/start')).toHaveLength(1);
  // Another phone shares: the earlier request of this one may still replace it.
  active = true;
  await fireEvent.press(screen.getByLabelText('Refresh crew map'));
  expect(await screen.findByText(/Audience .*Ana/)).toBeTruthy();
  expect(screen.getByText('An earlier request to share may still arrive and change who sees you.')).toBeTruthy();
});

it('"Arrived only" says what the crew sees', async () => {
  arrivedOnly = true;
  await render(<CrewMapSection tripId="trip" />);
  expect(await screen.findByText('Only shows that you arrived, after you check in')).toBeTruthy();
});
