/**
 * Meetups list — half an answer is not the list. The screen asks twice
 * (upcoming, past) and the server may refuse either one alone; that used to read
 * as "No meetups yet", or as a list with half of it missing and nothing said.
 *
 * It runs away from UTC, for the hour of a meetup (src/lib/meetupTime.ts).
 *
 * @jest-environment ./src/jest.timeZoneEnv.js
 */
const mockFocus: { run: () => void } = { run: () => {} };
import React from 'react';
import { render, screen, act, fireEvent, cleanup } from '@testing-library/react-native';

const IPHONE_BOTTOM = 34;

// ── Safe-area — iPhone 14 (bottom = 34 pt) ───────────────────────────────────
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: IPHONE_BOTTOM, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: any) => children,
}));

// ── expo-router ───────────────────────────────────────────────────────────────
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn() },
  useFocusEffect: (cb: () => (() => void) | void) => {
    const React = require('react');
    React.useEffect(() => {
      mockFocus.run = () => { cb(); };
      cb();
    }, [cb]);
  },
  useLocalSearchParams: () => ({}),
}));

// ── Nav-bar collapse ──────────────────────────────────────────────────────────
// NOTE: intentional stub — clearance is provided by useLayoverAwareBottomInset,
// not by NavBarFiller.
jest.mock('../../../src/hooks/useNavBarCollapse', () => ({
  useNavBarScrollHandler: () => () => {},
  NavBarFiller: () => null,
  NAV_BAR_FILLER_HEIGHT: 96,
}));

// ── Bottom inset — layover-aware (iPhone 14 active: 34 + 74 + 44 + 16 = 168) ─
// NOTE: intentional stub — mocking the whole module avoids the LayoverSessionContext
// dependency chain. Returns the layover-active value so the assertion scenario is
// representative of the condition the hook is designed to handle.
jest.mock('../../../src/hooks/useBottomInset', () => ({
  useBottomInset:             () => 96 + 34,              // 130 (standard Tier-1)
  useLayoverAwareBottomInset: () => 34 + 74 + 44 + 16,   // 168 (layover-active)
  usePlainBottomInset:        () => 34 + 24,              // 58
  PlainBottomFiller:          () => null,
  BOTTOM_BREATHING_ROOM:      24,
  useStickyBarInset:          () => ({ inset: 96 + 34, onBarLayout: () => {} }),
  useKeyboardVisible:         () => false,
}));

// ── LayoverSessionContext — passthrough provider + active session ──────────────
// NOTE: intentional stub — LayoverSessionProvider is rendered by the screen's
// default export; mocking it as a passthrough prevents the real useFocusEffect
// fetch from running while still letting the component tree render correctly.
// useLayoverSessionContext is not called directly (useBottomInset is mocked above)
// but is included for completeness. Must stay exhaustive: provider + hook only.
// NOTE: intentional stub — see above.
jest.mock('../../../src/context/LayoverSessionContext', () => ({
  LayoverSessionProvider: ({ children }: any) => children,
  useLayoverSessionContext: () => ({
    session: { id: 'layover-1', departureTime: '2026-07-30T22:00:00Z', manualIata: 'CDG' },
    airport: null,
    loading: false,
  }),
}));

// ── Session ───────────────────────────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/context/SessionContext', () => ({
  useSession: () => ({ configured: true, isAuthed: true, userId: 'u1' }),
}));

// ── Meetups service ───────────────────────────────────────────────────────────
// NOTE: exhaustive for this screen — each case sets what each half answers.
jest.mock('../../../src/services/meetups', () => ({ getMyMeetups: jest.fn() }));

// ── usePosts constant ─────────────────────────────────────────────────────────
// NOTE: intentional stub — only the FEED_FOCUS_TTL_MS constant is consumed.
jest.mock('../../../src/hooks/usePosts', () => ({
  FEED_FOCUS_TTL_MS: 300_000,
}));

// ── Heavy sub-components ──────────────────────────────────────────────────────
// NOTE: a press stands in for a finished creation, which reloads the list.
jest.mock('../../../src/components/MeetupCreationSheet', () => ({
  MeetupCreationSheet: ({ onCreated }: any) => {
    const { Text } = require('react-native');
    return <Text onPress={onCreated}>finish creating</Text>;
  },
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/RsvpBar', () => ({
  RsvpBar: () => null,
}));

import MeetupsScreen from '../index.tsx';
import { getMyMeetups } from '../../../src/services/meetups';

const mockGet = getMyMeetups as jest.Mock;
const REFUSED = { ok: false, data: null, message: 'We could not load your meetups right now' };
const rows = (...ids: string[]) => ({
  ok: true,
  data: { meetups: ids.map((id) => ({
    id, title: id, status: 'active', startsAt: null, approximateDate: null, locationName: null, isCreator: true, myRsvp: null,
    counts: { going: 0, maybe: 0, declined: 0, pending: 0 },
  })) },
});
function answers(upcoming: unknown, past: unknown) {
  mockGet.mockImplementation(async (filter: string) => (filter === 'upcoming' ? upcoming : past));
}
const press = async (el: any) => { await act(async () => { fireEvent.press(el); }); };
async function open() { await render(<MeetupsScreen />); await act(async () => {}); }

afterEach(() => { cleanup(); jest.clearAllMocks(); });

describe('Meetups list — one of the two answers is refused', () => {
  it.each([
    ['upcoming', REFUSED, rows()],
    ['past', rows(), REFUSED],
  ])('%s refused, the other empty: the refusal and Retry, never "No meetups yet"', async (_half, upcoming, past) => {
    answers(upcoming, past);
    await open();
    expect(screen.getByText(REFUSED.message)).toBeTruthy();
    expect(screen.queryByText('No meetups yet')).toBeNull();
    answers(rows('Coffee'), rows());
    await press(screen.getByText('Retry'));
    expect(screen.getByText('Coffee')).toBeTruthy();
    expect(screen.queryByText(REFUSED.message)).toBeNull();
  });

  it('the half that did answer is not shown as the whole list', async () => {
    answers(REFUSED, rows('Old lunch'));
    await open();
    expect(screen.queryByText('Old lunch')).toBeNull();
    expect(screen.getByText(REFUSED.message)).toBeTruthy();
  });

  it('a refused refresh keeps the list that was loaded, says so, and offers Retry', async () => {
    answers(rows('Coffee'), rows('Old lunch'));
    await open();
    answers(REFUSED, rows('Old lunch'));
    await press(screen.getByText('Create'));
    await press(screen.getByText('finish creating'));
    expect(screen.getByText('Coffee')).toBeTruthy();
    expect(screen.getByText('Old lunch')).toBeTruthy();
    expect(screen.getByText(new RegExp(REFUSED.message))).toBeTruthy();
    expect(screen.getByText('Retry')).toBeTruthy();
  });

  it('a refused half does not count as loaded: coming back asks again; a whole answer does', async () => {
    answers(rows('Coffee'), REFUSED);
    await open();
    expect(mockGet).toHaveBeenCalledTimes(2);
    answers(rows('Coffee'), rows());
    await act(async () => { mockFocus.run(); });
    expect(mockGet).toHaveBeenCalledTimes(4);
    await act(async () => { mockFocus.run(); });
    expect(mockGet).toHaveBeenCalledTimes(4);
  });

  it('CONTROL — two empty answers are still "No meetups yet"', async () => {
    answers(rows(), rows());
    await open();
    expect(screen.getByText('No meetups yet')).toBeTruthy();
  });
});

describe('Meetups list — the hour is the one the people chose', () => {
  const two = (n: number) => String(n).padStart(2, '0');
  /** Now plus some minutes, as the server answers a time chosen on this phone. */
  const chosen = (minutes: number) => {
    const d = new Date(Date.now() + minutes * 60_000);
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}:00+00:00`;
  };
  const list = (rowsOf: Record<string, string>) => {
    const answer = rows(...Object.keys(rowsOf));
    answer.data.meetups.forEach((m: any) => { m.startsAt = rowsOf[m.id]; });
    return answer;
  };

  it('is shown so', async () => {
    answers(list({ Dinner: '2031-05-10T19:30:00+00:00' }), rows());
    await open();
    const start = new Date(2031, 4, 10, 19, 30);
    expect(screen.getByText(`${start.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })} · ${start.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`)).toBeTruthy();
  });

  it('decides what is upcoming and what is past', async () => {
    answers(list({ 'In an hour': chosen(60), 'An hour ago': chosen(-60) }), rows());
    await open();
    const order = screen.getAllByText(/^(Upcoming|In an hour|Past|An hour ago)$/).map((n) => n.props.children);
    expect(order).toEqual(['Upcoming', 'In an hour', 'Past', 'An hour ago']);
  });
});
