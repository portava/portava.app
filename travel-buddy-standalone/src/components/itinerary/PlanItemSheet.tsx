import React, { useState, useEffect, useRef } from 'react';
import { closeThenNavigate } from '../../lib/deferredNavigate.ts';
import { notDone } from '../../lib/notDone.ts';
import {
  View, Text, Pressable,
  Alert, StyleSheet,
} from 'react-native'; import { Modal, DraftChoices, DraftDismiss, DraftInput } from '../ui/Modal.tsx';
import {
  MapPin, Clock, Tag, FileText, AlertTriangle, Pencil, Trash2, X, CheckCircle2, ChevronDown, Shield, ChevronRight, Gem, Plane,
} from 'lucide-react-native';
import type { TripPlanItem, TripPlanItemStatus, TripPlanCategory, TripPlanLockType } from '../../types/models.ts';
import type { PlanEditBuffer, PlanEditDraft } from '../../features/trips/planning/planEditBuffer.ts';
import { updatePlanItem, removePlanItem, type UpdatePlanItemPayload } from '../../features/trips/planning/tripPlan.ts'; import { planChangeWords } from '../../features/trips/planning/planChangeError.ts';
import { DAY_NEEDED, eventLeftHour, movedEventText, planDateTimeText, planWhen, planWhenNote, planTimeKey, planWhenPatch, wallOf } from '../../lib/planTime.ts'; import { planHourZone, tripZoneAt, whenAt, type TripZones } from '../../lib/bookingTime.ts'; import { isGemPlanSource } from '../../lib/gemPlanSource.ts'; import { mayChangePlanItem, mayEditPlanItem } from '../../lib/privatePlan.ts'; import { followsLayover, isLayoverPlanSource, ownLayoverOf } from '../../lib/layoverPlanSource.ts'; import { useOncePerVisit } from '../../hooks/useOncePerVisit.ts';
import { color, space, radius, type as t } from '../../theme/tokens.ts';
import { DatePickerField } from '../DateTimePickerField';
import { GlobalPlacePicker } from '../selectors/GlobalPlacePicker.tsx';
import { KeyboardSafeScrollView } from '../ui/KeyboardSafeView.tsx'; import { FormScrollView } from '../ui/FormScrollView.tsx';
import { LockTypeSelector, LOCK_LABEL, LOCK_STYLE, STATUS_LABEL, statusLabel } from './LockTypeSelector.tsx'; import { errorCopy } from '../../lib/errorCopy.ts'; import { intentKey } from '../../features/trips/shared/tripApi.ts';

// ── Category / status maps ────────────────────────────────────────────────────

const CAT_LABEL: Record<TripPlanCategory, string> = {
  accommodation: 'Stay',
  activity:      'Activity',
  dining:        'Dining',
  transport:     'Transport',
  free_time:     'Free time',
  meeting_point: 'Meetup',
  layover:       'Layover',
  other:         'Other',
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
  cancelled: { bg: '#FCE9E4', fg: '#B0291A' }, moved: { bg: '#FFF0D0', fg: '#B07000' },
};

const WARN_LABEL: Record<string, string> = {
  time_overlap:       '⚠ Time conflict with another item',
  duplicate:          '⚠ Duplicate source item in plan',
  outside_trip_dates: '⚠ Scheduled outside trip dates', missing_location: '⚠ No location', unmapped_location: '⚠ Its place cannot be shown on the map', cancelled_source: '⚠ This event or meetup was cancelled',
};

const STATUS_OPTIONS: TripPlanItemStatus[] = ['tentative', 'confirmed', 'done', 'cancelled'];

// ── Category options ──────────────────────────────────────────────────────────

const CAT_OPTIONS: { value: TripPlanCategory; label: string }[] = [
  { value: 'activity',      label: 'Activity' },
  { value: 'dining',        label: 'Dining' },
  { value: 'accommodation', label: 'Stay / Accommodation' },
  { value: 'transport',     label: 'Transport' },
  { value: 'meeting_point', label: 'Meetup / Meeting point' },
  { value: 'free_time',     label: 'Free time' },
  { value: 'other',         label: 'Other' },
];

// ── Edit form ─────────────────────────────────────────────────────────────────

function EditForm({
  item: shown, atNew, mine, follows, tripId, tripZones, onSaved, onCancel, editBuffer, savingStop, resume, viewer, onReloadRevision, newer,
}: {
  item: TripPlanItem; /** Opens with the hour that its event has now. */ atNew: boolean; /** The viewer added it. */ mine: boolean; /** The viewer's own live layover decides the rest: only the notes are theirs to change here. Autopilot never moves a layover. */ follows: boolean; tripZones?: TripZones | null;
  tripId: string;
  editBuffer?: PlanEditBuffer;
  savingStop?: React.MutableRefObject<Pick<PlanEditDraft, 'id' | 'tripId' | 'viewer' | 'updatedAt'> | null>;
  resume?: PlanEditDraft | null;
  onReloadRevision?: () => void; /** The plan as somebody else left it after a save from here. The sheet's own X shows it too. */ newer: React.MutableRefObject<TripPlanItem | null>;
  viewer: string;
  onSaved: (updated: TripPlanItem) => void;
  onCancel: () => void;
}) {
  const [item] = useState(shown); // as the form was opened with it: the plan can be read again below it
  const [sent] = useState(() => new Set<string>()); // what a save that failed, or was not answered, may still have changed
  const [title, setTitle] = useState(resume?.title ?? item.title);
  const [category, setCategory] = useState<TripPlanCategory>(resume?.category ?? item.category);
  const [catPickerOpen, setCatPickerOpen] = useState(false);
  const [opened] = useState(() => planWhen(item)); const eventWhen = item.movedTo ? whenAt(item.movedTo.startsAt, tripZones) : null; const [start] = useState((atNew && eventWhen) || opened);
  const [dayDate, setDayDate] = useState<Date | null>(resume ? resume.dayDate : start.day);
  const [startsAt, setStartsAt] = useState<Date | null>(resume ? resume.startsAt : start.hour);
  const [locationName, setLocationName] = useState(resume?.locationName ?? item.locationName ?? '');
  const [locationPickerOpen, setLocationPickerOpen] = useState(false);
  const [status, setStatus] = useState<TripPlanItemStatus>(resume?.status ?? item.status);
  const [lockType, setLockType] = useState<TripPlanLockType>(resume?.lockType ?? item.lockType ?? 'flexible');
  const [notes, setNotes] = useState(resume?.notes ?? item.notes ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState(''); const save = React.useRef<{ body: string; key: string } | null>(null); /* the last one that was sent, for the same one again */ const leave = () => (newer.current ? onSaved(newer.current) : onCancel()); // the plan as somebody else left it after that save

  const mounted = React.useRef(false);
  React.useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; newer.current = null; };
  }, [newer]);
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

  const selectedCat = CAT_OPTIONS.find((c) => c.value === category) ?? { value: category, label: CAT_LABEL[category] ?? 'Other' };
  const when = { day: dayDate, hour: startsAt }, read = planHourZone(when, tripZones), whenNote = planWhenNote(item, opened, when, read), moved = movedEventText(item, tripZoneAt(item.movedTo?.startsAt, tripZones));

  const handleSave = async () => {
    if (submitting || onReloadRevision) return;
    if (!follows && !title.trim()) { setErr('Title is required'); return; }
    if (!follows && startsAt && !dayDate) { setErr(DAY_NEEDED); return; }
    // Only what the person changed, or sent before: anything else may be older than what the server holds, or not theirs to state.
    // "Private plan" and an empty place are shown instead of what is withheld: they are never sent back as a choice.
    const withheld = (field: string) => item.locationWithheld === true && (field === 'title' || field === 'locationName' || (field === 'notes' && !mine));
    const patch: UpdatePlanItemPayload = follows ? {} : planWhenPatch(item, opened, when, read, sent.has('dayDate'));
    const put = <K extends keyof UpdatePlanItemPayload>(field: K, now: UpdatePlanItemPayload[K], was: UpdatePlanItemPayload[K]) => { if (now !== was || (sent.has(field) && !withheld(field))) patch[field] = now; };
    if (patch.startsAt && eventWhen && wallOf(when) === wallOf(eventWhen) && item.timeKind === 'moment') patch.endsAt = item.movedTo!.endsAt; // the event's own hour, however it came into the form, so its end too
    if (!follows) {
      put('title', title.trim(), item.title.trim());
      put('category', category, item.category);
      put('locationName', locationName.trim() || null, item.locationName?.trim() || null);
      put('status', status, item.status);
      put('lockType', lockType, item.lockType ?? 'flexible');
    }
    put('notes', notes.trim() || null, item.notes?.trim() || null);
    if (Object.keys(patch).length === 0) { leave(); return; }
    Object.keys(patch).forEach((field) => sent.add(field));
    setErr(''); const body = JSON.stringify(patch); if (save.current?.body !== body) save.current = { body, key: intentKey('plan-edit') };
    setSubmitting(true);
    try {
      const updated = await updatePlanItem(tripId, item.id, patch, save.current.key);
      if (updated.changedSince) { if (mounted.current) newer.current = updated; save.current = null; setErr('This plan was changed after your save. Save again to use what is here, or cancel to keep the plan as it is now.'); } else if (mounted.current) onSaved(updated);
    } catch (e: any) {
      setErr(errorCopy(e, 'Could not save'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <View style={ef.wrap}>
      <DraftChoices now={[category, dayDate, startsAt, locationName, status, lockType]}
        saved={[item.category, opened.day, opened.hour, item.locationName ?? '', item.status, item.lockType ?? 'flexible']} />
      <View style={ef.row}>
        <Text style={ef.sectionLabel}>Edit Item</Text>
        <DraftDismiss accessibilityRole="button" accessibilityLabel="Cancel item editing" onPress={leave} hitSlop={13}>
          <X size={18} color={color.mute} />
        </DraftDismiss>
      </View>

      {!submitting && onReloadRevision && (
        <View>
          <Text accessibilityRole="alert" style={ef.error}>
            This stop changed while you were editing. Copy any text you want to keep before reloading. Saving is paused.
          </Text>
          <Pressable accessibilityRole="button" onPress={onReloadRevision}>
            <Text style={ef.sectionLabel}>Discard my edits and reload</Text>
          </Pressable>
        </View>
      )}
      {follows ? <Text style={ef.follows}>This follows your layover. Change it there.</Text> : <>
      <Text style={ef.label}>Title</Text>
      <DraftInput saved={item.title} accessibilityLabel="Title" style={ef.input} value={title} onChangeText={setTitle} placeholderTextColor={color.muteStrong} />

      <Text style={ef.label}>Category</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={`Category, ${selectedCat.label}`} accessibilityState={{ expanded: catPickerOpen }} style={ef.picker} onPress={() => setCatPickerOpen(!catPickerOpen)}>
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

      {moved && <Text style={ef.moved}>{moved}</Text>}<Text style={ef.label}>Date</Text>
      <DatePickerField
        value={dayDate} label="Date"
        onChange={setDayDate}
        onClear={() => { setDayDate(null); setStartsAt(null); }}
        placeholder="Select a date (optional)"
      />

      <Text style={ef.label}>Time <Text style={ef.opt}>(optional)</Text></Text>
      <DatePickerField
        mode="time"
        value={startsAt} label="Time"
        onChange={setStartsAt}
        onClear={() => setStartsAt(null)}
        placeholder="Pick a time"
      />
      {whenNote ? <Text style={ef.opt}>{whenNote}</Text> : null}

      <Text style={ef.label}>Location <Text style={ef.opt}>(optional)</Text></Text>
      <Pressable accessibilityRole="button" style={[ef.input, ef.locationRow]} onPress={() => setLocationPickerOpen(true)}>
        <Text style={locationName ? ef.locationText : ef.locationPlaceholder} numberOfLines={1}>
          {locationName || 'e.g. Ayala Mall, Cebu'}
        </Text>
        <ChevronRight size={14} color={color.mute} />
      </Pressable>
      <GlobalPlacePicker
        visible={locationPickerOpen}
        title="Item location"
        placeholder="Venue, address or city…"
        allowGPS
        usedFor="plan_item_location"
        onSelect={(place) => {
          setLocationName(place.displayName);
          setLocationPickerOpen(false);
        }}
        onClose={() => setLocationPickerOpen(false)}
      />

      <Text style={ef.label}>Status</Text>
      <View style={ef.statusRow}>
        {STATUS_OPTIONS.map((s) => (
          <Pressable key={s} accessibilityRole="radio" accessibilityState={{ checked: status === s }} style={[ef.statusChip, status === s && ef.statusChipActive]} onPress={() => setStatus(s)}>
            <Text style={[ef.statusChipText, status === s && ef.statusChipTextActive]}>{STATUS_LABEL[s]}</Text>
          </Pressable>
        ))}
      </View>

      <Text style={ef.label}>Autopilot handling</Text>
      <LockTypeSelector value={lockType} onChange={setLockType} />
      </>}

      <Text style={ef.label}>Notes <Text style={ef.opt}>(optional)</Text></Text>
      <DraftInput saved={item.notes ?? ''}
        accessibilityLabel="Notes" style={[ef.input, ef.inputMulti]} value={notes} onChangeText={setNotes}
        placeholder="Any extra details…" placeholderTextColor={color.muteStrong}
        multiline numberOfLines={3} textAlignVertical="top"
      />

      {err ? <Text accessibilityRole="alert" style={ef.error}>{err}</Text> : null}

      <Pressable style={[ef.saveBtn, (submitting || !!onReloadRevision) && ef.saveBtnDim]} accessibilityRole="button" accessibilityLabel="Save changes" accessibilityState={{ disabled: submitting || !!onReloadRevision, busy: submitting }} onPress={() => { void handleSave(); }} disabled={submitting || !!onReloadRevision}>
        <Text style={ef.saveText}>{submitting ? 'Saving…' : 'Save Changes'}</Text>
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
  const [editing, setEditing] = useState<boolean | 'atNew'>(false); // atNew: with the hour its event has now
  const once = useOncePerVisit();
  const removing = useRef<string | null>(null), newer = useRef<TripPlanItem | null>(null);

  // Enter edit mode automatically when the prop flips (e.g. context menu "Edit" tapped)
  useEffect(() => {
    if (item && startInEditMode) setEditing(true);
    if (!item) setEditing(false);
  }, [item, startInEditMode]);

  if (!item) return null;

  const viewer = { id: currentUserId, isOwner, canEdit }, canAct = mayChangePlanItem(item, viewer), mayEdit = mayEditPlanItem(item, viewer), formOpen = editing !== false && mayEdit;
  const cat = CAT_COLOR[item.category] ?? CAT_COLOR.other;
  const st  = STATUS_COLOR[item.status] ?? STATUS_COLOR.tentative;
  const dateTimeStr = planDateTimeText(item), moved = movedEventText(item, tripZoneAt(item.movedTo?.startsAt, tripZones));
  const layover = ownLayoverOf(item, currentUserId), follows = followsLayover(item, currentUserId);

  const close = () => {
    const now = newer.current, gone = removing.current === item.id;
    onDiscard?.();
    if (now?.id === item.id && !gone && !onReloadRevision) onUpdated(now); // with onReloadRevision a still newer plan is known
    onClose(gone);
  };
  const handleRemove = () => {
    Alert.alert('Remove item', 'Remove this item from the trip plan?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove', style: 'destructive', onPress: async () => {
          removing.current = item.id;
          try {
            await removePlanItem(tripId, item.id);
            onDiscard?.();
            onRemoved(item.id);
          } catch (e: any) {
            Alert.alert('Error', errorCopy(e, 'Could not remove item'));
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
        <DraftDismiss accessible={false} style={StyleSheet.absoluteFill} onPress={close} />
        <View style={sh.sheet}>
          <View style={sh.handle} />

          {/* Header */}
          <View style={sh.header}>
            <DraftDismiss accessibilityRole="button" accessibilityLabel="Close plan item" onPress={close} hitSlop={8} style={sh.closeBtn}>
              <X size={20} color={color.mute} />
            </DraftDismiss>
            {canAct && !formOpen && (
              <View style={sh.actionBtns}>
                {mayEdit && <Pressable accessibilityRole="button" style={sh.editBtn} onPress={() => setEditing(true)}>
                  <Pencil size={14} color={color.deep} />
                  <Text style={sh.editBtnText}>Edit</Text>
                </Pressable>}
                {!follows && (
                  <Pressable accessibilityRole="button" style={sh.removeBtn} onPress={handleRemove}>
                    <Trash2 size={14} color={color.signal} />
                    <Text style={sh.removeBtnText}>Remove</Text>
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
                onReloadRevision={onReloadRevision} newer={newer}
                savingStop={savingStop}
                editBuffer={editBuffer}
                resume={resume}
                viewer={currentUserId}
                item={item} atNew={editing === 'atNew'} mine={item.creatorId === currentUserId} follows={follows} tripZones={tripZones}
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
                        <Text style={sh.warnText}>{WARN_LABEL[w] ?? w}</Text>
                      </View>
                    ))}
                  </View>
                )}

                {/* Title */}
                <Text style={sh.title}>{item.title}</Text>

                {/* Badges */}
                <View style={sh.badgeRow}>
                  <View style={[sh.badge, { backgroundColor: cat.bg }]}>
                    <Text style={[sh.badgeText, { color: cat.fg }]}>{CAT_LABEL[item.category] ?? 'Other'}</Text>
                  </View>
                  <View style={[sh.badge, { backgroundColor: st.bg }]}>
                    <Text style={[sh.badgeText, { color: st.fg }]}>{statusLabel(item)}</Text>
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
                        {item.sourceType === 'meetup' ? 'From Meetup' : isGemPlanSource(item.sourceType) ? 'From Hidden Gem' : isLayoverPlanSource(item.sourceType) ? 'From Layover' : 'From Place'}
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
                )}{moved && <Text style={sh.moved}>{moved}</Text>}{moved && item.movedTo && mayEdit && (
                  <Pressable accessibilityRole="button" style={sh.safeReturnBtn} onPress={() => setEditing('atNew')}>
                    <Clock size={14} color={color.deep} />
                    <Text style={sh.safeReturnBtnText}>Set the new time</Text>
                  </Pressable>
                )}

                {/* Location */}
                {item.locationName && (
                  <View style={sh.field}>
                    <MapPin size={14} color={color.mute} style={sh.fieldIcon} />
                    <Text style={sh.fieldText}>{item.locationName}</Text>
                    {item.locationIsPrivate && (
                      <Text style={sh.privateTag}> · Private</Text>
                    )}
                  </View>
                )}

                {/* Notes */}
                {item.notes && (
                  <View style={sh.notesBox}>
                    <View style={sh.field}>
                      <FileText size={14} color={color.mute} style={sh.fieldIcon} />
                      <Text style={sh.notesLabel}>Notes</Text>
                    </View>
                    <Text style={sh.notesText}>{item.notes}</Text>
                  </View>
                )}

                {/* Source ID for non-manual items */}
                {item.sourceId && !isGemPlanSource(item.sourceType) && !layover && (
                  <Text style={sh.sourceHint}>Source ID: {item.sourceId}</Text>
                )}
                {follows && <Text style={sh.follows}>This follows your layover. Change it there.</Text>}
                {layover && (
                  <Pressable
                    style={[sh.safeReturnBtn, { minHeight: 44 }]}
                    accessibilityRole="button"
                    onPress={() => once(() => closeThenNavigate(close, `/layover/${encodeURIComponent(layover)}`))}
                  >
                    <Plane size={14} color={color.deep} />
                    <Text style={sh.safeReturnBtnText}>Open this layover</Text>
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
                    <Text style={sh.safeReturnBtnText}>Open this hidden gem</Text>
                  </Pressable>
                )}

                {/* Status quick-change */}
                {canAct && !follows && (
                  <View style={sh.statusSection}>
                    <Text style={sh.statusLabel}>Status</Text>
                    <View style={sh.statusRow}>
                      {STATUS_OPTIONS.filter((s) => s !== item.status && !(s === 'confirmed' && eventLeftHour(item))).map((s) => {
                        const sc = STATUS_COLOR[s];
                        return (
                          <Pressable accessibilityRole="button"
                            key={s}
                            style={[sh.statusChip, { backgroundColor: sc.bg }]}
                            onPress={async () => {
                              try {
                                const updated = await updatePlanItem(tripId, item.id, { status: s });
                                onUpdated(updated);
                              } catch (e) { Alert.alert(`Could not mark this as ${STATUS_LABEL[s].toLowerCase()}`, planChangeWords(e, 'Please try again.')); }
                            }}
                          >
                            <CheckCircle2 size={11} color={sc.fg} />
                            <Text style={[sh.statusChipText, { color: sc.fg }]}>
                              Mark {STATUS_LABEL[s]}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                )}

                {/* Safe Return entry point — visible when a callback is wired */}
                {onSetupSafeReturn && (
                  <Pressable accessibilityRole="button"
                    style={sh.safeReturnBtn}
                    onPress={() => { close(); onSetupSafeReturn(item); }}
                  >
                    <Shield size={14} color={color.deep} />
                    <Text style={sh.safeReturnBtnText}>Set up Safe Return for this activity</Text>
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
  actionBtns:    { flexDirection: 'row', gap: 8, marginLeft: 'auto' },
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
  sourceHint:    { ...t.small, color: color.mute },
  follows:       { ...t.small, color: color.mute }, moved: { ...t.small, color: '#8B6914' },
  statusSection: { gap: 8, marginTop: 4 },
  statusLabel:   { ...t.small, color: color.mute, fontWeight: '600' },
  statusRow:     { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  statusChip:    { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 5 },
  statusChipText:{ ...t.small, fontWeight: '600', fontSize: 11 },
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
  opt:                  { fontWeight: '400', color: color.mute },
  follows:              { ...t.small, color: color.mute }, moved: { ...t.small, color: '#8B6914' },
  input:                { backgroundColor: color.haze, borderRadius: radius.md, padding: 10, ...t.body, lineHeight: undefined, minHeight: 44, color: color.ink },
  inputMulti:           { minHeight: 72 },
  picker:               { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: color.haze, borderRadius: radius.md, padding: 10 },
  dateField:            { borderWidth: 0, backgroundColor: color.haze, borderRadius: radius.md, padding: 10 },
  pickerText:           { ...t.body, color: color.ink },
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
  locationPlaceholder:  { ...t.body, color: color.muteStrong, flex: 1 },
  saveBtn:              { backgroundColor: color.deep, borderRadius: radius.md, padding: 13, alignItems: 'center', marginTop: 4 },
  saveBtnDim:           { opacity: 0.55 },
  saveText:             { ...t.body, color: '#fff', fontWeight: '700' },
});
