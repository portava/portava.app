/**
 * Create reminder — /reminders/new
 *
 * Optional query params let a contextual "Remind me" entry point on another
 * screen preselect an attachment without the user re-picking it here:
 *   targetType=trip|plan_item|saved_place, targetId, tripId (plan_item only), targetLabel
 * With no params the screen defaults to a freeform "custom" reminder and lets
 * the user optionally attach it to a trip, plan item, or saved place.
 *
 * Absolute-instant semantics: the date + time fields the user picks are
 * combined into one fixed Date and stored as an ISO string. That instant
 * never recomputes later — see src/services/reminders.ts.
 */
import { RouteBackButton, returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import React, { useCallback, useEffect, useState } from 'react';
import {
  View, Text, Pressable, StyleSheet, ActivityIndicator, Alert, TextInput,
} from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BellPlus, MapPin } from 'lucide-react-native';
import { KeyboardSafeView } from '../../src/components/ui/KeyboardSafeView.tsx'; import { sayReminderHasNoAlert } from '../../src/lib/reminderWithoutAlert.ts';
import { DatePickerField } from '../../src/components/DateTimePickerField';
import { ReminderSession } from '../../src/components/ReminderSession.tsx';
import { useSession } from '../../src/context/SessionContext';
import { FieldInput, choice, field } from '../../src/components/ui/formKit.tsx';
import { FrontStatusBar } from '../../src/components/ui/FrontStatusBar.tsx';
import { REMINDER_ICON, REMINDER_SIDE, ReminderBar, ReminderDock, look } from '../../src/components/reminderLook.tsx';
import { brand, corner, voice } from '../../src/theme/brand.ts';
import { createReminder, type ReminderTargetType } from '../../src/services/reminders.ts';
import { listMyTrips, type TripRow } from '../../src/services/trips.ts';
import { fetchTripPlan } from '../../src/features/trips/planning/tripPlan.ts';
import type { TripPlanItem } from '../../src/types/models.ts';
import { listSaved, type BookmarkedPlace } from '../../src/services/discoveryBookmarks.ts';
import { loadSavedPlaces } from '../../src/services/savedPlaces.ts';
import { webState } from '../../src/lib/spokenOnWeb.ts';

const TARGET_TYPES: Array<{ type: ReminderTargetType; label: string }> = [
  { type: 'custom', label: 'Nothing' },
  { type: 'trip', label: 'Trip' },
  { type: 'plan_item', label: 'Plan item' },
  { type: 'saved_place', label: 'Saved place' },
];

function combineDateAndTime(date: Date, time: Date): Date {
  const combined = new Date(date);
  combined.setHours(time.getHours(), time.getMinutes(), 0, 0);
  return combined;
}

export default function NewReminderScreen() {
  return <ReminderSession>{current => <OpenedScreen current={current} />}</ReminderSession>;
}

function OpenedScreen({ current }: { current: () => boolean }) {
  const insets = useSafeAreaInsets();
  const { isAuthed, configured } = useSession();
  const params = useLocalSearchParams<{
    targetType?: string; targetId?: string; tripId?: string; targetLabel?: string; savedPlaceKind?: string;
  }>();

  const presetTargetType = (params.targetType as ReminderTargetType | undefined) ?? null;

  const [targetType, setTargetType] = useState<ReminderTargetType>(presetTargetType ?? 'custom');
  const [targetId, setTargetId] = useState<string | null>(params.targetId ?? null);
  const [tripId, setTripId] = useState<string | null>(params.tripId ?? null);
  const [savedPlaceKind, setSavedPlaceKind] = useState<'hidden_gem' | 'place' | undefined>(
    params.savedPlaceKind === 'hidden_gem' || params.savedPlaceKind === 'place' ? params.savedPlaceKind : undefined);
  const [targetLabel, setTargetLabel] = useState<string | null>(params.targetLabel ?? null);

  const [title, setTitle] = useState(params.targetLabel ?? '');
  /** The title follows what is chosen until somebody writes their own. */
  const nameAfter = (name: string) => { if (!title.trim() || title === targetLabel) setTitle(name); };
  const [note, setNote] = useState('');
  const [date, setDate] = useState<Date | null>(null);
  const [time, setTime] = useState<Date | null>(null);
  const [saving, setSaving] = useState(false);

  // ── Attachment pickers (only loaded when relevant) ────────────────────────
  const [trips, setTrips] = useState<TripRow[]>([]);
  const [tripsLoading, setTripsLoading] = useState(false);
  const [tripsUnread, setTripsUnread] = useState(false);
  const [planItems, setPlanItems] = useState<TripPlanItem[]>([]);
  const [planItemsLoading, setPlanItemsLoading] = useState(false);
  const [planUnread, setPlanUnread] = useState(false);
  const [places, setPlaces] = useState<BookmarkedPlace[]>([]);
  const [placesLoading, setPlacesLoading] = useState(false);
  const [placesUnread, setPlacesUnread] = useState(false);

  const locked = !!presetTargetType; // came in preselected from a contextual entry point

  const loadTrips = useCallback(() => {
    setTripsLoading(true);
    listMyTrips()
      .then((rows) => { setTrips(rows); setTripsUnread(false); }, () => setTripsUnread(true))
      .finally(() => setTripsLoading(false));
  }, []);

  const loadPlaces = useCallback(() => {
    setPlacesLoading(true);
    // listSaved falls back to what this device holds and never says that it could not read the rest.
    // So an empty answer counts as "none" only when the saved places page's own reading agrees.
    const none = async () => {
      const read = await loadSavedPlaces();
      return (read.state === 'ready' || read.state === 'partial') && !read.unavailableSources.includes('wishlist')
        && !read.places.some((place) => place.sources.includes('wishlist'));
    };
    listSaved()
      .then(async (rows) => { const unread = rows.length === 0 && !(await none()); setPlaces(rows); setPlacesUnread(unread); })
      .catch(() => { setPlaces([]); setPlacesUnread(true); })
      .finally(() => setPlacesLoading(false));
  }, []);

  useEffect(() => {
    if (!current() || locked) return;
    if (targetType === 'trip' || targetType === 'plan_item') loadTrips();
    if (targetType === 'saved_place') loadPlaces();
  }, [targetType, locked, current, loadTrips, loadPlaces]);

  const loadPlanItems = useCallback((forTripId: string) => {
    setPlanItemsLoading(true);
    fetchTripPlan(forTripId)
      .then((res) => { setPlanItems(res.items ?? []); setPlanUnread(false); })
      .catch(() => { setPlanItems([]); setPlanUnread(true); })
      .finally(() => setPlanItemsLoading(false));
  }, []);

  function selectTargetType(newType: ReminderTargetType) {
    setTargetType(newType);
    if (title === targetLabel) setTitle('');
    setTargetId(null);
    setTripId(null);
    setTargetLabel(null);
    setSavedPlaceKind(undefined);
    setPlanItems([]);
  }

  function selectTrip(trip: TripRow) {
    setTripId(trip.id);
    if (targetType === 'trip') {
      setTargetId(trip.id);
      setTargetLabel(trip.title);
      nameAfter(trip.title);
    } else {
      // plan_item: picking the trip just scopes the plan-item list next.
      setTargetId(null);
      loadPlanItems(trip.id);
    }
  }

  function selectPlanItem(item: TripPlanItem) {
    setTargetId(item.id);
    setTargetLabel(item.title);
    nameAfter(item.title);
  }

  function selectPlace(place: BookmarkedPlace) {
    setTargetId(place.id);
    setSavedPlaceKind(place.type === 'hidden_gem' ? 'hidden_gem' : 'place');
    setTargetLabel(place.name);
    nameAfter(place.name);
  }

  const creating = React.useRef(false);
  async function handleCreate() {
    if (!current() || saving || creating.current) return;
    if (!title.trim()) {
      Alert.alert('Add a title', 'Give this reminder a title first.');
      return;
    }
    if (!date || !time) {
      Alert.alert('Pick a date and time', 'Choose when you want to be reminded.');
      return;
    }
    const remindAt = combineDateAndTime(date, time);
    if (remindAt.getTime() <= Date.now()) {
      Alert.alert('That time has passed', 'Pick a date and time in the future.');
      return;
    }
    if (targetType === 'plan_item' && !tripId) {
      Alert.alert('Pick a trip', 'Choose the trip that the plan item is in.');
      return;
    }
    if (targetType !== 'custom' && !targetId) {
      Alert.alert(targetType === 'saved_place' ? 'Pick a place' : targetType === 'trip' ? 'Pick a trip' : 'Pick a plan item', `Choose the ${targetType === 'trip' ? 'trip' : targetType === 'plan_item' ? 'plan item' : 'saved place'} that this reminder belongs to.`);
      return;
    }

    creating.current = true;
    setSaving(true);
    try {
      const saved = await createReminder({
        title: title.trim(),
        note: note.trim() || null,
        remindAt: remindAt.toISOString(),
        targetType,
        targetId,
        tripId: targetType === 'plan_item' ? tripId : null,
        targetLabel,
        ...(savedPlaceKind ? { savedPlaceKind } : {}),
      });
      if (!current()) return;
      if (!saved.notificationId) {
        await sayReminderHasNoAlert(current); // it stays above the list this page goes back to
        if (!current()) return;
      }
      returnToPreviousScreen('/reminders');
    } catch {
      creating.current = false;
      if (current()) {
        setSaving(false);
        Alert.alert('Could not create reminder', 'Check your reminders before trying again.');
      }
    }
  }

  if (!configured || !isAuthed) {
    return (
      <View style={[look.page, look.middle, { paddingTop: insets.top }]}>
        <Text style={look.lead}>Sign in to create reminders.</Text>
        <View><RouteBackButton fallback="/" /></View>
      </View>
    );
  }

  const attached = TARGET_TYPES.find((tt) => tt.type === targetType), AttachedIcon = REMINDER_ICON[targetType] ?? REMINDER_ICON.custom;
  return (
    <View style={look.page}>
      <FrontStatusBar style="light" />
      <ReminderBar title="New reminder" onBack={() => returnToPreviousScreen('/reminders')} />

      <KeyboardSafeView style={styles.kav} contentContainerStyle={styles.scrollContent}>
        {/* What, and when: the two things a reminder needs, on ink and first. */}
        <View style={styles.sky}>
          <View style={[look.column, styles.skyIn]}>
            <TextInput
              style={styles.title}
              value={title}
              onChangeText={(words) => setTitle(words.replace(/\n+/g, ' '))}
              placeholder="What's this reminder for?" accessibilityLabel="Title"
              placeholderTextColor={brand.onInk}
              selectionColor={brand.orange}
              multiline submitBehavior="blurAndSubmit"
            />
            <View style={styles.pair}>
              <View style={styles.half}>
                <Text style={styles.onInkLabel}>Date</Text>
                <DatePickerField label="Date" value={date} onChange={setDate} minimumDate={new Date()} placeholder="Pick a date" mode="date" />
              </View>
              <View style={styles.half}>
                <Text style={styles.onInkLabel}>Time</Text>
                <DatePickerField label="Time" value={time} onChange={setTime} placeholder="Pick a time" mode="time" />
              </View>
            </View>
          </View>
        </View>

        <View style={[look.column, styles.body]}>
        {/* Target type selector */}
        <View style={styles.group}>
          <Text style={styles.section}>What does it belong to?</Text>
          {locked ? (
            <View style={styles.lockedTarget}>
              <AttachedIcon size={24} strokeWidth={2.1} color={brand.ink} />
              <Text style={styles.lockedTargetText}>{attached?.label}: {targetLabel}</Text>
            </View>
          ) : (
            <View style={styles.typeRow}>
              {TARGET_TYPES.map(({ type, label }) => {
                const active = targetType === type, Icon = REMINDER_ICON[type];
                return (
                  <Pressable
                    key={type}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }} {...webState({ selected: active })}
                    style={({ pressed }) => [choice.tile, styles.type, active && choice.on, pressed && choice.pressed]}
                    onPress={() => selectTargetType(type)}
                  >
                    <Icon size={23} strokeWidth={2.1} color={active ? brand.paper : brand.ink} />
                    <Text style={[styles.typeText, active && choice.textOn]}>{label}</Text>
                  </Pressable>
                );
              })}
            </View>
          )}
        </View>

        {/* Trip picker (trip + plan_item types) */}
        {!locked && (targetType === 'trip' || targetType === 'plan_item') && (
          <View style={styles.group}>
            <Text style={field.label}>{targetType === 'trip' ? 'Which trip?' : 'Which trip is the plan item in?'}</Text>
            {tripsLoading ? (
              <ActivityIndicator style={styles.wait} color={brand.ink} />
            ) : trips.length === 0 && tripsUnread ? (
              <Unread words="Your trips could not be loaded. Tap to try again." onPress={loadTrips} />
            ) : trips.length === 0 ? (
              <Text style={look.quiet}>No trips yet.</Text>
            ) : (
              <View style={choice.row}>
                {trips.map((trip) => <Pick key={trip.id} name={trip.title} on={tripId === trip.id} onPress={() => selectTrip(trip)} />)}
              </View>
            )}
          </View>
        )}

        {/* Plan item picker (only once a trip is chosen) */}
        {!locked && targetType === 'plan_item' && tripId && (
          <View style={styles.group}>
            <Text style={field.label}>Which plan item?</Text>
            {planItemsLoading ? (
              <ActivityIndicator style={styles.wait} color={brand.ink} />
            ) : planUnread ? (
              <Unread words="The plan could not be loaded. Tap to try again." onPress={() => loadPlanItems(tripId)} />
            ) : planItems.length === 0 ? (
              <Text style={look.quiet}>No plan items in this trip yet.</Text>
            ) : (
              <View style={choice.row}>
                {planItems.map((item) => <Pick key={item.id} name={item.title} on={targetId === item.id} onPress={() => selectPlanItem(item)} />)}
              </View>
            )}
          </View>
        )}

        {/* Saved place picker */}
        {!locked && targetType === 'saved_place' && (
          <View style={styles.group}>
            <Text style={field.label}>Which saved place?</Text>
            {placesLoading ? (
              <ActivityIndicator style={styles.wait} color={brand.ink} />
            ) : placesUnread ? (
              <Unread words="Your saved places could not be loaded. Tap to try again." onPress={loadPlaces} />
            ) : places.length === 0 ? (
              <Text style={look.quiet}>No saved places yet.</Text>
            ) : (
              <View style={choice.row}>
                {places.map((place) => <Pick key={place.id} name={place.name} pin on={targetId === place.id} onPress={() => selectPlace(place)} />)}
              </View>
            )}
          </View>
        )}

        {/* Note */}
        <View style={styles.group}>
          <Text style={styles.section}>Note (optional)</Text>
          <FieldInput
            value={note}
            onChangeText={setNote}
            placeholder="Any extra detail" accessibilityLabel="Note (optional)"
            multiline
          />
        </View>
        <Text style={look.quiet}>
          This reminder is kept on this device only. Alerts hide your title and notes. Reinstalling the app removes your reminders.
        </Text>
        </View>
      </KeyboardSafeView>
      <ReminderDock label="Create reminder" icon={BellPlus} busy={saving} onPress={handleCreate} />
    </View>
  );
}

/** One thing to attach the reminder to. */
function Pick({ name, on, pin, onPress }: { name: string; on: boolean; pin?: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected: on }} {...webState({ selected: on })} onPress={onPress}
      style={({ pressed }) => [choice.chip, styles.pick, on && choice.on, pressed && choice.pressed]}>
      {pin ? <MapPin size={17} strokeWidth={2.2} color={on ? brand.paper : brand.ink} /> : null}
      <Text style={[choice.text, styles.pickText, on && choice.textOn]} numberOfLines={2}>{name}</Text>
    </Pressable>
  );
}

/** A list that could not be read. The whole band asks again. */
function Unread({ words, onPress }: { words: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.unread, pressed && look.pressed]}>
      <Text style={styles.unreadText}>{words}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  kav: { flex: 1 },
  scrollContent: { flexGrow: 1, paddingBottom: 28 },
  sky: { backgroundColor: brand.ink, borderBottomLeftRadius: corner.card + 8, borderBottomRightRadius: corner.card + 8 },
  skyIn: { paddingHorizontal: REMINDER_SIDE, paddingTop: 14, paddingBottom: 26, gap: 20 },
  title: { minHeight: 92, padding: 0, fontSize: 34, lineHeight: 40, fontWeight: '900', letterSpacing: -1.4, color: brand.paper, textAlignVertical: 'top' },
  onInkLabel: { ...StyleSheet.flatten(field.label), color: brand.onInk },
  pair: { flexDirection: 'row', flexWrap: 'wrap', gap: 14 },
  half: { flexGrow: 1, flexBasis: 150, gap: 9 },

  body: { paddingHorizontal: REMINDER_SIDE, paddingTop: 26, gap: 28 },
  group: { gap: 13 },
  section: { ...voice.card, color: brand.ink },
  typeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  type: { flexGrow: 1, flexBasis: '45%', minHeight: 88, gap: 9 },
  typeText: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  lockedTarget: { flexDirection: 'row', alignItems: 'center', gap: 13, minHeight: 68, backgroundColor: brand.soft, borderRadius: corner.ticket, paddingHorizontal: 18, paddingVertical: 16 },
  lockedTargetText: { ...voice.card, flex: 1, color: brand.ink },
  pick: { maxWidth: '100%', minHeight: 48 },
  pickText: { flexShrink: 1 },
  wait: { alignSelf: 'flex-start', minHeight: 48 },
  unread: { minHeight: 54, borderRadius: 20, backgroundColor: brand.tint, paddingHorizontal: 18, paddingVertical: 15, justifyContent: 'center' },
  unreadText: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
});
