import React from 'react';
import { render, act, fireEvent } from '@testing-library/react-native';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { clearPostAuthRedirect, postAuthDestination } from '../../../src/lib/postAuthRedirect.ts';
import InviteLinkScreen from '../[token]';

let mockUser: string | null;
let mockInvite: string;
const mockReplace = jest.fn();
const mockFresh = jest.fn();
// NOTE: intentionally exhaustive — exercise the actual route and Trips transport with synthetic accounts.
jest.mock('expo-router', () => ({
  router: { replace: (...args: unknown[]) => mockReplace(...args), canGoBack: () => false },
  useLocalSearchParams: () => ({ token: mockInvite }),
}));
// NOTE: intentionally exhaustive — fixture insets avoid native startup.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
// NOTE: intentionally exhaustive — control the published viewer independently of network timing.
jest.mock('../../../src/context/SessionContext', () => ({
  useSession: () => ({ configured: true, isAuthed: !!mockUser, userId: mockUser, loading: false }),
}));
// NOTE: intentionally exhaustive — no external storage, images or tokens.
jest.mock('../../../src/components/CachedImage', () => ({ CachedImage: () => null }));
// NOTE: intentionally exhaustive — the Trips client only needs the token transport here.
jest.mock('../../../src/lib/supabase.ts', () => ({ supabase: {}, isSupabaseConfigured: true }));
// NOTE: intentionally exhaustive — simulate rotation or a stale token without an SDK.
jest.mock('../../../src/services/apiToken.ts', () => ({
  freshToken: () => mockFresh(),
  isCurrentSessionToken: async (id: string, token: string) => mockUser === id && token === 'session-' + id,
}));

const original = global.fetch;
const answer = (body: object, status = 200) => ({ status, ok: status === 200, json: async () => body } as Response);
const preview = (name: string) => answer({ tripId: name, tripTitle: name });
const request = jest.fn();
function session(id: string | null) { mockUser = id; setDiscoveryViewerFromSession(id); }
beforeEach(() => {
  session('alex');
  mockInvite = 'link-a';
  mockReplace.mockClear();
  mockFresh.mockReset().mockImplementation(async () => 'session-' + mockUser);
  global.fetch = request.mockReset();
});
afterEach(async () => { global.fetch = original; await act(async () => { session(null); }); clearPostAuthRedirect(); });

it('returns to the requested invite after sign-in without accepting it', async () => {
  session(null);
  const ui = await render(<InviteLinkScreen />);
  await fireEvent.press(ui.getByText('Sign in'));
  expect(postAuthDestination()).toBe('/invite/link-a');
  request.mockResolvedValueOnce(preview('Alex trip'));
  await act(async () => { session('alex'); });
  await ui.rerender(<InviteLinkScreen />);
  expect(await ui.findByRole('header', { name: 'Alex trip' })).toBeTruthy(); // the last word of a trip's name hangs in a text of its own
  expect(postAuthDestination()).toBe('/(tabs)');
  expect(request).toHaveBeenCalledTimes(1);
});

it('does not revive an older preview after a different invite opens', async () => {
  let release!: (value: Response) => void;
  request.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }))
    .mockResolvedValueOnce(preview('Current'));
  const ui = await render(<InviteLinkScreen />);
  mockInvite = 'link-b';
  await ui.rerender(<InviteLinkScreen />);
  await act(async () => { release(preview('Previous')); });
  expect(ui.queryByText('Previous')).toBeNull();
  expect(ui.queryByRole('header', { name: 'Previous' })).toBeNull();
  expect(ui.getByRole('header', { name: 'Current' })).toBeTruthy();
});

it('rejects a late acknowledgement and requires a fresh invitation after switching viewers', async () => {
  request.mockResolvedValueOnce(preview('Alex trip'))
    .mockImplementationOnce(async () => {
      session('sam');
      return answer({ tripId: 'old-trip' });
    })
    .mockResolvedValueOnce(preview('Sam trip'));
  const ui = await render(<InviteLinkScreen />);
  await fireEvent.press(await ui.findByText('Accept Invite'));
  await ui.rerender(<InviteLinkScreen />);
  expect(mockReplace).not.toHaveBeenCalled();
  expect(ui.queryByRole('header', { name: 'Alex trip' })).toBeNull(); // the name is drawn in two texts
  expect(ui.getByText('Account changed')).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(2);
  mockInvite = 'link-b';
  await ui.rerender(<InviteLinkScreen />);
  expect(ui.getByRole('header', { name: 'Sam trip' })).toBeTruthy();
});

it('stops before dispatch if access changes while the token is refreshing', async () => {
  request.mockResolvedValueOnce(preview('Alex trip')).mockResolvedValueOnce(answer({tripId:'wrong'}));
  const ui = await render(<InviteLinkScreen />);
  mockFresh.mockImplementationOnce(async () => { session('sam'); return 'session-sam'; });
  await fireEvent.press(await ui.findByText('Accept Invite'));
  expect(request).toHaveBeenCalledTimes(1);
  expect(mockReplace).not.toHaveBeenCalled();
});

it('stops retries when the account changes after a failed attempt', async () => {
  request.mockResolvedValueOnce(preview('Alex trip'))
    .mockImplementationOnce(async () => { session('sam'); return answer({},503); })
    .mockResolvedValueOnce(answer({ tripId:'old-trip' }));
  const ui = await render(<InviteLinkScreen />);
  await fireEvent.press(await ui.findByText('Accept Invite'));
  expect(request).toHaveBeenCalledTimes(2);
  expect(mockReplace).not.toHaveBeenCalled();
});

it('opens an existing membership only on the acknowledged outcome', async () => {
  request.mockResolvedValueOnce(preview('existing')).mockResolvedValueOnce(answer({ status: 'already_member' }));
  const ui = await render(<InviteLinkScreen />);
  expect(mockReplace).not.toHaveBeenCalled();
  await fireEvent.press(await ui.findByText('Accept Invite'));
  expect(mockReplace).toHaveBeenCalledWith('/trip/existing');
});

it('offers retry after an interrupted preview and handles an expired invite without a second join', async () => {
  request.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(preview('Current'))
    .mockResolvedValueOnce(answer({ error: 'gone', reason: 'revoked' }, 410));
  const ui = await render(<InviteLinkScreen />);
  await fireEvent.press(await ui.findByRole('button', { name: 'Try again' }));
  await fireEvent.press(await ui.findByRole('button', { name: 'Accept Invite' }));
  expect(ui.getByText('Link unavailable')).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(3);
  expect(mockReplace).not.toHaveBeenCalled();
});

it.each([
  ['the trip ended', { reason: 'trip_inactive' }, 'This trip is no longer active.'],
  ['the link was cancelled', {}, 'This invite link no longer works. Please ask the trip owner for a new one.'],
])('says so when %s between preview and accept', async (_what, extra, text) => {
  request.mockResolvedValueOnce(preview('Current')).mockResolvedValueOnce(answer({ error: 'gone', message: 'For the log', ...extra }, 410));
  const ui = await render(<InviteLinkScreen />);
  await fireEvent.press(await ui.findByText('Accept Invite'));
  expect(ui.getByText(text)).toBeTruthy();
  expect(mockReplace).not.toHaveBeenCalled();
});

it('reconciles a lost response with the already-member acknowledgement', async () => {
  request.mockResolvedValueOnce(preview('existing'))
    .mockRejectedValueOnce(new Error('lost acknowledgement'))
    .mockResolvedValueOnce(answer({ status: 'already_member' }));
  const ui = await render(<InviteLinkScreen />);
  const accept = await ui.findByText('Accept Invite');
  await act(async () => { await fireEvent.press(accept); });
  expect(mockReplace).toHaveBeenCalledTimes(1);
  expect(mockReplace).toHaveBeenCalledWith('/trip/existing');
  expect(request).toHaveBeenCalledTimes(3);
});

it('never submits a join with a mismatched token even when the displayed user is unchanged', async () => {
  request.mockResolvedValueOnce(preview('Alex trip'));
  const ui = await render(<InviteLinkScreen />);
  mockFresh.mockResolvedValueOnce('session-sam');
  await fireEvent.press(await ui.findByText('Accept Invite'));
  expect(request).toHaveBeenCalledTimes(1);
  expect(mockReplace).not.toHaveBeenCalled();
});
