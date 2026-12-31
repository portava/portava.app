/**
 * Events list screen — /events/list
 *
 * Shows upcoming public events filterable by city/status, as rows with the
 * photo and the day. Each row has an inline RSVP action.
 * Distinct from the tab discovery screen (/(tabs)/events) which shows
 * horizontal sections, date presets, and category rows.
 */
import { fromEvent, isHiddenCard, useHiddenChoices } from '../../src/services/hiddenChoices';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, ScrollView, Pressable,
  StyleSheet, RefreshControl, TextInput, Alert,
} from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Plus, Search, CalendarX, X } from 'lucide-react-native';
import {
  listEvents, rsvpEvent, saveEvent, unsaveEvent,
  type EventListItem, type EventState,
} from '../../src/services/events';
import {
  todayRange, tomorrowRange, weekendRange, next7Range, upcomingRange,
} from '../../src/lib/eventDateTime';
import { EventDiscoveryCard } from '../../src/components/EventDiscoveryCard';
import { EventComposerSheet } from '../../src/components/EventComposerSheet';
import { PAGE_EDGE, PillButton } from '../../src/components/events/EventKit';
import { ListFault, ListPage, ListWaiting } from '../../src/components/events/ListKit';
import { EmptyState } from '../../src/components/ui/EmptyState';
import { useSession } from '../../src/context/SessionContext';
import { useOneAtATime } from '../../src/hooks/useOneAtATime';
import { notDone } from '../../src/lib/notDone';
import { brand } from '../../src/theme/brand';
import { color } from '../../src/theme/tokens';
import { usePlainBottomInset } from '../../src/hooks/useBottomInset'; import { errorCopy } from '../../src/lib/errorCopy';
import { webState } from '../../src/lib/spokenOnWeb';

type DatePreset = 'all' | 'today' | 'tomorrow' | 'weekend' | 'next7';

const DATE_PRESET_LABELS: Record<DatePreset, string> = {
  all:      'Any time',
  today:    'Today',
  tomorrow: 'Tomorrow',
  weekend:  'This Weekend',
  next7:    'Next 7 Days',
};

function datePresetToRange(preset: DatePreset): { dateFrom?: string; dateTo?: string } {
  if (preset === 'today')    return todayRange();
  if (preset === 'tomorrow') return tomorrowRange();
  if (preset === 'weekend')  return weekendRange();
  if (preset === 'next7')    return next7Range();
  return upcomingRange();
}

const STATES: { key: EventState | 'all'; label: string }[] = [
  { key: 'open',    label: 'Open' },
  { key: 'started', label: 'Happening now' },
  { key: 'all',     label: 'All' },
];

export default function EventsScreen() {
  const plainInset = usePlainBottomInset();
  const insets = useSafeAreaInsets();
  const { isAuthed, configured, userId } = useSession();
  const params = useLocalSearchParams<{ datePreset?: string; city?: string }>();

  const initialDatePreset = (params.datePreset as DatePreset | undefined) ?? 'all';
  const initialCity = params.city ?? '';

  const [found, setEvents] = useState<EventListItem[]>([]);
  const hidden = useHiddenChoices();
  const events = found.filter((ev) => !!ev.myRsvp || ev.hostId === userId || !isHiddenCard(hidden, fromEvent(ev)));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [stateFilter, setStateFilter] = useState<EventState | 'all'>('open');
  const [cityFilter, setCityFilter] = useState(initialCity.trim());
  const [cityInput, setCityInput] = useState(initialCity);
  const [datePreset, setDatePreset] = useState<DatePreset>(initialDatePreset);
  const [showCreate, setShowCreate] = useState(false);

  // One search when the typing pauses, not one for every letter.
  useEffect(() => {
    const pause = setTimeout(() => setCityFilter(cityInput.trim()), 400);
    return () => clearTimeout(pause);
  }, [cityInput]);

  const asked = useRef(0);
  const load = useCallback(async () => {
    if (!configured || !isAuthed) { setLoading(false); return; }
    const turn = ++asked.current; // an answer for an earlier city or filter must not replace a later one
    setLoading(true);
    setError(null);
    const dateRange = datePresetToRange(datePreset);
    const res = await listEvents({
      ...dateRange,
      state: stateFilter,
      city: cityFilter || undefined,
      limit: 30,
    });
    if (turn !== asked.current) return;
    if (!res.ok) setError(errorCopy(res.message, 'Failed to load events'));
    else setEvents(res.data?.events ?? []);
    setLoading(false);
  }, [configured, isAuthed, stateFilter, cityFilter, datePreset]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const rsvpingLockRef = useRef<Set<string>>(new Set());

  async function handleRsvp(eventId: string, status: 'going' | 'maybe' | 'interested' | 'cant_go') {
    if (rsvpingLockRef.current.has(eventId)) return;
    rsvpingLockRef.current.add(eventId);
    try {
      const res = await rsvpEvent(eventId, status);
      if (!res.ok) {
        // A full event, an approval-only event or an age/trust gate answers with
        // a refusal; the button used to stay as it was with nothing said.
        Alert.alert("Couldn't RSVP", errorCopy(res.message, 'Please open the event and try again.'));
        return;
      }
      if (res.data && (res.data as { status?: string }).status === 'waitlisted') {
        Alert.alert('Added to the waitlist', errorCopy((res.data as { message?: string }).message, 'This event is full. You will be told if a place opens up.'));
        return;
      }
      setEvents((prev) => prev.map((e) => e.id === eventId ? { ...e, myRsvp: status } : e));
    } finally {
      rsvpingLockRef.current.delete(eventId);
    }
  }

  // Shown only where the server could read whether it is saved.
  const saveOnce = useOneAtATime();
  const toggleSave = (ev: EventListItem) => void saveOnce(async () => {
    const saved = ev.isSaved === true;
    const mark = (isSaved: boolean) => setEvents((prev) => prev.map((e) => (e.id === ev.id ? { ...e, isSaved } : e)));
    mark(!saved);
    const res = await (saved ? unsaveEvent(ev.id) : saveEvent(ev.id)).catch(() => null);
    if (res?.ok) return;
    mark(saved);
    notDone(saved ? 'take this event off your saved ones' : 'save this event', res?.message);
  });

  return (
    <>
      <ListPage
        top={insets.top}
        bottom={plainInset}
        onBack={() => returnToPreviousScreen('/(tabs)/events')}
        lead={cityFilter ? 'Events in' : 'Upcoming'}
        accent={cityFilter || 'events'}
        actions={<PillButton small tone="ink" icon={Plus} label="Create" onPress={() => setShowCreate(true)} />}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={loading} onRefresh={load} tintColor={brand.orange} />}
      >
        {/* Filters */}
        <View style={styles.filters}>
          <View style={styles.searchBox}>
            <Search size={20} color={brand.ink} strokeWidth={2.3} />
            <TextInput
              style={styles.searchInput}
              placeholder="City…" accessibilityLabel="City"
              placeholderTextColor={color.muteStrong}
              value={cityInput}
              onChangeText={setCityInput}
              onSubmitEditing={() => setCityFilter(cityInput.trim())}
              returnKeyType="search"
            />
          </View>

          {/* Date preset chips */}
          <ScrollView keyboardShouldPersistTaps="handled"
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.chips}
            contentContainerStyle={styles.chipsContent}
          >
            {(Object.keys(DATE_PRESET_LABELS) as DatePreset[]).map((preset) => {
              const active = datePreset === preset;
              return (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: Boolean(active) }} {...webState({ selected: Boolean(active) })}
                  key={preset}
                  style={({ pressed }) => [styles.chip, active && styles.chipActive, pressed && styles.pressed]}
                  onPress={() => setDatePreset(active && preset !== 'all' ? 'all' : preset)}
                >
                  <Text style={[styles.chipText, active && styles.chipTextActive]}>
                    {DATE_PRESET_LABELS[preset]}
                  </Text>
                  {active && preset !== 'all' && <X size={16} color={brand.paper} strokeWidth={2.5} />}
                </Pressable>
              );
            })}
          </ScrollView>

          {/* Status: words, the chosen one underlined in orange */}
          <View style={styles.states}>
            {STATES.map((s) => (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: Boolean(stateFilter === s.key) }} {...webState({ selected: stateFilter === s.key })}
                key={s.key}
                style={({ pressed }) => [styles.state, pressed && styles.pressed]}
                onPress={() => setStateFilter(s.key)}
              >
                <Text style={[styles.stateText, stateFilter === s.key && styles.stateTextActive]}>
                  {s.label}
                </Text>
                <View style={[styles.stateLine, stateFilter === s.key && styles.stateLineActive]} />
              </Pressable>
            ))}
          </View>
        </View>

        {/* Content */}
        {loading ? (
          <ListWaiting />
        ) : error ? (
          <ListFault onRetry={load}>{error}</ListFault>
        ) : events.length === 0 ? (
          <View style={styles.empty}>
            <EmptyState
              icon={CalendarX}
              title="No events found"
              description="Try a different city or filter, or create your own event."
              primaryAction={{ label: 'Create an event', onPress: () => setShowCreate(true) }}
            />
          </View>
        ) : events.map((ev) => (
          <EventDiscoveryCard
            key={ev.id}
            event={ev}
            onRsvp={(status) => handleRsvp(ev.id, status)}
            onPress={() => router.push(`/event/${ev.id}` as any)}
            onHostPress={(hostId) => router.push(`/u/${encodeURIComponent(ev.hostHandle || hostId)}` as any)}
            isSaved={ev.isSaved === true}
            onToggleSave={typeof ev.isSaved === 'boolean' ? () => toggleSave(ev) : undefined}
          />
        ))}
      </ListPage>

      {showCreate && (
        <EventComposerSheet
          onDismiss={() => setShowCreate(false)}
          onCreated={(ev) => {
            setShowCreate(false);
            router.push(`/event/${ev.id}` as any);
          }}
        />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  pressed:      { transform: [{ scale: 0.975 }], opacity: 0.88 },
  filters:      { gap: 12, marginTop: -6 },
  searchBox:    { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: color.haze, borderRadius: 28, paddingHorizontal: 20, minHeight: 56 },
  searchInput:  { flex: 1, minWidth: 0, minHeight: 56, fontSize: 18, fontWeight: '600', letterSpacing: -0.35, color: brand.ink },
  // The chips run to the edge of the screen
  chips:        { flexGrow: 0, marginHorizontal: -PAGE_EDGE },
  chipsContent: { paddingHorizontal: PAGE_EDGE, gap: 8, alignItems: 'center' },
  chip:         { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 17, borderRadius: 22, backgroundColor: brand.soft },
  chipActive:   { backgroundColor: brand.ink },
  chipText:     { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  chipTextActive:{ color: brand.paper },
  states:       { flexDirection: 'row', flexWrap: 'wrap', columnGap: 22 },
  state:        { minHeight: 44, justifyContent: 'center', gap: 4 },
  stateText:    { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.secondary },
  stateTextActive:{ color: brand.ink, fontWeight: '800' },
  stateLine:    { height: 4, borderRadius: 2 },
  stateLineActive:{ backgroundColor: brand.orange },
  empty:        { marginHorizontal: -PAGE_EDGE },
});
