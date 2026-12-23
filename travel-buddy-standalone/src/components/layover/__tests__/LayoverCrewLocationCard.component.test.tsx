/**
 * census-layover L132 / L166 / L277 — the crew location card.
 *
 *   - OFF on the server (`available: false`, or the route not there) draws
 *     NOTHING: no control for a capability that does not exist;
 *   - a share is Telegraph's scoped share: a label, a precision that opens on
 *     "Approximate area", a window from Telegraph's own list, and an end;
 *   - "Exact" is not offered until the SEPARATE control is on (L166), and the
 *     control starts off;
 *   - a picked plan stop's coordinates go only with venue/exact, never area;
 *   - crewmates' live shares are listed with a proximity BUCKET (L277);
 *   - "stop sharing" is one tap.
 *
 * Only `fetch` and the two auth modules beneath the real services are replaced.
 */
import React from 'react';
import { AppState } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { CREW_LOCATION_REREAD_MS, LayoverCrewLocationCard } from '../LayoverCrewLocationCard.tsx';
import { CREW_LOCATION_ANSWER_MS, shareCrewLocation, stopCrewLocation } from '../../../services/layoverCrewLocation.ts';
import { _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';

// NOTE: intentionally exhaustive — requireActual on lib/supabase.ts constructs a
// real Supabase client through SecureStoreAdapter, which needs native modules.
jest.mock('../../../lib/supabase.ts', () => ({
  supabase: { auth: { getSession: jest.fn(async () => ({ data: { session: null } })) } },
  isSupabaseConfigured: true,
}));

// NOTE: intentionally exhaustive — apiToken.ts imports lib/supabase.ts at module
// scope; a requireActual spread would defeat the mock above.
jest.mock('../../../services/apiToken.ts', () => ({
  freshToken: jest.fn(async () => 'test-token'),
}));

function jsonResponse(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

const ENDS = new Date(Date.now() + 3_600_000).toISOString();

function crewBody(over: Record<string, unknown> = {}) {
  return {
    ok: true, available: true, inCrew: true, crewId: 'crew-1', maxShareMinutes: 240, shareEndsBy: ENDS,
    preciseControl: { enabled: false }, mine: null, crewmatesWithheld: null,
    crewmates: [{
      userId: 'u-a', label: 'Night market', precision: 'venue', purpose: 'presence_in_context',
      sharedAt: new Date().toISOString(), endsAt: ENDS, position: null,
      ring: { center: { lat: 25.03, lng: 121.56 }, radiusMeters: 150 }, proximity: 'close', handle: 'ann', name: 'Ann',
    }],
    ...over,
  };
}

type Call = { url: string; method: string; body: any };

function route(handlers: { read?: () => unknown; stops?: unknown }) {
  const calls: Call[] = [];
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init?: any) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body ? JSON.parse(init.body) : null });
    if (url.endsWith('/crew/location') && method === 'GET') return jsonResponse(200, handlers.read ? handlers.read() : crewBody());
    if (url.endsWith('/stops')) return jsonResponse(200, handlers.stops ?? { stops: [], planFit: null });
    return jsonResponse(200, { ok: true });
  });
  return calls;
}

afterEach(() => { jest.restoreAllMocks(); });

describe('LayoverCrewLocationCard', () => {
  it('1. the server says the capability is off: nothing is drawn', async () => {
    const calls = route({ read: () => ({ ok: true, available: false }) });
    const { toJSON } = await render(<LayoverCrewLocationCard sessionId="sess-1" timezone="UTC" />);
    await waitFor(() => expect(calls.length).toBe(1));
    expect(screen.queryByTestId('layover-crew-location')).toBeNull();
    expect(toJSON()).toBeNull();
  });

  it('2. lists a crewmate\'s live share with its end and a proximity bucket — never a distance', async () => {
    route({});
    await render(<LayoverCrewLocationCard sessionId="sess-1" timezone="UTC" />);
    await waitFor(() => expect(screen.getByTestId('layover-crew-location-mate-u-a')).toBeTruthy());
    expect(screen.getByText(/Night market/)).toBeTruthy();
    expect(screen.getByText(/Ann is close by/)).toBeTruthy();
    expect(screen.queryByText(/\d+ m\b/)).toBeNull();
  });

  it('3. "Exact" is not offered while the separate control is off, and the control starts off', async () => {
    route({});
    await render(<LayoverCrewLocationCard sessionId="sess-1" timezone="UTC" />);
    await waitFor(() => expect(screen.getByTestId('layover-crew-location-share-open')).toBeTruthy());
    expect(screen.getByTestId('layover-crew-location-precise-switch').props.value).toBe(false);
    await fireEvent.press(screen.getByTestId('layover-crew-location-share-open'));
    await waitFor(() => expect(screen.getByTestId('layover-crew-location-precision-area')).toBeTruthy());
    expect(screen.getByTestId('layover-crew-location-precision-area').props.accessibilityState.selected).toBe(true);
    expect(screen.getByTestId('layover-crew-location-precision-venue')).toBeTruthy();
    expect(screen.queryByTestId('layover-crew-location-precision-exact')).toBeNull();
  });

  it('4. turning the control on is its own PUT, and Exact appears only once the server says it is on', async () => {
    let enabled = false;
    const calls = route({ read: () => crewBody({ preciseControl: { enabled } }) });
    await render(<LayoverCrewLocationCard sessionId="sess-1" timezone="UTC" />);
    await waitFor(() => expect(screen.getByTestId('layover-crew-location-precise-switch')).toBeTruthy());
    enabled = true;
    await fireEvent(screen.getByTestId('layover-crew-location-precise-switch'), 'valueChange', true);
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT' && c.url.endsWith('/crew/location/precise-control'))).toBe(true));
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ enabled: true });
    await waitFor(() => expect(screen.getByTestId('layover-crew-location-precise-switch').props.value).toBe(true));
    await fireEvent.press(screen.getByTestId('layover-crew-location-share-open'));
    await waitFor(() => expect(screen.getByTestId('layover-crew-location-precision-exact')).toBeTruthy());
  });

  it('5. a share sends a label, the precision, and an end inside the server ceiling — no coordinate at area', async () => {
    const calls = route({ stops: { stops: [{ id: 'st-1', title: 'Night market', lat: 25.03, lng: 121.56, insideAirport: false }], planFit: null } });
    await render(<LayoverCrewLocationCard sessionId="sess-1" timezone="UTC" />);
    await waitFor(() => expect(screen.getByTestId('layover-crew-location-share-open')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('layover-crew-location-share-open'));
    await waitFor(() => expect(screen.getByTestId('layover-crew-location-pick-st-1')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('layover-crew-location-pick-st-1'));
    await fireEvent.press(screen.getByTestId('layover-crew-location-duration-60'));
    const before = Date.now();
    await fireEvent.press(screen.getByTestId('layover-crew-location-send'));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.url).toMatch(/\/api\/airport\/sessions\/sess-1\/crew\/location$/);
    expect(post.body.label).toBe('Night market');
    expect(post.body.precision).toBe('area');
    expect(post.body.lat).toBeUndefined();
    const ends = Date.parse(post.body.expiresAt);
    expect(ends - before).toBeGreaterThan(59 * 60_000);
    expect(ends - before).toBeLessThanOrEqual(60 * 60_000 + 5_000);
  });

  it('6. at venue precision the picked stop\'s coordinates go with it', async () => {
    const calls = route({ stops: { stops: [{ id: 'st-1', title: 'Night market', lat: 25.03, lng: 121.56, insideAirport: false }], planFit: null } });
    await render(<LayoverCrewLocationCard sessionId="sess-1" timezone="UTC" />);
    await waitFor(() => expect(screen.getByTestId('layover-crew-location-share-open')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('layover-crew-location-share-open'));
    await waitFor(() => expect(screen.getByTestId('layover-crew-location-pick-st-1')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('layover-crew-location-pick-st-1'));
    await fireEvent.press(screen.getByTestId('layover-crew-location-precision-venue'));
    await fireEvent.press(screen.getByTestId('layover-crew-location-send'));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.body).toMatchObject({ precision: 'venue', lat: 25.03, lng: 121.56 });
  });

  it('7. my live share shows its end, and stopping it is one DELETE', async () => {
    const calls = route({ read: () => crewBody({ mine: { userId: 'me', label: 'Gate B12', precision: 'area', sharedAt: new Date().toISOString(), endsAt: ENDS, position: null, ring: null, proximity: null } }) });
    await render(<LayoverCrewLocationCard sessionId="sess-1" timezone="UTC" />);
    await waitFor(() => expect(screen.getByTestId('layover-crew-location-mine')).toBeTruthy());
    expect(screen.getByText(/Gate B12/)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('layover-crew-location-stop'));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE')).toBe(true));
  });

  it('8. withheld crewmates are said to be withheld, not shown as nobody sharing', async () => {
    route({ read: () => crewBody({ crewmates: [], crewmatesWithheld: 'blocks_unreadable' }) });
    await render(<LayoverCrewLocationCard sessionId="sess-1" timezone="UTC" />);
    await waitFor(() => expect(screen.getByTestId('layover-crew-location-withheld')).toBeTruthy());
    expect(screen.queryByText(/Nobody else in your crew is sharing/)).toBeNull();
  });

  it('9a. an unreadable FIRST read draws nothing: the server never said the feature is on or that this traveller is in a crew', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(503, { error: 'degraded_unavailable', message: 'x' }));
    const { toJSON } = await render(<LayoverCrewLocationCard sessionId="sess-1" timezone="UTC" />);
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(toJSON()).toBeNull());
    expect(screen.queryByTestId('layover-crew-location-unavailable')).toBeNull();
  });

  it('9b. a refresh that gets no answer keeps what was read, my own share and its Stop included, and says so', async () => {
    let status = 200;
    const mine = { userId: 'me', label: 'Gate B12', precision: 'area', sharedAt: new Date().toISOString(), endsAt: ENDS, position: null, ring: null, proximity: null };
    jest.spyOn(globalThis, 'fetch').mockImplementation(async () => (
      status === 200 ? jsonResponse(200, crewBody({ mine })) : jsonResponse(status, { error: 'x', message: 'x' })
    ));
    const seen: any[] = [];
    const card = (key: number) => <LayoverCrewLocationCard sessionId="sess-1" timezone="UTC" refreshKey={key} onRead={(r) => { seen.push(r); }} />;
    const { rerender } = await render(card(0));
    await waitFor(() => expect(screen.getByTestId('layover-crew-location-stop')).toBeTruthy());
    status = 503;
    await rerender(card(1));
    await waitFor(() => expect(screen.getByTestId('layover-crew-location-stale')).toBeTruthy());
    expect(screen.getByTestId('layover-crew-location-stop')).toBeTruthy();
    expect(screen.getByTestId('layover-crew-location-mate-u-a')).toBeTruthy();
    expect(seen).toHaveLength(1); // the map keeps what it was given
    status = 403;
    await rerender(card(2));
    await waitFor(() => expect(screen.getByTestId('layover-crew-location-unavailable')).toBeTruthy());
    expect(screen.queryByTestId('layover-crew-location-mate-u-a')).toBeNull();
    expect(seen[1].ok).toBe(false);
  });

  it('9c. after a stop that worked, an unanswered refresh does not go on saying that I share', async () => {
    let stopped = false;
    const mine = { userId: 'me', label: 'Gate B12', precision: 'area', sharedAt: new Date().toISOString(), endsAt: ENDS, position: null, ring: null, proximity: null };
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      if (init?.method === 'DELETE') { stopped = true; return jsonResponse(200, { ok: true }); }
      return stopped ? jsonResponse(503, { error: 'degraded_unavailable', message: 'x' }) : jsonResponse(200, crewBody({ mine }));
    });
    await render(<LayoverCrewLocationCard sessionId="sess-1" timezone="UTC" />);
    await waitFor(() => expect(screen.getByTestId('layover-crew-location-stop')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('layover-crew-location-stop'));
    await waitFor(() => expect(screen.getByTestId('layover-crew-location-unavailable')).toBeTruthy());
    expect(screen.queryByText(/You are sharing/)).toBeNull();
  });
});

describe('LayoverCrewLocationCard — the read it lands is the read the map gets', () => {
  it('10. onRead receives each landed read, and an inline handler does not cause a re-read loop', async () => {
    const calls = route({});
    const seen: unknown[] = [];
    await render(<LayoverCrewLocationCard sessionId="sess-1" timezone="UTC" onRead={(r) => { seen.push(r); }} />);
    await waitFor(() => expect(seen.length).toBe(1));
    expect((seen[0] as any).inCrew).toBe(true);
    expect((seen[0] as any).crewmates[0].userId).toBe('u-a');
    expect(calls.filter((c) => c.method === 'GET').length).toBe(1);
  });
});

describe('LayoverCrewLocationCard — a share leaves the card and the map when it is over (D42-7)', () => {
  let onAppState: ((state: string) => void) | null = null;
  beforeEach(() => {
    jest.useFakeTimers();
    onAppState = null;
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, cb: (state: string) => void) => {
      onAppState = cb;
      return { remove: () => { onAppState = null; } };
    }) as any);
  });
  afterEach(() => { jest.useRealTimers(); });

  const mate = (over: Record<string, unknown> = {}) => ({ ...(crewBody().crewmates as any[])[0], ...over });
  const inMs = (ms: number) => new Date(Date.now() + ms).toISOString();
  const later = async (ms: number) => { await act(async () => { await jest.advanceTimersByTimeAsync(ms); }); };
  const reads = (calls: Call[]) => calls.filter((c) => c.method === 'GET' && c.url.endsWith('/crew/location')).length;

  async function mount(read: () => unknown) {
    const calls = route({ read });
    const seen: any[] = [];
    const view = await render(<LayoverCrewLocationCard sessionId="sess-1" timezone="UTC" onRead={(r) => { seen.push(r); }} />);
    await later(0);
    return { calls, seen, view, last: () => seen[seen.length - 1] };
  }

  it('11. at its own end a share leaves the card and the map, without a read, and the others stay', async () => {
    const body = crewBody({ crewmates: [mate({ endsAt: inMs(30_000) }), mate({ userId: 'u-b', name: 'Bo', endsAt: inMs(3_600_000) })] });
    const { calls, last } = await mount(() => body);
    expect(screen.getByTestId('layover-crew-location-mate-u-a')).toBeTruthy();
    await later(31_000);
    expect(screen.queryByTestId('layover-crew-location-mate-u-a')).toBeNull();
    expect(screen.getByTestId('layover-crew-location-mate-u-b')).toBeTruthy();
    expect(last().crewmates.map((c: any) => c.userId)).toEqual(['u-b']);
    expect(reads(calls)).toBe(1);
  });

  it('12. my own share stops being shown as running at its end', async () => {
    const mine = mate({ userId: 'u-me', endsAt: inMs(30_000) });
    await mount(() => crewBody({ mine, crewmates: [] }));
    expect(screen.getByTestId('layover-crew-location-mine')).toBeTruthy();
    await later(31_000);
    expect(screen.queryByTestId('layover-crew-location-mine')).toBeNull();
  });

  it('13. a share stopped by the crewmate is gone after the next interval read', async () => {
    let body = crewBody();
    const { calls, last } = await mount(() => body);
    expect(last().crewmates).toHaveLength(1);
    body = crewBody({ crewmates: [] });
    await later(CREW_LOCATION_REREAD_MS + 1);
    expect(reads(calls)).toBe(2);
    expect(screen.queryByTestId('layover-crew-location-mate-u-a')).toBeNull();
    expect(last().crewmates).toEqual([]);
  });

  it('14. in the background it does not read; coming back it reads at once', async () => {
    const { calls } = await mount(() => crewBody());
    await act(async () => { onAppState?.('background'); });
    await later(CREW_LOCATION_REREAD_MS * 3);
    expect(reads(calls)).toBe(1);
    await act(async () => { onAppState?.('active'); });
    await later(0);
    expect(reads(calls)).toBe(2);
  });

  it('15. a capability that is off is not polled', async () => {
    const { calls } = await mount(() => ({ ok: true, available: false }));
    await later(CREW_LOCATION_REREAD_MS * 3);
    expect(reads(calls)).toBe(1);
  });

  it('15b. without an answer for two minutes, the crewmates leave the card and the map', async () => {
    let down = false;
    const { last } = await mount(() => { if (down) throw new Error('offline'); return crewBody(); });
    down = true;
    await later(CREW_LOCATION_REREAD_MS + 1);
    expect(screen.getByTestId('layover-crew-location-mate-u-a')).toBeTruthy();
    await later(CREW_LOCATION_REREAD_MS + 1);
    expect(screen.queryByTestId('layover-crew-location-mate-u-a')).toBeNull();
    expect(last().ok).toBe(false);
  });

  const mine = () => mate({ userId: 'u-me', label: 'Gate B12', precision: 'area', position: null, ring: null, endsAt: inMs(3 * 3_600_000) });
  const exact = () => mate({ precision: 'exact', position: { lat: 1, lng: 2 }, ring: null, endsAt: inMs(3 * 3_600_000) });
  const never = () => new Promise<never>(() => {});
  /** The first read is answered; every later request to `silent` methods stays open. */
  async function openThenSilent(first: unknown, silent = ['GET', 'POST', 'PUT', 'DELETE']) {
    const seen: any[] = [], sent: string[] = [], signals: AbortSignal[] = [];
    let answered = false;
    jest.spyOn(globalThis, 'fetch').mockImplementation((_url: any, init?: any) => {
      const method = init?.method ?? 'GET';
      sent.push(method);
      if (method === 'GET' && !answered) { answered = true; return Promise.resolve(jsonResponse(200, first)); }
      if (init?.signal) signals.push(init.signal);
      return silent.includes(method) ? never() : Promise.resolve(jsonResponse(200, method === 'GET' ? first : { ok: true }));
    });
    const card = (key: number) => <LayoverCrewLocationCard sessionId="sess-1" timezone="UTC" refreshKey={key} onRead={(r) => { seen.push(r); }} />;
    const view = await render(card(0));
    await later(0);
    return { sent, signals, view, card, last: () => seen[seen.length - 1] };
  }

  it('15c. a read that never ends is said to have failed, and after two minutes the exact position is gone from the card and the map', async () => {
    const { last, signals } = await openThenSilent(crewBody({ crewmates: [exact()] }));
    expect(last().crewmates[0].position).toEqual({ lat: 1, lng: 2 });
    await later(CREW_LOCATION_REREAD_MS + CREW_LOCATION_ANSWER_MS + 1);
    expect(screen.getByTestId('layover-crew-location-stale')).toBeTruthy();
    expect(signals[0].aborted).toBe(true);
    await later(120_000 - CREW_LOCATION_REREAD_MS - CREW_LOCATION_ANSWER_MS);
    expect(screen.queryByTestId('layover-crew-location-mate-u-a')).toBeNull();
    expect(last().ok).toBe(false);
  });

  it('15d. asking again and again does not keep a position either', async () => {
    const { last, view, card } = await openThenSilent(crewBody({ crewmates: [exact()] }));
    for (let i = 1; i <= 12; i += 1) { await view.rerender(card(i)); await later(10_001); }
    expect(screen.queryByTestId('layover-crew-location-mate-u-a')).toBeNull();
    expect(last().ok).toBe(false);
  });

  it('15e. when the answers have gone, the Stop of my own share stays, and it can be pressed again after no answer', async () => {
    const { sent } = await openThenSilent(crewBody({ mine: mine(), crewmates: [exact()] }));
    await later(130_000);
    expect(screen.queryByTestId('layover-crew-location-mate-u-a')).toBeNull();
    expect(screen.getByText('You may still be sharing your location with the crew.')).toBeTruthy();
    for (const presses of [1, 2]) {
      await fireEvent.press(screen.getByTestId('layover-crew-location-stop'));
      await later(CREW_LOCATION_ANSWER_MS + 1);
      expect(sent.filter((m) => m === 'DELETE')).toHaveLength(presses);
      expect(screen.getByTestId('layover-crew-location-notice')).toBeTruthy();
    }
  });

  it('15f. Stop does not wait for another change that is on its way, and then nothing says that I share', async () => {
    const { sent } = await openThenSilent(crewBody({ mine: mine(), crewmates: [] }), ['GET', 'PUT']);
    await fireEvent(screen.getByTestId('layover-crew-location-precise-switch'), 'valueChange', true);
    await fireEvent.press(screen.getByTestId('layover-crew-location-stop'));
    await later(0);
    expect(sent).toEqual(['GET', 'PUT', 'DELETE', 'GET']);
    expect(screen.queryByText(/sharing: Gate B12|may still be sharing/)).toBeNull();
    await later(CREW_LOCATION_ANSWER_MS * 2);
    expect(screen.queryByTestId('layover-crew-location-stop')).toBeNull();
  });

  it('15g. a share that got no answer may run: it can be stopped, although no read says so', async () => {
    const { sent } = await openThenSilent(crewBody(), ['GET', 'POST']);
    await fireEvent.press(screen.getByTestId('layover-crew-location-share-open'));
    await later(0);
    await fireEvent.changeText(screen.getByTestId('layover-crew-location-label'), 'Gate B12');
    await fireEvent.press(screen.getByTestId('layover-crew-location-send'));
    await later(CREW_LOCATION_ANSWER_MS + 1);
    expect(screen.getByTestId('layover-crew-location-notice').props.children).toMatch(/may or may not have been saved/);
    await fireEvent.press(screen.getByTestId('layover-crew-location-stop'));
    await later(0);
    expect(sent.filter((m) => m === 'DELETE')).toHaveLength(1);
    expect(screen.queryByTestId('layover-crew-location-may-share')).toBeNull();
  });

  it('15h. after signing out nothing stays, on the card or the map, although no answer comes and a memory is stored', async () => {
    setDiscoveryViewerFromSession('me');
    try {
      const { last } = await openThenSilent(crewBody({ mine: mine(), crewmates: [exact()] }), []);
      expect(last().ok).toBe(true);
      jest.spyOn(globalThis, 'fetch').mockImplementation(() => never());
      await act(async () => { setDiscoveryViewerFromSession(null); });
      await later(0);
      expect(last().ok).toBe(false);
      expect(screen.queryByText(/Night market|Gate B12/)).toBeNull();
      jest.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(401, { error: 'unauthenticated' }));
      await act(async () => { setDiscoveryViewerFromSession('other'); });
      await later(0);
      expect(screen.queryByText(/Night market|Gate B12/)).toBeNull();
    } finally { _resetDiscoveryViewerScopeForTests(); }
  });

  it.each([
    ['the connection breaks', async () => { throw new TypeError('Network request failed'); }],
    ['the answer breaks off', async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('cut'); } })],
    ['a gateway gives up', async () => ({ ok: false, status: 504, json: async () => { throw new SyntaxError('html'); } })],
  ])('15i. a share or a stop that was sent and may have arrived is never said to have changed nothing: %s', async (_what, broken) => {
    jest.spyOn(globalThis, 'fetch').mockImplementation(broken as any);
    const input = { label: 'Gate B12', precision: 'area' as const, expiresAt: ENDS };
    for (const out of [await shareCrewLocation('sess-1', input), await stopCrewLocation('sess-1')])
      expect(out).toEqual({ ok: false, reason: 'unreachable', message: 'Portava did not answer, so this may or may not have been saved. Please try again.' });
  });

  it('16. taken off the screen, the card withdraws what it gave the map', async () => {
    const { last, view } = await mount(() => crewBody());
    expect(last().ok).toBe(true);
    await act(async () => { view.unmount(); });
    expect(last().ok).toBe(false);
  });

  it('17. a response arriving after unmount cannot repopulate the map', async () => {
    let respond!: (value: unknown) => void;
    const pending = new Promise<unknown>((resolve) => { respond = resolve; });
    const { last, view, seen } = await mount(() => pending);
    expect(seen).toHaveLength(0);
    await act(async () => { view.unmount(); });
    expect(last().ok).toBe(false);
    respond(crewBody());
    await later(0);
    expect(seen).toHaveLength(1);
    expect(last().ok).toBe(false);
  });
});
