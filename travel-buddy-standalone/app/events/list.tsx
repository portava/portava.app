/**
 * Events list screen — /events/list
 *
 * Shows upcoming public events filterable by city/status.
 * Each card has inline RSVP action.
 * Distinct from the tab discovery screen (/(tabs)/events) which shows
 * horizontal sections, date presets, and category rows.
 */
import { fromEvent, isHiddenCard, useHiddenChoices } from '../../src/services/hiddenChoices';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, ScrollView, Pressable, ActivityIndicator,
  StyleSheet, RefreshControl, TextInput, Alert,
} from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Plus, Search, CalendarX, X } from 'lucide-react-native'; import { ArrowLeft } from '../../src/components/icons/directional';
import {
  listEvents, rsvpEvent, saveEvent, unsaveEvent,
  type EventListItem, type EventState,
} from '../../src/services/events';
import {
  todayRange, tomorrowRange, weekendRange, next7Range, upcomingRange,
} from '../../src/lib/eventDateTime';
import { EventDiscoveryCard } from '../../src/components/EventDiscoveryCard';
import { EventComposerSheet } from '../../src/components/EventComposerSheet';
import { useSession } from '../../src/context/SessionContext';
import { useOneAtATime } from '../../src/hooks/useOneAtATime';
import { notDone } from '../../src/lib/notDone';
import { color, space, radius, type as t, shadow } from '../../src/theme/tokens';
import { usePlainBottomInset } from '../../src/hooks/useBottomInset'; import { errorCopy } from '../../src/lib/errorCopy'; import { dayWord, tr } from '../../src/i18n/index.ts';

type DatePreset = 'all' | 'today' | 'tomorrow' | 'weekend' | 'next7';

const DATE_PRESET_LABELS: Record<DatePreset, string> = {
  all:      tr('events.anyTime'),
  today:    dayWord(0),
  tomorrow: dayWord(1),
  weekend:  tr('events.thisWeekend'),
  next7:    tr('events.next7Days2'),
};

function datePresetToRange(preset: DatePreset): { dateFrom?: string; dateTo?: string } {
  if (preset === 'today')    return todayRange();
  if (preset === 'tomorrow') return tomorrowRange();
  if (preset === 'weekend')  return weekendRange();
  if (preset === 'next7')    return next7Range();
  return upcomingRange();
}

const STATES: { key: EventState | 'all'; label: string }[] = [
  { key: 'open',    label: tr('events.open') },
  { key: 'started', label: tr('events.happeningNow') },
  { key: 'all',     label: tr('common.all') },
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
    if (!res.ok) setError(errorCopy(res.message, tr('events.failedToLoadEvents')));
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
        Alert.alert(tr('events.couldntRsvp'), errorCopy(res.message, tr('events.pleaseOpenEventTryAgain')));
        return;
      }
      if (res.data && (res.data as { status?: string }).status === 'waitlisted') {
        Alert.alert(tr('events.addedToTheWaitlist'), errorCopy((res.data as { message?: string }).message, tr('events.thisEventFullWillToldIfPlace')));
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
    <View style={[styles.container, { paddingTop: insets.top }]}>
      {/* Header */}
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} style={styles.backBtn} onPress={() => router.back()} hitSlop={8}>
          <ArrowLeft size={22} color={color.ink} />
        </Pressable>
        <Text style={styles.headerTitle}>{tr('events.events')}</Text>
        <Pressable style={styles.createBtn} onPress={() => setShowCreate(true)}>
          <Plus size={16} color={color.onInk} />
          <Text style={styles.createBtnText}>{tr('common.create')}</Text>
        </Pressable>
      </View>

      {/* Filters */}
      <View style={styles.filterRow}>
        <View style={styles.searchBox}>
          <Search size={14} color={color.mute} />
          <TextInput
            style={styles.searchInput}
            placeholder={tr('events.city')}
            placeholderTextColor={color.faint}
            value={cityInput}
            onChangeText={setCityInput}
            onSubmitEditing={() => setCityFilter(cityInput.trim())}
            returnKeyType="search"
          />
        </View>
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
              accessibilityState={{ selected: Boolean(active) }}
              key={preset}
              style={[styles.chip, active && styles.chipActive]}
              onPress={() => setDatePreset(active && preset !== 'all' ? 'all' : preset)}
            >
              {active && preset !== 'all' && (
                <X size={11} color={color.onInk} style={styles.chipIcon} />
              )}
              <Text style={[styles.chipText, active && styles.chipTextActive]}>
                {DATE_PRESET_LABELS[preset]}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {/* Status pills */}
      <ScrollView keyboardShouldPersistTaps="handled"
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.pills}
        contentContainerStyle={styles.pillsContent}
      >
        {STATES.map((s) => (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: Boolean(stateFilter === s.key) }}
            key={s.key}
            style={[styles.pill, stateFilter === s.key && styles.pillActive]}
            onPress={() => setStateFilter(s.key)}
          >
            <Text style={[styles.pillText, stateFilter === s.key && styles.pillTextActive]}>
              {s.label}
            </Text>
          </Pressable>
        ))}
      </ScrollView>

      {/* Content */}
      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={color.signal} />
        </View>
      ) : error ? (
        <View style={styles.center}>
          <Text style={styles.errorText}>{error}</Text>
          <Pressable onPress={load} style={styles.retryBtn}>
            <Text style={styles.retryText}>{tr('common.retry')}</Text>
          </Pressable>
        </View>
      ) : events.length === 0 ? (
        <View style={styles.emptyState}>
          <CalendarX size={40} color={color.faint} />
          <Text style={styles.emptyTitle}>{tr('events.noEventsFound')}</Text>
          <Text style={styles.emptySub}>
            {tr('events.tryDifferentCityFilterCreateOwnEvent')}
          </Text>
          <Pressable style={styles.emptyBtn} onPress={() => setShowCreate(true)}>
            <Plus size={16} color={color.onInk} />
            <Text style={styles.emptyBtnText}>{tr('events.createAnEvent')}</Text>
          </Pressable>
        </View>
      ) : (
        <ScrollView keyboardShouldPersistTaps="handled"
          contentContainerStyle={[styles.list, { paddingBottom: plainInset }]}
          refreshControl={<RefreshControl refreshing={loading} onRefresh={load} tintColor={color.signal} />}
        >
          {events.map((ev) => (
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
        </ScrollView>
      )}

      {showCreate && (
        <EventComposerSheet
          onDismiss={() => setShowCreate(false)}
          onCreated={(ev) => {
            setShowCreate(false);
            router.push(`/event/${ev.id}` as any);
          }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container:    { flex: 1, backgroundColor: color.paper },
  header:       { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: space.md, borderBottomWidth: 1, borderBottomColor: color.haze, backgroundColor: color.paperRaised, gap: space.md },
  backBtn:      { padding: 4 },
  headerTitle:  { ...t.title, color: color.ink, fontWeight: '800', flex: 1 },
  createBtn:    { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: color.ink, paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.pill },
  createBtnText:{ ...t.small, color: color.onInk, fontWeight: '700' },
  filterRow:    { paddingHorizontal: space.lg, paddingTop: space.md, paddingBottom: space.sm },
  searchBox:    { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: color.haze, borderRadius: radius.md, paddingHorizontal: space.md, height: 38 },
  searchInput:  { flex: 1, ...t.body, lineHeight: undefined, minHeight: 22, color: color.ink },
  pills:        { maxHeight: 48, flexShrink: 0, marginTop: space.xs, marginBottom: space.sm },
  pillsContent: { paddingHorizontal: space.lg, gap: space.sm, alignItems: 'center' },
  pill:         { paddingHorizontal: space.md, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: color.haze },
  pillActive:   { backgroundColor: color.ink },
  pillText:     { ...t.small, color: color.mute, fontWeight: '600' },
  pillTextActive:{ ...t.small, color: color.onInk, fontWeight: '700' },
  center:       { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xxl, gap: space.md },
  errorText:    { ...t.body, color: color.mute, textAlign: 'center' },
  retryBtn:     { paddingHorizontal: space.lg, paddingVertical: space.sm, backgroundColor: color.signal, borderRadius: radius.pill },
  retryText:    { ...t.small, color: color.onInk, fontWeight: '700' },
  emptyState:   { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xxl, gap: space.md },
  emptyTitle:   { ...t.title, color: color.ink, fontSize: 20, fontWeight: '800' },
  emptySub:     { ...t.body, color: color.mute, textAlign: 'center', maxWidth: 280 },
  emptyBtn:     { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: color.signal, paddingHorizontal: space.lg, paddingVertical: space.md, borderRadius: radius.pill, marginTop: space.sm, ...shadow.card },
  emptyBtnText: { ...t.body, color: color.onInk, fontWeight: '700', flexShrink: 1 },
  list:         { padding: space.lg, gap: space.md },
  chips:        { maxHeight: 44, flexShrink: 0 },
  chipsContent: { paddingHorizontal: space.lg, gap: space.sm, alignItems: 'center' },
  chip:         { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.md, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: color.haze },
  chipActive:   { backgroundColor: color.signal },
  chipIcon:     { marginEnd: 2 },
  chipText:     { ...t.small, color: color.mute, fontWeight: '600', flexShrink: 1 },
  chipTextActive:{ ...t.small, color: color.onInk, fontWeight: '700' },
});
