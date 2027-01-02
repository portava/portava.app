/**
 * EventAttendancePanel — the host's attendance list (PLAT-F26).
 *
 * Host Dashboard → Attendance. Lists every Going attendee from
 * GET /api/events/:id/attendees with their self check-in, and lets the host
 * (or a moderator) confirm attendance or mark a no-show through
 * POST /attendance/:userId and POST /noshow/:userId.
 *
 * The server accepts those marks only while the STORED state is `started` or
 * `completed`, so the buttons are live only then (lib/eventCheckIn.ts
 * `attendanceMarkingOpen`) and the panel says why otherwise. A failed read is
 * an error with Retry — never an empty list — and a refused mark is shown as
 * the server's message, never as a mark.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, StyleSheet, ActivityIndicator } from 'react-native';
import { UserCheck, UserX } from 'lucide-react-native';
import {
  getEventAttendees, confirmAttendance, markNoShow,
  type EventAttendanceRow, type EventDetail,
} from '../../services/events.ts';
import { attendanceMark, attendanceMarkingOpen, type AttendanceMark } from '../../lib/eventCheckIn.ts';
import { InkFace } from './InkFace.tsx';
import { brand } from '../../theme/brand.ts'; import { HostAction, HostActions, HostMessage, HostRow, HostWaiting, hostText } from './HostKit.tsx'; import { primaryIdentityText } from '../../lib/displayIdentity.ts';
import { VerifiedBadge } from '../trust/VerifiedBadge.tsx'; // census-trust TV-2c
import { UserIdentityLink } from '../interaction/UserIdentityLink.tsx'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../lib/errorCopy.ts';

interface Props {
  event: Pick<EventDetail, 'id' | 'state'>;
}

const MARK_LABEL: Record<AttendanceMark, string> = {
  confirmed: 'Attended',
  no_show: 'No-show',
  checked_in: 'Checked in',
  unmarked: 'Not checked in',
};

function clock(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function EventAttendancePanel({ event }: Props) {
  // A late response for the previous event must never update the new roster.
  return <AttendanceRoster key={event.id} event={event} />;
}

function AttendanceRoster({ event }: Props) {
  const [rows, setRows] = useState<EventAttendanceRow[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rowError, setRowError] = useState<{ userId: string; message: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await getEventAttendees(event.id);
    if (res.ok && Array.isArray(res.data?.attendees)) setRows(res.data!.attendees);
    else { setRows(null); setError(errorCopy(res.message, "We couldn't load the attendance list.")); }
    setLoading(false);
  }, [event.id]);

  useEffect(() => { load(); }, [load]);

  const open = attendanceMarkingOpen(event.state);

  async function mark(row: EventAttendanceRow, kind: 'confirm' | 'no_show') {
    if (busyId) return;
    setBusyId(row.userId);
    setRowError(null);
    const res = kind === 'confirm'
      ? await confirmAttendance(event.id, row.userId)
      : await markNoShow(event.id, row.userId);
    setBusyId(null);
    if (!res.ok) {
      const message = errorCopy(res.message, 'That did not save. Please try again.', UNCONFIRMED_CHANGE); setRowError({ userId: row.userId, message });
      if (message === UNCONFIRMED_CHANGE) await load(); return; // no answer: the mark may stand, and the list says so
    }
    const stamp = kind === 'confirm' ? (res.data as { confirmedAt?: string } | null)?.confirmedAt : (res.data as { noShowAt?: string } | null)?.noShowAt;
    // An older server may omit the identifiers. Read the saved state without repeating the write.
    if (res.data?.ok !== true || res.data.eventId !== event.id || res.data.userId !== row.userId ||
        typeof stamp !== 'string' || !Number.isFinite(Date.parse(stamp))) {
      setRowError({ userId: row.userId, message: UNCONFIRMED_CHANGE });
      await load();
      return;
    }
    setRows((prev) => (prev ?? []).map((r) => (r.userId !== row.userId ? r
      : kind === 'confirm' ? { ...r, confirmedAt: stamp } : { ...r, noShowAt: stamp })));
  }

  if (loading) return <HostWaiting testID="attendance-loading" />;
  if (error || !rows) return <HostMessage testID="attendance-error" onRetry={load}>{error ?? "We couldn't load the attendance list."}</HostMessage>;

  const checkedIn = rows.filter((r) => r.checkedInAt).length;

  return (
    <View style={s.list} testID="attendance-list">
      <Text style={[hostText.head, s.count]}>{`${rows.length} going · ${checkedIn} checked in`}</Text>
      {!open && (
        <Text style={hostText.note} testID="attendance-not-open">
          You can confirm attendance and mark no-shows once the event has started.
        </Text>
      )}
      {rows.length === 0 ? (
        <HostMessage>Nobody is going yet</HostMessage>
      ) : rows.map((r) => {
        const m = attendanceMark(r);
        const busy = busyId === r.userId;
        return (
          <HostRow
            key={r.userId}
            testID={`attendance-row-${r.userId}`}
            picture={<InkFace uri={r.avatarUrl ?? ''} user={r} />}
            name={
              <UserIdentityLink groupIdentityText userId={r.userId} handle={r.handle} style={s.person}>
                <Text style={hostText.name} numberOfLines={1}>{primaryIdentityText(r)}</Text>
                <VerifiedBadge badge={r.identityBadge} size={14} />
              </UserIdentityLink>
            }
            line={
              <>
                <Text style={[hostText.line, m !== 'unmarked' && s.marked]}>
                  {MARK_LABEL[m]}{r.checkedInAt ? ` · checked in ${clock(r.checkedInAt)}` : ''}
                </Text>
                {rowError?.userId === r.userId && <Text style={hostText.fault}>{rowError.message}</Text>}
              </>
            }
            tail={open && busy ? <ActivityIndicator accessible accessibilityLabel={`Saving attendance of ${primaryIdentityText(r)}`} size="small" color={brand.paper} /> : null}
          >
            {open && !busy ? (
              <HostActions>
                <HostAction
                  icon={UserCheck}
                  label="Confirm"
                  tone={m === 'confirmed' ? 'on' : 'quiet'}
                  accessibilityState={{ selected: Boolean(m === 'confirmed') }}
                  onPress={() => mark(r, 'confirm')}
                  accessibilityLabel={`Confirm ${primaryIdentityText(r)} attended`}
                />
                <HostAction
                  icon={UserX}
                  label="Mark no-show"
                  tone={m === 'no_show' ? 'on' : 'danger'}
                  accessibilityState={{ selected: Boolean(m === 'no_show') }}
                  onPress={() => mark(r, 'no_show')}
                  accessibilityLabel={`Mark ${primaryIdentityText(r)} as a no-show`}
                />
              </HostActions>
            ) : null}
          </HostRow>
        );
      })}
      {open && rows.length > 0 && (
        <Text style={hostText.note}>Confirming attendance credits the attendee's reliability; a no-show counts against it.</Text>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  list:   { gap: 16 },
  count:  { fontVariant: ['tabular-nums'] },
  person: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  marked: { color: brand.paper, fontWeight: '600' },
});
