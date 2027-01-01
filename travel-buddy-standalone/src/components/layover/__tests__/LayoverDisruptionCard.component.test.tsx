/**
 * LayoverDisruptionCard — census-layover L148, L149, L231: a traveller reports
 * a disruption from the layover screen, and sees what the SERVER did with it.
 *
 *   L148  §15.2 "CONNECTION → DELAYED → SEVERE_DELAY → OVERNIGHT
 *                ↘ CANCELLED → REBOOKING / RECOVERY"
 *   L149  §15.2 "Disruption may expand or shrink the FreedomWindow. Recompute;
 *                do not simply append delay minutes."
 *   L231  §21.1 "Flight cancellation → Transition to disruption/recovery"
 *
 * ── WHAT IS DRIVEN ───────────────────────────────────────────────────────────
 * The REAL card over the REAL service (`services/layoverDisruption.ts`): only
 * `fetch` and the token helper are replaced. So every case pins the wire as
 * well as the screen — the URL, the method and the body the route's
 * `disruptionSchema` reads — and the server's answer is a body shaped exactly
 * as `routes/airport.ts` writes it.
 *
 * ── WHAT WOULD TURN THIS RED ─────────────────────────────────────────────────
 * A card that labelled a state from its own reading of the delay (case 2), that
 * printed a window delta it subtracted (case 5), that offered rebooking help
 * the server says does not exist (case 6), that sent a cancellation on one
 * tap (case 7), or that forgot the server's recorded answer on a reload
 * (case 9).
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { LayoverDisruptionCard } from '../LayoverDisruptionCard.tsx';
import { readRememberedDisruption } from '../../../services/layoverDisruption.ts';

// NOTE: intentional stub — the real helper reads a Supabase session through the
// native SecureStore adapter; this suite is about the disruption wire, and a
// fixed token lets it assert the Authorization header the route requires.
jest.mock('../../../services/apiToken', () => ({
  freshToken: jest.fn(async () => 'test-token'),
}));

// NOTE: intentional stub — the phone's own date and time wheels need a native runtime. What the form hands to each field,
// and what it does with a day or an hour that is chosen there, is what this file reads.
type Field = { value: Date | null; onChange: (d: Date) => void; onClear?: () => void; minimumDate?: Date };
const mockFields: Record<string, Field> = {};
jest.mock('../../DateTimePickerField', () => ({ DatePickerField: (props: Field & { label: string }) => { mockFields[props.label] = props; return null; } }));
const shown = (label: string) => { const v = mockFields[label].value; return v && `${v.getFullYear()}-${v.getMonth() + 1}-${v.getDate()} ${v.getHours()}:${String(v.getMinutes()).padStart(2, '0')}`; };
const pick = (label: string, d: Date) => act(async () => { mockFields[label].onChange(d); });
/** The day and the hour it leaves, as the two fields give them: the day at midnight, the hour on any day. */
const pickDeparture = async (day: [number, number, number], h: number, min: number) => { await pick('Day it leaves', new Date(day[0], day[1] - 1, day[2])); await pick('Time it leaves', new Date(2020, 0, 1, h, min)); };

const NOW = Date.now();
const HOUR = 3_600_000;

type Answer = { status: number; body: unknown };
let answers: Answer[] = [];
let calls: Array<{ url: string; init: any }> = [];
let fetchRejects = false;

function respond(a: Answer) {
  return { ok: a.status >= 200 && a.status < 300, status: a.status, json: async () => a.body };
}

beforeEach(async () => {
  await AsyncStorage.clear();
  answers = [];
  calls = [];
  fetchRejects = false;
  (global as any).fetch = jest.fn(async (url: string, init: any) => {
    calls.push({ url, init });
    if (fetchRejects) throw new TypeError('Network request failed');
    const next = answers.shift();
    if (!next) throw new Error('test: no server answer queued');
    return respond(next);
  });
});

const POSTURE = {
  recoveryNeeded: false,
  rebooking: { available: false, reason: 'no_airline_integration' },
  airlineContact: { available: false, reason: 'no_airline_directory' },
  airportHelp: { available: false, reason: 'no_airport_help_directory' },
};

/** The body `POST /:id/disruption` writes, with the parts a case varies. */
function serverBody(over: {
  state: string; previousState?: string; previousStateSource?: string;
  event?: Record<string, unknown>; recompute?: unknown; recoveryNeeded?: boolean; stateRecorded?: boolean;
  ok?: boolean; recovery?: unknown;
}) {
  return {
    ...(over.ok === false ? { ok: false, error: 'db_error', message: 'We applied this change but could not record it. Check your flight status again in a moment.' } : { ok: true }),
    disruption: {
      source: 'traveller',
      previousState: over.previousState ?? 'CONNECTION',
      previousStateSource: over.previousStateSource ?? 'default',
      state: over.state,
      event: over.event ?? { kind: 'cancellation' },
      baselineDepartureTime: new Date(NOW + 6 * HOUR).toISOString(),
      stateRecorded: over.stateRecorded ?? true,
    },
    recompute: over.recompute ?? null,
    recovery: over.recovery !== undefined ? over.recovery : { ...POSTURE, recoveryNeeded: over.recoveryNeeded ?? false },
    safeReturn: null,
    certification: { engineVersion: 'v', feasibilityVersion: 'v', inputHash: 'h', computedAt: new Date(NOW).toISOString(), verdict: 'tight', confidence: 'LOW', bufferPercentile: 'p90' },
  };
}

async function mount(over: Partial<React.ComponentProps<typeof LayoverDisruptionCard>> = {}) {
  const onReported = jest.fn();
  const view = await render(
    <LayoverDisruptionCard
      sessionId="sess-1"
      canReport
      timezone="Asia/Bangkok"
      departureLocal="2026-09-08 23:00"
      onReported={onReported}
      {...over}
    />,
  );
  return { onReported, view };
}

function sentBody(i = 0): Record<string, unknown> {
  return JSON.parse(String(calls[i].init.body));
}

describe('L148 — the traveller reports, the server decides the state', () => {
  it('1. a delay sent as the new LOCAL departure reaches the route and the server state is shown', async () => {
    answers.push({ status: 200, body: serverBody({ state: 'DELAYED', event: { kind: 'delay', delayMinutes: 30 } }) });
    const { onReported } = await mount();

    await fireEvent.press(screen.getByTestId('layover-disruption-open-delay'));
    // Pre-filled with the server's own local departure, so the traveller changes a time rather than starts from nothing.
    expect(shown('Day it leaves')).toBe('2026-9-8 0:00');
    expect(shown('Time it leaves')).toMatch(/ 23:00$/);
    expect(shown('Boarding starts')).toBeNull();
    await pick('Time it leaves', new Date(2020, 0, 1, 23, 30));
    await fireEvent.press(screen.getByTestId('layover-disruption-send-new-departure'));

    await waitFor(() => expect(screen.getByTestId('layover-disruption-state-DELAYED')).toBeTruthy());
    // The wire: the route, POST, the token, and the local wall time as the schema names it.
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toMatch(/\/api\/airport\/sessions\/sess-1\/disruption$/);
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.headers.Authorization).toBe('Bearer test-token');
    expect(sentBody()).toEqual({ kind: 'delay', newDepartureLocal: '2026-09-08 23:30' });
    // The server's previous state and where it came from.
    expect(String(screen.getByTestId('layover-disruption-previous').props.children.join(''))).toMatch(/On schedule\. Nothing had been reported/);
    // The source is said: there is no flight feed.
    expect(screen.getByText('This is your own report. Rumazi gets no news from airlines.')).toBeTruthy();
    expect(screen.getByText(/Total delay counted from your original departure: 30m/)).toBeTruthy();
    expect(onReported).toHaveBeenCalledTimes(1);
  });

  it('2. the card shows the SERVER\'s state even where no client rule would produce it', async () => {
    // A 30-minute total with SEVERE_DELAY back: a client that labelled the state
    // from the minutes it sent would print "Delayed" here.
    answers.push({ status: 200, body: serverBody({ state: 'SEVERE_DELAY', previousState: 'DELAYED', previousStateSource: 'ledger', event: { kind: 'delay', delayMinutes: 30 } }) });
    await mount();
    await fireEvent.press(screen.getByTestId('layover-disruption-open-delay'));
    await fireEvent.changeText(screen.getByTestId('layover-disruption-delay-minutes'), '30');
    await fireEvent.press(screen.getByTestId('layover-disruption-send-delay-minutes'));

    await waitFor(() => expect(screen.getByTestId('layover-disruption-state-SEVERE_DELAY')).toBeTruthy());
    expect(sentBody()).toEqual({ kind: 'delay', delayMinutes: 30 });
    expect(screen.queryByTestId('layover-disruption-state-DELAYED')).toBeNull();
    // The WORDS a traveller reads are the server's state too, not only the testID.
    expect(screen.getByTestId('layover-disruption-state-SEVERE_DELAY').props.children).toBe('Severely delayed');
    // The previous state is the ledger's, and the card says nothing about "nothing reported".
    expect(String(screen.getByTestId('layover-disruption-previous').props.children.join(''))).toBe('Before this report: Delayed');
  });

  it('3. a state this build has no label for is shown as its own code, not mapped onto a neighbour', async () => {
    answers.push({ status: 200, body: serverBody({ state: 'HOLDING_PATTERN', event: { kind: 'on_time' } }) });
    await mount();
    await fireEvent.press(screen.getByTestId('layover-disruption-report-on_time'));
    await waitFor(() => expect(screen.getByTestId('layover-disruption-state-HOLDING_PATTERN')).toBeTruthy());
    expect(screen.getByText('HOLDING_PATTERN')).toBeTruthy();
    expect(sentBody()).toEqual({ kind: 'on_time' });
  });

  it('4. a total-minutes report moves no schedule, and the card says the window was NOT recomputed', async () => {
    answers.push({ status: 200, body: serverBody({ state: 'DELAYED', event: { kind: 'delay', delayMinutes: 90 } }) });
    await mount();
    await fireEvent.press(screen.getByTestId('layover-disruption-open-delay'));
    await fireEvent.changeText(screen.getByTestId('layover-disruption-delay-minutes'), '90');
    await fireEvent.press(screen.getByTestId('layover-disruption-send-delay-minutes'));
    await waitFor(() => expect(screen.getByTestId('layover-disruption-state-DELAYED')).toBeTruthy());
    expect(screen.queryByTestId('layover-disruption-recompute')).toBeNull();
    expect(screen.getByTestId('layover-disruption-no-recompute').props.children).toBe('The times on this page stay as they are. Only a new departure time changes them: enter it below once you know it.');
  });
});

describe('L149 — the window is the server\'s recompute, before and after', () => {
  const recompute = (over: Record<string, unknown> = {}) => ({
    scheduleDeltaMinutes: 120,
    usableMinutesDelta: 70,
    recomputedNotAppended: true,
    returnStateChanged: false,
    before: { usableMinutes: 190, returnState: 'NORMAL', hardReturnTime: new Date(NOW + 3 * HOUR).toISOString() },
    after: { usableMinutes: 260, returnState: 'NORMAL', hardReturnTime: new Date(NOW + 4 * HOUR).toISOString(), hardReturnLocal: '20:40' },
    ...over,
  });

  it('5. it EXPANDED by less than the delay: both sides, the server\'s delta, and recomputedNotAppended', async () => {
    answers.push({ status: 200, body: serverBody({ state: 'DELAYED', event: { kind: 'delay', delayMinutes: 120 }, recompute: recompute() }) });
    await mount();
    await fireEvent.press(screen.getByTestId('layover-disruption-open-delay'));
    await pickDeparture([2026, 9, 9], 1, 0);
    await fireEvent.press(screen.getByTestId('layover-disruption-send-new-departure'));

    await waitFor(() => expect(screen.getByTestId('layover-disruption-recompute')).toBeTruthy());
    expect(screen.getByText(/Time outside the airport: 4h 20m\. It was 3h 10m\./)).toBeTruthy();
    // The airport-local hard return is the server's string, verbatim.
    expect(screen.getByText(/Be back at the airport by 8:40.PM\. It was /)).toBeTruthy();
    expect(screen.getByText('Way back: On track.')).toBeTruthy();
    expect(screen.getByTestId('layover-disruption-recomputed-not-appended')).toBeTruthy();
    expect(screen.getByText('Your flight leaves 2h later. Your time outside the airport is 1h 10m longer: we worked it out again, and did not just add the difference.')).toBeTruthy();
  });

  it('6. it SHRANK although the flight moved later, and the card prints the server\'s number, not a subtraction', async () => {
    // usableMinutesDelta is deliberately NOT after − before (300 − 345 = −45):
    // the card prints what the server sent and subtracts nothing itself.
    answers.push({
      status: 200,
      body: serverBody({
        state: 'DELAYED', event: { kind: 'delay', delayMinutes: 120 },
        recompute: recompute({
          usableMinutesDelta: -44, returnStateChanged: true,
          before: { usableMinutes: 345, returnState: 'NORMAL', hardReturnTime: new Date(NOW + 3 * HOUR).toISOString() },
          after: { usableMinutes: 300, returnState: 'RETURN_SOON', hardReturnTime: new Date(NOW + 2 * HOUR).toISOString(), hardReturnLocal: '18:05' },
        }),
      }),
    });
    await mount();
    await fireEvent.press(screen.getByTestId('layover-disruption-open-delay'));
    await pickDeparture([2026, 9, 9], 1, 0);
    await fireEvent.press(screen.getByTestId('layover-disruption-send-new-departure'));

    await waitFor(() => expect(screen.getByTestId('layover-disruption-recompute')).toBeTruthy());
    expect(screen.getByText(/Time outside the airport: 5h\. It was 5h 45m\./)).toBeTruthy();
    expect(screen.getByText(/Your time outside the airport is 44m shorter/)).toBeTruthy();
    expect(screen.getByText('Way back: Head back soon. It was: On track.')).toBeTruthy();
    expect(screen.getByText(/Be back at the airport by 6:05.PM\./)).toBeTruthy();
  });

  it('6b. when the recompute moved the window by exactly the flight\'s minutes, it says so rather than claiming a non-linear result', async () => {
    answers.push({ status: 200, body: serverBody({ state: 'DELAYED', event: { kind: 'delay', delayMinutes: 120 }, recompute: recompute({ usableMinutesDelta: 120, recomputedNotAppended: false }) }) });
    await mount();
    await fireEvent.press(screen.getByTestId('layover-disruption-open-delay'));
    await fireEvent.press(screen.getByTestId('layover-disruption-send-new-departure'));
    await waitFor(() => expect(screen.getByTestId('layover-disruption-recomputed-same')).toBeTruthy());
    expect(screen.queryByTestId('layover-disruption-recomputed-not-appended')).toBeNull();
  });
});

describe('L231 — a cancellation moves to CANCELLED, states the recovery posture, and offers REBOOKING / RECOVERY next', () => {
  it('7. one tap on "Cancelled" sends NOTHING: it asks first, because the server keeps a cancellation', async () => {
    await mount();
    await fireEvent.press(screen.getByTestId('layover-disruption-report-cancellation'));
    expect(screen.getByTestId('layover-disruption-confirm')).toBeTruthy();
    expect(calls).toHaveLength(0);
    await fireEvent.press(screen.getByTestId('layover-disruption-confirm-back'));
    expect(screen.queryByTestId('layover-disruption-confirm')).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('8. CANCELLED with recoveryNeeded: every kind of help reads unavailable with its reason, and the rebooking reports are offered', async () => {
    answers.push({ status: 200, body: serverBody({ state: 'CANCELLED', recoveryNeeded: true }) });
    const { onReported } = await mount();
    await fireEvent.press(screen.getByTestId('layover-disruption-report-cancellation'));
    await fireEvent.press(screen.getByTestId('layover-disruption-confirm-cancellation'));

    await waitFor(() => expect(screen.getByTestId('layover-disruption-state-CANCELLED')).toBeTruthy());
    expect(sentBody()).toEqual({ kind: 'cancellation' });
    expect(onReported).toHaveBeenCalledTimes(1);

    // The posture, said as it is. Nothing is offered that does not exist (census L145 is N).
    expect(screen.getByTestId('layover-disruption-recovery')).toBeTruthy();
    expect(screen.getByText('Rebooking: unavailable. Rumazi has no connection to any airline, so it cannot rebook you.')).toBeTruthy();
    expect(screen.getByText('Airline contact: unavailable. Rumazi has no phone numbers or addresses of airlines.')).toBeTruthy();
    expect(screen.getByText('Airport help desk: unavailable. Rumazi does not know where the help desks of airports are.')).toBeTruthy();
    expect(screen.queryByText(/listed as available/)).toBeNull();

    // REBOOKING / RECOVERY next; the delay chain is not offered to a cancelled flight.
    expect(screen.getByTestId('layover-disruption-next')).toBeTruthy();
    expect(screen.getByTestId('layover-disruption-report-rebooking_offered')).toBeTruthy();
    expect(screen.getByTestId('layover-disruption-report-rebooking_confirmed')).toBeTruthy();
    expect(screen.queryByTestId('layover-disruption-open-delay')).toBeNull();
  });

  it('8b. the walk continues on the server\'s answers: REBOOKING, then RECOVERY, each with its ledger previous state', async () => {
    answers.push({ status: 200, body: serverBody({ state: 'CANCELLED', recoveryNeeded: true }) });
    answers.push({ status: 200, body: serverBody({ state: 'REBOOKING', previousState: 'CANCELLED', previousStateSource: 'ledger', event: { kind: 'rebooking_offered' }, recoveryNeeded: true }) });
    answers.push({ status: 200, body: serverBody({ state: 'RECOVERY', previousState: 'REBOOKING', previousStateSource: 'ledger', event: { kind: 'rebooking_confirmed' }, recoveryNeeded: false }) });
    await mount();
    await fireEvent.press(screen.getByTestId('layover-disruption-report-cancellation'));
    await fireEvent.press(screen.getByTestId('layover-disruption-confirm-cancellation'));
    await waitFor(() => expect(screen.getByTestId('layover-disruption-state-CANCELLED')).toBeTruthy());

    await fireEvent.press(screen.getByTestId('layover-disruption-report-rebooking_offered'));
    await waitFor(() => expect(screen.getByTestId('layover-disruption-state-REBOOKING')).toBeTruthy());
    expect(sentBody(1)).toEqual({ kind: 'rebooking_offered' });
    expect(String(screen.getByTestId('layover-disruption-previous').props.children.join(''))).toBe('Before this report: Cancelled');

    await fireEvent.press(screen.getByTestId('layover-disruption-report-rebooking_confirmed'));
    await waitFor(() => expect(screen.getByTestId('layover-disruption-state-RECOVERY')).toBeTruthy());
    expect(sentBody(2)).toEqual({ kind: 'rebooking_confirmed' });
    // Rebooked: the one thing left to say is when the new flight leaves.
    expect(screen.getByTestId('layover-new-flight-send')).toBeTruthy();
    expect(screen.queryByTestId('layover-disruption-next')).toBeNull();
    expect(screen.queryByTestId('layover-disruption-controls')).toBeNull();
    expect(screen.queryByTestId('layover-disruption-recovery')).toBeNull();
  });

  it('8c. a server that states no posture gets none invented', async () => {
    answers.push({ status: 200, body: serverBody({ state: 'CANCELLED', recovery: null }) });
    await mount();
    await fireEvent.press(screen.getByTestId('layover-disruption-report-cancellation'));
    await fireEvent.press(screen.getByTestId('layover-disruption-confirm-cancellation'));
    await waitFor(() => expect(screen.getByTestId('layover-disruption-state-CANCELLED')).toBeTruthy());
    expect(screen.queryByTestId('layover-disruption-recovery')).toBeNull();
    expect(screen.getByTestId('layover-disruption-recovery-unstated')).toBeTruthy();
  });
});

describe('L148 — a reload shows the remembered state', () => {
  it('9. the server\'s RECORDED answer survives a remount, captioned as this phone\'s copy', async () => {
    answers.push({ status: 200, body: serverBody({ state: 'CANCELLED', recoveryNeeded: true }) });
    const first = await mount();
    await fireEvent.press(screen.getByTestId('layover-disruption-report-cancellation'));
    await fireEvent.press(screen.getByTestId('layover-disruption-confirm-cancellation'));
    await waitFor(() => expect(screen.getByTestId('layover-disruption-state-CANCELLED')).toBeTruthy());
    await waitFor(async () => expect(await readRememberedDisruption('sess-1')).not.toBeNull());
    await first.view.unmount();

    await mount();
    await waitFor(() => expect(screen.getByTestId('layover-disruption-state-CANCELLED')).toBeTruthy());
    expect(screen.getByTestId('layover-disruption-remembered')).toBeTruthy();
    // Still the cancellation chain's next reports, from the remembered state.
    expect(screen.getByTestId('layover-disruption-report-rebooking_offered')).toBeTruthy();
    expect(calls).toHaveLength(1);
  });

  it('10. an answer the server APPLIED but did not RECORD is shown with a warning and is not remembered', async () => {
    answers.push({ status: 500, body: serverBody({ ok: false, state: 'CANCELLED', stateRecorded: false, recoveryNeeded: true }) });
    const { onReported } = await mount();
    await fireEvent.press(screen.getByTestId('layover-disruption-report-cancellation'));
    await fireEvent.press(screen.getByTestId('layover-disruption-confirm-cancellation'));
    await waitFor(() => expect(screen.getByTestId('layover-disruption-state-CANCELLED')).toBeTruthy());
    expect(screen.getByTestId('layover-disruption-not-recorded')).toBeTruthy();
    expect(screen.getByTestId('layover-disruption-not-recorded')).toHaveTextContent('Your report could not be saved. Please send it again.');
    // The server still has the flight as it was, so the same report can be sent again: from here the other ones change nothing.
    expect(screen.getByTestId('layover-disruption-report-cancellation')).toBeTruthy();
    expect(screen.queryByTestId('layover-disruption-report-rebooking_confirmed')).toBeNull();
    // The transition happened server-side, so the screen still re-reads.
    expect(onReported).toHaveBeenCalledTimes(1);
    expect(await readRememberedDisruption('sess-1')).toBeNull();
  });
});

describe('failures are said, never turned into a state', () => {
  it('11. no signal: the report is refused locally with the reason and nothing is shown as a state', async () => {
    fetchRejects = true;
    const { onReported } = await mount();
    await fireEvent.press(screen.getByTestId('layover-disruption-report-on_time'));
    await waitFor(() => expect(screen.getByTestId('layover-disruption-error')).toBeTruthy());
    expect(screen.getByText(/^We could not reach Rumazi, so we do not know whether your report was saved\./)).toBeTruthy();
    expect(screen.queryByTestId('layover-disruption-status')).toBeNull();
    expect(onReported).not.toHaveBeenCalled();
  });

  it('12. an unreadable ledger (503) shows the server\'s own sentence', async () => {
    answers.push({ status: 503, body: { error: 'degraded_unavailable', message: "We could not read this layover's disruption history, so we will not guess at it. Please try again.", retryable: true } });
    const { onReported } = await mount();
    await fireEvent.press(screen.getByTestId('layover-disruption-report-on_time'));
    await waitFor(() => expect(screen.getByTestId('layover-disruption-error')).toBeTruthy());
    expect(screen.getByText(/we will not guess at it/)).toBeTruthy();
    expect(screen.queryByTestId('layover-disruption-status')).toBeNull();
    expect(onReported).not.toHaveBeenCalled();
  });

  it('13. a time that is not complete is refused before anything is sent, and said beside the fields', async () => {
    await mount({ departureLocal: null });
    await fireEvent.press(screen.getByTestId('layover-disruption-open-delay'));
    await fireEvent.press(screen.getByTestId('layover-disruption-send-new-departure'));
    expect(screen.getByTestId('layover-flight-time-problem')).toHaveTextContent('Choose the day and the time your flight leaves now.');
    await pickDeparture([2026, 9, 9], 1, 0);
    expect(screen.queryByTestId('layover-flight-time-problem')).toBeNull();
    await pick('Boarding starts', new Date(2020, 0, 1, 1, 30)); // after the departure
    await fireEvent.press(screen.getByTestId('layover-disruption-send-new-departure'));
    expect(screen.getByTestId('layover-flight-time-problem')).toHaveTextContent(/Check the boarding time/);
    expect(calls).toHaveLength(0);
  });

  it('14. a layover that cannot take a report, with nothing remembered, renders nothing', async () => {
    const { view } = await mount({ canReport: false });
    expect(screen.queryByTestId('layover-disruption-card')).toBeNull();
    // Anti-vacuity: the same tree with a live session DOES draw the card, so the
    // null above is the card's decision and not an empty render.
    await view.rerender(
      <LayoverDisruptionCard sessionId="sess-1" canReport timezone="Asia/Bangkok" onReported={() => undefined} />,
    );
    expect(screen.getByTestId('layover-disruption-card')).toBeTruthy();
  });
});

describe('the departure time of a confirmed new flight', () => {
  const OLD = '2026-09-08T16:00:00.000Z';
  const ledger = (over: object = {}) => ({ status: 'known', state: 'RECOVERY', baselineDepartureTime: OLD, recordedAt: '2026-09-08T09:00:00.000Z', source: 'ledger', reportedBy: 'traveller', recovery: null, ...over });
  const moved = {
    scheduleDeltaMinutes: 400, usableMinutesDelta: 360, recomputedNotAppended: true, returnStateChanged: false,
    before: { usableMinutes: 190, returnState: 'NORMAL', hardReturnTime: '2026-09-08T13:40:00.000Z' },
    after: { usableMinutes: 550, returnState: 'NORMAL', hardReturnTime: '2026-09-08T20:20:00.000Z', hardReturnLocal: '03:20' },
  };
  const taken = (recompute: unknown = moved) => ({ status: 200, body: serverBody({ state: 'RECOVERY', previousState: 'RECOVERY', previousStateSource: 'ledger', event: { kind: 'rebooking_confirmed' }, recompute }) });
  const rebooked = { serverDisruption: ledger(), departureTime: OLD, departureLocal: '2026-09-08 23:00', today: '2026-09-08', boardingLocal: '22:20' };
  const again = (view: Awaited<ReturnType<typeof mount>>['view'], over: object) => view.rerender(<LayoverDisruptionCard sessionId="sess-1" canReport timezone="Asia/Bangkok" onReported={jest.fn()} {...rebooked} {...over} />);

  it('15. is asked for while the page has the old one, and the fields do not start with that', async () => {
    await mount(rebooked);
    expect(screen.getByTestId('layover-new-flight-old')).toBeTruthy();
    expect(screen.getByTestId('layover-new-flight-title')).toHaveTextContent('When does your new flight leave?');
    expect(screen.getByTestId('layover-new-flight-body')).toHaveTextContent(/still from your old flight\. Enter the new departure in Bangkok time/);
    for (const label of ['Day it leaves', 'Time it leaves', 'Boarding starts']) expect(shown(label)).toBeNull();
    expect(mockFields['Day it leaves'].minimumDate).toEqual(new Date(2026, 8, 8));
  });

  it('16. goes to the server with the old boarding time taken away, and only the server\'s hours are shown', async () => {
    answers.push(taken());
    const { onReported, view } = await mount(rebooked);
    await pickDeparture([2026, 9, 9], 5, 40);
    expect(screen.queryByTestId('layover-disruption-recompute')).toBeNull();
    await fireEvent.press(screen.getByTestId('layover-new-flight-send'));
    await waitFor(() => expect(screen.getByTestId('layover-disruption-recompute')).toBeTruthy());
    expect(sentBody()).toEqual({ kind: 'rebooking_confirmed', newDepartureLocal: '2026-09-09 05:40', newBoardingTime: null });
    expect(screen.getByText(/Be back at the airport by .*9.* at 3:20.AM\. It was 8:40.PM\./)).toBeTruthy(); // tomorrow, so with its day
    expect(onReported).toHaveBeenCalledTimes(1);
    // The page still has the old hour: it is not said to count with the new one.
    expect(screen.getByTestId('layover-new-flight-entered')).toBeTruthy();
    expect(screen.queryByTestId('layover-new-flight-body')).toBeNull();
    // Read again, it has. Then the time can be changed once more.
    await again(view, { departureTime: '2026-09-08T22:40:00.000Z', departureLocal: '2026-09-09 05:40', serverDisruption: ledger({ recordedAt: '2026-09-08T09:30:00.000Z' }) });
    expect(screen.getByTestId('layover-new-flight-saved')).toBeTruthy();
    expect(screen.getByTestId('layover-new-flight-body')).toHaveTextContent(/now counts with .*5:40.AM, Bangkok time/);
    await fireEvent.press(screen.getByTestId('layover-new-flight-open'));
    expect(screen.getByTestId('layover-new-flight-send')).toBeTruthy();
  });

  it('17. a boarding time that is known goes along', async () => {
    answers.push(taken());
    await mount(rebooked);
    await pickDeparture([2026, 9, 9], 0, 30);
    await pick('Boarding starts', new Date(2020, 0, 1, 23, 50));
    await fireEvent.press(screen.getByTestId('layover-new-flight-send'));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(sentBody()).toEqual({ kind: 'rebooking_confirmed', newDepartureLocal: '2026-09-09 00:30', newBoardingLocal: '2026-09-08 23:50' });
  });

  it('18. a flight that the server does not take changes nothing, and the old hours are not left standing as good', async () => {
    answers.push({ status: 400, body: { error: 'bad_request', message: 'A layover window cannot exceed 48 hours' } });
    const { onReported } = await mount(rebooked);
    await pickDeparture([2026, 9, 12], 5, 40);
    await fireEvent.press(screen.getByTestId('layover-new-flight-send'));
    await waitFor(() => expect(screen.getByTestId('layover-disruption-error')).toBeTruthy());
    expect(screen.getByRole('alert')).toHaveTextContent(/more than 48 hours after you arrived.*do not go by them\. Ask your airline/);
    expect(onReported).not.toHaveBeenCalled();
    expect(screen.queryByTestId('layover-disruption-recompute')).toBeNull();
    expect(shown('Time it leaves')).toMatch(/ 5:40$/); // what was entered is still there
  });

  it('19. a page that has another hour says which, and asks whether it is the new flight\'s', async () => {
    await mount({ ...rebooked, departureTime: '2026-09-08T18:00:00.000Z', departureLocal: '2026-09-09 01:00' });
    expect(screen.getByTestId('layover-new-flight-counts')).toBeTruthy();
    expect(screen.getByTestId('layover-new-flight-body')).toHaveTextContent(/counts with a departure on .*1:00.AM, Bangkok time\. If that is not your new flight, enter its time\./);
    expect(screen.queryByTestId('layover-new-flight-send')).toBeNull();
    await fireEvent.press(screen.getByTestId('layover-new-flight-open'));
    expect(screen.getByTestId('layover-new-flight-send')).toBeTruthy();
  });

  it('20. no field where the airport\'s clocks are not known, and none on a layover that takes no report', async () => {
    const { view } = await mount({ ...rebooked, clockKnown: false });
    expect(screen.queryByTestId('layover-new-flight-send')).toBeNull();
    expect(screen.getByTestId('layover-new-flight-body')).toHaveTextContent(/do not know the clocks of this airport/);
    await again(view, { canReport: false });
    expect(screen.queryByTestId('layover-new-flight-old')).toBeNull();
    await view.unmount();
    // The same for a delay: the minutes can still be reported.
    await mount({ clockKnown: false });
    await fireEvent.press(screen.getByTestId('layover-disruption-open-delay'));
    expect(screen.queryByTestId('layover-disruption-send-new-departure')).toBeNull();
    expect(screen.getByTestId('layover-disruption-send-delay-minutes')).toBeTruthy();
  });

  it('21. a stored report whose page could not be read again says that the other hours may be old', async () => {
    answers.push(taken());
    const { view } = await mount({ ...rebooked, onReported: async () => undefined }); // the reading fails: the page keeps what it had
    await pickDeparture([2026, 9, 9], 5, 40);
    await fireEvent.press(screen.getByTestId('layover-new-flight-send'));
    await waitFor(() => expect(screen.getByTestId('layover-disruption-behind')).toBeTruthy());
    await again(view, { departureTime: '2026-09-08T22:40:00.000Z', departureLocal: '2026-09-09 05:40', serverDisruption: ledger({ recordedAt: '2026-09-08T09:30:00.000Z' }) });
    expect(screen.queryByTestId('layover-disruption-behind')).toBeNull();
  });

  it('22. an answer without new hours says that the page stays as it is', async () => {
    answers.push(taken(null));
    await mount(rebooked);
    await pickDeparture([2026, 9, 9], 5, 40);
    await fireEvent.press(screen.getByTestId('layover-new-flight-send'));
    await waitFor(() => expect(screen.getByTestId('layover-disruption-no-recompute')).toHaveTextContent(/Rumazi gave no new times for it\. The times on this page stay as they are\./));
    expect(screen.queryByTestId('layover-new-flight-entered')).toBeNull();
    expect(screen.queryByTestId('layover-new-flight-saved')).toBeNull();
  });

  it('23. a time that is stored beside a report that is not: both are said, and what the page still shows is called old', async () => {
    answers.push({ status: 500, body: serverBody({ ok: false, state: 'RECOVERY', previousState: 'RECOVERY', previousStateSource: 'ledger', event: { kind: 'rebooking_confirmed' }, recompute: moved, stateRecorded: false }) });
    const { view } = await mount({ ...rebooked, onReported: async () => undefined });
    await pickDeparture([2026, 9, 9], 5, 40);
    await fireEvent.press(screen.getByTestId('layover-new-flight-send'));
    await waitFor(() => expect(screen.getByTestId('layover-disruption-not-recorded')).toHaveTextContent('The new times are saved, but your report itself could not be. Please send it again.'));
    expect(screen.getByTestId('layover-disruption-behind')).toBeTruthy();
    await again(view, { departureTime: '2026-09-08T22:40:00.000Z', departureLocal: '2026-09-09 05:40' });
    expect(screen.queryByTestId('layover-disruption-behind')).toBeNull();
  });

  it('24. the hours of the answer leave the card when the page has moved on, so that no two of them differ', async () => {
    answers.push(taken());
    const { view } = await mount(rebooked);
    await pickDeparture([2026, 9, 9], 5, 40);
    await fireEvent.press(screen.getByTestId('layover-new-flight-send'));
    await waitFor(() => expect(screen.getByTestId('layover-disruption-recompute')).toBeTruthy());
    const read = { departureTime: '2026-09-08T22:40:00.000Z', departureLocal: '2026-09-09 05:40', serverDisruption: ledger({ recordedAt: '2026-09-08T09:30:00.000Z' }) };
    await again(view, { ...read, pageReturn: { hardReturnTime: moved.after.hardReturnTime, returnState: 'NORMAL' } });
    expect(screen.getByTestId('layover-disruption-recompute')).toBeTruthy();
    await again(view, { ...read, pageReturn: { hardReturnTime: moved.after.hardReturnTime, returnState: 'RETURN_NOW' } });
    expect(screen.queryByText(/^Way back: On track/)).toBeNull();
    await again(view, { ...read, departureTime: '2026-09-08T21:40:00.000Z', departureLocal: '2026-09-09 04:40', pageReturn: { hardReturnTime: '2026-09-08T19:20:00.000Z', returnState: 'NORMAL' } });
    expect(screen.queryByTestId('layover-disruption-recompute')).toBeNull();
    expect(screen.getByTestId('layover-new-flight-counts')).toBeTruthy(); // and the time that counts now is said to be another one
  });

  it('24b. a delay of its own total: it goes when the page has yet another time, and stays with the time it belongs to', async () => {
    answers.push({ status: 200, body: serverBody({ state: 'DELAYED', event: { kind: 'delay', delayMinutes: 400 }, recompute: moved }) });
    const member = (recordedAt: string) => ledger({ state: 'DELAYED', recordedAt }), first = { ...rebooked, serverDisruption: { status: 'known', state: 'CONNECTION', source: 'default', reportedBy: null, recordedAt: null, recovery: null } };
    const { view } = await mount(first);
    await fireEvent.press(screen.getByTestId('layover-disruption-open-delay'));
    await pickDeparture([2026, 9, 9], 5, 40);
    await fireEvent.press(screen.getByTestId('layover-disruption-send-new-departure'));
    await waitFor(() => expect(screen.getByTestId('layover-disruption-total-delay')).toBeTruthy());
    await again(view, { serverDisruption: member('2026-09-08T09:30:00.000Z'), departureTime: '2026-09-08T22:40:00.000Z', departureLocal: '2026-09-09 05:40' });
    expect(screen.getByTestId('layover-disruption-total-delay')).toBeTruthy();
    await again(view, { serverDisruption: member('2026-09-08T09:50:00.000Z'), departureTime: '2026-09-09T00:40:00.000Z', departureLocal: '2026-09-09 07:40' });
    expect(screen.queryByTestId('layover-disruption-total-delay')).toBeNull();
    expect(screen.getByTestId('layover-disruption-state-DELAYED')).toBeTruthy();
  });

  it('25. the new flight can be reported as cancelled too, and not by one tap', async () => {
    answers.push({ status: 200, body: serverBody({ state: 'CANCELLED', previousState: 'RECOVERY', previousStateSource: 'ledger', recoveryNeeded: true }) });
    await mount(rebooked);
    await fireEvent.press(screen.getByTestId('layover-disruption-report-cancellation'));
    expect(calls).toHaveLength(0);
    await fireEvent.press(screen.getByTestId('layover-disruption-confirm-cancellation'));
    await waitFor(() => expect(screen.getByTestId('layover-disruption-state-CANCELLED')).toBeTruthy());
    expect(sentBody()).toEqual({ kind: 'cancellation' });
    expect(screen.getByTestId('layover-disruption-report-rebooking_confirmed')).toBeTruthy();
    expect(screen.queryByTestId('layover-disruption-confirm')).toBeNull();
  });

  it('26. an answer that was lost is no longer called unknown once the page has the report', async () => {
    fetchRejects = true;
    const { view } = await mount(rebooked);
    await pickDeparture([2026, 9, 9], 5, 40);
    await fireEvent.press(screen.getByTestId('layover-new-flight-send'));
    await waitFor(() => expect(screen.getByTestId('layover-disruption-error')).toHaveTextContent(/do not know whether your report was saved/));
    await again(view, {});
    expect(screen.getByTestId('layover-disruption-error')).toBeTruthy(); // the page has nothing newer
    await again(view, { departureTime: '2026-09-08T22:40:00.000Z', departureLocal: '2026-09-09 05:40', serverDisruption: ledger({ recordedAt: '2026-09-08T09:30:00.000Z' }) });
    expect(screen.queryByTestId('layover-disruption-error')).toBeNull();
    expect(screen.getByTestId('layover-new-flight-counts')).toBeTruthy();
  });

  it('27. an answer from something in between, without a word of Rumazi, is not taken for a "no"', async () => {
    answers.push({ status: 502, body: null });
    await mount();
    await fireEvent.press(screen.getByTestId('layover-disruption-report-on_time'));
    await waitFor(() => expect(screen.getByTestId('layover-disruption-error')).toHaveTextContent(/no clear answer, so we do not know whether your report was saved/));
  });
});

describe('back on time after a delay that moved the departure', () => {
  const FIRST = new Date(NOW + 6 * HOUR).toISOString(), MOVED = new Date(NOW + 9 * HOUR).toISOString();
  const wall = (iso: string) => new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Bangkok' }).format(new Date(iso));
  const delayed = { departureTime: MOVED, departureLocal: wall(MOVED), boardingTime: new Date(NOW + 8.4 * HOUR).toISOString(), boardingLocal: '10:00', serverDisruption: { status: 'known', state: 'DELAYED', baselineDepartureTime: FIRST, recordedAt: new Date(NOW - HOUR).toISOString(), source: 'ledger', reportedBy: 'traveller', recovery: null } };
  const back = {
    scheduleDeltaMinutes: -180, usableMinutesDelta: -180, recomputedNotAppended: false, returnStateChanged: false,
    before: { usableMinutes: 400, returnState: 'NORMAL', hardReturnTime: new Date(NOW + 7 * HOUR).toISOString() },
    after: { usableMinutes: 220, returnState: 'NORMAL', hardReturnTime: new Date(NOW + 4 * HOUR).toISOString(), hardReturnLocal: '20:40' },
  };

  it('28. one tap sends nothing: it asks for the first hour, and that goes along with the report', async () => {
    answers.push({ status: 200, body: serverBody({ state: 'CONNECTION', previousState: 'DELAYED', previousStateSource: 'ledger', event: { kind: 'on_time' }, recompute: back }) });
    await mount(delayed);
    await fireEvent.press(screen.getByTestId('layover-disruption-report-on_time'));
    expect(calls).toHaveLength(0);
    expect(screen.getByTestId('layover-disruption-first-time')).toHaveTextContent(/Does it leave at its first time again, .*, Bangkok time\? This page counts with .* now, and your time to be back comes from that\./);
    await fireEvent.press(screen.getByTestId('layover-disruption-first-time-yes'));
    await waitFor(() => expect(screen.getByTestId('layover-disruption-recompute')).toBeTruthy());
    expect(sentBody()).toEqual({ kind: 'on_time', newDepartureTime: FIRST, newBoardingTime: null });
    expect(screen.getByText('With the first departure time')).toBeTruthy();
    expect(screen.queryByTestId('layover-disruption-first-time')).toBeNull();
  });

  it('29. another hour leads to the fields, and "Back" to where it was', async () => {
    await mount(delayed);
    await fireEvent.press(screen.getByTestId('layover-disruption-report-on_time'));
    await fireEvent.press(screen.getByTestId('layover-disruption-first-time-back'));
    expect(screen.queryByTestId('layover-disruption-first-time')).toBeNull();
    await fireEvent.press(screen.getByTestId('layover-disruption-report-on_time'));
    await fireEvent.press(screen.getByTestId('layover-disruption-first-time-other'));
    expect(screen.getByTestId('layover-disruption-delay-form')).toBeTruthy();
    expect(calls).toHaveLength(0);
  });

  it('30. a failed answer leaves the question open, and a delay that moved nothing asks nothing', async () => {
    fetchRejects = true;
    const { view } = await mount(delayed);
    await fireEvent.press(screen.getByTestId('layover-disruption-report-on_time'));
    await fireEvent.press(screen.getByTestId('layover-disruption-first-time-yes'));
    await waitFor(() => expect(screen.getByTestId('layover-disruption-error')).toBeTruthy());
    expect(screen.getByTestId('layover-disruption-first-time')).toBeTruthy();
    await view.unmount();
    fetchRejects = false;
    answers.push({ status: 200, body: serverBody({ state: 'CONNECTION', previousState: 'DELAYED', previousStateSource: 'ledger', event: { kind: 'on_time' } }) });
    await mount({ ...delayed, departureTime: FIRST, departureLocal: wall(FIRST) });
    await fireEvent.press(screen.getByTestId('layover-disruption-report-on_time'));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(sentBody(1)).toEqual({ kind: 'on_time' });
  });

  it('31. recorded as on schedule while the page counts with the hour of the delay: that hour is named', async () => {
    const { view } = await mount({ ...delayed, serverDisruption: { ...delayed.serverDisruption, state: 'CONNECTION' } });
    expect(screen.getByTestId('layover-disruption-on-time-hours')).toHaveTextContent(/^This page counts with a departure on .*, Bangkok time\. If your flight leaves at another time, report that time under Delayed\.$/);
    await view.unmount();
    await mount({ ...delayed, departureTime: FIRST, departureLocal: wall(FIRST), serverDisruption: { ...delayed.serverDisruption, state: 'CONNECTION' } });
    expect(screen.queryByTestId('layover-disruption-on-time-hours')).toBeNull();
  });
});
