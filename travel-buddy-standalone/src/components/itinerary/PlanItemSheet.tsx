import React, { useState, useEffect, useRef } from 'react';
import { closeThenNavigate } from '../../lib/deferredNavigate.ts';
import { notDone } from '../../lib/notDone.ts';
import {
  View, Text, Pressable, Modal, TextInput,
  Alert, StyleSheet,
} from 'react-native';
import {
  MapPin, Clock, Tag, FileText, AlertTriangle, Pencil, Trash2, X, CheckCircle2, ChevronDown, Shield, Gem, Plane,
} from 'lucide-react-native'; import { ChevronRight } from '../icons/directional.tsx';
import type { TripPlanItem, TripPlanItemStatus, TripPlanCategory, TripPlanLockType } from '../../types/models.ts';
import type { PlanEditBuffer, PlanEditDraft } from '../../features/trips/planning/planEditBuffer.ts';
import { updatePlanItem, removePlanItem, type UpdatePlanItemPayload } from '../../features/trips/planning/tripPlan.ts'; import { planChangeWords } from '../../features/trips/planning/planChangeError.ts';
import { DAY_NEEDED, planDateTimeText, planWhen, planWhenNote, planTimeKey, planWhenPatch } from '../../lib/planTime.ts'; import { planHourZone, type TripZones } from '../../lib/bookingTime.ts'; import { isGemPlanSource } from '../../lib/gemPlanSource.ts'; import { mayChangePlanItem, mayEditPlanItem } from '../../lib/privatePlan.ts'; import { followsLayover, isLayoverPlanSource, ownLayoverOf } from '../../lib/layoverPlanSource.ts'; import { useOncePerVisit } from '../../hooks/useOncePerVisit.ts';
import { color, space, radius, type as t } from '../../theme/tokens.ts';
import { DatePickerField } from '../DateTimePickerField';
import { GlobalPlacePicker } from '../selectors/GlobalPlacePicker.tsx';
import { KeyboardSafeScrollView } from '../ui/KeyboardSafeView.tsx'; import { FormScrollView } from '../ui/FormScrollView.tsx';
import { LockTypeSelector, LOCK_LABEL, LOCK_STYLE, STATUS_LABEL } from './LockTypeSelector.tsx'; import { errorCopy } from '../../lib/errorCopy.ts'; import { codeText, tr, type MessageKey } from '../../i18n/index.ts'; import { trx } from '../../i18n/rich.ts'; import { shownName } from '../../lib/location/shownPlace.ts';

// ── Category / status maps ────────────────────────────────────────────────────

const CAT_LABEL: Record<TripPlanCategory, string> = {
  accommodation: tr('itinerary.stay'),
  activity:      tr('itinerary.activity'),
  dining:        tr('itinerary.dining'),
  transport:     tr('itinerary.transport'),
  free_time:     tr('itinerary.freeTime'),
  meeting_point: tr('itinerary.meetup'),
  layover:       tr('layover.layover'),
  other:         tr('itinerary.other'),
};

const CAT_COLOR: Record<TripPlanCategory, { bg: string; fg: string }> = {
  accommodation: { bg: '#E2EDF0', fg: color.deep },
  activity:      { bg: '#E3F1EA', fg: color.success },
  dining:        { bg: '#FCE9E4', fg: color.signal },
  transport:     { bg: '#EFE7FA', fg: '#7A4DBF' },
  free_time:     { bg: '#F5F0E8', fg: '#8B6914' },
  meeting_point: { bg: '#FFF0D0', fg: '#B07000' },
  layover:       { bg: '#E3F2FD', fg: '#1565C0' },
  other:         { bg: color.haze, fg: color.mute },
};

const STATUS_COLOR: Record<TripPlanItemStatus, { bg: string; fg: string }> = {
  confirmed: { bg: '#E3F1EA', fg: color.success },
  tentative: { bg: '#F5F0E8', fg: '#8B6914' },
  done:      { bg: color.haze, fg: color.mute },
  cancelled: { bg: '#FCE9E4', fg: '#B0291A' },
};

const WARN_LABEL: Record<string, string> = {
  time_overlap:       tr('itinerary.warnTimeConflict'),
  duplicate:          tr('itinerary.warnDuplicateSource'),
  outside_trip_dates: tr('itinerary.warnOutsideTripDates'),
};

const STATUS_OPTIONS: TripPlanItemStatus[] = ['tentative', 'confirmed', 'done', 'cancelled']; const NOT_MARKED = { confirmed: 'itinerary.couldNotMarkConfirmed', tentative: 'itinerary.couldNotMarkTentative', done: 'itinerary.couldNotMarkDone', cancelled: 'itinerary.couldNotMarkCancelled' } as const satisfies Record<TripPlanItemStatus, MessageKey>;

// ── Category options ──────────────────────────────────────────────────────────

const CAT_OPTIONS: { value: TripPlanCategory; label: string }[] = [
  { value: 'activity',      label: tr('itinerary.activity') },
  { value: 'dining',        label: tr('itinerary.dining') },
  { value: 'accommodation', label: tr('itinerary.stayAccommodation') },
  { value: 'transport',     label: tr('itinerary.transport') },
  { value: 'meeting_point', label: tr('itinerary.meetupMeetingPoint') },
  { value: 'free_time',     label: tr('itinerary.freeTime') },
  { value: 'other',         label: tr('itinerary.other') },
];

// ── Edit form ─────────────────────────────────────────────────────────────────

function EditForm({
  item: shown, mine, follows, tripId, tripZones, onSaved, onCancel, editBuffer, savingStop, resume, viewer, onReloadRevision,
}: {
  item: TripPlanItem; /** The viewer added it. */ mine: boolean; /** The viewer's own live layover decides the rest: only the notes are theirs to change here. Autopilot never moves a layover. */ follows: boolean; tripZones?: TripZones | null;
  tripId: string;
  editBuffer?: PlanEditBuffer;
  savingStop?: React.MutableRefObject<Pick<PlanEditDraft, 'id' | 'tripId' | 'viewer' | 'updatedAt'> | null>;
  resume?: PlanEditDraft | null;
  onReloadRevision?: () => void;
  viewer: string;
  onSaved: (updated: TripPlanItem) => void;
  onCancel: () => void;
}) {
  const [item] = useState(shown); // as the form was opened with it: the plan can be read again below it
  const [sent] = useState(() => new Set<string>()); // what a save that failed, or was not answered, may still have changed
  const [title, setTitle] = useState(resume?.title ?? item.title);
  const [category, setCategory] = useState<TripPlanCategory>(resume?.category ?? item.category);
  const [catPickerOpen, setCatPickerOpen] = useState(false);
  const [opened] = useState(() => planWhen(item));
  const [dayDate, setDayDate] = useState<Date | null>(resume ? resume.dayDate : opened.day);
  const [startsAt, setStartsAt] = useState<Date | null>(resume ? resume.startsAt : opened.hour);
  const [locationName, setLocationName] = useState(resume?.locationName ?? item.locationName ?? '');
  const [locationPickerOpen, setLocationPickerOpen] = useState(false);
  const [status, setStatus] = useState<TripPlanItemStatus>(resume?.status ?? item.status);
  const [lockType, setLockType] = useState<TripPlanLockType>(resume?.lockType ?? item.lockType ?? 'flexible');
  const [notes, setNotes] = useState(resume?.notes ?? item.notes ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState('');

  const mounted = React.useRef(false);
  React.useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  React.useLayoutEffect(() => {
    if (!savingStop || !submitting || !viewer || !item.updatedAt) return;
    savingStop.current = { id: item.id, tripId, viewer, updatedAt: item.updatedAt };
    return () => { savingStop.current = null; };
  }, [savingStop, submitting, viewer, item.id, item.updatedAt, tripId]);

  React.useLayoutEffect(() => {
    if (!editBuffer) return;
    // A write in progress may have succeeded even if its reply is lost.
    editBuffer.current = submitting || !viewer || !item.updatedAt ? null : {
      id: item.id, tripId, viewer, updatedAt: item.updatedAt, title, category,
      dayDate, startsAt, locationName, status, lockType, notes, time: planTimeKey(item),
    };
  }, [editBuffer, submitting, viewer, item, tripId, title, category,
      dayDate, startsAt, locationName, status, lockType, notes]);

  const selectedCat = CAT_OPTIONS.find((c) => c.value === category) ?? { value: category, label: CAT_LABEL[category] ?? tr('itinerary.other') };
  const when = { day: dayDate, hour: startsAt }, read = planHourZone(when, tripZones), whenNote = planWhenNote(item, opened, when, read);

  const handleSave = async () => {
    if (submitting || onReloadRevision) return;
    if (!follows && !title.trim()) { setErr(tr('itinerary.titleIsRequired')); return; }
    if (!follows && startsAt && !dayDate) { setErr(DAY_NEEDED); return; }
    // Only what the person changed, or sent before: anything else may be older than what the server holds, or not theirs to state.
    // "Private plan" and an empty place are shown instead of what is withheld: they are never sent back as a choice.
    const withheld = (field: string) => item.locationWithheld === true && (field === 'title' || field === 'locationName' || (field === 'notes' && !mine));
    const patch: UpdatePlanItemPayload = follows ? {} : planWhenPatch(item, opened, when, read, sent.has('dayDate'));
    const put = <K extends keyof UpdatePlanItemPayload>(field: K, now: UpdatePlanItemPayload[K], was: UpdatePlanItemPayload[K]) => { if (now !== was || (sent.has(field) && !withheld(field))) patch[field] = now; };
    if (!follows) {
      put('title', title.trim(), item.title.trim());
      put('category', category, item.category);
      put('locationName', locationName.trim() || null, item.locationName?.trim() || null);
      put('status', status, item.status);
      put('lockType', lockType, item.lockType ?? 'flexible');
    }
    put('notes', notes.trim() || null, item.notes?.trim() || null);
    if (Object.keys(patch).length === 0) { onCancel(); return; }
    Object.keys(patch).forEach((field) => sent.add(field));
    setErr('');
    setSubmitting(true);
    try {
      const updated = await updatePlanItem(tripId, item.id, patch);
      if (mounted.current) onSaved(updated);
    } catch (e: any) {
      setErr(errorCopy(e, tr('itinerary.couldNotSave')));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <View style={ef.wrap}>
      <View style={ef.row}>
        <Text style={ef.sectionLabel}>{tr('itinerary.editItem')}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('itinerary.cancelItemEditing')} onPress={onCancel} hitSlop={8}>
          <X size={18} color={color.mute} />
        </Pressable>
      </View>

      {!submitting && onReloadRevision && (
        <View>
          <Text accessibilityRole="alert" style={ef.error}>
            {tr('itinerary.thisStopChangedWhileWereEditingCopy')}
          </Text>
          <Pressable accessibilityRole="button" onPress={onReloadRevision}>
            <Text style={ef.sectionLabel}>{tr('itinerary.discardMyEditsReload')}</Text>
          </Pressable>
        </View>
      )}
      {follows ? <Text style={ef.follows}>{tr('itinerary.followsYourLayover')}</Text> : <>
      <Text style={ef.label}>{tr('common.title')}</Text>
      <TextInput accessibilityLabel={tr('common.title')} style={ef.input} value={title} onChangeText={setTitle} placeholderTextColor={color.faint} />

      <Text style={ef.label}>{tr('itinerary.category')}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={tr('itinerary.category2', { label: selectedCat.label })} accessibilityState={{ expanded: catPickerOpen }} style={ef.picker} onPress={() => setCatPickerOpen(!catPickerOpen)}>
        <Text style={ef.pickerText}>{selectedCat.label}</Text>
        <ChevronDown size={15} color={color.mute} />
      </Pressable>
      {catPickerOpen && (
        <View style={ef.catList}>
          {CAT_OPTIONS.map((c) => (
            <Pressable
              key={c.value} accessibilityRole="radio" accessibilityState={{ checked: c.value === category }}
              style={[ef.catOption, c.value === category && ef.catOptionActive]}
              onPress={() => { setCategory(c.value); setCatPickerOpen(false); }}
            >
              <Text style={[ef.catOptionText, c.value === category && ef.catOptionTextActive]}>
                {c.label}
              </Text>
            </Pressable>
          ))}
        </View>
      )}

      <Text style={ef.label}>{tr('itinerary.date2')}</Text>
      <DatePickerField
        value={dayDate}
        onChange={setDayDate}
        onClear={() => { setDayDate(null); setStartsAt(null); }}
        placeholder={tr('itinerary.selectADateOptional')}
      />

      <Text style={ef.label}>{trx('itinerary.time2', { text: <Text style={ef.opt}>{tr('itinerary.optional')}</Text> })}</Text>
      <DatePickerField
        mode="time"
        value={startsAt}
        onChange={setStartsAt}
        onClear={() => setStartsAt(null)}
        placeholder={tr('itinerary.pickATime')}
      />
      {whenNote ? <Text style={ef.opt}>{whenNote}</Text> : null}

      <Text style={ef.label}>{trx('itinerary.location', { text: <Text style={ef.opt}>{tr('itinerary.optional')}</Text> })}</Text>
      <Pressable style={[ef.input, ef.locationRow]} onPress={() => setLocationPickerOpen(true)}>
        <Text style={locationName ? ef.locationText : ef.locationPlaceholder} numberOfLines={1}>
          {locationName || tr('itinerary.eGAyalaMallCebu')}
        </Text>
        <ChevronRight size={14} color={color.mute} />
      </Pressable>
      <GlobalPlacePicker
        visible={locationPickerOpen}
        title={tr('itinerary.itemLocation')}
        placeholder={tr('itinerary.venueAddressOrCity')}
        allowGPS
        usedFor="plan_item_location"
        onSelect={(place) => {
          setLocationName(place.displayName);
          setLocationPickerOpen(false);
        }}
        onClose={() => setLocationPickerOpen(false)}
      />

      <Text style={ef.label}>{tr('itinerary.status')}</Text>
      <View style={ef.statusRow}>
        {STATUS_OPTIONS.map((s) => (
          <Pressable key={s} accessibilityRole="radio" accessibilityState={{ checked: status === s }} style={[ef.statusChip, status === s && ef.statusChipActive]} onPress={() => setStatus(s)}>
            <Text style={[ef.statusChipText, status === s && ef.statusChipTextActive]}>{STATUS_LABEL[s]}</Text>
          </Pressable>
        ))}
      </View>

      <Text style={ef.label}>{tr('itinerary.autopilotHandling')}</Text>
      <LockTypeSelector value={lockType} onChange={setLockType} />
      </>}

      <Text style={ef.label}>{trx('itinerary.notes', { text: <Text style={ef.opt}>{tr('itinerary.optional')}</Text> })}</Text>
      <TextInput
        accessibilityLabel={tr('itinerary.notes2')} style={[ef.input, ef.inputMulti]} value={notes} onChangeText={setNotes}
        placeholder={tr('itinerary.anyExtraDetails')} placeholderTextColor={color.faint}
        multiline numberOfLines={3} textAlignVertical="top"
      />

      {err ? <Text accessibilityRole="alert" style={ef.error}>{err}</Text> : null}

      <Pressable style={[ef.saveBtn, (submitting || !!onReloadRevision) && ef.saveBtnDim]} accessibilityRole="button" accessibilityLabel={tr('itinerary.saveChanges')} accessibilityState={{ disabled: submitting || !!onReloadRevision, busy: submitting }} onPress={() => { void handleSave(); }} disabled={submitting || !!onReloadRevision}>
        <Text style={ef.saveText}>{submitting ? tr('common.saving') : tr('itinerary.saveChanges2')}</Text>
      </Pressable>
    </View>
  );
}

// ── Main sheet ────────────────────────────────────────────────────────────────

export interface PlanItemSheetProps {
  editBuffer?: PlanEditBuffer;
  savingStop?: React.MutableRefObject<Pick<PlanEditDraft, 'id' | 'tripId' | 'viewer' | 'updatedAt'> | null>;
  resume?: PlanEditDraft | null;
  onReloadRevision?: () => void;
  onDiscard?: () => void;
  item: TripPlanItem | null;
  tripId: string;
  currentUserId: string;
  isOwner: boolean;
  /** Whether the current user has trip-level plan edit permission. */
  canEdit?: boolean;
  /** When true, the sheet opens directly in edit mode (e.g. from the "Edit" context menu action). */
  startInEditMode?: boolean;
  /** `removing`: the sheet is closed while this item is being removed, so nothing more is to be offered for it. */
  onClose: (removing?: boolean) => void;
  onUpdated: (updated: TripPlanItem) => void; /** The zones of the trip as its plan was sent, for the hour of an event: the form says in which one it is read. */ tripZones?: TripZones | null;
  /** The item is gone. Whoever shows the sheet closes it here: onClose is not called as well. */
  onRemoved: (id: string) => void;
  /** Called when the user taps "Set up Safe Return" from this plan item detail view. */
  onSetupSafeReturn?: (item: TripPlanItem) => void;
}

export function PlanItemSheet({
  item, tripId, currentUserId, isOwner, canEdit = true, startInEditMode,
  onClose, onUpdated, onRemoved, onSetupSafeReturn, tripZones, editBuffer, savingStop, resume, onDiscard, onReloadRevision,
}: PlanItemSheetProps) {
  const [editing, setEditing] = useState(false);
  const once = useOncePerVisit();
  const removing = useRef<string | null>(null);

  // Enter edit mode automatically when the prop flips (e.g. context menu "Edit" tapped)
  useEffect(() => {
    if (item && startInEditMode) setEditing(true);
    if (!item) setEditing(false);
  }, [item, startInEditMode]);

  if (!item) return null;

  const viewer = { id: currentUserId, isOwner, canEdit }, canAct = mayChangePlanItem(item, viewer), mayEdit = mayEditPlanItem(item, viewer), formOpen = editing && mayEdit;
  const cat = CAT_COLOR[item.category] ?? CAT_COLOR.other;
  const st  = STATUS_COLOR[item.status] ?? STATUS_COLOR.tentative;
  const dateTimeStr = planDateTimeText(item);
  const layover = ownLayoverOf(item, currentUserId), follows = followsLayover(item, currentUserId);

  const close = () => { onDiscard?.(); onClose(removing.current === item.id); };
  const handleRemove = () => {
    Alert.alert(tr('itinerary.removeItem'), tr('itinerary.removeItemFromTripPlan'), [
      { text: tr('common.cancel'), style: 'cancel' },
      {
        text: tr('common.remove'), style: 'destructive', onPress: async () => {
          removing.current = item.id;
          try {
            await removePlanItem(tripId, item.id);
            onDiscard?.();
            onRemoved(item.id);
          } catch (e: any) {
            Alert.alert(tr('common.error'), errorCopy(e, tr('itinerary.couldNotRemoveItem')));
          } finally {
            if (removing.current === item.id) removing.current = null;
          }
        },
      },
    ]);
  };

  return (
    <Modal visible animationType="slide" transparent onRequestClose={close}>
      <KeyboardSafeScrollView style={{ justifyContent: 'flex-end' }}>
        <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={close} />
        <View style={sh.sheet}>
          <View style={sh.handle} />

          {/* Header */}
          <View style={sh.header}>
            <Pressable accessibilityRole="button" accessibilityLabel={tr('itinerary.closePlanItem')} onPress={close} hitSlop={8} style={sh.closeBtn}>
              <X size={20} color={color.mute} />
            </Pressable>
            {canAct && !formOpen && (
              <View style={sh.actionBtns}>
                {mayEdit && <Pressable style={sh.editBtn} onPress={() => setEditing(true)}>
                  <Pencil size={14} color={color.deep} />
                  <Text style={sh.editBtnText}>{tr('common.edit')}</Text>
                </Pressable>}
                {!follows && (
                  <Pressable style={sh.removeBtn} onPress={handleRemove}>
                    <Trash2 size={14} color={color.signal} />
                    <Text style={sh.removeBtnText}>{tr('common.remove')}</Text>
                  </Pressable>
                )}
              </View>
            )}
          </View>

          <FormScrollView
            contentContainerStyle={sh.body}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            {formOpen ? (
              <EditForm
                key={JSON.stringify([item.id, item.updatedAt])}
                onReloadRevision={onReloadRevision}
                savingStop={savingStop}
                editBuffer={editBuffer}
                resume={resume}
                viewer={currentUserId}
                item={item} mine={item.creatorId === currentUserId} follows={follows} tripZones={tripZones}
                tripId={tripId}
                onSaved={(updated) => { onDiscard?.(); setEditing(false); onUpdated(updated); }}
                onCancel={() => { onDiscard?.(); setEditing(false); }}
              />
            ) : (
              <>
                {/* Warnings */}
                {item.warnings.length > 0 && (
                  <View style={sh.warnBox}>
                    {item.warnings.map((w) => (
                      <View key={w} style={sh.warnRow}>
                        <AlertTriangle size={13} color="#B07000" />
                        <Text style={sh.warnText}>{WARN_LABEL[w] ?? codeText(w)}</Text>
                      </View>
                    ))}
                  </View>
                )}

                {/* Title */}
                <Text style={sh.title}>{shownName(item.title)}</Text>

                {/* Badges */}
                <View style={sh.badgeRow}>
                  <View style={[sh.badge, { backgroundColor: cat.bg }]}>
                    <Text style={[sh.badgeText, { color: cat.fg }]}>{CAT_LABEL[item.category] ?? tr('itinerary.other')}</Text>
                  </View>
                  <View style={[sh.badge, { backgroundColor: st.bg }]}>
                    <Text style={[sh.badgeText, { color: st.fg }]}>{STATUS_LABEL[item.status] ?? codeText(item.status)}</Text>
                  </View>
                  {item.lockType && item.lockType !== 'flexible' && (
                    <View style={[sh.badge, { backgroundColor: LOCK_STYLE[item.lockType].bg }]}>
                      <Text style={[sh.badgeText, { color: LOCK_STYLE[item.lockType].fg }]}>
                        {LOCK_LABEL[item.lockType]}
                      </Text>
                    </View>
                  )}
                  {item.sourceType !== 'manual' && item.category !== 'layover' && (
                    <View style={[sh.badge, { backgroundColor: color.haze }]}>
                      <Tag size={10} color={color.mute} />
                      <Text style={[sh.badgeText, { color: color.mute }]}>
                        {item.sourceType === 'meetup' ? tr('itinerary.fromMeetup') : isGemPlanSource(item.sourceType) ? tr('itinerary.fromHiddenGem') : isLayoverPlanSource(item.sourceType) ? tr('itinerary.fromLayover') : tr('itinerary.fromPlace')}
                      </Text>
                    </View>
                  )}
                </View>

                {/* Date / time */}
                {dateTimeStr && (
                  <View style={sh.field}>
                    <Clock size={14} color={color.mute} style={sh.fieldIcon} />
                    <Text style={sh.fieldText}>{dateTimeStr}</Text>
                  </View>
                )}

                {/* Location */}
                {item.locationName && (
                  <View style={sh.field}>
                    <MapPin size={14} color={color.mute} style={sh.fieldIcon} />
                    <Text style={sh.fieldText}>{item.locationName}</Text>
                    {item.locationIsPrivate && (
                      <Text style={sh.privateTag}> {' · '}{tr('common.private')}</Text>
                    )}
                  </View>
                )}

                {/* Notes */}
                {item.notes && (
                  <View style={sh.notesBox}>
                    <View style={sh.field}>
                      <FileText size={14} color={color.mute} style={sh.fieldIcon} />
                      <Text style={sh.notesLabel}>{tr('itinerary.notes2')}</Text>
                    </View>
                    <Text style={sh.notesText}>{item.notes}</Text>
                  </View>
                )}

                {/* Source ID for non-manual items */}
                {item.sourceId && !isGemPlanSource(item.sourceType) && !layover && (
                  <Text style={sh.sourceHint}>{tr('itinerary.sourceId', { sourceId: item.sourceId })}</Text>
                )}
                {follows && <Text style={sh.follows}>{tr('itinerary.followsYourLayover')}</Text>}
                {layover && (
                  <Pressable
                    style={[sh.safeReturnBtn, { minHeight: 44 }]}
                    accessibilityRole="button"
                    onPress={() => once(() => closeThenNavigate(close, `/layover/${encodeURIComponent(layover)}`))}
                  >
                    <Plane size={14} color={color.deep} />
                    <Text style={sh.safeReturnBtnText}>{tr('itinerary.openThisLayover')}</Text>
                  </Pressable>
                )}
                {/* A gem opens with this trip: some show their exact place only on it. */}
                {item.sourceId && isGemPlanSource(item.sourceType) && (
                  <Pressable
                    style={sh.safeReturnBtn}
                    accessibilityRole="button"
                    onPress={() => {
                      // The page opens once the sheet is gone: under a sheet that is still closing it takes no touch.
                      closeThenNavigate(close, `/gems/${encodeURIComponent(item.sourceId!)}?tripId=${encodeURIComponent(tripId)}`);
                    }}
                  >
                    <Gem size={14} color={color.deep} />
                    <Text style={sh.safeReturnBtnText}>{tr('itinerary.openThisHiddenGem')}</Text>
                  </Pressable>
                )}

                {/* Status quick-change */}
                {canAct && !follows && (
                  <View style={sh.statusSection}>
                    <Text style={sh.statusLabel}>{tr('itinerary.status')}</Text>
                    <View style={sh.statusRow}>
                      {STATUS_OPTIONS.filter((s) => s !== item.status).map((s) => {
                        const sc = STATUS_COLOR[s];
                        return (
                          <Pressable
                            key={s}
                            style={[sh.statusChip, { backgroundColor: sc.bg }]}
                            onPress={async () => {
                              try {
                                const updated = await updatePlanItem(tripId, item.id, { status: s });
                                onUpdated(updated);
                              } catch (e) { Alert.alert(tr(NOT_MARKED[s]), planChangeWords(e, tr('common.pleaseTryAgain'))); }
                            }}
                          >
                            <CheckCircle2 size={11} color={sc.fg} />
                            <Text style={[sh.statusChipText, { color: sc.fg }]}>
                              {tr(MARK_AS[s])}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                )}

                {/* Safe Return entry point — visible when a callback is wired */}
                {onSetupSafeReturn && (
                  <Pressable
                    style={sh.safeReturnBtn}
                    onPress={() => { close(); onSetupSafeReturn(item); }}
                  >
                    <Shield size={14} color={color.deep} />
                    <Text style={sh.safeReturnBtnText}>{tr('itinerary.setUpSafeReturnActivity')}</Text>
                  </Pressable>
                )}
              </>
            )}
          </FormScrollView>
        </View>
      </KeyboardSafeScrollView>
    </Modal>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const sh = StyleSheet.create({
  overlay:       { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet:         { backgroundColor: '#fff', borderTopLeftRadius: 20, borderTopRightRadius: 20, maxHeight: '90%' },
  handle:        { width: 36, height: 4, borderRadius: 2, backgroundColor: color.haze, alignSelf: 'center', marginTop: 10, marginBottom: 4 },
  header:        { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: space.sm },
  closeBtn:      { padding: 4 },
  actionBtns:    { flexDirection: 'row', gap: 8, marginStart: 'auto' },
  editBtn:       { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#E9F0FB', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 5 },
  editBtnText:   { ...t.small, color: color.deep, fontWeight: '600' },
  removeBtn:     { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#FDEAEA', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 5 },
  removeBtnText: { ...t.small, color: color.signal, fontWeight: '600' },
  body:          { paddingHorizontal: space.lg, paddingBottom: 40, gap: 12 },
  warnBox:       { backgroundColor: '#FFF8E7', borderRadius: radius.md, padding: 10, gap: 4 },
  warnRow:       { flexDirection: 'row', alignItems: 'center', gap: 6 },
  warnText:      { ...t.small, color: '#8B6914', flex: 1 },
  title:         { ...t.title, fontSize: 20, color: color.ink },
  badgeRow:      { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  badge:         { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3 },
  badgeText:     { ...t.small, fontWeight: '600', fontSize: 11 },
  field:         { flexDirection: 'row', alignItems: 'center', gap: 6 },
  fieldIcon:     {},
  fieldText:     { ...t.body, color: color.ink, flex: 1 },
  privateTag:    { ...t.small, color: color.mute },
  notesBox:      { gap: 4 },
  notesLabel:    { ...t.small, color: color.mute, fontWeight: '600' },
  notesText:     { ...t.body, color: color.ink, lineHeight: 22 },
  sourceHint:    { ...t.small, color: color.faint },
  follows:       { ...t.small, color: color.mute },
  statusSection: { gap: 8, marginTop: 4 },
  statusLabel:   { ...t.small, color: color.mute, fontWeight: '600' },
  statusRow:     { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  statusChip:    { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 5 },
  statusChipText:{ ...t.small, fontWeight: '600', fontSize: 11, flexShrink: 1 },
  safeReturnBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    borderWidth: 1, borderColor: color.deep + '40',
    backgroundColor: '#EAF2F4', borderRadius: radius.md,
    paddingHorizontal: space.md, paddingVertical: 10, marginTop: 4,
  },
  safeReturnBtnText: { ...t.small, color: color.deep, fontWeight: '600', fontSize: 12, flex: 1 },
});

const ef = StyleSheet.create({
  wrap:                 { gap: 10 },
  row:                  { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 },
  sectionLabel:         { ...t.title, fontSize: 16, color: color.ink },
  label:                { ...t.small, color: color.mute, fontWeight: '600', marginTop: 2 },
  opt:                  { fontWeight: '400', color: color.faint },
  follows:              { ...t.small, color: color.mute },
  input:                { backgroundColor: color.haze, borderRadius: radius.md, padding: 10, ...t.body, lineHeight: undefined, minHeight: 44, color: color.ink },
  inputMulti:           { minHeight: 72 },
  picker:               { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: color.haze, borderRadius: radius.md, padding: 10 },
  dateField:            { borderWidth: 0, backgroundColor: color.haze, borderRadius: radius.md, padding: 10 },
  pickerText:           { ...t.body, color: color.ink, flexShrink: 1 },
  catList:              { borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, overflow: 'hidden', marginTop: 2 },
  catOption:            { paddingHorizontal: space.md, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: color.haze },
  catOptionActive:      { backgroundColor: color.deep },
  catOptionText:        { ...t.body, color: color.ink },
  catOptionTextActive:  { color: '#fff', fontWeight: '700' },
  statusRow:            { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  statusChip:           { borderRadius: 8, paddingHorizontal: 10, paddingVertical: 5, backgroundColor: color.haze },
  statusChipActive:     { backgroundColor: color.deep },
  statusChipText:       { ...t.small, color: color.mute, fontWeight: '600' },
  statusChipTextActive: { color: '#fff' },
  error:                { ...t.small, color: color.signal },
  locationRow:          { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  locationText:         { ...t.body, color: color.ink, flex: 1 },
  locationPlaceholder:  { ...t.body, color: color.faint, flex: 1 },
  saveBtn:              { backgroundColor: color.deep, borderRadius: radius.md, padding: 13, alignItems: 'center', marginTop: 4 },
  saveBtnDim:           { opacity: 0.55 },
  saveText:             { ...t.body, color: '#fff', fontWeight: '700' },
});

/** One whole text for each status: in other languages the word for it changes behind "mark as". */
const MARK_AS = {
  confirmed: 'itinerary.markConfirmed', tentative: 'itinerary.markTentative', done: 'itinerary.markDone', cancelled: 'itinerary.markCancelled',
} as const satisfies Record<TripPlanItemStatus, MessageKey>;
