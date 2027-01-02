import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import {
  Alert, View, Text, Pressable, ScrollView, StyleSheet, Platform, findNodeHandle, Animated,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useFocusEffect, useRouter } from 'expo-router';
import { ArrowRight, Plus, Lock, Map as MapIcon, List, RotateCcw, AlertTriangle, Settings2, RefreshCw, Route } from 'lucide-react-native';
import type { TripPlanItem, TripPlanCategory } from '../../../types/models.ts';
import { fetchTripPlan, fetchTripPlanMap, type TripPlanResult } from './tripPlan.ts';
import { useTripPlanMap, visibleMapStops } from './useTripPlanMap.ts';
import { usePlanSync } from '../../../hooks/usePlanSync.ts';
import { planDay, planEndInstant, planTimeKey } from '../../../lib/planTime.ts';
import { localDateKey } from '../../../utils/localDate.ts'; import { formatISODay } from '../../../lib/dateTime/formatters.ts';
import { avatar, dot } from '../../../theme/tokens.ts'; import { brand, corner, displayText, voice } from '../../../theme/brand.ts';
import { CityPhoto } from '../../../components/ui/CityPhoto.tsx'; import { CardWaiting, SIDE } from '../shared/tripLook.tsx'; import { PanelLead, PlanButton, PlanOutage, planCard } from './planKit.tsx';
import { AddToPlanSheet } from '../../../components/AddToPlanSheet.tsx';
import { TimelineView, type DayBucket } from '../../../components/itinerary/TimelineView.tsx';
import { ItineraryMapView } from '../../../components/itinerary/MapView';
import type { PlanEditBuffer, PlanEditDraft } from './planEditBuffer.ts';
import { PlanItemSheet } from '../../../components/itinerary/PlanItemSheet.tsx'; import { mayEditPlanItem } from '../../../lib/privatePlan.ts';
import { TripPlanSettingsSheet } from './TripPlanSettingsSheet.tsx';
import { SafeReturnSetupSheet } from '../../../components/safeReturn/SafeReturnSetupSheet.tsx';
import { endSafeReturnCheck, useSafeReturnSetup } from '../../../components/safeReturn/useSafeReturnSetup.ts';
import { closeThenRun } from '../../../lib/deferredNavigate.ts';
import { ActiveSafeReturnCard } from '../../../components/safeReturn/ActiveSafeReturnCard.tsx';
import { MissedCheckinPrompt } from '../../../components/safeReturn/MissedCheckinPrompt.tsx';
import { getSuggestion } from '../../../services/safeReturn.ts';
import { RouteBuilderSheet, type RouteStopDraft } from '../../../components/RouteBuilderSheet.tsx';

// ── Category filter data ───────────────────────────────────────────────────────

const CAT_CHIPS: { key: TripPlanCategory | 'all'; label: string }[] = [
  { key: 'all',           label: 'All' },
  { key: 'accommodation', label: 'Stay' },
  { key: 'activity',      label: 'Activity' },
  { key: 'dining',        label: 'Dining' },
  { key: 'transport',     label: 'Transport' }, { key: 'layover', label: 'Layover' },
  { key: 'meeting_point', label: 'Meetup' },
  { key: 'free_time',     label: 'Free time' },
  { key: 'other',         label: 'Other' },
];

// ── Helpers ───────────────────────────────────────────────────────────────────

function dayChipLabel(key: string, tripStartDate: string | null | undefined): string {
  if (key === '__unscheduled__') return 'Unscheduled';
  const d = new Date(key + 'T00:00:00');
  if (isNaN(d.getTime())) return key;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const tomorrow = new Date(today); tomorrow.setDate(today.getDate() + 1);
  const ms = d.getTime();
  if (ms === today.getTime()) return 'Today';
  if (ms === tomorrow.getTime()) return 'Tomorrow';
  if (tripStartDate) {
    const start = new Date(tripStartDate + 'T00:00:00');
    if (!isNaN(start.getTime())) {
      const dayNum = Math.round((ms - start.getTime()) / 86_400_000) + 1;
      if (dayNum >= 1) return `Day ${dayNum}`;
    }
  }
  return formatISODay(key, undefined, { month: 'short', day: 'numeric' });
}

function buildBuckets(
  items: TripPlanItem[],
  tripStartDate: string | null | undefined,
  tripEndDate: string | null | undefined,
): DayBucket[] {
  const byDay: Map<string, TripPlanItem[]> = new Map();
  const unscheduled: TripPlanItem[] = [];

  for (const item of items) {
    const day = planDay(item);
    if (day) {
      if (!byDay.has(day)) byDay.set(day, []);
      byDay.get(day)!.push(item);
    } else {
      unscheduled.push(item);
    }
  }

  const buckets: DayBucket[] = [];

  if (tripStartDate && tripEndDate) {
    const start = new Date(tripStartDate + 'T00:00:00');
    const end   = new Date(tripEndDate   + 'T00:00:00');
    const cur = new Date(start);
    while (cur <= end) {
      const key = localDateKey(cur); // the UTC day of a local midnight is the day before, east of Greenwich
      buckets.push({ key, items: byDay.get(key) ?? [] });
      byDay.delete(key);
      cur.setDate(cur.getDate() + 1);
    }
    for (const [key, rows] of byDay) buckets.push({ key, items: rows });
    buckets.sort((a, b) => a.key.localeCompare(b.key));
  } else {
    for (const [key, rows] of byDay) buckets.push({ key, items: rows });
    buckets.sort((a, b) => a.key.localeCompare(b.key));
  }

  if (unscheduled.length > 0 || items.length === 0) {
    buckets.push({ key: '__unscheduled__', items: unscheduled });
  }

  return buckets;
}

// ── Day chip bar ──────────────────────────────────────────────────────────────

function DayChipBar({
  buckets, activeDay, onPick, tripStartDate,
}: {
  buckets: DayBucket[];
  activeDay: string;
  onPick: (key: string) => void;
  tripStartDate?: string | null;
}) {
  'use no memo'; if (buckets.length <= 1) return null;
  const plans = buckets.reduce((sum, b) => sum + b.items.length, 0);
  return (
    <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={dc.strip} style={dc.scroll}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected: Boolean(activeDay === 'all') }} aria-pressed={Boolean(activeDay === 'all')}
        style={({ pressed }) => [dc.day, activeDay === 'all' && dc.dayOn, pressed && ps.pressed]} onPress={() => onPick('all')}>
        <Text style={[dc.name, activeDay === 'all' && dc.nameOn]}>All</Text>
        <Text style={[dc.date, activeDay === 'all' && dc.dateOn]}>{plans} plan{plans === 1 ? '' : 's'}</Text>
      </Pressable>
      {buckets.map((b) => {
        const on = activeDay === b.key, name = dayChipLabel(b.key, tripStartDate);
        // The date below the name of the day, where the name is not the date already.
        const date = b.key === '__unscheduled__' ? null : formatISODay(b.key, undefined, { month: 'short', day: 'numeric' });
        return (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: Boolean(on) }} aria-pressed={Boolean(on)}
            key={b.key} style={({ pressed }) => [dc.day, on && dc.dayOn, pressed && ps.pressed]} onPress={() => onPick(b.key)}>
            <Text style={[dc.name, on && dc.nameOn]}>{name}</Text>
            <View style={dc.under}>
              {date && date !== name ? <Text style={[dc.date, on && dc.dateOn]}>{date}</Text> : null}
              {b.items.length > 0 && <View style={dc.dot} />}
            </View>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

// ── Category chip bar ─────────────────────────────────────────────────────────

function CategoryChipBar({
  activeCat, onPick,
}: {
  activeCat: TripPlanCategory | 'all';
  onPick: (key: TripPlanCategory | 'all') => void;
}) {
  return (
    <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={cc.strip} style={cc.scroll}>
      {CAT_CHIPS.map((c) => {
        const on = activeCat === c.key;
        return (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: Boolean(on) }} aria-pressed={Boolean(on)}
            key={c.key} style={({ pressed }) => [cc.chip, pressed && ps.pressed]} onPress={() => onPick(c.key)}>
            <Text style={[cc.chipText, on && cc.chipTextOn]}>{c.label}</Text>
            <View style={[cc.bar, on && cc.barOn]} />
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

// ── Non-member locked view ─────────────────────────────────────────────────────

function PlanLockedView() {
  return (
    <View style={planCard.panel}>
      <PanelLead icon={Lock} title="Members-only" />
      <Text style={lk.body}>Join this trip to see and collaborate on the day-by-day plan.</Text>
    </View>
  );
}

// ── Pending-invite view ────────────────────────────────────────────────────────

function PendingInviteView() {
  return (
    <View style={planCard.panel}>
      <PanelLead icon={Lock} title="Invite pending" />
      <Text style={lk.body}>Accept your trip invite to contribute to the plan.</Text>
    </View>
  );
}

// ── Timeline / Map toggle ─────────────────────────────────────────────────────

type ViewMode = 'timeline' | 'map';

function ViewToggle({ mode, onChange }: { mode: ViewMode; onChange: (m: ViewMode) => void }) {
  return (
    <View style={vt.wrap}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected: Boolean(mode === 'timeline') }} aria-pressed={Boolean(mode === 'timeline')}
        style={({ pressed }) => [vt.btn, mode === 'timeline' && vt.btnActive, pressed && ps.pressed]} onPress={() => onChange('timeline')}>
        <List size={18} strokeWidth={2.3} color={mode === 'timeline' ? brand.paper : brand.ink} />
        <Text style={[vt.btnText, mode === 'timeline' && vt.btnTextActive]}>Timeline</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected: Boolean(mode === 'map') }} aria-pressed={Boolean(mode === 'map')}
        style={({ pressed }) => [vt.btn, mode === 'map' && vt.btnActive, pressed && ps.pressed]} onPress={() => onChange('map')}>
        <MapIcon size={18} strokeWidth={2.3} color={mode === 'map' ? brand.paper : brand.ink} />
        <Text style={[vt.btnText, mode === 'map' && vt.btnTextActive]}>Map</Text>
      </Pressable>
    </View>
  );
}

// ── Background-sync merge ──────────────────────────────────────────────────────

// Cheap per-item equality: `updatedAt` changes on any server-side field edit, `sortOrder` covers reorders, and the warnings
// and the signs of a moved event (status, movedTo) are recomputed per fetch: they change without `updatedAt`.
function planItemEqual(a: TripPlanItem, b: TripPlanItem): boolean {
  return (
    a.id === b.id &&
    a.updatedAt === b.updatedAt && a.status === b.status && JSON.stringify(a.movedTo) === JSON.stringify(b.movedTo) &&
    a.locationIsPrivate === b.locationIsPrivate && (a.privacyScope ?? null) === (b.privacyScope ?? null) && a.mayChange === b.mayChange &&
    a.locationName === b.locationName && a.lat === b.lat && a.lng === b.lng &&
    a.title === b.title && a.notes === b.notes &&
    a.sortOrder === b.sortOrder &&
    a.dayDate === b.dayDate &&
    planTimeKey(a) === planTimeKey(b) &&
    (a.warnings?.join('|') ?? '') === (b.warnings?.join('|') ?? '')
  );
}

/**
 * Merge a freshly-fetched plan into the current local list. The server response
 * is the source of truth for membership and order. Unchanged items keep their
 * previous object reference so React can skip re-rendering those rows. Returns
 * the same array reference when nothing changed so callers can no-op.
 */
function mergePlanItems(
  prev: TripPlanItem[],
  next: TripPlanItem[],
): { merged: TripPlanItem[]; changed: boolean } {
  const sameLength = prev.length === next.length;
  if (sameLength && prev.every((p, i) => p.id === next[i].id && planItemEqual(p, next[i]))) {
    return { merged: prev, changed: false };
  }
  const prevById = new Map(prev.map((p) => [p.id, p]));
  const merged = next.map((n) => {
    const existing = prevById.get(n.id);
    return existing && planItemEqual(existing, n) ? existing : n;
  });
  return { merged, changed: true };
}

/** The server marks a stop whose place, title and notes it keeps from this viewer. */
const isWithheld = (row?: TripPlanItem & { locationWithheld?: boolean }) => row?.locationWithheld === true;
/** A save can answer that the stop is no longer shown to this viewer at all. */
const isHidden = (row: TripPlanItem & { hidden?: boolean }) => row.hidden === true;

// ── Main section ──────────────────────────────────────────────────────────────

export interface PlanAddRequest { title?: string; category?: TripPlanCategory; day?: string; made?: () => void }
/** False when this person cannot add to the plan, or it has not been read yet. */
export type PlanAdd = (request: PlanAddRequest) => boolean;

export function TripPlanSection({
  editBuffer,
  safeReturn,
  loadPlans = fetchTripPlan,
  tripId,
  currentUserId,
  isOwner,
  isPendingInvite,
  tripStartDate,
  tripEndDate, timezone,
  pageScrollRef,
  topRoom = 16,
  onSafeReturnSign,
  onKnownEmpty,
  addRef,
}: {
  editBuffer?: PlanEditBuffer;
  safeReturn: ReturnType<typeof import('./useTripSafeReturn').useTripSafeReturn>;
  loadPlans?: typeof fetchTripPlan;
  tripId: string;
  currentUserId: string;
  isOwner: boolean;
  isPendingInvite?: boolean;
  tripStartDate?: string | null;
  tripEndDate?: string | null; /** Where the trip takes place, "Asia/Tokyo"; null while it is not known. */ timezone?: string | null;
  pageScrollRef?: React.RefObject<ScrollView | null>;
  /** What the page keeps free above a stop that it scrolls to: a bar may lie over it. */
  topRoom?: number;
  /** What the page says while Safe Return is being checked for a stop, or null. Drawn there, it is in view wherever the page is scrolled to. */
  onSafeReturnSign?: (text: string | null) => void;
  /** Whether the plan was read and has nothing in it. While it is read, or could not be, that is not known. */
  onKnownEmpty?: (empty: boolean) => void;
  /** Lets the page open this plan's own form, filled in. */
  addRef?: React.RefObject<PlanAdd | null>;
}) {
  const [items, setItems] = useState<TripPlanItem[]>([]);
  const [reading, setReading] = useState<'initial' | 'refresh' | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const loadId = useRef(0);
  const loadedFor = useRef<string | null>(null);
  const scope = JSON.stringify([tripId, currentUserId]);
  const loading = reading === 'initial';
  const [refreshFailed, setRefreshFailed] = useState(false); const [readOf, setReadOf] = useState<string | null>(null);
  const [canEdit, setCanEdit] = useState(false); const [incomplete, setIncomplete] = useState(false); const [tripZones, setTripZones] = useState<TripPlanResult['tripZones']>();
  const [addSheetOpen, setAddSheetOpen] = useState(false);
  const [asked, setAsked] = useState<{ n: number; request: PlanAddRequest | null }>({ n: 0, request: null });
  const openAdd = (request: PlanAddRequest | null) => { setAsked(was => ({ n: was.n + 1, request })); setAddSheetOpen(true); };
  React.useImperativeHandle(addRef, () => (request: PlanAddRequest) => {
    if (!canEdit || accessDenied) return false;
    openAdd(request);
    return true;
  });
  const [accessDenied, setAccessDenied] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [activeDay, setActiveDay] = useState<string>('all');
  const [activeCat, setActiveCat] = useState<TripPlanCategory | 'all'>('all');
  const [viewMode, setViewMode] = useState<ViewMode>('timeline');
  const [showWarningsOnly, setShowWarningsOnly] = useState(false);
  // Keep only identity during a save. Never restore an uncertain write after remount.
  const savingStop = useRef<Pick<PlanEditDraft, 'id' | 'tripId' | 'viewer' | 'updatedAt'> | null>(null);
  const [revision, setRevision] = useState<TripPlanItem | null>(null);
  const [resume, setResume] = useState<PlanEditDraft | null>(null);
  const [detailItem, setDetailItem] = useState<TripPlanItem | null>(null);
  const [detailStartInEditMode, setDetailStartInEditMode] = useState(false);
  const [safeReturnSetupItem, setSafeReturnSetupItem] = useState<TripPlanItem | null>(null);
  // The suggestion for the stop pressed last. Kept apart from the setup, which may be open for another stop.
  const suggestion = useRef<{ id: string; suggested: boolean } | null>(null);
  // The stop on screen, for an answer that arrives after another one was opened.
  const shownStop = useRef<string | null>(null);
  React.useLayoutEffect(() => {
    shownStop.current = detailItem?.id ?? null;
    if (!detailItem) suggestion.current = null;
    return () => { shownStop.current = null; };
  }, [detailItem]);
  // An answer for a section that is gone must not touch the edit kept for the one after it.
  const mounted = useRef(false);
  React.useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const { open: openSafeReturnSetup, sign: safeReturnSign, sheet: safeReturnSetup } = useSafeReturnSetup(safeReturn.refresh);
  useEffect(() => {
    onSafeReturnSign?.(safeReturnSign);
    return () => onSafeReturnSign?.(null);
  }, [safeReturnSign, onSafeReturnSign]);
  const knownEmpty = readOf === scope && !accessDenied && !incomplete && items.length === 0;
  useEffect(() => { onKnownEmpty?.(knownEmpty); }, [knownEmpty, onKnownEmpty]);
  // Goes up with every setup asked for, and with every other sheet of the plan that opens.
  const setupAsked = useRef(0);
  const setUpSafeReturn = useCallback((item: TripPlanItem) => {
    const asked = ++setupAsked.current;
    closeThenRun(() => setDetailItem(null), () => {
      if (!mounted.current || asked !== setupAsked.current) return;
      setSafeReturnSetupItem(item);
      openSafeReturnSetup();
    });
  }, [openSafeReturnSetup]);
  // The page already displays a timer for this trip or one without a trip.
  // Keep a different trip's timer reachable here as before, without a second poll.
  const activeSafeReturnSession = safeReturn.session?.tripId && safeReturn.session.tripId !== tripId
    ? safeReturn.session : null;
  const [routeBuilderOpen, setRouteBuilderOpen] = useState(false);
  // iOS loses the setup form when it comes up while another sheet does, or beside one: opening another one calls the setup off.
  const sheetOpen = detailItem !== null || addSheetOpen || settingsOpen || routeBuilderOpen;
  React.useLayoutEffect(() => {
    if (!sheetOpen) return;
    setupAsked.current += 1;
    endSafeReturnCheck();
  }, [sheetOpen]);
  const router = useRouter();

  // Persist view mode per-trip
  useEffect(() => {
    AsyncStorage.getItem(`tripPlanMode:${tripId}`)
      .then((v) => { if (v === 'timeline' || v === 'map') setViewMode(v); })
      .catch(() => {});
  }, [tripId]);

  const map = useTripPlanMap(tripId, currentUserId, items,
    viewMode === 'map' && !accessDenied && !readFailed && !loading && !isPendingInvite, fetchTripPlanMap);

  // The latest stops, also before React shows them: reads and saves merge against these.
  const itemsRef = useRef<TripPlanItem[]>(items);
  const storeItems = useCallback((next: TripPlanItem[]) => {
    itemsRef.current = next;
    setItems(next);
  }, []);
  // Confirmed writes. A read that began before the last one may lack it, so it is read again.
  const writes = useRef(0);

  const handleReadFailure = useCallback((error: unknown) => {
    const denied = /\b(401|403|404|forbidden|unauthorized)\b/i.test(String(error));
    // A background refresh must not discard an edit. A denial, first load,
    // or change of trip or viewer must never fall back to an earlier plan.
    if (!denied && loadedFor.current === scope) {
      setRefreshFailed(true);
      return;
    }
    if (denied && editBuffer && (editBuffer.current || savingStop.current)) {
      editBuffer.current = null;
      Alert.alert('Edit closed', 'This stop is no longer available to edit.');
    }
    setRevision(null);
    setResume(null);
    loadedFor.current = null;
    setRefreshFailed(false);
    storeItems([]);
    setCanEdit(false);
    setDetailItem(null);
    // The route builder keeps its own copy of the stops.
    setRouteBuilderOpen(false);
    setAddSheetOpen(false);
    setSettingsOpen(false);
    setAccessDenied(denied && !isOwner);
    setReadFailed(!denied || isOwner);
  }, [isOwner, scope, editBuffer, storeItems]);

  const reconcileEdit = useCallback((result: TripPlanResult, reopening: boolean) => {
    const pending = editBuffer?.current ?? (reopening ? null : savingStop.current);
    if (!editBuffer) return;
    if (!pending) {
      // Nothing is being edited: an open stop shows what the plan now allows, or closes with its row.
      setDetailItem(open => {
        if (!open) return open;
        const row = result.items.find(item => item.id === open.id) ?? null;
        return row && planItemEqual(open, row) ? open : row;
      });
      return;
    }
    const stop = result.items.find(row => row.id === pending.id);
    // The form holds the old title, place and notes, also when only a share ended and updatedAt stayed.
    const nowWithheld = isWithheld(stop) && !isWithheld(itemsRef.current.find(row => row.id === pending.id));
    if (!stop || nowWithheld || stop.tripId !== tripId || pending.tripId !== tripId ||
        pending.viewer !== currentUserId || !mayEditPlanItem(stop, { id: currentUserId, isOwner, canEdit: result.canEdit }) ||
        !stop.updatedAt || (reopening && (stop.updatedAt !== pending.updatedAt || editBuffer.current?.time !== planTimeKey(stop))) || isPendingInvite) {
      if (!reopening) Alert.alert('Edit closed', stop ? 'This stop is no longer available to edit.' : 'This stop was removed.');
      setRevision(null);
      editBuffer.current = null;
      setResume(null);
      setDetailItem(null);
      setDetailStartInEditMode(false);
    } else if (!reopening) {
      setRevision(stop.updatedAt !== pending.updatedAt ? stop : null);
    } else if (editBuffer.current) {
      setResume(editBuffer.current);
      setDetailItem(stop);
      setDetailStartInEditMode(true);
    }
  }, [editBuffer, tripId, currentUserId, isOwner, isPendingInvite]);

  // Hiding does not wait for the next read, so an outdated one still counts for the stops it withholds.
  const applyOutdated = useCallback((result: TripPlanResult) => {
    const withheld = new Map(result.items.filter(isWithheld).map(row => [row.id, row]));
    if (!itemsRef.current.some(row => withheld.has(row.id) && !isWithheld(row))) return;
    const next = itemsRef.current.map(row => (isWithheld(row) ? row : withheld.get(row.id) ?? row));
    reconcileEdit({ items: next, canEdit: true }, false);
    storeItems(next);
  }, [reconcileEdit, storeItems]);

  const load = useCallback(async () => {
    const request = ++loadId.current;
    setReading(loadedFor.current === scope ? 'refresh' : 'initial');
    try {
      let result: TripPlanResult;
      let began: number;
      for (;;) {
        began = writes.current;
        result = await loadPlans(tripId);
        if (request !== loadId.current) return;
        if (began === writes.current) break;
        applyOutdated(result);
      }
      reconcileEdit(result, loadedFor.current !== scope);
      loadedFor.current = scope; setReadOf(scope);
      setRefreshFailed(false);
      setAccessDenied(false);
      setReadFailed(false);
      storeItems(mergePlanItems(itemsRef.current, result.items).merged);
      setCanEdit(result.canEdit); setIncomplete(result.incomplete === true); setTripZones(result.tripZones);
    } catch (error) {
      if (request === loadId.current) handleReadFailure(error);
    } finally {
      if (request === loadId.current) setReading(null);
    }
  }, [tripId, loadPlans, handleReadFailure, scope, reconcileEdit, applyOutdated, storeItems]);

  // A failed move may finish after a background refresh changed the loader.
  const latestLoad = useRef(load);
  React.useLayoutEffect(() => { latestLoad.current = load; }, [load]);
  const refreshOrder = useCallback(() => latestLoad.current(), []);

  useFocusEffect(useCallback(() => {
    void load();
    return () => { ++loadId.current; };
  }, [load]));

  // ── Background auto-sync ──────────────────────────────────────────────────────

  // "Plan updated" toast — fades in when a remote change arrives, then auto-hides.
  const updatedAnim = useRef(new Animated.Value(0)).current;
  const updatedHideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showUpdatedToast = useCallback(() => {
    if (updatedHideTimer.current) clearTimeout(updatedHideTimer.current);
    Animated.timing(updatedAnim, { toValue: 1, duration: 180, useNativeDriver: true }).start();
    updatedHideTimer.current = setTimeout(() => {
      Animated.timing(updatedAnim, { toValue: 0, duration: 240, useNativeDriver: true }).start();
    }, 2200);
  }, [updatedAnim]);
  useEffect(() => () => { if (updatedHideTimer.current) clearTimeout(updatedHideTimer.current); }, []);

  const applyServerResult = useCallback((result: TripPlanResult) => {
    reconcileEdit(result, false);
    setRefreshFailed(false);
    setCanEdit(result.canEdit); setIncomplete(result.incomplete === true); setTripZones((was) => (JSON.stringify(was) === JSON.stringify(result.tripZones) ? was : result.tripZones));
    const { merged, changed } = mergePlanItems(itemsRef.current, result.items);
    if (!changed) return;
    storeItems(merged);
    showUpdatedToast();
  }, [showUpdatedToast, reconcileEdit, storeItems]);

  usePlanSync(tripId, {
    enabled: !accessDenied && !reading && !readFailed,
    onError: error => {
      if (/\b(401|403|404|forbidden|unauthorized)\b/i.test(String(error))) handleReadFailure(error);
    },
    intervalMs: 10_000,
    onResult: applyServerResult,
    writes,
    onOutdated: applyOutdated,
  });

  const handleViewModeChange = useCallback((m: ViewMode) => {
    setViewMode(m);
    AsyncStorage.setItem(`tripPlanMode:${tripId}`, m).catch(() => {});
  }, [tripId]);

  const warnedItemRef = useRef<View>(null);

  const warnCount = items.filter((i) => i.warnings && i.warnings.length > 0).length;
  const firstWarnedId = items.find((i) => i.warnings && i.warnings.length > 0)?.id;

  // Auto-clear warnings filter if all warnings disappear (e.g. after an item edit or reload)
  useEffect(() => {
    if (warnCount === 0 && showWarningsOnly) setShowWarningsOnly(false);
  }, [warnCount, showWarningsOnly]);

  const handleNeedsAttention = useCallback(() => {
    const first = items.find((i) => i.warnings && i.warnings.length > 0);
    if (!first) return;
    setViewMode('timeline');
    setActiveDay(planDay(first) ?? '__unscheduled__');
    setActiveCat('all');
    // After React re-renders the timeline with filters applied, scroll to the exact item
    setTimeout(() => {
      if (!warnedItemRef.current) return;
      if (Platform.OS === 'web') {
        // findNodeHandle/measureLayout are not supported on react-native-web.
        // The underlying View ref is a real DOM node there, so use the DOM API instead.
        const domNode = warnedItemRef.current as unknown as { scrollIntoView?: (opts?: ScrollIntoViewOptions) => void };
        domNode.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
        return;
      }
      if (!pageScrollRef?.current) return;
      const nodeHandle = findNodeHandle(pageScrollRef.current);
      if (nodeHandle == null) return;
      warnedItemRef.current.measureLayout(
        nodeHandle,
        (_x, y) => { pageScrollRef.current?.scrollTo({ y: Math.max(0, y - topRoom), animated: true }); },
        () => {},
      );
    }, 120);
  }, [items, pageScrollRef, topRoom]);

  // The stops after a confirmed write. A refresh may have withheld one meanwhile: that stays until the next read.
  const afterWrite = useCallback((updater: (prev: TripPlanItem[]) => TripPlanItem[]) => {
    ++writes.current;
    const withheld = new Map(itemsRef.current.filter(isWithheld).map(row => [row.id, row]));
    return updater(itemsRef.current).filter(row => !isHidden(row))
      .map(row => (isWithheld(row) ? row : withheld.get(row.id) ?? row));
  }, []);

  const handleAdded = useCallback((item: TripPlanItem) => {
    // A refresh may have brought the new stop before this answer.
    storeItems(afterWrite(prev => [...prev.filter(row => row.id !== item.id), item]));
    setAddSheetOpen(false);
  }, [afterWrite, storeItems]);

  const handleItemsChanged = useCallback((updater: (prev: TripPlanItem[]) => TripPlanItem[]) => {
    if (!mounted.current) return;
    // The stop may have been opened, or its form, before the timeline got its answer.
    const next = afterWrite(updater);
    reconcileEdit({ items: next, canEdit: true }, false);
    storeItems(next);
  }, [afterWrite, reconcileEdit, storeItems]);

  const handleItemPress = useCallback((item: TripPlanItem) => {
    const asked = { id: item.id, suggested: false };
    suggestion.current = asked;
    setDetailStartInEditMode(false);
    setDetailItem(item);
    // Check Safe Return suggestion in the background (best-effort)
    getSuggestion(item.id)
      .then((result) => {
        if (result?.suggest) asked.suggested = true;
      })
      .catch(() => {});
  }, []);

  const handleMapPress = useCallback((item: TripPlanItem) => {
    suggestion.current = null;
    setDetailItem(itemsRef.current.find((row) => row.id === item.id) ?? item); // the shared map has neither its warnings nor its signs
  }, []);

  const handleEditPress = useCallback((item: TripPlanItem) => {
    suggestion.current = null;
    setDetailStartInEditMode(true);
    setDetailItem(item);
  }, []);

  // Apply day + category + warnings filters to items. Kept between renders, so a refresh that changed
  // nothing hands the timeline the same rows while a stop is being dragged.
  const filteredItems = useMemo(() => items.filter((item) => {
    const dayOk = activeDay === 'all'
      ? true
      : activeDay === '__unscheduled__'
        ? !planDay(item)
        : planDay(item) === activeDay;
    const catOk = activeCat === 'all' || item.category === activeCat;
    const warnOk = !showWarningsOnly || (item.warnings && item.warnings.length > 0);
    return dayOk && catOk && warnOk;
  }), [items, activeDay, activeCat, showWarningsOnly]);

  // Build day buckets from ALL items (for the chip bar) and filtered items (for rendering)
  const allBuckets = useMemo(() => buildBuckets(items, tripStartDate, tripEndDate), [items, tripStartDate, tripEndDate]);

  const visibleBuckets = useMemo(() => {
    if (activeDay === 'all' && activeCat === 'all' && !showWarningsOnly) return allBuckets;
    if (activeDay !== 'all') {
      // Single-day view: return exactly one bucket so no empty date-range days appear
      return [{ key: activeDay, items: filteredItems }];
    }
    // Category-only or warnings-only filter — keep full date range structure
    return buildBuckets(filteredItems, tripStartDate, tripEndDate);
  }, [activeDay, activeCat, showWarningsOnly, allBuckets, filteredItems, tripStartDate, tripEndDate]);

  const hasContent = items.length > 0;

  return (
    <View style={ps.wrap}>
      {/* "Plan updated" toast — appears briefly when a teammate's change syncs in */}
      <Animated.View
        pointerEvents="none"
        style={[
          ps.updatedToast,
          {
            opacity: updatedAnim,
            transform: [{
              translateY: updatedAnim.interpolate({ inputRange: [0, 1], outputRange: [-8, 0] }),
            }],
          },
        ]}
      >
        <RefreshCw size={16} strokeWidth={2.4} color={brand.paper} />
        <Text style={ps.updatedToastText}>Plan updated</Text>
      </Animated.View>

      {/* Header */}
      <View style={ps.head}>
        <Text accessibilityRole="header" style={ps.title}>Trip Plan</Text>
        <View style={{ flex: 1 }} />
        {!accessDenied && (
          <>
            <Pressable accessibilityRole="button" accessibilityLabel="Refresh trip plan" style={({ pressed }) => [ps.round, pressed && ps.pressed]} onPress={load}>
              <RotateCcw size={19} strokeWidth={2.3} color={brand.ink} />
            </Pressable>
            {isOwner && (
              <Pressable accessibilityRole="button" accessibilityLabel="Trip plan settings" style={({ pressed }) => [ps.round, pressed && ps.pressed]} onPress={() => setSettingsOpen(true)}>
                <Settings2 size={19} strokeWidth={2.3} color={brand.ink} />
              </Pressable>
            )}
            {canEdit && (
              <Pressable accessibilityRole="button" style={({ pressed }) => [ps.addBtn, pressed && ps.pressed]} onPress={() => openAdd(null)}>
                <Plus size={20} strokeWidth={2.6} color={brand.paper} />
                <Text style={ps.addBtnText}>Add</Text>
              </Pressable>
            )}
          </>
        )}
      </View>
      {!accessDenied && hasContent && (
        <View style={ps.ways}>
          <ViewToggle mode={viewMode} onChange={handleViewModeChange} />
          <Pressable accessibilityRole="button" style={({ pressed }) => [ps.routeBtn, pressed && ps.pressed]} onPress={() => setRouteBuilderOpen(true)}>
            <Route size={18} strokeWidth={2.3} color={brand.ink} />
            <Text style={ps.routeBtnText}>Route</Text>
          </Pressable>
        </View>
      )}

      {!loading && !accessDenied && incomplete && <Text style={ps.note} testID="trip-plan-incomplete">We could not check everything that was shared with you. A plan may be missing, or be shown only as “Private plan”.</Text>}
      {/* Read-only notice for members without edit permission */}
      {!loading && !accessDenied && !canEdit && !isOwner && items.length > 0 && (
        <View style={ps.readOnlyBanner}>
          <Lock size={18} strokeWidth={2.2} color={brand.ink} />
          <Text style={ps.readOnlyText}>Only the organizer can edit this plan</Text>
        </View>
      )}

      {/* Warning summary banner */}
      {!loading && !accessDenied && warnCount > 0 && (
        <Pressable accessibilityRole="button" style={({ pressed }) => [ps.warnBanner, pressed && ps.pressed]} onPress={handleNeedsAttention}>
          <AlertTriangle size={24} strokeWidth={2.2} color={brand.ink} />
          <View style={ps.warnWords}>
            <Text style={planCard.title}>
              {warnCount} item{warnCount !== 1 ? 's' : ''} need{warnCount === 1 ? 's' : ''} attention
            </Text>
            <Text style={ps.warnLink}>Jump to first</Text>
          </View>
          <ArrowRight size={22} strokeWidth={2.4} color={brand.ink} />
        </Pressable>
      )}

      {/* Filters — only shown when there's content */}
      {!loading && !accessDenied && hasContent && (
        <>
          <DayChipBar
            buckets={allBuckets}
            activeDay={activeDay}
            onPick={setActiveDay}
            tripStartDate={tripStartDate}
          />
          <CategoryChipBar activeCat={activeCat} onPick={setActiveCat} />
          {warnCount > 0 && (
            <View style={wf.row}>
              <Pressable
                accessibilityRole="button" accessibilityState={{ selected: showWarningsOnly }} aria-pressed={showWarningsOnly} style={({ pressed }) => [wf.chip, showWarningsOnly && wf.chipActive, pressed && ps.pressed]}
                onPress={() => setShowWarningsOnly((v) => !v)}
              >
                <AlertTriangle size={17} strokeWidth={2.3} color={showWarningsOnly ? brand.accent : brand.ink} />
                <Text style={[wf.chipText, showWarningsOnly && wf.chipTextActive]}>
                  Warnings ({warnCount})
                </Text>
              </Pressable>
            </View>
          )}
        </>
      )}

      {loading && <><CardWaiting label="Reading the trip plan" /><CardWaiting /></>}

      {/* The trip owner/creator is always a member — never show the members-only
          gate for them, even if the server response briefly looked denied. */}
      {!loading && accessDenied && !isOwner && (isPendingInvite ? <PendingInviteView /> : <PlanLockedView />)}

      {!loading && refreshFailed && (
        <Text accessibilityRole="alert" style={ps.note}>Could not refresh the trip plan. Showing the last available plan.</Text>
      )}
      {!loading && readFailed && (
        <View style={ps.outage}>
          <RotateCcw size={24} strokeWidth={2.2} color={brand.ink} />
          <Text accessibilityRole="alert" style={ps.outageText}>Could not load the trip plan. Use Refresh trip plan to try again.</Text>
        </View>
      )}
      {!loading && !accessDenied && !readFailed && items.length === 0 && (
        <View style={ps.emptyRoom}>
          <CityPhoto scene="coast" shade="even" width={900} height={640} style={ps.empty}>
            <Text accessibilityRole="header" style={ps.emptyTitle}>No plans yet.</Text>
            <Text style={ps.emptyBody}>
              {canEdit
                ? 'Add places, meetups, or activities to build your day-by-day itinerary.'
                : 'The organizer hasn\'t added any items yet.'}
            </Text>
            {canEdit && <PlanButton icon={Plus} label="Add your first item" onPress={() => openAdd(null)} style={ps.emptyBtn} />}
          </CityPhoto>
        </View>
      )}

      {!loading && !accessDenied && hasContent && viewMode === 'timeline' && (
        <TimelineView
          buckets={visibleBuckets}
          categoryFiltered={activeCat !== 'all'}
          onOrderUncertain={refreshOrder}
          tripStartDate={tripStartDate} timezone={timezone}
          tripId={tripId}
          currentUserId={currentUserId}
          isOwner={isOwner}
          canEdit={canEdit}
          onItemPress={handleItemPress}
          onEditPress={handleEditPress}
          onItemsChanged={handleItemsChanged}
          firstWarnedId={firstWarnedId}
          warnedItemRef={warnedItemRef}
          showWarningsOnly={showWarningsOnly}
          totalItemsCount={items.length} tripZones={tripZones}
        />
      )}

      {!loading && !accessDenied && hasContent && viewMode === 'map' && (
        map.failed ? (
          <PlanOutage alert title="Could not load the shared map." onRetry={map.retry} retryLabel="Retry map" />
        ) : (
          <ItineraryMapView
            items={visibleMapStops(tripId, map.rows, filteredItems)}
            onItemPress={handleMapPress}
            selectedDay="all"
            loading={map.loading}
          />
        )
      )}

      {/* Active Safe Return session card */}
      {activeSafeReturnSession && (
        <ActiveSafeReturnCard
          session={activeSafeReturnSession}
          onSessionEnded={() => safeReturn.update(null)}
          onSessionUpdated={(s) => safeReturn.update(s)}
        />
      )}

      {/* Missed check-in prompt — shown automatically when the session
          timer expires and the backend marks the session as 'missed'. */}
      {activeSafeReturnSession && activeSafeReturnSession.status === 'missed' && (
        <MissedCheckinPrompt
          visible={safeReturn.asking}
          session={activeSafeReturnSession}
          onDismiss={safeReturn.dismiss}
          onSafe={() => {
            safeReturn.update(null);
          }}
          onExtended={(s) => {
            safeReturn.update(s);
          }}
        />
      )}

      {/* Item detail sheet */}
      <PlanItemSheet
        savingStop={savingStop}
        editBuffer={editBuffer}
        resume={resume}
        onReloadRevision={revision && revision.id === detailItem?.id ? () => {
          setResume(null);
          setDetailItem(revision);
          setRevision(null);
        } : undefined}
        onDiscard={() => {
          if (shownStop.current !== detailItem?.id) return;
          if (revision && revision.id === detailItem?.id) setDetailItem(revision);
          setRevision(null);
          if (editBuffer) editBuffer.current = null;
          setResume(null);
          // Or the next refresh of this stop would open the form again.
          setDetailStartInEditMode(false);
        }}
        item={detailItem}
        tripId={tripId}
        currentUserId={currentUserId}
        isOwner={isOwner}
        canEdit={canEdit} tripZones={tripZones}
        startInEditMode={detailStartInEditMode}
        onClose={(removing) => {
          // A removal answered late closes the stop it was for, not one opened after it.
          if (shownStop.current !== detailItem?.id) return;
          const asked = suggestion.current;
          suggestion.current = null;
          setDetailItem(null);
          setDetailStartInEditMode(false);
          // Show Safe Return setup if the API suggested it for this item, it is still on the plan, and no timer is known to run already
          if (!removing && detailItem && items.some((i) => i.id === detailItem.id) && asked?.suggested && asked.id === detailItem.id && !safeReturn.session) setUpSafeReturn(detailItem);
        }}
        onUpdated={(updated) => {
          const next = afterWrite((prev) => prev.map((i) => i.id === updated.id ? updated : i));
          const row = next.find((i) => i.id === updated.id) ?? null;
          storeItems(next);
          // A late answer must not open a stop that was closed, or withdrawn, meanwhile.
          setDetailItem((open) => (open?.id === updated.id ? row : open));
          setDetailStartInEditMode(false);
        }}
        onRemoved={(id) => {
          storeItems(afterWrite((prev) => prev.filter((i) => i.id !== id)));
          if (suggestion.current?.id === id) suggestion.current = null;
          setDetailItem((open) => (open?.id === id ? null : open));
          setDetailStartInEditMode(false);
        }}
        onSetupSafeReturn={setUpSafeReturn}
      />

      {/* Safe Return setup — shown after plan item sheet closes when suggested */}
      <SafeReturnSetupSheet
        {...safeReturnSetup}
        planItemId={safeReturnSetupItem?.id}
        tripId={tripId}
        planEndsAt={planEndInstant(items.find((i) => i.id === safeReturnSetupItem?.id))}
      />

      <AddToPlanSheet
        key={asked.n}
        visible={addSheetOpen}
        tripId={tripId}
        prefill={asked.request ?? undefined}
        onClose={() => setAddSheetOpen(false)}
        onAdded={(item) => { asked.request?.made?.(); handleAdded(item); }}
      />

      {/* Plan settings — owner only */}
      <TripPlanSettingsSheet
        visible={settingsOpen}
        tripId={tripId}
        onClose={() => setSettingsOpen(false)}
        onSaved={load}
      />

      {/* Route builder — converts plan items with coordinates into a walking route */}
      <RouteBuilderSheet
        visible={routeBuilderOpen}
        onClose={() => setRouteBuilderOpen(false)}
        tripId={tripId}
        initialStops={items
          .filter((i) => i.lat != null && i.lng != null && i.status !== 'cancelled')
          .map<RouteStopDraft>((i) => ({
            id: i.id,
            title: i.title,
            lat: i.lat as number,
            lng: i.lng as number,
            sourceType: 'plan_item',
            sourceId: i.id,
          }))}
        onRouteCreated={(route) => {
          setRouteBuilderOpen(false);
          router.push(`/route/${route.plan.id}` as any);
        }}
      />
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const ps = StyleSheet.create({
  wrap:           { marginTop: 24 },
  // Breaks into two lines where the name and the buttons do not fit beside each other.
  head:           { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', paddingHorizontal: SIDE, gap: 8 },
  title:          { ...voice.section, color: brand.ink },
  pressed:        { opacity: 0.8, transform: [{ scale: 0.975 }] },
  round:          { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  addBtn:         { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, borderRadius: 22, paddingLeft: 14, paddingRight: 18, backgroundColor: brand.ink },
  addBtnText:     { ...voice.button, color: brand.paper },
  ways:           { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: SIDE, marginTop: 14 },
  routeBtn:       { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 52, borderRadius: 26, paddingHorizontal: 18, backgroundColor: brand.soft },
  routeBtnText:   { ...voice.button, color: brand.ink },
  note:           { ...planCard.body, color: brand.secondary, marginHorizontal: SIDE, marginTop: 14 },
  readOnlyBanner: { flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: SIDE, marginTop: 14 },
  readOnlyText:   { ...planCard.body, color: brand.secondary, flex: 1 },
  warnBanner:     { flexDirection: 'row', alignItems: 'center', gap: 14, marginHorizontal: SIDE, marginTop: 16, minHeight: 72, borderRadius: corner.tile, paddingHorizontal: 18, paddingVertical: 14, backgroundColor: brand.tint },
  warnWords:      { flex: 1 },
  warnLink:       { ...voice.button, fontSize: 15, color: brand.ink, textDecorationLine: 'underline', marginTop: 3 },
  updatedToast:     { position: 'absolute', top: -8, alignSelf: 'center', zIndex: 50, flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: brand.ink, borderRadius: 22, paddingHorizontal: 18, paddingVertical: 11 },
  updatedToastText: { ...voice.button, fontSize: 15, color: brand.paper },
  outage:     { flexDirection: 'row', gap: 14, marginHorizontal: SIDE, marginTop: 16, borderRadius: corner.tile, padding: 20, backgroundColor: brand.soft },
  outageText: { ...planCard.body, flex: 1 },
  emptyRoom:  { paddingHorizontal: SIDE, marginTop: 16 },
  empty:      { borderRadius: corner.card, minHeight: 300, justifyContent: 'flex-end', paddingHorizontal: 22, paddingTop: 72, paddingBottom: 24 },
  emptyTitle: { ...displayText(38), color: brand.paper },
  emptyBody:  { ...planCard.body, color: brand.paper, marginTop: 10, maxWidth: 420 },
  emptyBtn:   { marginTop: 18, minHeight: 54, borderRadius: 27 },
});

const vt = StyleSheet.create({
  wrap:         { flexGrow: 1, flexDirection: 'row', backgroundColor: brand.soft, borderRadius: 26, padding: 4 },
  btn:          { flexGrow: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 44, paddingHorizontal: 12, borderRadius: 22 },
  btnActive:    { backgroundColor: brand.ink },
  btnText:      { ...voice.button, fontSize: 15, color: brand.ink },
  btnTextActive:{ color: brand.paper },
});

const dc = StyleSheet.create({
  scroll: { marginTop: 18 },
  strip:  { paddingHorizontal: SIDE, gap: 8 },
  day:    { minWidth: 82, minHeight: 68, borderRadius: 20, backgroundColor: brand.soft, paddingHorizontal: 16, paddingVertical: 12, justifyContent: 'center' },
  dayOn:  { backgroundColor: brand.ink },
  name:   { fontSize: 18, lineHeight: 22, fontWeight: '800', letterSpacing: -0.45, color: brand.ink, fontVariant: ['tabular-nums'] },
  nameOn: { color: brand.paper },
  under:  { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 19 },
  date:   { fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.1, color: brand.secondary, fontVariant: ['tabular-nums'] },
  dateOn: { color: brand.onInk },
  dot:    { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2, backgroundColor: brand.orange },
});

const cc = StyleSheet.create({
  scroll: { marginTop: 8, marginBottom: 12 },
  strip:  { paddingHorizontal: SIDE - 10, gap: 2 },
  chip:   { minHeight: 46, justifyContent: 'center', paddingHorizontal: 10 },
  chipText:   { ...voice.button, color: brand.secondary },
  chipTextOn: { color: brand.ink, fontWeight: '800' },
  bar:    { height: 3, borderRadius: 1.5, marginTop: 4, backgroundColor: 'transparent' },
  barOn:  { backgroundColor: brand.orange },
});

const lk = StyleSheet.create({
  body:    { ...planCard.body, marginTop: 8 },
});

const wf = StyleSheet.create({
  row:          { paddingHorizontal: SIDE, marginBottom: 14, flexDirection: 'row' },
  chip:         { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, borderRadius: 22, paddingHorizontal: 16, backgroundColor: brand.tint },
  chipActive:   { backgroundColor: brand.ink },
  chipText:     { ...voice.button, fontSize: 15, color: brand.ink },
  chipTextActive: { color: brand.paper },
});
