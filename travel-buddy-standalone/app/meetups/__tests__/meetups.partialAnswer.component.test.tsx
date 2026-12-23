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

// ── Trips ─────────────────────────────────────────────────────────────────────
const mockTrip = jest.fn();
const mockStructure = jest.fn();
// The real reading of a trip's zones, given its two requests here: the module loads them with import(), which Jest cannot run.
jest.mock('../../../src/services/calendar.ts', () => {
  const real = jest.requireActual('../../../src/services/calendar.ts');
  return { ...real, readTripZones: (id: string) => real.readTripZones(id, async () => ({ getTrip: mockTrip, fetchTripStructure: mockStructure })) };
});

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

afterEach(async () => { await cleanup(); jest.clearAllMocks(); mockTrip.mockReset(); mockStructure.mockReset(); });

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

  it.each([
    ['past', rows('Coffee'), REFUSED, 'Coffee'],
    ['upcoming', REFUSED, rows('Old lunch'), 'Old lunch'],
  ])('on first opening the %s half is refused: the other is shown, and what is missing is named', async (half, upcoming, past, shown) => {
    answers(upcoming, past);
    await open();
    expect(screen.getByText(shown)).toBeTruthy();
    expect(screen.getByText(`Some ${half} meetups could not be loaded. ${REFUSED.message}`)).toBeTruthy();
    answers(rows('Coffee'), rows('Old lunch'));
    await press(screen.getByText('Retry'));
    expect(screen.getByText('Coffee')).toBeTruthy();
    expect(screen.getByText('Old lunch')).toBeTruthy();
    expect(screen.queryByText(new RegExp(REFUSED.message))).toBeNull();
  });

  it('the half that answers on a refresh is taken over; the refused one keeps its rows, and loses to a newer copy', async () => {
    answers(rows('Coffee', 'Swim'), rows('Old lunch'));
    await open();
    const moved = rows('Swim', 'Museum');
    moved.data.meetups[0].status = 'cancelled';
    answers(REFUSED, moved);
    await press(screen.getByText('Create'));
    await press(screen.getByText('finish creating'));
    expect(screen.getByText('Coffee')).toBeTruthy();
    expect(screen.getByText('Museum')).toBeTruthy();
    expect(screen.queryByText('Old lunch')).toBeNull();
    expect(screen.getAllByText('Swim')).toHaveLength(1);
    expect(screen.getByText('Cancelled')).toBeTruthy();
    expect(screen.getByText(`The upcoming meetups may be out of date. ${REFUSED.message}`)).toBeTruthy();
  });

  it('both halves refused after a load: the whole list stays', async () => {
    answers(rows('Coffee'), rows('Old lunch'));
    await open();
    answers(REFUSED, REFUSED);
    await press(screen.getByText('Create'));
    await press(screen.getByText('finish creating'));
    expect(screen.getByText('Coffee')).toBeTruthy();
    expect(screen.getByText('Old lunch')).toBeTruthy();
    expect(screen.getByText(`This list may be out of date. ${REFUSED.message}`)).toBeTruthy();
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

  // 19:00 in Da Nang on 10 May is 05:00 in Los Angeles, where this phone is.
  describe('a meetup of a trip in another time zone', () => {
    /** Only the date is set: the timers stay real, for the renderer. */
    const clockAt = (now: string) => jest.useFakeTimers({ now: new Date(now), doNotFake: [
      'nextTick', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
      'requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'hrtime',
    ] });
    const dinner = () => {
      const answer = list({ Dinner: '2031-05-10T19:00:00+00:00' });
      (answer.data.meetups[0] as any).tripId = 't1';
      return answer;
    };
    const sectionAt = async (now: string, answer: unknown = dinner()) => {
      clockAt(now);
      try {
        answers(answer, rows());
        await open();
        return screen.getByText(/^(Upcoming|Past)$/).props.children;
      } finally { await cleanup(); jest.useRealTimers(); }
    };
    const stage = (timezone: string, startsAt: string | null = null, endsAt: string | null = null) => ({ timezone, startsAt, endsAt });
    const trip = (timezone: string | null, ...stages: unknown[]) => {
      mockTrip.mockResolvedValue({ id: 't1', timezone });
      mockStructure.mockResolvedValue({ state: 'ok', structure: { stages } });
    };

    it("is past once its hour has come there, not on this phone's clock", async () => {
      trip('Asia/Ho_Chi_Minh');
      expect(await sectionAt('2031-05-10T11:59:00Z')).toBe('Upcoming');
      expect(await sectionAt('2031-05-10T12:01:00Z')).toBe('Past');
    });

    // CB147: 19:00 in Los Angeles is 02:00Z the next day; in Tokyo it is 10:00Z.
    it('is where the stage of that day is, not where the trip has its zone', async () => {
      trip('Asia/Tokyo', stage('Asia/Tokyo', '2031-05-01T00:00:00Z', '2031-05-08T00:00:00Z'),
        stage('America/Los_Angeles', '2031-05-08T12:00:00Z', '2031-05-20T00:00:00Z'));
      expect(await sectionAt('2031-05-10T18:00:00Z')).toBe('Upcoming');
      expect(await sectionAt('2031-05-11T01:59:00Z')).toBe('Upcoming');
      expect(await sectionAt('2031-05-11T02:01:00Z')).toBe('Past');
    });

    // 19:00 comes last where the clocks are twelve hours behind UTC: at 07:00Z the next day.
    it.each([
      ['has no zone', () => trip(null)],
      ['has two stages at that hour', () => trip('Asia/Tokyo', stage('Asia/Tokyo', '2031-05-01T00:00:00Z', '2031-05-11T00:00:00Z'), stage('America/Los_Angeles', '2031-05-10T00:00:00Z', '2031-05-20T00:00:00Z'))],
      ['has stages that cannot be read', () => { trip('Asia/Tokyo'); mockStructure.mockResolvedValue({ state: 'unavailable' }); }],
      ['cannot be read', () => { mockTrip.mockRejectedValue(new Error('offline')); mockStructure.mockRejectedValue(new Error('offline')); }],
    ])('the trip %s: past only when the hour has gone by everywhere', async (_what, set) => {
      set();
      expect(await sectionAt('2031-05-10T12:01:00Z')).toBe('Upcoming');
      expect(await sectionAt('2031-05-11T06:59:00Z')).toBe('Upcoming');
      expect(await sectionAt('2031-05-11T07:01:00Z')).toBe('Past');
    });

    it("a meetup without a trip: this phone's clock decides", async () => {
      const alone = () => list({ Dinner: '2031-05-10T19:00:00+00:00' });
      const day = () => { const answer = rows('Beach'); (answer.data.meetups[0] as any).approximateDate = '2031-05-10'; return answer; };
      const at = (local: Date, minutes: number) => new Date(local.getTime() + minutes * 60_000).toISOString();
      const [seven, midnight] = [new Date(2031, 4, 10, 19), new Date(2031, 4, 11)];
      expect(await sectionAt(at(seven, -1), alone())).toBe('Upcoming');
      expect(await sectionAt(at(seven, 1), alone())).toBe('Past');
      expect(await sectionAt(at(midnight, -1), day())).toBe('Upcoming');
      expect(await sectionAt(at(midnight, 1), day())).toBe('Past');
      expect(mockTrip).not.toHaveBeenCalled();
    });

    it('a day without an hour ends with that day there', async () => {
      const day = () => {
        const answer = rows('Beach');
        Object.assign(answer.data.meetups[0], { approximateDate: '2031-05-10', tripId: 't1' });
        return answer;
      };
      trip('Asia/Ho_Chi_Minh');
      expect(await sectionAt('2031-05-10T16:59:00Z', day())).toBe('Upcoming');
      expect(await sectionAt('2031-05-10T18:00:00Z', day())).toBe('Past');
      // The trip flies east at noon: the morning is in Los Angeles, the evening in Tokyo. Which one is meant is not known.
      trip('Asia/Tokyo', stage('America/Los_Angeles', '2031-05-01T00:00:00Z', '2031-05-10T10:00:00Z'), stage('Asia/Tokyo', '2031-05-10T12:00:00Z', '2031-05-20T00:00:00Z'));
      expect(await sectionAt('2031-05-10T18:00:00Z', day())).toBe('Upcoming');
      expect(await sectionAt('2031-05-11T12:01:00Z', day())).toBe('Past');
    });

    it('the list is there before the trip has answered, and moves the row when it does', async () => {
      let finish!: (v: unknown) => void;
      mockTrip.mockResolvedValue({ id: 't1', timezone: 'Asia/Ho_Chi_Minh' });
      mockStructure.mockReturnValue(new Promise((r) => { finish = r; }));
      clockAt('2031-05-10T12:01:00Z');
      try {
        answers(dinner(), rows());
        await open();
        expect(screen.getByText('Dinner')).toBeTruthy();
        expect(screen.getByText('Upcoming')).toBeTruthy();
        await act(async () => { finish({ state: 'ok', structure: { stages: [] } }); });
        expect(screen.getByText('Past')).toBeTruthy();
      } finally { await cleanup(); jest.useRealTimers(); }
    });

    it.each([
      ['its stages', () => mockStructure.mockResolvedValue({ state: 'unavailable' })],
      ['the trip itself', () => mockTrip.mockRejectedValue(new Error('offline'))],
    ])('a refresh that cannot read %s keeps the zone that was known', async (_what, fail) => {
      trip('Asia/Ho_Chi_Minh');
      clockAt('2031-05-10T12:01:00Z');
      try {
        answers(dinner(), rows());
        await open();
        expect(screen.getByText('Past')).toBeTruthy();
        fail();
        await press(screen.getByText('Create'));
        await press(screen.getByText('finish creating'));
        expect(mockStructure).toHaveBeenCalledTimes(2);
        expect(screen.getByText('Past')).toBeTruthy();
      } finally { await cleanup(); jest.useRealTimers(); }
    });

    it('a trip is asked once, however many rows it has, and only when a zone can change the answer', async () => {
      trip('Asia/Ho_Chi_Minh');
      const many = list({
        Breakfast: '2031-05-10T08:00:00+00:00', Dinner: '2031-05-10T19:00:00+00:00', Swim: '2031-05-10T20:00:00+00:00',
        'Next week': '2031-05-17T19:00:00+00:00', 'Last week': '2031-05-03T19:00:00+00:00', 'Called off': '2031-05-10T19:00:00+00:00',
      });
      const tripOf: Record<string, string> = { 'Next week': 't2', 'Last week': 't3', 'Called off': 't4' };
      many.data.meetups.forEach((m: any) => { m.tripId = tripOf[m.id] ?? 't1'; });
      many.data.meetups[5].status = 'cancelled';
      clockAt('2031-05-10T12:01:00Z');
      try {
        answers(many, rows());
        await open();
        expect(mockTrip.mock.calls).toEqual([['t1']]);
        expect(mockStructure.mock.calls).toEqual([['t1']]);
        const order = screen.getAllByText(/^(Upcoming|Past|Breakfast|Dinner|Swim|Next week|Last week|Called off)$/).map((n) => n.props.children);
        expect(order).toEqual(['Upcoming', 'Swim', 'Next week', 'Past', 'Breakfast', 'Dinner', 'Last week', 'Called off']);
      } finally { await cleanup(); jest.useRealTimers(); }
    });

    it('no trip in the list: the trips are not asked', async () => {
      const here = new Date(2031, 4, 10, 19).getTime() < Date.parse('2031-05-10T12:01:00Z') ? 'Past' : 'Upcoming';
      expect(await sectionAt('2031-05-10T12:01:00Z', list({ Dinner: '2031-05-10T19:00:00+00:00' }))).toBe(here);
      expect(mockTrip).not.toHaveBeenCalled();
      expect(mockStructure).not.toHaveBeenCalled();
    });
  });
});
