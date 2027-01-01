/**
 * Event Detail (app/event/[id].tsx) — state badge regression test.
 *
 * Confirms that the screen shows "Happening now" for an in-progress event
 * (startsAt in the past, endsAt in the future) and "Completed" once endsAt
 * has also passed — driven by effectiveEventState rather than raw event.state.
 *
 * Strategy:
 *   1. Use the REAL effectiveEventState so the badge reflects computed state.
 *   2. Stub getAttendeeActionSet (irrelevant to badge rendering).
 *   3. Configure getEvent per test via mockResolvedValueOnce (captured inside
 *      the factory to avoid jest.mock hoisting / TDZ issues).
 *   4. Assert badge text with getByText after the event loads.
 *
 * Run with: pnpm --dir travel-buddy-standalone run test:component
 */

import React from 'react';
import { expectSeparateAction } from '../../../src/__fixtures__/accessibilityGroup.ts';
import { render, act, waitFor, fireEvent } from '@testing-library/react-native';

// ── Safe-area ─────────────────────────────────────────────────────────────────
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

// ── expo-router ───────────────────────────────────────────────────────────────
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn() },
  useLocalSearchParams: () => ({ id: 'event-badge-test' }),
  useFocusEffect: (cb: () => (() => void) | void) => {
    const React = require('react');
    React.useEffect(() => {
      const cleanup = cb();
      return typeof cleanup === 'function' ? cleanup : undefined;
    }, []);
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
  useSession: () => ({ userId: 'u1' }),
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
const mockRsvp = jest.fn();
const mockLeave = jest.fn();
jest.mock('../../../src/hooks/useEventRsvp', () => ({
  useEventRsvp: () => ({
    busy: false,
    handleRsvp:          mockRsvp,
    handleLeave:         mockLeave,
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
    getEventPosts:          jest.fn().mockResolvedValue({ ok: true, data: { posts: [] } }),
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

import { Alert, Platform } from 'react-native';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import EventDetailScreen from '../[id].tsx';

// ── Minimal event fixture ─────────────────────────────────────────────────────

function makeEventPayload(startsAt: string, endsAt: string) {
  return {
    ok: true,
    data: {
      id: 'event-badge-test',
      title: 'Badge Test Event',
      // Raw DB state is 'open'; effectiveEventState overrides it based on dates.
      state: 'open',
      category: 'activities',
      startsAt,
      endsAt,
      locationName: null,
      locationLat: null,
      locationLng: null,
      city: null,
      coverUrl: null,
      coverMediaType: null,
      myRsvp: null,
      myRole: null,
      myWaitlistPosition: null,
      myWaitlistOfferExpiresAt: null,
      counts: { going: 0 },
      goingCount: 0,
      waitlistCount: 0,
      goingAttendees: [],
      maxAttendees: null,
      host: null,
      description: null,
      waitlistEnabled: false,
      isHost: false,
      isSaved: false,
      myJoinRequestStatus: null,
    },
  };
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('Event Detail screen — state badge', () => {
  it('shows "Happening now" for an in-progress event (startsAt past, endsAt future)', async () => {
    // startsAt well in the past, endsAt well in the future → effectiveEventState → 'started'
    mockGetEvent.mockResolvedValueOnce(
      makeEventPayload('2020-01-01T00:00:00Z', '2099-01-01T00:00:00Z'),
    );

    const { getByText } = await render(<EventDetailScreen />);
    await act(async () => {});

    await waitFor(() => {
      expect(getByText('Happening now')).toBeTruthy();
    }, { timeout: 3000 });
  });

  it('shows "Completed" once endsAt has passed', async () => {
    // Both startsAt and endsAt well in the past → effectiveEventState → 'completed'
    mockGetEvent.mockResolvedValueOnce(
      makeEventPayload('2020-01-01T00:00:00Z', '2020-01-02T00:00:00Z'),
    );

    const { getByText } = await render(<EventDetailScreen />);
    await act(async () => {});

    await waitFor(() => {
      expect(getByText('Completed')).toBeTruthy();
    }, { timeout: 3000 });
  });
});

it.each([['external', 'Ticketed event', 'Free event'], ['free', 'Free event', 'Ticketed event'], [null, 'Free event', 'Ticketed event']])('a guest without the ticket link reads what the event is: %s', async (priceType, said, never) => {
  // The server sends `priceUrl: null` to everybody who is not coming yet.
  const payload = makeEventPayload('2098-01-01T00:00:00Z', '2099-01-01T00:00:00Z');
  mockGetEvent.mockResolvedValueOnce({ ...payload, data: { ...payload.data, priceType, priceUrl: null } });
  const view = await render(<EventDetailScreen />);
  expect(await view.findByText(said)).toBeTruthy();
  expect(view.queryByText(never)).toBeNull();
  expect(!!view.queryByText('External ticketing required')).toBe(priceType === 'external');
});

it('separates current RSVP, available replies, dismissal and removal', async () => {
  const payload = makeEventPayload('2098-01-01T00:00:00Z', '2099-01-01T00:00:00Z');
  mockGetEvent.mockResolvedValueOnce({ ...payload, data: { ...payload.data, myRsvp: 'going', rsvpOptions: ['going','maybe'] } });
  const view = await render(<EventDetailScreen />);
  const button = (name: string) => view.getByRole('button', { name });
  const opener = 'Change RSVP, Going';
  await fireEvent.press(await view.findByRole('button', { name: opener }));
  for (const name of ['Going', 'Maybe', 'Remove RSVP', 'Close RSVP menu']) expectSeparateAction(button(name));
  expect(button('Going').props.accessibilityState.selected).toBe(true);
  expect(button('Maybe').props.accessibilityState.selected).toBe(false);
  expect(view.queryByRole('button', { name: 'Interested' })).toBeNull();
  await fireEvent.press(button('Close RSVP menu'));
  expect(mockRsvp).not.toHaveBeenCalled();
  expect(mockLeave).not.toHaveBeenCalled();
  expect(button(opener).props.accessibilityState.expanded).toBe(false);
  await fireEvent.press(button(opener));
  await fireEvent.press(button('Maybe'));
  expect(mockRsvp).toHaveBeenCalledWith('maybe');
  expect(mockRsvp).toHaveBeenCalledTimes(1);
  await fireEvent.press(button(opener));
  await fireEvent.press(button('Remove RSVP'));
  expect(mockLeave).toHaveBeenCalledTimes(1);
});

describe('a question still on the screen after somebody else has signed in', () => {
  const events = jest.requireMock('../../../src/services/events');
  let alert: jest.SpyInstance;
  const { OS } = Platform;
  beforeEach(() => {
    Platform.OS = 'android'; setDiscoveryViewerFromSession('u1');
    for (const send of [events.createEventReminder, events.deleteEventReminder, events.unsaveEvent]) send.mockReset().mockResolvedValue({ ok: true, data: { id: 'r1', remindAt: '2098-01-01T00:00:00Z' } });
    alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  });
  afterEach(() => { Platform.OS = OS; alert.mockRestore(); setDiscoveryViewerFromSession(null); });

  it.each([
    ['the times of a reminder', 'Reminders', '1 day before', 'createEventReminder', []],
    ['removing a reminder', /^Reminder/, 'Remove reminder', 'deleteEventReminder', [{ id: 'r1', sent: false, remindAt: '2098-01-01T00:00:00Z' }]],
    ['the menu', 'Event options', 'Remove from saved', 'unsaveEvent', []],
  ] as const)('%s: only the account that was asked can answer', async (_what, opener, choice, send, reminders) => {
    for (const answers of ['somebody else', 'u1']) {
      const payload = makeEventPayload('2098-01-02T00:00:00Z', '2099-01-01T00:00:00Z');
      mockGetEvent.mockResolvedValue({ ...payload, data: { ...payload.data, isSaved: true } });
      events.getEventReminders.mockResolvedValue({ ok: true, data: { reminders } });
      alert.mockClear(); setDiscoveryViewerFromSession('u1');
      const view = await render(<EventDetailScreen />);
      await act(async () => {});
      await fireEvent.press(opener === 'Event options' ? await view.findByRole('button', { name: opener }) : await view.findByText(opener));
      const buttons = alert.mock.calls[0]![2] as Array<{ text: string; onPress?: () => unknown }>;
      setDiscoveryViewerFromSession(answers);
      await act(async () => { await buttons.find((button) => button.text === choice)!.onPress!(); });
      expect(events[send]).toHaveBeenCalledTimes(answers === 'u1' ? 1 : 0);
      await view.unmount();
    }
  });
});

describe('the alert of a reminder', () => {
  const events = jest.requireMock('../../../src/services/events');
  const phone = jest.requireMock('../../../src/lib/safeNotifications');
  let alert: jest.SpyInstance;
  const { OS } = Platform;
  const reminder = { id: 'r1', sent: false, remindAt: '2098-01-01T00:00:00Z' };
  beforeEach(() => {
    Platform.OS = 'android'; setDiscoveryViewerFromSession('u1');
    mockGetEvent.mockResolvedValue(makeEventPayload('2098-01-02T00:00:00Z', '2099-01-01T00:00:00Z'));
    events.createEventReminder.mockReset().mockResolvedValue({ ok: true, data: reminder });
    events.deleteEventReminder.mockReset().mockResolvedValue({ ok: true, data: reminder });
    phone.scheduleLocalNotificationAt.mockReset().mockResolvedValue('alert-7');
    phone.cancelScheduledNotification.mockReset().mockResolvedValue(undefined);
    alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  });
  afterEach(() => { Platform.OS = OS; alert.mockRestore(); setDiscoveryViewerFromSession(null); });
  const show = async (reminders: unknown[]) => {
    events.getEventReminders.mockResolvedValue({ ok: true, data: { reminders } });
    const view = await render(<EventDetailScreen />);
    await act(async () => {});
    return view;
  };
  const choose = async (text: string) => {
    const buttons = alert.mock.calls.at(-1)![2] as Array<{ text: string; onPress?: () => unknown }>;
    await act(async () => { await buttons.find((button) => button.text === text)!.onPress!(); });
  };

  it('no longer rings after the reminder is removed, also when the page was left in between', async () => {
    const first = await show([]);
    await fireEvent.press(await first.findByText('Reminders'));
    await choose('1 day before');
    expect(phone.scheduleLocalNotificationAt).toHaveBeenCalledTimes(1);
    await first.unmount();

    const again = await show([reminder]);
    await fireEvent.press(await again.findByText('Reminder set'));
    expect(alert.mock.calls.at(-1)![1]).toMatch(/^We'll remind you at /);
    await choose('Remove reminder');
    expect(phone.cancelScheduledNotification).toHaveBeenCalledWith('alert-7');
    await again.unmount();
  });

  it('is not promised by a phone that does not allow it', async () => {
    phone.scheduleLocalNotificationAt.mockResolvedValue(null);
    const view = await show([]);
    await fireEvent.press(await view.findByText('Reminders'));
    await choose('1 day before');
    expect(alert.mock.calls.at(-1)!.slice(0, 2)).toEqual(['Saved, but it will not ring', expect.stringMatching(/Allow notifications/)]);
    await fireEvent.press(await view.findByText('Reminder set'));
    expect(alert.mock.calls.at(-1)![1]).not.toMatch(/We'll remind you/);
    await view.unmount();
  });
});

describe('an event that is a draft again because it was postponed', () => {
  const open = async (more: Record<string, unknown>) => {
    const payload = makeEventPayload('2098-01-01T00:00:00Z', '2099-01-01T00:00:00Z');
    mockLeave.mockClear();
    mockGetEvent.mockReset().mockResolvedValue({ ...payload, data: { ...payload.data, state: 'draft', rsvpOptions: ['going', 'maybe'], ...more } });
    const view = await render(<EventDetailScreen />);
    await view.findAllByRole('header', { name: 'Badge Test Event' });
    return view;
  };
  const NOTE = 'The host postponed this event. The date below may change.';

  it.each([['going', 'Going'], ['maybe', 'Maybe']])('somebody who answered %s reads that it was postponed, and can only take the answer back', async (myRsvp, said) => {
    const view = await open({ myRsvp });
    expect(view.getByText('Postponed')).toBeTruthy();
    expect(view.getByText(NOTE)).toBeTruthy();
    expect(view.queryByText('Draft')).toBeNull();
    await fireEvent.press(view.getByRole('button', { name: `Change RSVP, ${said}` }));
    for (const name of ['Going', 'Maybe']) expect(view.queryByRole('button', { name })).toBeNull();
    await fireEvent.press(view.getByRole('button', { name: 'Remove RSVP' }));
    expect(mockLeave).toHaveBeenCalledTimes(1);
  });

  it.each([['the host', { isHost: true, myRole: 'host', myRsvp: 'going' }], ['a co-host', { myRole: 'co_host', myRsvp: 'going' }], ['a moderator who is not going', { myRole: 'moderator' }]])('%s still reads that it is a draft', async (_who, more) => {
    const view = await open(more);
    expect(view.getByText('Draft')).toBeTruthy();
    expect(view.queryByText('Postponed')).toBeNull();
    expect(view.queryByText(NOTE)).toBeNull();
  });
});

describe('an event that is under way', () => {
  const roleActions = jest.requireMock('../../../src/lib/eventRoleActions');
  const real = jest.requireActual('../../../src/lib/eventRoleActions');
  let stub: unknown;
  beforeEach(() => { stub = roleActions.getAttendeeActionSet; roleActions.getAttendeeActionSet = real.getAttendeeActionSet; });
  afterEach(() => { roleActions.getAttendeeActionSet = stub; });
  const open = async (more: Record<string, unknown>) => {
    const payload = makeEventPayload('2020-01-01T00:00:00Z', '2099-01-01T00:00:00Z');
    mockGetEvent.mockReset().mockResolvedValue({ ...payload, data: { ...payload.data, rsvpOptions: ['going', 'maybe', 'cant_go'], ...more } });
    const view = await render(<EventDetailScreen />);
    await view.findAllByRole('header', { name: 'Badge Test Event' });
    return view;
  };
  const NOTE = 'This event has already started';

  it('offers no RSVP once it has started, and says why', async () => {
    const view = await open({ state: 'started' });
    expect(view.queryByRole('button', { name: 'RSVP' })).toBeNull();
    expect(view.getByText(NOTE)).toBeTruthy();
  });

  it('still offers it while the server has not started the event', async () => {
    const view = await open({ state: 'open' });
    expect(view.getByRole('button', { name: 'RSVP' })).toBeTruthy();
    expect(view.queryByText(NOTE)).toBeNull();
  });

  it('whoever answered can still say that they can\'t come, and nothing else', async () => {
    const view = await open({ state: 'started', myRsvp: 'going' });
    await fireEvent.press(view.getByRole('button', { name: 'Change RSVP, Going' }));
    for (const name of ['Going', "Can't go", 'Remove RSVP']) expect(view.getByRole('button', { name })).toBeTruthy();
    expect(view.queryByRole('button', { name: 'Maybe' })).toBeNull();
  });
});
