/**
 * HM-F17 / HM-F18 — /place/:id/moments.
 *
 *   - Your invitations to Moments at this place, each opening the Moment,
 *     where accept / decline lives.
 *   - The suggestion card: `GET /shared-moments/suggestions/mine`, labelled
 *     "Suggestion — no one is joined or added automatically.", with Open and
 *     Dismiss. Nothing is joined by showing it.
 *   - The Moments list itself: a failed read is an error with a retry, not
 *     "No Shared Moments yet" (DV-83).
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react-native';

const mockPush = jest.fn();
// NOTE: intentionally exhaustive — expo-router's real module needs a navigator.
jest.mock('expo-router', () => {
  const { View: V } = jest.requireActual('react-native');
  return {
    Stack: { Screen: () => <V /> },
    router: { back: jest.fn(), push: (...a: unknown[]) => mockPush(...a) },
    useLocalSearchParams: () => ({ id: 'place-1', placeDayId: 'day-1' }),
  };
});
jest.mock('react-native-safe-area-context', () => {
  const { View: V } = jest.requireActual('react-native');
  // The page draws its own header and asks how tall the clock is.
  return { ...jest.requireActual('react-native-safe-area-context/jest/mock').default, SafeAreaView: V };
});
// NOTE: intentionally exhaustive — the real provider fetches flags on mount.
jest.mock('../../../src/context/FeatureFlagsContext.tsx', () => ({
  useFeatureFlags: () => ({ isEnabled: () => true, isLivePlacesEnabled: () => true, loading: false }),
}));

const mockList = jest.fn();
const mockInvites = jest.fn();
const mockSuggestions = jest.fn();
const mockClosed = jest.fn();
const mockDismiss = jest.fn();
jest.mock('../../../src/services/sharedMoments.ts', () => ({
  ...jest.requireActual('../../../src/services/sharedMoments.ts'),
  listSharedMoments: (...a: unknown[]) => mockList(...a),
  listMySharedMomentInvites: (...a: unknown[]) => mockInvites(...a),
  listSharedMomentSuggestions: (...a: unknown[]) => mockSuggestions(...a),
  listClosedSharedMoments: (...a: unknown[]) => mockClosed(...a),
  dismissSharedMomentSuggestion: (...a: unknown[]) => mockDismiss(...a),
}));
jest.mock('../../../src/lib/supabase.ts', () => require('../../../src/services/__tests__/observedAuthStub.ts'));

import PlaceMomentsScreen from '../[id]/moments.tsx';
import { invalidateDiscoveryCaches, openDiscoveryLease, setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession, seedObservedOwnerSession } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';

const LABEL = 'Suggestion — no one is joined or added automatically.';
const pm = (id: string, placeId: string, title: string) => ({ id, title, description: null, placeId, placeDayId: null, tripId: null, joinPolicy: 'invite_only', status: 'active' });

beforeEach(() => {
  mockPush.mockReset(); mockList.mockReset(); mockInvites.mockReset(); mockSuggestions.mockReset(); mockDismiss.mockReset(); mockClosed.mockReset();
  mockList.mockResolvedValue({ moments: [] });
  mockInvites.mockResolvedValue({ ok: true, data: [] });
  mockSuggestions.mockResolvedValue({ ok: true, data: [] });
  mockClosed.mockResolvedValue({ ok: true, data: [] });
});

it('shows your invitations to Moments at this place and opens one', async () => {
  mockInvites.mockResolvedValue({ ok: true, data: [
    { moment: pm('sm1', 'place-1', 'Sunset at the pier'), invitedBy: 'o', invitedAt: 'x' },
    { moment: pm('sm2', 'elsewhere', 'Another city'), invitedBy: 'o', invitedAt: 'x' },
  ] });
  await render(<PlaceMomentsScreen />);
  expect(await screen.findByText('Sunset at the pier')).toBeTruthy();
  expect(screen.queryByText('Another city')).toBeNull();
  await act(async () => { fireEvent.press(screen.getByTestId('moment-invite-sm1')); });
  expect(mockPush).toHaveBeenCalledWith('/shared-moments/sm1');
});

it('shows an invitation whose place the server does not name before one has joined', async () => {
  mockInvites.mockResolvedValue({ ok: true, data: [{ moment: { ...pm('sm3', '', 'Somewhere'), placeId: null }, invitedBy: 'o', invitedAt: 'x' }] });
  await render(<PlaceMomentsScreen />);
  expect(await screen.findByText('Somewhere')).toBeTruthy();
});

it('leads to a Moment that was closed to somebody still in it, without telling which one', async () => {
  mockClosed.mockResolvedValue({ ok: true, data: [{ id: 'sm7' }] });
  await render(<PlaceMomentsScreen />);
  expect(await screen.findByText('A Moment that is closed to you')).toBeTruthy();
  await act(async () => { fireEvent.press(screen.getByTestId('moment-closed-sm7')); });
  expect(mockPush).toHaveBeenCalledWith('/shared-moments/sm7');
});

it('says when that could not be checked, and is silent with a server that does not have the list yet', async () => {
  mockClosed.mockResolvedValueOnce({ ok: false, code: 'network', message: 'You appear to be offline.' });
  const view = await render(<PlaceMomentsScreen />);
  expect(await screen.findByTestId('moment-closed-error')).toBeTruthy();
  await act(async () => { fireEvent.press(screen.getAllByText('Try again')[0]); });
  expect(screen.queryByTestId('moment-closed-error')).toBeNull();
  await view.unmount();
  mockClosed.mockResolvedValue({ ok: false, code: 'not_found', message: 'x' });
  await render(<PlaceMomentsScreen />);
  await act(async () => {});
  expect(screen.queryByTestId('moment-closed-error')).toBeNull();
});

it('shows a suggestion with its label; open goes to the Moment, dismiss removes the card', async () => {
  mockSuggestions.mockResolvedValue({ ok: true, data: [{ id: 'sg1', momentId: 'sm9', kind: 'compass', reason: 'You were both here at sunset', label: LABEL, createdAt: 'x' }] });
  mockDismiss.mockResolvedValue({ ok: true, data: { ok: true } });
  await render(<PlaceMomentsScreen />);
  expect(await screen.findByText(LABEL)).toBeTruthy();
  expect(screen.getByText('You were both here at sunset')).toBeTruthy();
  await act(async () => { fireEvent.press(screen.getByTestId('moment-suggestion-open-sg1')); });
  expect(mockPush).toHaveBeenCalledWith('/shared-moments/sm9');
  await act(async () => { fireEvent.press(screen.getByTestId('moment-suggestion-dismiss-sg1')); });
  expect(mockDismiss).toHaveBeenCalledWith('sg1');
  expect(screen.queryByText(LABEL)).toBeNull();
});

it('a Moments list that could not be read is an error, not "No Shared Moments yet"', async () => {
  mockList.mockResolvedValueOnce(null);
  await render(<PlaceMomentsScreen />);
  expect(await screen.findByTestId('moments-list-error')).toBeTruthy();
  expect(screen.queryByText('No Shared Moments yet')).toBeNull();
  mockList.mockResolvedValueOnce({ moments: [] });
  await act(async () => { fireEvent.press(screen.getByTestId('moments-list-retry')); });
  expect(await screen.findByText('No Shared Moments yet')).toBeTruthy();
});

it("drops one person's invitations and suggestions when another account takes over", async () => {
  await act(async () => { setDiscoveryViewerFromSession('owner-a'); });
  mockInvites.mockResolvedValue({ ok: true, data: [{ moment: pm('sm1', 'place-1', 'Sunset at the pier'), invitedBy: 'o', invitedAt: 'x' }] });
  mockSuggestions.mockResolvedValue({ ok: true, data: [{ id: 'sg1', momentId: 'sm9', kind: 'compass', reason: 'You were both here at sunset', label: LABEL, createdAt: 'x' }] });
  await render(<PlaceMomentsScreen />);
  expect(await screen.findByText('Sunset at the pier')).toBeTruthy();
  mockInvites.mockResolvedValue({ ok: true, data: [] });
  mockSuggestions.mockResolvedValue({ ok: true, data: [] });
  await act(async () => { setDiscoveryViewerFromSession('owner-b'); });
  expect(await screen.findByText('No Shared Moments yet')).toBeTruthy();
  expect(screen.queryByText('Sunset at the pier')).toBeNull();
  expect(screen.queryByText('You were both here at sunset')).toBeNull();
  expect(mockSuggestions).toHaveBeenCalledTimes(2);
  await act(async () => { setDiscoveryViewerFromSession(null); });
});

it('an unreadable suggestion list says so instead of showing nothing', async () => {
  mockSuggestions.mockResolvedValue({ ok: false, code: 'server', message: 'Something went wrong. Please try again.' });
  await render(<PlaceMomentsScreen />);
  expect(await screen.findByTestId('moment-suggestions-error')).toBeTruthy();
});

describe('a title that is typed and not sent yet', () => {
  const typed = async () => {
    setDiscoveryViewerFromSession('owner-a');
    seedObservedOwnerSession('owner-a', 's-a');
    await render(<PlaceMomentsScreen />);
    await fireEvent.changeText(await screen.findByPlaceholderText('Name this Moment'), 'Sunset walk');
  };
  afterEach(async () => { await act(async () => { disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); }); });

  it.each<[string, () => void, () => void]>([
    ['a block or a mute', () => { invalidateDiscoveryCaches(); }, () => {}],
    ['a token that cannot be renewed, and later can', () => { openDiscoveryLease(null); }, () => { emitObservedAuthEvent('TOKEN_REFRESHED', observedOwnerSession('owner-a', 's-a')); setDiscoveryViewerFromSession('owner-a'); }],
  ])('stays after %s, and the list is not read again', async (_what, lose, regain) => {
    await typed();
    await act(async () => { lose(); });
    expect(screen.queryByDisplayValue('Sunset walk')).toBeTruthy();
    await act(async () => { regain(); });
    expect(screen.queryByDisplayValue('Sunset walk')).toBeTruthy();
    expect(mockList).toHaveBeenCalledTimes(1);
  });

  // The page stays open below the profile on which somebody is blocked. The server leaves that person's invitations out.
  it('stays after a block, while the invitations and suggestions are read again', async () => {
    mockInvites.mockResolvedValue({ ok: true, data: [{ moment: pm('sm1', 'place-1', 'Sunset at the pier'), invitedBy: 'o', invitedAt: 'x' }] });
    mockSuggestions.mockResolvedValue({ ok: true, data: [{ id: 'sg1', momentId: 'sm9', kind: 'compass', reason: 'You were both here at sunset', label: LABEL, createdAt: 'x' }] });
    await typed();
    expect(await screen.findByText('Sunset at the pier')).toBeTruthy();
    mockInvites.mockResolvedValue({ ok: true, data: [] });
    mockSuggestions.mockResolvedValue({ ok: true, data: [] });
    await act(async () => { invalidateDiscoveryCaches(); });
    expect(screen.queryByText('Sunset at the pier')).toBeNull();
    expect(screen.queryByText('You were both here at sunset')).toBeNull();
    expect(screen.queryByDisplayValue('Sunset walk')).toBeTruthy();
    expect(mockInvites).toHaveBeenCalledTimes(2);
  });

  it.each<[string, string | null]>([['signing out', null], ['another account signs in', 'owner-b']])('control: goes when %s', async (_what, next) => {
    await typed();
    await act(async () => {
      emitObservedAuthEvent(next ? 'SIGNED_IN' : 'SIGNED_OUT', next ? observedOwnerSession(next, `s-${next}`) : null);
      setDiscoveryViewerFromSession(next);
    });
    expect(await screen.findByPlaceholderText('Name this Moment')).toBeTruthy();
    expect(screen.queryByDisplayValue('Sunset walk')).toBeNull();
  });
});
