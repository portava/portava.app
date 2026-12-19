/**
 * Discovery audience lab — one issued card, the real owner observer and the real
 * owned transport. Only the token source and the network are controlled, each
 * with an explicit barrier, so a paused viewport callback, token refresh or
 * reply can be resumed in either order. Expectations: work/fixtures/expected.md
 * M3, M4, M5, M8. Synthetic unsigned JWT-shaped tokens; no network.
 */
import React from 'react';
import { AppState } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import { LivePulseRail } from '../../LivePulseRail.tsx';
import type { LivePulseItem } from '../../../services/livePulse.ts';
import { fireRankOutcome } from '../../../hooks/useRankOutcome.ts';
import { VisibleRecommendation } from '../VisibleRecommendation.tsx';
import { EventMenuFlatList } from '../../../features/eventMenu/EventMenuScrollView.tsx';
import { _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import {
  disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerAccessToken, observedOwnerSession, seedObservedOwnerSession,
} from '../../../services/__tests__/observedOwnerSessionFixture.ts';

// NOTE: Deliver local sign-ins to the actual owner observer without starting the native SDK.
jest.mock('../../../lib/supabase.ts', () => {
  const listeners = new Set<unknown>();
  return { isSupabaseConfigured: true, supabase: { auth: { listeners,
    onAuthStateChange(listener: unknown) {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
  } } };
});
// NOTE: The token refresh is the barrier under test; every call waits for an explicit release.
const mockTokens: Array<(token: string | null) => void> = [];
jest.mock('../../../services/apiToken.ts', () => ({
  freshToken: () => new Promise<string | null>(resolve => { mockTokens.push(resolve); }),
}));

type Sent = { url: string; session: string | null; body: unknown };
const sent: Sent[] = [];
const replies: Array<(status: number, body?: unknown) => void> = [];
const realFetch = global.fetch;
const realBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const realObserver = globalThis.IntersectionObserver;
const realState = AppState.currentState;
let readings: Array<(visible: boolean, area?: number) => void>;

function sessionOf(header: string | undefined) {
  const part = header?.replace(/^Bearer /, '').split('.')[1];
  return part ? (JSON.parse(atob(part)) as { session_id?: string }).session_id ?? null : null;
}
function login(id: string, session: string, event: 'SIGNED_IN' | 'TOKEN_REFRESHED' = 'SIGNED_IN') {
  emitObservedAuthEvent(event, observedOwnerSession(id, session));
  setDiscoveryViewerFromSession(id);
}
function signOut() {
  emitObservedAuthEvent('SIGNED_OUT', null);
  setDiscoveryViewerFromSession(null);
}
const card = (token: string, item = 'place-y') => (
  <EventMenuFlatList data={[token]} keyExtractor={() => 'row'}
    renderItem={({ item: stamp }) => <VisibleRecommendation item={item} token={stamp} />} />
);
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });

beforeEach(() => {
  sent.length = 0; replies.length = 0; mockTokens.length = 0; readings = [];
  AppState.currentState = 'active';
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.lab.test';
  global.fetch = jest.fn((url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    sent.push({ url: String(url), session: sessionOf(headers.Authorization), body: init.body ? JSON.parse(String(init.body)) : null });
    return new Promise(resolve => replies.push((status, body = {}) => resolve({ ok: status < 300, status, redirected: false, url: String(url),
      headers: new Headers(), json: async () => body } as unknown as Response)));
  }) as unknown as typeof fetch;
  globalThis.IntersectionObserver = class {
    constructor(private readonly notify: (entries: Partial<IntersectionObserverEntry>[]) => void) {}
    observe(target: Element) {
      readings.push((visible, area = 200) => this.notify([{ target, isIntersecting: visible, intersectionRatio: visible ? 0.5 : 0,
        intersectionRect: { width: visible ? area / 10 : 0, height: visible ? 10 : 0 } as DOMRectReadOnly }]));
    }
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
  seedObservedOwnerSession('traveler-a', 'a1');
  setDiscoveryViewerFromSession('traveler-a');
});
afterEach(async () => {
  for (const release of mockTokens.splice(0)) release(null);
  for (const reply of replies.splice(0)) reply(503);
  await flush();
  global.fetch = realFetch;
  globalThis.IntersectionObserver = realObserver;
  AppState.currentState = realState;
  if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
  disposeObservedOwnerSession();
  _resetDiscoveryViewerScopeForTests();
});

const A1 = 'A'.repeat(22), A2 = 'B'.repeat(22);

describe('M3 a paused viewport reading across an account change', () => {
  it('switch, then resume: nothing leaves for either traveler', async () => {
    const view = await render(card(A1));
    login('traveler-b', 'b1');
    await act(async () => readings[0]!(true));
    await flush();
    expect(mockTokens).toHaveLength(0);
    expect(sent).toHaveLength(0);
    await view.unmount();
  });
  it('resume, then switch while the token is pending: the request never leaves', async () => {
    const view = await render(card(A1));
    await act(async () => readings[0]!(true));
    expect(mockTokens).toHaveLength(1);
    login('traveler-b', 'b1');
    await act(async () => mockTokens[0]!(observedOwnerAccessToken('traveler-b', 'b1')));
    await flush();
    expect(sent).toHaveLength(0);
    await view.unmount();
  });
  it('control: an uninterrupted reading reports once under A1', async () => {
    const view = await render(card(A1));
    await act(async () => readings[0]!(true));
    await act(async () => mockTokens[0]!(observedOwnerAccessToken('traveler-a', 'a1')));
    await flush();
    await act(async () => readings[0]!(true));
    await flush();
    expect(sent).toEqual([{ url: 'https://api.lab.test/api/rank-events/visible', session: 'a1',
      body: { item_id: 'place-y', recommendation_id: A1, session_id: null, surface: 'discovery' } }]);
    await act(async () => replies[0]!(204));
    await view.unmount();
  });
});

describe('M4 sign out and back in as the same traveler', () => {
  it('the A1 binding stays silent; a fresh A2 issue reports once', async () => {
    const view = await render(card(A1));
    signOut();
    login('traveler-a', 'a2');
    await act(async () => readings[0]!(true));
    await flush();
    expect(sent).toHaveLength(0);
    await view.rerender(card(A2));
    await act(async () => readings[readings.length - 1]!(true));
    await act(async () => mockTokens[0]!(observedOwnerAccessToken('traveler-a', 'a2')));
    await flush();
    expect(sent.map(s => [s.session, (s.body as { recommendation_id: string }).recommendation_id])).toEqual([['a2', A2]]);
    await view.unmount();
  });
});

describe('M5 a paused token refresh', () => {
  it.each([
    ['new login completes before the refresh', true],
    ['refresh completes with the new login\'s token', false],
  ])('%s: the A1 reading never leaves', async (_label, switchFirst) => {
    const view = await render(card(A1));
    await act(async () => readings[0]!(true));
    expect(mockTokens).toHaveLength(1);
    if (switchFirst) { signOut(); login('traveler-a', 'a2'); }
    await act(async () => mockTokens[0]!(observedOwnerAccessToken('traveler-a', 'a2')));
    if (!switchFirst) { signOut(); login('traveler-a', 'a2'); }
    await flush();
    expect(sent).toHaveLength(0);
    await view.unmount();
  });
  it('a same-login refresh keeps the binding and reports once', async () => {
    const view = await render(card(A1));
    await act(async () => readings[0]!(true));
    login('traveler-a', 'a1', 'TOKEN_REFRESHED');
    await act(async () => mockTokens[0]!(observedOwnerAccessToken('traveler-a', 'a1')));
    await flush();
    expect(sent.map(s => s.session)).toEqual(['a1']);
    await act(async () => replies[0]!(204));
    await view.unmount();
  });
});

describe('M8 hidden rows and duplicate delivery', () => {
  it('clipped and background readings publish nothing; one eligible reading publishes once', async () => {
    const view = await render(card(A1));
    await act(async () => readings[0]!(true, 0));
    AppState.currentState = 'background';
    await act(async () => readings[0]!(true));
    AppState.currentState = 'active';
    await act(async () => readings[0]!(false));
    await flush();
    expect(mockTokens).toHaveLength(0);
    await act(async () => { readings[0]!(true); readings[0]!(true); });
    expect(mockTokens).toHaveLength(1);
    await act(async () => mockTokens[0]!(observedOwnerAccessToken('traveler-a', 'a1')));
    await flush();
    await act(async () => readings[0]!(true));
    expect(sent).toHaveLength(1);
    await act(async () => replies[0]!(204));
    await flush();
    await act(async () => readings[0]!(true));
    expect(sent).toHaveLength(1);
    await view.unmount();
  });
});

describe('actions during a measured Discovery impression', () => {
  it.each(['save', 'trip_add'] as const)('waits for the same card before %s', async outcome => {
    const view = await render(card(A1));
    await act(async () => readings[0]!(true));
    await act(async () => mockTokens[0]!(observedOwnerAccessToken('traveler-a', 'a1')));
    await flush();
    fireRankOutcome('place-y', 'discovery', outcome, null, A1);
    await flush();
    expect(mockTokens).toHaveLength(1);
    await act(async () => replies[0]!(204));
    await flush();
    expect(mockTokens).toHaveLength(2);
    await act(async () => mockTokens[1]!(observedOwnerAccessToken('traveler-a', 'a1')));
    await flush();
    expect(sent[1]?.body).toMatchObject({ item_id: 'place-y', recommendation_id: A1, outcome });
    await act(async () => replies[1]!(200));
    await view.unmount();
  });

  it.each(['refusal', 'switch'])('drops the outstanding attribution on %s', async reason => {
    const view = await render(card(A1));
    await act(async () => readings[0]!(true));
    await act(async () => mockTokens[0]!(observedOwnerAccessToken('traveler-a', 'a1')));
    await flush();
    fireRankOutcome('place-y', 'discovery', 'save', null, A1);
    if (reason === 'switch') login('traveler-b', 'b1');
    await act(async () => replies[0]!(reason === 'switch' ? 204 : 409));
    await flush();
    expect(mockTokens).toHaveLength(1);
    expect(sent).toHaveLength(1);
    await view.unmount();
  });
});

// An RSVP immediately refreshes the rail. The old observation can be in
// flight after its card is gone, with the same event on the next poll.
it.each(['same login', 'new login', 'refused view'])('Live Pulse refresh before visibility settles, %s', async mode => {
  const session = 'ef032001-2111-4000-8000-000000000001';
  const event: LivePulseItem = {
    id: 'event:market', item_type: 'event', item_id: 'market', status_label: 'Upcoming', title: 'Market',
    subtitle: null, city: null, starts_at: null, ends_at: null, people_count: null, user_relationship: null,
    primary_action: { type: 'rsvp_event_going', label: 'Join market' }, secondary_action: null,
    reason_labels: [], expires_at: null, is_joinable: true, recommendationId: A1,
  };
  const refresh = jest.fn();
  const rail = (loading: boolean, next = false) => <LivePulseRail pulse={{
    items: [next ? { ...event, recommendationId: A2 } : event], loading, error: null,
    sessionId: next ? 'ef032001-2111-4000-8000-000000000002' : session,
    refresh, dismiss: jest.fn(), changeContext: jest.fn(),
  }} />;
  const view = await render(rail(false));
  const release = async (index: number) => {
    expect(mockTokens).toHaveLength(index + 1);
    await act(async () => mockTokens[index]!(observedOwnerAccessToken('traveler-a', 'a1')));
    await flush();
  };
  await act(async () => readings[0]!(true));
  await release(0);
  await fireEvent.press(view.getByText('Join market'));
  await release(1);
  const claim = { surface: 'live_pulse', item_id: 'market', session_id: session, recommendation_id: A1 };
  expect(sent).toEqual([
    { url: 'https://api.lab.test/api/rank-events/visible', session: 'a1', body: claim },
    { url: 'https://api.lab.test/api/events/market/rsvp', session: 'a1', body: { status: 'going' } },
  ]);
  await act(async () => replies[1]!(200, { status: 'going', eventId: 'market' }));
  await flush();
  expect(refresh).toHaveBeenCalledTimes(1);
  await view.rerender(rail(true));
  await view.rerender(rail(false, true));
  expect(mockTokens).toHaveLength(2);
  if (mode === 'new login') { signOut(); login('traveler-a', 'a2'); }
  await act(async () => replies[0]!(mode === 'refused view' ? 409 : 204));
  await flush();
  if (mode === 'same login') {
    await release(2);
    expect(sent.slice(2)).toEqual([{
      url: 'https://api.lab.test/api/rank-events/outcome', session: 'a1',
      body: { ...claim, outcome: 'rsvp', client_event_id: expect.any(String) },
    }]);
    await act(async () => replies[2]!(200));
  } else {
    expect(mockTokens).toHaveLength(2);
    expect(sent).toHaveLength(2);
  }
  await view.unmount();
});

it('a Live Pulse view awaiting a token with no confirmed action retires with the card', async () => {
  const view = await render(<EventMenuFlatList data={[A1]} keyExtractor={() => 'event'}
    renderItem={({ item }) => <VisibleRecommendation item="market" surface="live_pulse"
      token={item} session="ef032001-2111-4000-8000-000000000001" />} />);
  await act(async () => readings[0]!(true));
  expect(mockTokens).toHaveLength(1);
  await view.unmount();
  await act(async () => mockTokens[0]!(observedOwnerAccessToken('traveler-a', 'a1')));
  await flush();
  expect(sent).toHaveLength(0);
});
