/**
 * LayoverDisruptionCard — "my flight is delayed / cancelled", reported from the
 * layover screen (census-layover L148, L149, L231).
 *
 * ── SPEC §15.2 "DISRUPTION MODE" ─────────────────────────────────────────────
 *     CONNECTION → DELAYED → SEVERE_DELAY → OVERNIGHT
 *                ↘ CANCELLED → REBOOKING / RECOVERY
 *     "Disruption may expand or shrink the FreedomWindow. Recompute; do not
 *      simply append delay minutes."
 *
 * The machine, the ledger and the recompute all live on the server
 * (`POST /api/airport/sessions/:id/disruption`). This card is the traveller's
 * way in, and it renders what the server answered:
 *
 *   STATE         the state the server moved the session to, and the state its
 *                 ledger held before — never one this card worked out.
 *   RECOMPUTE     the server's before/after (usable minutes, hard return,
 *                 return state) and its `recomputedNotAppended`, for a report
 *                 that moved the departure.
 *   RECOVERY      §21.1 "Flight cancellation → Transition to
 *                 disruption/recovery": the posture the server publishes, said
 *                 as it is. Rebooking, airline contact and airport help each
 *                 read "unavailable" with the server's reason, because none of
 *                 them exists on this tree (census L145). Nothing here offers
 *                 help that is not there.
 *
 * ── THE CLIENT COMPUTES NO TRANSITION ────────────────────────────────────────
 * Which buttons are offered depends on the state the server last answered (a
 * cancelled flight is offered the rebooking reports, not a delay). That is an
 * AFFORDANCE. The state shown after any press is only ever the server's, and
 * a state this build has no label for is shown as its own code.
 *
 * ── THE SOURCE IS THE TRAVELLER ──────────────────────────────────────────────
 * There is no flight feed. The card says so beside every answer, from the
 * server's own `source` field.
 *
 * After every answer that carries a transition, `onReported` fires so the
 * screen re-reads the overview: every other surface then shows the new
 * certification rather than the one this report replaced (L149).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { brand, voice } from '../../theme/brand.ts'; import { FieldInput } from '../ui/formKit.tsx'; import { lay, press } from './layoverKit.tsx'; import { LayoverFlightTimeForm, LayoverNewFlight } from './LayoverFlightTimeForm.tsx'; import { airportClockWords, answerStands, clockWithDay, dayAhead, firstDeparture, firstTimeReport, firstTimeWords, hourAndDay, movedWords, newFlightStanding, onTimeWords, pageIsBehind, refusedTimeWords, wallTimeAt, wallTimeWords, type EnteredTime } from './layoverNewFlight.ts';
import { fmtClock, fmtDur, inOnePiece, returnStateWords } from './layoverFormat.ts'; import { errorCopy } from '../../lib/errorCopy.ts';
import {
  readRememberedDisruption,
  rememberDisruption,
  reportLayoverDisruption,
  type DisruptionAnswer,
  type DisruptionKind,
  type DisruptionReport,
  type RecoveryHelp,
} from '../../services/layoverDisruption.ts'; import { chooseDisruptionView, laterReport, ledgerRecordedAt, overviewDisruptionOf, serverUnknownSentence, type KnownLedgerDisruption } from './layoverDisruptionView.ts';

/** §15.2's states, in a traveller's words. Anything else is shown as its own code. */
const STATE_LABEL: Record<string, string> = {
  CONNECTION: 'On schedule',
  DELAYED: 'Delayed',
  SEVERE_DELAY: 'Severely delayed',
  OVERNIGHT: 'Delayed overnight',
  CANCELLED: 'Cancelled',
  REBOOKING: 'Rebooking offered',
  RECOVERY: 'Rebooked',
};

export function disruptionStateLabel(state: string): string {
  return STATE_LABEL[state] ?? state;
}

/**
 * The reports offered, by the state the SERVER last answered. An affordance:
 * nothing here predicts what the server will answer to a press.
 */
export type OfferedReports = 'flight' | 'rebooking' | 'none';

export function offeredReports(state: string | null): OfferedReports {
  if (state === 'CANCELLED' || state === 'REBOOKING') return 'rebooking';
  if (state === 'RECOVERY') return 'none';
  return 'flight';
}

/** The server's reasons a kind of help is absent, in a traveller's words. */
const HELP_REASON: Record<string, string> = {
  no_airline_integration: 'Rumazi has no connection to any airline, so it cannot rebook you',
  no_airline_directory: 'Rumazi has no phone numbers or addresses of airlines',
  no_airport_help_directory: 'Rumazi does not know where the help desks of airports are',
};

const HELP_ROWS: Array<{ key: 'rebooking' | 'airlineContact' | 'airportHelp'; label: string }> = [
  { key: 'rebooking', label: 'Rebooking' },
  { key: 'airlineContact', label: 'Airline contact' },
  { key: 'airportHelp', label: 'Airport help desk' },
];

function helpSentence(label: string, help: RecoveryHelp): string {
  if (help.available) {
    // Never on this tree. A future server that lists help this build cannot
    // render must not be shown as help either.
    return `${label}: listed as available, but this version of the app cannot show it.`;
  }
  const why = help.reason ? (HELP_REASON[help.reason] ?? help.reason) : 'no reason was given';
  return `${label}: unavailable. ${why.charAt(0).toUpperCase()}${why.slice(1)}.`;
}

/** Said wherever the state of the flight comes from: nobody but the traveller tells Rumazi. */
const YOUR_REPORT = 'This is your own report. Rumazi gets no news from airlines.';
const MAX_DELAY_MINUTES = 72 * 60;

interface Props {
  sessionId: string;
  /** The route accepts reports for a live session only. */
  canReport: boolean;
  /** The airport's timezone, for the clock times the card prints. */
  timezone: string | null;
  /** `YYYY-MM-DD HH:MM`, airport-local, from the server's own local times. Pre-fills the new-departure field. */
  departureLocal?: string | null;
  /** Fired after an answer that carries a transition, so the screen re-reads the overview. */
  onReported: () => void | Promise<unknown>; /** The departure time that the page counts with, today at the airport, the boarding time that is stored, and whether Rumazi knows the airport's clocks: for the fields of a new time. */ departureTime?: string | null; today?: string | null; boardingLocal?: string | null; clockKnown?: boolean; /** The stored boarding time as an instant. */ boardingTime?: string | null; /** The hour to be back by that the rest of the page shows, and the state of the way back. */ pageReturn?: { hardReturnTime: string; returnState?: string | null } | null; /** census-layover L148 (round 2): the overview's `disruption` member AS SENT — the server's own memory of this flight, from any device. Preferred over this phone's copy, which is shown only when this is unknown or absent (`layoverDisruptionView.ts`). */ serverDisruption?: unknown;
}

export function LayoverDisruptionCard({ sessionId, canReport, timezone, departureLocal, onReported, departureTime, today, boardingLocal, clockKnown = true, boardingTime, pageReturn, serverDisruption }: Props) {
  const [held, setAnswer] = useState<DisruptionAnswer | null>(null);
  /** Set when the answer on screen came from this phone's memory, not from a press. */
  const [rememberedAt, setRememberedAt] = useState<string | null>(null);
  const [notRecorded, setNotRecorded] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null); const [heldAgainst, setHeldAgainst] = useState<string | null>(null);
  const [busy, setBusy] = useState<DisruptionKind | null>(null);
  const [delayOpen, setDelayOpen] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false), [askFirst, setAskFirst] = useState(false), [unsure, setUnsure] = useState(false);
  const [minutesText, setMinutesText] = useState('');
  const [noTimes, setNoTimes] = useState(false), [reading, setReading] = useState(false), [entered, setEntered] = useState<(EnteredTime & { newFlight: boolean }) | null>(null); if (entered && entered.shown !== (entered.departs === departureLocal)) setEntered(entered.shown ? null : { ...entered, shown: true }); // a time that was entered here, until the page has yet another one
  const mounted = useRef(true);
  const account = useRef(layoverAccountRevision());
  const pressed = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // A reload shows the last answer the server said it RECORDED, captioned as
  // this phone's copy. A press made before the read lands wins.
  useEffect(() => {
    let live = true;
    void readRememberedDisruption(sessionId).then((rec) => {
      if (!live || !mounted.current || !rec || pressed.current || account.current !== layoverAccountRevision()) return;
      setAnswer(rec.answer);
      setRememberedAt(rec.reportedAt);
    });
    return () => { live = false; };
  }, [sessionId]);

  const send = useCallback(async (report: DisruptionReport, departs: string | null = null) => {
    const follow = async () => { setReading(true); try { await onReported(); } finally { if (mounted.current) setReading(false); } }, took = (answer: DisruptionAnswer) => { setReading(true); setNoTimes(departs !== null && !answer.recompute); setEntered(departs !== null && answer.recompute ? { departs, from: departureLocal ?? null, shown: false, newFlight: report.kind === 'rebooking_confirmed' } : null); setAskFirst(false); };
    if (busy !== null) return;
    pressed.current = true; setHeldAgainst(ledgerRecordedAt(overviewDisruptionOf(serverDisruption)));
    setBusy(report.kind);
    setError(null); setUnsure(false);
    try {
      const out = await reportLayoverDisruption(sessionId, report);
      if (!mounted.current || account.current !== layoverAccountRevision()) return;
      if (out.ok) {
        setAnswer(out.answer); took(out.answer);
        setRememberedAt(null);
        setNotRecorded(null);
        setDelayOpen(false);
        setConfirmCancel(false);
        await rememberDisruption(sessionId, out.answer);
        if (mounted.current && account.current === layoverAccountRevision()) void follow();
      } else if (out.reason === 'not_recorded') {
        // Applied and not remembered: shown, said, and the screen still
        // re-reads, because the schedule may have moved.
        setAnswer(out.answer); took(out.answer);
        setRememberedAt(null);
        setNotRecorded(out.answer.recompute ? 'The new times are saved, but your report itself could not be. Please send it again.' : 'Your report could not be saved. Please send it again.');
        setDelayOpen(false);
        setConfirmCancel(false);
        void follow();
      } else {
        setError(refusedTimeWords(out.message) ?? errorCopy(out.message, 'Your report could not be sent. Please try again.')); setUnsure(out.reason === 'unreachable');
      }
    } finally {
      if (mounted.current) setBusy(null);
    }
  }, [busy, onReported, sessionId, serverDisruption, departureLocal]);

  const sendMinutes = useCallback(() => {
    const raw = minutesText.trim();
    const n = /^\d{1,4}$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isInteger(n) || n > MAX_DELAY_MINUTES) {
      setError(`Enter the total delay in whole minutes, from 0 to ${MAX_DELAY_MINUTES}.`);
      return;
    }
    void send({ kind: 'delay', delayMinutes: n });
  }, [minutesText, send]);

  const sendTime = (report: DisruptionReport, departs: string) => void send(report, departs), clock = airportClockWords(timezone);

  const server = overviewDisruptionOf(serverDisruption); const view = chooseDisruptionView(server, held, held ? (rememberedAt ? 'phone' : 'press') : null, heldAgainst); const answer = view.from === 'press' || view.from === 'phone' ? view.answer : null; if (!canReport && !answer && view.from !== 'server' && !view.serverUnknown) return null;

  const behind = view.from === 'press' && pageIsBehind({ reading, stored: view.answer.stateRecorded, page: server, against: heldAgainst, entered, departureLocal }), before = view.from === 'server' ? view.member.baselineDepartureTime : answer?.baselineDepartureTime, fields = { today, boardingLocal, disabled: busy !== null, onSend: sendTime }, newFlight = newFlightStanding({ entered: entered?.newFlight ? entered.departs : null, departureLocal, departureTime, before });
  const has = clockKnown ? wallTimeWords(departureLocal) : null, first = firstDeparture({ before, departureTime, nowMs: Date.now() }), firstWall = wallTimeAt(first, timezone), hourWords = (iso: string | null | undefined) => (clockKnown && iso && timezone ? inOnePiece(clockWithDay(fmtClock(iso, timezone), dayAhead(iso, timezone, Date.now()))) : null), firstAsk = firstTimeWords({ first: hourWords(first), has: hourWords(departureTime), clock }), state = view.from === 'server' ? view.member.state : answer ? (answer.stateRecorded ? answer.state : answer.previousState) : null, onTime = behind || reading || !canReport ? null : onTimeWords({ state, before, departureTime, has, clock }); // a report that was not kept leaves the flight where it was, and it can be sent again
  const offered = offeredReports(state);
  const rc = answer?.recompute && answerStands({ answer: answer.recompute.after, page: pageReturn, reading, behind }) ? answer.recompute : null; const recovery = answer?.recovery ?? (view.from === 'server' ? view.member.recovery : null);

  const cancelAsk = (
    <View style={lay.inset} testID="layover-disruption-confirm">
      <Text style={lay.body}>
        Report this flight as cancelled? Rumazi keeps a cancellation: a later delay or on-time report will not undo it.
      </Text>
      <View style={lay.row}>
        <ReportButton testID="layover-disruption-confirm-cancellation" label="Yes, it's cancelled" primary busy={busy === 'cancellation'} disabled={busy !== null} onPress={() => void send({ kind: 'cancellation' })} />
        <ReportButton testID="layover-disruption-confirm-back" label="Back" soft busy={false} disabled={busy !== null} onPress={() => setConfirmCancel(false)} />
      </View>
    </View>
  );
  return (
    <View style={lay.panel} testID="layover-disruption-card">
      <View style={lay.head}>
        <Text style={lay.title}>Flight delayed or cancelled?</Text>
      </View>
      <Text style={lay.quiet}>
        Tell us what the airline announced. Rumazi gets no news from airlines, so this page can only go by what you
        report.
      </Text>

      {answer ? (
        <View style={lay.inset} testID="layover-disruption-status">
          <Text style={lay.quiet}>Your flight</Text>
          <Text style={styles.state} testID={`layover-disruption-state-${answer.state}`}>
            {disruptionStateLabel(answer.state)}
          </Text>
          <Text style={lay.body} testID="layover-disruption-previous">
            Before this report: {disruptionStateLabel(answer.previousState)}
            {answer.previousStateSource === 'default' ? '. Nothing had been reported' : ''}
          </Text>
          {answer.event.kind === 'delay' && answer.event.delayMinutes != null && !(view.from === 'press' && answer.recompute && !entered) /* the page has yet another time: this total is an old one */ ? (
            <Text style={lay.body} testID="layover-disruption-total-delay">
              Total delay counted from your original departure: {fmtDur(answer.event.delayMinutes)}
            </Text>
          ) : null}
          <Text style={lay.body} testID="layover-disruption-source">
            {answer.source === 'traveller'
              ? YOUR_REPORT
              : 'This is not from a report of yours.'}
          </Text>
          {view.from === 'phone' ? (
            <><Text style={lay.body} testID="layover-disruption-remembered">
              Your last report, saved on this phone at {fmtClock(rememberedAt, timezone)}.
            </Text>{view.serverUnknown ? <Text style={lay.body} testID="layover-disruption-server-unknown">{serverUnknownSentence(server)}</Text> : null}</>
          ) : null}
          {notRecorded ? (
            <View style={styles.caution} testID="layover-disruption-not-recorded">
              <Text style={styles.cautionText}>{notRecorded}</Text>
            </View>
          ) : null}
        </View>
      ) : view.from === 'server' ? <ServerDisruptionStatus member={view.member} timezone={timezone} /> : view.serverUnknown ? <Text style={lay.body} testID="layover-disruption-server-unknown">{serverUnknownSentence(server)}</Text> : null}

      {/* L149 — the server's recompute, both sides. Nothing here subtracts. */}
      {rc ? (
        <View style={lay.inset} testID="layover-disruption-recompute">
          <Text style={lay.label}>{answer?.event.kind === 'on_time' ? 'With the first departure time' : 'With your new departure time'}</Text>
          <Text style={lay.body} testID="layover-disruption-usable">
            Time outside the airport: {fmtDur(rc.after.usableMinutes)}. It was {fmtDur(rc.before.usableMinutes)}.
          </Text>
          <Text style={lay.body} testID="layover-disruption-hard-return">
            Be back at the airport by {hourAndDay({ iso: rc.after.hardReturnTime, local: rc.after.hardReturnLocal, timezone, today })}. It was {hourAndDay({ iso: rc.before.hardReturnTime, timezone, today })}.
          </Text>
          <Text style={lay.body} testID="layover-disruption-return-state">
            Way back: {returnStateWords(rc.after.returnState)}.{rc.after.returnState === rc.before.returnState ? '' : ` It was: ${returnStateWords(rc.before.returnState)}.`}
          </Text>
          <Text
            style={lay.body}
            testID={rc.recomputedNotAppended ? 'layover-disruption-recomputed-not-appended' : 'layover-disruption-recomputed-same'}
          >
            {movedWords(rc)}
          </Text>
        </View>
      ) : answer && ((answer.event.kind === 'delay' && !answer.recompute) || noTimes) && !rememberedAt ? (
        <Text style={lay.body} testID="layover-disruption-no-recompute">
          {noTimes ? 'Your report is saved, but Rumazi gave no new times for it. The times on this page stay as they are.' : 'The times on this page stay as they are. Only a new departure time changes them: enter it below once you know it.'}
        </Text>
      ) : null}{onTime ? <View style={styles.caution} testID="layover-disruption-on-time-hours"><Text style={styles.cautionText}>{onTime}</Text></View> : null}{behind ? <View style={styles.caution} testID="layover-disruption-behind"><Text style={styles.cautionText}>Your report is saved, but this page could not be read again. The other times on it may still be from before.</Text></View> : null}

      {/* L231 — the recovery posture, as the server states it. */}
      {recovery?.recoveryNeeded ? (
        <View style={lay.inset} testID="layover-disruption-recovery">
          <Text style={lay.label}>What Rumazi cannot do for you</Text>
          {HELP_ROWS.map((row) => (
            <Text key={row.key} style={lay.body} testID={`layover-disruption-help-${row.key}`}>
              {helpSentence(row.label, recovery[row.key])}
            </Text>
          ))}
          <Text style={lay.lead}>Talk to your airline: only they can put you on another flight.</Text>
        </View>
      ) : answer && !answer.recovery && offered === 'rebooking' ? (
        <Text style={lay.body} testID="layover-disruption-recovery-unstated">
          We do not know whether Rumazi can help you with this, so nothing is offered here.
        </Text>
      ) : null}

      {canReport && offered === 'rebooking' ? (
        <View style={styles.controls} testID="layover-disruption-next">
          <Text style={lay.body}>Next: tell us what the airline does.</Text>
          <View style={lay.row}>
            <ReportButton testID="layover-disruption-report-rebooking_offered" label="The airline offered a new flight" busy={busy === 'rebooking_offered'} disabled={busy !== null} onPress={() => void send({ kind: 'rebooking_offered' })} />
            <ReportButton testID="layover-disruption-report-rebooking_confirmed" label="My new flight is confirmed" busy={busy === 'rebooking_confirmed'} disabled={busy !== null} onPress={() => void send({ kind: 'rebooking_confirmed' })} />
          </View>
        </View>
      ) : null}

      {canReport && offered === 'flight' ? (
        <View style={styles.controls} testID="layover-disruption-controls">
          <View style={lay.row}>
            <ReportButton testID="layover-disruption-open-delay" label="Delayed" busy={false} disabled={busy !== null} onPress={() => { setConfirmCancel(false); setAskFirst(false); setDelayOpen((v) => !v); }} />
            <ReportButton testID="layover-disruption-report-cancellation" label="Cancelled" busy={busy === 'cancellation'} disabled={busy !== null} onPress={() => { setDelayOpen(false); setAskFirst(false); setConfirmCancel(true); }} />
            <ReportButton testID="layover-disruption-report-on_time" label="Back on time" busy={busy === 'on_time' && !askFirst} disabled={busy !== null} onPress={() => { if (!first) { void send({ kind: 'on_time' }); return; } setDelayOpen(false); setConfirmCancel(false); setAskFirst(true); }} />
          </View>

          {confirmCancel ? cancelAsk : null}{askFirst && first ? (
            <View style={lay.inset} testID="layover-disruption-first-time">
              <Text style={lay.body}>{firstAsk.ask}</Text>
              <View style={lay.row}>
                <ReportButton testID="layover-disruption-first-time-yes" label={firstAsk.yes} primary busy={busy === 'on_time'} disabled={busy !== null} onPress={() => sendTime(firstTimeReport(first, boardingTime), firstWall ?? '')} />
                <ReportButton testID="layover-disruption-first-time-other" label="No, at another time" soft busy={false} disabled={busy !== null} onPress={() => { setAskFirst(false); setDelayOpen(true); }} />
                <ReportButton testID="layover-disruption-first-time-back" label="Back" soft busy={false} disabled={busy !== null} onPress={() => setAskFirst(false)} />
              </View>
            </View>
          ) : null}

          {delayOpen ? (
            <View style={lay.inset} testID="layover-disruption-delay-form">
              {clockKnown ? <><Text style={lay.lead}>When does it leave now?</Text>
              <Text style={lay.body}>Enter the new departure in {clock}. Rumazi then works out again when you must be back.</Text>
              <LayoverFlightTimeForm kind="delay" initial={departureLocal} busy={busy === 'delay'} testID="layover-disruption-send-new-departure" {...fields} /></> : <Text style={lay.body}>We do not know the clocks of this airport, so you cannot enter a new departure time here.</Text>}
              <Text style={[lay.body, styles.or]}>{clockKnown ? 'No new time yet? Then report only how many minutes late it is in all:' : 'You can report how many minutes late it is in all:'}</Text>
              <View style={styles.inputRow}>
                <FieldInput
                  testID="layover-disruption-delay-minutes"
                  accessibilityLabel="Total delay in minutes"
                  style={styles.input}
                  value={minutesText}
                  onChangeText={setMinutesText}
                  placeholder="e.g. 90"
                  keyboardType="number-pad"
                />
                <ReportButton testID="layover-disruption-send-delay-minutes" label="Send" spoken="Send the total delay" soft busy={false} disabled={busy !== null} onPress={sendMinutes} />
              </View>
            </View>
          ) : null}
        </View>
      ) : null}

      {canReport && offered === 'none' ? (
        <LayoverNewFlight key={newFlight} standing={newFlight} departureLocal={departureLocal} timezone={timezone} clockKnown={clockKnown} busy={busy === 'rebooking_confirmed'} {...fields} />
      ) : null}{canReport && offered === 'none' ? (confirmCancel ? cancelAsk : <ReportButton testID="layover-disruption-report-cancellation" label="My new flight is cancelled too" busy={false} disabled={busy !== null} onPress={() => setConfirmCancel(true)} />) : null}

      {error && !(unsure && laterReport(server, heldAgainst)) ? (
        <View style={styles.caution} testID="layover-disruption-error">
          <Text style={styles.cautionText} accessibilityRole="alert">{error}</Text>
        </View>
      ) : null}
    </View>
  );
}

function ReportButton({ testID, label, spoken, busy, disabled, onPress, primary = false, soft = false }: {
  testID: string; label: string; /** Where two buttons say the same. */ spoken?: string; busy: boolean; disabled: boolean; onPress: () => void; primary?: boolean; /** On a white part of the card. */ soft?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={spoken ?? label}
      accessibilityState={{ disabled, busy }}
      testID={testID}
      style={press(lay.chip, styles.btn, soft && lay.soft, primary && lay.chipOn, disabled && !busy && lay.off)}
      disabled={disabled}
      onPress={onPress}
    >
      {busy
        ? <ActivityIndicator size="small" color={primary ? brand.paper : brand.ink} />
        : <Text style={[lay.chipText, primary && lay.chipTextOn]}>{label}</Text>}
    </Pressable>
  );
}

// WCAG AA: every text colour here is ink or the quiet grey of layoverKit on the soft panel or on white (5.9:1 and
// more), white on ink, or ink on the pale orange.
const styles = StyleSheet.create({
  state:       { ...voice.section, color: brand.ink },
  caution:     { ...lay.notice, alignSelf: 'stretch' },
  cautionText: lay.noticeText,
  controls:    { gap: 12 },
  inputRow:    { flexDirection: 'row', alignItems: 'center', gap: 10 },
  input:       { flex: 1, minWidth: 0 }, or: { marginTop: 10 },
  btn:         { minWidth: 72 },
});

/**
 * census-layover L148 (round 2) — the SERVER's memory of this flight, from the
 * overview's `disruption` member. Shown on a reload (or after another device
 * reported), in place of this phone's copy. Everything on it is the server's:
 * the state from its ledger, the time it recorded it, who reported it.
 * Text colours as above: `ink` / `mute` on `paper` (measured ≥ 5.27:1).
 */
function ServerDisruptionStatus({ member, timezone }: { member: KnownLedgerDisruption; timezone: string | null }) {
  return (
    <View style={lay.inset} testID="layover-disruption-server-status">
      <Text style={lay.quiet}>Your flight</Text>
      <Text style={styles.state} testID={`layover-disruption-state-${member.state}`}>
        {disruptionStateLabel(member.state)}
      </Text>
      <Text style={lay.body} testID="layover-disruption-server-recorded">
        {member.recordedAt
          ? `Your last report, as Rumazi recorded it at ${fmtClock(member.recordedAt, timezone)}, from this phone or any other.`
          : 'Your last report, as Rumazi recorded it, from this phone or any other.'}
      </Text>
      <Text style={lay.body} testID="layover-disruption-source">
        {member.reportedBy === 'traveller'
          ? YOUR_REPORT
          : 'We do not know who made this report.'}
      </Text>
    </View>
  );
}

import { layoverAccountRevision } from '../../lib/layoverOfflineStorage.ts';
