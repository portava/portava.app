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
import { brand } from '../../theme/brand.ts';
import { lay, press } from './layoverKit.tsx';
import { updateLayoverSession, type LayoverSession, type ReplanOutcome } from '../../services/layover.ts'; import { errorCopy } from '../../lib/errorCopy.ts';

/** Offered shifts, in minutes. Negative = the flight was brought forward. */
const OFFERED_SHIFTS: Array<{ minutes: number; label: string }> = [
  { minutes: -15, label: '15m earlier' },
  { minutes: 15, label: '+15m' },
  { minutes: 30, label: '+30m' },
  { minutes: 60, label: '+1h' },
  { minutes: 120, label: '+2h' },
];

/**
 * The server's refusal reasons, in the traveller's language.
 *
 * Every reason the server can send has an entry. An unmapped reason falls back
 * to the server's own `detail`, which is written to be readable — a silent
 * "nothing happened" would be the one outcome this card must never produce.
 */
const REFUSAL_TEXT: Record<string, string> = {
  window_unchanged: 'That would leave your times exactly as they are.',
  non_window_fields_changed: 'Only a new time can be worked into your plan right now.',
  both_ends_moved: 'Arrival and departure changed together. Change one at a time.',
  boarding_moved_independently: 'Your boarding time no longer lines up with departure.',
  event_rejected: 'That change could not be read as a new flight time.',
  inputs_diverged: 'Your layover was edited elsewhere. Pull to refresh.',
  session_not_replannable: 'This layover is closed.',
  airport_unreadable: "Your airport's timings could not be loaded.",
  plan_unreadable: 'Your plan could not be read, so it was not checked against the new time.',
  not_published: 'We do not know what the new time means for your plan. Check it yourself.',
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
        ? `You have ${d.deadlineDeltaMinutes} more minutes before you must be back.`
        : `You must be back ${Math.abs(d.deadlineDeltaMinutes)} minutes earlier.`,
    );
  }
  if (d.usableMinutesDelta !== 0) {
    lines.push(
      d.usableMinutesDelta > 0
        ? `Your time outside the airport is ${d.usableMinutesDelta} min longer.`
        : `Your time outside the airport is ${Math.abs(d.usableMinutesDelta)} min shorter.`,
    );
  }
  if (d.candidatesLost.length > 0) {
    lines.push(`${d.candidatesLost.length === 1 ? '1 planned stop no longer fits' : `${d.candidatesLost.length} planned stops no longer fit`} into your time.`);
  }
  if (d.candidatesGained.length > 0) {
    lines.push(`${d.candidatesGained.length === 1 ? '1 planned stop fits' : `${d.candidatesGained.length} planned stops fit`} again.`);
  }
  if (d.verdictChanged) lines.push('The can-I-leave answer changed.');
  if (d.returnStateChanged) lines.push('How urgent your way back is has changed.');
  if (d.tierChanged) lines.push('The time you have on this layover is different now.');
  if (lines.length === 0) lines.push('Nothing you can act on moved.');
  return lines;
}

export function LayoverFlightChangeCard({ session, canEdit, onChanged, onError, tellTrip }: Props) {
  const [busy, setBusy] = useState<number | null>(null);
  const [replan, setReplan] = useState<ReplanOutcome | null>(null); const [inTrip, setInTrip] = useState<string | null>(null);

  const apply = useCallback(async (minutes: number) => {
    if (busy !== null) return;
    const departureTime = shiftIso(session.departureTime, minutes);
    if (!departureTime) { onError('Your departure time could not be read.'); return; }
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
      onError('That change could not be saved. Please try again.');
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
    <View style={lay.panel} testID="layover-flight-change-card">
      <View style={lay.head}>
        <Text style={lay.title}>Flight time changed?</Text>
      </View>
      <Text style={lay.quiet}>
        Tell us, and we work out again how much time you have, when you must be back and what still fits.{tellTrip ? ' Your trip gets the new time too.' : ''}
      </Text>

      <View style={lay.row}>
        {OFFERED_SHIFTS.map((s) => (
          <Pressable
            key={s.minutes}
            accessibilityRole="button" accessibilityLabel={s.label} accessibilityState={{ busy: busy === s.minutes }}
            testID={`flight-shift-${s.minutes}`}
            style={press(lay.chip, busy !== null && lay.off)}
            disabled={busy !== null}
            onPress={() => apply(s.minutes)}
          >
            {busy === s.minutes
              ? <ActivityIndicator size="small" color={brand.ink} />
              : <Text style={[lay.chipText, styles.figures]}>{s.label}</Text>}
          </Pressable>
        ))}
      </View>
      {inTrip ? <Text style={lay.body} accessibilityRole="alert" testID="flight-change-trip">{inTrip}</Text> : null}
      {replan && !replan.ran ? (
        <Text style={lay.lead} testID="replan-refusal">
          {REFUSAL_TEXT[replan.reason] ?? errorCopy(replan.detail, 'Your plan was not made again. Check it against the new time.')}
        </Text>
      ) : null}

      {replan && replan.ran ? (
        <View
          style={[lay.inset, replan.notify.notify && replan.notify.priority === 'high' && styles.outcomeHigh]}
          testID="replan-outcome"
        >
          {replan.notify.notify ? (
            <Text
              style={styles.act}
              testID="replan-notify"
            >
              {replan.notify.priority === 'high' ? 'Check your plan: ' : 'Worth knowing: '}
              {replan.notify.reason}
            </Text>
          ) : (
            <Text style={lay.lead} testID="replan-no-notify">
              Nothing you need to do differently.
            </Text>
          )}
          {lines.map((line) => (
            <Text key={line} style={lay.body}>{line}</Text>
          ))}
          {replan.reasonCodes.includes('RECOMMENDATION_EXPIRED') ? (
            <Text style={lay.lead} testID="replan-recommendation-expired">
              Some saved ideas were checked against your old times.
            </Text>
          ) : null}
          <Text style={styles.cert} testID="replan-certification">
            For support: {replan.event.eventType} · {replan.certification.engineVersion} · {replan.replannerVersion}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  figures:     { fontVariant: ['tabular-nums'] },
  // What must be acted on is the orange band of the page.
  outcomeHigh: { backgroundColor: brand.orange },
  act:         { ...lay.title, flex: undefined },
  cert:        { ...lay.quiet, color: brand.ink },
});
