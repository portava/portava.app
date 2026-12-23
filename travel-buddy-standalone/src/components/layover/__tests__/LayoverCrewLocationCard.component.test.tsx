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

import { CREW_LOCATION_LATE_READ_MS, CREW_LOCATION_REREAD_MS, LayoverCrewLocationCard } from '../LayoverCrewLocationCard.tsx';
import { CREW_LOCATION_ANSWER_MS, shareCrewLocation, stopCrewLocation } from '../../../services/layoverCrewLocation.ts';
import { freshToken } from '../../../services/apiToken.ts';
import { _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { clearLayoverOfflineStorage } from '../../../lib/layoverOfflineStorage.ts';
import { _forgetShareMemoryForTests } from '../crewShareMemory.ts';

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

  it('8b. one share that could not be checked is told beside the ones that are shown', async () => {
    route({ read: () => crewBody({ crewmatesWithheld: 'share_unchecked' }) });
    await render(<LayoverCrewLocationCard sessionId="withheld-1" timezone="UTC" />);
    expect(await screen.findByTestId('layover-crew-location-mate-u-a')).toBeTruthy();
    expect(screen.getByTestId('layover-crew-location-withheld').props.children).toBe('Some crewmates’ locations could not be checked just now, so they are not shown.');
    expect(screen.queryByText(/Nobody else/)).toBeNull();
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
    ['a gateway gives up in JSON', async () => jsonResponse(502, { status: 'error', message: 'Application failed to respond' })],
  ])('15i. a share or a stop that was sent and may have arrived is never said to have changed nothing: %s', async (_what, broken) => {
    jest.spyOn(globalThis, 'fetch').mockImplementation(broken as any);
    const input = { label: 'Gate B12', precision: 'area' as const, expiresAt: ENDS };
    for (const out of [await shareCrewLocation('sess-1', input), await stopCrewLocation('sess-1')])
      expect(out).toEqual({ ok: false, reason: 'unreachable', message: 'Portava did not answer, so this may or may not have been saved. Please try again.' });
  });

  // the phone's clock is wrong; the server's answers are right.
  it('15j. a phone clock that runs ahead does not take my own Stop away while the server returns the share', async () => {
    const { calls, last } = await mount(() => crewBody({ mine: { ...mine(), endsAt: inMs(-30 * 60_000) }, crewmates: [mate({ endsAt: inMs(-30 * 60_000) })] }));
    expect(screen.queryByTestId('layover-crew-location-share-open')).toBeNull();
    expect(screen.getByText(/You (are|may still be) sharing/)).toBeTruthy();
    expect(last().crewmates).toEqual([]); // of somebody else nothing stays past the end that is known
    await fireEvent.press(screen.getByTestId('layover-crew-location-stop'));
    await later(0);
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(1);
  });

  it('15k. my Stop stays when the phone passes the end and the server still returns the share, and goes when it does not', async () => {
    const end = inMs(30_000);
    let runs = true;
    const { calls } = await mount(() => crewBody({ mine: runs ? { ...mine(), endsAt: end } : null, crewmates: [] }));
    expect(screen.getByTestId('layover-crew-location-mine')).toBeTruthy();
    await later(33_000);
    expect(reads(calls)).toBe(2); // asked at the end, not a minute later
    expect(screen.getByTestId('layover-crew-location-stop')).toBeTruthy();
    runs = false;
    await later(CREW_LOCATION_REREAD_MS);
    expect(screen.queryByTestId('layover-crew-location-stop')).toBeNull();
    expect(screen.getByTestId('layover-crew-location-share-open')).toBeTruthy();
  });

  it.each([['ahead', -2], ['behind', 2]])('15l. the seconds the server says are left count, not a phone clock that runs %s', async (_way, hours) => {
    const endsAt = inMs(hours * 3_600_000 + 30_000);
    const share = { endsAt, secondsRemaining: 30 };
    let over = false;
    const { calls, last } = await mount(() => (over ? crewBody({ crewmates: [] }) : crewBody({ mine: { ...mine(), ...share }, crewmates: [mate(share)] })));
    expect(screen.getByTestId('layover-crew-location-mine')).toBeTruthy();
    expect(last().crewmates).toHaveLength(1);
    over = true;
    await later(30_100);
    expect(reads(calls)).toBe(1);
    expect(screen.queryByTestId('layover-crew-location-mate-u-a')).toBeNull();
    expect(last().crewmates).toEqual([]);
    expect(screen.queryByTestId('layover-crew-location-mine')).toBeNull();
    await later(2_000);
    expect(screen.queryByTestId('layover-crew-location-stop')).toBeNull();
  });

  it('15m. without any answer my Stop stays until no share can run any more, also when the phone clock jumps ahead', async () => {
    const { sent } = await openThenSilent(crewBody({ mine: { ...mine(), secondsRemaining: 3_600 }, crewmates: [] }));
    jest.setSystemTime(Date.now() + 5 * 3_600_000);
    await later(130_000);
    expect(screen.getByTestId('layover-crew-location-stop')).toBeTruthy();
    await later(3_600_000);
    expect(screen.queryByTestId('layover-crew-location-stop')).toBeNull();
    expect(sent).not.toContain('DELETE');
  });

  /** Every change is lost on its way back; reads are answered from `state`. */
  async function lostChanges(state: { mine: unknown; enabled?: boolean; down?: boolean }) {
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (url: any, init?: any) => {
      if ((init?.method ?? 'GET') !== 'GET' || state.down) throw new TypeError('Network request failed');
      return jsonResponse(200, String(url).endsWith('/stops') ? { stops: [] } : crewBody({ mine: state.mine, crewmates: [], preciseControl: { enabled: state.enabled === true }, lateWriteSeconds: 30 }));
    });
    await render(<LayoverCrewLocationCard sessionId="sess-1" timezone="UTC" />);
    await later(0);
  }
  const LATE_MS = 45_000; // the 30 seconds the server names, and 15 for what is still on its way
  const press = async (id: string) => { await fireEvent.press(screen.getByTestId(id)); await later(0); };
  const notice = () => screen.queryByTestId('layover-crew-location-notice')?.props.children;

  it('15n. a Stop whose answer was lost: the next answered read says how it went', async () => {
    const state = { mine: mine() as unknown, down: false };
    await lostChanges(state);
    state.down = true;
    await press('layover-crew-location-stop');
    expect(notice()).toMatch(/may or may not have been saved/); // no read has answered yet
    state.down = false;
    await later(CREW_LOCATION_REREAD_MS + 1);
    expect(notice()).toBe('You are still sharing. Please press Stop again.');
    state.mine = null;
    await later(CREW_LOCATION_REREAD_MS + 1);
    expect(notice()).toBeUndefined();
    expect(screen.getByTestId('layover-crew-location-share-open')).toBeTruthy();
  });

  it('15o. a share whose answer was lost: not saved is said, saved is shown and the form closes', async () => {
    const state = { mine: null as unknown };
    await lostChanges(state);
    await press('layover-crew-location-share-open');
    await fireEvent.changeText(screen.getByTestId('layover-crew-location-label'), 'Gate B12');
    await press('layover-crew-location-send');
    expect(notice()).toMatch(/may or may not have been saved/); // it can still arrive
    expect(screen.getByTestId('layover-crew-location-stop')).toBeTruthy();
    await later(LATE_MS + CREW_LOCATION_LATE_READ_MS);
    expect(notice()).toBe('Your location is not being shared. Please try again.');
    expect(screen.queryByTestId('layover-crew-location-stop')).toBeNull();
    expect(screen.getByTestId('layover-crew-location-label').props.value).toBe('Gate B12');
    state.mine = mine();
    await press('layover-crew-location-send');
    expect(screen.getByTestId('layover-crew-location-mine')).toBeTruthy();
    expect(notice()).toBeUndefined();
    state.mine = null;
    await later(CREW_LOCATION_REREAD_MS + 1);
    expect(screen.queryByTestId('layover-crew-location-sheet')).toBeNull();
  });

  it('15p. the exact switch whose answer was lost: gone when it was saved, said when it was not', async () => {
    const state = { mine: null, enabled: false };
    await lostChanges(state);
    const turnOn = async () => { await fireEvent(screen.getByTestId('layover-crew-location-precise-switch'), 'valueChange', true); await later(0); };
    await turnOn();
    expect(notice()).toMatch(/may or may not have been saved/); // it can still arrive
    await later(LATE_MS + CREW_LOCATION_LATE_READ_MS);
    expect(notice()).toBe('Your setting for exact location was not changed. Please try again.');
    state.enabled = true;
    await turnOn();
    expect(notice()).toBeUndefined();
  });

  it('15q. a read does not take away a refusal, and without a sign-in the card uses its own words', async () => {
    setDiscoveryViewerFromSession('me');
    try {
      let refuse = { status: 409, body: { error: 'conflict', reason: 'x', message: 'Refused for a reason.' } };
      jest.spyOn(globalThis, 'fetch').mockImplementation(async (_url: any, init?: any) => (
        init?.method === 'DELETE' ? jsonResponse(refuse.status, refuse.body) : jsonResponse(200, crewBody({ mine: mine(), crewmates: [] }))));
      await render(<LayoverCrewLocationCard sessionId="sess-1" timezone="UTC" />);
      await later(0);
      await press('layover-crew-location-stop');
      await later(CREW_LOCATION_REREAD_MS + 1);
      expect(notice()).toBe('Refused for a reason.');
      refuse = { status: 401, body: { error: 'unauthenticated', reason: undefined as never, message: 'Missing or malformed Authorization header' } };
      jest.mocked(freshToken).mockResolvedValueOnce(null as never);
      await press('layover-crew-location-stop');
      expect(notice()).toBe('Could not check your sign-in, so nothing was changed. Please try again.');
      expect(screen.getByTestId('layover-crew-location-stop')).toBeTruthy();
    } finally { _resetDiscoveryViewerScopeForTests(); }
  });

  /** The app gets no answer to a share; the server saves it `savedAfter` ms after it was sent, or never. */
  async function slowShare(savedAfter: number | null, over: Record<string, unknown> = { lateWriteSeconds: 30 }) {
    const server = { mine: null as unknown };
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (url: any, init?: any) => {
      if (init?.method === 'POST') {
        if (savedAfter !== null) setTimeout(() => { server.mine = { ...mine(), secondsRemaining: 3_600 }; }, savedAfter);
        return new Promise<Response>(() => {});
      }
      if (init?.method === 'DELETE') { server.mine = null; return jsonResponse(200, { ok: true }); }
      return jsonResponse(200, String(url).endsWith('/stops') ? { stops: [] } : crewBody({ mine: server.mine, crewmates: [], ...over }));
    });
    await render(<LayoverCrewLocationCard sessionId="sess-1" timezone="UTC" />);
    await later(0);
    await press('layover-crew-location-share-open');
    await fireEvent.changeText(screen.getByTestId('layover-crew-location-label'), 'Gate B12');
    await press('layover-crew-location-send');
    return server;
  }

  it('15r. a share saved after the app gave up is never said not to run, keeps its Stop, and is shown some seconds later', async () => {
    const server = await slowShare(CREW_LOCATION_ANSWER_MS + 2_000);
    await later(CREW_LOCATION_ANSWER_MS + 100);
    for (let second = 0; second < 2 + CREW_LOCATION_LATE_READ_MS / 1000; second += 1) {
      expect(notice() ?? '').not.toMatch(/not being shared/);
      expect(screen.getByTestId('layover-crew-location-stop')).toBeTruthy();
      await later(1_000);
    }
    expect(server.mine).not.toBeNull();
    expect(screen.getByTestId('layover-crew-location-mine')).toBeTruthy();
    expect(notice()).toBeUndefined();
    expect(screen.queryByTestId('layover-crew-location-sheet')).toBeNull();
  });

  it.each([['named by the server', { lateWriteSeconds: 30 }, 45_000], ['of an older server, five minutes', {}, 300_000]])(
    '15s. "not being shared" is said only when the share can no longer arrive: the limit %s', async (_what, over, limit) => {
      await slowShare(null, over);
      await later(CREW_LOCATION_ANSWER_MS + limit - 100);
      expect(notice()).toMatch(/may or may not have been saved/);
      expect(screen.getByTestId('layover-crew-location-stop')).toBeTruthy();
      await later(CREW_LOCATION_LATE_READ_MS * 2);
      expect(notice()).toBe('Your location is not being shared. Please try again.');
      expect(screen.queryByTestId('layover-crew-location-stop')).toBeNull();
    });

  it.each([['arrives', 20_000], ['does not arrive', null]])('15t. Stop was answered while an earlier share may still arrive: that is said, and the share %s', async (_what, savedAfter) => {
    await slowShare(savedAfter);
    await later(CREW_LOCATION_ANSWER_MS + 100);
    await press('layover-crew-location-stop');
    expect(notice()).toMatch(/^Sharing was stopped\. Your earlier request to share had no answer and may still arrive/);
    expect(screen.queryByTestId('layover-crew-location-may-share')).toBeNull();
    await later(11_000);
    if (savedAfter === null) {
      expect(notice()).toMatch(/^Sharing was stopped/);
      await later(LATE_MS);
      expect(notice()).toBeUndefined();
      return;
    }
    expect(notice()).toBe('You are sharing, although you pressed Stop. Your earlier request to share may have arrived after that. If you do not want to share, please press Stop again.');
    await press('layover-crew-location-stop');
    expect(notice()).toMatch(STOPPED); // that share may have come from another phone
    await later(LATE_MS + CREW_LOCATION_LATE_READ_MS);
    expect(notice()).toBeUndefined();
    expect(screen.queryByTestId('layover-crew-location-stop')).toBeNull();
  });

  it('15u. a share sends its length to a server that takes it, and an older server is not sent a field it would refuse', async () => {
    for (const [over, minutes] of [[{ acceptsMinutes: true }, 60], [{}, undefined]] as const) {
      const calls = route({ read: () => crewBody(over) });
      const view = await render(<LayoverCrewLocationCard sessionId="sess-1" timezone="UTC" />);
      await later(0);
      await press('layover-crew-location-share-open');
      await fireEvent.changeText(screen.getByTestId('layover-crew-location-label'), 'Gate B12');
      await press('layover-crew-location-send');
      const { body } = calls.find((c) => c.method === 'POST')!;
      expect(body.minutes).toBe(minutes);
      expect('minutes' in body).toBe(minutes !== undefined);
      expect(typeof body.expiresAt).toBe('string'); // for a server in between that does not know the length
      await act(async () => { view.unmount(); });
      jest.mocked(globalThis.fetch).mockRestore();
    }
  });

  /** Answers reads from `mine` and `enabled`; `change` answers everything else. */
  async function open(change: (method: string) => Promise<Response>, state: { mine: unknown; enabled?: boolean }, sessionId = 'sess-1') {
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (url: any, init?: any) => {
      const method = init?.method ?? 'GET';
      if (method !== 'GET') return change(method);
      return jsonResponse(200, String(url).endsWith('/stops') ? { stops: [] } : crewBody({ mine: state.mine, crewmates: [], preciseControl: { enabled: state.enabled === true }, lateWriteSeconds: 30 }));
    });
    const view = await render(<LayoverCrewLocationCard sessionId={sessionId} timezone="UTC" />);
    await later(0);
    return view;
  }
  const write = async (text = 'Gate B12') => {
    await press('layover-crew-location-share-open');
    await fireEvent.changeText(screen.getByTestId('layover-crew-location-label'), text);
    await press('layover-crew-location-send');
  };
  const running = (over: Record<string, unknown> = {}) => ({ ...mine(), secondsRemaining: 3_600, ...over });
  const UNSURE = 'Portava could not confirm this, so it may or may not have been saved. Check it before you try again.';
  const unconfirmed = () => jsonResponse(503, { error: 'degraded_unavailable', reason: 'write_unconfirmed', message: UNSURE });

  it('15v. the server could not confirm a share: Stop is there at once, the card reads again, and only the limit makes it a no', async () => {
    const state = { mine: null as unknown };
    await open(async () => unconfirmed(), state);
    await write();
    expect(notice()).toBe(UNSURE);
    expect(screen.getByTestId('layover-crew-location-stop')).toBeTruthy();
    state.mine = running();
    await later(CREW_LOCATION_LATE_READ_MS);
    expect(screen.getByTestId('layover-crew-location-mine')).toBeTruthy();
    expect(notice()).toBeUndefined();
  });

  it('15w. the exact switch and Stop, when the server could not confirm them: a read decides', async () => {
    const state = { mine: running() as unknown, enabled: false };
    await open(async () => unconfirmed(), state);
    await fireEvent(screen.getByTestId('layover-crew-location-precise-switch'), 'valueChange', true); await later(0);
    expect(notice()).toBe(UNSURE);
    state.enabled = true;
    await later(CREW_LOCATION_LATE_READ_MS);
    expect(notice()).toBeUndefined();
    expect(screen.getByTestId('layover-crew-location-precise-switch').props.value).toBe(true);
    state.mine = null;
    await press('layover-crew-location-stop');
    expect(notice()).toBeUndefined();
    expect(screen.queryByTestId('layover-crew-location-stop')).toBeNull();
  });

  it.each(['share', 'exact switch', 'stop'])('15x. "%s was refused" goes once a read shows that it was done, and not before', async (what) => {
    const state = { mine: what === 'stop' ? running() as unknown : null, enabled: false };
    await open(async () => jsonResponse(503, { error: 'degraded_unavailable', message: 'That was not saved.' }), state);
    if (what === 'share') await write();
    else if (what === 'stop') await press('layover-crew-location-stop');
    else { await fireEvent(screen.getByTestId('layover-crew-location-precise-switch'), 'valueChange', true); await later(0); }
    await later(CREW_LOCATION_REREAD_MS + 1);
    expect(notice()).toBe('That was not saved.');
    if (what === 'share') state.mine = running(); else if (what === 'stop') state.mine = null; else state.enabled = true;
    await later(CREW_LOCATION_REREAD_MS + 1);
    expect(notice()).toBeUndefined();
  });

  /** Shares get no answer and are saved the given number of ms after each was sent; a Stop is answered. */
  function silentShares(state: { mine: unknown }, ...savedAfter: Array<number | null>) {
    let sent = 0;
    return (method: string): Promise<Response> => {
      if (method === 'DELETE') { state.mine = null; return Promise.resolve(jsonResponse(200, { ok: true })); }
      const ms = savedAfter[sent++] ?? null, label = `Share ${sent}`;
      if (ms !== null) setTimeout(() => { state.mine = running({ label }); }, ms);
      return new Promise<Response>(() => {});
    };
  }
  const STOPPED = /^Sharing was stopped\. Your earlier request to share had no answer and may still arrive/;
  const ARRIVED = 'You are sharing, although you pressed Stop. Your earlier request to share may have arrived after that. If you do not want to share, please press Stop again.';

  it('15y. two shares without an answer: the first to arrive does not stand for the second, so Stop does not hide it', async () => {
    const state = { mine: null as unknown };
    await open(silentShares(state, 19_000, 29_000), state);
    await write();
    await later(CREW_LOCATION_ANSWER_MS + 100);
    await press('layover-crew-location-send');
    await later(CREW_LOCATION_ANSWER_MS + 100);
    expect(screen.getByText(/You are sharing: Share 1/)).toBeTruthy();
    await press('layover-crew-location-stop');
    expect(notice()).toMatch(STOPPED);
    await later(29_000 - CREW_LOCATION_ANSWER_MS + CREW_LOCATION_LATE_READ_MS);
    expect(screen.getByText(/You are sharing: Share 2/)).toBeTruthy();
    expect(notice()).toBe(ARRIVED);
    await press('layover-crew-location-stop');
    await later(LATE_MS + CREW_LOCATION_LATE_READ_MS);
    expect(notice()).toBeUndefined();
  });

  it('15z. one share without an answer that a read has shown runs without a warning; after its limit Stop is final', async () => {
    for (const wait of [0, LATE_MS]) {
      const state = { mine: null as unknown };
      const view = await open(silentShares(state, 19_000), state);
      await write();
      await later(CREW_LOCATION_ANSWER_MS + 100);
      await later(4_000 + CREW_LOCATION_LATE_READ_MS);
      expect(screen.getByText(/You are sharing: Share 1/)).toBeTruthy();
      expect(notice()).toBeUndefined();
      await later(wait);
      await press('layover-crew-location-stop');
      if (wait === 0) expect(notice()).toMatch(STOPPED); else expect(notice()).toBeUndefined(); // before the limit, that share may have come from another phone
      await later(LATE_MS);
      expect(notice()).toBeUndefined();
      expect(screen.queryByTestId('layover-crew-location-stop')).toBeNull();
      await act(async () => { view.unmount(); });
      jest.mocked(globalThis.fetch).mockRestore();
    }
  });

  it('15za. a share from another phone, seen after the app gave up on mine, does not settle mine: Stop warns of it, and it is found when it arrives', async () => {
    const state = { mine: null as unknown };
    await open(silentShares(state, null), state);
    await write();
    await later(CREW_LOCATION_ANSWER_MS + 100);
    state.mine = running(); // the same place, precision and length, but made on another phone
    await later(CREW_LOCATION_LATE_READ_MS);
    expect(screen.getByTestId('layover-crew-location-mine')).toBeTruthy();
    await press('layover-crew-location-stop');
    expect(notice()).toMatch(STOPPED);
    await later(3_000);
    state.mine = running();
    await later(CREW_LOCATION_LATE_READ_MS);
    expect(notice()).toBe(ARRIVED);
    expect(screen.getByTestId('layover-crew-location-stop')).toBeTruthy();
    await press('layover-crew-location-stop');
    await later(LATE_MS + CREW_LOCATION_LATE_READ_MS);
    expect(notice()).toBeUndefined();
  });

  it('15aa. Stop is answered while a share still waits: a late refusal settles it; after silence it may still arrive, and does', async () => {
    for (const silent of [false, true]) {
      const state = { mine: null as unknown };
      let refuse = () => {};
      const view = await open((method) => (method === 'DELETE' ? Promise.resolve(jsonResponse(200, { ok: true }))
        : new Promise((resolve) => { refuse = () => resolve(jsonResponse(409, { error: 'conflict', reason: 'stopped', message: 'You pressed Stop after this.' })); })), state);
      await write();
      state.mine = running(); // made on another device, so that there is a Stop while this one waits
      await later(CREW_LOCATION_REREAD_MS / 5);
      await view.rerender(<LayoverCrewLocationCard sessionId="sess-1" timezone="UTC" refreshKey={1} />);
      await later(0);
      state.mine = null;
      await press('layover-crew-location-stop');
      expect(notice()).toMatch(STOPPED); // the share that was seen came from the other device, not from this request
      if (silent) await later(CREW_LOCATION_ANSWER_MS); else { refuse(); await later(0); }
      expect(screen.queryByTestId('layover-crew-location-may-share')).toBeNull();
      if (silent) {
        expect(notice()).toMatch(STOPPED);
        await later(3_000);
        state.mine = running();
        await later(CREW_LOCATION_LATE_READ_MS);
        expect(notice()).toBe(ARRIVED);
        expect(screen.getByTestId('layover-crew-location-stop')).toBeTruthy();
      } else expect(notice()).toBeUndefined();
      await act(async () => { view.unmount(); });
      jest.mocked(globalThis.fetch).mockRestore();
    }
  });

  describe('left and opened again', () => {
    beforeEach(() => { setDiscoveryViewerFromSession('me'); });
    afterEach(() => { _resetDiscoveryViewerScopeForTests(); });
    const leave = async (view: { unmount: () => void }) => { await act(async () => { view.unmount(); }); await later(3_000); };
    const comeBack = async (sessionId: string) => { const view = await render(<LayoverCrewLocationCard sessionId={sessionId} timezone="UTC" />); await later(0); return view; };

    it('15ab. after Stop: it still says that a share may arrive, sees it within seconds, and forgets it after the limit', async () => {
      const state = { mine: null as unknown };
      const view = await open(silentShares(state, 25_000), state, 'left-1');
      await write();
      await later(CREW_LOCATION_ANSWER_MS + 100);
      await press('layover-crew-location-stop');
      expect(notice()).not.toMatch(/keeps checking/);
      await leave(view);
      const again = await comeBack('left-1');
      expect(notice()).toMatch(STOPPED);
      await later(25_000 - CREW_LOCATION_ANSWER_MS);
      expect(notice()).toBe(ARRIVED);
      await press('layover-crew-location-stop');
      expect(notice()).toMatch(STOPPED); // that share may have come from another phone
      await later(LATE_MS + CREW_LOCATION_LATE_READ_MS);
      expect(notice()).toBeUndefined();
      await leave(again);
      await comeBack('left-1');
      expect(notice()).toBeUndefined();
    });

    it.each([['given up', CREW_LOCATION_ANSWER_MS + 100], ['still waiting', 1_000]])('15ac. a share %s: it may be running, with a Stop, also when no read is answered, until the limit', async (_what, wait) => {
      const state = { mine: null as unknown }, sessionId = `left-2-${wait}`;
      const view = await open(silentShares(state, null), state, sessionId);
      await write();
      await later(wait);
      await leave(view);
      const answered = jest.mocked(globalThis.fetch).getMockImplementation()!;
      for (const read of [never, async () => { throw new TypeError('Network request failed'); }]) {
        jest.mocked(globalThis.fetch).mockImplementation(read);
        const again = await comeBack(sessionId);
        expect(screen.getByText('You may still be sharing your location with the crew.')).toBeTruthy();
        expect(screen.getByTestId('layover-crew-location-stop')).toBeTruthy();
        await leave(again);
      }
      jest.mocked(globalThis.fetch).mockImplementation(answered);
      await comeBack(sessionId);
      expect(notice()).toMatch(/may or may not have been saved/);
      await later(CREW_LOCATION_ANSWER_MS + LATE_MS + CREW_LOCATION_LATE_READ_MS);
      expect(notice()).toBe('Your location is not being shared. Please try again.');
      expect(screen.queryByTestId('layover-crew-location-stop')).toBeNull();
    });

    it('15ad. another account and another layover are told nothing of it; the same account still is', async () => {
      const state = { mine: null as unknown };
      const view = await open(silentShares(state, null), state, 'left-3');
      await write();
      await later(CREW_LOCATION_ANSWER_MS + 100);
      const quiet = () => { expect(notice()).toBeUndefined(); expect(screen.queryByTestId('layover-crew-location-stop')).toBeNull(); expect(screen.getByTestId('layover-crew-location-share-open')).toBeTruthy(); };
      await act(async () => { setDiscoveryViewerFromSession('other'); });
      await later(0);
      quiet();
      await act(async () => { setDiscoveryViewerFromSession('me'); });
      await later(0);
      expect(notice()).toMatch(/may or may not have been saved/);
      await view.rerender(<LayoverCrewLocationCard sessionId="left-4" timezone="UTC" />);
      await later(0);
      quiet();
    });
  });

  const WHOLE = 4 * 3_600_000; // the longest share
  const may = () => screen.queryByText('You may still be sharing your location with the crew.');
  const stopShown = () => screen.queryByTestId('layover-crew-location-stop') !== null;
  const allReads = () => jest.mocked(globalThis.fetch).mock.calls.filter(([url, init]) => (init?.method ?? 'GET') === 'GET' && String(url).endsWith('/crew/location')).length;
  /** Like `open`, but a read can also be told "not available", in both ways a server says it, or get no answer. */
  type State = { mine: unknown; says?: 'off' | '404' | 'nothing' | 'no crew' };
  const says = (state: State, change: (method: string) => Promise<Response>) => jest.spyOn(globalThis, 'fetch').mockImplementation(async (url: any, init?: any) => {
    const method = init?.method ?? 'GET';
    if (method !== 'GET') return change(method);
    if (String(url).endsWith('/stops')) return jsonResponse(200, { stops: [] });
    if (state.says === 'nothing') throw new TypeError('Network request failed');
    if (state.says === '404') return jsonResponse(404, { error: 'feature_disabled', message: 'x' });
    if (state.says === 'off') return jsonResponse(200, { ok: true, available: false });
    if (state.says === 'no crew') return jsonResponse(200, { ok: true, available: true, inCrew: false });
    return jsonResponse(200, crewBody({ mine: state.mine, crewmates: [mate({ endsAt: inMs(3_600_000) })], lateWriteSeconds: 30 }));
  });
  const show = async (sessionId = 'sess-1') => { const view = await render(<LayoverCrewLocationCard sessionId={sessionId} timezone="UTC" />); await later(0); return view; };

  describe('"not available" while my share runs or may still arrive', () => {
    it.each(['off', '404'] as const)('15ba. told "%s" once, a lost share keeps its Stop and the reads, and is shown when it arrives', async (kind) => {
      const state: State = { mine: null };
      says(state, silentShares(state, 25_000));
      await show();
      await write();
      await later(CREW_LOCATION_ANSWER_MS + 100);
      state.says = kind;
      await later(CREW_LOCATION_LATE_READ_MS);
      expect(may()).toBeTruthy();
      expect(stopShown()).toBe(true);
      expect(notice()).toMatch(/may or may not have been saved/);
      expect(screen.queryByTestId('layover-crew-location-mate-u-a')).toBeNull(); // it may really be off
      state.says = undefined;
      await later(CREW_LOCATION_LATE_READ_MS * 2);
      expect(screen.getByText(/You are sharing: Share 1/)).toBeTruthy();
      expect(notice()).toBeUndefined();
    });

    it.each(['off', '404'] as const)('15bb. told "%s", a share that is known to run keeps its Stop, is asked for every minute and comes back', async (kind) => {
      const state: State = { mine: running() };
      says(state, async () => jsonResponse(200, { ok: true }));
      await show();
      state.says = kind;
      await later(CREW_LOCATION_REREAD_MS + 1);
      expect(may()).toBeTruthy();
      expect(stopShown()).toBe(true);
      const before = allReads();
      await later(CREW_LOCATION_REREAD_MS * 3);
      expect(allReads()).toBe(before + 3);
      expect(stopShown()).toBe(true);
      state.says = undefined;
      await later(CREW_LOCATION_REREAD_MS);
      expect(screen.getByTestId('layover-crew-location-mine')).toBeTruthy();
    });

    it('15bc. it still hides the card when Stop is answered and nothing may arrive, and when no share can run any more', async () => {
      for (const stop of [true, false]) {
        const state: State = { mine: running() };
        says(state, async () => jsonResponse(200, { ok: true }));
        const view = await show();
        state.says = 'off';
        if (stop) await press('layover-crew-location-stop'); else await later(3_600_000 + 3 * CREW_LOCATION_REREAD_MS);
        expect(view.toJSON()).toBeNull();
        const before = allReads();
        await later(CREW_LOCATION_REREAD_MS * 3);
        expect(allReads()).toBe(before); // off is not polled
        await act(async () => { view.unmount(); });
        jest.mocked(globalThis.fetch).mockRestore();
      }
    });

    it('15bd. Stop works meanwhile, and what is said after it stays until the request can no longer arrive', async () => {
      const state: State = { mine: null };
      says(state, silentShares(state, null));
      await show();
      await write();
      await later(CREW_LOCATION_ANSWER_MS + 100);
      state.says = 'off';
      await press('layover-crew-location-stop');
      expect(notice()).toMatch(STOPPED);
      expect(stopShown()).toBe(false);
      await later(LATE_MS + CREW_LOCATION_LATE_READ_MS);
      expect(notice()).toMatch(/may have arrived after that\. Portava could not check it yet\. Please press Stop again\.$/);
      expect(may()).toBeTruthy();
      expect(stopShown()).toBe(true);
      await press('layover-crew-location-stop'); // nothing can arrive after this one
      expect(screen.queryByTestId('layover-crew-location-notice')).toBeNull();
      expect(screen.queryByTestId('layover-crew-location-unavailable')).toBeNull();
    });

    it('15be. "in no crew" is an answer: nobody can see a share, so nothing is kept', async () => {
      const state: State = { mine: running() };
      says(state, async () => jsonResponse(200, { ok: true }));
      const view = await show();
      state.says = 'no crew';
      await later(CREW_LOCATION_REREAD_MS + 1);
      expect(notice()).toBe('The location share that was shown here has ended.');
      expect(view.toJSON()).toMatchObject({ children: [{ props: { testID: 'layover-crew-location-notice' } }] }); // and nothing else
    });
  });

  const lostThenStopped = async (state: State, change = silentShares(state, null), sessionId?: string) => {
    says(state, change);
    const view = await show(sessionId);
    await write();
    await later(CREW_LOCATION_ANSWER_MS + 100);
    await press('layover-crew-location-stop');
    expect(notice()).toMatch(STOPPED);
    return view;
  };

  it('15ca. "please stay until this message goes away" stays while the form is opened and closed and the exact switch is moved', async () => {
    const state: State = { mine: null };
    const shares = silentShares(state, 28_000);
    await lostThenStopped(state, (method) => (method === 'PUT' ? Promise.resolve(jsonResponse(503, { error: 'degraded_unavailable', message: 'That was not saved.' })) : shares(method)));
    const cancel = async () => { await fireEvent.press(screen.getByLabelText('Cancel')); await later(0); };
    await cancel(); // the form of the lost share
    await press('layover-crew-location-share-open');
    expect(notice()).toMatch(STOPPED);
    await cancel();
    expect(notice()).toMatch(STOPPED);
    await fireEvent(screen.getByTestId('layover-crew-location-precise-switch'), 'valueChange', true); await later(0);
    expect(notice()).toMatch(STOPPED);
    expect(notice()).toMatch(/\n\nThat was not saved\.$/); // beside it, not in place of it
    await later(28_000 - CREW_LOCATION_ANSWER_MS + CREW_LOCATION_LATE_READ_MS);
    expect(notice()).toMatch(new RegExp(`^${ARRIVED}`));
    await press('layover-crew-location-stop');
    expect(notice()).toMatch(STOPPED); // that share may have come from another phone
    await later(LATE_MS + CREW_LOCATION_LATE_READ_MS);
    expect(notice()).toBeUndefined();
  });

  it('15cb. it stays when a new share is refused, gives way to one that is saved, and is back after the next Stop', async () => {
    const state: State = { mine: null };
    const first = silentShares(state, null);
    let answer: 'lost' | 'refused' | 'saved' = 'lost', refuse = () => {};
    await lostThenStopped(state, async (method) => {
      if (method !== 'POST' || answer === 'lost') return first(method);
      if (answer === 'refused') return new Promise((resolve) => { refuse = () => resolve(jsonResponse(409, { error: 'conflict', reason: 'sharing_paused', message: 'Sharing is paused.' })); });
      state.mine = running();
      return jsonResponse(200, { ok: true });
    });
    answer = 'refused';
    await press('layover-crew-location-send');
    expect(notice()).toMatch(STOPPED); // the new one still waits
    refuse(); await later(0);
    expect(notice()).toMatch(STOPPED);
    expect(notice()).toMatch(/\n\nSharing is paused\.$/);
    expect(stopShown()).toBe(false);
    answer = 'saved';
    await press('layover-crew-location-send');
    expect(screen.getByTestId('layover-crew-location-mine')).toBeTruthy();
    expect(notice()).toBeUndefined();
    await press('layover-crew-location-stop');
    expect(notice()).toMatch(STOPPED);
    await later(LATE_MS + CREW_LOCATION_LATE_READ_MS);
    expect(notice()).toBeUndefined();
  });

  it('15cc. a second try that was saved does not settle the first one without an answer, so Stop still warns of it', async () => {
    const state: State = { mine: null };
    let lost = true;
    says(state, async (method) => {
      if (method === 'DELETE') { state.mine = null; return jsonResponse(200, { ok: true }); }
      if (lost) throw new TypeError('Network request failed');
      state.mine = running({ label: 'Second' });
      return jsonResponse(200, { ok: true });
    });
    await show();
    await write();
    lost = false;
    await press('layover-crew-location-send');
    await later(CREW_LOCATION_LATE_READ_MS);
    expect(screen.getByText(/You are sharing: Second/)).toBeTruthy();
    await press('layover-crew-location-stop');
    expect(notice()).toMatch(STOPPED);
    state.mine = running({ label: 'First' });
    await later(CREW_LOCATION_LATE_READ_MS);
    expect(notice()).toBe(ARRIVED);
  });

  it('15da. Stop failed while a second share was waiting: "stopped" for that share does not take the place of the failure', async () => {
    for (const refusal of ['stopped', 'other', 'none'] as const) {
      const state: State = { mine: null };
      let sent = 0, refuse = () => {};
      says(state, (method) => {
        if (method === 'DELETE') return Promise.resolve(jsonResponse(503, { error: 'degraded_unavailable', message: 'Your location could not be un-shared. Please try again.' }));
        sent += 1;
        return sent === 1 ? Promise.reject(new TypeError('Network request failed')) : new Promise((resolve) => {
          refuse = () => resolve(jsonResponse(409, { error: 'conflict', reason: refusal, message: 'You pressed Stop after this, so this request to share was not carried out.' }));
        });
      });
      const view = await show();
      await write();
      await press('layover-crew-location-send');
      state.mine = running({ label: 'First' }); // the first one was saved after all
      await press('layover-crew-location-stop');
      expect(notice()).toBe('Your location could not be un-shared. Please try again.');
      if (refusal === 'none') await later(CREW_LOCATION_ANSWER_MS); else { refuse(); await later(0); }
      expect(notice()).toBe('Your location could not be un-shared. Please try again.');
      expect(stopShown()).toBe(true);
      await act(async () => { view.unmount(); });
      jest.mocked(globalThis.fetch).mockRestore();
    }
  });

  it('15db. Stop was pressed somewhere else: the refused share says so', async () => {
    const text = 'You pressed Stop after this, so this request to share was not carried out.';
    says({ mine: null }, async () => jsonResponse(409, { error: 'conflict', reason: 'stopped', message: text }));
    await show();
    await write();
    expect(notice()).toBe(text);
    expect(stopShown()).toBe(false);
  });

  describe('back after the limit, when no read has told what became of the share', () => {
    beforeEach(() => { setDiscoveryViewerFromSession('me'); });
    afterEach(() => { _resetDiscoveryViewerScopeForTests(); });
    const leave = async (view: { unmount: () => void }) => { await act(async () => { view.unmount(); }); await later(3_000); };
    const AFTER = LATE_MS + 60_000;
    const nothingOfMine = () => { expect(may()).toBeNull(); expect(stopShown()).toBe(false); expect(notice()).toBeUndefined(); };

    it.each(['nothing', 'off', '404'] as const)('15ea. reads say "%s": it may still be running, with a Stop, until an answered read tells', async (kind) => {
      const state: State = { mine: null }, id = `back-1-${kind}`;
      says(state, silentShares(state, 14_000));
      const view = await show(id);
      await write();
      state.says = kind;
      await later(CREW_LOCATION_ANSWER_MS + AFTER);
      expect(stopShown()).toBe(true);
      await leave(view);
      const again = await show(id);
      expect(may()).toBeTruthy();
      expect(stopShown()).toBe(true);
      await later(3 * 3_600_000);
      expect(stopShown()).toBe(true);
      await leave(again);
      state.says = undefined; state.mine = null;
      await show(id);
      expect(stopShown()).toBe(false);
      expect(notice()).toBe('Your location is not being shared. Please try again.');
    });

    it('15eb. it is forgotten once that share could not run any more', async () => {
      const state: State = { mine: null };
      says(state, silentShares(state, null));
      const view = await show('back-2');
      await write();
      state.says = 'nothing';
      await later(CREW_LOCATION_ANSWER_MS + WHOLE + LATE_MS);
      expect(stopShown()).toBe(true);
      await later(2 * CREW_LOCATION_REREAD_MS);
      expect(stopShown()).toBe(false);
      await leave(view);
      expect((await show('back-2')).toJSON()).toBeNull();
    });

    it('15ec. after an answered Stop it says that the share may have arrived since; a Stop answered now is final', async () => {
      const state: State = { mine: null };
      const view = await lostThenStopped(state, silentShares(state, null), 'back-3');
      state.says = 'nothing';
      await leave(view);
      await later(AFTER);
      const again = await show('back-3');
      expect(notice()).toMatch(/^Sharing was stopped, but your earlier request to share may have arrived after that/);
      expect(stopShown()).toBe(true);
      await press('layover-crew-location-stop');
      expect(stopShown()).toBe(false);
      await leave(again);
      await show('back-3');
      nothingOfMine();
    });

    it('15ed. several lost shares: a read that began before the last one\'s limit drops only those that were over', async () => {
      const state: State = { mine: null };
      says(state, silentShares(state, null, null));
      const view = await show('back-4');
      await write();
      await later(CREW_LOCATION_ANSWER_MS + 100);
      state.says = 'nothing';
      await later(30_000);
      state.says = undefined;
      await press('layover-crew-location-send');
      state.says = 'nothing';
      await later(CREW_LOCATION_ANSWER_MS + 5_000); // the first is over, the second is not
      await leave(view);
      state.says = undefined;
      const again = await show('back-4');
      expect(stopShown()).toBe(true);
      expect(notice()).toMatch(/may or may not have been saved/);
      state.says = 'nothing';
      await leave(again);
      await later(AFTER);
      await show('back-4');
      expect(stopShown()).toBe(true);
    });

    it.each(['nothing', 'off'] as const)('15ee. a share that was known to run, or whose Stop failed, keeps its Stop on return while reads say "%s"', async (kind) => {
      const state: State = { mine: running() }, id = `back-5-${kind}`;
      says(state, async () => jsonResponse(503, { error: 'degraded_unavailable', message: 'Not stopped.' }));
      const view = await show(id);
      state.says = kind;
      await press('layover-crew-location-stop');
      expect(notice()).toBe('Not stopped.');
      await leave(view);
      const again = await show(id);
      expect(may()).toBeTruthy();
      expect(stopShown()).toBe(true);
      await leave(again);
      state.says = undefined; state.mine = null;
      await show(id);
      expect(stopShown()).toBe(false);
      expect(notice()).toBeUndefined();
    });

    it('15eg. after a read said "in no crew", nothing of it is told on return', async () => {
      const state: State = { mine: running() };
      says(state, async () => jsonResponse(200, { ok: true }));
      const view = await show('back-8');
      state.says = 'no crew';
      await later(CREW_LOCATION_REREAD_MS + 1);
      await leave(view);
      state.says = 'nothing';
      await show('back-8');
      nothingOfMine();
    });

    it('15ef. none of it is told to another account, to nobody signed in, or on another layover', async () => {
      const state: State = { mine: null };
      says(state, silentShares(state, null));
      const view = await show('back-6');
      await write();
      state.says = 'nothing';
      await later(CREW_LOCATION_ANSWER_MS + AFTER);
      for (const account of ['other', null]) {
        await act(async () => { setDiscoveryViewerFromSession(account); });
        await later(0);
        nothingOfMine();
      }
      await act(async () => { setDiscoveryViewerFromSession('me'); });
      await later(0);
      expect(stopShown()).toBe(true);
      await view.rerender(<LayoverCrewLocationCard sessionId="back-7" timezone="UTC" />);
      await later(0);
      nothingOfMine();
    });
  });

  it('15fa. while a request waits, a share seen after leaving and coming back is not taken for it either', async () => {
    setDiscoveryViewerFromSession('me');
    try {
      const state: State = { mine: null };
      says(state, silentShares(state, null));
      const view = await show('left-waiting');
      await write();
      await act(async () => { view.unmount(); });
      state.mine = running(); // made on another phone
      await show('left-waiting');
      await press('layover-crew-location-stop');
      expect(notice()).toMatch(STOPPED);
    } finally { _resetDiscoveryViewerScopeForTests(); }
  });

  it('15fb. an exact switch that could not be read is not drawn as off', async () => {
    await mount(() => crewBody({ preciseControl: null }));
    expect(screen.getByText('Could not check whether exact location is allowed.')).toBeTruthy();
    expect(screen.queryByTestId('layover-crew-location-precise-switch')).toBeNull();
    expect(screen.queryByText(/Off by default/)).toBeNull();
    await press('layover-crew-location-share-open');
    expect(screen.queryByTestId('layover-crew-location-precision-exact')).toBeNull();
  });

  describe('my own share, after the app was closed and where the crew is not drawn', () => {
    beforeEach(async () => { await AsyncStorage.clear(); setDiscoveryViewerFromSession('me'); });
    afterEach(() => { _resetDiscoveryViewerScopeForTests(); });
    const stored = async (id: string) => JSON.parse(await AsyncStorage.getItem(`layover.mayShare.v1:${id}`) ?? 'null');
    /** The system closes the app: nothing in memory is left, and no request goes on. */
    const closeApp = async (view: { unmount: () => void }) => { await later(0); await act(async () => { view.unmount(); }); _forgetShareMemoryForTests(); };
    const BEFORE = /^If you asked to share just before Portava was closed, that request may still arrive/;
    const STOPPED_BEFORE = /^Sharing was stopped\. If you asked to share just before Portava was closed, that request may still arrive/;
    const failing = (state: State) => says(state, async () => jsonResponse(200, { ok: true }));

    it.each(['nothing', 'off', '404'] as const)('15ga. a running share has its Stop after a start when reads say "%s"; answered, it is over for good', async (kind) => {
      const state: State = { mine: running() }, id = `start-1-${kind}`;
      const sent = failing(state);
      const first = await show(id);
      expect(await stored(id)).toEqual({ account: 'u:me', until: expect.any(String) }); // and no place, name or precision
      await closeApp(first);
      state.says = kind;
      const again = await show(id);
      expect(may()).toBeTruthy();
      await press('layover-crew-location-stop');
      expect(sent.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(1);
      expect(stopShown()).toBe(false);
      expect(notice()).toMatch(STOPPED_BEFORE); // the storage does not say whether a request was still on its way
      expect(await stored(id)).not.toBeNull();
      Object.assign(state, { mine: null, says: undefined });
      await later(LATE_MS + CREW_LOCATION_LATE_READ_MS);
      expect(notice()).toBeUndefined();
      expect(await stored(id)).toBeNull();
      await closeApp(again);
      await show(id);
      expect(may()).toBeNull();
      expect(stopShown()).toBe(false);
    });

    it('15gb. a read that never ends does not keep the Stop away, and one that is answered decides', async () => {
      const state: State = { mine: running() };
      failing(state);
      const first = await show('start-2');
      await closeApp(first);
      const answered = jest.mocked(globalThis.fetch).getMockImplementation()!;
      jest.mocked(globalThis.fetch).mockImplementation(never);
      const again = await show('start-2');
      expect(may()).toBeTruthy();
      await closeApp(again);
      jest.mocked(globalThis.fetch).mockImplementation(answered);
      state.mine = null;
      await show('start-2');
      await later(LATE_MS + CREW_LOCATION_LATE_READ_MS);
      expect(stopShown()).toBe(false);
      expect(await stored('start-2')).toBeNull();
    });

    it('15gk. a request from before the start arrives after the first answered reads: text and Stop stay until then, and it is found within one read', async () => {
      for (const stopAgain of [false, true]) {
        const state: State = { mine: null }, id = `start-9-${stopAgain}`;
        says(state, silentShares(state, null));
        const first = await show(id);
        await write();
        await later(CREW_LOCATION_ANSWER_MS + 100);
        await press('layover-crew-location-stop');
        await closeApp(first);
        const again = await show(id);
        expect(stopShown()).toBe(true);
        expect(notice()).toMatch(BEFORE);
        if (stopAgain) { await press('layover-crew-location-stop'); expect(notice()).toMatch(STOPPED_BEFORE); }
        await later(25_000);
        expect(await stored(id)).not.toBeNull();
        expect(stopShown()).toBe(!stopAgain);
        expect(notice()).toMatch(stopAgain ? STOPPED_BEFORE : BEFORE);
        state.mine = running();
        await later(CREW_LOCATION_LATE_READ_MS);
        expect(screen.getByText(/You are sharing: Gate B12/)).toBeTruthy();
        expect(stopShown()).toBe(true);
        expect(notice()).toBe(stopAgain ? ARRIVED : undefined);
        await act(async () => { again.unmount(); });
        jest.mocked(globalThis.fetch).mockRestore();
      }
    });

    it('15gl. a read that is answered before the storage is does not erase the record either', async () => {
      const state: State = { mine: running() };
      failing(state);
      await closeApp(await show('start-10'));
      state.mine = null;
      const record = await AsyncStorage.getItem('layover.mayShare.v1:start-10');
      jest.mocked(AsyncStorage.getItem).mockImplementationOnce(async () => { await new Promise((r) => setTimeout(r, 500)); return record; });
      await show('start-10');
      await later(500);
      expect(stopShown()).toBe(true);
      expect(await stored('start-10')).not.toBeNull();
    });

    it('15gm. the time counts from the start of the app: opened later than that, the first answered read decides', async () => {
      const state: State = { mine: running() };
      failing(state);
      await closeApp(await show('start-11'));
      state.mine = null;
      await later(LATE_MS);
      await show('start-11');
      expect(stopShown()).toBe(false);
      expect(notice()).toBeUndefined();
      expect(await stored('start-11')).toBeNull();
    });

    it('15gn. without any answer the Stop stays after the limit, also after a Stop that was answered, and "known" asks by itself', async () => {
      const state: State = { mine: running() };
      const sent = failing(state);
      await closeApp(await show('start-12'));
      state.says = 'nothing';
      const before = sent.mock.calls.length;
      await render(<LayoverCrewLocationCard sessionId="start-12" timezone="UTC" only="known" />);
      await later(CREW_LOCATION_LATE_READ_MS * 2);
      expect(sent.mock.calls.length).toBeGreaterThan(before);
      await press('layover-crew-location-stop');
      expect(notice()).toMatch(STOPPED_BEFORE);
      await later(6 * 60_000);
      expect(notice()).toMatch(/^Sharing was stopped\. If you asked .* may have arrived after that/);
      expect(stopShown()).toBe(true);
      Object.assign(state, { mine: null, says: undefined });
      await later(CREW_LOCATION_REREAD_MS);
      expect(stopShown()).toBe(false);
      expect(notice()).toBeUndefined();
    });

    it('15go. a new start of a running share shows it with its end and says nothing else', async () => {
      const state: State = { mine: running() };
      failing(state);
      await closeApp(await show('start-13'));
      await show('start-13');
      expect(screen.getByText(/You are sharing: Gate B12/)).toBeTruthy();
      expect(may()).toBeNull();
      expect(notice()).toBeUndefined();
      await later(LATE_MS + CREW_LOCATION_LATE_READ_MS);
      expect(screen.getByText(/You are sharing: Gate B12/)).toBeTruthy();
      state.mine = null;
      await press('layover-crew-location-stop');
      expect(notice()).toBeUndefined();
      expect(await stored('start-13')).toBeNull();
    });

    /** The record is read by the storage after `ms`, or never; everything else in the storage works. */
    async function slowStorage(ms: number | null, during: () => Promise<void>) {
      const read = jest.mocked(AsyncStorage.getItem), works = read.getMockImplementation()!;
      read.mockImplementation(async (key) => {
        if (!key.startsWith('layover.mayShare.v1:')) return works(key);
        const record = await works(key);
        if (ms === null) return never();
        await new Promise((r) => setTimeout(r, ms));
        return record;
      });
      try { await during(); } finally { read.mockImplementation(works); }
    }

    it('15gp. a storage that never answers does not hold back my running share: it is drawn with its Stop at once', async () => {
      const state: State = { mine: running() };
      const sent = failing(state);
      await slowStorage(null, async () => {
        await show('slow-1');
        expect(screen.getByText(/You are sharing: Gate B12/)).toBeTruthy();
        expect(screen.getByTestId('layover-crew-location-mate-u-a')).toBeTruthy();
        expect(notice()).toBeUndefined();
        state.mine = null;
        await press('layover-crew-location-stop');
        expect(sent.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(1);
        expect(notice()).toMatch(STOPPED_BEFORE); // nobody knows whether something was stored
        await later(LATE_MS + CREW_LOCATION_LATE_READ_MS);
        expect(notice()).toBeUndefined();
        expect(stopShown()).toBe(false);
      });
    });

    it('15gq. an answer without a share of mine waits two seconds for it; then something may be stored: text and Stop until a read can tell', async () => {
      failing({ mine: null });
      await slowStorage(null, async () => {
        await show('slow-2');
        expect(screen.queryByTestId('layover-crew-location')).toBeNull();
        await later(2_000);
        expect(screen.getByTestId('layover-crew-location-mate-u-a')).toBeTruthy();
        expect(may()).toBeTruthy();
        expect(stopShown()).toBe(true);
        expect(notice()).toMatch(BEFORE);
        await later(LATE_MS + CREW_LOCATION_LATE_READ_MS);
        expect(may()).toBeNull();
        expect(stopShown()).toBe(false);
        expect(notice()).toBeUndefined();
      });
    });

    const FIVE = 5 * 60_000; // as long as a request can arrive when no server has named a limit
    it.each(['off', '404'] as const)('15gs. told "%s", with a storage that never answers, "may still be sharing" ends when no request can arrive any more', async (kind) => {
      for (const stop of [false, true]) {
        const id = `slow-4-${kind}-${stop}`;
        failing({ mine: null, says: kind });
        _forgetShareMemoryForTests(); // the app starts now
        await slowStorage(null, async () => {
          const view = await show(id);
          await later(2_000);
          expect(may()).toBeTruthy();
          expect(stopShown()).toBe(true);
          if (stop) await press('layover-crew-location-stop');
          await act(async () => { view.unmount(); });
          const again = await show(id);
          await later(FIVE - 10_000);
          expect(notice()).toMatch(stop ? STOPPED_BEFORE : BEFORE);
          await later(10_000 + CREW_LOCATION_LATE_READ_MS + 2_000);
          expect(may()).toBeNull();
          expect(stopShown()).toBe(false);
          expect(notice()).toBeUndefined();
          await later(CREW_LOCATION_REREAD_MS * 2);
          expect(may()).toBeNull();
          await closeApp(again);
        });
        expect(await stored(id)).toBeNull(); // and the next start does not read it as a record
      }
    });

    it('15gu. what was only taken for there is never stored, also not by a Stop just before the app is closed', async () => {
      failing({ mine: null, says: 'off' });
      _forgetShareMemoryForTests(); // the app starts now
      await slowStorage(null, async () => {
        const view = await show('slow-6');
        await later(2_000);
        expect(may()).toBeTruthy();
        await press('layover-crew-location-stop');
        await closeApp(view);
      });
      expect(await stored('slow-6')).toBeNull();
      await later(3_600_000);
      await show('slow-6');
      await later(CREW_LOCATION_REREAD_MS);
      expect(may()).toBeNull();
      expect(stopShown()).toBe(false);
    });

    it('15gv. nor is a record erased that the storage has not handed over yet', async () => {
      const state: State = { mine: running() };
      failing(state);
      await closeApp(await show('slow-7'));
      const record = await stored('slow-7');
      expect(record).not.toBeNull();
      Object.assign(state, { mine: null, says: 'off' });
      await slowStorage(null, async () => {
        const view = await show('slow-7');
        await later(2_000);
        await press('layover-crew-location-stop');
        await closeApp(view);
      });
      expect(await stored('slow-7')).toEqual(record);
    });

    it('15gw. a record that the storage never hands over goes with an answered Stop, once no request can arrive any more', async () => {
      const state: State = { mine: running() };
      failing(state);
      await closeApp(await show('slow-8'));
      expect(await stored('slow-8')).not.toBeNull();
      Object.assign(state, { mine: null, says: 'off' });
      await slowStorage(null, async () => {
        const view = await show('slow-8');
        await later(2_000);
        await press('layover-crew-location-stop');
        await later(FIVE + CREW_LOCATION_LATE_READ_MS + 2_000);
        expect(stopShown()).toBe(false);
        await closeApp(view);
      });
      expect(await stored('slow-8')).toBeNull();
    });

    it.each([['at once', 0], ['after ten seconds', 10_000], ['after six minutes', 6 * 60_000]])('15gt. a record that is read %s keeps its Stop for as long as that share can run, although the server says "off"', async (_when, ms) => {
      const state: State = { mine: running() }, id = `slow-5-${ms}`;
      failing(state);
      await closeApp(await show(id));
      state.says = 'off';
      await slowStorage(ms, async () => {
        await show(id);
        for (let at = 0; at < FIVE + 30_000; at += 30_000) await later(30_000); // in steps: the card starts its timers between them
        expect(stopShown()).toBe(ms < FIVE);
        await later(30_000);
        await later(CREW_LOCATION_LATE_READ_MS);
        expect(may()).toBeTruthy();
        expect(stopShown()).toBe(true);
      });
      expect(await stored(id)).not.toBeNull();
      await later(3_600_000);
      await later(CREW_LOCATION_REREAD_MS);
      expect(may()).toBeNull();
    });

    it.each([[true, true], [true, false], [false, true], [false, false]])('15gr. a storage that answers after four seconds decides (something stored: %s, my share shown: %s)', async (was, shown) => {
      const state: State = { mine: running() }, id = `slow-3-${was}-${shown}`;
      failing(state);
      if (was) await closeApp(await show(id));
      if (!shown) state.mine = null;
      await slowStorage(4_000, async () => {
        await show(id);
        await later(3_000);
        expect(stopShown()).toBe(true);
        await later(1_500);
        if (shown) { state.mine = null; await press('layover-crew-location-stop'); }
        expect(notice() ?? '').toMatch(was ? (shown ? STOPPED_BEFORE : BEFORE) : /^$/);
        expect(stopShown()).toBe(was && !shown);
      });
      expect((await stored(id)) !== null).toBe(was);
    });

    it('15gc. a request that was still waiting when the app was closed counts, and so does one that Stop could not reach', async () => {
      for (const stop of [false, true]) {
        const state: State = { mine: null }, id = `start-3-${stop}`;
        says(state, silentShares(state, null));
        const first = await show(id);
        await write();
        if (stop) { await later(CREW_LOCATION_ANSWER_MS + 100); await press('layover-crew-location-stop'); expect(notice()).toMatch(STOPPED); }
        await closeApp(first);
        state.says = 'nothing';
        const again = await show(id);
        expect(may()).toBeTruthy();
        expect(stopShown()).toBe(true);
        await act(async () => { again.unmount(); });
        jest.mocked(globalThis.fetch).mockRestore();
      }
    });

    it('15gj. "not available" that is answered before the storage is does not erase it', async () => {
      const state: State = { mine: running() };
      failing(state);
      await closeApp(await show('start-8'));
      state.says = 'off';
      const record = await AsyncStorage.getItem('layover.mayShare.v1:start-8');
      jest.mocked(AsyncStorage.getItem).mockImplementationOnce(async () => { await new Promise((r) => setTimeout(r, 500)); return record; });
      await show('start-8');
      await later(500);
      expect(may()).toBeTruthy();
      expect(stopShown()).toBe(true);
      expect(await stored('start-8')).not.toBeNull();
    });

    it('15gd. it is told only until that share must have ended, to the same account, and on the same layover', async () => {
      const state: State = { mine: running() };
      failing(state);
      await closeApp(await show('start-4'));
      state.says = 'nothing';
      const quiet = async (id: string) => { const view = await show(id); expect(may()).toBeNull(); expect(stopShown()).toBe(false); await closeApp(view); };
      await quiet('start-5');
      await act(async () => { setDiscoveryViewerFromSession('other'); });
      await quiet('start-4');
      await act(async () => { setDiscoveryViewerFromSession('me'); });
      jest.setSystemTime(Date.now() + 3_600_000 - 60_000);
      const view = await show('start-4');
      expect(stopShown()).toBe(true);
      await closeApp(view);
      jest.setSystemTime(Date.now() + 3 * 60_000);
      await quiet('start-4');
    });

    it('15ge. signing out erases it, and an answer that comes after that does not write it again', async () => {
      const state: State = { mine: null };
      let answer = () => {};
      says(state, () => new Promise((resolve) => { answer = () => resolve(jsonResponse(200, { ok: true })); }));
      await show('start-6');
      await write();
      expect(await stored('start-6')).not.toBeNull();
      await act(async () => { setDiscoveryViewerFromSession(null); });
      await clearLayoverOfflineStorage();
      expect(await stored('start-6')).toBeNull();
      answer();
      await later(0);
      expect(await stored('start-6')).toBeNull();
    });

    it('15gf. one layover that is refused keeps it: the share goes on, and the Stop is still needed', async () => {
      failing({ mine: running() });
      await show('start-7');
      await clearLayoverOfflineStorage('start-7');
      expect(await stored('start-7')).not.toBeNull();
    });

    it('15gg. without the crew, only my own share is drawn, with its Stop; without a share, nothing', async () => {
      const state: State = { mine: running() };
      const sent = failing(state);
      const view = await render(<LayoverCrewLocationCard sessionId="own-1" timezone="UTC" only="mine" />);
      await later(0);
      expect(screen.getByText(/You are sharing: Gate B12/)).toBeTruthy();
      for (const id of ['layover-crew-location-mate-u-a', 'layover-crew-location-share-open', 'layover-crew-location-precise-switch', 'layover-crew-location-unavailable'])
        expect(screen.queryByTestId(id)).toBeNull();
      await press('layover-crew-location-stop');
      expect(sent.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(1);
      state.mine = null;
      await later(CREW_LOCATION_REREAD_MS);
      expect(view.toJSON()).toBeNull();
    });

    it('15gh. "known" asks nobody while this phone knows of no share', async () => {
      const sent = failing({ mine: running() });
      const view = await render(<LayoverCrewLocationCard sessionId="own-2" timezone="UTC" only="known" />);
      await later(CREW_LOCATION_REREAD_MS * 2);
      expect(view.toJSON()).toBeNull();
      expect(sent).not.toHaveBeenCalled();
    });

    it('15gi. a Stop that is answered after its card was left is seen by the card that took its place', async () => {
      let answer = () => {};
      says({ mine: running() }, () => new Promise((resolve) => { answer = () => resolve(jsonResponse(200, { ok: true })); }));
      const view = await show('own-3');
      await press('layover-crew-location-stop');
      await act(async () => { view.unmount(); });
      jest.mocked(globalThis.fetch).mockImplementation(never);
      await render(<LayoverCrewLocationCard sessionId="own-3" timezone="UTC" only="mine" />);
      await later(0);
      expect(stopShown()).toBe(true);
      answer();
      await later(0);
      expect(stopShown()).toBe(false);
    });
  });

  describe('a share that is over before its end', () => {
    const ENDED = 'The location share that was shown here has ended.';
    const twice = (state: State) => says(state, async () => jsonResponse(200, { ok: true }));

    it.each([
      ['departure', { shareEndsWith: 'departure', endsOnAirportReturn: true }, ', and at the latest at 12:40 AM, your scheduled departure', true],
      ['boarding time', { shareEndsWith: 'boarding', endsOnAirportReturn: false }, ', and at the latest at 12:40 AM, your boarding time', false],
      ['crew', { shareEndsWith: 'crew_ends', endsOnAirportReturn: true }, ', and at the latest at 12:40 AM, when your crew ends', true],
      ['longest share', { shareEndsWith: 'longest', endsOnAirportReturn: true }, null, true],
      ['older server', {}, null, false],
      ['an end this app does not know', { shareEndsWith: 'gate_closes', endsOnAirportReturn: 'yes' }, null, false],
      ['a time that cannot be read', { shareEndsWith: 'departure', shareEndsBy: '?' }, null, false],
    ])('18a. before sharing, the ends that count here are named, and no other (%s)', async (_what, over, last, back) => {
      route({ read: () => crewBody({ crewmates: [], shareEndsBy: '2026-12-23T16:40:00.000Z', ...over }) });
      await render(<LayoverCrewLocationCard sessionId="sess-1" timezone="Asia/Taipei" />);
      await later(0);
      await press('layover-crew-location-share-open');
      expect(screen.getByText(`Only your crew sees a share, and only until it ends — at most 4 hours${last ?? ''}.`)).toBeTruthy();
      expect(screen.getByText(`Ends by itself after 1 hour${last ?? ' at the latest'}.${back ? ' If you report that you left the airport, it also ends when you report that you are back.' : ''}`)).toBeTruthy();
      expect(screen.queryByText(/when you board/)).toBeNull();
    });

    it('18b. gone before its end without my Stop: said once by the read that is answered, not by one that fails, and not when I share again', async () => {
      const state: State = { mine: running() };
      twice(state);
      await show();
      state.says = 'nothing';
      await later(CREW_LOCATION_REREAD_MS);
      expect(notice()).toBeUndefined();
      expect(stopShown()).toBe(true);
      Object.assign(state, { mine: null, says: undefined });
      await later(CREW_LOCATION_REREAD_MS);
      expect(notice()).toBe(ENDED);
      expect(stopShown()).toBe(false);
      await later(CREW_LOCATION_REREAD_MS);
      expect(notice()).toBe(ENDED); // still to be read
      state.mine = running();
      await later(CREW_LOCATION_REREAD_MS);
      expect(notice()).toBeUndefined();
      state.mine = null;
      await later(CREW_LOCATION_REREAD_MS);
      expect(notice()).toBe(ENDED);
      await press('layover-crew-location-share-open');
      await later(CREW_LOCATION_REREAD_MS);
      expect(notice()).toBeUndefined();
    });

    it('18c. where the crew is not drawn it is said as well', async () => {
      const state: State = { mine: running() };
      twice(state);
      await render(<LayoverCrewLocationCard sessionId="sess-1" timezone="UTC" only="mine" />);
      await later(0);
      state.mine = null;
      await later(CREW_LOCATION_REREAD_MS);
      expect(notice()).toBe(ENDED);
    });

    it('18d. not said at its own end', async () => {
      const state: State = { mine: running({ secondsRemaining: 30 }) };
      twice(state);
      await show();
      state.mine = null;
      await later(CREW_LOCATION_REREAD_MS);
      expect(stopShown()).toBe(false);
      expect(notice()).toBeUndefined();
    });

    it('18e. not said after my Stop, also when a read shows its effect before Stop is answered, or the answer is lost', async () => {
      for (const lost of [false, true]) {
        const state: State = { mine: running() };
        let answer = () => {};
        says(state, () => new Promise((resolve) => { state.mine = null; answer = () => resolve(jsonResponse(200, { ok: true })); }));
        const view = await show(`stop-${lost}`);
        await later(CREW_LOCATION_REREAD_MS - 1_000);
        await press('layover-crew-location-stop');
        await later(1_000);
        expect(notice()).toBeUndefined();
        if (!lost) answer();
        await later(CREW_LOCATION_ANSWER_MS + CREW_LOCATION_REREAD_MS);
        expect(notice()).toBeUndefined();
        expect(stopShown()).toBe(false);
        await act(async () => { view.unmount(); });
        jest.mocked(globalThis.fetch).mockRestore();
      }
    });

    it('18g. a share seen after an answered Stop is told when it ends early, once; one that the next Stop ended is not', async () => {
      const state: State = { mine: running() };
      twice(state);
      await show();
      state.mine = null;
      await press('layover-crew-location-stop');
      expect(notice()).toBeUndefined();
      state.mine = running(); // made on another phone
      await later(CREW_LOCATION_REREAD_MS);
      expect(stopShown()).toBe(true);
      state.mine = null;
      await later(CREW_LOCATION_REREAD_MS);
      expect(notice()).toBe(ENDED);
      expect(stopShown()).toBe(false);
      state.mine = running();
      await later(CREW_LOCATION_REREAD_MS);
      expect(notice()).toBeUndefined();
      let answer = () => {};
      says(state, () => new Promise((resolve) => { answer = () => resolve(jsonResponse(200, { ok: true })); }));
      await later(CREW_LOCATION_REREAD_MS - 1_000);
      await press('layover-crew-location-stop'); // not answered yet, and first a read still shows the share
      await later(1_000);
      state.mine = null;
      await later(CREW_LOCATION_ANSWER_MS - 2_000);
      answer();
      await later(CREW_LOCATION_REREAD_MS);
      expect(notice()).toBeUndefined();
      expect(stopShown()).toBe(false);
    });

    it('18h. an earlier answered Stop does not count for the next one, whose effect is seen before its answer', async () => {
      const state: State = { mine: running() };
      let answer = () => {}, wait = false;
      says(state, (method) => new Promise((resolve) => {
        answer = () => resolve(jsonResponse(200, { ok: true }));
        if (!wait) { state.mine = method === 'POST' ? running() : null; answer(); }
      }));
      await show();
      await press('layover-crew-location-stop');
      state.says = 'nothing'; // the new share is saved, but no read shows it
      await write();
      expect(stopShown()).toBe(true);
      wait = true;
      await later(CREW_LOCATION_REREAD_MS - 1_000);
      await press('layover-crew-location-stop');
      state.says = undefined;
      await later(1_000);
      expect(screen.getByTestId('layover-crew-location-mine')).toBeTruthy();
      Object.assign(state, { mine: null });
      onAppState?.('background'); onAppState?.('active');
      await later(1_000);
      expect(notice()).toBeUndefined();
      answer();
      await later(CREW_LOCATION_REREAD_MS);
      expect(notice()).toBeUndefined();
      expect(stopShown()).toBe(false);
    });

    it.each([['no share', { mine: null }], ['no crew', { mine: null, says: 'no crew' }]] as const)('18f. an answer "%s" that was asked for before my share was saved, by a card opened meanwhile, does not end it', async (what, before) => {
      setDiscoveryViewerFromSession('me');
      const state: State = { mine: null };
      let saved = () => {}, oldRead = () => {};
      says(state, () => new Promise((resolve) => { saved = () => resolve(jsonResponse(200, { ok: true })); }));
      const view = await show(`older-${what}`);
      await write();
      await act(async () => { view.unmount(); });
      const answers = jest.mocked(globalThis.fetch).getMockImplementation()!;
      jest.mocked(globalThis.fetch).mockImplementationOnce(() => new Promise((resolve) => {
        oldRead = () => resolve(before.mine === null && 'says' in before ? jsonResponse(200, { ok: true, available: true, inCrew: false }) : jsonResponse(200, crewBody({ mine: null, lateWriteSeconds: 30 })));
      }));
      await show(`older-${what}`);
      expect(jest.mocked(globalThis.fetch).mock.calls.at(-1)![1]?.method ?? 'GET').toBe('GET');
      await later(500);
      state.mine = running();
      await act(async () => { saved(); });
      expect(stopShown()).toBe(true);
      await later(500);
      await act(async () => { oldRead(); });
      await later(0);
      expect(notice()).toBeUndefined();
      expect(stopShown()).toBe(true);
      expect(jest.mocked(globalThis.fetch).getMockImplementation()).toBe(answers);
      await later(CREW_LOCATION_REREAD_MS);
      expect(stopShown()).toBe(true);
      Object.assign(state, { mine: null });
      await later(CREW_LOCATION_REREAD_MS);
      expect(notice()).toBe(ENDED); // a later question does end it
      _resetDiscoveryViewerScopeForTests();
    });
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
