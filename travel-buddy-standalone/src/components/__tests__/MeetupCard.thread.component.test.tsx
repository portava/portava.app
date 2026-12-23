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
  useThreadMessages: () => ({ messages: mockMessages, send: jest.fn(), translationRetryState: () => undefined, sending: false, reload: mockNoop, notifyTyping: mockNoop, typingUserIds: [] }),
  useLanguageSettings: () => ({}),
  useOutgoingRequestStatus: jest.fn(() => ({ pending: false })),
}));

const mockGet = getMeetup as jest.Mock;
const stored = (over: Record<string, unknown>) => ({ ok: true, data: {
  id: 'm1', title: 'Dinner', status: 'confirmed', locationName: null, startsAt: null, approximateDate: null, timeOptions: [], goingAttendees: [],
  totalGoing: 0, counts: { going: 0, maybe: 0, declined: 0, pending: 0 }, myRsvp: null, creator: null, ...over,
} });
const UNREAD = { ok: false, data: null, message: 'offline' };
/** The card's one line for the time; the Going button is the mark alone. */
const TIME_LINE = /^(✅|🗓) ./u;
const when = () => screen.getByText(TIME_LINE).props.children.join('');

async function thread(subtype: 'meetup' | 'meetup_confirmed', body: Record<string, unknown>) {
  mockMessages.push({ id: 'msg', senderId: 'other', threadId: 'thread', createdAt: '2026-01-05T15:00:00Z', msgType: 'system', subtype,
    body: JSON.stringify({ meetupId: 'm1', title: 'Dinner', ...body }) });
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
    expect(screen.queryByText(TIME_LINE)).toBeNull();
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
    expect(screen.queryByText(TIME_LINE)).toBeNull();
  });

  it('while the meetup cannot be read, shows what the message says', async () => {
    mockGet.mockResolvedValue(UNREAD);
    await thread('meetup', evening);
    expect(when()).toMatch(/10 · Evening$/);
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
