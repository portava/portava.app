/**
 * TM-live (WP-11) COMP-F11 — Compass Sense check and nudges, through the REAL
 * service (senseNudges.ts → liveApi.ts). Only `fetch` is faked, answering by
 * URL the way routes/compassSense.ts does; the token comes from the helper's
 * test seam.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { render, fireEvent, waitFor, act } from '@testing-library/react-native';

import { SenseNudgesPanel } from '../SenseNudgesPanel.tsx';
import { useSenseAutoCheck, senseLocationKey, SENSE_MOVE_MIN_INTERVAL_MS } from '../useSenseAutoCheck.ts';
import { runSenseCheck } from '../senseNudges.ts';
import { _setLiveTestToken } from '../liveApi.ts';
import { noteDiscoveryViewer, _resetDiscoveryViewerScopeForTests } from '../../../services/discoveryViewerScope.ts';

const { router } = require('expo-router');

process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test';
process.env.EXPO_PUBLIC_SUPABASE_URL = 'http://sb.test';
process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = 'anon';

type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];
function serve(route: (url: string, method: string) => { status: number; body: unknown } | undefined) {
  (global as any).fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
    const method = (init.method ?? 'GET').toUpperCase();
    calls.push({ url, method, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const r = route(url, method) ?? { status: 404, body: { error: 'not_found' } };
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body };
  });
}
const NUDGE = { id: 'n1', type: 'saved_event_starting', category: 'events', title: 'Saved event starting soon', body: 'Jazz night starts at 20:00.', actionUrl: '/event/e1', confidence: null, createdAt: new Date(Date.now() - 5 * 60_000).toISOString() };

beforeEach(() => { calls = []; _setLiveTestToken(async () => 'tok'); jest.spyOn(router, 'push').mockImplementation(() => {}); });
afterEach(() => { _resetDiscoveryViewerScopeForTests(); _setLiveTestToken(null); jest.restoreAllMocks(); });

describe('COMP-F11 SenseNudgesPanel', () => {
  it('lists the nudges Sense delivered and opens the one tapped', async () => {
    serve((url, m) => (m === 'GET' && url === 'http://api.test/api/compass/sense/nudges' ? { status: 200, body: { compassEnabled: true, nudges: [NUDGE] } } : undefined));
    const { findByTestId, getByText } = await render(<SenseNudgesPanel />);
    fireEvent.press(await findByTestId('sense-nudge-n1'));
    expect(getByText('Jazz night starts at 20:00.')).toBeTruthy();
    expect(router.push).toHaveBeenCalledWith('/event/e1');
  });

  it('a failed nudge read says so with Try again — never "no nudges"', async () => {
    let fail = true;
    serve((url, m) => (m === 'GET' && url.endsWith('/compass/sense/nudges')
      ? (fail ? { status: 503, body: { error: 'degraded_unavailable', message: 'Your nudges could not be read' } } : { status: 200, body: { compassEnabled: true, nudges: [] } })
      : undefined));
    const { findByTestId, queryByTestId, getByTestId, getByText } = await render(<SenseNudgesPanel />);
    expect(await findByTestId('sense-nudges-unavailable')).toBeTruthy();
    expect(queryByTestId('sense-nudges-empty')).toBeNull();
    // An outage is "could not be loaded", never "cannot be shown", which is a refusal — the two send a tester to fix different things.
    expect(getByText('Your nudges could not be loaded. That does not mean there is nothing to tell you.')).toBeTruthy(); // "could not be read" is not said once more
    fail = false;
    fireEvent.press(getByTestId('sense-nudges-retry'));
    expect(await findByTestId('sense-nudges-empty')).toBeTruthy();
  });

  it('Check now runs the server check, says what it delivered and held back, and re-reads the list', async () => {
    serve((url, m) => {
      if (m === 'POST' && url.endsWith('/compass/sense/check')) {
        return { status: 200, body: { compassEnabled: true, presenceLevel: 'active', evaluated: 2, delivered: [NUDGE], suppressed: [{ dedupeKey: 'k', type: 'weather_change', reason: 'quiet_hours' }] } };
      }
      if (m === 'GET' && url.endsWith('/compass/sense/nudges')) return { status: 200, body: { compassEnabled: true, nudges: [NUDGE] } };
      return undefined;
    });
    const { findByTestId, getByTestId, findByText } = await render(<SenseNudgesPanel />);
    await findByTestId('sense-nudge-n1');
    fireEvent.press(getByTestId('sense-check-now'));
    await findByTestId('sense-check-result');
    expect(await findByText('1 nudge delivered; 1 held back.')).toBeTruthy();
    expect(await findByText(/Weather change held back: quiet hours/)).toBeTruthy();
    await waitFor(() => expect(calls.filter((c) => c.method === 'GET').length).toBe(2));
  });

  it('a failed check says it failed; zero delivered never claims there was nothing to find', async () => {
    let ok = false;
    serve((url, m) => {
      if (m === 'POST' && url.endsWith('/compass/sense/check')) return ok ? { status: 200, body: { compassEnabled: true, presenceLevel: 'aware', evaluated: 0, delivered: [], suppressed: [] } } : { status: 500, body: { error: 'db_error' } };
      if (m === 'GET') return { status: 200, body: { compassEnabled: true, nudges: [] } };
      return undefined;
    });
    const { findByTestId, getByTestId, findByText, queryByText } = await render(<SenseNudgesPanel />);
    await findByTestId('sense-nudges-empty');
    fireEvent.press(getByTestId('sense-check-now'));
    expect(await findByTestId('sense-check-failed')).toBeTruthy();
    ok = true;
    fireEvent.press(getByTestId('sense-check-now'));
    expect(await findByText('No nudge was delivered on this check.')).toBeTruthy();
    expect(queryByText(/nothing to nudge/i)).toBeNull();
  });

  it('Compass off renders nothing', async () => {
    serve(() => ({ status: 200, body: { compassEnabled: false, fallback: true } }));
    const { toJSON, queryByTestId } = await render(<SenseNudgesPanel />);
    await waitFor(() => expect(queryByTestId('sense-nudges-loading')).toBeNull());
    expect(toJSON()).toBeNull();
  });
});

describe('COMP-F11 useSenseAutoCheck — who asks Sense to look', () => {
  function Probe(p: { enabled: boolean; locationKey: string | null; now: () => number }) {
    useSenseAutoCheck({ ...p, run: runSenseCheck });
    return null;
  }
  it('checks on mount, and again when the traveller moves (after the move interval); never when signed out', async () => {
    serve((url, m) => (m === 'POST' && url.endsWith('/compass/sense/check') ? { status: 200, body: { compassEnabled: true, presenceLevel: 'active', evaluated: 1, delivered: [], suppressed: [] } } : undefined));
    let t = 1_000_000;
    const now = () => t;
    const posts = () => calls.filter((c) => c.method === 'POST' && c.url === 'http://api.test/api/compass/sense/check').length;

    const out = await render(<Probe enabled={false} locationKey="16.07,108.22" now={now} />);
    expect(posts()).toBe(0);
    await out.rerender(<Probe enabled locationKey="16.07,108.22" now={now} />);
    await waitFor(() => expect(posts()).toBe(1));
    t += 30_000; // moved too soon: throttled
    await out.rerender(<Probe enabled locationKey="16.10,108.30" now={now} />);
    expect(posts()).toBe(1);
    t += SENSE_MOVE_MIN_INTERVAL_MS;
    await out.rerender(<Probe enabled locationKey="10.78,106.70" now={now} />);
    await waitFor(() => expect(posts()).toBe(2));
  });
  it('senseLocationKey: ~1 km cells from coordinates, else the city, else nothing', () => {
    expect(senseLocationKey({ coords: { lat: 16.06781, lng: 108.22083 } })).toBe('16.07,108.22');
    expect(senseLocationKey({ coords: null, place: { city: 'Da Nang' } })).toBe('city:Da Nang');
    expect(senseLocationKey(null)).toBeNull();
  });
});

const OK_CHECK = { state: 'ok', value: { presenceLevel: 'active', evaluated: 1, delivered: [], suppressed: [{ type: 'weather_change', reason: 'quiet_hours' }], failedSources: ['leave_earlier'] } } as const;
const deferred = <T,>() => { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; };
const okList = (...n: any[]) => ({ state: 'ok', value: n } as const);
const row = (id: string, actionUrl: string | null) => ({ ...NUDGE, id, actionUrl });

describe('Recent nudges — destinations', () => {
  for (const [input, expected] of [
    ['/route-plan/rp-1', '/route/rp-1'],
    ['/circle/trip/trip-1', '/circle-presence?contextType=trip&contextId=trip-1'],
    ['/circle/event/evt-0', '/circle-presence?contextType=event&contextId=evt-0'],
    ['/route/rp-1', '/route/rp-1'],
    ['/event/evt-0', '/event/evt-0'],
    ['/trip/t-1', '/trip/t-1'],
    ['/meetup/m-1', '/meetup/m-1'],
  ] as const) {
    it(`opens ${expected} once for ${input}`, async () => {
      serve((url, m) => (m === 'GET' && url.endsWith('/compass/sense/nudges') ? { status: 200, body: { compassEnabled: true, nudges: [row('n1', input)] } } : undefined));
      const { findByTestId } = await render(<SenseNudgesPanel />);
      const r = await findByTestId('sense-nudge-n1');
      expect(r.props.accessibilityRole).toBe('button');
      await fireEvent.press(r);
      expect(router.push).toHaveBeenCalledTimes(1);
      expect(router.push).toHaveBeenCalledWith(expected);
    });
  }
  for (const bad of [null, '', 'event/e1', '//evil.test/x', '/a/../b', 'https://evil.test/x', '/a\\b']) {
    it(`${JSON.stringify(bad)} is readable and inert`, async () => {
      const { findByTestId, getByText, queryByTestId } = await render(<SenseNudgesPanel load={async () => okList(row('n1', bad))} />);
      const r = await findByTestId('sense-nudge-n1');
      expect(getByText('Saved event starting soon')).toBeTruthy();
      expect(queryByTestId('sense-nudge-n1-inert')).toBeTruthy();
      expect(r.props.accessibilityRole).toBeUndefined();
      await fireEvent.press(r);
      expect(router.push).not.toHaveBeenCalled();
    });
  }
});

describe('Recent nudges — stale results and taps', () => {
  it('an old read cannot restore a nudge after the newer reload observed Compass off', async () => {
    const old = deferred<any>();
    const load = jest.fn().mockReturnValueOnce(old.promise).mockResolvedValueOnce({ state: 'off', call: null });
    const check = jest.fn().mockResolvedValue({ state: 'ok', value: { presenceLevel: 'active', evaluated: 0, delivered: [], suppressed: [], failedSources: [] } });
    const { findByTestId, queryByTestId } = await render(<SenseNudgesPanel load={load} check={check} />);
    await fireEvent.press(await findByTestId('sense-check-now'));
    await waitFor(() => expect(queryByTestId('sense-nudges-panel')).toBeNull());
    await act(async () => { old.resolve(okList(NUDGE)); await old.promise; });
    expect(queryByTestId('sense-nudge-n1')).toBeNull();
    expect(queryByTestId('sense-nudges-panel')).toBeNull();
  });

  it('an old read error cannot replace newer nudges', async () => {
    const old = deferred<any>();
    const load = jest.fn().mockReturnValueOnce(old.promise).mockResolvedValueOnce(okList(NUDGE));
    const check = jest.fn().mockResolvedValue({ state: 'ok', value: { presenceLevel: 'active', evaluated: 0, delivered: [], suppressed: [], failedSources: [] } });
    const { findByTestId, queryByTestId } = await render(<SenseNudgesPanel load={load} check={check} />);
    await fireEvent.press(await findByTestId('sense-check-now'));
    await findByTestId('sense-nudge-n1');
    await act(async () => { old.resolve({ state: 'unavailable', call: { kind: 'unavailable', status: 503, detail: 'late' } }); await old.promise; });
    expect(queryByTestId('sense-nudges-unavailable')).toBeNull();
    expect(queryByTestId('sense-nudge-n1')).toBeTruthy();
  });

  it('a delayed check retired by an account change shows nothing and starts no load', async () => {
    noteDiscoveryViewer('u:a');
    const slow = deferred<any>();
    const load = jest.fn().mockResolvedValue(okList(NUDGE));
    const check = jest.fn().mockReturnValueOnce(slow.promise);
    const { findByTestId, queryByTestId } = await render(<SenseNudgesPanel load={load} check={check} />);
    await findByTestId('sense-nudge-n1');
    await fireEvent.press(await findByTestId('sense-check-now'));
    expect(check).toHaveBeenCalledTimes(1);
    await act(async () => { noteDiscoveryViewer('u:b'); });
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2)); // the panel's own fresh read for B
    await act(async () => { slow.resolve(OK_CHECK); await slow.promise; });
    expect(load).toHaveBeenCalledTimes(2); // the retired check loaded nothing for anyone
    expect(queryByTestId('sense-check-result')).toBeNull();
  });

  it('switching A → B → A retires A\'s first read; sign-out reads fresh and a stale tap is inert', async () => {
    noteDiscoveryViewer('u:a');
    const first = deferred<any>();
    const load = jest.fn().mockReturnValueOnce(first.promise).mockResolvedValue(okList(row('n2', '/event/e2')));
    const { findByTestId, queryByTestId } = await render(<SenseNudgesPanel load={load} />);
    await act(async () => { noteDiscoveryViewer('u:b'); });
    await act(async () => { noteDiscoveryViewer('u:a'); });
    await findByTestId('sense-nudge-n2');
    await act(async () => { first.resolve(okList(row('n1', '/event/e1'))); await first.promise; });
    expect(queryByTestId('sense-nudge-n1')).toBeNull();
    const stale = await findByTestId('sense-nudge-n2');
    load.mockImplementation(() => new Promise(() => {}));
    await act(async () => { noteDiscoveryViewer('anon'); });
    await fireEvent.press(stale);
    expect(router.push).not.toHaveBeenCalled();
  });

  it('unmount retires an in-flight check, so it starts no load', async () => {
    const read = deferred<any>(); const chk = deferred<any>();
    const load = jest.fn().mockResolvedValueOnce(okList(NUDGE)).mockReturnValueOnce(read.promise);
    const check = jest.fn().mockReturnValueOnce(chk.promise);
    const out = await render(<SenseNudgesPanel load={load} check={check} />);
    await out.findByTestId('sense-nudge-n1');
    await fireEvent.press(await out.findByTestId('sense-check-now'));
    await out.unmount();
    await act(async () => { chk.resolve({ state: 'ok', value: { ...OK_CHECK.value, failedSources: [] } }); await chk.promise; });
    expect(load).toHaveBeenCalledTimes(1);
    expect(router.push).not.toHaveBeenCalled();
  });

  it('re-enabling Compass shows a fresh permitted read', async () => {
    const load = jest.fn().mockResolvedValueOnce({ state: 'off', call: null }).mockResolvedValueOnce(okList(NUDGE));
    const out = await render(<SenseNudgesPanel load={load} />);
    await waitFor(() => expect(out.queryByTestId('sense-nudges-panel')).toBeNull());
    await out.unmount();
    const again = await render(<SenseNudgesPanel load={load} />);
    expect(await again.findByTestId('sense-nudge-n1')).toBeTruthy();
  });
});

describe('Recent nudges — Check now', () => {
  it('runs one check at a time, keeps suppression and partial-source detail, and retries after failure', async () => {
    const run = deferred<any>();
    const check = jest.fn().mockReturnValueOnce(run.promise).mockResolvedValueOnce(OK_CHECK);
    const load = jest.fn().mockResolvedValue(okList());
    const { findByTestId, getByTestId, findByText } = await render(<SenseNudgesPanel load={load} check={check} />);
    const btn = await findByTestId('sense-check-now');
    await fireEvent.press(btn); await fireEvent.press(btn);
    expect(check).toHaveBeenCalledTimes(1);
    await act(async () => { run.resolve({ state: 'unavailable', call: { kind: 'unavailable', status: 503, detail: 'down' }, failedSources: ['settings'] }); await run.promise; });
    expect(await findByText("Couldn't run: your Sense settings.")).toBeTruthy();
    await fireEvent.press(getByTestId('sense-check-retry'));
    await findByText(/Weather change held back: quiet hours/);
    expect((await findByTestId('sense-check-partial')).props.children).toMatch(/route timing \(leave earlier\)/);
    expect(check).toHaveBeenCalledTimes(2);
  });
});
