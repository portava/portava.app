/**
 * DestinationListEditor — multi-city destination list editor for trip create/edit.
 *
 * In CREATE mode (no tripId): accumulates destinations locally; caller reads
 * the `destinations` prop via the onChange callback and persists after trip creation.
 *
 * In EDIT mode (tripId provided): each add calls POST /api/trips/:id/destinations
 * immediately; reorder calls POST /api/trips/:id/destinations/reorder immediately;
 * remove hides the row instantly then fires DELETE in the background (optimistic);
 * date changes call PATCH /api/trips/:id/destinations/:destId immediately.
 *
 * Reordering supports two methods:
 *   • Drag handle (≡) — long-press and drag to new position (primary UX).
 *   • Up/Down arrows — accessible fallback for keyboard/switch users.
 */
import React, { useState, useCallback, useEffect, useRef } from 'react';
import {
  View, Text, Pressable, StyleSheet, ActivityIndicator,
} from 'react-native';
import { Plus, Trash2, ChevronUp, ChevronDown, GripVertical } from 'lucide-react-native';
import DraggableFlatList, {
  ScaleDecorator,
  type RenderItemParams,
} from 'react-native-draggable-flatlist';
import { GlobalPlacePicker } from '../selectors/GlobalPlacePicker.tsx';
import { GlobalCalendarPicker } from '../selectors/GlobalCalendarPicker.tsx';
import { CalendarDays, ClipboardPaste, X } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { formatDisplayDate, fromISODate } from '../../lib/dateTime/formatters.ts';
import { notDone } from '../../lib/notDone.ts';
import type { Place } from '../../lib/location/placeTypes.ts';
import { addDestination, reorderDestinations, deleteDestination, patchDestination } from '../../services/tripDestinations.ts';
import { PasteReviewSheet } from '../../platform/input-assistance/paste/PasteReviewSheet.tsx';
import { persistPastedDestinations } from '../../platform/input-assistance/paste/persistPastedDestinations.ts';
import type { PasteDestination } from '../../platform/input-assistance/paste/pasteReview.ts';
import { VoiceDictationButton } from '../../platform/input-assistance/voice/VoiceDictationButton.tsx'; import { spokenValue } from '../../lib/spokenValue.ts';

export interface DestinationEntry {
  /** Local unique key — stable across re-renders. */
  key: string;
  /** Server ID, set once the row is persisted. */
  id?: string;
  city: string;
  country?: string | null;
  lat?: number | null;
  lng?: number | null;
  placeId?: string | null;
  arrivalDate?: string | null;
  departureDate?: string | null;
  /** Local-only flag: hidden from the list but kept so indices stay stable. */
  removed?: boolean;
}

interface Props {
  /** When provided the editor makes live API calls (edit mode). */
  tripId?: string;
  destinations: DestinationEntry[];
  onChange: (destinations: DestinationEntry[]) => void;
}

function makeKey(): string {
  return `dest-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function DestinationListEditor({ tripId, destinations, onChange }: Props) {
  // Which row's place picker is open (null = none) — tracked by key, not index,
  // so it survives a drag-reorder without pointing at the wrong row.
  const [placePickerKey, setPlacePickerKey] = useState<string | null>(null);
  // Which row's calendar picker is open (null = none)
  const [calPickerKey, setCalPickerKey] = useState<string | null>(null);
  // Per-row busy state for API calls (add / date-patch; remove is optimistic)
  const [busyRows, setBusyRows] = useState<Record<string, boolean>>({});
  // §24 paste review (GII-F08): open while the person reviews a pasted list.
  const [pasteOpen, setPasteOpen] = useState(false);

  const visible = destinations.filter((d) => !d.removed);
  // What the list says when a server answers: other rows may have changed while it was asked.
  const latest = useRef(destinations);
  useEffect(() => { latest.current = destinations; }, [destinations]);

  const setBusyRow = (key: string, busy: boolean) => {
    setBusyRows((prev) => ({ ...prev, [key]: busy }));
  };

  // ── Add a blank row ──────────────────────────────────────────────────────
  const handleAdd = useCallback(() => {
    const newEntry: DestinationEntry = { key: makeKey(), city: '' };
    onChange([...destinations, newEntry]);
    setPlacePickerKey(newEntry.key);
  }, [destinations, onChange]);

  // ── §24: persist exactly what the paste review screen confirmed ─────────
  // Edit mode writes each ticked stop through POST /trips/:id/destinations;
  // create mode adds them to the draft the create screen persists. The ones
  // that failed go back to the review screen, which keeps them with Retry.
  const handlePasteConfirm = useCallback(async (picked: PasteDestination[]): Promise<PasteDestination[]> => {
    const result = await persistPastedDestinations(tripId, picked, visible.length + 1);
    if (result.saved.length > 0) {
      onChange([
        ...destinations,
        ...result.saved.map(({ destination: d, serverId }) => ({
          key: makeKey(),
          id: serverId ?? undefined,
          city: d.city,
          country: d.country,
          lat: d.lat,
          lng: d.lng,
          placeId: d.placeId,
        })),
      ]);
    }
    return result.failed;
  }, [tripId, visible.length, destinations, onChange]);

  // ── Remove a row (optimistic) ────────────────────────────────────────────
  const handleRemove = useCallback(async (key: string) => {
    const entry = destinations.find((d) => d.key === key);
    if (!entry) return;

    // Hide instantly for immediate feedback.
    onChange(destinations.map((d) => d.key === key ? { ...d, removed: true } : d));

    // In edit mode the server has it too. A stop it still has comes back into the list.
    if (tripId && entry.id && !(await deleteDestination(tripId, entry.id).catch(() => false))) {
      onChange(latest.current.map((d) => d.key === key ? { ...d, removed: false } : d));
      notDone('remove this stop');
    }
  }, [destinations, onChange, tripId]);

  // ── Place selected for a row ─────────────────────────────────────────────
  const handlePlaceSelect = useCallback(async (entryKey: string, place: Place) => {
    const entry = destinations.find((d) => d.key === entryKey);
    if (!entry) return;

    const visibleIdx = visible.findIndex((d) => d.key === entryKey);

    setPlacePickerKey(null);
    const updated: DestinationEntry = {
      ...entry,
      city: place.city ?? place.name,
      country: place.country ?? null,
      lat: place.lat ?? null,
      lng: place.lng ?? null,
      placeId: place.id ?? null,
    };

    if (entry.id && updated.placeId === entry.placeId && updated.city === entry.city) return;
    if (tripId) {
      setBusyRow(entry.key, true);
      const saved = await addDestination(tripId, {
        city: updated.city,
        country: updated.country,
        lat: updated.lat,
        lng: updated.lng,
        placeId: updated.placeId,
        arrivalDate: updated.arrivalDate,
        departureDate: updated.departureDate,
        position: visibleIdx + 1,
      }).catch(() => null);
      // The server cannot change the city of a stop it has: the new stop takes the place of the old one.
      const done = saved && (!entry.id || await deleteDestination(tripId, entry.id).catch(() => false));
      if (saved && !done) await deleteDestination(tripId, saved.id).catch(() => false);
      setBusyRow(entry.key, false);
      if (!saved || !done) { notDone('save this stop'); return; }
      updated.id = saved.id;
      const next = latest.current.map((d) => d.key === entryKey ? updated : d);
      onChange(next);
      const ids = next.filter((d) => !d.removed && d.id).map((d) => d.id!);
      if (entry.id && ids.length > 1) await reorderDestinations(tripId, ids).catch(() => false); // it already asked for the same place in the list
      return;
    }

    onChange(destinations.map((d) => d.key === entryKey ? updated : d));
  }, [destinations, visible, onChange, tripId]);

  // ── Date change for a row ────────────────────────────────────────────────
  const handleDateChange = useCallback(async (key: string, start: string | null, end: string | null) => {
    const entry = destinations.find((d) => d.key === key);
    if (!entry) return;

    setCalPickerKey(null);

    // In edit mode with a persisted server row: PATCH immediately.
    if (tripId && entry.id) {
      setBusyRow(key, true);
      const saved = await patchDestination(tripId, entry.id, { arrivalDate: start, departureDate: end }).catch(() => null);
      setBusyRow(key, false);
      if (!saved) { notDone('save these dates'); return; }
    }

    onChange(latest.current.map((d) => d.key === key ? { ...d, arrivalDate: start, departureDate: end } : d));
  }, [destinations, onChange, tripId]);

  /** The new order on the server. One it did not take goes back to the order it has. Moves made while one is being saved are judged together, by the last answer. */
  const orders = useRef({ open: 0, lost: false, stored: [] as DestinationEntry[], wanted: [] as DestinationEntry[] });
  const saveOrder = useCallback(async (before: DestinationEntry[], order: DestinationEntry[]) => {
    const ids = order.map((d) => d.id).filter(Boolean) as string[], o = orders.current;
    if (!tripId || ids.length === 0) return;
    if (o.open === 0) { o.stored = before; o.lost = false; }
    o.wanted = order; o.open += 1;
    if (await reorderDestinations(tripId, ids).catch(() => false)) o.stored = order; else o.lost = true;
    o.open -= 1;
    if (o.open > 0 || !o.lost || o.stored === o.wanted) return;
    const place = new Map(o.stored.map((d, i) => [d.key, i]));
    onChange([...latest.current].sort((a, b) => (place.get(a.key) ?? place.size) - (place.get(b.key) ?? place.size)));
    notDone('save the new order');
  }, [onChange, tripId]);

  // ── Reorder: arrow buttons (accessible fallback) ─────────────────────────
  const handleMove = useCallback(async (visibleIdx: number, direction: 'up' | 'down') => {
    const vis = visible;
    const targetIdx = direction === 'up' ? visibleIdx - 1 : visibleIdx + 1;
    if (targetIdx < 0 || targetIdx >= vis.length) return;

    const newVis = [...vis];
    const tmp = newVis[visibleIdx];
    newVis[visibleIdx] = newVis[targetIdx];
    newVis[targetIdx] = tmp;

    let visPtr = 0;
    const newFull = destinations.map((d) => {
      if (d.removed) return d;
      return newVis[visPtr++];
    });

    onChange(newFull);

    await saveOrder(destinations, newVis);
  }, [visible, destinations, onChange, saveOrder]);

  // ── Reorder: drag-and-drop ───────────────────────────────────────────────
  const handleDragEnd = useCallback(async ({ data: newVis }: { data: DestinationEntry[] }) => {
    let visPtr = 0;
    const newFull = destinations.map((d) => {
      if (d.removed) return d;
      return newVis[visPtr++];
    });

    onChange(newFull);

    await saveOrder(destinations, newVis);
  }, [destinations, onChange, saveOrder]);

  // ── Render a single destination row ─────────────────────────────────────
  const renderItem = useCallback(({ item: entry, drag, isActive, getIndex }: RenderItemParams<DestinationEntry>) => {
    const visIdx = getIndex() ?? 0;
    const isBusy = busyRows[entry.key] ?? false;
    const hasCity = Boolean(entry.city);
    const startD = entry.arrivalDate ? fromISODate(entry.arrivalDate) : null;
    const endD = entry.departureDate ? fromISODate(entry.departureDate) : null;

    return (
      <ScaleDecorator>
        <View style={[styles.row, isActive && styles.rowActive]}>
          <View style={styles.rowHead}>
            <Text style={styles.number}>{visIdx + 1}</Text>
            <Pressable
              style={({ pressed }) => [styles.pickerField, pressed && styles.pressed]}
              onPress={() => setPlacePickerKey(entry.key)}
              accessibilityRole="button" accessibilityLabel={`Pick city for stop ${visIdx + 1}`} accessibilityValue={spokenValue(hasCity && [entry.city, entry.country].filter(Boolean).join(', '))} accessibilityState={{ busy: isBusy }}
            >
              <Text style={[styles.pickerText, !hasCity && styles.pickerPlaceholder]} numberOfLines={2}>
                {hasCity ? (entry.country ? `${entry.city}, ${entry.country}` : entry.city) : 'Add city…'}
              </Text>
              {isBusy ? <ActivityIndicator size="small" color={brand.ink} /> : null}
            </Pressable>
          </View>

          {/* Date picker — shown for all rows; server rows PATCH immediately. */}
          <View style={styles.datePicker}>
            <Pressable style={({ pressed }) => [styles.dateOpen, pressed && styles.pressed]} accessibilityRole="button"
              onPress={() => setCalPickerKey(entry.key)}
              accessibilityLabel={`Pick dates for stop ${visIdx + 1}`} accessibilityValue={spokenValue(startD && endD ? `${formatDisplayDate(startD)} to ${formatDisplayDate(endD)}` : startD ? `From ${formatDisplayDate(startD)}` : undefined)}
            >
              <CalendarDays size={19} strokeWidth={2.2} color={brand.ink} />
              <Text style={[styles.dateText, !(entry.arrivalDate || entry.departureDate) && styles.pickerPlaceholder]} numberOfLines={2}>
                {startD && endD
                  ? `${formatDisplayDate(startD)} to ${formatDisplayDate(endD)}`
                  : startD
                  ? `From ${formatDisplayDate(startD)}`
                  : 'Dates (optional)'}
              </Text>
            </Pressable>
            {(entry.arrivalDate || entry.departureDate) && (
              <Pressable
                style={({ pressed }) => [styles.clearDates, pressed && styles.pressed]}
                onPress={() => handleDateChange(entry.key, null, null)}
                accessibilityRole="button" accessibilityLabel={`Clear dates for stop ${visIdx + 1}`}
              >
                <X size={18} strokeWidth={2.3} color={brand.ink} />
              </Pressable>
            )}
          </View>

          <View style={styles.tools}>
            {/* Drag handle — long-press to initiate drag */}
            <Pressable
              onLongPress={drag}
              delayLongPress={150}
              accessibilityRole="button" accessibilityLabel={`Drag to reorder stop ${visIdx + 1}${hasCity ? `, ${entry.city}` : ''}`}
              accessibilityActions={[...(visIdx > 0 ? [{ name: 'up', label: 'Move up' }] : []), ...(visIdx < visible.length - 1 ? [{ name: 'down', label: 'Move down' }] : [])]} // the same as the two arrows beside it
              onAccessibilityAction={({ nativeEvent: { actionName } }) => { if (actionName === 'up' || actionName === 'down') void handleMove(visIdx, actionName); }}
              style={styles.dragHandle}
            >
              <GripVertical size={21} strokeWidth={2.2} color={brand.secondary} />
            </Pressable>
            <View style={styles.toolsGap} />
            {/* Position arrows (accessible fallback) */}
            <Pressable
              onPress={() => handleMove(visIdx, 'up')}
              disabled={visIdx === 0}
              accessibilityRole="button" accessibilityLabel={`Move destination ${visIdx + 1} up`}
              style={({ pressed }) => [styles.tool, pressed && styles.pressed, visIdx === 0 && styles.toolOff]}
            >
              <ChevronUp size={21} strokeWidth={2.3} color={brand.ink} />
            </Pressable>
            <Pressable
              onPress={() => handleMove(visIdx, 'down')}
              disabled={visIdx === visible.length - 1}
              accessibilityRole="button" accessibilityLabel={`Move destination ${visIdx + 1} down`}
              style={({ pressed }) => [styles.tool, pressed && styles.pressed, visIdx === visible.length - 1 && styles.toolOff]}
            >
              <ChevronDown size={21} strokeWidth={2.3} color={brand.ink} />
            </Pressable>
            {/* Remove button — always shown; the row comes back if the server refused */}
            <Pressable
              onPress={() => { void handleRemove(entry.key); }}
              accessibilityRole="button" accessibilityLabel={`Remove stop ${visIdx + 1}`}
              style={({ pressed }) => [styles.tool, pressed && styles.pressed]}
              testID={`remove-dest-${visIdx}`}
            >
              <Trash2 size={19} strokeWidth={2.2} color={brand.ink} />
            </Pressable>
          </View>
        </View>
      </ScaleDecorator>
    );
  }, [busyRows, visible.length, handleMove, handleRemove, handleDateChange]);

  const calEntry = calPickerKey ? visible.find((d) => d.key === calPickerKey) ?? null : null;

  return (
    <View style={styles.container}>
      <DraggableFlatList keyboardShouldPersistTaps="handled"
        data={visible}
        keyExtractor={(item) => item.key}
        renderItem={renderItem}
        onDragEnd={handleDragEnd}
        scrollEnabled={false}
        containerStyle={styles.list}
        activationDistance={5}
      />

      {/* Add button */}
      <Pressable
        style={({ pressed }) => [styles.addBtn, pressed && styles.pressed]}
        onPress={handleAdd}
        accessibilityRole="button" accessibilityLabel="Add destination"
        testID="add-destination"
      >
        <Plus size={20} strokeWidth={2.4} color={brand.paper} />
        <Text style={styles.addBtnText}>Add stop</Text>
      </Pressable>

      {/* §24 Paste Intelligence (GII-F08): a list, a map link or coordinates,
          reviewed before anything is added. */}
      <Pressable
        style={({ pressed }) => [styles.pasteBtn, pressed && styles.pressed]}
        onPress={() => setPasteOpen(true)}
        accessibilityRole="button"
        accessibilityLabel="Paste a list, map link or coordinates"
        testID="paste-destinations"
      >
        <ClipboardPaste size={19} strokeWidth={2.2} color={brand.ink} />
        <Text style={styles.pasteBtnText}>Paste a list, link or coordinates</Text>
      </Pressable>
      <PasteReviewSheet
        visible={pasteOpen}
        context="trip_destination"
        fieldId="trip.destination"
        noun="stop"
        onClose={() => setPasteOpen(false)}
        onConfirm={handlePasteConfirm}
        renderInputAccessory={(append) => (
          <VoiceDictationButton fieldId="trip.destination" context="trip_destination" onTranscript={append} />
        )}
      />

      {/* Single place picker for all rows */}
      <GlobalPlacePicker
        visible={placePickerKey !== null}
        title="Choose city"
        allowGPS={false}
        usedFor="trip_destination"
        onSelect={(place) => placePickerKey && handlePlaceSelect(placePickerKey, place)}
        onClose={() => setPlacePickerKey(null)}
      />

      {/* Single calendar picker for all rows */}
      {calEntry && (
        <GlobalCalendarPicker
          mode="range"
          visible
          value={{ start: calEntry.arrivalDate ?? null, end: calEntry.departureDate ?? null }}
          allowPast
          onConfirm={({ start, end }) => handleDateChange(calEntry.key, start, end)}
          onCancel={() => setCalPickerKey(null)}
          title="Stop Dates"
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 10 },
  list: { gap: 10 },
  pressed: { opacity: 0.8, transform: [{ scale: 0.975 }] },
  row: { backgroundColor: brand.soft, borderRadius: corner.tile, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 10, marginBottom: 10 },
  // Lifted off the list while it is dragged.
  rowActive: { backgroundColor: brand.tint },
  rowHead: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  number: { ...voice.code, minWidth: 26, color: brand.ink, fontVariant: ['tabular-nums'] },
  pickerField: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52 },
  pickerText: { ...voice.card, flex: 1, color: brand.ink },
  pickerPlaceholder: { color: brand.secondary },
  datePicker: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  dateOpen: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 },
  dateText: { flex: 1, fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
  clearDates: { width: avatar.s44, height: avatar.s44, alignItems: 'center', justifyContent: 'center' },
  tools: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4 },
  toolsGap: { flex: 1 },
  dragHandle: { width: avatar.s44, height: avatar.s44, marginLeft: -12, alignItems: 'center', justifyContent: 'center', cursor: 'grab' } as any,
  tool: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: brand.paper, alignItems: 'center', justifyContent: 'center' },
  toolOff: { opacity: 0.4 },
  addBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, minHeight: 54, borderRadius: 27, backgroundColor: brand.ink, paddingHorizontal: 20, paddingVertical: 14 },
  addBtnText: { ...voice.button, color: brand.paper },
  pasteBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, minHeight: 48, paddingHorizontal: 12, paddingVertical: 8 },
  pasteBtnText: { ...voice.button, fontSize: 15, color: brand.ink, flexShrink: 1, textAlign: 'center' },
});
