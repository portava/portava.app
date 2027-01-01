/**
 * TM-live (WP-11) COMP-F14 — the daily brief's refresh, dismiss and act,
 * through the REAL service layer (src/services/intelligence.ts). Only the
 * network is faked: `fetch` answers by URL, the way the api-server route does.
 *
 *   - a quick action runs POST /daily-brief/actions/:kind and navigates only
 *     on the server's `ok: true`; a refusal says so and does not navigate
 *   - a dismissal leaves the card only once the server recorded it
 *   - a brief whose dismissals could not be applied says so
 *   - an unreadable membership (`denialReason: db_error`) is an error with a
 *     retry, never "only available to accepted trip members"
 *   - one viewer, trip, day and visit: no late reply crosses any of them, and
 *     the newest valid read survives replies that land out of order
 *   - a refusal removes the brief, its notes and the gap days it lent; an
 *     outage does not
 *
 * Run with: pnpm test:component
 *
 * @jest-environment ./src/jest.timeZoneEnv.js
 */
import React from 'react';
import { AppState } from 'react-native';
import { act, render, fireEvent, waitFor } from '@testing-library/react-native';
import { expectSeparateAction } from '../../__fixtures__/accessibilityGroup.ts';

process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test';

// NOTE: intentionally exhaustive — the real Supabase client pulls react-native
// native internals that crash under jest-expo; the service reads only this flag.
jest.mock('../../lib/supabase', () => ({ supabase: {}, isSupabaseConfigured: true }));
jest.mock('../../services/apiToken', () => ({
  ...jest.requireActual('../../services/apiToken'),
  freshToken: jest.fn(async () => 'tok'),
}));

// The shared stub, with the screen's focus in the test's hands: `focus.leave()` runs
// every cleanup the way a blur does, `focus.enter()` every callback.
const mockFocused = new Set<{ cb: () => (() => void) | void; end?: (() => void) | void }>();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useFocusEffect: (cb: () => (() => void) | void) => {
    const R = require('react');
    R.useEffect(() => {
      const entry: { cb: typeof cb; end?: (() => void) | void } = { cb };
      entry.end = cb();
      mockFocused.add(entry);
      return () => { mockFocused.delete(entry); entry.end?.(); };
    }, [cb]);
  },
}));
const focus = {
  leave: () => act(async () => { for (const e of mockFocused) { e.end?.(); e.end = undefined; } }),
  enter: () => act(async () => { for (const e of mockFocused) e.end = e.cb(); }),
};

// The picker's own loading and saving are tested elsewhere; here, which advice it is opened with.
const mockPicker = jest.fn();
jest.mock('../discovery/TripWishlistPicker', () => ({
  ...jest.requireActual('../discovery/TripWishlistPicker'),
  TripWishlistPicker: (props: { visible: boolean; place: unknown }) => { if (props.visible) mockPicker(props.place); return null; },
}));

const { router } = require('expo-router');
const scope = require('../../services/discoveryViewerScope.ts');
const { DailyBriefCard } = require('../DailyBriefCard.tsx');

const TRIP = '11111111-2222-4333-8444-555555555555';
type Call = { url: string; method: string };
let calls: Call[] = [];
type Route = (url: string, method: string) => { status: number; body: unknown } | undefined;

function serve(route: Route) {
  (global as any).fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
    const method = (init.method ?? 'GET').toUpperCase();
    calls.push({ url, method });
    const r = route(url, method) ?? { status: 404, body: { error: 'not_found' } };
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body };
  });
}

const brief = (over: Record<string, unknown> = {}) => ({
  briefType: 'trip', date: '2026-09-29', destination: 'Hoi An', summaryText: 'A calm day',
  generatedAt: Date.now(), isStale: false, dismissalsApplied: true,
  suggestions: [{ id: 'rec_culture', title: 'Old Town walk', category: 'culture', reason: 'x', estimatedTime: '1h', priceLevel: '$' }],
  quickActions: [{ id: 'qa_plan', label: 'View plan', kind: 'view_plan' }, { id: 'qa_telegraph', label: 'Ask Telegraph', kind: 'ask_telegraph' }],
  ...over,
});
const GET_OK = (b = brief()) => ({ status: 200, body: { access: 'full', brief: b } });

beforeEach(() => { calls = []; jest.spyOn(router, 'push').mockImplementation(() => {}); });
afterEach(() => jest.restoreAllMocks());

describe('COMP-F14 daily brief actions', () => {
  it('Save on an advice asks for the trip that keeps it', async () => {
    serve((url, method) => method === 'POST' && url.includes('/feedback') ? { status: 201, body: { ok: true } } : url.includes('/daily-brief') ? GET_OK() : undefined);
    const view = await render(<DailyBriefCard tripId={TRIP} />);
    await fireEvent.press(await view.findByTestId('feedback-menu-rec_culture'));
    expect(mockPicker).not.toHaveBeenCalled();
    await fireEvent.press(await view.findByText('Save'));
    await waitFor(() => expect(mockPicker).toHaveBeenLastCalledWith({ id: 'rec_culture', name: 'Old Town walk', category: 'culture', type: null, lat: null, lng: null }));
  });

  it('a day without plans is no place, so it cannot be saved', async () => {
    const gap = { id: 'gap_1', title: 'Nothing planned Thursday', category: 'activity', reason: 'x', estimatedTime: '', priceLevel: '', forGapDay: '2026-10-01' };
    serve((url) => url.includes('/daily-brief') ? GET_OK(brief({ suggestions: [gap] })) : undefined);
    const view = await render(<DailyBriefCard tripId={TRIP} />);
    await fireEvent.press(await view.findByTestId('feedback-menu-gap_1'));
    expect(view.queryByText('Save')).toBeNull();
  });

  it('an advice whose id holds a slash or a question mark still reaches its own address', async () => {
    const odd = { id: 'rec_AC/DC bar?', title: 'AC/DC bar?', category: 'nightlife', reason: 'x', estimatedTime: '1h', priceLevel: '$' };
    serve((url, method) => method === 'POST' && url.includes('/feedback') ? { status: 201, body: { ok: true } } : url.includes('/daily-brief') ? GET_OK(brief({ suggestions: [odd] })) : undefined);
    const view = await render(<DailyBriefCard tripId={TRIP} />);
    await fireEvent.press(await view.findByTestId('feedback-menu-rec_AC/DC bar?'));
    await fireEvent.press(await view.findByText('Save'));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/recommendations/rec_AC%2FDC%20bar%3F/feedback'))).toBe(true));
  });

  it('routes a confirmed action in place once and ignores a late reply after leaving', async () => {
    const handle = jest.fn(() => true);
    serve(() => GET_OK());
    const view = await render(<DailyBriefCard tripId={TRIP} onQuickAction={handle} />);
    const button = await view.findByTestId('daily-brief-action-view_plan');
    let finish!: () => void;
    const hold = jest.fn(() => new Promise(resolve => {
      finish = () => resolve({ ok: true, status: 200, json: async () => ({ok: true, tripId: TRIP, actionId: 'view_plan'}) });
    }));
    (global as any).fetch = hold;
    await fireEvent.press(button);
    await waitFor(() => expect(hold).toHaveBeenCalledTimes(1));
    await fireEvent.press(button);
    expect(handle).not.toHaveBeenCalled();
    expect(hold).toHaveBeenCalledTimes(1);
    await act(async () => { finish(); });
    expect(handle).toHaveBeenCalledWith(expect.objectContaining({kind: 'view_plan'}));
    await fireEvent.press(button);
    await waitFor(() => expect(hold).toHaveBeenCalledTimes(2));
    await view.unmount();
    await act(async () => { finish(); });
    expect(handle).toHaveBeenCalledTimes(1);
    expect(router.push).not.toHaveBeenCalled();
  });

  it.each([['another-trip','view_plan'], [TRIP,'ask_telegraph']])('refuses a mismatched receipt %s %s', async (tripId, actionId) => {
    const handle = jest.fn(() => true);
    serve((_, method) => method === 'GET' ? GET_OK() : {status: 200, body: {ok: true, tripId, actionId}});
    const view = await render(<DailyBriefCard tripId={TRIP} onQuickAction={handle} />);
    await fireEvent.press(await view.findByTestId('daily-brief-action-view_plan'));
    expect((await view.findByTestId('daily-brief-note')).props.children).toMatch(/Try again\.$/);
    expect(handle).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
  });

  it('a quick action is executed on the server and only then navigates', async () => {
    serve((url, method) => {
      if (method === 'GET' && url.includes('/daily-brief')) return GET_OK();
      if (method === 'POST' && url.endsWith('/daily-brief/actions/view_plan')) return { status: 200, body: { ok: true, actionId: 'view_plan', tripId: TRIP, requiresConfirmation: false } };
      return undefined;
    });
    const { findByTestId } = await render(<DailyBriefCard tripId={TRIP} />);
    fireEvent.press(await findByTestId('daily-brief-action-view_plan'));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/trip/${TRIP}`));
    expect(calls.some((c) => c.method === 'POST' && c.url === `http://api.test/api/trips/${TRIP}/daily-brief/actions/view_plan`)).toBe(true);
  });

  it('carries the acknowledged prompt and meetup through the fallback URL exactly once', async () => {
    const params = {prompt:'Dinner 50% off? A+B & 米', meetupId:'m1', meetupLocation:'Gate%20A', meetupTime:'18:00'};
    const action = {id:'qa_telegraph', label:'Ask Telegraph', kind:'ask_telegraph', params};
    serve((_,method) => method === 'GET' ? GET_OK(brief({quickActions:[action]})) :
      {status:200,body:{ok:true,tripId:TRIP,actionId:action.kind}});
    const view = await render(<DailyBriefCard tripId={TRIP} />);
    await fireEvent.press(await view.findByTestId('daily-brief-action-ask_telegraph'));
    await waitFor(() => expect(router.push).toHaveBeenCalledTimes(1));
    const expected = new URLSearchParams({
      telegraphPrompt:params.prompt, telegraphMeetupId:params.meetupId,
      telegraphMeetupTime:params.meetupTime, telegraphMeetupLocation:params.meetupLocation,
    });
    expect(router.push).toHaveBeenCalledWith(`/trip/${TRIP}?${expected}`);
  });

  it("the meal chip follows the hour the meetup's people chose, wherever the phone is", async () => {
    const params = { prompt: 'x', meetupId: 'm1', meetupTime: '2031-05-10T19:30:00+00:00' };
    serve(() => GET_OK(brief({ quickActions: [{ id: 'qa_premeetup_m1', label: 'Find dinner nearby', kind: 'ask_telegraph', params }] })));
    const view = await render(<DailyBriefCard tripId={TRIP} />);
    expect(await view.findByText('Find dinner option')).toBeTruthy();
  });

  it('a refused action says so and does not navigate', async () => {
    serve((url, method) => {
      if (method === 'GET' && url.includes('/daily-brief')) return GET_OK();
      if (method === 'POST' && url.includes('/daily-brief/actions/')) return { status: 403, body: { error: 'not_member' } };
      return undefined;
    });
    const { findByTestId } = await render(<DailyBriefCard tripId={TRIP} />);
    fireEvent.press(await findByTestId('daily-brief-action-view_plan'));
    expect((await findByTestId('daily-brief-note')).props.children).toMatch(/Only accepted trip members/);
    expect(router.push).not.toHaveBeenCalled();
  });
});

describe('COMP-F14 dismiss', () => {
  it('a dismissal the server refused keeps the suggestion and says so', async () => {
    serve((url, method) => {
      if (method === 'GET' && url.includes('/daily-brief')) return GET_OK();
      if (method === 'POST' && url.includes('/daily-brief/dismiss/rec_culture')) return { status: 503, body: { error: 'degraded_unavailable' } };
      return undefined;
    });
    const { findByText, findByTestId, getByText } = await render(<DailyBriefCard tripId={TRIP} />);
    await findByText('Old Town walk');
    fireEvent.press(await findByTestId('feedback-menu-rec_culture'));
    fireEvent.press(await findByText('Dismiss'));
    expect((await findByTestId('daily-brief-note')).props.children).toMatch(/Couldn't dismiss "Old Town walk"/);
    expect(getByText('Old Town walk')).toBeTruthy();
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/daily-brief/dismiss/rec_culture'))).toBe(true);
  });

  it('a recorded dismissal removes it', async () => {
    serve((url, method) => {
      if (method === 'GET' && url.includes('/daily-brief')) return GET_OK();
      if (method === 'POST' && url.includes('/daily-brief/dismiss/rec_culture')) return { status: 200, body: { ok: true, dismissed: 'rec_culture' } };
      return undefined;
    });
    const { findByText, findByTestId, queryByText } = await render(<DailyBriefCard tripId={TRIP} />);
    await findByText('Old Town walk');
    fireEvent.press(await findByTestId('feedback-menu-rec_culture'));
    fireEvent.press(await findByText('Dismiss'));
    await waitFor(() => expect(queryByText('Old Town walk')).toBeNull());
  });

  it('a brief whose dismissals could not be applied says so', async () => {
    serve((url, method) => (method === 'GET' && url.includes('/daily-brief') ? GET_OK(brief({ dismissalsApplied: false })) : undefined));
    const { findByTestId } = await render(<DailyBriefCard tripId={TRIP} />);
    expect(await findByTestId('daily-brief-dismissals-unread')).toBeTruthy();
  });
});

describe('COMP-F14 read honesty', () => {
  it('an unreadable membership is an error with Retry, not "only for accepted members"', async () => {
    serve((url, method) => (method === 'GET' && url.includes('/daily-brief')
      ? { status: 200, body: { access: 'access_denied', denialReason: 'db_error', brief: null } } : undefined));
    const { findByText, queryByText } = await render(<DailyBriefCard tripId={TRIP} />);
    expect(await findByText("Could not load today's brief")).toBeTruthy();
    expect(await findByText('Retry')).toBeTruthy();
    expect(queryByText(/only available to accepted trip members/)).toBeNull();
  });

  it('a genuine non-member still reads as the members-only state', async () => {
    serve((url, method) => (method === 'GET' && url.includes('/daily-brief')
      ? { status: 200, body: { access: 'access_denied', denialReason: 'not_a_member', brief: null } } : undefined));
    const { findByText } = await render(<DailyBriefCard tripId={TRIP} />);
    expect(await findByText(/only available to accepted trip members/)).toBeTruthy();
  });
});

// The two cases the December 18 review supplied, verbatim.
it('retired GET cannot overwrite a different trip or send its gap days',async()=>{
  let done!:(res:any)=>void;
  const gaps=jest.fn();
  const B='22222222-2222-4333-8444-555555555555';
  const response=(text:string)=>({ok:true,status:200,json:async()=>GET_OK(brief({summaryText:text,gapDays:[text==='Trip B current'?'2027-02-02':'2027-01-01']})).body});
  (global as any).fetch=jest.fn(async (url:string)=>url.includes(TRIP)
      ? new Promise(r=>{done=r;}) : response('Trip B current'));
  const ui=await render(<DailyBriefCard tripId={TRIP} onGapDays={gaps}/>);
  await waitFor(()=>expect(done).toBeDefined());
  await ui.rerender(<DailyBriefCard tripId={B} onGapDays={gaps}/>);
  expect(await ui.findByText('Trip B current')).toBeTruthy();
  await act(async()=>{done(response('Trip A retired'));});
  expect({old:!!ui.queryByText('Trip A retired'),current:!!ui.queryByText('Trip B current'),gaps:gaps.mock.calls.map(([days])=>days)}).toEqual({old:false,current:true,gaps:[['2027-02-02']]});
});
it('explicit loss of membership on refresh retires prior suggestions and actions',async()=>{
  serve((url,method)=>method==='GET'?GET_OK(brief({isStale:true})):{status:200,body:{access:'access_denied',brief:null}});
  const ui=await render(<DailyBriefCard tripId={TRIP}/>);
  expect(await ui.findByText('Old Town walk')).toBeTruthy();
  await fireEvent.press(ui.getByText('May be outdated. Tap to refresh'));
  await waitFor(()=>expect(calls.some(x=>x.method==='POST'&&x.url.includes('/refresh'))).toBe(true));
  expect({priorSuggestion:!!ui.queryByText('Old Town walk'),priorAction:!!ui.queryByTestId('daily-brief-action-view_plan')})
    .toEqual({priorSuggestion:false,priorAction:false});
});

/* ── Retired reads and withdrawn access ───────────────────────────────────── */

const TRIP_B = '22222222-2222-4333-8444-555555555555';
const DENIED = { status: 200, body: { access: 'access_denied', denialReason: 'not_a_member', brief: null } };
const UNREADABLE = { status: 200, body: { access: 'access_denied', denialReason: 'db_error', brief: null } };
const NETWORK_FAILURE = null;
type Answer = { status: number; body: unknown } | null;
type Held = Call & { answer: (a: Answer) => Promise<void> };

/** Every request waits until the test answers it, in whatever order the test likes. */
function hold(): Held[] {
  const held: Held[] = [];
  (global as any).fetch = jest.fn((url: string, init: RequestInit = {}) => new Promise((resolve, reject) => {
    held.push({
      url, method: (init.method ?? 'GET').toUpperCase(),
      answer: (a) => act(async () => {
        if (!a) reject(new Error('offline'));
        else resolve({ ok: a.status < 400, status: a.status, json: async () => a.body });
      }),
    });
  }));
  return held;
}
const named = (text: string, over: Record<string, unknown> = {}) => GET_OK(brief({ summaryText: text, ...over }));
const asks = (held: Held[], n: number) => waitFor(() => expect(held).toHaveLength(n));

let appState: ((s: string) => void) | undefined;
const foreground = () => act(async () => { appState?.('background'); appState?.('active'); });
beforeEach(() => {
  scope._resetDiscoveryViewerScopeForTests();
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, cb: (s: string) => void) => {
    appState = cb;
    return { remove: () => { if (appState === cb) appState = undefined; } };
  }) as any);
});

describe('one trip, day, viewer and visit', () => {
  it('A to B to A shows only the newest A', async () => {
    const held = hold();
    const gaps = jest.fn();
    const ui = await render(<DailyBriefCard tripId={TRIP} onGapDays={gaps} />);
    await asks(held, 1);
    await ui.rerender(<DailyBriefCard tripId={TRIP_B} onGapDays={gaps} />);
    await asks(held, 2);
    await ui.rerender(<DailyBriefCard tripId={TRIP} onGapDays={gaps} />);
    await asks(held, 3);
    await held[2].answer(named('A again', { gapDays: ['2027-03-03'] }));
    await held[0].answer(named('A first', { gapDays: ['2027-01-01'] }));
    await held[1].answer(named('B', { gapDays: ['2027-02-02'] }));
    expect(ui.getByText('A again')).toBeTruthy();
    expect(gaps.mock.calls).toEqual([[['2027-03-03'], 'Hoi An']]);
  });

  it('a new date on the same trip retires the old day, its note and its gap days at once', async () => {
    const held = hold();
    const gaps = jest.fn();
    const ui = await render(<DailyBriefCard tripId={TRIP} date="2027-01-01" onGapDays={gaps} />);
    await asks(held, 1);
    await held[0].answer(named('Day one', { gapDays: ['2027-01-04'] }));
    await fireEvent.press(ui.getByTestId('daily-brief-refresh'));
    await asks(held, 2);
    await ui.rerender(<DailyBriefCard tripId={TRIP} date="2027-01-02" onGapDays={gaps} />);
    expect(ui.queryByText('Day one')).toBeNull();
    expect(gaps).toHaveBeenLastCalledWith([], '');
    await asks(held, 3);
    expect(held[2].url).toContain('date=2027-01-02');
    await held[2].answer(named('Day two'));
    await held[1].answer(named('Day one again', { gapDays: ['2027-01-04'] }));
    expect(ui.getByText('Day two')).toBeTruthy();
    expect(gaps).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])('the next account never sees the last one\'s brief (compact: %s)', async (compact) => {
    scope.setDiscoveryViewerFromSession('ann');
    const held = hold();
    const gaps = jest.fn();
    const ui = await render(<DailyBriefCard tripId={TRIP} compact={compact} onGapDays={gaps} />);
    await asks(held, 1);
    await held[0].answer(named('Ann brief', { gapDays: ['2027-01-04'] }));
    await foreground();
    await asks(held, 2);
    await act(async () => { scope.setDiscoveryViewerFromSession('bob'); });
    expect(ui.queryByText('Ann brief')).toBeNull();
    expect(gaps).toHaveBeenLastCalledWith([], '');
    await asks(held, 3);
    await held[2].answer(named('Bob brief'));
    await held[1].answer(named('Ann later', { gapDays: ['2027-01-04'] }));
    expect(ui.getByText('Bob brief')).toBeTruthy();
    expect(gaps).toHaveBeenCalledTimes(2);
  });

  it('a block by the same account does not restart the brief', async () => {
    scope.setDiscoveryViewerFromSession('ann');
    serve(() => GET_OK());
    const ui = await render(<DailyBriefCard tripId={TRIP} />);
    await ui.findByText('A calm day');
    await act(async () => { scope.invalidateDiscoveryCaches(); });
    expect(ui.getByText('A calm day')).toBeTruthy();
    expect(calls).toHaveLength(1);
  });

  it('leaving retires the read in flight; reopening asks again and shows that answer', async () => {
    const held = hold();
    const gaps = jest.fn();
    const ui = await render(<DailyBriefCard tripId={TRIP} onGapDays={gaps} />);
    await asks(held, 1);
    await focus.leave();
    await held[0].answer(named('Left behind', { gapDays: ['2027-01-04'] }));
    expect(ui.queryByText('Left behind')).toBeNull();
    expect(gaps).not.toHaveBeenCalled();
    await focus.enter();
    await asks(held, 2);
    await held[1].answer(named('Reopened'));
    expect(ui.getByText('Reopened')).toBeTruthy();
  });

  it('reopening keeps the brief up while it re-checks, and retires it if access has gone', async () => {
    const held = hold();
    const ui = await render(<DailyBriefCard tripId={TRIP} />);
    await asks(held, 1);
    await held[0].answer(named('Before'));
    await focus.leave();
    await foreground(); // another screen is in front: nothing to ask for
    expect(held).toHaveLength(1);
    await focus.enter();
    await asks(held, 2);
    expect(ui.getByText('Before')).toBeTruthy();
    await held[1].answer(DENIED);
    expect(ui.queryByText('Before')).toBeNull();
  });

  it('an unmounted card reports nothing and takes back only what it gave', async () => {
    const held = hold();
    const silent = jest.fn();
    const first = await render(<DailyBriefCard tripId={TRIP} onGapDays={silent} />);
    await asks(held, 1);
    await first.unmount();
    await held[0].answer(named('Late', { gapDays: ['2027-01-04'] }));
    expect(silent).not.toHaveBeenCalled();

    const gaps = jest.fn();
    const second = await render(<DailyBriefCard tripId={TRIP} onGapDays={gaps} />);
    await asks(held, 2);
    await held[1].answer(named('Shown', { gapDays: ['2027-01-04'] }));
    await second.unmount();
    expect(gaps.mock.calls).toEqual([[['2027-01-04'], 'Hoi An'], [[], '']]);
  });
});

describe('replies out of order', () => {
  async function opened(over: Record<string, unknown> = {}) {
    const held = hold();
    const gaps = jest.fn();
    const ui = await render(<DailyBriefCard tripId={TRIP} onGapDays={gaps} />);
    await asks(held, 1);
    await held[0].answer(named('Opened', over));
    return { held, ui, gaps };
  }

  it('an older refresh cannot replace a newer foreground read', async () => {
    const { held, ui } = await opened();
    await fireEvent.press(ui.getByTestId('daily-brief-refresh'));
    await asks(held, 2);
    await foreground();
    await asks(held, 3);
    await held[2].answer(named('Newest'));
    await held[1].answer(named('Older'));
    expect(ui.getByText('Newest')).toBeTruthy();
    expect(ui.getByTestId('daily-brief-refresh').props.accessibilityState).toEqual({ disabled: false, busy: false });
  });

  it('a newer read that fails does not cost the older valid one', async () => {
    const held = hold();
    const ui = await render(<DailyBriefCard tripId={TRIP} />);
    await asks(held, 1);
    await foreground();
    await asks(held, 2);
    await held[1].answer(NETWORK_FAILURE);
    await held[0].answer(named('First answer'));
    expect(ui.getByText('First answer')).toBeTruthy();
  });

  it('an older failure does not put an error over a newer brief', async () => {
    const held = hold();
    const ui = await render(<DailyBriefCard tripId={TRIP} />);
    await asks(held, 1);
    await foreground();
    await asks(held, 2);
    await held[1].answer(named('Newer'));
    await held[0].answer(NETWORK_FAILURE);
    expect(ui.getByText('Newer')).toBeTruthy();
    expect(ui.queryByText("Could not load today's brief")).toBeNull();
  });

  it('a foreground success clears an earlier load error', async () => {
    const held = hold();
    const ui = await render(<DailyBriefCard tripId={TRIP} />);
    await asks(held, 1);
    await held[0].answer(NETWORK_FAILURE);
    expect(ui.getByText('Retry')).toBeTruthy();
    await foreground();
    await asks(held, 2);
    await held[1].answer(named('Back'));
    expect(ui.getByText('Back')).toBeTruthy();
  });

  it('a read asked before a dismissal cannot bring the suggestion back, a later one is believed', async () => {
    const { held, ui } = await opened();
    await foreground();
    await asks(held, 2);
    await fireEvent.press(ui.getByTestId('feedback-menu-rec_culture'));
    void fireEvent.press(ui.getByText('Dismiss')); // settles only when its request is answered
    await asks(held, 3);
    await held[2].answer({ status: 200, body: { ok: true } }); // the feedback signal
    await asks(held, 4);
    await held[3].answer({ status: 200, body: { ok: true, dismissed: 'rec_culture' } });
    expect(ui.queryByText('Old Town walk')).toBeNull();
    await held[1].answer(named('Asked before'));
    expect(ui.getByText('Asked before')).toBeTruthy();
    expect(ui.queryByText('Old Town walk')).toBeNull();
    await foreground();
    await asks(held, 5);
    await held[4].answer(named('Asked after'));
    expect(ui.getByText('Old Town walk')).toBeTruthy();
  });

  it('a read with no gap days takes the earlier ones back', async () => {
    const { held, gaps } = await opened({ gapDays: ['2027-01-04'] });
    await foreground();
    await asks(held, 2);
    await held[1].answer(named('Planned now', { gapDays: [] }));
    expect(gaps.mock.calls).toEqual([[['2027-01-04'], 'Hoi An'], [[], '']]);
  });
});

describe('access', () => {
  it.each([false, true])('a refusal on returning to the app removes the brief (compact: %s)', async (compact) => {
    const held = hold();
    const gaps = jest.fn();
    const ui = await render(<DailyBriefCard tripId={TRIP} compact={compact} onGapDays={gaps} />);
    await asks(held, 1);
    await held[0].answer(named('Private', { gapDays: ['2027-01-04'] }));
    await foreground();
    await asks(held, 2);
    await held[1].answer(DENIED);
    expect(ui.queryByText('Private')).toBeNull();
    expect(ui.queryByText('Old Town walk')).toBeNull();
    expect(ui.queryByText('Full Brief')).toBeNull();
    expect(ui.getByText(/only available to accepted trip members/)).toBeTruthy();
    expect(gaps).toHaveBeenLastCalledWith([], '');
  });

  it('an older success cannot restore what a refusal removed', async () => {
    const held = hold();
    const ui = await render(<DailyBriefCard tripId={TRIP} />);
    await asks(held, 1);
    await held[0].answer(named('Private'));
    await foreground();
    await asks(held, 2);
    await fireEvent.press(ui.getByTestId('daily-brief-refresh')); // busy: nothing is asked
    await foreground();
    await asks(held, 3);
    await held[2].answer(DENIED);
    await held[1].answer(named('Private, older'));
    expect(ui.queryByText(/Private/)).toBeNull();
    await asks(held, 4); // another read was out, so it asks once more; that answer stands
    await held[3].answer(DENIED);
    expect(ui.queryByText(/Private/)).toBeNull();
    expect(held).toHaveLength(4);
  });

  it('a refusal overtaken by a newer success is re-checked, not shown', async () => {
    const held = hold();
    const ui = await render(<DailyBriefCard tripId={TRIP} />);
    await asks(held, 1);
    await foreground();
    await asks(held, 2);
    await held[1].answer(named('Newer'));
    await held[0].answer(DENIED);
    expect(ui.getByText('Newer')).toBeTruthy();
    await asks(held, 3);
    await held[2].answer(DENIED);
    expect(ui.queryByText('Newer')).toBeNull();
  });

  it('a quick action refused as not_member removes the brief and ignores a dismissal still in flight', async () => {
    const held = hold();
    const handle = jest.fn(() => true);
    const ui = await render(<DailyBriefCard tripId={TRIP} onQuickAction={handle} />);
    await asks(held, 1);
    await held[0].answer(named('Private'));
    await fireEvent.press(ui.getByTestId('feedback-menu-rec_culture'));
    void fireEvent.press(ui.getByText('Dismiss')); // settles only when its request is answered
    await asks(held, 2);
    await held[1].answer({ status: 200, body: { ok: true } });
    await asks(held, 3);
    await fireEvent.press(ui.getByTestId('daily-brief-action-view_plan'));
    await asks(held, 4);
    await held[3].answer({ status: 403, body: { error: 'not_member' } });
    expect(ui.queryByText('Private')).toBeNull();
    expect(ui.queryByTestId('daily-brief-action-view_plan')).toBeNull();
    await held[2].answer({ status: 503, body: { error: 'degraded_unavailable' } });
    expect(ui.getByTestId('daily-brief-note').props.children).toBe('Only accepted trip members can do that.');
    expect(ui.queryByText(/Old Town walk/)).toBeNull();
    expect(handle).not.toHaveBeenCalled();
  });

  it('a dismissal refused as not_member removes the brief', async () => {
    serve((url, method) => (method === 'GET' ? GET_OK()
      : url.includes('/dismiss/') ? { status: 403, body: { error: 'not_member' } } : { status: 200, body: { ok: true } }));
    const ui = await render(<DailyBriefCard tripId={TRIP} />);
    await fireEvent.press(await ui.findByTestId('feedback-menu-rec_culture'));
    await fireEvent.press(ui.getByText('Dismiss'));
    await waitFor(() => expect(ui.queryByText('Old Town walk')).toBeNull());
    expect(ui.getByText(/only available to accepted trip members/)).toBeTruthy();
  });

  it('an action whose membership could not be read (503) keeps the brief', async () => {
    serve((_url, method) => (method === 'GET' ? GET_OK() : { status: 503, body: { error: 'degraded_unavailable' } }));
    const ui = await render(<DailyBriefCard tripId={TRIP} />);
    await fireEvent.press(await ui.findByTestId('daily-brief-action-view_plan'));
    expect((await ui.findByTestId('daily-brief-note')).props.children).toMatch(/Try again\.$/);
    expect(ui.getByText('Old Town walk')).toBeTruthy();
  });

  it('a refresh can retry unreadable membership and still retire a confirmed refusal', async () => {
    const held = hold();
    const ui = await render(<DailyBriefCard tripId={TRIP} />);
    await asks(held, 1);
    await held[0].answer(named('Private'));
    await fireEvent.press(ui.getByTestId('daily-brief-refresh'));
    await asks(held, 2);
    await held[1].answer(UNREADABLE);
    expect(ui.getByTestId('daily-brief-note').props.children).toMatch(/Couldn't confirm your trip access/);
    expect(ui.getByText('Private')).toBeTruthy();
    await fireEvent.press(ui.getByTestId('daily-brief-refresh'));
    await asks(held, 3);
    await held[2].answer(DENIED);
    expect(ui.queryByText('Private')).toBeNull();
    expect(ui.queryByTestId('daily-brief-action-view_plan')).toBeNull();
  });

  it('refusal, unreadable membership and a network failure stay three different things', async () => {
    const held = hold();
    const ui = await render(<DailyBriefCard tripId={TRIP} />);
    await asks(held, 1);
    await held[0].answer(named('Private'));
    await fireEvent.press(ui.getByTestId('daily-brief-refresh'));
    await asks(held, 2);
    await held[1].answer(NETWORK_FAILURE);
    expect(ui.getByTestId('daily-brief-note').props.children).toMatch(/Couldn't refresh/);
    await foreground();
    await asks(held, 3);
    await held[2].answer(UNREADABLE);
    expect(ui.getByTestId('daily-brief-note').props.children).toMatch(/Couldn't confirm your trip access/);
    expect(ui.getByText('Private')).toBeTruthy();
    await foreground();
    await asks(held, 4);
    await held[3].answer(named('Private'));
    expect(ui.queryByTestId('daily-brief-note')).toBeNull();
    await foreground();
    await asks(held, 5);
    await held[4].answer(DENIED);
    expect(ui.queryByText('Private')).toBeNull();
  });
});

describe('refresh control', () => {
  it('is its own named button, refreshes, and leaves the card as it was', async () => {
    serve((_url, method) => (method === 'GET' ? GET_OK() : GET_OK(brief({ summaryText: 'Refreshed' }))));
    const ui = await render(<DailyBriefCard tripId={TRIP} />);
    await ui.findByText('A calm day');
    const refresh = ui.getByRole('button', { name: "Refresh today's brief" });
    expectSeparateAction(refresh);
    await fireEvent.press(refresh);
    expect(await ui.findByText('Refreshed')).toBeTruthy();
    expect(ui.getByText('Old Town walk')).toBeTruthy(); // still expanded
    const toggle = ui.getByRole('button', { name: "Today's Brief, Hoi An" });
    expectSeparateAction(toggle);
    expect(toggle.props.accessibilityState).toEqual({ expanded: true });
    await fireEvent.press(toggle);
    expect(ui.queryByText('Old Town walk')).toBeNull();
    await fireEvent.press(ui.getByRole('button', { name: "Refresh today's brief" }));
    await waitFor(() => expect(calls.filter((c) => c.url.endsWith('/refresh'))).toHaveLength(2));
    expect(ui.queryByText('Old Town walk')).toBeNull(); // still collapsed
    await fireEvent.press(ui.getByTestId('daily-brief-chevron'));
    expect(ui.getByText('Old Town walk')).toBeTruthy();
  });
});
