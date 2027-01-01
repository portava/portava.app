/**
 * Events tab — /(tabs)/events
 *
 * Sections: Today, Tomorrow, This Weekend, Near Me (GPS-gated), Following, Saved,
 * Your Drafts, Pending Invites banner, category-based rows.
 * Filter bar: date presets, city text input, radius chips, free/verified/capacity toggles,
 * category chips.
 */
import { fromEvent, isHiddenCard, useHiddenChoices } from '../../src/services/hiddenChoices';
import { brand, corner, displayText, voice } from '../../src/theme/brand';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, ScrollView, Pressable, ActivityIndicator,
  StyleSheet, RefreshControl, FlatList, Alert, TextInput, Platform,
} from 'react-native';
import { useNavBarScrollHandler, NavBarFiller } from '../../src/hooks/useNavBarCollapse';
import { router } from 'expo-router';
import { ScreenErrorBoundary } from '@/components/ScreenErrorBoundary';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey';
import { captureMessagingOwnerRequest } from '../../src/services/messagingOwnerRequest';
import type { OwnedApiContext } from '../../src/services/ownedApiRequest';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ArrowRight, CalendarDays, CalendarX, MapPin, Plus, Search, SlidersHorizontal, X,
} from 'lucide-react-native';
import {
  listEvents, listMyEvents, listFollowingEvents, listCircleEvents, getSavedEvents, readEventBookmarks, getMyDrafts, getMyEventInvites,
  saveEvent, unsaveEvent, deleteDraft,
  type EventListItem, type EventDraft, type EventInvite,
} from '../../src/services/events';
import {
  todayRange, tomorrowRange, weekendRange, next7Range, upcomingRange,
} from '../../src/lib/eventDateTime';
import { effectiveEventState, getAttendeeActionSet } from '../../src/lib/eventRoleActions';
import { EventTicket, EventTicketsWaiting } from '../../src/components/events/EventTicket';
import { PageHero, useHeroClock } from '../../src/components/trips/PageHero';
import { CityPhoto } from '../../src/components/ui/CityPhoto';
import { PageClock } from '../../src/components/ui/DarkPage';
import { TicketTear } from '../../src/components/ui/Ticket';
import { EmptyState } from '../../src/components/ui/EmptyState';
import { FormScrollView } from '../../src/components/ui/FormScrollView';
import { ErrorState } from '../../src/components/ui/ErrorState';
import { useSession } from '../../src/context/SessionContext';
import { useLocationContext } from '../../src/context/LocationContext';
import { avatar } from '../../src/theme/tokens';
import { useScreenTiming } from '../../src/hooks/useScreenTiming';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { _clearSnapshot } from '../../src/hooks/snapshotCacheUtils'; import { spokenValue } from '../../src/lib/spokenValue.ts'; import { webState } from '../../src/lib/spokenOnWeb.ts';

// ── Date preset helpers ───────────────────────────────────────────────────────

// Range helpers live in src/lib/eventDateTime (shared + unit-tested).

/** Nobody closes an event on the server when its time is over: the clock says it. */
const stateNow = (event: EventListItem) => effectiveEventState(event.state, event.startsAt, event.endsAt);
const isOver = (event: EventListItem) => stateNow(event) === 'completed';

// ── Constants ─────────────────────────────────────────────────────────────────

const CATEGORIES = ['All', 'Hiking', 'Food', 'Music', 'Art', 'Nightlife', 'Sports', 'Wellness', 'Travel'];

// Categories shown as dedicated discovery rows (when no date filter is active)
const FEATURED_CATEGORIES = ['Hiking', 'Food', 'Music', 'Nightlife'];

type DatePreset = 'all' | 'today' | 'tomorrow' | 'weekend' | 'next7';
const DATE_PRESETS: { key: DatePreset; label: string }[] = [
  { key: 'all',      label: 'Any time' },
  { key: 'today',    label: 'Today' },
  { key: 'tomorrow', label: 'Tomorrow' },
  { key: 'weekend',  label: 'Weekend' },
  { key: 'next7',    label: 'Next 7 days' },
];

const RADIUS_OPTIONS: { label: string; km: number }[] = [
  { label: '5 km',  km: 5 },
  { label: '25 km', km: 25 },
  { label: '50 km', km: 50 },
  { label: '100 km', km: 100 },
];

function datePresetToRange(preset: DatePreset): { dateFrom?: string; dateTo?: string } {
  if (preset === 'today')    return todayRange();
  if (preset === 'tomorrow') return tomorrowRange();
  if (preset === 'weekend')  return weekendRange();
  if (preset === 'next7')    return next7Range();
  return {};
}

function formatDraftDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

const STEP_LABELS_MAP: Record<DatePreset, string> = {
  all:      'Upcoming',
  today:    'Today',
  tomorrow: 'Tomorrow',
  weekend:  'This Weekend',
  next7:    'Next 7 Days',
};

/** What is printed large on the tile of a day: the date of that day, or how many days it covers. */
function dayPrint(preset: DatePreset): string | null {
  if (preset === 'all') return null;
  if (preset === 'next7') return '7';
  const { dateFrom, dateTo } = datePresetToRange(preset);
  const from = new Date(dateFrom!).getDate();
  return preset === 'weekend' ? `${from}-${new Date(dateTo!).getDate()}` : String(from);
}

type EventsOwner = Required<Pick<OwnedApiContext, 'owner' | 'isCurrent'>>;

/** `topInset`: the height taken by what floats over the top of this page, where it is shown inside the Trips page. */
function EventsTabScreen({ topInset }: { topInset?: number }) {
  const insets = useSafeAreaInsets();
  const { isAuthed, configured, userId } = useSession();
  const { locationState, requestLocation } = useLocationContext();
  const navScrollHandler = useNavBarScrollHandler();
  const { onScroll, onHeroLayout, past } = useHeroClock(navScrollHandler, insets.top);
  const { markFirstContent, epoch } = useScreenTiming('Events');

  // A card includes live audience, invitation and availability facts. Retire
  // legacy copies without reading them into this or a later session.
  useEffect(() => {
    if (userId) _clearSnapshot(AsyncStorage, 'events', userId);
  }, [userId]);

  const [refreshing, setRefreshing] = useState(false);
  const list = useRef<ScrollView>(null);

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
  const [category, setCategory]               = useState('All');
  const [datePreset, setDatePreset]           = useState<DatePreset>('all');
  const [cityInput, setCityInput]             = useState('');
  const [cityFilter, setCityFilter]           = useState('');
  const [radiusKm, setRadiusKm]               = useState(25);
  // No "Free" / "Verified host" / "Spots available" filters: GET /events never read free,
  // verifiedHostOnly or capacityAvailable, so those chips lit up and filtered nothing.

  // ── Near-me location request ───────────────────────────────────────────────
  const [nearMeRequested, setNearMeRequested] = useState(false);
  const [nearMeLoading, setNearMeLoading]     = useState(false);
  const [nearMeOutcome, setNearMeOutcome]     = useState<'idle' | 'empty' | 'failed' | 'no_location'>('idle'); const nearMeLine = nearMeOutcome === 'empty' ? `No events within ${radiusKm} km right now. Try a wider radius, or tap to look again.` : nearMeOutcome === 'failed' ? "We couldn't load events near you. Tap to try again." : nearMeOutcome === 'no_location' ? 'Location is off for Rumazi. Turn it on in your device settings, or search by city.' : "Tap to enable location and see what's happening close by";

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
                setError(previous => previous ?? 'Some bookmarks could not be checked.');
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
      if (!mainRes.ok) setError('Failed to load events');
      else if (incomplete) setError('Some event sections could not be checked.');
      // Let the authorized primary sections paint while secondary rows load.
      setLoading(false);
      // What the viewer hosted or went to. "Your events" shows only what is not over.
      void listMyEvents(10, context, true).then(over => {
        if (!current()) return;
        const items = over.ok ? (over.data?.events ?? []).filter(e => !myIds.has(e.id)) : [];
        setPastEvents(items);
        checkBookmarks.current?.(items);
        if (!over.ok) setError(previous => previous ?? 'Some event sections could not be checked.');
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
        if (catResults.some(r => !r.ok)) setError(previous => previous ?? 'Some event sections could not be checked.');
      }
    } catch {
      if (!current()) return;
      clearCards();
      setError('Failed to load events');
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
      setError(isAuthed ? 'We could not check your session. Please try again.' : null);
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
        Alert.alert('Draft removal unconfirmed', 'Check the latest version before trying again.');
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
        Alert.alert('Bookmark update unconfirmed', 'Checking your saved events.');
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
          <Text accessibilityRole="header" style={styles.sectionTitle}>{title}</Text>
          {onSeeAll && (
            <Pressable
              style={styles.seeAll}
              onPress={onSeeAll}
              accessibilityLabel={`See all ${title} events`}
              accessibilityRole="button"
            >
              <Text style={styles.seeAllText}>See all</Text>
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
            <EventTicket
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
              state={stateNow(item)}
              myRsvp={item.myRsvp ?? undefined}
              isSaved={savedIds.has(item.id)} hosting={item.isHost}
              coverDisclaimerRequired={item.coverDisclaimerRequired}
              coverDisclaimerText={item.coverDisclaimerText}
              onPress={() => router.push(`/event/${item.id}` as any)}
              onToggleSave={knowsBookmark(item.id) ? () => handleSaveToggle(item) : undefined}
              onRsvp={getAttendeeActionSet(null, item.state).canRsvp && !isOver(item) ? () => router.push(`/event/${item.id}` as any) : undefined}
            />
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
    <View style={styles.container}>
      <PageClock past={past} />
      <FormScrollView ref={list} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
        testID="events-list"
        style={Platform.OS === 'web' && ({ scrollPaddingTop: topInset ?? 0, scrollPaddingBottom: 96 + insets.bottom } as object) /* the keyboard stops clear of what floats above and below */}
        contentContainerStyle={styles.body}
        onScroll={onScroll}
        scrollEventThrottle={16}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => { void load(true); }} tintColor={brand.orange} />
        }
      >
        <PageHero
          scene="nightlife"
          lead={cityFilter ? 'Out in' : 'Get out'}
          accent={cityFilter || 'there'}
          onLayout={onHeroLayout}
          share={0.46}
          top={
            <View style={[styles.header, { paddingTop: topInset ?? insets.top + 8 }]}>
              {topInset === undefined ? <Text accessibilityRole="header" style={styles.headerTitle}>Events</Text> : null}
            </View>
          }
        >
          <View style={styles.headerActions}>
            <Pressable
              style={({ pressed }) => [styles.createBtn, pressed && styles.pressed]}
              onPress={() => router.push('/events/create' as any)}
              accessibilityLabel="Create event"
              accessibilityRole="button"
            >
              <Plus size={20} strokeWidth={2.4} color={brand.ink} />
              <Text style={styles.button}>Create event</Text>
            </Pressable>
            <Pressable accessibilityState={{ expanded: showFilters }} {...webState({ expanded: showFilters })}
              style={({ pressed }) => [styles.filterBtn, (showFilters || activeFilters > 0) && styles.filterBtnActive, pressed && styles.pressed]}
              onPress={() => setShowFilters((v) => !v)}
              accessibilityLabel={activeFilters > 0 ? `Filters (${activeFilters} active)` : 'Filters'}
              accessibilityRole="button"
            >
              <SlidersHorizontal size={19} strokeWidth={2.2} color={brand.paper} />
              <Text style={[styles.button, styles.light]}>Filters</Text>
              {activeFilters > 0 && (
                <View style={styles.filterBadge}>
                  <Text style={styles.filterBadgeText}>{activeFilters}</Text>
                </View>
              )}
            </Pressable>
          </View>
        </PageHero>

        {/* Filters */}
        {showFilters && (
          <View style={styles.filterDrawer}>
            {/* City text input */}
            <View style={styles.cityRow}>
              <MapPin size={20} strokeWidth={2.2} color={brand.ink} />
              <TextInput
                style={styles.cityInput}
                placeholder="Filter by city (e.g. Paris)" accessibilityLabel="Filter by city"
                placeholderTextColor={brand.secondary}
                value={cityInput}
                onChangeText={setCityInput}
                onSubmitEditing={handleCitySubmit}
                returnKeyType="search"
              />
              {cityInput.length > 0 && (
                <Pressable
                  onPress={clearCityFilter}
                  style={styles.cityClear}
                  accessibilityLabel="Clear city filter"
                  accessibilityRole="button"
                >
                  <X size={18} strokeWidth={2.2} color={brand.ink} />
                </Pressable>
              )}
              {cityInput.length > 0 && cityInput !== cityFilter && (
                <Pressable
                  style={({ pressed }) => [styles.citySearchBtn, pressed && styles.pressed]}
                  onPress={handleCitySubmit}
                  accessibilityLabel="Search"
                  accessibilityRole="button"
                >
                  <Search size={20} strokeWidth={2.4} color={brand.ink} />
                </Pressable>
              )}
            </View>

            {/* Radius chips — shown when near-me has results or location is available */}
            {(nearMeEvents.length > 0 || locationState.coords) && (
              <View style={styles.chipRow}>
                <Text style={styles.chipLabel}>Radius</Text>
                {RADIUS_OPTIONS.map((r) => (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: Boolean(radiusKm === r.km) }} {...webState({ selected: radiusKm === r.km })}
                    key={r.km}
                    style={[styles.chip, radiusKm === r.km && styles.chipActive]}
                    onPress={() => { setRadiusKm(r.km); if (locationState.coords) handleNearMeRequest(r.km); }}
                  >
                    <Text style={[styles.chipText, radiusKm === r.km && styles.light]}>{r.label}</Text>
                  </Pressable>
                ))}
              </View>
            )}

            {/* Category chips */}
            <View style={styles.chipRow}>
              {CATEGORIES.map((cat) => (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: Boolean(category === cat) }} {...webState({ selected: category === cat })}
                  key={cat}
                  style={[styles.chip, category === cat && styles.chipActive]}
                  onPress={() => setCategory(cat)}
                >
                  <Text style={[styles.chipText, category === cat && styles.light]}>{cat}</Text>
                </Pressable>
              ))}
            </View>

            {/* Toggle filters. "Free", "Verified host" and "Spots available" were here and showed as active
                while the server ignored all three (GET /events reads none of them) — removed until it does. */}
            {activeFilters > 0 && (
              <Pressable accessibilityRole="button"
                style={({ pressed }) => [styles.clearFilters, pressed && styles.pressed]}
                onPress={() => {
                  setCategory('All');
                  setDatePreset('all');
                  clearCityFilter();
                }}
              >
                <Text style={styles.clearFiltersText}>Clear all</Text>
              </Pressable>
            )}
          </View>
        )}

        {/* The days. In reach without opening the filters: when is the first thing to decide about going out. */}
        <ScrollView keyboardShouldPersistTaps="handled"
          horizontal showsHorizontalScrollIndicator={false} style={styles.daysRail}
          contentContainerStyle={styles.days}
        >
          {DATE_PRESETS.map((p) => {
            const on = datePreset === p.key;
            const print = dayPrint(p.key);
            return (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={p.label} accessibilityValue={spokenValue(print)}
                accessibilityState={{ selected: on }} {...webState({ selected: on })}
                key={p.key}
                style={({ pressed }) => [styles.day, on && styles.dayOn, pressed && styles.pressed]}
                onPress={() => setDatePreset(p.key)}
              >
                {print
                  ? <Text style={[styles.dayNumber, on && styles.light]}>{print}</Text>
                  : <CalendarDays size={30} strokeWidth={2.1} color={on ? brand.paper : brand.ink} />}
                <Text style={[styles.dayText, on && styles.light]}>{p.label}</Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {/* Active city filter pill */}
        {cityFilter ? (
          <View style={styles.activeCityPill}>
            <MapPin size={17} strokeWidth={2.3} color={brand.ink} />
            <Text style={styles.activeCityText}>{cityFilter}</Text>
            <Pressable
              onPress={clearCityFilter}
              style={styles.cityClear}
              accessibilityLabel="Clear active city filter"
              accessibilityRole="button"
            >
              <X size={17} strokeWidth={2.3} color={brand.ink} />
            </Pressable>
          </View>
        ) : null}

        {/* Invites banner */}
        {!loading && pendingInvites.length > 0 && (
          <Pressable
            style={({ pressed }) => [styles.invitesBanner, pressed && styles.pressed]}
            onPress={() => router.push('/events/invites' as any)}
            accessibilityLabel={`${pendingInvites.length} pending event ${pendingInvites.length === 1 ? 'invite' : 'invites'}`}
            accessibilityRole="button"
          >
            <Text style={styles.invitesCount}>{pendingInvites.length}</Text>
            <TicketTear ground={brand.paper} line="#7E2414" vertical />
            <Text style={styles.invitesBannerText}>
              {pendingInvites.length === 1
                ? 'You have 1 pending event invite'
                : `You have ${pendingInvites.length} pending event invites`}
            </Text>
            <ArrowRight size={21} strokeWidth={2.3} color={brand.ink} />
          </Pressable>
        )}

      {loading && !refreshing ? (
        [1, 2].map((i) => <View key={i} style={styles.waiting}><EventTicketsWaiting /></View>)
      ) : error && !hasContent && drafts.length === 0 ? (
        <ErrorState message={error ?? 'Failed to load events'} onRetry={retry} />
      ) : (
        <>

          {/* Drafts */}
          {drafts.length > 0 && (
            <View style={styles.section}>
              <View style={styles.sectionHeader}>
                <Text accessibilityRole="header" style={styles.sectionTitle}>Your drafts</Text>
              </View>
              {drafts.map((d) => (
                <View key={d.id} style={styles.draftCard}>
                  <Pressable style={({ pressed }) => [styles.draftWords, pressed && styles.pressed]} accessibilityRole="button"
                    onPress={() => router.push({ pathname: '/events/create', params: { draftId: d.id } } as any)}
                  >
                    <Text style={styles.draftTitle} numberOfLines={2}>{d.title ?? 'Untitled draft'}</Text>
                    <Text style={styles.draftMeta}>Saved {formatDraftDate(d.updatedAt)}</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => {
                      const active = focused.current;
                      const reviewed = page.current;
                      Alert.alert('Discard draft?', 'This draft will be permanently deleted.', [
                        { text: 'Cancel', style: 'cancel' },
                        {
                          text: 'Discard', style: 'destructive',
                          onPress: () => discard(d, active, reviewed),
                        },
                      ]);
                    }}
                    disabled={discarding !== null}
                    accessibilityRole="button"
                    accessibilityLabel={discarding === d.id ? 'Discarding draft' : 'Discard draft'}
                    accessibilityState={{ busy: discarding === d.id, disabled: discarding !== null }}
                    style={({ pressed }) => [styles.draftDiscardBtn, pressed && styles.pressed]}
                  >
                    <Text style={styles.draftDiscardText}>{discarding === d.id ? 'Discarding…' : 'Discard'}</Text>
                  </Pressable>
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
                  'Your events',
                  myEvents,
                  undefined,
                  true,
                )
              : myEventsError
                ? (
                  <View style={styles.section}>
                    <View style={styles.sectionHeader}>
                      <Text accessibilityRole="header" style={styles.sectionTitle}>Your events</Text>
                    </View>
                    <View style={styles.yourEventsErrorRow}>
                      <Text style={styles.yourEventsErrorText}>
                        Couldn't load your events.
                      </Text>
                      <Pressable
                        onPress={() => load()}
                        accessibilityLabel="Retry loading your events"
                        accessibilityRole="button"
                        style={({ pressed }) => [styles.retry, pressed && styles.pressed]}
                      >
                        <Text style={[styles.button, styles.light]}>Retry</Text>
                      </Pressable>
                    </View>
                  </View>
                )
                : (todayEvents.length > 0 || tomorrowEvents.length > 0 || weekendEvents.length > 0) && (
                  <View style={styles.section}>
                    <View style={styles.sectionHeader}>
                      <Text accessibilityRole="header" style={styles.sectionTitle}>Your events</Text>
                    </View>
                    <Text style={styles.yourEventsNote}>
                      Your upcoming events are listed in the sections below.
                    </Text>
                  </View>
                )
          )}

          {/* Upcoming (or the active date preset) */}
          {renderSection(
            datePreset === 'all' ? 'Upcoming' : STEP_LABELS_MAP[datePreset] ?? 'Upcoming',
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
            'Tomorrow',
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
            'This Weekend',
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
                'Near Me',
                nearMeEvents,
              )
            : (
              <View style={styles.section}>
                <View style={styles.sectionHeader}>
                  <Text accessibilityRole="header" style={styles.sectionTitle}>Near Me</Text>
                </View>
                <Pressable
                  style={({ pressed }) => [styles.nearMePrompt, pressed && styles.pressed]}
                  onPress={() => { void handleNearMeRequest(); }}
                  disabled={nearMeLoading}
                  accessibilityLabel={nearMeLoading ? 'Looking for events nearby' : 'Find events near you'} accessibilityValue={spokenValue(!nearMeLoading && nearMeLine)}
                  accessibilityState={{ busy: nearMeLoading, disabled: nearMeLoading }}
                  accessibilityRole="button"
                >
                  <CityPhoto scene="crowd" shade="even" width={900} height={620} style={StyleSheet.absoluteFill} />
                  <View style={styles.nearMeGo}>
                    {nearMeLoading ? <ActivityIndicator size="small" color={brand.ink} /> : <MapPin size={22} strokeWidth={2.3} color={brand.ink} />}
                  </View>
                  <View style={styles.nearMeWords}>
                    <Text style={styles.nearMeTitle}>
                      {nearMeLoading ? 'Looking for events nearby…' : 'Find events near you'}
                    </Text>
                    {!nearMeLoading && (
                      <Text style={styles.nearMeSubtitle}>{nearMeLine}</Text>
                    )}
                  </View>
                </Pressable>
              </View>
            )
          }

          {/* Following */}
          {renderSection(
            'From people you follow',
            followingEvents,
          )}

          {/* Circle Events */}
          {renderSection(
            'Circle Events',
            circleEvents,
          )}

          {/* Category discovery rows — only when no category filter and no date preset */}
          {datePreset === 'all' && category === 'All' && FEATURED_CATEGORIES.map((cat) => {
            const items = categoryRows[cat] ?? [];
            if (items.length === 0) return null;
            return renderSection(
              cat,
              items,
              // The filters are at the top. There it shows what this page is of now.
              () => { setCategory(cat); setShowFilters(true); list.current?.scrollTo?.({ y: 0, animated: false }); },
            );
          })}

          {/* Saved */}
          {renderSection(
            'Saved',
            savedEvents,
          )}

          {/* What the viewer hosted or went to */}
          {renderSection(
            'Your past events',
            pastEvents,
          )}

          {/* Empty states */}
          {!loading && !hasContent && drafts.length === 0 && (
            error ? (
              <ErrorState message={error} onRetry={retry} />
            ) : !isAuthed ? (
              <EmptyState
                icon={CalendarX}
                title="Sign in to see events"
                description="Discover events from travelers around you."
                primaryAction={{ label: 'Sign in', onPress: () => router.push('/(auth)/sign-in' as any) }}
              />
            ) : nearMeOutcome === 'no_location' ? (
              <EmptyState
                icon={MapPin}
                title="Location not available"
                description="Enable location in your device settings to find events near you, or browse by city."
              />
            ) : (
              <EmptyState
                icon={CalendarX}
                title="No events yet"
                description="Be the first. Create an event for your city."
                primaryAction={{ label: 'Create an event', onPress: () => router.push('/events/create' as any) }}
              />
            )
          )}
          {/* Browse all events — always-visible entry point to the full filterable list */}
          <Pressable accessibilityRole="button"
            style={({ pressed }) => [styles.browseAllBtn, pressed && styles.pressed]}
            onPress={() => router.push('/events/list' as any)}
          >
            <Text style={[styles.button, styles.light]}>Browse all events</Text>
            <ArrowRight size={19} strokeWidth={2.4} color={brand.accent} />
          </Pressable>
        </>
      )}

        <NavBarFiller />
      </FormScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container:          { flex: 1, backgroundColor: brand.paper },
  pressed:            { transform: [{ scale: 0.975 }], opacity: 0.9 },
  light:              { color: brand.paper },
  button:             { ...voice.button, color: brand.ink, flexShrink: 1 },

  header:             { paddingHorizontal: 24, minHeight: 52, justifyContent: 'flex-end' },
  headerTitle:        { ...voice.section, color: brand.paper },
  headerActions:      { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 },
  createBtn:          { flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 52, borderRadius: 26, paddingLeft: 18, paddingRight: 22, paddingVertical: 13, backgroundColor: brand.paper },
  filterBtn:          { flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 52, borderRadius: 26, paddingHorizontal: 16, paddingVertical: 11, borderWidth: 2, borderColor: 'transparent', backgroundColor: 'rgba(255,255,255,0.18)' },
  filterBtnActive:    { borderColor: brand.paper }, // an ink pill cannot be seen on the dark end of the photograph
  filterBadge:        { minWidth: 24, borderRadius: 12, paddingHorizontal: 7, paddingVertical: 3, alignItems: 'center', backgroundColor: brand.orange },
  filterBadgeText:    { ...voice.print, fontWeight: '800', color: brand.ink },

  filterDrawer:       { marginHorizontal: 16, marginTop: 14, padding: 14, gap: 16, borderRadius: corner.card, backgroundColor: brand.soft },
  chipRow:            { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  chipLabel:          { ...voice.button, color: brand.ink, marginRight: 4 },
  chip:               { minHeight: 44, justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 9, borderRadius: 22, backgroundColor: brand.paper },
  chipActive:         { backgroundColor: brand.ink },
  chipText:           { ...voice.button, fontSize: 15, color: brand.ink },

  cityRow:            { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56, borderRadius: 28, paddingLeft: 18, paddingRight: 6, paddingVertical: 6, backgroundColor: brand.paper },
  cityInput:          { flex: 1, minWidth: 0, minHeight: 44, fontSize: 17, letterSpacing: -0.3, color: brand.ink, padding: 0 },
  cityClear:          { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  citySearchBtn:      { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.orange },
  clearFilters:       { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingHorizontal: 6 },
  clearFiltersText:   { ...voice.button, color: brand.strong },

  daysRail:           { flexGrow: 0 },
  days:               { paddingHorizontal: 16, paddingTop: 14, gap: 8 },
  day:                { minWidth: 88, minHeight: 88, justifyContent: 'space-between', gap: 6, paddingHorizontal: 14, paddingVertical: 12, borderRadius: corner.ticket, backgroundColor: brand.soft },
  dayOn:              { backgroundColor: brand.ink },
  dayNumber:          { fontSize: 32, lineHeight: 34, fontWeight: '900', letterSpacing: -1.3, color: brand.ink },
  dayText:            { fontSize: 14, lineHeight: 18, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },

  activeCityPill:     { flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start', maxWidth: '100%', marginHorizontal: 16, marginTop: 12, minHeight: 44, paddingLeft: 16, borderRadius: 22, backgroundColor: brand.tint },
  activeCityText:     { ...voice.button, color: brand.ink, flexShrink: 1 },

  invitesBanner:      { flexDirection: 'row', alignItems: 'center', gap: 12, marginHorizontal: 16, marginTop: 14, minHeight: 84, paddingLeft: 20, paddingRight: 20, borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.orange },
  invitesCount:       { ...voice.code, color: brand.ink, fontVariant: ['tabular-nums'] },
  invitesBannerText:  { ...voice.card, fontSize: 18, lineHeight: 22, color: brand.ink, flex: 1, paddingVertical: 14 },

  body:               { flexGrow: 1 },
  waiting:            { paddingTop: 34 },

  section:            { paddingTop: 34, gap: 14 },
  sectionHeader:      { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingHorizontal: 20 },
  sectionTitle:       { ...voice.section, color: brand.ink, flexShrink: 1 },
  seeAll:             { minHeight: 44, minWidth: 44, justifyContent: 'center' },
  seeAllText:         { fontSize: 15, fontWeight: '700', letterSpacing: -0.3, color: brand.strong },
  hList:              { paddingHorizontal: 16, gap: 12 },

  draftCard:          { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, marginHorizontal: 16, marginTop: -4, paddingLeft: 18, paddingRight: 12, paddingVertical: 12, borderRadius: corner.ticket, backgroundColor: brand.soft },
  draftWords:         { flexGrow: 1, flexShrink: 1, flexBasis: 150, minHeight: 48, justifyContent: 'center', gap: 2 },
  draftDiscardBtn:    { minHeight: 44, justifyContent: 'center', borderRadius: 22, paddingHorizontal: 16, backgroundColor: brand.paper },
  draftDiscardText:   { fontSize: 15, lineHeight: 19, fontWeight: '700', letterSpacing: -0.3, color: '#B3261E' },
  draftTitle:         { ...voice.card, fontSize: 18, lineHeight: 22, color: brand.ink },
  draftMeta:          { fontSize: 14, lineHeight: 19, letterSpacing: -0.2, color: '#5D5D64' },

  nearMePrompt:       { minHeight: 208, justifyContent: 'space-between', gap: 24, marginHorizontal: 16, padding: 20, borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.ink },
  nearMeGo:           { width: avatar.s52, height: avatar.s52, borderRadius: avatar.s52 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.orange },
  nearMeWords:        { gap: 6 },
  nearMeTitle:        { ...displayText(30), lineHeight: 33, color: brand.paper },
  nearMeSubtitle:     { fontSize: 15, lineHeight: 21, letterSpacing: -0.2, color: brand.paper },

  browseAllBtn:       { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, marginHorizontal: 16, marginTop: 34, minHeight: 56, borderRadius: 28, paddingHorizontal: 24, paddingVertical: 15, backgroundColor: brand.ink },
  yourEventsNote:     { fontSize: 15, lineHeight: 21, letterSpacing: -0.2, color: brand.secondary, paddingHorizontal: 20, marginTop: -6 },
  yourEventsErrorRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, marginHorizontal: 16, paddingLeft: 18, paddingRight: 12, paddingVertical: 12, borderRadius: corner.ticket, backgroundColor: brand.soft },
  yourEventsErrorText: { ...voice.button, color: brand.ink, flexGrow: 1, flexShrink: 1, flexBasis: 160 },
  retry:              { minHeight: 44, justifyContent: 'center', borderRadius: 22, paddingHorizontal: 20, backgroundColor: brand.ink },
});


// Wrapped: a render throw (e.g. a malformed event row) must show the
// recoverable error screen, never a blank Events tab (beta-audit fix).
export default function EventsTabScreenBoundary({ topInset }: { topInset?: number }) {
  const scope = usePrivateSurfaceKey();
  const { userId, isAuthed, configured } = useSession();
  return (
    <ScreenErrorBoundary key={JSON.stringify([scope, userId, isAuthed, configured])}>
      <EventsTabScreen topInset={topInset} />
    </ScreenErrorBoundary>
  );
}
