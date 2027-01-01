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
import { View, Text, StyleSheet } from 'react-native';
import { CircleCheck, Clock3, MapPinCheck } from 'lucide-react-native';
import { selfCheckIn, type EventDetail } from '../../services/events.ts';
import { checkInWindow, readAttendanceTimes } from '../../lib/eventCheckIn.ts';
import { brand, corner, displayText } from '../../theme/brand.ts'; import { TicketTear } from '../ui/Ticket.tsx'; import { PillButton } from './EventKit.tsx'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../lib/errorCopy.ts';
import { eventClock, eventDay } from '../../lib/eventDateTime.ts';

interface Props {
  event: EventDetail;
  viewerId: string | null | undefined;
  /** Called after a successful check-in so the screen can refresh. */
  onCheckedIn?: () => void;
  /** Injectable clock for tests. */
  now?: number;
}

function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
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
      <View style={s.line} testID="event-checkin-done">
        <CircleCheck size={26} color={brand.ink} strokeWidth={2.2} />
        <View style={s.words}>
          <Text style={s.title}>You're checked in</Text>
          <Text style={s.sub}>
            {`Checked in at ${clock(doneAt)}`}
            {times.confirmedAt ? ' · the host confirmed you attended' : ''}
          </Text>
        </View>
      </View>
    );
  }

  const w = checkInWindow(event.state, event.startsAt, event.endsAt, now ?? Date.now());
  if (w.status === 'closed') return null;

  if (w.status === 'not_yet') {
    return (
      <View style={s.line} testID="event-checkin-not-yet">
        <Clock3 size={24} color={brand.ink} strokeWidth={2.2} />
        <Text style={[s.title, s.words]}>
          {`Check-in opens at ${eventDay(new Date(w.opensAt).toISOString(), event.timezone, { weekday: 'short' })} ${eventClock(new Date(w.opensAt).toISOString(), event.timezone)}`}
        </Text>
      </View>
    );
  }

  async function handleCheckIn() {
    if (pending.current || busy) return;
    const owner = captureMessagingOwnerRequest();
    if (!owner?.isCurrent() || owner.ownerId !== viewerId) {
      setError('Reopen this event to check in.');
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
        setError(errorCopy(res.message, 'Check-in did not go through. Please try again.', UNCONFIRMED_CHANGE));
      }
    } catch {
      if (isCurrent()) setError('Could not confirm your check-in. Please try again.');
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <View style={s.ticket} testID="event-checkin-open">
      <View style={s.body}>
        <Text accessibilityRole="header" style={s.arrived}>Arrived?</Text>
        <Text style={s.sub}>Check in so the host knows you're here.</Text>
      </View>
      <TicketTear ground={brand.paper} line="#C98A78" />
      <View style={s.stub}>
        <PillButton
          tone="ink"
          icon={MapPinCheck}
          label="Check in"
          onPress={handleCheckIn}
          disabled={busy}
          busy={busy}
          accessibilityLabel="Check in"
          testID="event-checkin-button"
        />
        {error ? <Text style={s.error} accessibilityRole="alert" testID="event-checkin-error">{error}</Text> : null}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  line:    { flexDirection: 'row', alignItems: 'center', gap: 14, borderRadius: corner.ticket, padding: 20, marginHorizontal: 16, marginTop: 16, backgroundColor: brand.soft },
  words:   { flex: 1 },
  title:   { fontSize: 17, lineHeight: 23, fontWeight: '800', letterSpacing: -0.35, color: brand.ink },
  sub:     { fontSize: 16, lineHeight: 22, letterSpacing: -0.25, color: brand.ink },
  // The pale paper: while the event is on, the orange one lies right above it.
  ticket:  { borderRadius: corner.ticket, overflow: 'hidden', marginHorizontal: 16, marginTop: 16, backgroundColor: brand.tint },
  body:    { paddingHorizontal: 22, paddingTop: 22, paddingBottom: 6, gap: 4 },
  arrived: { ...displayText(38), color: brand.ink },
  stub:    { paddingHorizontal: 22, paddingTop: 6, paddingBottom: 22, gap: 12 },
  error:   { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: '#9C1F17' },
});
