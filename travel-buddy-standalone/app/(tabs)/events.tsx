/**
 * Events tab — /(tabs)/events
 *
 * Sections: Today, Tomorrow, This Weekend, Near Me (GPS-gated), Following, Saved,
 * Your Drafts, Pending Invites banner, category-based rows.
 * Filter bar: date presets, city text input, radius chips, free/verified/capacity toggles,
 * category chips.
 */
import { fromEvent, isHiddenCard, useHiddenChoices } from '../../src/services/hiddenChoices';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, ScrollView, Pressable, ActivityIndicator,
  StyleSheet, RefreshControl, FlatList, Alert, TextInput,
} from 'react-native';
import { useNavBarScrollHandler, NavBarFiller } from '../../src/hooks/useNavBarCollapse';
import { router } from 'expo-router';
import { ScreenErrorBoundary } from '@/components/ScreenErrorBoundary';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey';
import { captureMessagingOwnerRequest } from '../../src/services/messagingOwnerRequest';
import type { OwnedApiContext } from '../../src/services/ownedApiRequest';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Plus, CalendarX, MapPin, Navigation,
  Bookmark, Users, FileEdit, Bell, Filter, X,
} from 'lucide-react-native'; import { ChevronRight } from '../../src/components/icons/directional';
import {
  listEvents, listMyEvents, listFollowingEvents, listCircleEvents, getSavedEvents, readEventBookmarks, getMyDrafts, getMyEventInvites,
  saveEvent, unsaveEvent, deleteDraft,
  type EventListItem, type EventDraft, type EventInvite,
} from '../../src/services/events';
import {
  todayRange, tomorrowRange, weekendRange, next7Range, upcomingRange,
} from '../../src/lib/eventDateTime';
import { EventCard } from '../../src/components/cards/EventCard';
import { EventCardSkeleton } from '../../src/components/loading/EventCardSkeleton';
import { EmptyState } from '../../src/components/ui/EmptyState';
import { ErrorState } from '../../src/components/ui/ErrorState';
import { useSession } from '../../src/context/SessionContext';
import { useLocationContext } from '../../src/context/LocationContext';
import { color, space, radius, type as t, shadow } from '../../src/theme/tokens';
import { useScreenTiming } from '../../src/hooks/useScreenTiming';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { _clearSnapshot } from '../../src/hooks/snapshotCacheUtils'; import { dayWord, formatDate, formatDistance, tr } from '../../src/i18n/index.ts'; import { categoryToShow } from '../../src/lib/tripEventWords.ts';

// ── Date preset helpers ───────────────────────────────────────────────────────

// Range helpers live in src/lib/eventDateTime (shared + unit-tested).

// ── Constants ─────────────────────────────────────────────────────────────────

const CATEGORIES = ['All', 'Hiking', 'Food', 'Music', 'Art', 'Nightlife', 'Sports', 'Wellness', 'Travel']; // i18n-ignore: what the server stores and filters by; categoryToShow() shows them

// Categories shown as dedicated discovery rows (when no date filter is active)
const FEATURED_CATEGORIES = ['Hiking', 'Food', 'Music', 'Nightlife']; // i18n-ignore: the same stored values

type DatePreset = 'all' | 'today' | 'tomorrow' | 'weekend' | 'next7';
const DATE_PRESETS: { key: DatePreset; label: string }[] = [
  { key: 'all',      label: tr('events.anyTime') },
  { key: 'today',    label: tr('common.today') },
  { key: 'tomorrow', label: dayWord(1) },
  { key: 'weekend',  label: tr('events.weekend') },
  { key: 'next7',    label: tr('events.next7Days') },
];

const RADIUS_OPTIONS: { label: string; km: number }[] = [
  { label: formatDistance(5, 'km'),  km: 5 },
  { label: formatDistance(25, 'km'), km: 25 },
  { label: formatDistance(50, 'km'), km: 50 },
  { label: formatDistance(100, 'km'), km: 100 },
];

function datePresetToRange(preset: DatePreset): { dateFrom?: string; dateTo?: string } {
  if (preset === 'today')    return todayRange();
  if (preset === 'tomorrow') return tomorrowRange();
  if (preset === 'weekend')  return weekendRange();
  if (preset === 'next7')    return next7Range();
  return {};
}

function formatDraftDate(iso: string): string {
  return formatDate(iso, { month: 'short', day: 'numeric' });
}

const STEP_LABELS_MAP: Record<DatePreset, string> = {
  all:      tr('events.upcoming'),
  today:    dayWord(0),
  tomorrow: dayWord(1),
  weekend:  tr('events.thisWeekend'),
  next7:    tr('events.next7Days2'),
};

type EventsOwner = Required<Pick<OwnedApiContext, 'owner' | 'isCurrent'>>;

function EventsTabScreen() {
  const insets = useSafeAreaInsets();
  const { isAuthed, configured, userId } = useSession();
  const { locationState, requestLocation } = useLocationContext();
  const navScrollHandler = useNavBarScrollHandler();
  const { markFirstContent, epoch } = useScreenTiming('Events'); // i18n-ignore: the screen's name in the timing log

  // A card includes live audience, invitation and availability facts. Retire
  // legacy copies without reading them into this or a later session.
  useEffect(() => {
    if (userId) _clearSnapshot(AsyncStorage, 'events', userId);
  }, [userId]);

  const [refreshing, setRefreshing] = useState(false);

  // ── Discovery events ──────────────────────────────────────────────────────
  const [myEvents, setMyEvents]               = useState<EventListItem[]>([]);
  const [pastEvents, setPastEvents]           = useState<EventListItem[]>([]);
  const [todayEvents, setTodayEvents]         = useState<EventListItem[]>([]);
  const [tomorrowEvents, setTomorrowEvents]   = useState<EventListItem[]>([]);
  const [weekendEvents, setWeekendEvents]     = useState<EventListItem[]>([]);
  const [nearMeEvents, setNearMeEvents]       = useState<EventListItem[]>([]);
  const [followingEvents, setFollowingEvents] = useState<EventListItem[]>([]);
  const [circleEvents, setCircleEvents]       = useState<EventListItem[]>([]);
  const [savedEvents, setSavedEvents]         = useState<EventListItem[]>([]);
  const [drafts, setDrafts]                   = useState<EventDraft[]>([]);
  const [pendingInvites, setPendingInvites]   = useState<EventInvite[]>([]);
  const [categoryRows, setCategoryRows]       = useState<Record<string, EventListItem[]>>({});
  const [loading, setLoading]                 = useState(true);
  const [error, setError]                     = useState<string | null>(null);
  const [myEventsError, setMyEventsError]     = useState(false);

  // ── Filters ────────────────────────────────────────────────────────────────
  const [showFilters, setShowFilters]         = useState(false);
  const [category, setCategory]               = useState('All'); // i18n-ignore: stands for no filter; never sent
  const [datePreset, setDatePreset]           = useState<DatePreset>('all');
  const [cityInput, setCityInput]             = useState('');
  const [cityFilter, setCityFilter]           = useState('');
  const [radiusKm, setRadiusKm]               = useState(25);
  // No "Free" / "Verified host" / "Spots available" filters: GET /events never read free,
  // verifiedHostOnly or capacityAvailable, so those chips lit up and filtered nothing.

  // ── Near-me location request ───────────────────────────────────────────────
  const [nearMeRequested, setNearMeRequested] = useState(false);
  const [nearMeLoading, setNearMeLoading]     = useState(false);
  const [nearMeOutcome, setNearMeOutcome]     = useState<'idle' | 'empty' | 'failed' | 'no_location'>('idle');

  // ── Optimistic save state ──────────────────────────────────────────────────
  const [savedIds, setSavedIds] = useState<Set<string>>(new Set());
  // Per-event in-flight lock — Set so different events can be saved concurrently
  const savingLockRef = useRef(new Set<string>());

  // Cross-section dedup: ids currently shown in "Your events" — kept in sync by
  // load() and consulted by handleNearMeRequest, which sets its own state outside
  // the main load() call.
  const myEventIdsRef = useRef<Set<string>>(new Set());

  const [savedKnown, setSavedKnown] = useState<'all' | Set<string>>(new Set());
  const [withheld, setWithheld] = useState<Set<string>>(new Set());
  const checkBookmarks = useRef<((items: EventListItem[], location?: AbortController) => void) | null>(null);
  const knowsBookmark = (id: string) => savedKnown === 'all' || savedKnown.has(id);
  const [discarding, setDiscarding] = useState<string | null>(null);
  const discardLock = useRef(false);
  const focused = useRef<EventsOwner | null>(null);
  const [sessionRetry, setSessionRetry] = useState(0);
  const page = useRef<AbortController | null>(null);
  const nearby = useRef<AbortController | null>(null);

  const clearCards = useCallback(() => {
    setTodayEvents([]); setTomorrowEvents([]); setWeekendEvents([]);
    setFollowingEvents([]); setCircleEvents([]); setCategoryRows({});
    setSavedEvents([]); setSavedIds(new Set()); setSavedKnown(new Set()); setWithheld(new Set()); checkBookmarks.current = null;
    setDrafts([]); setPendingInvites([]); setMyEvents([]); setPastEvents([]);
    myEventIdsRef.current.clear();
    nearby.current?.abort();
    setNearMeEvents([]); setNearMeLoading(false); setNearMeRequested(false); setNearMeOutcome('idle');
  }, []);

  const activeFilters =
    (category !== 'All' ? 1 : 0) +
    (datePreset !== 'all' ? 1 : 0) +
    (cityFilter ? 1 : 0);

  const load = useCallback(async (isRefresh = false) => {
    const active = focused.current;
    if (!active?.isCurrent()) return;
    page.current?.abort();
    checkBookmarks.current = null;
    const request = new AbortController();
    page.current = request;
    const current = () => active.isCurrent() && !request.signal.aborted;
    const context = { owner: active.owner, signal: request.signal, isCurrent: current };
    // The refresh covers all visible sections. Retire a separately requested
    // location page too. Do not issue another GPS query without a new gesture.
    nearby.current?.abort();
    setNearMeEvents([]);
    setNearMeLoading(false);
    setNearMeOutcome('idle');
    setRefreshing(isRefresh);
    setLoading(!isRefresh);
    setError(null);

    try {
      const cat = category !== 'All' ? category : undefined;
      const dateRange = datePresetToRange(datePreset);
      const city = cityFilter || undefined;
      const sharedFilters = {
        category: cat,
        city,
      };

      // When a specific preset is active, fetch only one range (avoid duplicate sections)
      const isPresetActive = datePreset !== 'all';
      // Default ("Any time") shows a true Upcoming feed: start of local day onward.
      const mainParams = isPresetActive ? dateRange : upcomingRange();

      const [mainRes, tomorrowRes, weekendRes, followRes, circleRes, savedRes, draftsRes, invitesRes, myRes] = await Promise.all([
        listEvents({ ...mainParams, ...sharedFilters, limit: 10 }, context),
        isPresetActive ? Promise.resolve({ ok: true as const, data: { events: [] as EventListItem[] } }) : listEvents({ ...tomorrowRange(), ...sharedFilters, limit: 10 }, context),
        isPresetActive ? Promise.resolve({ ok: true as const, data: { events: [] as EventListItem[] } }) : listEvents({ ...weekendRange(), ...sharedFilters, limit: 10 }, context),
        listFollowingEvents({ limit: 10 }, context),
        listCircleEvents({ limit: 10 }, context),
        getSavedEvents(1, context),
        getMyDrafts(context),
        getMyEventInvites(context),
        listMyEvents(10, context),
      ]);

      if (!current()) return;
      const rawTomorrow = tomorrowRes.ok ? (tomorrowRes.data?.events ?? []) : [];
      const rawMain = mainRes.ok ? (mainRes.data?.events ?? []) : [];

      // Dedup: when showing the default Upcoming/Tomorrow split, exclude tomorrow's
      // events from the Upcoming set so each event appears only in the more-specific
      // "Tomorrow" section.
      const tomorrowIds = new Set(rawTomorrow.map((e) => e.id));
      const dedupedMain = isPresetActive ? rawMain : rawMain.filter((e) => !tomorrowIds.has(e.id));

      // "Your events" always shows the viewer's hosted/attending events, unaffected
      // by any other section's contents.
      const rawMy = myRes.ok ? (myRes.data?.events ?? []) : [];
      // Cross-section exclusion: any event already surfaced in "Your events" must
      // not also appear in the time/social/category sections below.
      const myIds = new Set(rawMy.map((e) => e.id));
      myEventIdsRef.current = myIds;

      const dedupedToday = dedupedMain.filter((e) => !myIds.has(e.id));
      const dedupedTomorrow = rawTomorrow.filter((e) => !myIds.has(e.id));
      const rawWeekend = weekendRes.ok ? (weekendRes.data?.events ?? []) : [];
      const dedupedWeekend = rawWeekend.filter((e) => !myIds.has(e.id));
      const rawFollowing = followRes.ok ? (followRes.data?.events ?? []) : [];
      const dedupedFollowing = rawFollowing.filter((e) => !myIds.has(e.id));
      const rawCircle = circleRes.ok ? (circleRes.data?.events ?? []) : [];
      const dedupedCircle = rawCircle.filter((e) => !myIds.has(e.id));

      if (myRes.ok) { setMyEvents(rawMy); setMyEventsError(false); }
      else { setMyEventsError(true); setMyEvents([]); }

      setTodayEvents(dedupedToday);
      setTomorrowEvents(dedupedTomorrow);
      setWeekendEvents(dedupedWeekend);
      setFollowingEvents(dedupedFollowing);
      setCircleEvents(dedupedCircle);
      const saved = savedRes.ok ? savedRes.data?.events : undefined;
      const known = new Set((saved ?? []).map(e => e.id));
      const complete = Array.isArray(saved) && savedRes.data?.complete === true;
      setWithheld(new Set());
      setSavedKnown(complete ? 'all' : known);
      setSavedEvents(saved ?? []);
      setSavedIds(known);
      if (Array.isArray(saved) && !complete) {
        // One lookup per distinct displayed ID per load, even if the same
        // event appears in several time, social and category rows.
        const requested = new Set(known);
        checkBookmarks.current = (items, location) => {
          const missing = [...new Set(items.map(item => item.id))].filter(id => !requested.has(id));
          const valid = () => current() && !location?.signal.aborted;
          for (let start = 0; start < missing.length; start += 50) {
            const ids = missing.slice(start, start + 50);
            ids.forEach(id => requested.add(id));
            const release = () => ids.forEach(id => requested.delete(id));
            location?.signal.addEventListener('abort', release, { once: true });
            void readEventBookmarks(ids, {
              owner: active.owner, signal: location?.signal ?? request.signal, isCurrent: valid,
            }).then(checked => {
              location?.signal.removeEventListener('abort', release);
              if (!valid()) return;
              if (checked && checked.size !== ids.length) {
                // A successful receipt omits only cards no longer authorized.
                setWithheld(previous => new Set([...previous, ...ids.filter(id => !checked.has(id))]));
              }
              if (!checked || checked.size !== ids.length)
                setError(previous => previous ?? tr('events.someBookmarksCouldNotChecked'));
              if (!checked?.size) return;
              setSavedIds(previous => {
                const next = new Set(previous);
                checked.forEach((saved, id) => { if (saved) next.add(id); });
                return next;
              });
              setSavedKnown(previous => previous === 'all' ? previous : new Set([...previous, ...checked.keys()]));
            });
          }
        };
        checkBookmarks.current([...rawMy, ...dedupedToday, ...dedupedTomorrow, ...dedupedWeekend, ...dedupedFollowing, ...dedupedCircle]);
      }
      setDrafts(draftsRes.ok ? draftsRes.data?.drafts ?? [] : []);
      setPendingInvites(invitesRes.ok ? (invitesRes.data?.invites ?? []).filter(i => i.status === 'pending') : []);
      setCategoryRows({});
      const incomplete = !Array.isArray(saved) || [tomorrowRes, weekendRes, followRes, circleRes, draftsRes, invitesRes]
        .some(result => !result.ok);
      if (!mainRes.ok) setError(tr('events.failedToLoadEvents'));
      else if (incomplete) setError(tr('events.someEventSectionsCouldNotChecked'));
      // Let the authorized primary sections paint while secondary rows load.
      setLoading(false);
      // What the viewer hosted or went to. "Your events" shows only what is not over.
      void listMyEvents(10, context, true).then(over => {
        if (!current()) return;
        const items = over.ok ? (over.data?.events ?? []).filter(e => !myIds.has(e.id)) : [];
        setPastEvents(items);
        checkBookmarks.current?.(items);
        if (!over.ok) setError(previous => previous ?? tr('events.someEventSectionsCouldNotChecked'));
      });
      if (datePreset === 'all' && category === 'All') {
        const catResults = await Promise.all(
          FEATURED_CATEGORIES.map(c => listEvents({ category: c, city, limit: 8 }, context)),
        );
        if (!current()) return;
        const rows: Record<string, EventListItem[]> = {};
        FEATURED_CATEGORIES.forEach((c, i) => {
          const result = catResults[i];
          if (result?.ok) rows[c] = (result.data?.events ?? []).filter(e => !myIds.has(e.id));
        });
        setCategoryRows(rows);
        checkBookmarks.current?.(Object.values(rows).flat());
        if (catResults.some(r => !r.ok)) setError(previous => previous ?? tr('events.someEventSectionsCouldNotChecked'));
      }
    } catch {
      if (!current()) return;
      clearCards();
      setError(tr('events.failedToLoadEvents'));
    } finally {
      if (current()) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [category, datePreset, cityFilter, clearCards]);

  usePrivateFocusEffect(useCallback(() => {
    const owner = captureMessagingOwnerRequest();
    const active: EventsOwner | null = configured && isAuthed && owner && owner.ownerId === userId
      ? { owner, isCurrent: () => focused.current === active && owner.isCurrent() }
      : null;
    focused.current = active;
    if (active?.isCurrent()) void load();
    else {
      setLoading(false);
      setError(isAuthed ? tr('events.weCouldNotCheckSessionPleaseTry') : null);
    }
    return () => {
      focused.current = null;
      page.current?.abort();
      clearCards();
      setLoading(true);
      setRefreshing(false);
      setDiscarding(null);
    };
  }, [configured, isAuthed, userId, load, clearCards, sessionRetry]));

  function retry() {
    if (focused.current?.isCurrent()) void load();
    else setSessionRetry(value => value + 1);
  }

  const hasFreshContent = !loading && [todayEvents, tomorrowEvents, weekendEvents, followingEvents,
    myEvents, circleEvents, savedEvents, drafts, pendingInvites, ...Object.values(categoryRows)].some(items => items.length);
  useEffect(() => {
    if (hasFreshContent) markFirstContent();
  }, [epoch, hasFreshContent, markFirstContent]);

  // ── Near-me load ───────────────────────────────────────────────────────────
  // requestLocation() resolves before this render sees the new coords, so the
  // old code read a stale `locationState` right after it and always alerted
  // "Location not available", even when permission had just been granted. The
  // fetch now runs from the effect below once coords arrive, and every outcome
  // (no fix, nothing nearby, a failed read) is said in the Near Me card.
  async function loadNearMe(coords: { lat: number; lng: number }, km: number) {
    const active = focused.current;
    if (!active?.isCurrent() || locationState.permissionStatus === 'denied') return;
    nearby.current?.abort();
    const request = new AbortController();
    nearby.current = request;
    const current = () => !request.signal.aborted && active.isCurrent();
    setNearMeLoading(true);
    setNearMeEvents([]);
    setNearMeOutcome('idle');
    try {
      const res = await listEvents({
        nearLat: coords.lat, nearLng: coords.lng, nearRadiusKm: km, limit: 15,
      }, { owner: active.owner, signal: request.signal, isCurrent: current });
      if (!current()) return;
      if (!res.ok) { setNearMeOutcome('failed'); return; }
      const found = (res.data?.events ?? []).filter(e => !myEventIdsRef.current.has(e.id));
      setNearMeEvents(found);
      checkBookmarks.current?.(found, request);
      setNearMeOutcome(found.length === 0 ? 'empty' : 'idle');
    } catch {
      if (current()) setNearMeOutcome('failed');
    } finally {
      if (current()) setNearMeLoading(false);
    }
  }

  async function handleNearMeRequest(km: number = radiusKm) {
    const active = focused.current;
    if (!active?.isCurrent()) return;
    if (locationState.coords && locationState.permissionStatus !== 'denied') {
      await loadNearMe(locationState.coords, km);
      return;
    }
    setNearMeRequested(true);
    setNearMeOutcome('idle');
    try {
      await requestLocation();
    } catch {
      if (active.isCurrent()) {
        setNearMeRequested(false);
        setNearMeOutcome('failed');
      }
    }
  }

  useEffect(() => {
    if (locationState.permissionStatus === 'denied' || !locationState.coords) {
      nearby.current?.abort();
      setNearMeEvents([]);
      setNearMeLoading(false);
      if (nearMeRequested && locationState.permissionStatus === 'denied') {
        setNearMeRequested(false);
        setNearMeOutcome('no_location');
      }
    } else if (nearMeRequested) {
      setNearMeRequested(false);
      void loadNearMe(locationState.coords, radiusKm);
    }
  }, [locationState.coords, locationState.permissionStatus, nearMeRequested]); // eslint-disable-line react-hooks/exhaustive-deps

  async function discard(draft: EventDraft, active: EventsOwner | null, reviewed: AbortController | null) {
    if (!active?.isCurrent() || reviewed?.signal.aborted || discardLock.current) return;
    discardLock.current = true;
    setDiscarding(draft.id);
    try {
      const result = await deleteDraft(draft.id, draft.updatedAt, active).catch(() => null);
      if (!active.isCurrent()) return;
      if (!result?.ok || result.data?.ok !== true) {
        Alert.alert(tr('events.draftRemovalUnconfirmed'), tr('events.checkLatestVersionBeforeTryingAgain'));
        await load(true);
      } else if (page.current !== reviewed) {
        await load(true);
      } else {
        setDrafts(prev => prev.filter(x => x.id !== draft.id || x.updatedAt !== draft.updatedAt));
      }
    } finally {
      discardLock.current = false;
      if (active.isCurrent()) setDiscarding(null);
    }
  }

  // A lost reply can follow a successful write. Re-read instead of replaying it.
  async function handleSaveToggle(ev: EventListItem) {
    const active = focused.current;
    if (!active?.isCurrent() || !knowsBookmark(ev.id) || savingLockRef.current.has(ev.id)) return;
    const original = page.current;
    savingLockRef.current.add(ev.id);
    const wasSaved = savedIds.has(ev.id);
    const show = (saved: boolean) => setSavedIds(prev => {
      const next = new Set(prev);
      if (saved) next.add(ev.id); else next.delete(ev.id);
      return next;
    });
    show(!wasSaved);
    try {
      const res = await (wasSaved ? unsaveEvent(ev.id, active) : saveEvent(ev.id, undefined, active)).catch(() => null);
      if (!active.isCurrent()) return;
      if (!res?.ok || res.data?.ok !== true) {
        show(wasSaved);
        Alert.alert(tr('events.bookmarkUpdateUnconfirmed'), tr('events.checkingYourSavedEvents'));
        await load(true);
      } else if (original !== page.current) {
        await load(true);
      } else if (wasSaved) {
        setSavedEvents(prev => prev.filter(e => e.id !== ev.id));
      } else {
        setSavedEvents(prev => prev.some(e => e.id === ev.id) ? prev : [ev, ...prev]);
      }
    } finally {
      savingLockRef.current.delete(ev.id);
    }
  }

  // ── City search submit ─────────────────────────────────────────────────────
  function handleCitySubmit() {
    setCityFilter(cityInput.trim());
  }

  function clearCityFilter() {
    setCityInput('');
    setCityFilter('');
  }

  // "Your events" always lists the viewer's hosted/attending events regardless
  // of filters. Every other section queries events independently and doesn't
  // know about that list, so an event the viewer hosts/attends can show up a
  // second time in Upcoming/Tomorrow/Weekend/Following/Circle. Strip it from
  // every other section — "Your events" is the one place it should appear.
  const myEventIds = React.useMemo(() => new Set(myEvents.map((e) => e.id)), [myEvents]);

  const hidden = useHiddenChoices();
  function renderSection(
    title: string,
    icon: React.ReactNode,
    itemsIn: EventListItem[],
    onSeeAll?: () => void,
    skipDedup?: boolean,
  ) {
    // Their own events, and those of the people and circles they chose, are no suggestions.
    const suggested = ![myEvents, pastEvents, savedEvents, followingEvents, circleEvents].includes(itemsIn);
    const items = itemsIn.filter(e => !withheld.has(e.id) && (skipDedup || !myEventIds.has(e.id)) && (!suggested || !!e.myRsvp || savedIds.has(e.id) || !isHiddenCard(hidden, fromEvent(e))));
    if (items.length === 0) return null;
    return (
      <View key={title} style={styles.section}>
        <View style={styles.sectionHeader}>
          <View style={styles.sectionTitleRow}>
            {icon}
            <Text style={styles.sectionTitle}>{title}</Text>
          </View>
          {onSeeAll && (
            <Pressable
              style={styles.seeAll}
              onPress={onSeeAll}
              accessibilityLabel={tr('events.seeAllEvents', { title })}
              accessibilityRole="button"
            >
              <Text style={styles.seeAllText}>{tr('common.seeAll')}</Text>
              <ChevronRight size={12} color={color.signal} />
            </Pressable>
          )}
        </View>
        <FlatList keyboardShouldPersistTaps="handled"
          horizontal
          showsHorizontalScrollIndicator={false}
          data={items}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.hList}
          renderItem={({ item }) => (
            <View style={styles.hCard}>
              <EventCard
                id={item.id}
                title={item.title}
                startsAt={item.startsAt}
                timezone={item.timezone}
                locationName={item.locationName}
                city={item.city}
                coverUrl={item.coverUrl}
                goingCount={item.goingCount}
                maxAttendees={item.maxAttendees}
                category={item.category} hideable={suggested ? fromEvent(item) : undefined}
                state={item.state}
                myRsvp={item.myRsvp ?? undefined}
                isSaved={savedIds.has(item.id)} hosting={item.isHost}
                coverDisclaimerRequired={item.coverDisclaimerRequired}
                coverDisclaimerText={item.coverDisclaimerText}
                onPress={() => router.push(`/event/${item.id}` as any)}
                onToggleSave={knowsBookmark(item.id) ? () => handleSaveToggle(item) : undefined}
                onRsvp={() => router.push(`/event/${item.id}` as any)}
              />
            </View>
          )}
        />
      </View>
    );
  }

  const hasContent =
    myEvents.length > 0 ||
    todayEvents.length > 0 || tomorrowEvents.length > 0 ||
    weekendEvents.length > 0 || nearMeEvents.length > 0 ||
    followingEvents.length > 0 || circleEvents.length > 0 ||
    savedEvents.length > 0 || pastEvents.length > 0 ||
    Object.values(categoryRows).some((r) => r.length > 0);

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      {/* Header */}
      <View style={styles.header}>
        <Text style={styles.headerTitle}>{tr('events.events')}</Text>
        <View style={styles.headerActions}>
          <Pressable
            style={[styles.filterBtn, activeFilters > 0 && styles.filterBtnActive]}
            onPress={() => setShowFilters((v) => !v)}
            accessibilityLabel={activeFilters > 0 ? tr('events.filtersActive', { activeFilters }) : tr('events.filters')}
            accessibilityRole="button"
          >
            <Filter size={14} color={activeFilters > 0 ? color.onInk : color.mute} />
            {activeFilters > 0 && (
              <View style={styles.filterBadge}>
                <Text style={styles.filterBadgeText}>{activeFilters}</Text>
              </View>
            )}
          </Pressable>
          <Pressable
            style={styles.createBtn}
            onPress={() => router.push('/events/create' as any)}
            accessibilityLabel={tr('events.createEvent')}
            accessibilityRole="button"
          >
            <Plus size={16} color={color.onInk} />
            <Text style={styles.createBtnText}>{tr('common.create')}</Text>
          </Pressable>
        </View>
      </View>

      {/* Filter drawer */}
      {showFilters && (
        <View style={styles.filterDrawer}>
          {/* Date presets */}
          <ScrollView keyboardShouldPersistTaps="handled"
            horizontal showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.chipRow}
          >
            {DATE_PRESETS.map((p) => (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: Boolean(datePreset === p.key) }}
                key={p.key}
                style={[styles.chip, datePreset === p.key && styles.chipActive]}
                onPress={() => setDatePreset(p.key)}
              >
                <Text style={[styles.chipText, datePreset === p.key && styles.chipTextActive]}>{p.label}</Text>
              </Pressable>
            ))}
          </ScrollView>

          {/* City text input */}
          <View style={styles.cityRow}>
            <MapPin size={14} color={color.mute} />
            <TextInput
              style={styles.cityInput}
              placeholder={tr('events.filterCityEGParis')}
              placeholderTextColor={color.faint}
              value={cityInput}
              onChangeText={setCityInput}
              onSubmitEditing={handleCitySubmit}
              returnKeyType="search"
            />
            {cityInput.length > 0 && (
              <Pressable
                onPress={clearCityFilter}
                hitSlop={8}
                accessibilityLabel={tr('events.clearCityFilter')}
                accessibilityRole="button"
              >
                <X size={14} color={color.mute} />
              </Pressable>
            )}
            {cityInput.length > 0 && cityInput !== cityFilter && (
              <Pressable
                style={styles.citySearchBtn}
                onPress={handleCitySubmit}
                accessibilityLabel={tr('common.search')}
                accessibilityRole="button"
              >
                <Text style={styles.citySearchBtnText}>{tr('common.search')}</Text>
              </Pressable>
            )}
          </View>

          {/* Radius chips — shown when near-me has results or location is available */}
          {(nearMeEvents.length > 0 || locationState.coords) && (
            <ScrollView keyboardShouldPersistTaps="handled"
              horizontal showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.chipRow}
            >
              <Text style={styles.chipLabel}>{tr('events.radius')}</Text>
              {RADIUS_OPTIONS.map((r) => (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: Boolean(radiusKm === r.km) }}
                  key={r.km}
                  style={[styles.chip, radiusKm === r.km && styles.chipActive]}
                  onPress={() => { setRadiusKm(r.km); if (locationState.coords) handleNearMeRequest(r.km); }}
                >
                  <Text style={[styles.chipText, radiusKm === r.km && styles.chipTextActive]}>{r.label}</Text>
                </Pressable>
              ))}
            </ScrollView>
          )}

          {/* Category chips */}
          <ScrollView keyboardShouldPersistTaps="handled"
            horizontal showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.chipRow}
          >
            {CATEGORIES.map((cat) => (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: Boolean(category === cat) }}
                key={cat}
                style={[styles.chip, category === cat && styles.chipActive]}
                onPress={() => setCategory(cat)}
              >
                <Text style={[styles.chipText, category === cat && styles.chipTextActive]}>{cat === 'All' ? tr('common.all') : categoryToShow(cat)}</Text>
              </Pressable>
            ))}
          </ScrollView>

          {/* Toggle filters. "Free", "Verified host" and "Spots available" were here and showed as active
              while the server ignored all three (GET /events reads none of them) — removed until it does. */}
          <View style={styles.toggleRow}>
            {activeFilters > 0 && (
              <Pressable
                style={styles.clearFilters}
                onPress={() => {
                  setCategory('All'); // i18n-ignore: stands for no filter
                  setDatePreset('all');
                  clearCityFilter();
                }}
              >
                <Text style={styles.clearFiltersText}>{tr('common.clearAll')}</Text>
              </Pressable>
            )}
          </View>
        </View>
      )}

      {/* Active city filter pill */}
      {cityFilter ? (
        <View style={styles.activeCityPill}>
          <MapPin size={12} color={color.signal} />
          <Text style={styles.activeCityText}>{cityFilter}</Text>
          <Pressable
            onPress={clearCityFilter}
            hitSlop={8}
            accessibilityLabel={tr('events.clearActiveCityFilter')}
            accessibilityRole="button"
          >
            <X size={12} color={color.signal} />
          </Pressable>
        </View>
      ) : null}

      {/* Invites banner */}
      {!loading && pendingInvites.length > 0 && (
        <Pressable
          style={styles.invitesBanner}
          onPress={() => router.push('/events/invites' as any)}
          accessibilityLabel={tr('events.pendingEventInvites', { count: pendingInvites.length })}
          accessibilityRole="button"
        >
          <Bell size={15} color="#7C3AED" />
          <Text style={styles.invitesBannerText}>
            {tr('events.youHavePendingEventInvites', { count: pendingInvites.length }

)}
          </Text>
          <ChevronRight size={14} color="#7C3AED" />
        </Pressable>
      )}

      {loading && !refreshing ? (
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.body} scrollEnabled={false}>
          {[1, 2, 3].map((i) => (
            <View key={i} style={styles.section}>
              <View style={styles.sectionHeader}>
                <View style={[styles.sectionTitleRow, { opacity: 0 }]} />
              </View>
              <View style={{ paddingHorizontal: space.lg }}>
                <EventCardSkeleton />
                <EventCardSkeleton />
              </View>
            </View>
          ))}
        </ScrollView>
      ) : error && !hasContent && drafts.length === 0 ? (
        <ErrorState message={error ?? tr('events.failedToLoadEvents')} onRetry={retry} />
      ) : (
        <ScrollView keyboardShouldPersistTaps="handled"
          testID="events-list"
          contentContainerStyle={styles.body}
          onScroll={navScrollHandler}
          scrollEventThrottle={16}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={() => { void load(true); }} tintColor={color.signal} />
          }
        >

          {/* Drafts */}
          {drafts.length > 0 && (
            <View style={styles.section}>
              <View style={styles.sectionHeader}>
                <View style={styles.sectionTitleRow}>
                  <FileEdit size={15} color={color.mute} />
                  <Text style={styles.sectionTitle}>{tr('events.yourDrafts')}</Text>
                </View>
              </View>
              {drafts.map((d) => (
                <View key={d.id} style={styles.draftCard}>
                  <Pressable style={{ flex: 1 }} accessibilityRole="button"
                    onPress={() => router.push({ pathname: '/events/create', params: { draftId: d.id } } as any)}
                  >
                    <Text style={styles.draftTitle} numberOfLines={1}>{d.title ?? tr('events.untitledDraft')}</Text>
                    <Text style={styles.draftMeta}>{tr('events.saved', { draftDate: formatDraftDate(d.updatedAt) })}</Text>
                  </Pressable>
                  <Pressable
                    hitSlop={12}
                    onPress={() => {
                      const active = focused.current;
                      const reviewed = page.current;
                      Alert.alert(tr('events.discardDraft'), tr('events.thisDraftWillPermanentlyDeleted'), [
                        { text: tr('common.cancel'), style: 'cancel' },
                        {
                          text: tr('common.discard'), style: 'destructive',
                          onPress: () => discard(d, active, reviewed),
                        },
                      ]);
                    }}
                    disabled={discarding !== null}
                    accessibilityRole="button"
                    accessibilityLabel={discarding === d.id ? tr('events.discardingDraft') : tr('events.discardDraft2')}
                    accessibilityState={{ busy: discarding === d.id, disabled: discarding !== null }}
                    style={styles.draftDiscardBtn}
                  >
                    <Text style={styles.draftDiscardText}>{discarding === d.id ? tr('events.discarding') : tr('common.discard')}</Text>
                  </Pressable>
                  <ChevronRight size={14} color={color.mute} />
                </View>
              ))}
            </View>
          )}

          {error && (hasContent || drafts.length > 0) && (
            <ErrorState message={error} onRetry={() => { void load(true); }} />
          )}

          {/* Your events — always shows the viewer's hosted/attending events,
              regardless of city/category/visibility filters, so a freshly
              published event is immediately visible to its creator.

              Design decision: when myEvents is empty (e.g. all personal events
              fall within the upcoming window and were deduplicated out by a
              future code change), we render a contextual note row instead of
              hiding the section entirely. This preserves personalised signal
              at the top of the tab for active hosts. The dedup rule is not
              changed — each event still renders in exactly one section. When
              myEvents is non-empty the cards render as before (skipDedup=true
              so no cross-section filter is applied). */}
          {isAuthed && !loading && (
            myEvents.length > 0
              ? renderSection(
                  tr('events.yourEvents'),
                  <Users size={15} color={color.signal} />,
                  myEvents,
                  undefined,
                  true,
                )
              : myEventsError
                ? (
                  <View style={styles.section}>
                    <View style={styles.sectionHeader}>
                      <View style={styles.sectionTitleRow}>
                        <Users size={15} color={color.signal} />
                        <Text style={styles.sectionTitle}>{tr('events.yourEvents')}</Text>
                      </View>
                    </View>
                    <View style={styles.yourEventsErrorRow}>
                      <Text style={styles.yourEventsErrorText}>
                        {tr('events.couldntLoadYourEvents')}
                      </Text>
                      <Pressable
                        onPress={() => load()}
                        accessibilityLabel={tr('events.retryLoadingYourEvents')}
                        accessibilityRole="button"
                        hitSlop={8}
                      >
                        <Text style={styles.yourEventsRetryText}>{tr('common.retry')}</Text>
                      </Pressable>
                    </View>
                  </View>
                )
                : (todayEvents.length > 0 || tomorrowEvents.length > 0 || weekendEvents.length > 0) && (
                  <View style={styles.section}>
                    <View style={styles.sectionHeader}>
                      <View style={styles.sectionTitleRow}>
                        <Users size={15} color={color.signal} />
                        <Text style={styles.sectionTitle}>{tr('events.yourEvents')}</Text>
                      </View>
                    </View>
                    <Text style={styles.yourEventsNote}>
                      {tr('events.yourUpcomingEventsListedSectionsBelow')}
                    </Text>
                  </View>
                )
          )}

          {/* Upcoming (or the active date preset) */}
          {renderSection(
            STEP_LABELS_MAP[datePreset] ?? tr('events.upcoming'),
            <CalendarX size={15} color={color.mute} />,
            todayEvents,
            () => router.push({
              pathname: '/events/list',
              params: {
                datePreset,
                ...(cityFilter ? { city: cityFilter } : {}),
              },
            } as any),
          )}

          {/* Tomorrow — only when preset is 'all' */}
          {datePreset === 'all' && renderSection(
            dayWord(1),
            <CalendarX size={15} color={color.mute} />,
            tomorrowEvents,
            () => router.push({
              pathname: '/events/list',
              params: {
                datePreset: 'tomorrow',
                ...(cityFilter ? { city: cityFilter } : {}),
              },
            } as any),
          )}

          {/* This Weekend — only shown when preset is 'all' */}
          {datePreset === 'all' && renderSection(
            tr('events.thisWeekend'),
            <CalendarX size={15} color={color.mute} />,
            weekendEvents,
            () => router.push({
              pathname: '/events/list',
              params: {
                datePreset: 'weekend',
                ...(cityFilter ? { city: cityFilter } : {}),
              },
            } as any),
          )}

          {/* Near Me */}
          {nearMeEvents.length > 0
            ? renderSection(
                tr('events.nearMe'),
                <Navigation size={15} color={color.signal} />,
                nearMeEvents,
              )
            : (
              <View style={styles.section}>
                <View style={styles.sectionHeader}>
                  <View style={styles.sectionTitleRow}>
                    <Navigation size={15} color={color.mute} />
                    <Text style={styles.sectionTitle}>{tr('events.nearMe')}</Text>
                  </View>
                </View>
                <Pressable
                  style={styles.nearMePrompt}
                  onPress={() => { void handleNearMeRequest(); }}
                  disabled={nearMeLoading}
                  accessibilityLabel={nearMeLoading ? tr('events.lookingForEventsNearby') : tr('events.findEventsNearYou')}
                  accessibilityState={{ busy: nearMeLoading, disabled: nearMeLoading }}
                  accessibilityRole="button"
                >
                  {nearMeLoading ? (
                    <ActivityIndicator size="small" color={color.signal} />
                  ) : (
                    <MapPin size={18} color={color.signal} />
                  )}
                  <View style={{ flex: 1 }}>
                    <Text style={styles.nearMeTitle}>
                      {nearMeLoading ? tr('events.lookingForEventsNearby2') : tr('events.findEventsNearYou')}
                    </Text>
                    {!nearMeLoading && (
                      <Text style={styles.nearMeSubtitle}>
                        {nearMeOutcome === 'empty'
                          ? tr('events.noEventsWithinRightNowTryWider', { distance: formatDistance(radiusKm, 'km') })
                          : nearMeOutcome === 'failed'
                            ? tr('events.weCouldntLoadEventsNearTapTry')
                            : nearMeOutcome === 'no_location'
                              ? tr('events.locationOffPortavaTurnDeviceSettings')
                              : tr('events.tapEnableLocationSeeWhatsHappeningClose')}
                      </Text>
                    )}
                  </View>
                </Pressable>
              </View>
            )
          }

          {/* Following */}
          {renderSection(
            tr('events.fromPeopleYouFollow'),
            <Users size={15} color={color.mute} />,
            followingEvents,
          )}

          {/* Circle Events */}
          {renderSection(
            tr('events.circleEvents'),
            <Users size={15} color={color.signal} />,
            circleEvents,
          )}

          {/* Category discovery rows — only when no category filter and no date preset */}
          {datePreset === 'all' && category === 'All' && FEATURED_CATEGORIES.map((cat) => {
            const items = categoryRows[cat] ?? [];
            if (items.length === 0) return null;
            return renderSection(
              categoryToShow(cat),
              <CalendarX size={15} color={color.mute} />,
              items,
              () => { setCategory(cat); setShowFilters(true); },
            );
          })}

          {/* Saved */}
          {renderSection(
            tr('events.savedSection'),
            <Bookmark size={15} color={color.mute} />,
            savedEvents,
          )}

          {/* What the viewer hosted or went to */}
          {renderSection(
            tr('events.yourPastEvents'),
            <Users size={15} color={color.mute} />,
            pastEvents,
          )}

          {/* Empty states */}
          {!loading && !hasContent && drafts.length === 0 && (
            error ? (
              <ErrorState message={error} onRetry={retry} />
            ) : !isAuthed ? (
              <EmptyState
                icon={CalendarX}
                title={tr('events.signSeeEvents')}
                description={tr('events.discoverEventsFromTravellersAround')}
              />
            ) : nearMeOutcome === 'no_location' ? (
              <EmptyState
                icon={MapPin}
                title={tr('events.locationNotAvailable')}
                description={tr('events.enableLocationDeviceSettingsFindEvents')}
              />
            ) : (
              <EmptyState
                icon={CalendarX}
                title={tr('events.noEventsYet')}
                description={tr('events.beFirstCreateEventCity')}
                primaryAction={{ label: tr('events.createAnEvent'), onPress: () => router.push('/events/create' as any) }}
              />
            )
          )}
          {/* Browse all events — always-visible entry point to the full filterable list */}
          <Pressable
            style={styles.browseAllBtn}
            onPress={() => router.push('/events/list' as any)}
          >
            <Text style={styles.browseAllText}>{tr('events.browseAllEvents')}</Text>
            <ChevronRight size={14} color={color.signal} />
          </Pressable>

          <NavBarFiller />
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container:          { flex: 1, backgroundColor: color.paper },
  header:             { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: space.md, borderBottomWidth: 1, borderBottomColor: color.haze, backgroundColor: color.paperRaised, gap: space.md },
  headerTitle:        { ...t.title, color: color.ink, fontWeight: '800', flex: 1 },
  headerActions:      { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  filterBtn:          { padding: 8, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  filterBtnActive:    { backgroundColor: color.ink, borderColor: color.ink },
  filterBadge:        { position: 'absolute', top: 2, end: 2, backgroundColor: color.signal, borderRadius: 6, minWidth: 12, height: 12, alignItems: 'center', justifyContent: 'center' },
  filterBadgeText:    { fontSize: 8, color: color.onInk, fontWeight: '700' },
  createBtn:          { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: color.ink, paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.pill },
  createBtnText:      { ...t.small, color: color.onInk, fontWeight: '700' },

  filterDrawer:       { backgroundColor: color.paperRaised, borderBottomWidth: 1, borderBottomColor: color.haze, paddingVertical: space.sm, gap: 4 },
  chipRow:            { paddingHorizontal: space.lg, gap: space.sm, alignItems: 'center' },
  chipLabel:          { ...t.small, color: color.mute, fontWeight: '600' },
  chip:               { paddingHorizontal: 12, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: color.haze },
  chipActive:         { backgroundColor: color.ink },
  chipText:           { ...t.small, color: color.mute, fontWeight: '600' },
  chipTextActive:     { color: color.onInk },

  cityRow:            { flexDirection: 'row', alignItems: 'center', marginHorizontal: space.lg, marginVertical: 4, paddingHorizontal: space.md, paddingVertical: 8, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paper, gap: 8 },
  cityInput:          { flex: 1, ...t.small, lineHeight: undefined, minHeight: 18, color: color.ink, padding: 0 },
  citySearchBtn:      { paddingHorizontal: 10, paddingVertical: 4, backgroundColor: color.signal, borderRadius: radius.pill },
  citySearchBtnText:  { ...t.stamp, color: color.onInk, fontWeight: '700' },

  activeCityPill:     { flexDirection: 'row', alignItems: 'center', gap: 5, alignSelf: 'flex-start', marginHorizontal: space.lg, marginTop: 6, paddingHorizontal: 10, paddingVertical: 4, backgroundColor: '#EEF2FF', borderRadius: radius.pill, borderWidth: 1, borderColor: '#C7D2FE' },
  activeCityText:     { ...t.stamp, color: color.signal, fontWeight: '600' },

  toggleRow:          { flexDirection: 'row', paddingHorizontal: space.lg, gap: space.sm, alignItems: 'center', paddingBottom: space.sm, flexWrap: 'wrap' },
  clearFilters:       { marginStart: 'auto' as any, paddingHorizontal: 12, paddingVertical: 6 },
  clearFiltersText:   { ...t.small, color: color.signal, fontWeight: '600' },

  invitesBanner:      { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.md, backgroundColor: '#F3E8FF', borderBottomWidth: 1, borderBottomColor: '#DDD6FE' },
  invitesBannerText:  { ...t.body, color: '#7C3AED', fontWeight: '600', flex: 1 },

  center:             { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xxl, gap: space.md },
  errorText:          { ...t.body, color: color.mute, textAlign: 'center' },
  retryBtn:           { paddingHorizontal: space.lg, paddingVertical: space.sm, backgroundColor: color.signal, borderRadius: radius.pill },
  retryText:          { ...t.small, color: color.onInk, fontWeight: '700' },

  body:               { paddingBottom: 80 },

  section:            { paddingTop: space.lg },
  sectionHeader:      { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: space.lg, marginBottom: space.sm },
  sectionTitleRow:    { flexDirection: 'row', alignItems: 'center', gap: 6 },
  sectionTitle:       { ...t.body, color: color.ink, fontWeight: '700', flexShrink: 1 },
  seeAll:             { flexDirection: 'row', alignItems: 'center', gap: 2 },
  seeAllText:         { ...t.small, color: color.signal, fontWeight: '600' },
  hList:              { paddingHorizontal: space.lg, gap: space.md, paddingEnd: space.lg },
  hCard:              { width: 280 },

  draftCard:          { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: space.md, borderBottomWidth: 1, borderBottomColor: color.haze, gap: space.md },
  draftDiscardBtn:    { paddingHorizontal: space.sm, paddingVertical: 4 },
  draftDiscardText:   { ...t.small, color: '#DC2626', fontWeight: '600' },
  draftTitle:         { ...t.body, color: color.ink, fontWeight: '600' },
  draftMeta:          { ...t.small, color: color.faint },

  nearMePrompt:       { flexDirection: 'row', alignItems: 'center', gap: space.md, marginHorizontal: space.lg, padding: space.lg, backgroundColor: color.paperRaised, borderRadius: radius.lg, borderWidth: 1, borderColor: color.haze, ...shadow.card },
  nearMeTitle:        { ...t.body, color: color.ink, fontWeight: '700' },
  nearMeSubtitle:     { ...t.small, color: color.mute, marginTop: 2 },

  emptyState:         { alignItems: 'center', paddingVertical: 80, paddingHorizontal: space.xxl, gap: space.md },
  emptyTitle:         { ...t.title, color: color.ink, fontSize: 20, fontWeight: '800' },
  emptySub:           { ...t.body, color: color.mute, textAlign: 'center', maxWidth: 280 },
  emptyBtn:           { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: color.signal, paddingHorizontal: space.lg, paddingVertical: space.md, borderRadius: radius.pill, marginTop: space.sm, ...shadow.card },
  emptyBtnText:       { ...t.body, color: color.onInk, fontWeight: '700' },

  browseAllBtn:       { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, marginHorizontal: space.lg, marginTop: space.lg, marginBottom: space.sm, paddingVertical: space.md, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  browseAllText:      { ...t.body, color: color.signal, fontWeight: '700', flexShrink: 1 },
  yourEventsNote:     { ...t.small, color: color.mute, paddingHorizontal: space.lg, paddingBottom: space.sm },
  yourEventsErrorRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.lg, paddingBottom: space.sm },
  yourEventsErrorText: { ...t.small, color: color.mute, flex: 1 },
  yourEventsRetryText: { ...t.small, color: color.signal, fontWeight: '600' },
});


// Wrapped: a render throw (e.g. a malformed event row) must show the
// recoverable error screen, never a blank Events tab (beta-audit fix).
export default function EventsTabScreenBoundary() {
  const scope = usePrivateSurfaceKey();
  const { userId, isAuthed, configured } = useSession();
  return (
    <ScreenErrorBoundary key={JSON.stringify([scope, userId, isAuthed, configured])}>
      <EventsTabScreen />
    </ScreenErrorBoundary>
  );
}
