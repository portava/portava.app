/**
 * The meetup card inside the REAL thread screen: the hour it shows is the one
 * the meetup has now. A 'Confirmed' message carries the hour it was sent with,
 * and an edit posts no new one, so a card that preferred the message kept
 * telling the crew the first hour.
 *
 * It runs away from UTC, for the hour of a meetup (src/lib/meetupTime.ts).
 *
 * @jest-environment ./src/jest.timeZoneEnv.js
 */
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react-native';
import { AppState } from 'react-native';
import TelegraphThread from '../../../app/messages/[id].tsx';
import { getMeetup } from '../../services/meetups.ts';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';

const mockMessages: Record<string, unknown>[] = [];
const mockNoop = () => {};
const mockSession = { isAuthed: true, userId: 'viewer', sessionRevision: 1 };
const mockParams = { id: 'thread' };
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), useLocalSearchParams: () => mockParams,
  useFocusEffect: (effect: () => void) => require('react').useEffect(effect, [effect]),
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 36, bottom: 34, left: 0, right: 0 }),
}));
// NOTE: intentional SDK transport stub, as in TelegraphRecommendationCard.thread.component.test.tsx.
jest.mock('../../lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: {
    getUser: async () => ({ data: { user: null } }),
    getSession: async () => ({ data: { session: null } }),
    listeners, onAuthStateChange: (listener: unknown) => {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
  } } };
});
// NOTE: intentional provider stubs for the mounted route.
jest.mock('../../context/SessionContext', () => ({ useSession: () => mockSession }));
// NOTE: intentional provider stub; no call is made here.
jest.mock('../../context/CallContext', () => ({
  useCallState: () => ({ phase: 'idle' }), useCallActions: () => ({ startDirectCall: jest.fn() }),
}));
jest.mock('../../context/BlockedIdsContext', () => ({
  ...jest.requireActual('../../context/BlockedIdsContext'),
  useBlockedIds: () => ({ blockedIds: new Set(), blockerIds: new Set() }),
}));
jest.mock('../../services/meetups.ts', () => ({
  ...jest.requireActual('../../services/meetups.ts'), getMeetup: jest.fn(),
}));
jest.mock('../../features/telegraph/conversation/conversationProjection.ts', () => ({
  ...jest.requireActual('../../features/telegraph/conversation/conversationProjection.ts'),
  fetchConversationProjection: jest.fn(async () => null),
}));
jest.mock('../../features/telegraph/sharedContext/api.ts', () => ({
  ...jest.requireActual('../../features/telegraph/sharedContext/api.ts'),
  fetchConversationHeader: jest.fn(async () => ({ ok: false, error: 'offline' })),
}));
jest.mock('../../hooks/useMessaging', () => ({
  ...jest.requireActual('../../hooks/useMessaging'),
  useThreadMessages: () => ({ messages: mockMessages, send: jest.fn(), translationRetryState: () => undefined, sending: false, reload: mockNoop, checkOlder: mockNoop, notifyTyping: mockNoop, typingUserIds: [] }),
  useLanguageSettings: () => ({}),
  useOutgoingRequestStatus: jest.fn(() => ({ pending: false })),
}));

const mockGet = getMeetup as jest.Mock;
const stored = (over: Record<string, unknown>) => ({ ok: true, data: {
  id: 'm1', title: 'Dinner', status: 'confirmed', locationName: null, startsAt: null, approximateDate: null, timeOptions: [], goingAttendees: [],
  totalGoing: 0, counts: { going: 0, maybe: 0, declined: 0, pending: 0 }, myRsvp: null, creator: null, ...over,
} });
const UNREAD = { ok: false, data: null, message: 'offline' };
/** The card's one line for the time. */
const TIME_LINE = 'meetup-card-when';
const when = () => { const shown = screen.getByTestId(TIME_LINE).props.children; return Array.isArray(shown) ? shown.join('') : String(shown); };

async function thread(subtype: 'meetup' | 'meetup_confirmed' | 'meetup_cancelled', body: Record<string, unknown>, served: Record<string, unknown> = {}) {
  mockMessages.push({ id: 'msg', senderId: 'other', threadId: 'thread', createdAt: '2026-01-05T15:00:00Z', msgType: 'system', subtype,
    body: JSON.stringify({ meetupId: 'm1', title: 'Dinner', ...body }), ...served });
  await render(<TelegraphThread />);
  await act(async () => {});
}

const realState = Object.getOwnPropertyDescriptor(AppState, 'currentState');
beforeEach(() => {
  jest.useFakeTimers();
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
  mockMessages.length = 0;
  setDiscoveryViewerFromSession('viewer');
  seedObservedOwnerSession('viewer', 'session');
});
afterEach(async () => {
  await cleanup();
  mockGet.mockReset();
  if (realState) Object.defineProperty(AppState, 'currentState', realState);
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  jest.useRealTimers();
});

it.each(['meetup', 'meetup_confirmed', 'meetup_cancelled'] as const)('a deleted one (%s) says that it was deleted', async (subtype) => {
  await thread(subtype, {}, { deleted: true, body: null });
  expect(screen.getByText('This message was deleted.')).toBeTruthy();
  expect(screen.queryByText(/can’t be shown in this version/)).toBeNull(); expect(mockGet).not.toHaveBeenCalled();
});

describe('a confirmed card', () => {
  const confirmed = { startsAt: '2031-05-10T19:00:00' };

  it('shows the hour the meetup was moved to, not the one in the message', async () => {
    mockGet.mockResolvedValue(stored({ startsAt: '2031-05-11T20:00:00+00:00' }));
    await thread('meetup_confirmed', confirmed);
    expect(when()).toMatch(/11.* (8:00|20:00)/);
  });

  it('takes over a change made while the chat is open, and keeps it when a later read fails', async () => {
    mockGet.mockResolvedValue(stored({ startsAt: '2031-05-10T19:00:00+00:00' }));
    await thread('meetup_confirmed', confirmed);
    expect(when()).toMatch(/10.* (7:00|19:00)/);
    mockGet.mockResolvedValue(stored({ startsAt: '2031-05-10T20:00:00+00:00' }));
    await act(async () => { await jest.advanceTimersByTimeAsync(30_000); });
    expect(when()).toMatch(/10.* (8:00|20:00)/);
    mockGet.mockResolvedValue(UNREAD);
    await act(async () => { await jest.advanceTimersByTimeAsync(30_000); });
    expect(when()).toMatch(/10.* (8:00|20:00)/);
  });

  it('while the meetup cannot be read, shows the hour in the message', async () => {
    mockGet.mockResolvedValue(UNREAD);
    await thread('meetup_confirmed', confirmed);
    expect(when()).toMatch(/10.* (7:00|19:00)/);
  });

  it('shows the day alone when the meetup no longer has an hour, and no time when it has no day either', async () => {
    mockGet.mockResolvedValue(stored({ approximateDate: '2031-05-12' }));
    await thread('meetup_confirmed', confirmed);
    expect(when()).toMatch(/12$/);
    mockGet.mockResolvedValue(stored({}));
    await act(async () => { await jest.advanceTimersByTimeAsync(30_000); });
    expect(screen.queryByTestId(TIME_LINE)).toBeNull();
  });
});

describe('an unconfirmed card', () => {
  const evening = { approximateDate: '2031-05-10', timeBlock: 'evening' };
  const live = (over: Record<string, unknown>) => stored({ status: 'active', ...over });

  it('shows the day and time of day the meetup was moved to, not those in the message', async () => {
    mockGet.mockResolvedValue(live({ approximateDate: '2031-05-12', timeBlock: 'morning' }));
    await thread('meetup', evening);
    expect(when()).toMatch(/12 · Morning$/);
    // Moved again while the chat is open, then unreadable: what was read last stays.
    mockGet.mockResolvedValue(live({ approximateDate: '2031-05-13', timeBlock: null }));
    await act(async () => { await jest.advanceTimersByTimeAsync(30_000); });
    expect(when()).toMatch(/13$/);
    mockGet.mockResolvedValue(UNREAD);
    await act(async () => { await jest.advanceTimersByTimeAsync(30_000); });
    expect(when()).toMatch(/13$/);
  });

  it('shows no day when the meetup no longer has one', async () => {
    mockGet.mockResolvedValue(live({}));
    await thread('meetup', evening);
    expect(screen.queryByTestId(TIME_LINE)).toBeNull();
  });

  it('while the meetup cannot be read, shows what the message says', async () => {
    mockGet.mockResolvedValue(UNREAD);
    await thread('meetup', evening);
    expect(when()).toMatch(/10 · Evening$/);
  });
});

// CB148: the cancellation used to take only the answer buttons away.
describe('a cancelled meetup', () => {
  const at = { startsAt: '2031-05-10T19:00:00+00:00' };
  const cancelled = stored({ ...at, status: 'cancelled' });
  const told = () => {
    expect(screen.getByText('Cancelled')).toBeTruthy();
    for (const gone of ['Confirmed', 'Meetup', 'Voting in progress', 'Going']) expect(screen.queryByText(gone)).toBeNull();
    // The title is the button a screen reader stops at, so it says it too.
    expect(screen.getByRole('button', { name: 'Cancelled: Dinner' })).toBeTruthy();
    expect(when()).toMatch(/10.* (7:00|19:00)/);
    expect(screen.queryByTestId('icon-CalendarCheck')).toBeNull();
  };

  it.each([
    ['confirmed', 'meetup_confirmed'], ['proposed', 'meetup'],
  ] as const)('the %s card says so, without a check mark', async (_what, subtype) => {
    mockGet.mockResolvedValue(cancelled);
    await thread(subtype, at);
    told();
  });

  it.each([
    ['confirmed', 'meetup_confirmed', 'Confirmed', at], ['active', 'meetup', 'Voting in progress', at],
  ] as const)('cancelled while the chat is open: a card that said %s changes, and stays so when a later read fails', async (status, subtype, before, body) => {
    mockGet.mockResolvedValue(stored({ ...at, status }));
    await thread(subtype, body);
    expect(screen.getByText(before)).toBeTruthy();
    expect(screen.queryByText('Cancelled')).toBeNull();
    expect(screen.getByRole('button', { name: 'Dinner' })).toBeTruthy();
    mockGet.mockResolvedValue(cancelled);
    await act(async () => { await jest.advanceTimersByTimeAsync(30_000); });
    told();
    mockGet.mockResolvedValue(UNREAD);
    await act(async () => { await jest.advanceTimersByTimeAsync(30_000); });
    told();
  });

  // The server serves a sentence as the body, for apps that would draw "Confirmed" from anything else, and the card beside it.
  const said = 'The meetup “Dinner” was cancelled.';
  const card = (over: Record<string, unknown> = {}) => ({ kind: 'meetup_card', state: 'live', objectType: 'MEETUP', objectId: 'm1', status: 'cancelled',
    projection: { title: 'Dinner', subtitle: 'Cancelled' }, actions: [], deepLink: '/meetup/m1', ...over });

  it.each([
    ['confirmed', 'meetup_confirmed'], ['proposed', 'meetup'],
  ] as const)('the %s card is drawn from what the server served beside its sentence', async (_what, subtype) => {
    mockGet.mockResolvedValue(cancelled);
    await thread(subtype, {}, { body: said, card: card() });
    told();
    expect(screen.queryByText(said)).toBeNull();
  });

  it('is cancelled from the start, also while the meetup cannot be read', async () => {
    mockGet.mockResolvedValue(UNREAD);
    await thread('meetup_confirmed', {}, { body: said, card: card() });
    expect(screen.getByText('Cancelled')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancelled: Dinner' })).toBeTruthy();
    expect(screen.queryByText('Going')).toBeNull();
  });

  it('the notice of the cancellation stays a line of its own', async () => {
    await thread('meetup_cancelled', {}, { body: said, card: card() });
    expect(screen.getByText(said)).toBeTruthy();
    expect(screen.queryByText('Cancelled')).toBeNull();
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('one that may not be opened any more shows nothing of the meetup', async () => {
    await thread('meetup_confirmed', {}, { body: 'This content isn’t available to you', card: { kind: 'meetup_card', state: 'withheld' } });
    expect(screen.queryByText('Cancelled')).toBeNull();
    expect(screen.queryByText(/Dinner/)).toBeNull();
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('a confirmed one without an hour keeps its day, not an option that was voted on', async () => {
    mockGet.mockResolvedValue(stored({ status: 'cancelled', approximateDate: '2031-05-12', timeOptions: [
      { id: 'o1', proposedDate: '2031-05-20', proposedTime: null, timeBlock: null, label: null, confirmed: false, votes: { yes: 0, maybe: 0, no: 0, myVote: null } },
    ] }));
    await thread('meetup_confirmed', at);
    expect(when()).toMatch(/12$/);
  });
});

// 14 March 2027, 02:30 does not exist in Los Angeles, where this phone is.
describe("an hour this phone's clocks skip is shown as it was chosen", () => {
  it('confirmed', async () => {
    mockGet.mockResolvedValue(stored({ startsAt: '2027-03-14T02:30:00+00:00' }));
    await thread('meetup_confirmed', { startsAt: '2027-03-14T02:30:00' });
    expect(when()).toMatch(/14.* 0?2:30/);
  });

  it('proposed, also on that very day', async () => {
    jest.setSystemTime(new Date('2027-03-14T18:00:00Z'));
    mockGet.mockResolvedValue(stored({ status: 'active', timeOptions: [
      { id: 'o1', proposedDate: '2027-03-20', proposedTime: '02:30:00', timeBlock: null, label: null, confirmed: false, votes: { yes: 0, maybe: 0, no: 0, myVote: null } },
    ] }));
    await thread('meetup', {});
    expect(when()).toMatch(/20.* 0?2:30/);
  });
});
