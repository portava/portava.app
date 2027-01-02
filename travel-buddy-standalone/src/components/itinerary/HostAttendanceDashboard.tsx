/**
 * HostAttendanceDashboard — trip owner view of check-in attendance.
 * Shows totals, per-attendee status text, and manual override control.
 * Never shows map pins or GPS coordinates.
 */
import React, { useState, useEffect, useCallback } from 'react'; import { showAlert } from '../../lib/showAlert.ts';
import {
  View, Text, Pressable, ScrollView, StyleSheet, Alert,
} from 'react-native'; import { Modal } from '../ui/Modal.tsx';
import { ChevronDown, ChevronUp, ShieldCheck, Users } from 'lucide-react-native';
import { brand, corner } from '../../theme/brand.ts'; import { avatar } from '../../theme/tokens.ts';
import { choice, people } from '../ui/formKit.tsx'; import { SheetButton, SheetEnd, SheetHandle, SheetHeader, SheetMessage, SheetSkeleton, sheetLook } from '../ui/SheetParts.tsx';
import { ARRIVAL, ArrivalMark } from './planForm.tsx'; import { primaryIdentityText, secondaryIdentityText } from '../../lib/displayIdentity.ts'; import { errorCopy } from '../../lib/errorCopy.ts';
import {
  getAttendance, overrideAttendance,
  type AttendanceData, type AttendeeStatus, type AttendanceStatus,
} from '../../services/geofence.ts';

// ── Status config ─────────────────────────────────────────────────────────────

/** Here somebody else is late, so the words differ from those one reads about oneself. */
const statusWords = (status: AttendanceStatus) => (status === 'late' ? 'Late arrival' : (ARRIVAL[status] ?? ARRIVAL.not_checked_in).label);

const OVERRIDE_OPTIONS: AttendanceStatus[] = ['arrived', 'late', 'no_show', 'on_the_way', 'left', 'not_checked_in'];

// ── Props ─────────────────────────────────────────────────────────────────────

export interface HostAttendanceDashboardProps {
  tripId: string;
  visible: boolean;
  onClose: () => void;
}

// ── Attendee row ──────────────────────────────────────────────────────────────

function AttendeeRow({
  tripId, attendee, onOverridden,
}: {
  tripId: string;
  attendee: AttendeeStatus;
  onOverridden: (userId: string, newStatus: AttendanceStatus) => void;
}) {
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const Arrow = overrideOpen ? ChevronUp : ChevronDown;

  const handleOverride = (newStatus: AttendanceStatus) => {
    Alert.alert(
      'Override attendance',
      `Set ${primaryIdentityText(attendee)} to "${statusWords(newStatus)}"?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Override',
          onPress: async () => {
            setSubmitting(true);
            try {
              await overrideAttendance(tripId, attendee.userId, newStatus);
              onOverridden(attendee.userId, newStatus);
              setOverrideOpen(false);
            } catch (e: any) {
              showAlert('There was a problem', errorCopy(e, 'Override failed'));
            } finally {
              setSubmitting(false);
            }
          },
        },
      ],
    );
  };

  return (
    <View style={d.attendee}>
      <View style={d.attendeeTop}>
        <View style={people.words}>
          <Text style={people.name}>{primaryIdentityText(attendee)}</Text>
          {secondaryIdentityText(attendee) ? <Text style={people.more}>{secondaryIdentityText(attendee)}</Text> : null}
          <View style={d.arrival}>
            <ArrivalMark status={attendee.status as AttendanceStatus} label={statusWords(attendee.status as AttendanceStatus)} />
            {attendee.checkedInAt && (
              <Text style={people.more}>
                {new Date(attendee.checkedInAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
              </Text>
            )}
          </View>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={`Attendance options for ${primaryIdentityText(attendee, 'traveler')}`} accessibilityState={{ expanded: overrideOpen }} aria-expanded={overrideOpen} style={({ pressed }) => [d.more, pressed && choice.pressed]} onPress={() => setOverrideOpen(!overrideOpen)}>
          <Arrow size={21} strokeWidth={2.4} color={brand.ink} />
        </Pressable>
      </View>

      {overrideOpen && (
        <View style={d.override}>
          <Text style={people.more}>Override to:</Text>
          <View style={choice.row}>
            {OVERRIDE_OPTIONS.filter((s) => s !== attendee.status).map((s) => (
              <Pressable accessibilityRole="button" key={s} style={({ pressed }) => [choice.chip, pressed && choice.pressed]} onPress={() => handleOverride(s)} disabled={submitting}>
                <Text style={choice.text}>{statusWords(s)}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      )}
    </View>
  );
}

// ── Main dashboard ────────────────────────────────────────────────────────────

export function HostAttendanceDashboard({ tripId, visible, onClose }: HostAttendanceDashboardProps) {
  const [data, setData] = useState<AttendanceData | null>(null);
  const [loading, setLoading] = useState(false);
  const [attendees, setAttendees] = useState<AttendeeStatus[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await getAttendance(tripId);
      if (result) {
        setData(result);
        setAttendees(result.attendees);
      }
    } catch (e: any) {
      showAlert('There was a problem', errorCopy(e, 'Could not load attendance'));
    } finally {
      setLoading(false);
    }
  }, [tripId]);

  useEffect(() => {
    if (visible) load();
  }, [visible, load]);

  const handleOverridden = (userId: string, newStatus: AttendanceStatus) => {
    setAttendees((prev) =>
      prev.map((a) =>
        a.userId === userId
          ? { ...a, status: newStatus, statusLabel: statusWords(newStatus) }
          : a,
      ),
    );
  };

  if (!visible) return null;

  return (
    <Modal visible animationType="slide" transparent onRequestClose={onClose}>
      <View style={sheetLook.scrimAround}>
      <View style={[sheetLook.page, d.sheet]}>
        <SheetHandle />
        <SheetHeader title="Attendance" closeLabel="Close attendance dashboard" onClose={onClose} />

        {loading && !data ? (
          <SheetSkeleton label="Loading attendance" />
        ) : !data ? (
          <SheetMessage icon={Users} title="No check-in set up" text="This trip has no meeting place to check in at." />
        ) : (
          <ScrollView contentContainerStyle={d.body} showsVerticalScrollIndicator={false}>

            {/* Totals: how many are there of those who said yes, then where the others are */}
            <View style={d.sum}>
              <Text style={d.sumText}>{data.totals.checkedIn}<Text style={d.sumOf}> of {data.totals.accepted}</Text></Text>
              <Text style={d.sumLabel}>Arrived, of everyone accepted</Text>
              <View style={d.totals}>
                <Total label="On the way" value={data.totals.onTheWay} />
                <Total label="Nearby" value={data.totals.nearby} />
                <Total label="Not checked in" value={data.totals.notCheckedIn} />
                <Total label="No-show" value={data.totals.noShow} />
              </View>
            </View>

            {/* Check-in window */}
            {(data.checkInWindowStart || data.checkInWindowEnd) && (
              <Text style={d.window}>
                Check-in window:{' '}
                {data.checkInWindowStart ? new Date(data.checkInWindowStart).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : 'open'}
                {' to '}
                {data.checkInWindowEnd ? new Date(data.checkInWindowEnd).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : 'open'}
              </Text>
            )}

            {/* Privacy note */}
            <View style={d.privacy}>
              <ShieldCheck size={20} strokeWidth={2.2} color={brand.ink} />
              <Text style={d.privacyText}>Attendance statuses only: no GPS coordinates or map pins.</Text>
            </View>

            {/* Attendee list */}
            <Text accessibilityRole="header" style={people.section}>Attendees ({attendees.length})</Text>
            {attendees.length === 0 ? (
              <Text style={people.more}>No accepted members yet.</Text>
            ) : (
              attendees.map((a) => (
                <AttendeeRow
                  key={a.userId}
                  tripId={tripId}
                  attendee={a}
                  onOverridden={handleOverridden}
                />
              ))
            )}

            <SheetButton tone="quiet" label="Refresh" busy={loading} disabled={loading} onPress={() => { void load(); }} style={d.refresh} />
          </ScrollView>
        )}
        <SheetEnd />
      </View>
      </View>
    </Modal>
  );
}

// ── One of the totals ─────────────────────────────────────────────────────────

function Total({ label, value }: { label: string; value: number }) {
  return (
    <View style={d.total}>
      <Text style={d.totalValue}>{value}</Text>
      <Text style={d.totalLabel}>{label}</Text>
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const d = StyleSheet.create({
  sheet: { maxHeight: '90%' },
  body: { paddingHorizontal: 20, paddingBottom: 8, gap: 12 },
  sum: { borderRadius: corner.card, padding: 22, backgroundColor: brand.ink },
  sumText: { fontSize: 64, lineHeight: 68, fontWeight: '900', letterSpacing: -2.8, color: brand.paper, fontVariant: ['tabular-nums'] },
  sumOf: { fontSize: 30, letterSpacing: -1.2, color: brand.onInk },
  sumLabel: { fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25, color: brand.onInk },
  totals: { flexDirection: 'row', flexWrap: 'wrap', gap: 16, marginTop: 20, paddingTop: 18, borderTopWidth: 1, borderTopColor: brand.inkLine },
  total: { flexGrow: 1, flexBasis: 120 },
  totalValue: { fontSize: 28, lineHeight: 31, fontWeight: '900', letterSpacing: -1, color: brand.paper, fontVariant: ['tabular-nums'] },
  totalLabel: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: brand.onInk },
  window: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.ink, marginTop: 4 },
  privacy: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  privacyText: { flex: 1, fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary },
  attendee: { paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: brand.line },
  attendeeTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  arrival: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, marginTop: 4 },
  more: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  override: { gap: 10, paddingTop: 12, paddingBottom: 6 },
  refresh: { marginTop: 8 },
});
