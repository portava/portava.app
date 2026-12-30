/**
 * TM-live (WP-11) TRIP-F21 — free time, "I'm bored", opportunities, replan,
 * simulate, impact preview and Trip Pulse, through the REAL service
 * (tripFreeTime.ts → features/live/liveApi.ts + services/tripProjectionEnvelope.ts).
 * Only `fetch` is faked, answering in server/trips/readRoutes/tripProjections.ts's shapes.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { render, fireEvent, waitFor } from '@testing-library/react-native';

import { TripFreeTimeCard } from '../TripFreeTimeCard.tsx';
import { TripReplanCard } from '../TripReplanCard.tsx';
import { boredIdeasWords, changeOf, entryWords, tripClock, tripZoneNote, unreadWords } from '../tripFreeTime.ts';
import { _setLiveTestToken } from '../../../live/liveApi.ts';
import { _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession } from '../../../../services/discoveryViewerScope.ts';

process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test';
process.env.EXPO_PUBLIC_SUPABASE_URL = 'http://sb.test';
process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = 'anon';

const TRIP = '11111111-2222-4333-8444-555555555555';
const ENVELOPE = () => ({ projectionSchemaVersion: 1, generatedAt: new Date().toISOString(), sourceTripVersion: 7, freshness: 'live' });
const W = { id: 'w1', position: 'between', beginsAt: '2026-09-29T13:00:00Z', endsAt: '2026-09-29T17:00:00Z', durationMinutes: 240, origin: null, requiredDestination: { commitmentId: 'c1', arriveBy: '2026-09-29T17:30:00Z' }, participants: [], hardConstraints: [], confidence: 'MEDIUM', certified: false, reservedMinutes: 30, afterCommitmentId: null, beforeCommitmentId: 'c1' };
const EXP = { id: 'w1:saved:3', windowId: 'w1', candidateId: 'saved:3', placeId: null, name: 'Marble Mountains', primitive: 'x', verdict: 'EXECUTABLE', reasonCodes: [], arriveAt: '2026-09-29T13:30:00Z', leaveBy: '2026-09-29T16:30:00Z', stayMinutes: 150, travel: {}, participants: [], servesGoalIds: [], score: 0.8, properties: {}, explanation: ['fits the window with 30 min spare'], source: 'saved' };
const FREEDOM = { status: 200, body: { ...ENVELOPE(), tripId: TRIP, decisionId: 'd', windows: [W], derivedEvents: {}, conflicts: [], commitmentCount: 1, reading: 'one window' } };
const OPPS = (mode = 'NORMAL') => ({ status: 200, body: { ...ENVELOPE(), tripId: TRIP, decisionId: 'd', attention: { mode }, windows: [{ windowId: 'w1', window: {}, executable: [EXP], uncertain: [], notExecutable: [], candidates: 1 }], event: null, notify: {}, recorded: {}, sources: {}, derivedFrom: {}, reading: 'portfolio compiled' } });

type Ans = { status: number; body: unknown };
type Call = { method: string; path: string; body: any };
let calls: Call[] = [];
function serve(route: (method: string, path: string, body: any) => Ans | undefined) {
  (global as any).fetch = jest.fn(async (raw: string, init: RequestInit = {}) => {
    const u = new URL(raw);
    const method = (init.method ?? 'GET').toUpperCase();
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: u.pathname, body });
    const a = route(method, u.pathname, body) ?? { status: 404, body: { error: 'not_found' } };
    return { ok: a.status >= 200 && a.status < 300, status: a.status, json: async () => a.body };
  });
}
const base = (over: Record<string, Ans> = {}) => (m: string, p: string): Ans | undefined => {
  const key = `${m} ${p.replace(`/api/trips/${TRIP}`, '')}`;
  if (over[key]) return over[key];
  if (key === 'GET /freedom-windows') return FREEDOM;
  if (key === 'GET /opportunities') return OPPS();
  return undefined;
};

beforeEach(() => { calls = []; _setLiveTestToken(async () => 'tok'); });
afterEach(() => _setLiveTestToken(null));

describe('TRIP-F21 TripFreeTimeCard', () => {
  it('shows the free windows with the options compiled for them; Add to plan goes through the server', async () => {
    serve(base({ [`POST /opportunities/${encodeURIComponent(EXP.id)}/accept`]: { status: 201, body: { ok: true, duplicate: false, version: 8, eventId: 'e', planItem: {}, experienceId: EXP.id } } }));
    const { findByTestId, getByText, getByTestId } = await render(<TripFreeTimeCard tripId={TRIP} />);
    await findByTestId('trip-window-w1');
    expect(getByText('Marble Mountains')).toBeTruthy();
    fireEvent.press(getByTestId(`trip-window-option-${EXP.id}-add`));
    await waitFor(() => expect(getByTestId(`trip-window-option-${EXP.id}-result`).props.children).toBe('Added to your plan (tentative).'));
    expect(calls.some((c) => c.method === 'POST' && c.path === `/api/trips/${TRIP}/opportunities/${encodeURIComponent(EXP.id)}/accept`)).toBe(true);
  });

  it('with the kernel off, Add to plan says nothing was added, by name', async () => {
    serve(base({ [`POST /opportunities/${encodeURIComponent(EXP.id)}/accept`]: { status: 503, body: { ok: false, reason: 'TRIP_KERNEL_UNAVAILABLE', detail: null } } }));
    const { findByTestId, getByTestId } = await render(<TripFreeTimeCard tripId={TRIP} />);
    fireEvent.press(await findByTestId(`trip-window-option-${EXP.id}-add`));
    await waitFor(() => expect(getByTestId(`trip-window-option-${EXP.id}-result`).props.children).toBe('Not added. Changing the plan from here is not available yet. You can add it to the plan yourself.'));
  });

  it('a projection §19.1 refuses (another schema) is a failure, never a free day', async () => {
    serve(base({ 'GET /freedom-windows': { status: 200, body: { ...FREEDOM.body, projectionSchemaVersion: 2 } } }));
    const { findByTestId, queryByTestId } = await render(<TripFreeTimeCard tripId={TRIP} />);
    expect((await findByTestId('trip-free-failed'))).toBeTruthy();
    expect(queryByTestId('trip-free-none')).toBeNull();
  });

  it('under a non-NORMAL switch the options are withheld, and the card says why', async () => {
    serve(base({ 'GET /opportunities': OPPS('SAFETY_EVENT') }));
    const { findByTestId, queryByTestId } = await render(<TripFreeTimeCard tripId={TRIP} />);
    expect((await findByTestId('trip-opps-suppressed')).props.children).toBe('Ideas are on hold until everybody is safe.');
    expect(queryByTestId(`trip-window-option-${EXP.id}`)).toBeNull();
  });

  it("I'm bored: the window containing now and what fits in it; a failed ask is a failure", async () => {
    let ok = false;
    serve((m, p) => {
      if (m === 'GET' && p.endsWith('/bored')) {
        return ok ? { status: 200, body: { tripId: TRIP, now: '', window: { id: 'w1', beginsAt: W.beginsAt, endsAt: W.endsAt, durationMinutes: 240, minutesLeft: 120 }, nextWindow: null, candidates: { windowId: 'w1', executable: [EXP], uncertain: [], notExecutable: 0, suppressed: false }, readings: { window: 'free until 17:00', candidates: '1 executable, 0 uncertain, 0 not executable', touched: 'nothing' }, sourceTripVersion: 7 } }
          : { status: 503, body: { error: 'degraded_unavailable', reason: 'TRIP_PROJECTION_UNAVAILABLE', message: 'freedom read failed' } };
      }
      return base()(m, p);
    });
    const { findByTestId, getByTestId, queryByTestId } = await render(<TripFreeTimeCard tripId={TRIP} />);
    fireEvent.press(await findByTestId('trip-bored'));
    expect((await findByTestId('trip-bored-failed')).props.children).toBe("Couldn't load what you could do now. This is not an empty answer; it could not be read.");
    ok = true;
    fireEvent.press(getByTestId('trip-bored'));
    await findByTestId('trip-bored-answer');
    expect(getByTestId(`trip-bored-option-${EXP.id}`)).toBeTruthy();
    expect(getByTestId('trip-bored-window').props.children).toMatch(/^You are free until .*\d?\d:\d\d.[AP]M\. That is 2 h from now\.$/);
    expect(queryByTestId('trip-bored-reading')).toBeNull(); // the idea itself is listed; the server's count is no text for a traveler
  });
});

describe('a place whose crowd could not be checked', () => {
  const idea = (name: string, ...reasonCodes: string[]) => ({ ...EXP, id: name, name, reasonCodes });
  const said = (uncertain: unknown[], executable: unknown[] = []) => boredIdeasWords({ window: { id: 'w1' }, candidates: { windowId: 'w1', executable, uncertain, notExecutable: 0, suppressed: false } } as never);
  const LEFT_OUT = 'Some places are left out for now, because we could not check whether it is dangerously crowded there. Try again in a moment.';
  it('is not suggested, and the reason is the true one', () => {
    expect(said([idea('Green park', 'EXPERIENCE_CROWD_UNKNOWN')])).toBe(LEFT_OUT);
    expect(said([idea('Green park', 'EXPERIENCE_HOURS_UNKNOWN', 'EXPERIENCE_CROWD_UNKNOWN')], [EXP])).toBe(LEFT_OUT);
    expect(said([idea('Green park', 'EXPERIENCE_CROWD_UNKNOWN'), idea('Museum', 'EXPERIENCE_HOURS_UNKNOWN')])).toBe(`Could work too, but the opening hours or the way there are not certain: Museum. ${LEFT_OUT}`);
    expect(said([idea('Museum', 'EXPERIENCE_HOURS_UNKNOWN')])).toBe('Could work too, but the opening hours or the way there are not certain: Museum.');
    expect(said([{ ...EXP, name: 'Museum' }])).toBe('Could work too, but the opening hours or the way there are not certain: Museum.'); // an older server sends no reasons
    expect(said([])).toBe('Save a few places to this trip to get ideas here.');
  });
  it.each([[['EXPERIENCE_CROWD_UNKNOWN'], 'Not added. We could not check whether it is dangerously crowded there. Try again in a moment.'], [['EXPERIENCE_HOURS_UNKNOWN'], 'That no longer fits into this free time.']])('"Add to plan" refused for %s says so', async (reasonCodes, words) => {
    serve(base({ [`POST /opportunities/${encodeURIComponent(EXP.id)}/accept`]: { status: 409, body: { ok: false, error: 'not_executable', reason: 'UNCERTAIN', reasonCodes, detail: 'x' } } }));
    const { findByTestId, getByTestId } = await render(<TripFreeTimeCard tripId={TRIP} />);
    fireEvent.press(await findByTestId(`trip-window-option-${EXP.id}-add`));
    await waitFor(() => expect(getByTestId(`trip-window-option-${EXP.id}-result`).props.children).toBe(words));
  });
});

describe('the clock of the trip, not of the phone', () => {
  const ZONES = [['Pacific/Kiritimati', '3:30 AM–6:30 AM', '3:00 AM–7:00 AM · 4 h (estimate)'], ['Pacific/Pago_Pago', '2:30 AM–5:30 AM', '2:00 AM–6:00 AM · 4 h (estimate)']];
  const textOf = (n: any): string => (typeof n === 'string' ? n : (n?.children ?? []).map(textOf).join(''));
  it.each(ZONES)('in %s a window and a venue visit read in local hours, and the zone is named', async (timezone, visit, windowLine) => {
    serve(base({ 'GET /freedom-windows': { status: 200, body: { ...FREEDOM.body, tripBounds: { start: null, end: null, timezone } } } }));
    const { findByTestId, toJSON } = await render(<TripFreeTimeCard tripId={TRIP} />);
    await findByTestId(`trip-window-option-${EXP.id}`);
    const all = textOf({ children: [toJSON()].flat() });
    expect(all).toContain(windowLine);
    expect(all).toContain(`${visit} · 2 h 30 min there`);
    expect(all).toMatch(/(Tue 29|Wed 30) Sep, [23]:00 AM–/); // on another day than today, the day is named
    if (timezone !== Intl.DateTimeFormat().resolvedOptions().timeZone) expect(all).toContain(`Times are in ${timezone.split('/')[1].replace(/_/g, ' ')} time.`);
  });
  it('an unknown or missing zone falls back to the device clock without naming one', () => {
    const iso = '2026-09-29T13:30:00Z';
    const d = new Date(iso);
    const device = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    expect([tripClock(iso, null), tripClock(iso, 'Not/AZone'), tripClock(null, 'Asia/Tokyo'), tripZoneNote(null)]).toEqual([device, device, '?', null]);
  });
});

describe('TRIP-F21 TripReplanCard', () => {
  it('another day is compared in words, without a raw date', () => {
    const entry = (reason: string, detail: string) => entryWords({ op: 'move', reason, detail } as never);
    expect(entry('ALTERNATE_DATE', 'Available time on 2026-12-30')).toBe('There is free time for it on that day');
    expect(entry('NO_CHANGE_NEEDED', 'No alternative slot was found on 2026-12-30')).toBe('No other time was found on that day');
  });

  const PULSE = { status: 200, body: { ...ENVELOPE(), tripId: TRIP, decisionId: 'd', attention: { mode: 'NORMAL' }, signals: [{ kind: 'rain_arriving' }, { kind: 'rain_arriving' }, { kind: 'a_new_kind' }], dropped: [{}], sources: [{ name: 'weather', status: 'ok' }, { name: 'transit', status: 'unread' }], transportReliability: [], context: {}, derivedFrom: {}, reading: 'two signals kept' } };
  const ENTRY = { op: 'move', planId: 'p1', title: 'Museum', from: { startsAt: '2026-09-29T14:00:00Z', endsAt: null }, to: { startsAt: '2026-09-29T15:30:00Z', endsAt: '2026-09-29T16:30:00Z' }, reason: 'PLAN_IN_CONFLICT', detail: 'clashes with lunch', sharedMutation: true, impact: null, experienceId: null };
  const REPLAN = (created: unknown[] = [], skipped: string | null = null) => ({ status: 200, body: { tripId: TRIP, sourceTripVersion: 7, reviewToken:'current', unread: [], diff: { day: '2026-09-29', entries: [{ ...ENTRY, op: 'keep' }, ENTRY], counts: {}, proposals: [ENTRY], requiresUserConfirmation: false, summary: '1 move' }, proposals: { created, skipped } } });

  it('pulse says what is new in words, each once, and names the source it could not read', async () => {
    serve((m, p) => (m === 'GET' && p.endsWith('/pulse') ? PULSE : undefined));
    const { findByTestId, getByTestId, getAllByText, queryByText } = await render(<TripReplanCard tripId={TRIP} />);
    expect((await findByTestId('trip-pulse-counts')).props.children).toBe('New around your trip:');
    expect(getAllByText('• Rain is coming. An outdoor plan may need another idea.', { normalizer: (x) => x }).length).toBe(1);
    expect(queryByText(/signal|kept|filtered/)).toBeNull();
    expect(getByTestId('trip-pulse-unread').props.children.join('')).toMatch(/transit/);
  });

  it.each([['Pacific/Kiritimati', 'Wed 30 Sep, 5:30 AM'], ['Pacific/Pago_Pago', '4:30 AM']])('a replan for a trip in %s shows the slot there', async (timezone, shown) => {
    serve((m, p) => (m === 'GET' && p.endsWith('/pulse') ? PULSE : m === 'POST' && p.endsWith('/replan') ? { ...REPLAN(), body: { ...REPLAN().body, timezone } } : undefined));
    const { findByTestId, getByText } = await render(<TripReplanCard tripId={TRIP} />);
    fireEvent.press(await findByTestId('trip-replan'));
    await findByTestId('trip-replan-diff');
    expect(getByText(`Move Museum → ${shown}`)).toBeTruthy();
  });

  it('replan shows a diff and changes nothing; simulate and impact read one change; proposals are sent only when asked', async () => {
    serve((m, p, body) => {
      if (m === 'GET' && p.endsWith('/pulse')) return PULSE;
      if (m === 'POST' && p.endsWith('/replan')) return body?.createProposals ? REPLAN([{ entryIndex: 1, proposalId: 'prop-1', duplicate: false, reason: null }]) : REPLAN();
      if (m === 'POST' && p.endsWith('/simulate')) return { status: 200, body: { tripId: TRIP, sourceTripVersion: 7, unread: [], simulation: { change: 'move', feasibility: 'FEASIBLE', reasonCode: null, conflicts: [], impact: { summary: 'moves Museum' }, windowAfter: null, explanation: ['fits 15:30–16:30'] } } };
      if (m === 'POST' && p.endsWith('/proposals/preview')) return { status: 200, body: { tripId: TRIP, sourceTripVersion: 7, unread: [], preview: { summary: 'Moves Museum; 2 people affected', changesConfirmedPlan: false, affectedParticipants: ['a', 'b'], bookingSideEffects: { bookingsAtRisk: [] }, governance: { suggestedDecisionRule: 'majority' } } } };
      return undefined;
    });
    const { findByTestId, getByTestId, queryByTestId } = await render(<TripReplanCard tripId={TRIP} />);
    fireEvent.press(await findByTestId('trip-replan'));
    await findByTestId('trip-replan-diff');
    expect(queryByTestId('trip-replan-entry-0')).toBeNull(); // `keep` is not a change
    expect(calls.find((c) => c.path.endsWith('/replan'))!.body).toEqual({});
    fireEvent.press(getByTestId('trip-replan-entry-1-simulate'));
    await waitFor(() => expect(getByTestId('trip-replan-entry-1-simulation').props.children).toBe('This works with the rest of the plan.'));
    expect(calls.find((c) => c.path.endsWith('/simulate'))!.body).toEqual({ change: { kind: 'move_plan', targetId: 'p1', startsAt: '2026-09-29T15:30:00Z', endsAt: '2026-09-29T16:30:00Z' } });
    fireEvent.press(getByTestId('trip-replan-entry-1-impact'));
    await waitFor(() => expect(getByTestId('trip-replan-entry-1-impact-result').props.children).toBe('It touches 2 travelers. Most of the crew has to agree.'));
    fireEvent.press(getByTestId('trip-replan-propose'));
    await waitFor(() => expect(getByTestId('trip-replan-sent').props.children).toBe('1 proposal sent to the crew.'));
    expect(calls.filter((c) => c.path.endsWith('/replan'))[1].body).toEqual({ createProposals: true,day:'2026-09-29',reviewToken:'current' });
  });

  it('CB100: the reader learns in words that their own Safe Return is touched, on their screen only', async () => {
    const ME = '33333333-3333-4333-8333-333333333333', MATE = '44444444-4444-4444-8444-444444444444';
    const running = (id: string) => `${id} has an active Safe Return session; a changed return time must reach it`;
    let safetyImplications = [running(ME)];
    serve((m, p) => {
      if (m === 'GET' && p.endsWith('/pulse')) return PULSE;
      if (m === 'POST' && p.endsWith('/replan')) return REPLAN([{ entryIndex: 1, proposalId: 'prop-1', duplicate: false, reason: null }]);
      if (m === 'POST' && p.endsWith('/simulate')) return { status: 200, body: { simulation: { feasibility: 'FEASIBLE', conflicts: [], impact: { summary: 'x', safetyImplications }, explanation: ['fits'] } } };
      if (m === 'POST' && p.endsWith('/proposals/preview')) return { status: 200, body: { preview: { summary: 'move plan; 2 safety implication(s)', safetyImplications, governance: { suggestedDecisionRule: 'majority' } } } };
      return undefined;
    });
    setDiscoveryViewerFromSession(ME);
    _setLiveTestToken(async () => `e30.${btoa(JSON.stringify({ sub: ME }))}.x`);
    try {
      const { findByTestId, getByTestId, queryByText } = await render(<TripReplanCard tripId={TRIP} />);
      const told = async (what: 'simulate' | 'impact', at: string) => {
        await fireEvent.press(getByTestId(`trip-replan-entry-1-${what}`));
        await waitFor(() => expect(getByTestId(at).props.children).not.toBe('…'));
        return String(getByTestId(at).props.children);
      };
      fireEvent.press(await findByTestId('trip-replan'));
      await findByTestId('trip-replan-diff');
      for (const text of [await told('impact', 'trip-replan-entry-1-impact-result'), await told('simulate', 'trip-replan-entry-1-simulation')]) {
        expect(text).toContain('Your Safe Return is still open. Open it to check it against this change, or to confirm that you are safe.');
        expect(text).not.toMatch(/running/); // the server sends the same line after the time ran out
        expect(text).not.toContain(ME);
      }
      await fireEvent.press(getByTestId('trip-replan-propose'));
      await waitFor(() => expect(getByTestId('trip-replan-sent')).toBeTruthy());
      expect(JSON.stringify(calls.map((c) => c.body))).not.toMatch(/safe|return/i);

      safetyImplications = [running(MATE)];
      const other = await told('impact', 'trip-replan-entry-1-impact-result');
      expect(other).toContain('Somebody on this plan has an open Safe Return. Tell them about the change.');
      expect(other).not.toMatch(/running|help|ran out|missed/i);
      expect(other).not.toContain(MATE);
      safetyImplications = [];
      expect(await told('impact', 'trip-replan-entry-1-impact-result')).not.toMatch(/Safe Return|late at night/);
      expect(queryByText(/Safe Return/)).toBeTruthy(); // the simulation made before still says it
    } finally { _resetDiscoveryViewerScopeForTests(); }
  });

  it.each([
    ['10:00 in Tokyo, late in UTC', 'Asia/Tokyo', '2026-09-29T01:00:00.000Z', false],
    ['23:00 in Tokyo, afternoon in UTC', 'Asia/Tokyo', '2026-09-29T14:00:00.000Z', true],
    ['a trip without a zone', null, '2026-09-29T01:00:00.000Z', false],
    ['a trip without a zone, sent as UTC', 'UTC', '2026-09-29T01:00:00.000Z', false],
    ['a zone the phone does not know', 'Mars/Base', '2026-09-29T01:00:00.000Z', false],
  ])('the hour of a move is judged on the trip\'s clock in the app, whatever an old server says: %s', async (_what, timezone, startsAt, late) => {
    const move = { ...ENTRY, to: { startsAt, endsAt: null } };
    for (const serverSaysLate of [true, false]) {
      const safetyImplications = serverSaysLate ? ['the new slot is late at night; return logistics change'] : [];
      const summary = `move plan; no commitment conflict${serverSaysLate ? '; 1 safety implication(s)' : ''}`;
      serve((m, p) => {
        if (m === 'GET' && p.endsWith('/pulse')) return PULSE;
        if (m === 'POST' && p.endsWith('/replan')) { const r = REPLAN(); return { ...r, body: { ...r.body, ...(timezone ? { timezone } : {}), diff: { ...r.body.diff, entries: [move] } } }; }
        if (m === 'POST' && p.endsWith('/simulate')) return { status: 200, body: { simulation: { feasibility: 'FEASIBLE', conflicts: [], impact: { summary, safetyImplications }, explanation: [summary] } } };
        if (m === 'POST' && p.endsWith('/proposals/preview')) return { status: 200, body: { preview: { summary, safetyImplications, governance: {} } } };
        return undefined;
      });
      const { findByTestId, getByTestId, unmount } = await render(<TripReplanCard tripId={TRIP} />);
      await fireEvent.press(await findByTestId('trip-replan'));
      await findByTestId('trip-replan-diff');
      for (const [what, at] of [['simulate', 'simulation'], ['impact', 'impact-result']]) {
        await fireEvent.press(getByTestId(`trip-replan-entry-0-${what}`));
        await waitFor(() => expect(getByTestId(`trip-replan-entry-0-${at}`).props.children).not.toBe('…'));
        const text = String(getByTestId(`trip-replan-entry-0-${at}`).props.children);
        expect(text.includes('The new time is late at night. Check how everybody gets back.')).toBe(late);
        if (!late) expect(text).not.toMatch(/safety implication/);
      }
      await unmount();
    }
  });

  it('Simulate, Impact and the replan say what could not be read, with a plain sentence for Safe Return', async () => {
    let unread: string[] = ['safe_return_sessions', 'trip_commitments', 'trip_new_table'];
    serve((m, p) => {
      if (m === 'GET' && p.endsWith('/pulse')) return PULSE;
      if (m === 'POST' && p.endsWith('/replan')) { const r = REPLAN(); return { ...r, body: { ...r.body, unread } }; }
      if (m === 'POST' && p.endsWith('/simulate')) return { status: 200, body: { unread, simulation: { feasibility: 'FEASIBLE', conflicts: [], impact: { summary: 'x', safetyImplications: [] }, explanation: ['fits'] } } };
      if (m === 'POST' && p.endsWith('/proposals/preview')) return { status: 200, body: { unread, preview: { summary: 'move plan; no commitment conflict', safetyImplications: [], governance: {} } } };
      return undefined;
    });
    const { findByTestId, getByTestId } = await render(<TripReplanCard tripId={TRIP} />);
    await fireEvent.press(await findByTestId('trip-replan'));
    await findByTestId('trip-replan-diff');
    const told = async (what: string, at: string) => {
      await fireEvent.press(getByTestId(`trip-replan-entry-1-${what}`));
      await waitFor(() => expect(getByTestId(`trip-replan-entry-1-${at}`).props.children).not.toBe('…'));
      return String(getByTestId(`trip-replan-entry-1-${at}`).props.children);
    };
    const texts = async () => [await told('simulate', 'simulation'), await told('impact', 'impact-result')];
    for (const text of [...await texts(), String(getByTestId('trip-replan-unread').props.children)]) {
      expect(text).toContain("Worked out without: the commitments, trip new table (couldn't be read).");
      expect(text).toContain('Could not check whether a Safe Return is open.');
      expect(text).not.toMatch(/safe_return|trip_/);
    }
    unread = [];
    for (const text of await texts()) expect(text).not.toMatch(/Could not check|Worked out without/);
  });

  it('what could not be read about Safe Return never contradicts the reader\'s own open one', () => {
    const generic = 'Could not check whether a Safe Return is open.';
    const others = 'Could not check whether somebody else on the trip has an open Safe Return.';
    expect(unreadWords(['trip_crew_location_preferences'])).toEqual([others]); // the reader's own is known then
    expect(unreadWords(['safe_return_sessions'])).toEqual([generic]);
    expect(unreadWords(['trip_crew_location_preferences', 'safe_return_sessions'])).toEqual([generic]);
  });

  it('an own open Safe Return and unread sharing preferences are both said, on one card', async () => {
    const ME = '33333333-3333-4333-8333-333333333333';
    setDiscoveryViewerFromSession(ME);
    _setLiveTestToken(async () => `e30.${btoa(JSON.stringify({ sub: ME }))}.x`);
    try {
      serve((m, p) => {
        if (m === 'GET' && p.endsWith('/pulse')) return PULSE;
        if (m === 'POST' && p.endsWith('/replan')) return REPLAN();
        if (m === 'POST' && p.endsWith('/proposals/preview')) return { status: 200, body: { unread: ['trip_crew_location_preferences'], preview: { summary: 'move plan', safetyImplications: [`${ME} has an active Safe Return session; a changed return time must reach it`], governance: {} } } };
        return undefined;
      });
      const { findByTestId, getByTestId } = await render(<TripReplanCard tripId={TRIP} />);
      await fireEvent.press(await findByTestId('trip-replan'));
      await findByTestId('trip-replan-diff');
      await fireEvent.press(getByTestId('trip-replan-entry-1-impact'));
      await waitFor(() => expect(String(getByTestId('trip-replan-entry-1-impact-result').props.children)).toContain('Your Safe Return is still open.'));
      const text = String(getByTestId('trip-replan-entry-1-impact-result').props.children);
      expect(text).toContain('Could not check whether somebody else on the trip has an open Safe Return.');
      expect(text).not.toContain('Could not check whether a Safe Return is open.');
    } finally { _resetDiscoveryViewerScopeForTests(); }
  });

  it('proposals the server skipped (kernel off) are said to be skipped, not sent', async () => {
    serve((m, p, body) => {
      if (m === 'GET' && p.endsWith('/pulse')) return PULSE;
      if (m === 'POST' && p.endsWith('/replan')) return REPLAN([], body?.createProposals ? 'trip_kernel_enabled is false' : null);
      return undefined;
    });
    const { findByTestId, getByTestId } = await render(<TripReplanCard tripId={TRIP} />);
    fireEvent.press(await findByTestId('trip-replan'));
    fireEvent.press(await findByTestId('trip-replan-propose'));
    await waitFor(() => expect(getByTestId('trip-replan-sent').props.children).toBe('Nothing was sent to the crew. Sending proposals from here is not available yet.'));
  });

  it('changeOf: cancel and add map to §9.4 kinds; keep is no change', () => {
    expect(changeOf({ ...ENTRY, op: 'cancel' } as any)).toEqual({ kind: 'cancel_plan', targetId: 'p1' });
    expect(changeOf({ ...ENTRY, op: 'add', planId: null } as any)).toMatchObject({ kind: 'add_plan', targetId: null, title: 'Museum' });
    expect(changeOf({ ...ENTRY, op: 'keep' } as any)).toBeNull();
  });
});
