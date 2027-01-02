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
  Alert,
  Pressable,
    StyleSheet,
  Text,
  View,
} from 'react-native';
import { Modal, DraftChoices } from '../ui/Modal.tsx'; import { FormScrollView } from '../ui/FormScrollView.tsx';
import { useFocusEffect } from 'expo-router';
import {
  Plane,
  BedDouble,
  CalendarCheck,
  Car,
  Tag,
  ClipboardPaste,
  Check,
  Clock,
  type LucideIcon,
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
import { brand, corner, voice } from '../../theme/brand.ts'; import { CardWaiting } from '../../features/trips/shared/tripLook.tsx';
import { Choice, Outcome, PlanButton } from '../../features/trips/planning/planKit.tsx'; import { FieldInput } from '../ui/formKit.tsx'; import { SettingsSwitch } from '../settings/SettingsUI.tsx';
import { SheetButton, SheetEnd, SheetHandle, SheetHeader, sheetLook } from '../ui/SheetParts.tsx'; import { TicketShape, TicketTear } from '../ui/Ticket.tsx';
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

/** The icon of a kind of booking, its name, and what its two times are called. */
const KINDS: Record<ReservationType, { icon: LucideIcon; name: string; starts: string; ends: string }> = {
  flight: { icon: Plane, name: 'Flight', starts: 'Departs', ends: 'Arrives' },
  stay: { icon: BedDouble, name: 'Stay', starts: 'From', ends: 'Until' },
  activity: { icon: CalendarCheck, name: 'Activity', starts: 'Starts', ends: 'Ends' },
  transport: { icon: Car, name: 'Transport', starts: 'Departs', ends: 'Arrives' },
  other: { icon: Tag, name: 'Booking', starts: 'Starts', ends: 'Ends' },
};

// ── Reservation card ──────────────────────────────────────────────────────────

/** A booking as the ticket it is. `children` is what else can be done with it, under the stub. */
function ReservationCard({ item, zone: tripZone, onRemove, children }: { item: TripReservation; zone?: string | null; onRemove?: () => void; children?: React.ReactNode }) {
  'use no memo'; const zone = bookingZone(item, tripZone);
  const soon = showsDeadline(item, zone, Date.now());
  const note = bookingZoneNote(item, zone);
  const waits = item.status === 'pending_confirm';
  const kind = KINDS[item.type as ReservationType] ?? KINDS.other, Icon = kind.icon;
  const both = !!item.startsAt && !!item.endsAt, ground = waits ? brand.tint : brand.soft;
  const foot = !!item.confirmationRef || !!onRemove || !!children;
  return (
    <View style={[s.ticket, { backgroundColor: ground }]}>
      <View style={s.body}>
        <View style={s.top}>
          <View style={s.mark} aria-hidden>
            <View style={StyleSheet.absoluteFill}><TicketShape width={56} height={40} fill={waits ? brand.orange : brand.ink} tilted /></View>
            <View><Icon size={21} strokeWidth={2.2} color={waits ? brand.ink : brand.paper} /></View>
          </View>
          <Text style={s.kind}>{kind.name}</Text>
          <View style={s.state}>
            {waits ? <Clock size={16} strokeWidth={2.4} color={brand.ink} /> : <Check size={16} strokeWidth={2.8} color={brand.ink} />}
            <Text style={s.stateText}>{waits ? 'Awaiting confirmation' : 'Confirmed'}</Text>
          </View>
        </View>
        <Text style={s.name}>{item.title}</Text>
        {item.locationName ? <Text style={s.place}>{item.locationName}</Text> : null}
        {(item.startsAt || item.endsAt) ? (
          <View style={s.times}>
            {item.startsAt ? (
              <View style={s.time}>
                <Text style={s.timeName}>{kind.starts}</Text>
                <Text style={s.timeText}>{bookingTimeText(item, 'startsAt', zone)}{note && !both ? ` · ${note}` : ''}</Text>
              </View>
            ) : null}
            {item.endsAt ? (
              <View style={s.time}>
                <Text style={s.timeName}>{kind.ends}</Text>
                <Text style={s.timeText}>{bookingTimeText(item, 'endsAt', zone)}{note && !both ? ` · ${note}` : ''}</Text>
              </View>
            ) : null}
          </View>
        ) : null}
        {note && both ? <Text style={s.place}>{note}</Text> : null}
        {soon ? (
          <View style={s.deadline}>
            <Clock size={18} strokeWidth={2.4} color={brand.ink} />
            <Text style={s.deadlineText}>Cancel by {bookingTimeText(item, 'cancellationDeadlineAt', zone)}</Text>
          </View>
        ) : null}
      </View>
      {foot ? (
        <>
          <TicketTear ground={brand.paper} line="#A9AAB3" />
          <View style={s.stub}>
            <View style={s.stubRow}>
              {item.confirmationRef ? (
                <View style={s.code} testID="booking-code">
                  <Text style={s.timeName}>Confirmation</Text>
                  <Text style={s.codeText} selectable>{item.confirmationRef}</Text>
                  <Text style={s.codeNote}>Only you see this</Text>
                </View>
              ) : null}
              {onRemove ? (
                <Pressable style={({ pressed }) => [s.remove, pressed && s.pressed]} onPress={onRemove} accessibilityRole="button" accessibilityLabel={`Remove ${item.title} from the trip`}>
                  <Text style={s.removeText}>Remove</Text>
                </Pressable>
              ) : null}
            </View>
            {children}
          </View>
        </>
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
      <View style={s.reviewDone}><Outcome kept>Added</Outcome></View>
    );
  }

  return (
    <View style={s.reviewRow}>
      {/* Type picker */}
      <View style={s.kinds}>
        {RESERVATION_TYPES.map((tp) => (
          <Choice key={tp} label={tp.charAt(0).toUpperCase() + tp.slice(1)} on={row.type === tp} onPress={() => onChange(row.id, { type: tp })} />
        ))}
      </View>

      {/* Title */}
      <FieldInput draft
        style={s.titleField}
        value={row.title}
        onChangeText={(v) => onChange(row.id, { title: v })}
        placeholder="Title" accessibilityLabel="Title" maxLength={300}
        placeholderTextColor={brand.secondary}
      />

      {/* Times, one under the other: beside each other the hour was cut off */}
      <View style={s.timeRow}>
        <Text style={s.fieldName}>Starts</Text>
        <FieldInput draft
          accessibilityLabel="Starts"
          style={s.timeField}
          value={row.startsAt}
          onChangeText={(v) => onChange(row.id, { startsAt: v })}
          placeholder="Start (e.g. 2026-08-01 10:00)"
          placeholderTextColor={brand.secondary}
        />
      </View>
      <View style={s.timeRow}>
        <Text style={s.fieldName}>Ends</Text>
        <FieldInput draft
          accessibilityLabel="Ends"
          style={s.timeField}
          value={row.endsAt}
          onChangeText={(v) => onChange(row.id, { endsAt: v })}
          placeholder="End"
          placeholderTextColor={brand.secondary}
        />
      </View>

      <Text style={s.timesNote}>{bookingDraftNote(row.source, bookingZone(row.source, zone), row.startsAt, row)}</Text>

      {/* Add to plan toggle */}
      <View style={s.toggleRow}>
        <Text style={s.toggleLabel}>Add to plan</Text>
        <SettingsSwitch accessibilityLabel="Add to plan" value={addToPlan} onValueChange={setAddToPlan} />
      </View>

      {/* Actions */}
      <View style={s.reviewActions}>
        <PlanButton label="Confirm" icon={Check} tone="ink" busy={row.confirming} disabled={row.confirming} accessibilityLabel="Confirm" onPress={() => onConfirm(row.id, addToPlan)} style={s.confirm} />
        <PlanButton label="Dismiss" disabled={row.confirming} onPress={() => onDismiss(row.id)} style={s.dismiss} />
      </View>
      {row.error ? <Outcome alert>{row.error}</Outcome> : null}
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
      setRows((prev) => prev.map((r) => (r.id === id ? { ...r, confirming: false, error: ok || 'Failed to confirm. Try again.' } : r)));
    }
  }

  async function handleDismiss(id: string) {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, dismissed: true, error: null } : r)));
    const ok = await dismissReservation(tripId, id);
    if (ok !== true) {
      // Undo optimistic dismiss and surface the error
      setRows((prev) => prev.map((r) => (r.id === id ? { ...r, dismissed: false, error: ok || 'Failed to dismiss. Try again.' } : r)));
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
      <KeyboardSafeScrollView style={sheetLook.scrimAround /* the keyboard rose over this bottom sheet and hid "Extract reservations"; a multiline box has no return key to dismiss it. The sheet keeps its own paste ScrollView, so this is the bare wrapper. */}>
        <View style={[sheetLook.page, sh.sheet]}>
          <SheetHandle />
          <SheetHeader
            title={step === 'paste' ? 'Paste a confirmation' : waiting ? 'Bookings to confirm' : 'Review extracted reservations'}
            closeLabel="Close reservation import" onClose={onDismiss}
          />

          {/* Both bodies are content-sized (the review list shrinking only past the sheet's 85% cap). `flex: 1` (basis 0)
              inside this content-sized sheet laid out to 0pt on iOS: "Paste a confirmation" opened as a bare title with
              no text box and no Extract button, and the review step showed no reservations to confirm. */}
          {step === 'paste' ? (
            <FormScrollView style={sh.pasteBody} contentContainerStyle={sh.pad} keyboardShouldPersistTaps="handled">
              <Text style={sh.hint}>
                Paste a confirmation email, booking summary, or text message below. We'll extract the reservation details for you to review.
              </Text>
              <FieldInput draft
                style={sh.textArea}
                value={text}
                onChangeText={setText}
                multiline
                placeholder="Paste confirmation text here…" accessibilityLabel="Confirmation text"
                placeholderTextColor={brand.secondary}
                textAlignVertical="top"
                testID="confirmation-text-input"
              />
              {extractionError ? <Outcome alert>{extractionError}</Outcome> : null}
              {loading ? (
                <View style={sh.extracting}>
                  <View style={sh.working}>
                    <CardWaiting label="Extracting" style={sh.waiting} />
                    <Text style={sh.workingText}>Extracting…</Text>
                  </View>
                  <SheetButton label="Cancel" tone="quiet" onPress={handleCancel} testID="cancel-extract-button" />
                </View>
              ) : (
                <SheetButton icon={ClipboardPaste} label="Extract reservations" disabled={!text.trim()} onPress={handleImport} testID="extract-button" style={sh.submit} />
              )}
            </FormScrollView>
          ) : (
            <FormScrollView keyboardShouldPersistTaps="handled" style={sh.reviewList} contentContainerStyle={sh.pad}>
              {ambiguous>0 && <Outcome>{ambiguous} entries share a booking reference. Check each occurrence before confirming.</Outcome>}
              {allDone ? (
                <View style={sh.allDone}>
                  <View style={s.mark} aria-hidden>
                    <View style={StyleSheet.absoluteFill}><TicketShape width={56} height={40} tilted /></View>
                    <View><Check size={22} strokeWidth={2.8} color={brand.ink} /></View>
                  </View>
                  <Text style={sh.allDoneText}>All done! Your reservations have been processed.</Text>
                  <SheetButton label="Close" onPress={onDismiss} />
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
            </FormScrollView>
          )}
          <SheetEnd />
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
      <Text accessibilityRole="header" style={s.headTitle}>Reservations</Text>

      {loading && !hasAny ? (
        <CardWaiting style={s.waiting} />
      ) : !hasAny ? (
        <View style={s.empty}>
          {notShown ? null : <Text style={s.emptyTitle}>No reservations yet</Text>}
          <Text style={s.emptyText}>{notShown ? NOT_SHOWN[notShown] : 'Paste a confirmation to get started.'}</Text>
        </View>
      ) : (
        <>
          {pending.map((r) => <ReservationCard key={r.id} item={r} zone={zone} />)}
          {pending.length > 0 && (
            <PlanButton
              wide tone="ink" icon={Check} testID="review-waiting-btn" onPress={() => setSheet('review')}
              label={pending.length === 1 ? 'Check and confirm it' : `Check and confirm these ${pending.length}`}
            />
          )}
          {confirmed.map((r) => (
            <ReservationCard key={r.id} item={r} zone={zone} onRemove={isOwner || r.canReviewCalendar ? () => askRemove(r) : undefined}>
              {r.canReviewCalendar ? (
                <>
                  {r.version != null && <ReservationLinks trip={tripId} reservation={{id:r.id,version:r.version}}/>}
                  <ReservationCalendar key={r.id+'/'+r.version} trip={tripId} reservation={r}/>
                </>
              ) : null}
            </ReservationCard>
          ))}
        </>
      )}

      {hasAny && notShown ? <Text style={s.emptyText}>{NOT_SHOWN[notShown]}</Text> : null}
      <PlanButton
        wide tone={hasAny ? 'soft' : 'ink'} icon={ClipboardPaste} label="Paste a confirmation"
        onPress={() => setSheet('paste')} testID="paste-confirmation-btn"
      />
      <ReservationLinks trip={tripId} zone={zone}/>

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
  wrap: { marginTop: 32, marginHorizontal: 20, gap: 12 },
  headTitle: { ...voice.section, color: brand.ink, marginBottom: 2 },
  waiting: { marginHorizontal: 0, marginTop: 0 },
  pressed: { opacity: 0.7 },

  empty: { borderRadius: corner.tile, padding: 20, gap: 4, backgroundColor: brand.soft },
  emptyTitle: { ...voice.card, color: brand.ink },
  emptyText: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.secondary },

  ticket: { borderRadius: corner.tile, overflow: 'hidden' },
  body: { paddingHorizontal: 20, paddingTop: 18, paddingBottom: 12 },
  top: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, marginBottom: 14 },
  mark: { width: 56, height: 40, alignItems: 'center', justifyContent: 'center' },
  kind: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink, flexGrow: 1 },
  state: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  stateText: { fontSize: 14.5, lineHeight: 20, fontWeight: '600', letterSpacing: -0.15, color: brand.ink },
  name: { fontSize: 24, lineHeight: 27, fontWeight: '800', letterSpacing: -0.9, color: brand.ink },
  place: { fontSize: 15.5, lineHeight: 21, letterSpacing: -0.2, color: brand.secondary, marginTop: 5 },
  times: { gap: 5, marginTop: 14 },
  time: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 12 },
  timeName: { fontSize: 15, lineHeight: 23, fontWeight: '600', letterSpacing: -0.2, color: brand.secondary, minWidth: 62 },
  timeText: { fontSize: 19, lineHeight: 24, fontWeight: '800', letterSpacing: -0.55, color: brand.ink, fontVariant: ['tabular-nums'], flexShrink: 1 },
  deadline: {
    flexDirection: 'row', alignItems: 'center', gap: 9, alignSelf: 'flex-start', marginTop: 16,
    paddingHorizontal: 14, paddingVertical: 9, borderRadius: 20, backgroundColor: brand.tint,
  },
  deadlineText: { fontSize: 15.5, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink, flexShrink: 1 },
  stub: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 14 },
  stubRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', justifyContent: 'space-between', gap: 12 },
  code: { flexShrink: 1 },
  codeText: { fontSize: 30, lineHeight: 34, fontWeight: '900', letterSpacing: -0.6, color: brand.ink, marginTop: 1 },
  codeNote: { fontSize: 14, lineHeight: 19, letterSpacing: -0.1, color: brand.secondary },
  remove: { minHeight: 44, justifyContent: 'center', marginLeft: 'auto', paddingLeft: 12 },
  removeText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink, textDecorationLine: 'underline' },

  // Review row
  reviewRow: { marginBottom: 12, padding: 18, borderRadius: corner.tile, backgroundColor: brand.soft },
  reviewDone: { marginBottom: 12, paddingHorizontal: 18, paddingBottom: 14, borderRadius: corner.tile, backgroundColor: brand.soft },
  kinds: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 16 },
  titleField: { fontSize: 18, fontWeight: '700', marginBottom: 12, backgroundColor: brand.paper },
  timeRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 10 },
  fieldName: { fontSize: 15.5, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink, minWidth: 50 },
  timeField: { flex: 1, backgroundColor: brand.paper },
  timesNote: { fontSize: 14.5, lineHeight: 20, letterSpacing: -0.1, color: brand.secondary, marginBottom: 8 },
  toggleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 52, marginBottom: 8 },
  toggleLabel: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink, flexShrink: 1 },
  reviewActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  confirm: { flexGrow: 2 },
  dismiss: { flexGrow: 1 },
});

const sh = StyleSheet.create({
  sheet: { maxHeight: '88%' },
  reviewList: { flexGrow: 0, flexShrink: 1 }, pasteBody: { flexGrow: 0, flexShrink: 1 },
  pad: { paddingHorizontal: 20, paddingBottom: 8 },
  hint: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.secondary, marginBottom: 16 },
  textArea: { minHeight: 180, lineHeight: 22 },
  submit: { marginTop: 16 },
  extracting: { marginTop: 16, gap: 10 },
  working: { gap: 8 },
  waiting: { marginHorizontal: 0, marginTop: 0 },
  workingText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  allDone: { gap: 14, paddingVertical: 8 },
  allDoneText: { ...voice.card, color: brand.ink },
});
