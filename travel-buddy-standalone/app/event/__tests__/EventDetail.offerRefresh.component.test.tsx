/**
 * Event detail — a guest opens a withdrawn Events offer.
 *
 * A host lowers capacity while a waitlist offer is on the guest's screen, or the
 * guest opens an old invitation. Migration 4359 withdraws the surplus live
 * offers from the back of the queue (Going untouched, earlier live offers kept;
 * the withdrawn guest stays queued with no expiry, and a later raise alone does
 * not restore the offer).
 *
 * MOUNTED, NOT MODELLED: the real screen (app/event/[id].tsx), the real
 * useEventRsvp hook, the real getWaitlistUiState helper and the real events
 * service (getEvent → apiCall, acceptWaitlistOffer → submitAdmission →
 * fetchOwnedApi, leaveWaitlist) run against the real owner observer and the
 * real rank-outcome emitter. Only these are replaced:
 *   - the HTTP transport (global fetch) by a synthetic Events server that
 *     applies the route's accept order and 4359's cut rule (below);
 *   - the Supabase SDK auth transport (session + auth listeners);
 *   - navigation (params, focus/blur) and heavy, unrelated child components.
 * The clock is fixed (jest modern fake timers, `now: T0`).
 *
 * Recorded responses come from the qualification replay, verbatim:
 *   /Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/
 *     event-capacity-cut/combined/A18-cut-first.json   (acceptWaitlist2 → 403)
 *     event-capacity-cut/combined/A19-wait2-first.json (acceptWait → 403)
 *   artifacts/api-server/src/routes/events.ts sendLockedAcceptUnconfirmed (503)
 * A17's frozen expectation is not used or changed here.
 *
 * Run: pnpm --dir travel-buddy-standalone exec jest --runTestsByPath \
 *        app/event/__tests__/EventDetail.offerRefresh.component.test.tsx
 */
import React from 'react';
import { ActionSheetIOS, Alert, AppState, Share } from 'react-native';
import { render, act, fireEvent, screen } from '@testing-library/react-native';

// ── Supabase SDK transport only ────────────────────────────────────────────────
// NOTE: SDK transport only; the real owner observer, token checks and HTTP
// implementation run (same stub as services/__tests__/ownedApiRequest).
jest.mock('../../../src/lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: { listeners, onAuthStateChange: (listener: unknown) => { listeners.add(listener); return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } }; } } } };
});

// ── Navigation: params + a focus controller with react-navigation semantics ──
// The effect runs on focus, its cleanup on blur, and it re-runs when the
// callback identity changes while focused.
const mockNav = {
  params: { id: '' } as Record<string, string>,
  focused: true,
  listeners: new Set<() => void>(),
  set(focused: boolean) { this.focused = focused; for (const l of [...this.listeners]) l(); },
};
jest.mock('expo-router', () => {
  const ReactActual = require('react');
  return {
    ...jest.requireActual('expo-router'),
    router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() },
    useLocalSearchParams: () => mockNav.params,
    useFocusEffect: (effect: () => (() => void) | void) => {
      const focused = ReactActual.useSyncExternalStore(
        (l: () => void) => { mockNav.listeners.add(l); return () => mockNav.listeners.delete(l); },
        () => mockNav.focused,
      );
      ReactActual.useEffect(() => {
        if (!focused) return undefined;
        const cleanup = effect();
        return typeof cleanup === 'function' ? cleanup : undefined;
      }, [effect, focused]);
    },
  };
});

// ── Unrelated environment — stubs ──────────────────────────────────────────────
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useNavBarCollapse', () => ({
  useNavBarScrollHandler: () => () => {},
  NavBarFiller: () => null,
  NAV_BAR_FILLER_HEIGHT: 96,
}));
const mockSession = { userId: '' };
// NOTE: intentional stub — the signed-in id the screen shows; the owner
// observer (real) carries the authority.
jest.mock('../../../src/context/SessionContext', () => ({
  useSession: () => ({ userId: mockSession.userId }),
}));
// NOTE: intentional stub — needs a LiveKit provider; irrelevant here.
jest.mock('../../../src/components/events/EventVoiceRoomCard.tsx', () => ({
  EventVoiceRoomCard: () => null,
}));
// NOTE: intentional stub — RAB stays off; not under test here.
jest.mock('../../../src/hooks/useRentABuddyFlag', () => ({
  useRentABuddyFlag: () => ({ enabled: false }),
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useScreenTiming', () => ({
  useScreenTiming: () => ({ markFirstContent: jest.fn(), epoch: 0 }),
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useBottomInset', () => ({
  useStickyBarInset: () => ({ inset: 0, onBarLayout: jest.fn() }),
}));
// NOTE: intentional stub — realtime AI cover; irrelevant here.
jest.mock('../../../src/hooks/useVisualStatusChannel.ts', () => ({
  useVisualStatusChannel: () => {},
}));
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
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/lib/maps', () => ({
  openMapsNavigation: jest.fn(),
}));
// NOTE: intentional stub — no local notification is scheduled by these flows.
jest.mock('../../../src/lib/safeNotifications', () => ({
  scheduleLocalNotificationAt:  jest.fn().mockResolvedValue(null),
  cancelScheduledNotification:  jest.fn().mockResolvedValue(undefined),
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/lib/visuals/resolveHeaderImage', () => ({
  resolveHeaderImage: jest.fn().mockReturnValue(null),
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/lib/visuals/fallbackAssets', () => ({
  fallbackUriFor: jest.fn().mockReturnValue(null),
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/visuals/AiRepresentationLabel.tsx', () => ({
  AiRepresentationLabel: () => null,
}));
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
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/events/EventCheckInCard.tsx',      () => ({ EventCheckInCard: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/events/EventCommunitySection.tsx', () => ({ EventCommunitySection: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/events/EventMemoryCard.tsx',       () => ({ EventMemoryCard: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/events/SharedEventLinkPreview.tsx', () => ({ SharedEventLinkPreview: () => null }));

import EventDetailScreen from '../[id].tsx';
import { canonicalUrl } from '../../../src/constants/canonicalUrl.ts';
import { speaking } from '../../../src/i18n/testing/speaking.ts'; import { tr } from '../../../src/i18n/index.ts';
import { cancelScheduledNotification, scheduleLocalNotificationAt } from '../../../src/lib/safeNotifications.ts';
import { _setTestSupabase, _resetTestSupabase } from '../../../src/services/apiToken.ts';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import {
  seedObservedOwnerSession, disposeObservedOwnerSession, observedOwnerAccessToken,
  emitObservedAuthEvent, observedOwnerSession,
} from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';

// ── Fixed clock and people ─────────────────────────────────────────────────────
const T0 = Date.parse('2026-12-17T12:00:00.000Z');
const EVENT_ID = '7d1c3c2e-5b0a-4f7e-9a51-0c6a1f2e9b10'; const STARTS = new Date(2026, 11, 18, 19); // 7:00 PM on the clock of this computer, wherever it stands
const OTHER_EVENT_ID = '2f8e6a40-1c9d-4b3a-8e77-5d4c3b2a1f09';
const HOST = 'u-host';
const GOING = 'u-going';
const EARLIER = 'u-wait';    // A18 "wait": position 1
const LATER = 'u-wait2';     // A18 "wait2": position 2
const OFFER_EARLIER = T0 + 20 * 60_000;
const OFFER_LATER = T0 + 30 * 60_000;

// Bodies recorded by the replay (see header). Kept byte-for-byte.
const A18_CUT_FIRST_ACCEPT = { status: 403, body: { error: 'forbidden', message: 'No spot offer is pending for you' } };
const A19_WAIT_FIRST_ACCEPT = { status: 403, body: { error: 'forbidden', message: 'This spot was filled before you accepted. You have been returned to the waitlist queue.' } };
const LOCKED_ACCEPT_UNCONFIRMED = { status: 503, body: { error: 'degraded_unavailable', message: 'We could not confirm your place just now. Please refresh the event, then try again.' } };

// ── Synthetic Events server ───────────────────────────────────────────────────
type Row = { user: string; pos: number; offer: number | null };
type Reply = { status: number; body: unknown };
type Mode =
  | { kind: 'hold'; release: Promise<void> }
  | { kind: 'lose' }                       // the server commits, the answer never arrives
  | { kind: 'lose-later'; release: Promise<void> } // commits on release, then the answer is lost
  | { kind: 'reply'; reply: Reply };       // the server does not run the handler (failed read / 5xx)
type Logged = { method: string; path: string; viewer: string | null; at: number };

function viewerOf(init: RequestInit | undefined): string | null {
  const auth = (init?.headers as Record<string, string> | undefined)?.Authorization ?? '';
  const part = auth.replace(/^Bearer /, '').split('.')[1];
  if (!part) return null;
  try { return JSON.parse(atob(part)).sub ?? null; } catch { return null; }
}

class SyntheticEventsServer {
  id = EVENT_ID;
  state = 'waitlist';
  max = 3;
  place: { locationName: string | null; city: string | null } = { locationName: null, city: null };
  going = new Set<string>([GOING]);
  queue: Row[] = [];
  log: Logged[] = [];
  signals: Array<{ viewer: string | null; item: string; outcome: string }> = [];
  private plans: Array<{ method: string; path: RegExp; mode: Mode }> = [];

  /** One Going, two live offers, capacity three: the assignment's start. */
  seed() {
    this.state = 'waitlist'; this.max = 3; this.place = { locationName: null, city: null }; this.going = new Set([GOING]);
    this.queue = [{ user: EARLIER, pos: 1, offer: OFFER_EARLIER }, { user: LATER, pos: 2, offer: OFFER_LATER }];
    this.log = []; this.signals = []; this.plans = [];
  }
  /** 4359: under the event lock, keep the earliest live offers that fit the seats left after Going. */
  cut(newMax: number) {
    const t = Date.now();
    const free = Math.max(newMax - this.going.size, 0);
    const live = this.queue.filter(r => r.offer != null && r.offer > t).sort((a, b) => a.pos - b.pos || a.user.localeCompare(b.user));
    for (const r of live.slice(free)) r.offer = null;
    this.max = newMax;
  }
  /** A raise alone offers nothing: an offer needs the sweeper or a freed seat. */
  raise(newMax: number) { this.max = newMax; }
  reoffer(user: string, deadline: number) { const r = this.queue.find(q => q.user === user)!; r.offer = deadline; }
  close(state: 'cancelled' | 'completed') { this.state = state; }
  /** Another device of `user` accepts (server-side only; nothing on this screen). */
  acceptElsewhere(user: string) { return this.accept(user); }

  detail(viewer: string | null, id: string): Reply {
    if (id !== this.id) return { status: 200, body: { ...this.eventBody(viewer, id), maxAttendees: null, state: 'open', goingCount: 0, waitlistCount: 0, counts: { going: 0, maybe: 0, interested: 0, cant_go: 0 }, myRsvp: null, myWaitlistPosition: null, myWaitlistOfferExpiresAt: null } };
    return { status: 200, body: this.eventBody(viewer, id) };
  }
  private eventBody(viewer: string | null, id: string) {
    const row = this.queue.find(r => r.user === viewer);
    return {
      id, hostId: HOST, hostName: null, hostHandle: null, hostAvatarUrl: null,
      title: id === this.id ? 'Rooftop supper club' : 'Unrelated walk', description: null,
      locationName: this.place.locationName, locationLat: null, locationLng: null,
      startsAt: STARTS.toISOString(), endsAt: null,
      coverUrl: null, coverMediaType: null, coverSource: null,
      maxAttendees: this.max, ageMin: null, ageMax: null, trustScoreMin: null, verifiedOnly: false,
      visibility: 'public', state: this.state, chatEnabled: true, chatThreadId: null, waitlistEnabled: true,
      priceType: null, priceUrl: null, rsvpOptions: ['going', 'maybe', 'interested', 'cant_go'],
      goingCount: this.going.size, waitlistCount: this.queue.length,
      category: null, city: this.place.city, country: null, showExactLocation: false, rsvpClosed: false, tags: [],
      isHost: viewer === HOST, createdAt: '2026-12-10T00:00:00.000Z', updatedAt: new Date(Date.now()).toISOString(),
      isSaved: false, host: null,
      counts: { going: this.going.size, maybe: 0, interested: 0, cant_go: 0 },
      myRsvp: viewer && this.going.has(viewer) ? 'going' : null,
      myJoinRequestStatus: null,
      // routes/events.ts GET /events/:id: position and offer_expires_at as stored.
      myWaitlistPosition: row?.pos ?? null,
      myWaitlistOfferExpiresAt: row?.offer != null ? new Date(row.offer).toISOString() : null,
      myRole: null, myAttendanceState: null, goingAttendees: [],
    };
  }
  /** POST /events/:id/waitlist/accept, in the route's order (routes/events.ts). */
  accept(viewer: string | null): Reply {
    const refuse = (message: string, error = 'forbidden', status = 403) => ({ status, body: { error, message } });
    const row = this.queue.find(r => r.user === viewer);
    if (!viewer) return refuse('Not authenticated', 'unauthorized', 401);
    if (!row) return this.going.has(viewer) ? { status: 200, body: { status: 'going', eventId: this.id } } : refuse('Not on waitlist for this event', 'not_found', 404);
    if (row.offer == null) return refuse('No spot offer is pending for you');
    if (row.offer <= Date.now()) { this.queue = this.queue.filter(r => r !== row); return refuse('Your spot offer has expired'); }
    if (!['open', 'full', 'waitlist'].includes(this.state)) return refuse('This event is no longer accepting attendees');
    if (this.going.size >= this.max) { row.offer = null; return refuse('This spot was filled before you accepted. You have been returned to the waitlist queue.'); }
    this.going.add(viewer); this.queue = this.queue.filter(r => r !== row);
    return { status: 200, body: { status: 'going', eventId: this.id } };
  }
  leave(viewer: string | null): Reply {
    this.queue = this.queue.filter(r => r.user !== viewer);
    return { status: 200, body: { ok: true } };
  }
  leaveEvent(viewer: string | null): Reply {
    if (!viewer || !this.going.delete(viewer)) return { status: 404, body: { error: 'not_found', message: 'No RSVP found' } };
    return { status: 200, body: { ok: true } };
  }

  /** Plan the next matching request. */
  plan(method: string, path: RegExp, mode: Mode) { this.plans.push({ method, path, mode }); }
  hold(method: string, path: RegExp, kind: 'hold' | 'lose-later' = 'hold') {
    let release!: () => void;
    const released = new Promise<void>(done => { release = done; });
    this.plan(method, path, { kind, release: released });
    return { release: () => release() };
  }
  count(method: string, path: RegExp, viewer?: string) {
    return this.log.filter(l => l.method === method && path.test(l.path) && (viewer === undefined || l.viewer === viewer)).length;
  }

  fetch = async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'https://api.test');
    const method = (init?.method ?? 'GET').toUpperCase();
    const path = url.pathname;
    const viewer = viewerOf(init);
    this.log.push({ method, path, viewer, at: Date.now() });
    const planIdx = this.plans.findIndex(p => p.method === method && p.path.test(path));
    const mode = planIdx >= 0 ? this.plans.splice(planIdx, 1)[0].mode : null;
    const run = (): Reply => {
      const m = path.match(/^\/api\/events\/([^/]+)(\/.*)?$/);
      if (method === 'POST' && path === '/api/rank-events/outcome') {
        const body = JSON.parse(String(init?.body ?? '{}'));
        this.signals.push({ viewer, item: body.item_id, outcome: body.outcome });
        return { status: 200, body: { ok: true } };
      }
      if (m && m[1] === this.id && method === 'POST' && m[2] === '/share-link') {
        return init?.body === '{}' ? { status: 201, body: { token: 'guest token' } }
          : { status: 400, body: { error: 'invalid_payload' } };
      }
      if (m && method === 'GET' && !m[2]) return this.detail(viewer, m[1]);
      if (m && m[1] === this.id && method === 'POST' && m[2] === '/waitlist/accept') return this.accept(viewer);
      if (m && m[1] === this.id && viewer && method === 'POST' && m[2] === '/rsvp' && this.state === 'open') {
        const { status } = JSON.parse(String(init?.body));
        if (status === 'going') this.going.add(viewer);
        return { status: 200, body: { eventId: this.id, status } };
      }
      if (m && m[1] === this.id && viewer && method === 'POST' && m[2] === '/waitlist') {
        const position = this.queue.length + 1;
        this.queue.push({ user: viewer, pos: position, offer: null });
        return { status: 201, body: { position } };
      }
      if (m && m[1] === this.id && method === 'DELETE' && m[2] === '/waitlist') return this.leave(viewer);
      if (m && m[1] === this.id && method === 'DELETE' && m[2] === '/rsvp') return this.leaveEvent(viewer);
      if (m && method === 'GET' && m[2] === '/reminders') return { status: 200, body: { reminders: [] } };
      return { status: 404, body: { error: 'not_found', message: 'Not found' } };
    };
    let reply: Reply;
    if (mode?.kind === 'reply') reply = mode.reply;                  // the handler never ran
    else if (mode?.kind === 'lose-later') { await mode.release; run(); throw new TypeError('Network request failed'); }
    else {
      reply = run();                                                  // answered (and committed) at receipt
      if (mode?.kind === 'hold') await mode.release;
      if (mode?.kind === 'lose') throw new TypeError('Network request failed');
    }
    const snapshot = JSON.parse(JSON.stringify(reply.body));
    return {
      ok: reply.status >= 200 && reply.status < 300, status: reply.status, redirected: false, url: '',
      headers: { get: () => null }, json: async () => snapshot,
    } as unknown as Response;
  };
}

const server = new SyntheticEventsServer();
const DETAIL = /^\/api\/events\/[^/]+$/;
const ACCEPT = /\/waitlist\/accept$/;
const LEAVE = /\/waitlist$/;
const LEAVE_EVENT = /\/rsvp$/;

// ── Session helpers (real observer, SDK transport only) ──────────────────────
function sdkFor(user: string) {
  const token = observedOwnerAccessToken(user, `s-${user}`);
  _setTestSupabase({ auth: { getSession: async () => ({ data: { session: { access_token: token, expires_at: Math.floor(Date.now() / 1000) + 3600 } } }) } } as any);
}
function signIn(user: string) {
  mockSession.userId = user;
  setDiscoveryViewerFromSession(user);
  seedObservedOwnerSession(user, `s-${user}`);
  sdkFor(user);
}
function switchAccount(user: string) {
  sdkFor(user);
  mockSession.userId = user;
  emitObservedAuthEvent('SIGNED_IN', observedOwnerSession(user, `s-${user}`));
  setDiscoveryViewerFromSession(user);
}

async function settle(rounds = 8) {
  for (let i = 0; i < rounds; i++) await act(async () => { await jest.advanceTimersByTimeAsync(0); });
}
async function mountAs(user: string, id = EVENT_ID) {
  signIn(user);
  mockNav.params = { id };
  mockNav.focused = true;
  const view = await render(<EventDetailScreen />);
  await settle();
  return view;
}
async function blur() { await act(async () => { mockNav.set(false); }); await settle(); }
async function focus() { await act(async () => { mockNav.set(true); }); await settle(); }
/** Finish the synchronous press in act. Keep the request separate so that
 * switching account, navigating or releasing the deferred response can run
 * in their own scopes without waiting on a promise that they must resolve. */
async function pressHeld(el: unknown): Promise<{ done: Promise<unknown> }> {
  for (let f = (el as { unstable_fiber?: any }).unstable_fiber; f; f = f.return) {
    const onPress = f.memoizedProps?.onPress;
    if (typeof onPress !== 'function') continue;
    let done!: Promise<unknown>;
    await act(async () => {
      done = Promise.resolve(onPress());
      await jest.advanceTimersByTimeAsync(0);
    });
    return { done };
  }
  throw new Error('pressHeld: no onPress on this control');
}
async function release(gate: { release(): void }) {
  await act(async () => { gate.release(); await jest.advanceTimersByTimeAsync(0); });
  await settle();
}
/** Move the fixed clock without firing timers (a guest away from the screen). */
function clockTo(ms: number) { jest.setSystemTime(ms); }

const acceptBtn = () => screen.queryByText('Accept spot offer');
const goingRow = () => screen.queryByLabelText('Change RSVP, Going');
const expiryText = () => screen.queryByText(/Offer expires/);
const queueText = (n: number) => screen.queryByText(new RegExp(`Waitlisted — #${n} in queue`));
const alerts = () => (Alert.alert as jest.Mock).mock.calls.map(c => ({ title: c[0], message: c[1], buttons: c[2] }));
const joinSignals = () => server.signals.filter(s => s.outcome === 'join');
const CAPACITY_WORDS = /capacity|reduc|host (lowered|cut|changed)|seats? (were )?removed/i;

const realFetch = globalThis.fetch;
const realBase = process.env.EXPO_PUBLIC_API_BASE_URL;
beforeEach(() => {
  jest.useFakeTimers({ now: T0, doNotFake: ['queueMicrotask', 'nextTick', 'setImmediate'] });
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  server.seed();
  globalThis.fetch = server.fetch as unknown as typeof fetch;
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(async () => {
  await settle(2);
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  _resetTestSupabase();
  globalThis.fetch = realFetch;
  if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('Event detail sharing', () => {
  const post = /\/share-link$/;
  it('uses a plain guest URL only on the expected refusal and never on a missing receipt', async () => {
    const open = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' });
    await mountAs(LATER);
    for (const [status, body] of [[403, { error: 'forbidden' }], [401, {}], [201, {}], [503, {}]] as const) {
      server.plan('POST', post, { kind: 'reply', reply: { status, body } });
      await fireEvent.press(screen.getByLabelText('Share this event'));
      expect(open).toHaveBeenCalledTimes(1);
    }
    expect(open.mock.calls[0][0].url).toMatch(new RegExp('/event/' + EVENT_ID + '$'));
    expect(alerts().filter(alert => alert.title === 'Could not share')).toHaveLength(3);
  });

  it.each(['same viewer', 'blur', 'account switch'])('presents one current invitation after %s', async change => {
    const open = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' });
    try {
      await mountAs(LATER);
      const gate = server.hold('POST', post);
      const press = await pressHeld(screen.getByLabelText('Share this event'));
      await settle();
      await pressHeld(screen.getByLabelText('Share this event'));
      expect(server.count('POST', post, LATER)).toBe(1);
      expect(open).not.toHaveBeenCalled();
      if (change === 'blur') await blur();
      if (change === 'account switch') await act(async () => { switchAccount(EARLIER); });
      await release(gate);
      await press.done;
      if (change === 'same viewer') {
        expect(open).toHaveBeenCalledTimes(1);
        expect(open.mock.calls[0][0].url).toContain('/event/' + EVENT_ID + '?share=guest%20token');
      } else expect(open).not.toHaveBeenCalled();
    } finally { open.mockRestore(); }
  });
});

describe('Texts of the event page that leave the app', () => {
  it.each([
    ['en', 'Check out this event on Portava: Rooftop supper club'],
    ['vi', 'Xem sự kiện này trên Portava nhé: Rooftop supper club'],
    ['ar', 'إليك هذه الفعالية على Portava: Rooftop supper club'], // without the invisible marks that hold a value on our own screens
  ] as const)('the invitation is in the language of the person who sends it (%s)', async (locale, text) => {
    const open = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' });
    await mountAs(LATER);
    await speaking(locale, async () => { await fireEvent.press(screen.getByLabelText('Share this event')); await settle(); });
    const url = canonicalUrl(`/event/${EVENT_ID}?share=guest%20token`);
    expect(open.mock.calls).toEqual([[{ title: 'Rooftop supper club', message: text, url }]]); // an iPhone sends the link beside the text (shareLink.ts)
  });

  it.each([
    ['en', 'Harbour', 'Fri, Dec 18 · 7:00 PM'], ['en', null, 'Fri, Dec 18 · 7:00 PM'],
    ['vi', 'Harbour', 'Thứ 6, 18 thg 12 · 19:00'], ['vi', null, 'Thứ 6, 18 thg 12 · 19:00'],
    ['ar', 'Harbour', '\u200F\u2068الجمعة، 18 ديسمبر\u2069 · \u20687:00 م\u2069'], ['ar', null, '\u200F\u2068الجمعة، 18 ديسمبر\u2069 · \u20687:00 م\u2069'],
  ] as const)('the reminder on the phone names the start, in the language of the app (%s, place: %s)', async (locale, locationName, when) => {
    if (locationName) server.place = { locationName, city: 'Da Nang' };
    const hourBefore = new Date(STARTS.getTime() - 3_600_000);
    server.plan('POST', /\/reminders$/, { kind: 'reply', reply: { status: 201, body: { id: 'r1', remind_at: hourBefore.toISOString() } } });
    jest.spyOn(ActionSheetIOS, 'showActionSheetWithOptions').mockImplementation((_options, choose) => choose(1)); // one hour before
    const schedule = jest.mocked(scheduleLocalNotificationAt).mockClear();
    await mountAs(LATER);
    await speaking(locale, async () => { await fireEvent.press(screen.getByText('Reminders')); await settle(); });
    const body = await speaking(locale, async () => (locationName ? tr('system.eventStartsWhenAt', { when, place: 'Harbour, Da Nang' }) : tr('system.eventStartsWhen', { when })));
    if (locale === 'en') expect(body).toBe(locationName ? 'Starts Fri, Dec 18 · 7:00 PM — Harbour, Da Nang' : 'Starts Fri, Dec 18 · 7:00 PM');
    expect(schedule).toHaveBeenCalledWith(hourBefore, expect.objectContaining({ title: 'Rooftop supper club', body }));
  });
});

// ═══ 1 · One Going, two offers, a cut from three to two (A18) ═════════════════
describe('1 · the later guest after a cut from three to two', () => {
  it('1a · the model reproduces the recorded A18 cut-first refusal byte for byte', () => {
    server.cut(2);
    expect(server.queue).toEqual([{ user: EARLIER, pos: 1, offer: OFFER_EARLIER }, { user: LATER, pos: 2, offer: null }]);
    expect(server.accept(LATER)).toEqual(A18_CUT_FIRST_ACCEPT);
  });

  it('1b · opening the saved invitation after the cut shows #2 in queue, no expiry, no Accept', async () => {
    server.cut(2);
    await mountAs(LATER);
    expect(queueText(2)).toBeTruthy();
    expect(expiryText()).toBeNull();
    expect(acceptBtn()).toBeNull();
    expect(screen.getByText('Leave waitlist')).toBeTruthy();
    expect(server.count('POST', ACCEPT)).toBe(0);
  });

  it('1c · refocus inside 60 s after the cut rereads the event and removes the withdrawn offer', async () => {
    await mountAs(LATER);
    expect(acceptBtn()).toBeTruthy();
    expect(expiryText()).toBeTruthy();
    await blur();
    server.cut(2);
    clockTo(T0 + 1_000);                              // immediate: well inside the 60 s focus cache
    await focus();
    expect(server.count('GET', DETAIL, LATER)).toBe(2);
    expect(queueText(2)).toBeTruthy();
    expect(expiryText()).toBeNull();
    expect(acceptBtn()).toBeNull();
    expect(screen.getByText('Leave waitlist')).toBeTruthy();
  });

  it('1d · the open screen that receives the A18 refusal after Accept refreshes to the queue', async () => {
    await mountAs(LATER);
    server.cut(2);                                   // cut first, the screen still shows the offer
    await fireEvent.press(acceptBtn()!);
    await settle();
    expect(server.count('POST', ACCEPT)).toBe(1);
    // The recorded message is shown as the server sent it; nothing calls it a capacity change.
    const shown = alerts();
    expect(shown).toHaveLength(1);
    expect(shown[0].message).toBe(A18_CUT_FIRST_ACCEPT.body.message);
    expect(`${shown[0].title} ${shown[0].message}`).not.toMatch(CAPACITY_WORDS);
    // An authoritative read followed and replaced the stale offer.
    expect(server.count('GET', DETAIL, LATER)).toBe(2);
    expect(queueText(2)).toBeTruthy();
    expect(expiryText()).toBeNull();
    expect(acceptBtn()).toBeNull();
    expect(screen.getByText('Leave waitlist')).toBeTruthy();
    expect(joinSignals()).toHaveLength(0);
    expect(server.queue.find(r => r.user === LATER)).toEqual({ user: LATER, pos: 2, offer: null });
  });
});

// ═══ 2 · Orders, deadlines, closure, re-offer, raise; A19 kept apart ════════════
describe('2 · orders and deadlines', () => {
  it('2a · accept first: the earlier guest is seated, then the cut keeps the seat', async () => {
    await mountAs(EARLIER);
    await fireEvent.press(acceptBtn()!);
    await settle();
    expect(alerts().map(a => a.title)).toEqual(["You're in!"]);
    expect(joinSignals()).toEqual([{ viewer: EARLIER, item: EVENT_ID, outcome: 'join' }]);
    server.cut(2);
    expect([...server.going]).toEqual([GOING, EARLIER]);
    expect(server.queue).toEqual([{ user: LATER, pos: 2, offer: null }]);
    await blur(); clockTo(T0 + 61_000); await focus();
    expect(goingRow()).toBeTruthy();
    expect(acceptBtn()).toBeNull();
    expect(screen.queryByText(/Waitlisted/)).toBeNull();
    expect(joinSignals()).toHaveLength(1);
  });

  it('2b · cut first: the earlier guest keeps the live offer and its deadline, and can accept', async () => {
    await mountAs(EARLIER);
    server.cut(2);
    await blur(); clockTo(T0 + 5_000); await focus();
    expect(queueText(1)).toBeTruthy();
    expect(expiryText()).toBeTruthy();
    await fireEvent.press(acceptBtn()!);
    await settle();
    expect(alerts().map(a => a.title)).toEqual(["You're in!"]);
    expect([...server.going]).toEqual([GOING, EARLIER]);
    expect(joinSignals()).toHaveLength(1);
  });

  it('2c · immediately before the deadline the offer is actionable and the server seats it', async () => {
    clockTo(OFFER_LATER - 1_000);
    await mountAs(LATER);
    expect(acceptBtn()).toBeTruthy();
    clockTo(OFFER_LATER - 1);
    await fireEvent.press(acceptBtn()!);
    await settle();
    expect(alerts().map(a => a.title)).toEqual(["You're in!"]);
    expect(server.going.has(LATER)).toBe(true);
  });

  it('2d · at the deadline, on the open screen, Accept and the expiry text go away', async () => {
    clockTo(OFFER_LATER - 1_000);
    await mountAs(LATER);
    expect(acceptBtn()).toBeTruthy();
    await act(async () => { await jest.advanceTimersByTimeAsync(1_000); });   // exactly at the deadline
    await settle(2);
    expect(Date.now()).toBe(OFFER_LATER);
    expect(acceptBtn()).toBeNull();
    expect(expiryText()).toBeNull();
    expect(screen.getByText('Your spot offer expired')).toBeTruthy();
    expect(server.count('POST', ACCEPT)).toBe(0);
  });

  it('2e · after the deadline the old expiry time is not shown as if it were still coming', async () => {
    clockTo(OFFER_LATER + 60_000);                   // lapsed; the sweeper has not run yet
    await mountAs(LATER);
    expect(acceptBtn()).toBeNull();
    expect(screen.getByText('Your spot offer expired')).toBeTruthy();
    expect(expiryText()).toBeNull();
    expect(queueText(2)).toBeTruthy();
  });

  it('2f · closure: a cancelled event shows no offer, no expiry and no Accept', async () => {
    server.close('cancelled');
    await mountAs(LATER);
    expect(screen.getByText('This event was cancelled')).toBeTruthy();
    expect(acceptBtn()).toBeNull();
    expect(expiryText()).toBeNull();
  });

  it('2g · re-offer with a new deadline: the saved invitation shows the new offer only', async () => {
    server.cut(2);
    const fresh = T0 + 45 * 60_000;
    server.reoffer(LATER, fresh);
    await mountAs(LATER);
    expect(acceptBtn()).toBeTruthy();
    const label = new Date(fresh).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const old = new Date(OFFER_LATER).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    expect(screen.getByText(new RegExp(`Offer expires ${label}`))).toBeTruthy();
    if (old !== label) expect(screen.queryByText(new RegExp(`Offer expires ${old}`))).toBeNull();
    await fireEvent.press(acceptBtn()!);
    await settle();
    expect(server.going.has(LATER)).toBe(true);
  });

  it('2h · a raise without a new offer does not bring Accept back', async () => {
    await mountAs(LATER);
    await blur();
    server.cut(2);
    server.raise(3);
    clockTo(T0 + 5_000);
    await focus();
    expect(queueText(2)).toBeTruthy();
    expect(acceptBtn()).toBeNull();
    expect(expiryText()).toBeNull();
    expect(server.accept(LATER)).toEqual(A18_CUT_FIRST_ACCEPT);
  });

  it('2i · A19 historical surplus stays distinct: the later guest wins, the earlier sees the recorded refusal', async () => {
    // No cut: capacity two with one Going and two live offers already outstanding.
    server.max = 2;
    await mountAs(EARLIER);
    expect(server.acceptElsewhere(LATER)).toEqual({ status: 200, body: { status: 'going', eventId: EVENT_ID } });
    await fireEvent.press(acceptBtn()!);
    await settle();
    const shown = alerts();
    expect(shown).toHaveLength(1);
    expect(shown[0].message).toBe(A19_WAIT_FIRST_ACCEPT.body.message);
    expect(shown[0].message).not.toBe(A18_CUT_FIRST_ACCEPT.body.message);
    expect(`${shown[0].title} ${shown[0].message}`).not.toMatch(CAPACITY_WORDS);
    expect(server.count('GET', DETAIL, EARLIER)).toBe(2);
    expect(queueText(1)).toBeTruthy();
    expect(acceptBtn()).toBeNull();
    expect(expiryText()).toBeNull();
    expect(joinSignals()).toHaveLength(0);
  });
});

// ═══ 3 · Uncertainty, reads and identity ═══════════════════════════════════════
describe('3 · lost answers, failed reads and races', () => {
  it('3a · a lost answer after the server seated the guest: no replay, no false success, a read settles it', async () => {
    await mountAs(EARLIER);
    server.plan('POST', ACCEPT, { kind: 'lose' });
    await fireEvent.press(acceptBtn()!);
    await settle();
    expect(server.going.has(EARLIER)).toBe(true);    // committed
    expect(server.count('POST', ACCEPT)).toBe(1);
    expect(alerts().map(a => a.title)).not.toContain("You're in!");
    expect(joinSignals()).toHaveLength(0);
    expect(server.count('GET', DETAIL, EARLIER)).toBe(2);
    expect(acceptBtn()).toBeNull();
    expect(goingRow()).toBeTruthy();
  });

  it('3b · lost answer, then the read fails: the seat stays unconfirmed until a retried read proves it', async () => {
    await mountAs(EARLIER);
    server.plan('POST', ACCEPT, { kind: 'lose' });
    server.plan('GET', DETAIL, { kind: 'reply', reply: { status: 503, body: { error: 'degraded_unavailable', message: 'Event temporarily unavailable' } } });
    await fireEvent.press(acceptBtn()!);
    await settle();
    expect(server.count('POST', ACCEPT)).toBe(1);
    expect(acceptBtn()).toBeNull();
    expect(screen.queryByText('Leave waitlist')).toBeNull();
    const status = screen.getByRole('alert');
    expect(status).toHaveTextContent(/could not confirm/i);
    const retry = screen.getByRole('button', { name: 'Check again' });
    await fireEvent.press(retry);
    await settle();
    expect(server.count('GET', DETAIL, EARLIER)).toBe(3);
    expect(server.count('POST', ACCEPT)).toBe(1);
    expect(goingRow()).toBeTruthy();
    expect(acceptBtn()).toBeNull();
    expect(joinSignals()).toHaveLength(0);
    expect(alerts().map(a => a.title)).not.toContain("You're in!");
  });

  it('3c · the locked accept answers 503 unconfirmed: nothing is replayed and the read decides', async () => {
    await mountAs(EARLIER);
    server.plan('POST', ACCEPT, { kind: 'reply', reply: LOCKED_ACCEPT_UNCONFIRMED });
    await fireEvent.press(acceptBtn()!);
    await settle();
    expect(server.count('POST', ACCEPT)).toBe(1);
    expect(server.count('GET', DETAIL, EARLIER)).toBe(2);
    // The transaction rolled back: the read shows the offer still standing.
    expect(acceptBtn()).toBeTruthy();
    expect(alerts().map(a => a.title)).not.toContain("You're in!");
    expect(joinSignals()).toHaveLength(0);
  });

  it('3d · a stale refresh that lands after a newer one cannot bring the withdrawn offer back', async () => {
    await mountAs(LATER);
    await blur(); clockTo(T0 + 61_000);
    const stale = server.hold('GET', DETAIL);        // answered from the pre-cut state, delivered late
    await focus();
    server.cut(2);
    await blur(); clockTo(T0 + 122_000); await focus();   // newer read, post-cut
    expect(queueText(2)).toBeTruthy();
    expect(acceptBtn()).toBeNull();
    stale.release();
    await settle();
    expect(acceptBtn()).toBeNull();
    expect(expiryText()).toBeNull();
    expect(queueText(2)).toBeTruthy();
  });

  it('3e · a read started while Accept was in flight cannot overwrite the read after the lost answer', async () => {
    await mountAs(EARLIER);
    const post = server.hold('POST', ACCEPT, 'lose-later');   // seats on release, then the answer is lost
    const pressing = await pressHeld(acceptBtn());
    await settle(2);
    await blur(); clockTo(T0 + 1_000);
    const early = server.hold('GET', DETAIL);                 // answered from the state before the seat
    await focus();
    await release(post);
    await release(early);                                     // the older read lands last
    await pressing.done;
    expect(server.going.has(EARLIER)).toBe(true);
    expect(server.count('POST', ACCEPT)).toBe(1);
    expect(goingRow()).toBeTruthy();
    expect(acceptBtn()).toBeNull();
    expect(alerts().map(a => a.title)).not.toContain("You're in!");
    expect(joinSignals()).toHaveLength(0);
  });

  it('3f · leaving the screen during Accept: the seat is kept, with no alert or read afterwards', async () => {
    const view = await mountAs(LATER);
    const answer = server.hold('POST', ACCEPT);
    const pressing = await pressHeld(acceptBtn());
    await settle(2);
    await act(async () => { view.unmount(); });
    const reads = server.count('GET', DETAIL);
    await release(answer);
    await pressing.done;
    expect(server.going.has(LATER)).toBe(true);
    expect(alerts()).toHaveLength(0);
    expect(server.count('GET', DETAIL)).toBe(reads);
    expect(server.count('POST', ACCEPT)).toBe(1);
    expect(joinSignals()).toEqual([{ viewer: LATER, item: EVENT_ID, outcome: 'join' }]);
  });

  it('3g · an account change during Accept: nothing from the old account reaches the new one', async () => {
    await mountAs(LATER);
    const answer = server.hold('POST', ACCEPT);
    const pressing = await pressHeld(acceptBtn());
    await settle(2);
    await act(async () => { switchAccount(EARLIER); });
    await settle();
    await release(answer);
    await pressing.done;
    expect(alerts()).toHaveLength(0);
    expect(joinSignals()).toHaveLength(0);
    // The remounted screen reads as the new account and shows its own live offer.
    expect(server.log.filter(l => l.method === 'GET' && DETAIL.test(l.path)).map(l => l.viewer)).toEqual([LATER, EARLIER]);
    expect(queueText(1)).toBeTruthy();
  });

  it('3h · an account change while the Leave waitlist dialog is open removes nobody', async () => {
    await mountAs(LATER);
    await fireEvent.press(screen.getByText('Leave waitlist'));
    const dialog = alerts().at(-1)!;
    expect(dialog.title).toBe('Leave waitlist?');
    await act(async () => { switchAccount(EARLIER); });
    await settle();
    dialog.buttons.find((b: { text: string }) => b.text === 'Leave').onPress();
    await settle();
    expect(server.count('DELETE', LEAVE)).toBe(0);
    expect(server.queue.map(r => r.user)).toEqual([EARLIER, LATER]);
    // The old account's dialog says nothing more to the new account.
    expect(alerts().map(x => x.title)).toEqual(['Leave waitlist?']);
  });
});

describe('3 · leaving after promotion', () => {
  it('3i · an account change while the Leave event dialog is open removes nobody\'s seat', async () => {
    server.acceptElsewhere(EARLIER);
    server.acceptElsewhere(LATER);
    await mountAs(EARLIER);
    await fireEvent.press(screen.getByRole('button', { name: 'Change RSVP, Going' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Remove RSVP' }));
    const dialog = alerts().at(-1)!;
    expect(dialog.title).toBe('Leave event?');
    await act(async () => { switchAccount(LATER); });
    await settle();
    dialog.buttons.find((b: { text: string }) => b.text === 'Leave').onPress();
    await settle();
    expect(server.count('DELETE', LEAVE_EVENT)).toBe(0);
    expect([...server.going]).toEqual([GOING, EARLIER, LATER]);
    expect(alerts().map(x => x.title)).toEqual(['Leave event?']);
  });
});

// ═══ 4 · Requests, caching and accessible controls ═════════════════════════════
describe('4 · requests and controls', () => {
  it('4a · an unrelated event keeps the 60 s detail cache across rapid focus changes', async () => {
    await mountAs(LATER, OTHER_EVENT_ID);
    for (let i = 1; i <= 5; i++) { await blur(); clockTo(T0 + i * 1_000); await focus(); }
    expect(server.count('GET', DETAIL)).toBe(1);
    await blur(); clockTo(T0 + 61_000); await focus();
    expect(server.count('GET', DETAIL)).toBe(2);
  });

  it('4b · with a live offer, each return rereads once; rapid returns during a reread add none', async () => {
    await mountAs(LATER);
    const inflight = server.hold('GET', DETAIL);
    for (let i = 1; i <= 5; i++) { await blur(); clockTo(T0 + i * 200); await focus(); }
    expect(server.count('GET', DETAIL)).toBe(2);                  // mount + one reread in flight
    inflight.release();
    await settle();
    expect(server.count('GET', DETAIL)).toBe(2);
    for (let i = 1; i <= 5; i++) { await blur(); clockTo(T0 + 2_000 + i * 200); await focus(); }
    expect(server.count('GET', DETAIL)).toBe(7);                  // one per completed return
    expect(server.count('POST', ACCEPT)).toBe(0);
  });

  it('4c · repeated taps send one Accept; after a refusal the stale action cannot be pressed again', async () => {
    await mountAs(LATER);
    server.cut(2);
    const answer = server.hold('POST', ACCEPT);
    const btn = acceptBtn()!;
    const first = await pressHeld(btn);
    await settle(2);
    await fireEvent.press(btn); await fireEvent.press(btn);   // while the first is in flight
    expect(server.count('POST', ACCEPT)).toBe(1);
    await release(answer);
    await first.done;
    expect(server.count('POST', ACCEPT)).toBe(1);
    expect(acceptBtn()).toBeNull();
    expect(server.count('POST', ACCEPT)).toBe(1);
  });

  it('4d · error, retry and back are accessible after a failed read', async () => {
    server.plan('GET', DETAIL, { kind: 'reply', reply: { status: 503, body: { error: 'degraded_unavailable', message: 'Event temporarily unavailable' } } });
    await mountAs(LATER);
    expect(screen.getByRole('alert')).toHaveTextContent('Event temporarily unavailable');
    expect(screen.getByRole('button', { name: 'Go back' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Retry' }));
    await settle();
    expect(server.count('GET', DETAIL)).toBe(2);
    expect(acceptBtn()).toBeTruthy();
  });

  it('4e · the queue controls are named buttons and Leave removes only this guest', async () => {
    server.cut(2);
    await mountAs(LATER);
    const leave = screen.getByRole('button', { name: 'Leave waitlist' });
    expect(screen.getByRole('button', { name: 'Go back' })).toBeTruthy();
    await fireEvent.press(leave);
    await act(async () => { await alerts().at(-1)!.buttons.find((b: { text: string }) => b.text === 'Leave').onPress(); });
    await settle();
    expect(server.count('DELETE', LEAVE, LATER)).toBe(1);
    expect(server.queue.map(r => r.user)).toEqual([EARLIER]);
    expect(screen.queryByText(/Waitlisted/)).toBeNull();
  });
});

describe('5 · admission evidence across other entry points', () => {
  it('refreshes a waiting guest on a warm return even if their previous offer disappeared', async () => {
    server.cut(2);
    await mountAs(LATER);
    expect(acceptBtn()).toBeNull();
    await blur();
    clockTo(T0 + 2000);
    server.raise(3);
    server.reoffer(LATER, T0 + 50 * 60_000);
    await focus();
    expect(server.count('GET', DETAIL, LATER)).toBe(2);
    expect(acceptBtn()).toBeTruthy();
    expect(expiryText()).toBeTruthy();
  });

  it.each(['draft', 'started'])('keeps a queued guest but hides a stored offer while %s refuses acceptance', async state => {
    server.state = state;
    await mountAs(EARLIER);
    expect(queueText(1)).toBeTruthy();
    expect(acceptBtn()).toBeNull();
    expect(expiryText()).toBeNull();
    expect(server.count('POST', ACCEPT)).toBe(0);
  });

  it('does not send a stale press after a suspended countdown reaches the offer end', async () => {
    await mountAs(LATER);
    const action = acceptBtn()!;
    clockTo(OFFER_LATER);
    await fireEvent.press(action);
    await settle();
    expect(server.count('POST', ACCEPT)).toBe(0);
    expect(server.queue.find(r => r.user === LATER)?.pos).toBe(2);
    expect(acceptBtn()).toBeNull();
    expect(expiryText()).toBeNull();
  });

  it('retires a leave dialog after the reviewed queue entry changes on this same screen', async () => {
    await mountAs(LATER);
    await fireEvent.press(screen.getByRole('button', { name: 'Leave waitlist' }));
    const leave = alerts().at(-1)!.buttons.find((b: { text: string }) => b.text === 'Leave');
    await blur();
    server.cut(2);
    await focus();
    expect(acceptBtn()).toBeNull();
    await act(async () => { await leave.onPress(); });
    expect(server.count('DELETE', LEAVE)).toBe(0);
    expect(queueText(2)).toBeTruthy();
  });

  it.each(['incomplete', 'contradictory'])('holds an unacknowledged seat through a response that is %s for the same event', async kind => {
    await mountAs(EARLIER);
    server.plan('POST', ACCEPT, { kind: 'lose' });
    const body = server.detail(EARLIER, EVENT_ID).body as Record<string, unknown>;
    if (kind === 'incomplete') delete body.myRsvp;
    else body.myRsvp = 'going';
    server.plan('GET', DETAIL, { kind: 'reply', reply: { status: 200, body } });
    await fireEvent.press(acceptBtn()!);
    await settle();
    expect(acceptBtn()).toBeNull();
    expect(goingRow()).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Check again' }));
    await settle();
    expect(goingRow()).toBeTruthy();
    expect(server.count('POST', ACCEPT)).toBe(1);
    expect(joinSignals()).toHaveLength(0);
  });

  it('recovers a lost ordinary Going receipt after a failed follow-up read without resending or claiming credit', async () => {
    server.state = 'open';
    server.queue = [];
    await mountAs(LATER);
    server.plan('POST', LEAVE_EVENT, { kind: 'lose' });
    server.plan('GET', DETAIL, { kind: 'reply', reply: { status: 503, body: {} } });
    await fireEvent.press(screen.getByRole('button', { name: 'RSVP' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Going' }));
    await settle();
    expect(server.going.has(LATER)).toBe(true);
    expect(alerts()).toHaveLength(0);
    expect(goingRow()).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Check again' }));
    await settle();
    expect(goingRow()).toBeTruthy();
    expect(server.count('POST', LEAVE_EVENT)).toBe(1);
    expect(server.count('GET', DETAIL, LATER)).toBe(3);
    expect(server.signals.filter(s => s.outcome === 'rsvp')).toHaveLength(0);
  });

  it('confirms a lost waitlist admission only by rereading the current guest’s position', async () => {
    server.queue.pop();
    await mountAs(LATER);
    server.plan('POST', LEAVE, { kind: 'lose' });
    await fireEvent.press(screen.getByText('Join waitlist'));
    await settle();
    expect(server.count('POST', LEAVE)).toBe(1);
    expect(server.count('GET', DETAIL, LATER)).toBe(2);
    expect(queueText(2)).toBeTruthy();
    expect(alerts()).toHaveLength(0);
    expect(joinSignals()).toHaveLength(0);
  });

  it('holds the controls if the waitlist response has no position and the next read fails', async () => {
    server.queue.pop();
    await mountAs(LATER);
    server.plan('POST', LEAVE, { kind: 'reply', reply: { status: 201, body: {} } });
    server.plan('GET', DETAIL, { kind: 'reply', reply: { status: 503, body: {} } });
    await fireEvent.press(screen.getByText('Join waitlist'));
    await settle();
    expect(alerts()).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy();
    expect(server.count('POST', LEAVE)).toBe(1);
  });

  it.each(['refused', 'committed'])('rechecks a %s waitlist removal after a failed read without sending it again', async outcome => {
    await mountAs(LATER);
    server.plan('DELETE', LEAVE, outcome === 'committed' ? { kind: 'lose' } : {
      kind: 'reply', reply: { status: 503, body: { error: 'degraded_unavailable', message: 'Could not confirm removal.' } },
    });
    server.plan('GET', DETAIL, { kind: 'reply', reply: { status: 503, body: {} } });
    await fireEvent.press(screen.getByRole('button', { name: 'Leave waitlist' }));
    const leave = alerts().at(-1)!.buttons.find((b: { text: string }) => b.text === 'Leave');
    await act(async () => { await leave.onPress(); await leave.onPress(); });
    await settle();
    expect(acceptBtn()).toBeNull();
    expect(screen.queryByText('Leave waitlist')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Check again' }));
    await settle();
    expect(server.count('DELETE', LEAVE, LATER)).toBe(1);
    expect(server.count('GET', DETAIL, LATER)).toBe(3);
    expect(joinSignals()).toHaveLength(0);
    if (outcome === 'committed') {
      expect(server.queue.map(r => r.user)).toEqual([EARLIER]);
      expect(screen.getByText('Join waitlist')).toBeTruthy();
    } else {
      expect(server.queue.map(r => r.user)).toEqual([EARLIER, LATER]);
      expect(queueText(2)).toBeTruthy();
      expect(acceptBtn()).toBeTruthy();
    }
  });

  it('keeps the queue but hides a stored offer during RSVP closure, then shows the original deadline after reopening', async () => {
    await mountAs(EARLIER);
    expect(acceptBtn()).toBeTruthy();
    const original = expiryText()!.props.children;
    await blur();
    const before = server.detail(EARLIER, EVENT_ID).body as Record<string, unknown>;
    server.plan('GET', DETAIL, { kind: 'reply', reply: { status: 200, body: { ...before, rsvpClosed: true } } });
    await focus();
    expect(screen.getByText('RSVPs are closed for this event')).toBeTruthy();
    expect(queueText(1)).toBeTruthy();
    expect(acceptBtn()).toBeNull();
    expect(expiryText()).toBeNull();
    await blur();
    await focus();
    expect(acceptBtn()).toBeTruthy();
    expect(expiryText()!.props.children).toEqual(original);
    expect(server.count('POST', ACCEPT)).toBe(0);
    expect(server.count('GET', DETAIL, EARLIER)).toBe(3);
  });
});

// ═══ 6 · The app returns from the background with the event still in front ══════
describe('6 · return from the background without navigating', () => {
  const listeners = new Set<(state: string) => void>();
  beforeEach(() => {
    listeners.clear();
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, listener: (state: string) => void) => {
      listeners.add(listener);
      return { remove: () => { listeners.delete(listener); } };
    }) as never);
  });
  const appState = async (...states: string[]) => {
    for (const state of states) await act(async () => { for (const listener of [...listeners]) listener(state); });
    await settle();
  };
  const reads = (user = LATER) => server.count('GET', DETAIL, user);

  it('6a · rereads once and removes an offer withdrawn while away', async () => {
    await mountAs(LATER);
    expect(acceptBtn()).toBeTruthy();
    await appState('inactive', 'background');
    server.cut(2);
    clockTo(T0 + 1_000);
    expect(reads()).toBe(1);
    await appState('inactive', 'active');
    expect(reads()).toBe(2);
    expect(queueText(2)).toBeTruthy();
    expect(expiryText()).toBeNull();
    expect(acceptBtn()).toBeNull();
    await appState('background', 'active');
    expect(reads()).toBe(3);
  });

  it('6b · a passing inactive state (a system dialog) reads nothing', async () => {
    await mountAs(LATER);
    await appState('inactive', 'active', 'inactive', 'active');
    expect(reads()).toBe(1);
  });

  it('6c · an event without a queue entry keeps the 60 s rule', async () => {
    await mountAs(LATER, OTHER_EVENT_ID);
    clockTo(T0 + 59_000);
    await appState('background', 'active');
    expect(reads()).toBe(1);
    clockTo(T0 + 61_000);
    await appState('background', 'active');
    expect(reads()).toBe(2);
  });

  it('6d · a read already under way answers the return too', async () => {
    await mountAs(LATER);
    const gate = server.hold('GET', DETAIL);
    await appState('background', 'active');
    expect(reads()).toBe(2);
    await appState('background', 'active');
    expect(reads()).toBe(2);
    await release(gate);
    expect(acceptBtn()).toBeTruthy();
  });

  it('6e · a screen that is not in front waits for focus, and stops listening after it closes', async () => {
    const view = await mountAs(LATER);
    await blur();
    await appState('background', 'active');
    expect(reads()).toBe(1);
    await focus();
    expect(reads()).toBe(2);
    await act(async () => { await view.unmount(); });
    expect(listeners.size).toBe(0);
  });
});

it('"Remove reminder" removes the alert that an earlier run of the app has set on the phone', async () => {
  const row = { id: 'r1', remind_at: '2026-12-18T18:00:00.000Z', sent: false };
  const listed = () => server.plan('GET', /\/reminders$/, { kind: 'reply', reply: { status: 200, body: { reminders: [row] } } });
  server.plan('POST', /\/reminders$/, { kind: 'reply', reply: { status: 201, body: row } });
  server.plan('DELETE', /\/reminders\/r1$/, { kind: 'reply', reply: { status: 200, body: { ok: true } } });
  jest.spyOn(ActionSheetIOS, 'showActionSheetWithOptions').mockImplementation((_options, choose) => choose(1)); // one hour before
  const phone = new Set<string>(['trip']);
  jest.mocked(scheduleLocalNotificationAt).mockImplementation(async (_at, { identifier }) => { phone.add(identifier!); return identifier!; });
  jest.mocked(cancelScheduledNotification).mockImplementation(async (id) => { phone.delete(id!); });
  const first = await mountAs(LATER);
  await fireEvent.press(screen.getByText('Reminders'));
  await settle();
  expect(phone.size).toBe(2);
  await act(async () => { await first.unmount(); });

  listed();
  await mountAs(LATER); // nothing in memory knows of the alert any more
  await fireEvent.press(screen.getByText('Reminder set'));
  await act(async () => { alerts().at(-1)!.buttons.find((b: { text: string }) => b.text === 'Remove reminder').onPress(); });
  await settle();
  expect(screen.getByText('Reminders')).toBeTruthy();
  expect([...phone]).toEqual(['trip']);
});
