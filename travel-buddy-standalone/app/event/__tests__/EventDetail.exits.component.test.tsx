/**
 * Event detail — every way out works when the event is the only screen.
 *
 * A shared link opened with the app closed leaves no history, so a plain
 * router.back() did nothing. Each state is rendered with and without history,
 * and every exit it offers is pressed.
 */
import React from 'react';
import { router } from 'expo-router';
import { ActionSheetIOS } from 'react-native';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';

// NOTE: intentional stub — the hide receipt is not under test here.
jest.mock('../../../src/services/eventMenuEvidence', () => ({
  recordCardEvidence: jest.fn().mockResolvedValue(true),
}));

let mockParams: Record<string, string> = { id: 'event-x' };
let mockSession: { userId: string | null; loading?: boolean } = { userId: 'u1' };

// ── Safe-area ─────────────────────────────────────────────────────────────────
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

// ── expo-router ───────────────────────────────────────────────────────────────
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn() },
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (cb: () => (() => void) | void) => {
    const React = require('react');
    React.useEffect(() => cb(), [cb]);
  },
}));

// ── Nav-bar collapse ──────────────────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useNavBarCollapse', () => ({
  useNavBarScrollHandler: () => () => {},
  NavBarFiller: () => null,
  NAV_BAR_FILLER_HEIGHT: 96,
}));

// ── Session ───────────────────────────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/context/SessionContext', () => ({
  useSession: () => mockSession,
}));

// ── EventVoiceRoomCard — needs LiveKit provider; irrelevant here ───────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/events/EventVoiceRoomCard.tsx', () => ({
  EventVoiceRoomCard: () => null,
}));

// ── Rent-a-buddy flag ─────────────────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useRentABuddyFlag', () => ({
  useRentABuddyFlag: () => ({ enabled: false }),
}));

// ── RSVP hook ─────────────────────────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useEventRsvp', () => ({
  useEventRsvp: () => ({
    busy: false,
    handleRsvp:          jest.fn(),
    handleLeave:         jest.fn(),
    handleJoinWaitlist:  jest.fn(),
    handleLeaveWaitlist: jest.fn(),
    handleAcceptOffer:   jest.fn(),
    handleRequestJoin:   jest.fn(),
    handleJoinChat:      jest.fn(),
  }),
}));

// ── Screen timing ─────────────────────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useScreenTiming', () => ({
  useScreenTiming: () => ({ markFirstContent: jest.fn(), epoch: 0 }),
}));

// ── Bottom inset ──────────────────────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useBottomInset', () => ({
  useStickyBarInset: () => ({ inset: 0, onBarLayout: jest.fn() }),
}));

// ── Visual status channel — realtime AI cover; irrelevant here ────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useVisualStatusChannel.ts', () => ({
  useVisualStatusChannel: () => {},
}));

// ── getEvent — the jest.fn() is created inside the factory (avoids TDZ from
//    jest.mock hoisting) and exposed via a module-level binding that the tests
//    configure with mockResolvedValueOnce.
// NOTE: intentional stub — dates are the variable under test; everything else
//    is locked to avoid noise.
let mockGetEvent: jest.Mock;
jest.mock('../../../src/services/events', () => {
  const fn = jest.fn();
  mockGetEvent = fn;
  return {
    getEvent:               fn,
    saveEvent:              jest.fn(),
    unsaveEvent:            jest.fn(),
    shareEvent:             jest.fn(),
    reportEvent:            jest.fn(),
    addEventToTrip:         jest.fn(),
    buildRentBuddyCtaUrl:   jest.fn().mockReturnValue(''),
    shouldShowRentBuddyCta: jest.fn().mockReturnValue(false),
    getEventReminders:      jest.fn().mockResolvedValue({ ok: true, data: { reminders: [] } }),
    createEventReminder:    jest.fn(),
    deleteEventReminder:    jest.fn(),
  };
});

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/rentABuddy', () => ({
  checkCityAvailable: jest.fn().mockResolvedValue({ available: false }),
  getTopInCity:       jest.fn().mockResolvedValue({ ok: false }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/places', () => ({
  getVenueInfoByCoords:  jest.fn().mockResolvedValue(null),
  clearVenueInfoCache:   jest.fn(),
  getCanonicalPlace:     jest.fn().mockResolvedValue(null),
}));

// ── Maps helper ───────────────────────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/lib/maps', () => ({
  openMapsNavigation: jest.fn(),
}));

// ── Safe notifications ────────────────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/lib/safeNotifications', () => ({
  scheduleLocalNotificationAt:  jest.fn().mockResolvedValue(null),
  cancelScheduledNotification:  jest.fn().mockResolvedValue(undefined),
}));

// ── Lib helpers ───────────────────────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/lib/displayIdentity', () => ({
  primaryIdentityText: jest.fn().mockReturnValue('Test User'),
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/lib/waitlistState', () => ({
  getWaitlistUiState: jest.fn().mockReturnValue('not_on_waitlist'),
}));

// ── eventRoleActions — REAL effectiveEventState, stubbed getAttendeeActionSet ──
// effectiveEventState must run for real so the badge reflects computed state.
// getAttendeeActionSet is irrelevant to badge rendering and is stubbed.
jest.mock('../../../src/lib/eventRoleActions', () => {
  const actual = jest.requireActual('../../../src/lib/eventRoleActions');
  return {
    effectiveEventState:  actual.effectiveEventState,
    getAttendeeActionSet: jest.fn().mockReturnValue({
      canRsvp: false, canLeave: false, canJoinWaitlist: false,
    }),
  };
});

// ── Visual helpers ────────────────────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/lib/visuals/resolveHeaderImage', () => ({
  resolveHeaderImage: jest.fn().mockReturnValue(null), fallbackSlug: () => 'generic-event',
}));
jest.mock('../../../src/lib/visuals/fallbackAssets', () => ({
  fallbackUriFor: jest.fn().mockReturnValue(null),
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/visuals/AiRepresentationLabel.tsx', () => ({
  AiRepresentationLabel: () => null,
}));

// ── Heavy sub-components — null stubs ─────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/HostDashboardPanel',   () => ({ HostDashboardPanel:  () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/ReviewsSection',        () => ({ ReviewsSection:       () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/ui/SharedVideoPlayer',  () => ({ SharedVideoPlayer:   () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/ui',                    () => ({ Avatar: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/BuddyCard',             () => ({ BuddyCard: () => null, BuddyCardSkeleton: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/stamps/StampButton',    () => ({ StampButton: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/ReportSheet',           () => ({ ReportSheet: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/interaction/UserAvatarButton', () => ({ UserAvatarButton: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/privacy/PrivateEventCard',     () => ({ PrivateEventCard:  () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/place/PlaceInfoSection',       () => ({ PlaceInfoSection:  () => null }));

// NOTE: intentional stubs — sections of the loaded page, not under test here.
jest.mock('../../../src/components/events/EventCheckInCard.tsx', () => ({ EventCheckInCard: () => null }));
// NOTE: intentional stub — see the note above.
jest.mock('../../../src/components/events/EventCommunitySection.tsx', () => ({ EventCommunitySection: () => null }));
// NOTE: intentional stub — see the note above.
jest.mock('../../../src/components/events/EventMemoryCard.tsx', () => ({ EventMemoryCard: () => null }));
// NOTE: intentional stub — see the note above.
jest.mock('../../../src/components/events/SharedEventLinkPreview.tsx', () => ({ SharedEventLinkPreview: () => null }));

import EventDetailScreen from '../[id].tsx';
import { clearPostAuthRedirect, getPostAuthRedirect } from '../../../src/lib/postAuthRedirect.ts';

const loaded = (over: Record<string, unknown> = {}) => ({
  ok: true,
  data: {
    id: 'event-x', title: 'Harbour walk', state: 'open', category: 'activities',
    startsAt: '2099-01-01T18:00:00Z', endsAt: '2099-01-01T21:00:00Z',
    locationName: null, locationLat: null, locationLng: null, city: null,
    coverUrl: null, coverMediaType: null, myRsvp: null, myRole: null,
    myWaitlistPosition: null, myWaitlistOfferExpiresAt: null, counts: { going: 1 },
    goingCount: 1, waitlistCount: 0, goingAttendees: [], maxAttendees: null, host: null,
    description: null, waitlistEnabled: false, isHost: false, isSaved: false,
    myJoinRequestStatus: null, chatEnabled: true, ...over,
  },
});

// state → the reply, a text that proves the state, and how many exits it shows.
const STATES: Array<[string, () => Promise<unknown>, string, number]> = [
  ['loading', () => new Promise(() => {}), 'Event', 1],
  ['private', async () => ({ ok: true, data: { isPrivate: true, id: 'event-x', title: 'Secret supper' } }), 'Secret supper', 1],
  ['missing', async () => ({ ok: false, message: 'Event not found' }), 'This event is unavailable or your account may not meet its requirements.', 2],
  ['error', async () => ({ ok: false, message: 'Event temporarily unavailable' }), 'Event temporarily unavailable', 1],
  ['cancelled', async () => loaded({ state: 'cancelled' }), 'This event is no longer available.', 2],
  ['loaded', async () => loaded(), 'Harbour walk', 1],
];

function expectLeft(warm: boolean) {
  expect(router.back).toHaveBeenCalledTimes(warm ? 1 : 0);
  expect(jest.mocked(router.replace).mock.calls).toEqual(warm ? [] : [['/(tabs)/events']]);
}

describe.each([['no history', false], ['history', true]] as const)('Event detail exits with %s', (_name, warm) => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockParams = { id: 'event-x' };
    mockSession = { userId: 'u1' };
    jest.mocked(router.canGoBack).mockReturnValue(warm);
  });

  it.each(STATES)('%s', async (_state, reply, text, exits) => {
    mockGetEvent.mockImplementation(reply);
    await render(<EventDetailScreen />);
    // The name of an event is a header whose last word hangs (a text of its own); every other page says its line in one text.
    await waitFor(() => expect([...screen.queryAllByText(text), ...screen.queryAllByRole('header', { name: text })].length).toBeGreaterThan(0));
    const controls = () => screen.queryAllByRole('button', { name: 'Go back' });
    expect(controls()).toHaveLength(exits);
    for (let i = 0; i < exits; i++) {
      jest.mocked(router.back).mockClear();
      jest.mocked(router.replace).mockClear();
      await fireEvent.press(controls()[i]!);
      expectLeft(warm);
    }
  });

  it('its reminder names the start; one that has rung makes room for a new one', async () => {
    const { getEventReminders, createEventReminder } = jest.requireMock('../../../src/services/events');
    const { scheduleLocalNotificationAt } = jest.requireMock('../../../src/lib/safeNotifications');
    getEventReminders.mockResolvedValueOnce({ ok: true, data: { reminders: [{ id: 'old', remindAt: '2020-01-01T00:00:00Z', sent: false }] } });
    createEventReminder.mockResolvedValue({ ok: true, data: { id: 'new', remindAt: '2099-01-01T17:00:00Z', sent: false } });
    scheduleLocalNotificationAt.mockResolvedValue('alert');
    const choose = jest.spyOn(ActionSheetIOS, 'showActionSheetWithOptions').mockImplementation((_options, done) => done(1));
    mockGetEvent.mockImplementation(async () => loaded({ locationName: 'Sky Bar', timezone: 'Asia/Tokyo' }));
    await render(<EventDetailScreen />);
    await fireEvent.press(await screen.findByText('Reminders'));
    expect(choose).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(scheduleLocalNotificationAt).toHaveBeenCalledTimes(1));
    const [at, { title, body }] = scheduleLocalNotificationAt.mock.calls[0];
    expect([at.toISOString(), title]).toEqual(['2099-01-01T17:00:00.000Z', 'Harbour walk']);
    expect(body).toMatch(/^Starts Fri, Jan 2 · 3:00\sAM.* · Sky Bar$/);
    expect(await screen.findByText('Reminder set')).toBeTruthy();
    choose.mockRestore();
  });

  it('signed out, it asks to sign in instead of offering a retry that cannot help, and comes back to the shared link', async () => {
    mockSession = { userId: null, loading: false };
    mockParams = { id: 'event-x', share: 'token-123' };
    mockGetEvent.mockImplementation(async () => ({ ok: false, message: 'Not authenticated' }));
    await render(<EventDetailScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Sign in' }));
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(jest.mocked(router.replace).mock.calls).toEqual([['/(auth)/sign-in']]);
    expect(getPostAuthRedirect()).toBe('/event/event-x?share=token-123');
    clearPostAuthRedirect();
  });

  it('after hiding a suggestion', async () => {
    mockParams = { id: 'event-x', menuResponse: 'menu-a' };
    mockGetEvent.mockImplementation(async () => loaded());
    await render(<EventDetailScreen />);
    await fireEvent.press(await screen.findByText('Hide from my suggestions'));
    await waitFor(() => expectLeft(warm));
  });
});
