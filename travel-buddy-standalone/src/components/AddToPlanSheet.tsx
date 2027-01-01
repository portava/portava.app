import React, { useState } from 'react';
import {
  View, StyleSheet,
} from 'react-native'; import { Modal, DraftChoices, DraftDismiss } from './ui/Modal.tsx'; import { FormScrollView } from './ui/FormScrollView.tsx';
import { KeyboardSafeScrollView } from './ui/KeyboardSafeView.tsx';
import type { TripPlanItem, TripPlanCategory, TripPlanLockType } from '../types/models.ts';
import { createPlanItem } from '../features/trips/planning/tripPlan.ts';
import { FieldInput } from './ui/formKit.tsx';
import { SheetButton, SheetEnd, SheetHandle, SheetHeader, sheetLook } from './ui/SheetParts.tsx';
import { DatePickerField } from './DateTimePickerField';
import { DAY_NEEDED } from '../lib/planTime.ts';
import { fromISODate } from '../lib/dateTime/formatters.ts';
import { LockTypeSelector } from './itinerary/LockTypeSelector.tsx'; import { FormLabel, KindField, PLAN_KINDS } from './itinerary/planForm.tsx'; import { Outcome } from '../features/trips/planning/planKit.tsx'; import { errorCopy, UNCONFIRMED_CHANGE } from '../lib/errorCopy.ts';

// ── Props ─────────────────────────────────────────────────────────────────────

export interface AddToPlanSheetProps {
  visible: boolean;
  tripId: string;
  onClose: () => void;
  onAdded: (item: TripPlanItem) => void;
  /** Pre-filled values when adding from a place/meetup card */
  prefill?: {
    title?: string;
    category?: TripPlanCategory;
    locationName?: string;
    sourceType?: 'place' | 'meetup';
    sourceId?: string;
    /** YYYY-MM-DD */
    day?: string;
  };
}

// ── Component ─────────────────────────────────────────────────────────────────

export function AddToPlanSheet({ visible, tripId, onClose, onAdded, prefill }: AddToPlanSheetProps) {
  const [title, setTitle] = useState(prefill?.title ?? '');
  const [category, setCategory] = useState<TripPlanCategory>(prefill?.category ?? 'activity');
  const [dayDate, setDayDate] = useState<Date | null>(() => fromISODate(prefill?.day ?? ''));
  const [startsAt, setStartsAt] = useState<Date | null>(null);
  const [locationName, setLocationName] = useState(prefill?.locationName ?? '');
  const [notes, setNotes] = useState('');
  const [lockType, setLockType] = useState<TripPlanLockType>('flexible');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const selectedCat = PLAN_KINDS.find((c) => c.value === category) ?? PLAN_KINDS[0];

  const reset = () => {
    setTitle(prefill?.title ?? '');
    setCategory(prefill?.category ?? 'activity');
    setDayDate(fromISODate(prefill?.day ?? ''));
    setStartsAt(null);
    setLocationName(prefill?.locationName ?? '');
    setNotes('');
    setLockType('flexible');
    setError('');
  };

  const handleClose = () => { reset(); onClose(); };

  const handleSubmit = async () => {
    if (!title.trim()) { setError('Title is required'); return; }
    if (startsAt && !dayDate) { setError(DAY_NEEDED); return; }
    setError('');
    setSubmitting(true);
    try {
      const item = await createPlanItem(tripId, {
        title: title.trim(),
        category,
        sourceType: prefill?.sourceType ?? 'manual',
        sourceId: prefill?.sourceId,
        dayDate: dayDate ? dateToDayStr(dayDate) : undefined,
        startsAt: buildTimestamp(dayDate, startsAt),
        locationName: locationName.trim() || undefined,
        notes: notes.trim() || undefined,
        lockType,
      });
      onAdded(item);
      reset();
    } catch (e: any) {
      setError(errorCopy(e, 'Could not add item. Please try again.', UNCONFIRMED_CHANGE));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={handleClose}>
      <DraftChoices now={[category, dayDate, startsAt, lockType]} />
      <KeyboardSafeScrollView style={sh.room}>
        <DraftDismiss accessible={false} tabIndex={-1} style={sheetLook.scrim} onPress={handleClose} />
        <View style={[sheetLook.page, sh.sheet]}>
          <SheetHandle />
          <SheetHeader title="Add to Plan" closeLabel="Close Add to Plan" onClose={handleClose} />

          <FormScrollView showsVerticalScrollIndicator={false} contentContainerStyle={sh.body} keyboardShouldPersistTaps="handled">
            <FormLabel>Title</FormLabel>
            <FieldInput
              draft
              value={title}
              onChangeText={setTitle}
              placeholder="e.g. Dinner at Anzani" accessibilityLabel="Title"
              returnKeyType="next" wrong={!!error && !title.trim()}
              style={sh.title}
            />

            <FormLabel>Category</FormLabel>
            <KindField value={category} shown={selectedCat.label} onChange={setCategory} />

            <FormLabel optional>Date</FormLabel>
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

            <FormLabel optional>Location</FormLabel>
            <FieldInput
              draft
              value={locationName}
              onChangeText={setLocationName}
              placeholder="e.g. Ayala Mall, Cebu" accessibilityLabel="Location (optional)"
            />

            <FormLabel>Autopilot handling</FormLabel>
            <LockTypeSelector value={lockType} onChange={setLockType} />

            <FormLabel optional>Notes</FormLabel>
            <FieldInput
              draft
              value={notes}
              onChangeText={setNotes}
              placeholder="Any extra details…" accessibilityLabel="Notes (optional)"
              multiline
              numberOfLines={3}
            />

            {error ? <Outcome alert>{error}</Outcome> : null}
            <SheetButton label="Add to Trip Plan" busy={submitting} disabled={submitting} onPress={() => { void handleSubmit(); }} style={sh.submit} />
            <SheetEnd />
          </FormScrollView>
        </View>
      </KeyboardSafeScrollView>
    </Modal>
  );
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/** "YYYY-MM-DD" string from a Date (local timezone) */
function dateToDayStr(d: Date): string {
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${mo}-${day}`;
}

/** "HH:MM" 24-hour string from a Date */
function dateToHHMM(d: Date): string {
  const h = String(d.getHours()).padStart(2, '0');
  const m = String(d.getMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}

function buildTimestamp(date: Date | null, time: Date | null): string | undefined {
  if (!date || !time) return undefined;
  return `${dateToDayStr(date)}T${dateToHHMM(time)}:00`;
}

// ── Styles ────────────────────────────────────────────────────────────────────

const sh = StyleSheet.create({
  room: { justifyContent: 'flex-end' },
  sheet: { maxHeight: '92%' },
  body: { paddingHorizontal: 20 },
  title: { minHeight: 64, fontSize: 20, fontWeight: '700', letterSpacing: -0.5 },
  submit: { marginTop: 24 },
});
