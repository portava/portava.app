/**
 * LayoverFlightChangeCard — "my flight moved", and what that did to the plan.
 *
 * ── WHY THIS FILE EXISTS ─────────────────────────────────────────────────────
 * The server has a full §11.1 replanner (normalise → impacted sessions →
 * affected constraint nodes → diff the action universe → invalidate → emit an
 * opportunity → notify) and until now nothing could reach it: there is no
 * flight feed and no airport feed on this tree. There is, however, a producer
 * that has always existed — the traveller. A person whose gate agent has just
 * announced a ninety-minute delay knows a fact no feed here carries.
 *
 * This card is that producer. It PATCHes the session window and renders what
 * the replanner decided, which is strictly more than the numbers moving: which
 * planned stops stopped fitting, whether the verdict or return state changed,
 * and whether the change is one the traveller should act on at all.
 *
 * ── WHAT IT WILL NOT DO ──────────────────────────────────────────────────────
 * It moves departure and boarding TOGETHER, by the same minutes, because that
 * is what an airline delay does and because `flight.departure_delayed` is
 * defined to shift them together. An edit that moves them apart is refused by
 * the server with `boarding_moved_independently` rather than replanned wrongly,
 * and the refusal is shown here instead of being swallowed.
 *
 * A refusal is NOT an error. Most refusals are `window_unchanged`, which is the
 * correct answer to pressing a button that changes nothing.
 */
import React, { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { PlaneTakeoff } from 'lucide-react-native';
import { color, radius, space, type as t } from '../../theme/tokens.ts';
import { updateLayoverSession, type LayoverSession, type ReplanOutcome } from '../../services/layover.ts'; import { errorCopy } from '../../lib/errorCopy.ts'; import { formatSpan, joinSentences, tr, dash } from '../../i18n/index.ts';

/** Offered shifts, in minutes. Negative = the flight was brought forward. */
const OFFERED_SHIFTS: Array<{ minutes: number; label: string }> = [
  { minutes: -15, label: tr('layover.earlier', { span: formatSpan(15, 'minute') }) },
  { minutes: 15, label: formatSpan('+15', 'minute') },
  { minutes: 30, label: formatSpan('+30', 'minute') },
  { minutes: 60, label: formatSpan('+1', 'hour') },
  { minutes: 120, label: formatSpan('+2', 'hour') },
];

/**
 * The server's refusal reasons, in the traveller's language.
 *
 * Every reason the server can send has an entry. An unmapped reason falls back
 * to the server's own `detail`, which is written to be readable — a silent
 * "nothing happened" would be the one outcome this card must never produce.
 */
const REFUSAL_TEXT: Record<string, string> = {
  window_unchanged: tr('layover.thatWouldLeaveTimesExactlyThey'),
  non_window_fields_changed: tr('layover.onlyTimeChangeCanReplannedRightNow'),
  both_ends_moved: tr('layover.arrivalDepartureMovedTogetherReplan'),
  boarding_moved_independently: tr('layover.yourBoardingTimeNoLongerLinesUp'),
  event_rejected: tr('layover.thatChangeCouldNotReadFlightUpdate'),
  inputs_diverged: tr('layover.yourLayoverEditedElsewherePullRefresh'),
  session_not_replannable: tr('layover.thisLayoverIsClosed'),
  airport_unreadable: tr('layover.yourAirportsTimingsCouldNotLoaded'),
  plan_unreadable: tr('layover.yourPlanCouldNotReadSoNothing'),
  not_published: tr('layover.thisServerDoesNotReportReplansYet'),
};

interface Props {
  session: LayoverSession;
  canEdit: boolean;
  /** Called after a successful PATCH so the dashboard re-certifies everything. */
  onChanged: () => void;
  onError: (message: string) => void; /** Tells the trip that its next flight leaves then too. Answers with what to say when the trip may still have the old time, or null. */ tellTrip?: (departureTime: string) => Promise<string | null>;
}

function shiftIso(iso: string | null, minutes: number): string | null {
  if (iso === null) return null;
  const t0 = Date.parse(iso);
  if (!Number.isFinite(t0)) return null;
  return new Date(t0 + minutes * 60_000).toISOString();
}

/**
 * The lines a traveller reads. Derived from the server's diff rather than
 * written per press: the client must not invent a consequence the certified
 * recomputation did not produce.
 */
export function replanLines(replan: Extract<ReplanOutcome, { ran: true }>): string[] {
  const lines: string[] = [];
  const d = replan.diff;
  if (d.deadlineDeltaMinutes !== 0) {
    lines.push(
      d.deadlineDeltaMinutes > 0
        ? tr('layover.youHaveMoreMinutesBeforeMustHead', { count: d.deadlineDeltaMinutes })
        : tr('layover.youMustHeadBackEarlier', { span: formatSpan(Math.abs(d.deadlineDeltaMinutes), 'minute', 'long') }),
    );
  }
  if (d.usableMinutesDelta !== 0) {
    lines.push(
      d.usableMinutesDelta > 0
        ? tr('layover.usableTimeWentUp', { span: formatSpan(d.usableMinutesDelta, 'minute', 'short') })
        : tr('layover.usableTimeWentDown', { span: formatSpan(Math.abs(d.usableMinutesDelta), 'minute', 'short') }),
    );
  }
  if (d.candidatesLost.length > 0) {
    lines.push(tr('layover.plannedStopSNoLongerFitWindow', { count: d.candidatesLost.length }));
  }
  if (d.candidatesGained.length > 0) {
    lines.push(tr('layover.plannedStopSFitAgain', { count: d.candidatesGained.length }));
  }
  if (d.verdictChanged) lines.push(tr('layover.theCanILeaveAnswerChanged'));
  if (d.returnStateChanged) lines.push(tr('layover.yourReturnStateChanged'));
  if (d.tierChanged) lines.push(tr('layover.yourLayoverTierChanged'));
  if (lines.length === 0) lines.push(tr('layover.nothingCanActMoved'));
  return lines;
}

export function LayoverFlightChangeCard({ session, canEdit, onChanged, onError, tellTrip }: Props) {
  const [busy, setBusy] = useState<number | null>(null);
  const [replan, setReplan] = useState<ReplanOutcome | null>(null); const [inTrip, setInTrip] = useState<string | null>(null);

  const apply = useCallback(async (minutes: number) => {
    if (busy !== null) return;
    const departureTime = shiftIso(session.departureTime, minutes);
    if (!departureTime) { onError(tr('layover.yourDepartureTimeCouldNotRead')); return; }
    const boardingTime = shiftIso(session.boardingTime, minutes);
    setBusy(minutes);
    try {
      const res = await updateLayoverSession(session.id, {
        departureTime,
        ...(boardingTime ? { boardingTime } : {}),
      });
      setReplan(res.replan);
      onChanged(); if (tellTrip) setInTrip(await tellTrip(departureTime)); // the layover first: it holds whatever becomes of the trip
    } catch {
      onError(tr('layover.thatChangeCouldNotSavedPleaseTry'));
    } finally {
      setBusy(null);
    }
  }, [busy, onError, onChanged, tellTrip, session.boardingTime, session.departureTime, session.id]);

  const lines = useMemo(
    () => (replan && replan.ran ? replanLines(replan) : []),
    [replan],
  );

  if (!canEdit) return null;

  return (
    <View style={styles.card} testID="layover-flight-change-card">
      <View style={styles.head}>
        <PlaneTakeoff size={16} color={color.deep} />
        <Text style={styles.title}>{tr('layover.flightTimeChanged')}</Text>
      </View>
      <Text style={styles.sub}>
        {joinSentences(tr('layover.tellUsWellRecomputeWindowDeadlinePlan'), tellTrip && tr('layover.yourTripGetsNewTimeToo'))}
      </Text>

      <View style={styles.row}>
        {OFFERED_SHIFTS.map((s) => (
          <Pressable
            key={s.minutes}
            accessibilityRole="button"
            testID={`flight-shift-${s.minutes}`}
            style={[styles.chip, busy !== null && styles.chipDim]}
            disabled={busy !== null}
            onPress={() => apply(s.minutes)}
          >
            {busy === s.minutes
              ? <ActivityIndicator size="small" color={color.ink} />
              : <Text style={styles.chipText}>{s.label}</Text>}
          </Pressable>
        ))}
      </View>
      {inTrip ? <Text style={styles.line} accessibilityRole="alert" testID="flight-change-trip">{inTrip}</Text> : null}
      {replan && !replan.ran ? (
        <Text style={styles.refusal} testID="replan-refusal">
          {REFUSAL_TEXT[replan.reason] ?? errorCopy(replan.detail, tr('layover.planNotMadeAgain'))}
        </Text>
      ) : null}

      {replan && replan.ran ? (
        <View
          style={[styles.outcome, replan.notify.notify && replan.notify.priority === 'high' && styles.outcomeHigh]}
          testID="replan-outcome"
        >
          {replan.notify.notify ? (
            <Text
              style={replan.notify.priority === 'high' ? styles.actHigh : styles.actNormal}
              testID="replan-notify"
            >
              {replan.notify.priority === 'high' ? tr('layover.checkYourPlan') : tr('layover.worthKnowing')}{dash()}
              {replan.notify.reason}
            </Text>
          ) : (
            <Text style={styles.noAct} testID="replan-no-notify">
              {tr('layover.nothingNeedDoDifferently')}
            </Text>
          )}
          {lines.map((line) => (
            <Text key={line} style={styles.line}>{line}</Text>
          ))}
          {replan.reasonCodes.includes('RECOMMENDATION_EXPIRED') ? (
            <Text style={styles.expired} testID="replan-recommendation-expired">
              {tr('layover.someSavedOptionsWereCertifiedAgainst')}
            </Text>
          ) : null}
          <Text style={styles.cert} testID="replan-certification">
            {tr('layover.replan', { eventType: replan.event.eventType, engineVersion: replan.certification.engineVersion, replannerVersion: replan.replannerVersion })}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card:        { backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, paddingHorizontal: space.lg, paddingVertical: space.md, gap: space.sm },
  head:        { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  title:       { ...t.bodyStrong, color: color.ink, flex: 1 },
  sub:         { ...t.small, color: color.mute },
  row:         { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip:        { borderWidth: 1, borderColor: color.haze, borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: space.sm, minWidth: 64, alignItems: 'center' },
  chipDim:     { opacity: 0.4 },
  chipText:    { ...t.small, color: color.ink, fontWeight: '600' },
  refusal:     { ...t.small, color: color.mute },
  outcome:     { backgroundColor: color.paper, borderRadius: radius.sm, padding: space.md, gap: 4 },
  outcomeHigh: { borderWidth: 1, borderColor: color.signal },
  actHigh:     { ...t.small, color: color.signalDim, fontWeight: '700' },
  actNormal:   { ...t.small, color: color.deep, fontWeight: '700' },
  noAct:       { ...t.small, color: color.mute, fontWeight: '600' },
  line:        { ...t.body, color: color.ink },
  expired:     { ...t.small, color: color.warn, fontWeight: '600' },
  cert:        { ...t.stamp, color: color.faint, marginTop: 4 },
});
