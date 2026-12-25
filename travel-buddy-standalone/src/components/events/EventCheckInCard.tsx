/**
 * EventCheckInCard — the attendee's self check-in (PLAT-F26).
 *
 * Shown to a Going attendee who is not staff. The window mirrors the server
 * rule (src/lib/eventCheckIn.ts ↔ routes/events.ts `eventCheckInRefusal`):
 * the button is offered only while the server will accept it, and a refusal
 * the server still makes (clock skew, state change) is shown as its message,
 * never as a success.
 *
 * Check-in is a self-report (decision TM-EV-01): the host confirms attendance
 * separately, from the host dashboard.
 */
import React, { useLayoutEffect, useRef, useState } from 'react';
import { captureMessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';
import { View, Text, Pressable, StyleSheet, ActivityIndicator } from 'react-native';
import { CircleCheck, MapPinCheck } from 'lucide-react-native';
import { selfCheckIn, type EventDetail } from '../../services/events.ts';
import { checkInWindow, readAttendanceTimes } from '../../lib/eventCheckIn.ts';
import { color, space, radius, type as t } from '../../theme/tokens.ts'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../lib/errorCopy.ts';
import { eventClock, eventDay } from '../../lib/eventDateTime.ts'; import { formatTime, tr } from '../../i18n/index.ts';

interface Props {
  event: EventDetail;
  viewerId: string | null | undefined;
  /** Called after a successful check-in so the screen can refresh. */
  onCheckedIn?: () => void;
  /** Injectable clock for tests. */
  now?: number;
}

function clock(iso: string): string {
  return formatTime(iso, { hour: '2-digit', minute: '2-digit' });
}

export function EventCheckInCard({ event, viewerId, onCheckedIn, now }: Props) {
  const times = readAttendanceTimes(event.myAttendanceState);
  const [checkedInAt, setCheckedInAt] = useState<string | null>(times.checkedInAt);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pending = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    setCheckedInAt(times.checkedInAt);
    setBusy(false);
    setError(null);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [event, viewerId, times.checkedInAt]);

  const isStaff = event.isHost || event.myRole === 'host' || event.myRole === 'co_host';
  if (isStaff || event.myRsvp !== 'going') return null;

  const doneAt = checkedInAt ?? times.checkedInAt;
  if (doneAt) {
    return (
      <View style={s.card} testID="event-checkin-done">
        <CircleCheck size={18} color="#16A34A" />
        <View style={{ flex: 1 }}>
          <Text style={s.title}>{tr('events.youreCheckedIn')}</Text>
          <Text style={s.sub}>
            {tr('events.checkedInAt', { clock: clock(doneAt) })}
            {times.confirmedAt ? ` · ${tr('events.theHostConfirmedAttended')}` : ''}
          </Text>
        </View>
      </View>
    );
  }

  const w = checkInWindow(event.state, event.startsAt, event.endsAt, now ?? Date.now());
  if (w.status === 'closed') return null;

  if (w.status === 'not_yet') {
    return (
      <View style={s.card} testID="event-checkin-not-yet">
        <MapPinCheck size={18} color={color.mute} />
        <Text style={[s.sub, { flex: 1 }]}>
          {tr('events.checkInOpensAt', { dateTime: `${eventDay(new Date(w.opensAt).toISOString(), event.timezone, { weekday: 'short' })} ${eventClock(new Date(w.opensAt).toISOString(), event.timezone)}` })}
        </Text>
      </View>
    );
  }

  async function handleCheckIn() {
    if (pending.current || busy) return;
    const owner = captureMessagingOwnerRequest();
    if (!owner?.isCurrent() || owner.ownerId !== viewerId) {
      setError(tr('events.reopenEventCheck'));
      return;
    }
    const request = new AbortController();
    pending.current = request;
    const isCurrent = () => pending.current === request && owner.isCurrent();
    setBusy(true);
    setError(null);
    try {
      const res = await selfCheckIn(event.id, { owner, signal: request.signal, isCurrent });
      if (!isCurrent()) return;
      if (res.ok && res.data?.ok === true && typeof res.data.checkedInAt === 'string' && Number.isFinite(Date.parse(res.data.checkedInAt))) {
        setCheckedInAt(res.data.checkedInAt);
        onCheckedIn?.();
      } else {
        setError(errorCopy(res.message, tr('events.checkDidNotGoThroughPleaseTry'), UNCONFIRMED_CHANGE));
      }
    } catch {
      if (isCurrent()) setError(tr('events.couldNotConfirmCheckPleaseTryAgain'));
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <View style={s.cardCol} testID="event-checkin-open">
      <View style={s.row}>
        <MapPinCheck size={18} color={color.signal} />
        <View style={{ flex: 1 }}>
          <Text style={s.title}>{tr('events.arrived')}</Text>
          <Text style={s.sub}>{tr('events.checkSoHostKnowsYoureHere')}</Text>
        </View>
        <Pressable
          style={[s.btn, busy && { opacity: 0.6 }]}
          onPress={handleCheckIn}
          disabled={busy}
          accessibilityRole="button"
          accessibilityState={{ busy, disabled: busy }}
          accessibilityLabel={tr('events.checkIn')}
          testID="event-checkin-button"
        >
          {busy ? <ActivityIndicator size="small" color={color.onInk} /> : <Text style={s.btnText}>{tr('events.checkIn')}</Text>}
        </Pressable>
      </View>
      {error ? <Text style={s.error} accessibilityRole="alert" testID="event-checkin-error">{error}</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  card:    { flexDirection: 'row', alignItems: 'center', gap: space.md, backgroundColor: color.paperRaised, borderRadius: radius.lg, borderWidth: 1, borderColor: color.haze, padding: space.md, marginHorizontal: space.lg, marginTop: space.md },
  cardCol: { gap: space.sm, backgroundColor: color.paperRaised, borderRadius: radius.lg, borderWidth: 1, borderColor: color.haze, padding: space.md, marginHorizontal: space.lg, marginTop: space.md },
  row:     { flexDirection: 'row', alignItems: 'center', gap: space.md },
  title:   { ...t.body, color: color.ink, fontWeight: '700' },
  sub:     { ...t.small, color: color.mute },
  btn:     { backgroundColor: color.signal, borderRadius: radius.pill, paddingHorizontal: space.lg, paddingVertical: space.sm, minWidth: 96, alignItems: 'center' },
  btnText: { ...t.small, color: color.onInk, fontWeight: '700' },
  error:   { ...t.small, color: '#DC2626' },
});
