/**
 * TripReservationsSection — reservation list + confirmation import for a trip.
 *
 * Shows reservations grouped into "Awaiting confirmation" (pending_confirm)
 * and "Confirmed" sections. A "Paste a confirmation" CTA opens an import
 * sheet where users paste text, see extracted rows, edit them, then confirm
 * or dismiss each one individually. Nothing is ever auto-confirmed.
 *
 * Returns null (renders nothing) when listReservations returns null — used
 * to hide the section when the feature flag is off in production.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { Modal, DraftChoices, DraftDismiss, DraftInput } from '../ui/Modal.tsx'; import { FormScrollView } from '../ui/FormScrollView.tsx';
import { useFocusEffect } from 'expo-router';
import {
  Plane,
  BedDouble,
  Star,
  Car,
  Tag,
  ClipboardPaste,
  X,
  Check,
  AlertTriangle,
  Clock,
} from 'lucide-react-native';
import {
  listReservations,
  importReservations,
  confirmReservation,
  dismissReservation,
  removeReservation,
  type TripBookings, type TripReservation,
} from '../../services/tripIntel.ts';
import {uuid} from 'expo-modules-core';
import {ReservationLinks} from './ReservationLinks.tsx';
import {ReservationCalendar} from './ReservationCalendar.tsx';
import { useOneAtATime } from '../../hooks/useOneAtATime.ts';
import { notDone } from '../../lib/notDone.ts';
import { color, space, radius, type as t } from '../../theme/tokens.ts';
import { KeyboardSafeScrollView } from '../ui/KeyboardSafeView.tsx';
import { bookingDraft, bookingDraftNote, bookingTimeText, bookingZone, bookingZoneNote, reviewedTimes, showsDeadline } from '../../lib/bookingTime.ts'; import { errorCopy } from '../../lib/errorCopy.ts';

// ── Type icon map ─────────────────────────────────────────────────────────────

const RESERVATION_TYPES = [
  'flight',
  'stay',
  'activity',
  'transport',
  'other',
] as const;

type ReservationType = (typeof RESERVATION_TYPES)[number];

function TypeIcon({ type, size = 16, on }: { type: string; size?: number; on?: string }) {
  switch (type as ReservationType) {
    case 'flight':    return <Plane    size={size} color={on ?? color.deep}   />;
    case 'stay':      return <BedDouble size={size} color={on ?? color.deep}  />;
    case 'activity':  return <Star     size={size} color={on ?? color.warn}   />;
    case 'transport': return <Car      size={size} color={on ?? color.mute}   />;
    default:          return <Tag      size={size} color={on ?? color.mute}  />;
  }
}

// ── Reservation card ──────────────────────────────────────────────────────────

function ReservationCard({ item, zone: tripZone, onRemove }: { item: TripReservation; zone?: string | null; onRemove?: () => void }) {
  'use no memo'; const zone = bookingZone(item, tripZone);
  const soon = showsDeadline(item, zone, Date.now());
  const note = bookingZoneNote(item, zone);
  return (
    <View style={s.card}>
      <View style={s.cardRow}>
        <View style={s.cardIcon}>
          <TypeIcon type={item.type} size={18} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={s.cardTitle} numberOfLines={2}>{item.title}</Text>
          {(item.startsAt || item.endsAt) ? (
            <Text style={s.cardTime}>
              {bookingTimeText(item, 'startsAt', zone)}
              {item.startsAt && item.endsAt ? ' → ' : ''}
              {bookingTimeText(item, 'endsAt', zone)}
              {note ? ` · ${note}` : ''}
            </Text>
          ) : null}
          {item.locationName ? (
            <Text style={s.cardLocation} numberOfLines={1}>{item.locationName}</Text>
          ) : null}
          {item.confirmationRef ? <Text style={s.cardLocation} selectable testID="booking-code">Confirmation {item.confirmationRef} · only you see this</Text> : null}
        </View>
      </View>
      {soon && (
        <View style={s.deadlineChip}>
          <Clock size={11} color={color.warn} />
          <Text style={s.deadlineText}>
            Cancel by {bookingTimeText(item, 'cancellationDeadlineAt', zone)}
          </Text>
        </View>
      )}
      {onRemove ? (
        <Pressable style={s.removeBtn} onPress={onRemove} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Remove ${item.title} from the trip`}>
          <Text style={s.dismissText}>Remove</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

// ── Editable review row ───────────────────────────────────────────────────────

interface DraftRow {
  version?:number;
  /** The reservation as it was read: what its times mean, and what goes back when they are not touched. */
  source: TripReservation;
  id: string;
  type: ReservationType;
  title: string;
  startsAt: string;
  endsAt: string;
  dismissed: boolean;
  confirming: boolean;
  confirmed: boolean;
  error?: string | null;
}

const draftRow = (r: TripReservation, zone?: string | null): DraftRow => ({
  id: r.id, version: r.version, source: r,
  type: (RESERVATION_TYPES.includes(r.type as ReservationType) ? r.type : 'other') as ReservationType,
  title: r.title,
  startsAt: bookingDraft(r, 'startsAt', bookingZone(r, zone)),
  endsAt: bookingDraft(r, 'endsAt', bookingZone(r, zone)),
  dismissed: false, confirming: false, confirmed: false,
});

function ReviewRow({
  row,
  zone,
  onConfirm,
  onDismiss,
  onChange,
}: {
  row: DraftRow;
  zone?: string | null;
  onConfirm: (id: string, addToPlan: boolean) => void;
  onDismiss: (id: string) => void;
  onChange: (id: string, patch: Partial<Pick<DraftRow, 'type' | 'title' | 'startsAt' | 'endsAt'>>) => void;
}) {
  const [addToPlan, setAddToPlan] = useState(false);

  if (row.dismissed) return null;
  if (row.confirmed) {
    return (
      <View style={s.reviewRowDone}>
        <Check size={14} color={color.success} />
        <Text style={[s.reviewRowDoneText, { color: color.success }]}>Added</Text>
      </View>
    );
  }

  return (
    <View style={s.reviewRow}>
      {/* Type picker */}
      <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: space.sm }}>
        <View style={{ flexDirection: 'row', gap: space.sm }}>
          {RESERVATION_TYPES.map((tp) => (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: Boolean(row.type === tp) }}
              key={tp}
              style={[s.typeChip, row.type === tp && s.typeChipActive]}
              onPress={() => onChange(row.id, { type: tp })}
            >
              <TypeIcon type={tp} size={12} on={row.type === tp ? color.onInk : undefined} />
              <Text style={[s.typeChipText, row.type === tp && s.typeChipTextActive]}>
                {tp.charAt(0).toUpperCase() + tp.slice(1)}
              </Text>
            </Pressable>
          ))}
        </View>
      </ScrollView>

      {/* Title */}
      <DraftInput
        style={s.reviewInput}
        value={row.title}
        onChangeText={(v) => onChange(row.id, { title: v })}
        placeholder="Title" accessibilityLabel="Title" maxLength={300}
        placeholderTextColor={color.mute}
      />

      {/* Times, one under the other: beside each other the hour was cut off */}
      <View style={s.timeRow}>
        <Text style={s.timeLabel}>Starts</Text>
        <DraftInput
          accessibilityLabel="Starts"
          style={[s.reviewInput, { flex: 1, marginBottom: 0 }]}
          value={row.startsAt}
          onChangeText={(v) => onChange(row.id, { startsAt: v })}
          placeholder="Start (e.g. 2026-08-01 10:00)"
          placeholderTextColor={color.mute}
        />
      </View>
      <View style={s.timeRow}>
        <Text style={s.timeLabel}>Ends</Text>
        <DraftInput
          accessibilityLabel="Ends"
          style={[s.reviewInput, { flex: 1, marginBottom: 0 }]}
          value={row.endsAt}
          onChangeText={(v) => onChange(row.id, { endsAt: v })}
          placeholder="End"
          placeholderTextColor={color.mute}
        />
      </View>

      <Text style={s.timesNote}>{bookingDraftNote(row.source, bookingZone(row.source, zone), row.startsAt, row)}</Text>

      {/* Add to plan toggle */}
      <View style={s.toggleRow}>
        <Text style={s.toggleLabel}>Add to plan</Text>
        <Switch
          accessibilityLabel="Add to plan"
          value={addToPlan}
          onValueChange={setAddToPlan}
          trackColor={{ true: color.signal, false: color.haze }}
          thumbColor={color.paperRaised}
        />
      </View>

      {/* Actions */}
      <View style={s.reviewActions}>
        <Pressable
          accessibilityRole="button" style={s.dismissBtn}
          onPress={() => onDismiss(row.id)}
          disabled={row.confirming}
        >
          <X size={14} color={color.mute} />
          <Text style={s.dismissText}>Dismiss</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button" accessibilityLabel="Confirm" accessibilityState={{ busy: row.confirming }} style={[s.confirmBtn, row.confirming && { opacity: 0.6 }]}
          onPress={() => onConfirm(row.id, addToPlan)}
          disabled={row.confirming}
        >
          {row.confirming
            ? <ActivityIndicator size="small" color={color.onInk} />
            : <Check size={14} color={color.onInk} />}
          <Text style={s.confirmText}>Confirm</Text>
        </Pressable>
      </View>
      {row.error ? (
        <View style={s.rowErrorBox}>
          <AlertTriangle size={12} color={color.warn} />
          <Text style={s.rowErrorText}>{row.error}</Text>
        </View>
      ) : null}
    </View>
  );
}

// ── Import sheet ──────────────────────────────────────────────────────────────

type SheetStep = 'paste' | 'review';

/** Exported for direct testing — renders the import sheet with a given visible state. */
export function ImportSheet({
  tripId,
  zone,
  visible,
  waiting,
  onDismiss,
  onImported,
}: {
  tripId: string;
  zone?: string | null;
  visible: boolean;
  /** Bookings read earlier and not decided yet: the sheet opens with these instead of the text box. */
  waiting?: readonly TripReservation[];
  onDismiss: () => void;
  onImported: () => void;
}) {
  const [step, setStep] = useState<SheetStep>('paste');
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(false);
  const [ambiguous,setAmbiguous]=useState(0);
  const [extractionError, setExtractionError] = useState<string | null>(null);
  const [rows, setRows] = useState<DraftRow[]>([]);
  const importAttempt=useRef<{text:string;command:string}|null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Reset on open
  useEffect(() => {
    if (visible) {
      setStep(waiting?.length ? 'review' : 'paste');
      setText('');
      setLoading(false);
      setExtractionError(null);
      setAmbiguous(0);
      setRows((waiting ?? []).map((r) => draftRow(r, zone)));
    }
    // Only as it opens: a decided row must keep saying so when the list behind is read again.
  }, [visible]);

  function handleCancel() {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setLoading(false);
  }

  async function handleImport() {
    if (!text.trim()) return;
    const controller = new AbortController();
    abortControllerRef.current = controller;
    setLoading(true);
    setExtractionError(null);
    let result: Awaited<ReturnType<typeof importReservations>>;
    try {
      const pasted=text.trim();
      if(importAttempt.current?.text!==pasted) importAttempt.current={text:pasted,command:uuid.v4()};
      result=await importReservations(tripId,pasted,controller.signal,importAttempt.current.command);
    } catch {
      // AbortError — user cancelled; text is preserved, just stop loading
      abortControllerRef.current = null;
      setLoading(false);
      return;
    }
    abortControllerRef.current = null;
    setLoading(false);
    if (!result) {
      setExtractionError('Could not reach the server. Check your connection and try again.');
      return;
    }
    if (result.error) {
      setExtractionError(errorCopy(result.error, 'This text could not be read. Please try again.'));
      return;
    }
    if (!result.reservations || result.reservations.length === 0) {
      setExtractionError('No reservations were found in the text you pasted. Try including the full confirmation email or booking details.');
      return;
    }
    setAmbiguous(result.ambiguousReferences??0);
    setRows(result.reservations.map((r) => draftRow(r, zone)));
    setStep('review');
  }

  function handleRowChange(id: string, patch: Partial<Pick<DraftRow, 'type' | 'title' | 'startsAt' | 'endsAt'>>) {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  }

  async function handleConfirm(id: string, addToPlan: boolean) {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, confirming: true, error: null } : r)));
    const row=rows.find(r=>r.id===id);
    if(!row)return;
    const times=reviewedTimes(row.source,row,bookingZone(row.source,zone));
    if(!times.ok || !row.title.trim()){
      const error=times.ok?'Check the title.':times.error;
      setRows(old=>old.map(r=>r.id===id?{...r,confirming:false,error}:r));return;
    }
    const ok = row.version==null ? await confirmReservation(tripId,id,addToPlan) : await confirmReservation(tripId,id,addToPlan,{version:row.version,title:row.title,type:row.type,startsAt:times.startsAt,endsAt:times.endsAt,...(times.written ? {written:times.written} : {}),...(times.exact ? {exact:times.exact} : {})});
    if (ok === true) {
      setRows((prev) => prev.map((r) => (r.id === id ? { ...r, confirming: false, confirmed: true } : r)));
      onImported();
    } else {
      setRows((prev) => prev.map((r) => (r.id === id ? { ...r, confirming: false, error: ok || 'Failed to confirm — try again' } : r)));
    }
  }

  async function handleDismiss(id: string) {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, dismissed: true, error: null } : r)));
    const ok = await dismissReservation(tripId, id);
    if (ok !== true) {
      // Undo optimistic dismiss and surface the error
      setRows((prev) => prev.map((r) => (r.id === id ? { ...r, dismissed: false, error: ok || 'Failed to dismiss — try again' } : r)));
    } else {
      onImported();
    }
  }

  const open = rows.filter((r) => !r.dismissed && !r.confirmed); // what was corrected in the others is saved or no longer wanted
  const reviewed = (r: DraftRow) => [r.type, r.title, r.startsAt, r.endsAt];
  const allDone = rows.length > 0 && rows.every((r) => r.dismissed || r.confirmed);

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onDismiss}>
      <DraftChoices now={open.map(reviewed)} saved={open.map((r) => reviewed(draftRow(r.source, zone)))} />
      <KeyboardSafeScrollView style={sh.overlay /* the keyboard rose over this bottom sheet and hid "Extract reservations"; a multiline box has no return key to dismiss it. The sheet keeps its own paste ScrollView, so this is the bare wrapper. */}>
        <View style={sh.sheet}>
          {/* Header */}
          <View style={sh.header}>
            <Text style={sh.title}>
              {step === 'paste' ? 'Paste a confirmation' : waiting ? 'Bookings to confirm' : 'Review extracted reservations'}
            </Text>
            <DraftDismiss accessibilityRole="button" accessibilityLabel="Close reservation import" onPress={onDismiss} hitSlop={12}>
              <X size={20} color={color.ink} />
            </DraftDismiss>
          </View>

          {/* Both bodies are content-sized (the review list shrinking only past the sheet's 85% cap). `flex: 1` (basis 0)
              inside this content-sized sheet laid out to 0pt on iOS: "Paste a confirmation" opened as a bare title with
              no text box and no Extract button, and the review step showed no reservations to confirm. */}
          {step === 'paste' ? (
            <FormScrollView style={sh.pasteBody} keyboardShouldPersistTaps="handled">
              <Text style={sh.hint}>
                Paste a confirmation email, booking summary, or text message below. We'll extract the reservation details for you to review.
              </Text>
              <DraftInput
                style={sh.textArea}
                value={text}
                onChangeText={setText}
                multiline
                placeholder="Paste confirmation text here…" accessibilityLabel="Confirmation text"
                placeholderTextColor={color.mute}
                textAlignVertical="top"
                testID="confirmation-text-input"
              />
              {extractionError ? (
                <View style={sh.errorBox}>
                  <AlertTriangle size={14} color={color.warn} />
                  <Text style={sh.errorText}>{extractionError}</Text>
                </View>
              ) : null}
              {loading ? (
                <View style={sh.extractingRow}>
                  <View style={[sh.submitBtn, sh.extractingBtn]}>
                    <ActivityIndicator size="small" color={color.onInk} />
                    <Text style={sh.submitText}>Extracting…</Text>
                  </View>
                  <Pressable
                    accessibilityRole="button" style={sh.cancelBtn}
                    onPress={handleCancel}
                    testID="cancel-extract-button"
                  >
                    <X size={14} color={color.mute} />
                    <Text style={sh.cancelBtnText}>Cancel</Text>
                  </Pressable>
                </View>
              ) : (
                <Pressable
                  accessibilityRole="button" style={[sh.submitBtn, !text.trim() && { opacity: 0.5 }]}
                  onPress={handleImport}
                  disabled={!text.trim()}
                  testID="extract-button"
                >
                  <ClipboardPaste size={16} color={color.onInk} />
                  <Text style={sh.submitText}>Extract reservations</Text>
                </Pressable>
              )}
            </FormScrollView>
          ) : (
            <ScrollView keyboardShouldPersistTaps="handled" style={sh.reviewList} contentContainerStyle={{ paddingBottom: space.xl }}>
              {ambiguous>0 && <Text style={sh.errorText}>{ambiguous} entries share a booking reference. Check each occurrence before confirming.</Text>}
              {allDone ? (
                <View style={sh.allDoneBox}>
                  <Check size={22} color={color.success} />
                  <Text style={sh.allDoneText}>All done! Your reservations have been processed.</Text>
                  <DraftDismiss accessibilityRole="button" style={[sh.submitBtn, { alignSelf: 'stretch' }]} onPress={onDismiss}>
                    <Text style={sh.submitText}>Close</Text>
                  </DraftDismiss>
                </View>
              ) : (
                rows.map((row) => (
                  <ReviewRow
                    key={row.id}
                    row={row}
                    zone={zone}
                    onConfirm={handleConfirm}
                    onDismiss={handleDismiss}
                    onChange={handleRowChange}
                  />
                ))
              )}
            </ScrollView>
          )}
        </View>
      </KeyboardSafeScrollView>
    </Modal>
  );
}

/** Bookings of others that the server left out. */
const NOT_SHOWN = {
  more: 'There are more reservations on this trip that are not shown to you.',
  unchecked: 'We could not check whether others have reservations on this trip. Open this page again in a moment.',
} as const;

// ── Main section ──────────────────────────────────────────────────────────────

export function TripReservationsSection({ tripId, zone, isOwner = false }: { tripId: string; zone?: string | null; isOwner?: boolean }) {
  const [reservations, setReservations] = useState<TripBookings | null>(null);
  const [loading, setLoading] = useState(false);
  const [sheet, setSheet] = useState<'paste' | 'review' | null>(null);
  const once = useOneAtATime();
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    const result = await listReservations(tripId);
    if (!mountedRef.current) return;
    // Treat null result as feature-flag-off (hidden)
    setReservations(result);
    setLoading(false);
  }, [tripId]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const askRemove = (r: TripReservation) => Alert.alert(
    'Take this booking off the trip?',
    `“${r.title}” and its entry in the plan are removed here. It stays booked where you booked it.`,
    [{ text: 'Keep it', style: 'cancel' }, { text: 'Remove', style: 'destructive', onPress: () => void once(async () => {
      const done = await removeReservation(tripId, r);
      if (done !== true) notDone('remove this booking', done || undefined);
      await load(); // also after a refusal: it may have changed or be gone already
    }) }],
  );

  // null means feature is off — render nothing
  if (reservations === null && !loading) return null;

  const pending = (reservations ?? []).filter((r) => r.status === 'pending_confirm');
  const confirmed = (reservations ?? []).filter((r) => r.status === 'confirmed');
  const hasAny = pending.length > 0 || confirmed.length > 0;
  const notShown = reservations?.notShown;

  return (
    <View style={s.wrap}>
      {/* Section header */}
      <View style={s.head}>
        <Text style={s.headTitle}>Reservations</Text>
        <Pressable
          accessibilityRole="button" style={s.pasteBtn}
          onPress={() => setSheet('paste')}
          testID="paste-confirmation-btn"
        >
          <ClipboardPaste size={14} color={color.signal} />
          <Text style={s.pasteBtnText}>Paste a confirmation</Text>
        </Pressable>
      </View>

      <ReservationLinks trip={tripId} zone={zone}/>
      {loading && !hasAny ? (
        <View style={s.loadingRow}>
          <ActivityIndicator size="small" color={color.signal} />
        </View>
      ) : !hasAny ? (
        <View style={s.empty}>
          <Text style={s.emptyText}>{notShown ? NOT_SHOWN[notShown] : 'No reservations yet. Paste a confirmation to get started.'}</Text>
        </View>
      ) : (
        <>
          {pending.length > 0 && (
            <View>
              <Text style={s.groupLabel}>Awaiting confirmation</Text>
              {pending.map((r) => <ReservationCard key={r.id} item={r} zone={zone} />)}
              <Pressable style={s.reviewBtn} onPress={() => setSheet('review')} accessibilityRole="button" testID="review-waiting-btn">
                <Check size={14} color={color.onInk} />
                <Text style={s.confirmText}>{pending.length === 1 ? 'Check and confirm it' : `Check and confirm these ${pending.length}`}</Text>
              </Pressable>
            </View>
          )}
          {confirmed.length > 0 && (
            <View>
              <Text style={s.groupLabel}>Confirmed</Text>
              {confirmed.map((r) => <View key={r.id}><ReservationCard item={r} zone={zone} onRemove={isOwner || r.canReviewCalendar ? () => askRemove(r) : undefined}/>
                {r.canReviewCalendar && r.version != null && <ReservationLinks trip={tripId} reservation={{id:r.id,version:r.version}}/>}
                {r.canReviewCalendar && <ReservationCalendar key={r.id+'/'+r.version} trip={tripId} reservation={r}/>}
              </View>)}
            </View>
          )}
        </>
      )}

      {hasAny && notShown ? <Text style={[s.emptyText, { marginTop: space.sm }]}>{NOT_SHOWN[notShown]}</Text> : null}

      <ImportSheet
        tripId={tripId}
        zone={zone}
        visible={sheet !== null}
        waiting={sheet === 'review' ? pending : undefined}
        onDismiss={() => setSheet(null)}
        onImported={load}
      />
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  wrap: { marginTop: space.xl },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.lg,
    marginBottom: space.md,
  },
  headTitle: { ...t.title, color: color.ink, fontSize: 20, flex: 1 },
  pasteBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.signal,
  },
  pasteBtnText: { ...t.small, color: color.signal, fontWeight: '700' },

  loadingRow: { alignItems: 'center', paddingVertical: space.xl },

  empty: {
    marginHorizontal: space.lg,
    padding: space.lg,
    borderRadius: radius.md,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: color.haze,
    alignItems: 'center',
  },
  emptyText: { ...t.small, color: color.mute, textAlign: 'center' },

  groupLabel: {
    ...t.stamp,
    color: color.mute,
    paddingHorizontal: space.lg,
    marginBottom: space.sm,
    letterSpacing: 1,
    textTransform: 'uppercase',
  },

  removeBtn: { alignSelf: 'flex-end', minHeight: 32, justifyContent: 'center' },
  reviewBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 44,
    marginHorizontal: space.lg, marginBottom: space.md, borderRadius: radius.pill, backgroundColor: color.ink,
  },

  card: {
    marginHorizontal: space.lg,
    marginBottom: space.sm,
    padding: space.md,
    backgroundColor: color.paperRaised,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
  },
  cardRow: { flexDirection: 'row', gap: space.sm },
  cardIcon: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: color.paper,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  cardTitle: { ...t.bodyStrong, color: color.ink },
  cardTime: { ...t.small, color: color.mute, marginTop: 2 },
  timesNote: { ...t.small, color: color.mute, marginBottom: space.sm },
  cardLocation: { ...t.stamp, color: color.mute, marginTop: 2 },

  deadlineChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: space.sm,
    paddingHorizontal: space.sm,
    paddingVertical: 3,
    backgroundColor: '#FEF3C7',
    borderRadius: radius.pill,
    alignSelf: 'flex-start',
  },
  deadlineText: { ...t.stamp, color: color.warn, fontSize: 11 },

  // Review row
  reviewRow: {
    marginHorizontal: space.lg,
    marginBottom: space.md,
    padding: space.md,
    backgroundColor: color.paperRaised,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
  },
  reviewInput: {
    borderWidth: 1,
    borderColor: color.haze,
    borderRadius: radius.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    ...t.body, lineHeight: undefined, minHeight: 44,
    color: color.ink,
    marginBottom: space.sm,
  },
  timeRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: space.sm },
  timeLabel: { ...t.small, color: color.mute, width: 44 },
  typeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: space.sm,
    paddingVertical: 4,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.haze,
    backgroundColor: color.paper,
  },
  typeChipActive: {
    borderColor: color.deep,
    backgroundColor: color.deep,
  },
  typeChipText: { ...t.stamp, color: color.mute, fontSize: 11 },
  typeChipTextActive: { color: color.onInk },

  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: space.md,
  },
  toggleLabel: { ...t.small, color: color.ink, fontWeight: '600' },

  reviewActions: { flexDirection: 'row', gap: space.sm },
  rowErrorBox: { flexDirection: 'row', alignItems: 'center', gap: space.xs, marginTop: space.xs },
  rowErrorText: { ...t.small, color: color.warn, flex: 1 },
  dismissBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: space.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
  },
  dismissText: { ...t.small, color: color.mute, fontWeight: '600' },
  confirmBtn: {
    flex: 2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: space.sm,
    borderRadius: radius.md,
    backgroundColor: color.signal,
  },
  confirmText: { ...t.small, color: color.onInk, fontWeight: '700' },

  reviewRowDone: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginHorizontal: space.lg,
    marginBottom: space.sm,
    padding: space.md,
    backgroundColor: '#F0FDF4',
    borderRadius: radius.md,
  },
  reviewRowDoneText: { ...t.small },
});

const sh = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(17,17,15,0.4)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: color.paper,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    maxHeight: '85%',
    paddingHorizontal: space.lg,
    paddingBottom: space.xxxl,
    paddingTop: space.lg,
  },
  reviewList: { flexGrow: 0, flexShrink: 1 }, pasteBody: { flexGrow: 0, flexShrink: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: space.md,
  },
  title: { ...t.heading, color: color.ink },
  hint: { ...t.small, color: color.mute, marginBottom: space.md, lineHeight: 20 },
  textArea: {
    borderWidth: 1,
    borderColor: color.haze,
    borderRadius: radius.md,
    padding: space.md,
    minHeight: 160,
    ...t.body,
    color: color.ink,
    marginBottom: space.md,
    backgroundColor: color.paperRaised,
  },
  errorBox: {
    flexDirection: 'row',
    gap: 6,
    alignItems: 'flex-start',
    backgroundColor: '#FEF3C7',
    borderRadius: radius.sm,
    padding: space.md,
    marginBottom: space.md,
  },
  errorText: { ...t.small, color: color.warn, flex: 1, lineHeight: 18 },
  submitBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: color.signal,
    borderRadius: radius.md,
    paddingVertical: space.md,
  },
  submitText: { ...t.bodyStrong, color: color.onInk },
  extractingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
  },
  extractingBtn: {
    flex: 1,
  },
  cancelBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: space.md,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
  },
  cancelBtnText: { ...t.body, color: color.mute },
  allDoneBox: {
    alignItems: 'center',
    gap: space.md,
    paddingVertical: space.xl,
  },
  allDoneText: { ...t.bodyStrong, color: color.ink, textAlign: 'center' },
});
