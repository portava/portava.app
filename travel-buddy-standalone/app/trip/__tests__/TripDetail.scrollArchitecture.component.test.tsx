/**
 * Trip Detail (app/trip/[id].tsx) — scroll-architecture regression test.
 *
 * Confirms that after Task #1519, the topBar (back-nav + "My Trip" label) is
 * rendered INSIDE the primary ScrollView — NOT as a sibling View pinned above.
 *
 * Run with: pnpm --dir travel-buddy-standalone test -- --watchAll=false
 */

import React from 'react';
import { render, act, fireEvent } from '@testing-library/react-native';

// ── Safe-area ─────────────────────────────────────────────────────────────────
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

// ── expo-router ───────────────────────────────────────────────────────────────
const mockRefocus = new Set<() => void>();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn() },
  useLocalSearchParams: () => ({ id: 'trip-test-1' }),
  useFocusEffect: (cb: () => (() => void) | void) => {
    const React = require('react');
    React.useEffect(() => {
      let cleanup = cb();
      const refocus = () => {
        if (typeof cleanup === 'function') cleanup();
        cleanup = cb();
      };
      mockRefocus.add(refocus);
      return () => {
        mockRefocus.delete(refocus);
        if (typeof cleanup === 'function') cleanup();
      };
    }, []);
  },
}));

// NOTE: src/ is 3 directories up from app/trip/__tests__/:
//   __tests__ → trip → app → package-root → src/

// ── Nav-bar collapse ──────────────────────────────────────────────────────────
jest.mock('../../../src/hooks/useNavBarCollapse', () => ({
  useNavBarScrollHandler: () => () => {},
  NAV_BAR_FILLER_HEIGHT: 96,
}));

// ── Bottom inset ──────────────────────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useBottomInset', () => ({
  usePlainBottomInset: () => 130,
  PlainBottomFiller: () => null,
  BOTTOM_BREATHING_ROOM: 24,
  useStickyBarInset: () => ({ inset: 130, onBarLayout: () => {} }),
  useKeyboardVisible: () => false,
  useBottomInset: () => 130,
  useLayoverAwareBottomInset: () => 130,
}));

// ── Session ───────────────────────────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/context/SessionContext', () => ({
  useSession: () => ({ configured: true, isAuthed: true, userId: 'u1' }),
}));

// ── Rent-a-buddy flag ─────────────────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useRentABuddyFlag', () => ({
  useRentABuddyFlag: () => ({ enabled: false }),
}));

// ── Stamp toast ───────────────────────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/stamps/StampEarnedToast', () => ({
  useStampToast: () => ({ checkForNewStamps: jest.fn() }),
}));

let mockTripStatus = 'planning';
let mockTripZone: string | undefined;
const mockZones: { plan?: unknown; after?: unknown } = {};
// ── Backend hooks — data inline in factory to avoid jest.mock hoisting issue ──
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useBackend', () => ({
  useTrip: () => ({
    data: {
      id: 'trip-test-1',
      title: 'Test Trip',
      destinationCity: 'Lisbon',
      destinationCountry: 'Portugal',
      neighborhoods: [],
      startDate: '2026-08-01',
      endDate: '2026-08-10',
      status: mockTripStatus, timezone: mockTripZone,
      visibility: 'public',
      travelStyle: 'balanced',
      openToMeet: true,
      ownerId: 'u1',
      coverUrl: null,
      coverMediaType: null,
      progress: 0,
      tripNotes: null,
    },
    loading: false,
  }),
  usePendingTripInvites: () => ({ invites: [] }),
}));

// ── Services ──────────────────────────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/safeReturn', () => ({
  getActiveSession: jest.fn().mockResolvedValue({ session: null }),
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/messaging', () => ({
  openTripChat: jest.fn(),
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/memories', () => ({
  getTripMemory:    jest.fn().mockResolvedValue({ ok: false }),
  createTripMemory: jest.fn(),
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/events', () => ({
  getEventsNearTrip: jest.fn().mockResolvedValue({ ok: false }),
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/trips', () => ({
  updateTrip:           jest.fn(),
  createInviteLink:     jest.fn(),
  getTripMemberRole:    jest.fn().mockResolvedValue(null),
}));

// ── ScreenErrorBoundary — passthrough ─────────────────────────────────────────
// @/ resolves to package root via jest.config.js moduleNameMapper.
// NOTE: intentional stub — not under test here.
jest.mock('@/components/ScreenErrorBoundary', () => ({
  ScreenErrorBoundary: ({ children }: any) => children,
}));

// ── Heavy sub-components — null stubs ─────────────────────────────────────────
// NOTE: React.forwardRef cannot be referenced inside jest.mock factories
// (factories are hoisted; React import binding is not yet bound).
// Use require('react').forwardRef inside the factory instead.
jest.mock('../../../src/components/TripPage', () => ({
  TripHero:                   () => null,
  TodayNextUp:                () => null,
  SavedIdeas:                 () => null,
  TripSavedPlacesSection:     () => null,
  CompassTripBrief:           () => null,
  CompassBriefErrorBoundary:  ({ children }: any) => children,
  TripStamps:                 () => null,
  TripPostsSection:           () => null,
  TripCrewSection:            () => null,
  TripCircle:                 () => null,
  TripMapPreview:             () => null,
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/safeReturn/ActiveSafeReturnCard',  () => ({ ActiveSafeReturnCard:   () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/safeReturn/SafeReturnSetupSheet',  () => ({ SafeReturnSetupSheet:   () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/safeReturn/MissedCheckinPrompt',   () => ({ MissedCheckinPrompt:    () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/features/trips/planning/TripPlanSection',                  () => ({ TripPlanSection:         (p: any) => { mockZones.plan = p.timezone; require('react').useImperativeHandle(p.addRef, () => mockPlanAdd); return null; } }));
// NOTE: intentional stub — its own suite covers the card; here only the zone handed to it counts.
jest.mock('../../../src/features/trips/closeout/TripPostTripCard.tsx', () => ({ TripPostTripCard: (p: any) => { mockZones.after = p.zone; return null; } }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/TripAvailabilitySection',          () => ({ TripAvailabilitySection: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/ReviewsSection',                   () => ({ ReviewsSection:          () => null }));
// NOTE: intentional stub — not under test here.
let mockDaily: any;
let mockRealBrief = false; // the brief's own content has its suite; the gap-day case below mounts the real card
const mockAsk = jest.fn(() => true);
let mockOnStep: any;
let mockMeetupForm: any;
const mockPlanAdd = jest.fn((_request: object) => true);
const mockScrollToPlan = jest.fn();
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/features/trips/planning/useTripPlanFocus', () => ({
  useTripPlanFocus: () => ({ measurePlan: jest.fn(), planY: 450, scrollToPlan: mockScrollToPlan }),
}));
jest.mock('../../../src/components/DailyBriefCard', () => ({
  ...jest.requireActual('../../../src/components/DailyBriefCard'),
  DailyBriefCard: (props: any) => {
    mockDaily = props;
    const { DailyBriefCard: Real } = jest.requireActual('../../../src/components/DailyBriefCard');
    return mockRealBrief ? require('react').createElement(Real, props) : null;
  },
}));
// NOTE: spreading requireActual — only the brief's two reads are answered here; the card and its access rules are real.
const mockFetchBrief = jest.fn();
const mockRefreshBrief = jest.fn();
jest.mock('../../../src/services/intelligence.ts', () => ({
  ...jest.requireActual('../../../src/services/intelligence.ts'),
  fetchDailyBrief: (...args: unknown[]) => mockFetchBrief(...args),
  refreshDailyBrief: (...args: unknown[]) => mockRefreshBrief(...args),
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/ConciergeCommandBar',              () => ({
  ConciergeCommandBar: require('react').forwardRef((p: any, ref: any) => {
    mockOnStep = p.onStep;
    require('react').useImperativeHandle(ref, () => ({ ask: mockAsk, focus: jest.fn() }));
    return null;
  }),
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/MeetupCreationSheet',  () => ({ MeetupCreationSheet:  (p: any) => { mockMeetupForm = p; return null; } }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/TripInviteSheet',      () => ({ TripInviteSheet:      () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/TripInviteLinksSheet', () => ({ TripInviteLinksSheet: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/layover/LayoverModeSheet', () => ({ LayoverModeSheet: () => null }));

import TripDetail from '../[id].tsx';

// ── Tree-walking helpers ───────────────────────────────────────────────────────

function findScrollViews(node: any): any[] {
  if (!node || typeof node !== 'object') return [];
  const res: any[] = [];
  if (node.type === 'ScrollView' || node.type === 'RCTScrollView') res.push(node);
  for (const child of (node.children ?? [])) res.push(...findScrollViews(child));
  return res;
}

function subtreeHasText(node: any, text: string): boolean {
  if (typeof node === 'string') return node === text;
  if (!node || typeof node !== 'object') return false;
  return (node.children ?? []).some((c: any) => subtreeHasText(c, text));
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('Trip Detail screen — scroll architecture', () => {
  it('topBar ("My Trip" label) is inside the primary ScrollView — not pinned above it', async () => {
    const { toJSON } = await render(<TripDetail />);
    await act(async () => {});

    const tree = toJSON() as any;
    const scrollViews = findScrollViews(tree);
    expect(scrollViews.length).toBeGreaterThan(0);

    // "My Trip" back-button text must appear within the ScrollView subtree.
    const titleInScroll = scrollViews.some((sv) => subtreeHasText(sv, 'My Trip'));
    expect(titleInScroll).toBe(true);
  });

  it('root View has no non-overlay sibling above the ScrollView', async () => {
    const { toJSON } = await render(<TripDetail />);
    await act(async () => {});

    const tree = toJSON() as any;
    const rootChildren: any[] = Array.isArray(tree?.children) ? tree.children : [];

    let foundScrollView = false;
    let nonOverlayBeforeScroll = false;

    for (const child of rootChildren) {
      if (!child || typeof child !== 'object') continue;
      if (child.type === 'ScrollView' || child.type === 'RCTScrollView') {
        foundScrollView = true;
        break;
      }
      if (child.type === 'RCTModalHostView' || child.type === 'Modal') continue;
      const style = child?.props?.style ?? {};
      const flat = Array.isArray(style)
        ? Object.assign({}, ...style.map((s: any) => (s && typeof s === 'object' ? s : {})))
        : style;
      if (flat.position !== 'absolute') nonOverlayBeforeScroll = true;
    }

    expect(foundScrollView).toBe(true);
    expect(nonOverlayBeforeScroll).toBe(false);
  });
});

it('uses the existing plan and Telegraph controls without pushing another trip', async () => {
  const { router } = require('expo-router');
  router.push.mockClear();
  await render(<TripDetail />);
  expect(mockDaily.onQuickAction({kind: 'view_plan'})).toBe(true);
  expect(mockScrollToPlan).toHaveBeenCalledTimes(1);
  const params = { prompt: 'Where for lunch?', meetupId: 'meet', meetupTime: 'noon', meetupLocation: 'here' };
  expect(mockDaily.onQuickAction({kind: 'ask_telegraph', params})).toBe(true);
  expect(mockAsk).toHaveBeenCalledWith(params.prompt, {meetupId:'meet', meetupTime:'noon', meetupLocation:'here'});
  expect(mockDaily.onQuickAction({kind: 'unknown'})).toBe(false);
  expect(router.push).not.toHaveBeenCalled();
});

it.each([['Asia/Tokyo', 'Asia/Tokyo'], [undefined, null]])('hands the zone of the trip (%s) to its plan and to what stays of it', async (zone, given) => {
  mockTripZone = zone; mockTripStatus = 'completed'; delete mockZones.plan; delete mockZones.after;
  try {
    await render(<TripDetail />);
    await act(async () => {});
    expect(mockZones).toEqual({ plan: given, after: given });
  } finally { mockTripZone = undefined; mockTripStatus = 'planning'; }
});

it('drops the unplanned-day nudge and the brief together when membership is refused', async () => {
  mockRealBrief = true;
  mockTripStatus = 'active';
  mockFetchBrief.mockResolvedValue({ ok: true, data: { access: 'full', brief: {
    briefType: 'trip_context', date: '2026-08-02', destination: 'Lisbon', summaryText: 'A calm day',
    suggestions: [{ id: 'rec_culture', title: 'Old Town walk', category: 'culture' }], gapDays: ['2026-08-05'],
  } } });
  mockRefreshBrief.mockResolvedValue({ ok: true, data: { access: 'access_denied', brief: null } });
  try {
    const view = await render(<TripDetail />);
    expect(await view.findByText('Old Town walk')).toBeTruthy();
    expect(view.getByText('Unplanned days')).toBeTruthy();
    await fireEvent.press(view.getByRole('button', { name: "Refresh today's brief" }));
    expect(await view.findByText(/only available to accepted trip members/)).toBeTruthy();
    expect(view.queryByText('Old Town walk')).toBeNull();
    expect(view.queryByText('Unplanned days')).toBeNull();
    expect(view.getByText('My Trip')).toBeTruthy(); // the rest of the page is untouched
  } finally {
    mockRealBrief = false;
    mockTripStatus = 'planning';
  }
});

it('asks Telegraph about the unplanned day that is tapped', async () => {
  mockRealBrief = true;
  mockTripStatus = 'active';
  mockAsk.mockClear();
  mockFetchBrief.mockResolvedValue({ ok: true, data: { access: 'full', brief: {
    briefType: 'trip_context', date: '2026-08-02', destination: 'Lisbon', summaryText: 'A calm day', suggestions: [], gapDays: ['2026-08-05', '2026-08-06'],
  } } });
  try {
    const view = await render(<TripDetail />);
    await fireEvent.press(await view.findByRole('button', { name: 'Thu, Aug 6' }));
    expect(mockAsk).toHaveBeenCalledWith('Fill free time on Thu, Aug 6', undefined, '2026-08-06');
  } finally {
    mockRealBrief = false;
    mockTripStatus = 'planning';
  }
});

it('opens the plan\'s own form, or the meetup form, for a button under an answer', async () => {
  mockPlanAdd.mockClear();
  await render(<TripDetail />);
  const made = jest.fn();
  let opened: boolean[] = [];
  await act(async () => { opened = [
    mockOnStep({ kind: 'add_to_plan', title: 'Night market walk', category: 'food', day: '2026-08-06', made }),
    mockOnStep({ kind: 'create_meetup', title: 'Trip meetup', day: '2026-08-06', made }),
    mockOnStep({ kind: 'something_new', made }),
  ]; });
  expect(opened).toEqual([true, true, false]);
  expect(mockPlanAdd).toHaveBeenCalledWith({ title: 'Night market walk', category: 'dining', day: '2026-08-06', made });
  expect(mockMeetupForm).toMatchObject({ initialTitle: 'Trip meetup', initialDate: '2026-08-06' });
  await act(async () => { mockMeetupForm.onCreated({ id: 'm1' }, false); });
  expect(made).toHaveBeenCalledTimes(1);
});

describe('a trip chat reply that arrives late (D47-6)', () => {
  const { Alert } = require('react-native');
  const { router } = require('expo-router');
  const { openTripChat } = require('../../../src/services/messaging');
  const opened = { ok: true, data: { threadId: 'thread-1', title: 'Lisbon' } };
  let answer: (value: unknown) => void;
  let alert: jest.SpyInstance;
  beforeEach(() => {
    router.push.mockClear();
    alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    openTripChat.mockReset().mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
  });
  afterEach(() => { alert.mockRestore(); jest.useRealTimers(); });

  async function tapChat() {
    const view = await render(<TripDetail />);
    await act(async () => {});
    await fireEvent.press(view.getByText('Chat'));
    expect(openTripChat).toHaveBeenCalledTimes(1);
    return view;
  }

  it('CONTROL: opens the chat while the trip is still in front', async () => {
    await tapChat();
    await act(async () => { answer(opened); });
    expect(router.push).toHaveBeenCalledTimes(1);
    expect(router.push.mock.calls[0][0]).toContain('/messages/thread-1?');
  });

  it.each([['success', opened], ['failure', { ok: false, data: null, message: 'No' }]])('a late %s after Back neither navigates nor alerts', async (_label, reply) => {
    const view = await tapChat();
    await act(async () => { view.unmount(); });
    await act(async () => { answer(reply); });
    expect(router.push).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
  });

  it('does not reopen chat after leaving and returning to a still-mounted trip', async () => {
    const view = await tapChat();
    const earlier = answer;
    await act(async () => { mockRefocus.forEach(refocus => refocus()); });
    await act(async () => { earlier(opened); });
    expect(router.push).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
    await fireEvent.press(view.getByText('Chat'));
    expect(openTripChat).toHaveBeenCalledTimes(2);
    await act(async () => { answer(opened); });
    expect(router.push).toHaveBeenCalledTimes(1);
  });

  it('a chat request that is never answered ends with a message, and the button works again', async () => {
    const view = await tapChat();
    jest.useFakeTimers();
    await act(async () => { view.unmount(); });
    const again = await render(<TripDetail />);
    await act(async () => {});
    await fireEvent.press(again.getByText('Chat'));
    await act(async () => { await jest.advanceTimersByTimeAsync(15_001); });
    expect(alert).toHaveBeenCalledWith('Chat unavailable', expect.stringContaining('taking too long'));
    await fireEvent.press(again.getByText('Chat'));
    expect(openTripChat).toHaveBeenCalledTimes(3);
    expect(router.push).not.toHaveBeenCalled();
  });
});
