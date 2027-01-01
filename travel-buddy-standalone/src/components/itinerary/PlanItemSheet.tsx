import React, { useState, useEffect, useRef } from 'react';
import { closeThenNavigate } from '../../lib/deferredNavigate.ts';
import { notDone } from '../../lib/notDone.ts';
import {
  View, Text, Pressable,
  Alert, StyleSheet,
} from 'react-native'; import { Modal, DraftChoices, DraftDismiss } from '../ui/Modal.tsx';
import {
  MapPin, Clock, AlertTriangle, Pencil, Shield, ChevronRight, Gem, Plane,
} from 'lucide-react-native';
import type { TripPlanItem, TripPlanItemStatus, TripPlanCategory, TripPlanLockType } from '../../types/models.ts';
import type { PlanEditBuffer, PlanEditDraft } from '../../features/trips/planning/planEditBuffer.ts';
import { updatePlanItem, removePlanItem, type UpdatePlanItemPayload } from '../../features/trips/planning/tripPlan.ts'; import { planChangeWords } from '../../features/trips/planning/planChangeError.ts';
import { DAY_NEEDED, eventLeftHour, movedEventText, planDateTimeText, planWhen, planWhenNote, planTimeKey, planWhenPatch, wallOf } from '../../lib/planTime.ts'; import { planHourZone, tripZoneAt, whenAt, type TripZones } from '../../lib/bookingTime.ts'; import { isGemPlanSource } from '../../lib/gemPlanSource.ts'; import { mayChangePlanItem, mayEditPlanItem } from '../../lib/privatePlan.ts'; import { followsLayover, isLayoverPlanSource, ownLayoverOf } from '../../lib/layoverPlanSource.ts'; import { useOncePerVisit } from '../../hooks/useOncePerVisit.ts';
import { brand } from '../../theme/brand.ts';
import { FieldInput, choice, field, people, sheet } from '../ui/formKit.tsx'; import { SheetButton, SheetEnd, SheetHandle, SheetHeader, SheetRow, sheetLook } from '../ui/SheetParts.tsx';
import { FormLabel, KindField, PLAN_KINDS } from './planForm.tsx'; import { Outcome, PlanButton } from '../../features/trips/planning/planKit.tsx';
import { DatePickerField } from '../DateTimePickerField';
import { GlobalPlacePicker } from '../selectors/GlobalPlacePicker.tsx';
import { KeyboardSafeScrollView } from '../ui/KeyboardSafeView.tsx'; import { FormScrollView } from '../ui/FormScrollView.tsx';
import { LockTypeSelector, LOCK_LABEL, STATUS_LABEL, statusLabel } from './LockTypeSelector.tsx'; import { errorCopy } from '../../lib/errorCopy.ts'; import { intentKey } from '../../features/trips/shared/tripApi.ts';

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

const WARN_LABEL: Record<string, string> = {
  time_overlap:       'Time conflict with another item',
  duplicate:          'Duplicate source item in plan',
  outside_trip_dates: 'Scheduled outside trip dates',
  missing_location:   'No location',
  unmapped_location:  'This location cannot be shown on the map',
  cancelled_source:   'What this came from was cancelled',
};

const STATUS_OPTIONS: TripPlanItemStatus[] = ['tentative', 'confirmed', 'done', 'cancelled'];

/** What a field was opened with: DraftInput, under it, asks only when that changed. */
const held = (saved: string) => ({ saved });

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

  const selectedCat = PLAN_KINDS.find((c) => c.value === category) ?? { value: category, label: CAT_LABEL[category] ?? 'Other' };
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
    <View>
      <DraftChoices now={[category, dayDate, startsAt, locationName, status, lockType]}
        saved={[item.category, opened.day, opened.hour, item.locationName ?? '', item.status, item.lockType ?? 'flexible']} />
      {!submitting && onReloadRevision && (
        <View style={ef.stale}>
          <Text accessibilityRole="alert" style={ef.staleText}>
            This stop changed while you were editing. Copy any text you want to keep before reloading. Saving is paused.
          </Text>
          <PlanButton label="Discard my edits and reload" onPress={onReloadRevision} style={ef.reload} />
        </View>
      )}
      {follows ? <Text style={sh.follows}>This follows your layover. Change it there.</Text> : <>
      <FormLabel>Title</FormLabel>
      <FieldInput draft {...held(item.title)} accessibilityLabel="Title" style={ef.title} value={title} onChangeText={setTitle} wrong={!!err && !title.trim()} />

      <FormLabel>Category</FormLabel>
      <KindField value={category} shown={selectedCat.label} onChange={setCategory} role="radio" spoken={`Category, ${selectedCat.label}`} />

      {moved && <Text style={ef.staleText}>{moved}</Text>}
      <FormLabel>Date</FormLabel>
      <DatePickerField
        value={dayDate} label="Date"
        onChange={setDayDate}
        onClear={() => { setDayDate(null); setStartsAt(null); }}
        placeholder="Select a date (optional)"
      />

      <FormLabel optional>Time</FormLabel>
      <DatePickerField
        mode="time"
        value={startsAt} label="Time"
        onChange={setStartsAt}
        onClear={() => setStartsAt(null)}
        placeholder="Pick a time"
      />
      {whenNote ? <Text style={[field.hint, ef.note]}>{whenNote}</Text> : null}

      <FormLabel optional>Location</FormLabel>
      <Pressable accessibilityRole="button" style={({ pressed }) => [field.box, field.row, pressed && ef.pressed]} onPress={() => setLocationPickerOpen(true)}>
        <MapPin size={20} strokeWidth={2.2} color={brand.ink} />
        <Text style={[field.text, !locationName && field.empty, ef.grow]} numberOfLines={1}>
          {locationName || 'e.g. Ayala Mall, Cebu'}
        </Text>
        <ChevronRight size={20} strokeWidth={2.4} color={brand.ink} />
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

      <FormLabel>Status</FormLabel>
      <View style={choice.row}>
        {STATUS_OPTIONS.map((s) => (
          <Pressable key={s} accessibilityRole="radio" accessibilityState={{ checked: status === s }} aria-checked={status === s} style={({ pressed }) => [choice.chip, status === s && choice.on, pressed && choice.pressed]} onPress={() => setStatus(s)}>
            <Text style={[choice.text, status === s && choice.textOn]}>{STATUS_LABEL[s]}</Text>
          </Pressable>
        ))}
      </View>

      <FormLabel>Autopilot handling</FormLabel>
      <LockTypeSelector value={lockType} onChange={setLockType} />
      </>}

      <FormLabel optional>Notes</FormLabel>
      <FieldInput draft {...held(item.notes ?? '')}
        accessibilityLabel="Notes" value={notes} onChangeText={setNotes}
        placeholder="Any extra details…"
        multiline numberOfLines={3}
      />

      {err ? <Outcome alert>{err}</Outcome> : null}

      <SheetButton
        label="Save Changes" accessibilityLabel="Save changes" busy={submitting} disabled={submitting || !!onReloadRevision}
        onPress={() => { void handleSave(); }} style={ef.save}
      />
      <DraftDismiss accessibilityRole="button" accessibilityLabel="Cancel item editing" onPress={leave} style={({ pressed }) => [sheet.second, ef.cancel, pressed && ef.pressed]}>
        <Text style={sheet.secondText}>Cancel</Text>
      </DraftDismiss>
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
            Alert.alert('There was a problem', errorCopy(e, 'Could not remove item'));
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
        <DraftDismiss accessible={false} tabIndex={-1} style={sheetLook.scrim} onPress={close} />
        <View style={[sheetLook.page, sh.sheet]}>
          <SheetHandle />
          <SheetHeader title={formOpen ? 'Edit plan' : item.title} closeLabel="Close plan item" onClose={close} />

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
                {/* What kind of plan it is, and how sure */}
                <View style={sh.tags}>
                  <Tag words={CAT_LABEL[item.category] ?? 'Other'} />
                  <Tag words={statusLabel(item)} />
                  {item.lockType && item.lockType !== 'flexible' && <Tag words={LOCK_LABEL[item.lockType]} />}
                  {item.sourceType !== 'manual' && item.category !== 'layover' && (
                    <Tag words={item.sourceType === 'meetup' ? 'From Meetup' : isGemPlanSource(item.sourceType) ? 'From Hidden Gem' : isLayoverPlanSource(item.sourceType) ? 'From Layover' : 'From Place'} />
                  )}
                </View>

                {/* Warnings */}
                {item.warnings.length > 0 && (
                  <View style={sh.warnings}>
                    {item.warnings.map((w) => (
                      <View key={w} style={sh.warning}>
                        <AlertTriangle size={20} strokeWidth={2.3} color={brand.ink} />
                        <Text style={sh.warningText}>{WARN_LABEL[w] ?? w}</Text>
                      </View>
                    ))}
                  </View>
                )}

                {/* Date / time */}
                {dateTimeStr && (
                  <View style={sh.fact}>
                    <Clock size={24} strokeWidth={2.1} color={brand.ink} />
                    <Text style={sh.factText}>{dateTimeStr}</Text>
                  </View>
                )}
                {moved && <Text style={ef.staleText}>{moved}</Text>}
                {moved && item.movedTo && mayEdit && (
                  <Pressable accessibilityRole="button" style={choice.row} onPress={() => setEditing('atNew')}>
                    <Clock size={22} color={brand.ink} />
                    <Text style={sh.factText}>Set the new time</Text>
                  </Pressable>
                )}

                {/* Location */}
                {item.locationName && (
                  <View style={sh.fact}>
                    <MapPin size={24} strokeWidth={2.1} color={brand.ink} />
                    <View style={ef.grow}>
                      <Text style={sh.factText}>{item.locationName}</Text>
                      {item.locationIsPrivate && <Text style={people.more}>Private</Text>}
                    </View>
                  </View>
                )}

                {/* Notes */}
                {item.notes && (
                  <View style={sh.notes}>
                    <Text style={field.label}>Notes</Text>
                    <Text style={sh.notesText}>{item.notes}</Text>
                  </View>
                )}

                {/* Source ID for non-manual items */}
                {item.sourceId && !isGemPlanSource(item.sourceType) && !layover && (
                  <Text style={[field.hint, ef.note]}>Source ID: {item.sourceId}</Text>
                )}
                {follows && <Text style={sh.follows}>This follows your layover. Change it there.</Text>}

                {canAct && (
                  <View style={sh.actions}>
                    {mayEdit && <PlanButton tone="ink" icon={Pencil} label="Edit" onPress={() => setEditing(true)} style={sh.action} />}
                    {!follows && <SheetButton tone="danger" label="Remove" onPress={handleRemove} style={sh.action} />}
                  </View>
                )}

                {/* Status quick-change */}
                {canAct && !follows && (
                  <>
                    <FormLabel>Status</FormLabel>
                    <View style={choice.row}>
                      {STATUS_OPTIONS.filter((s) => s !== item.status && !(s === 'confirmed' && eventLeftHour(item))).map((s) => (
                        <Pressable accessibilityRole="button"
                          key={s}
                          style={({ pressed }) => [choice.chip, pressed && choice.pressed]}
                          onPress={async () => {
                            try {
                              const updated = await updatePlanItem(tripId, item.id, { status: s });
                              onUpdated(updated);
                            } catch (e) { Alert.alert(`Could not mark this as ${STATUS_LABEL[s].toLowerCase()}`, planChangeWords(e, 'Please try again.')); }
                          }}
                        >
                          <Text style={choice.text}>Mark {STATUS_LABEL[s]}</Text>
                        </Pressable>
                      ))}
                    </View>
                  </>
                )}

                <View style={sh.ways}>
                  {layover && (
                    <SheetRow chevron icon={Plane} label="Open this layover" style={sh.way} onPress={() => once(() => closeThenNavigate(close, `/layover/${encodeURIComponent(layover)}`))} />
                  )}
                  {/* A gem opens with this trip: some show their exact place only on it. */}
                  {item.sourceId && isGemPlanSource(item.sourceType) && (
                    <SheetRow
                      chevron icon={Gem} label="Open this hidden gem" style={sh.way}
                      onPress={() => {
                        // The page opens once the sheet is gone: under a sheet that is still closing it takes no touch.
                        closeThenNavigate(close, `/gems/${encodeURIComponent(item.sourceId!)}?tripId=${encodeURIComponent(tripId)}`);
                      }}
                    />
                  )}
                  {/* Safe Return entry point — visible when a callback is wired */}
                  {onSetupSafeReturn && (
                    <SheetRow chevron icon={Shield} label="Set up Safe Return for this activity" style={sh.way} onPress={() => { close(); onSetupSafeReturn(item); }} />
                  )}
                </View>
              </>
            )}
            <SheetEnd />
          </FormScrollView>
        </View>
      </KeyboardSafeScrollView>
    </Modal>
  );
}

/** One fact about a plan, in a word or two. */
const Tag = ({ words }: { words: string }) => <View style={people.tag}><Text style={people.tagText}>{words}</Text></View>;

// ── Styles ────────────────────────────────────────────────────────────────────

const sh = StyleSheet.create({
  sheet: { maxHeight: '92%' },
  body: { paddingHorizontal: 20 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 6 },
  warnings: { borderRadius: 20, padding: 16, gap: 10, marginTop: 8, backgroundColor: brand.tint },
  warning: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  warningText: { flex: 1, fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  fact: { flexDirection: 'row', alignItems: 'flex-start', gap: 14, marginTop: 14 },
  factText: { flexShrink: 1, fontSize: 19, lineHeight: 25, fontWeight: '700', letterSpacing: -0.5, color: brand.ink },
  notes: { borderRadius: 20, padding: 18, gap: 4, marginTop: 18, backgroundColor: brand.soft },
  notesText: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.ink },
  follows: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.secondary, marginTop: 16 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 22 },
  action: { flexGrow: 1, minHeight: 54, borderRadius: 27 },
  ways: { marginTop: 18, marginHorizontal: -20 },
  way: { minHeight: 64 },
});

const ef = StyleSheet.create({
  pressed: { opacity: 0.85 },
  grow: { flex: 1 },
  title: { minHeight: 64, fontSize: 20, fontWeight: '700', letterSpacing: -0.5 },
  note: { marginTop: 8 },
  stale: { borderRadius: 20, padding: 18, marginTop: 4, backgroundColor: brand.tint },
  staleText: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
  reload: { marginTop: 14 },
  save: { marginTop: 24 },
  cancel: { marginTop: 10 },
});
