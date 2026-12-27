/**
 * The answer to "Accept" on a trip invitation can come after the person has gone to another tab. The trips page
 * stays awake behind it, and used to open the trip over whatever they were doing by then.
 */
import React from 'react';
import { Alert } from 'react-native';
import { router } from 'expo-router';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { coverablePage } from '../../../src/__fixtures__/coverablePage.tsx';
import { acceptTripInvite, declineTripInvite } from '../../../src/services/trips';
import Trips from '../trips.tsx';

const mockReload = jest.fn(async () => {});
const mockInvite = { tripId: 'trip-1', tripTitle: 'Harbour weekend', destinationCity: 'Da Nang', destinationCountry: null, startDate: null, endDate: null,
  coverUrl: null, invitedAt: '2026-12-01T00:00:00Z', invitationRevision: 'r1', visibility: null, memberCount: null, inviter: null as null | { id: string; name: string | null; handle: string | null; avatarUrl: null } };

jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn(), back: jest.fn() }, useFocusEffect: () => {}, useLocalSearchParams: () => ({}) }));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }) }));
jest.mock('../../../src/hooks/useBottomInset', () => ({ ...jest.requireActual('../../../src/hooks/useBottomInset'), useLayoverAwareBottomInset: () => 168 }));
// NOTE: exhaustive by design — one signed-in person; the real provider reads the saved login.
jest.mock('../../../src/context/SessionContext', () => ({ useSession: () => ({ configured: true, isAuthed: true, userId: 'u1' }) }));
// NOTE: exhaustive by design — the page's own reads; one invitation is all that is needed here.
jest.mock('../../../src/hooks/useBackend', () => ({
  useMyTrips: () => ({ data: [], loading: false, error: null, reload: mockReload }),
  usePendingTripInvites: () => ({ invites: [mockInvite], reload: mockReload, error: null, isCurrent: () => true }),
}));
// NOTE: exhaustive by design — a badge.
jest.mock('../../../src/hooks/useMessaging', () => ({ useUnreadCounts: () => ({ meetups: 0 }) }));
jest.mock('../../../src/services/trips', () => ({ ...jest.requireActual('../../../src/services/trips'), acceptTripInvite: jest.fn(), declineTripInvite: jest.fn() }));
// NOTE: exhaustive by design — nobody is blocked; the real provider asks the server.
jest.mock('../../../src/context/BlockedIdsContext', () => ({ useBlockedIds: () => ({ blockedIds: new Set(), blockerIds: new Set() }) }));
// NOTE: exhaustive by design — other parts of the page, each with reads of its own.
jest.mock('../events', () => ({ __esModule: true, default: () => null }));
// NOTE: exhaustive by design — see above.
jest.mock('../../../src/components/NotificationBell', () => ({ NotificationBell: () => null }));
// NOTE: exhaustive by design — see above.
jest.mock('../../../src/components/layover/LayoverModeSheet', () => ({ LayoverModeSheet: () => null }));

const push = jest.mocked(router.push), answers = { accept: jest.mocked(acceptTripInvite), decline: jest.mocked(declineTripInvite) };

/** Presses one of the two buttons, goes to another tab if asked, and only then lets the server answer. */
async function press(which: 'accept' | 'decline', { leave, refuse }: { leave: boolean; refuse?: string }) {
  let answer!: () => void;
  answers[which].mockImplementationOnce(() => new Promise<void>((done, fail) => { answer = () => (refuse ? fail(new Error(refuse)) : done()); }));
  const { Page, front } = coverablePage();
  await render(<Page><Trips /></Page>);
  await fireEvent.press(screen.getByLabelText(which === 'accept' ? 'Accept trip invite' : 'Decline trip invite'));
  if (leave) await act(async () => { front(false); });
  await act(async () => { answer(); });
}

let told: jest.SpyInstance;
beforeEach(() => { push.mockClear(); mockReload.mockClear(); told = jest.spyOn(Alert, 'alert').mockImplementation(() => {}); });
afterEach(() => { told.mockRestore(); });

it.each([
  [{ name: null, handle: 'lab_ana' }, '@lab_ana invited you'],
  [{ name: 'Maya', handle: 'lab_ana' }, 'Maya invited you'],
  [{ name: null, handle: null }, 'Someone invited you'],
])('an invitation from %j says "%s", with a picture that agrees', async (who, line) => {
  mockInvite.inviter = { id: 'ana', avatarUrl: null, ...who };
  try {
    await render(<Trips />);
    expect(screen.getByText(line)).toBeTruthy();
    if (who.handle) expect(screen.getByText(who.name ? 'MA' : 'LA', { includeHiddenElements: true })).toBeTruthy();
  } finally { mockInvite.inviter = null; }
});

it('an accepted invitation opens the trip for somebody who waited', async () => {
  await press('accept', { leave: false });
  expect(push.mock.calls).toEqual([['/trip/trip-1']]);
});

it('it opens nothing over the page of somebody who went elsewhere, and the list is still renewed', async () => {
  await press('accept', { leave: true });
  expect(push).not.toHaveBeenCalled();
  expect(mockReload).toHaveBeenCalled();
});

it.each([['accept', 'Invitation not accepted'], ['decline', 'Invitation not declined']] as const)('a failed %s says what it is about, because it can come up over another page', async (which, title) => {
  await press(which, { leave: true, refuse: 'The server is busy.' });
  expect(told.mock.calls).toEqual([[title, 'The server is busy.']]);
});
