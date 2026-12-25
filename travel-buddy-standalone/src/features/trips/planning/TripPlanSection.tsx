import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import {
  Alert, View, Text, Pressable, ScrollView, ActivityIndicator, StyleSheet, Platform, findNodeHandle, Animated,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useFocusEffect, useRouter } from 'expo-router';
import { Plus, Lock, Map as MapIcon, RotateCcw, AlertTriangle, Settings2, RefreshCw, Route } from 'lucide-react-native'; import { List } from '../../../components/icons/directional.tsx';
import type { TripPlanItem, TripPlanCategory } from '../../../types/models.ts';
import { fetchTripPlan, fetchTripPlanMap, type TripPlanResult } from './tripPlan.ts';
import { useTripPlanMap, visibleMapStops } from './useTripPlanMap.ts';
import { usePlanSync } from '../../../hooks/usePlanSync.ts';
import { planDay, planEndInstant, planTimeKey } from '../../../lib/planTime.ts';
import { localDateKey } from '../../../utils/localDate.ts'; import { formatISODay } from '../../../lib/dateTime/formatters.ts';
import { color, space, radius, type as t, avatar, dot } from '../../../theme/tokens.ts';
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
import { RouteBuilderSheet, type RouteStopDraft } from '../../../components/RouteBuilderSheet.tsx'; import { formatDate, dayWord, tr } from '../../../i18n/index.ts';

// ── Category filter data ───────────────────────────────────────────────────────

const CAT_CHIPS: { key: TripPlanCategory | 'all'; label: string }[] = [
  { key: 'all',           label: tr('common.all') },
  { key: 'accommodation', label: tr('tripPayments.stay') },
  { key: 'activity',      label: tr('tripPayments.activity') },
  { key: 'dining',        label: tr('tripPayments.dining') },
  { key: 'transport',     label: tr('tripPayments.transport') }, { key: 'layover', label: tr('layover.layover') },
  { key: 'meeting_point', label: tr('tripPayments.meetup') },
  { key: 'free_time',     label: tr('tripPayments.freeTime') },
  { key: 'other',         label: tr('tripPayments.typeOther') },
];

// ── Helpers ───────────────────────────────────────────────────────────────────

function dayChipLabel(key: string, tripStartDate: string | null | undefined): string {
  if (key === '__unscheduled__') return tr('tripPayments.unscheduled');
  const d = new Date(key + 'T00:00:00');
  if (isNaN(d.getTime())) return key;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const tomorrow = new Date(today); tomorrow.setDate(today.getDate() + 1);
  const ms = d.getTime();
  if (ms === today.getTime()) return dayWord(0);
  if (ms === tomorrow.getTime()) return dayWord(1);
  if (tripStartDate) {
    const start = new Date(tripStartDate + 'T00:00:00');
    if (!isNaN(start.getTime())) {
      const dayNum = Math.round((ms - start.getTime()) / 86_400_000) + 1;
      if (dayNum >= 1) return tr('time.dayNumber', { number: dayNum });
    }
  }
  return formatISODay(key, { month: 'short', day: 'numeric' });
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
  return (
    <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={dc.strip} style={dc.scroll}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected: Boolean(activeDay === 'all') }}
        style={[dc.chip, activeDay === 'all' && dc.chipActive]} onPress={() => onPick('all')}>
        <Text style={[dc.chipText, activeDay === 'all' && dc.chipTextActive]}>{tr('common.all')}</Text>
      </Pressable>
      {buckets.map((b) => {
        const on = activeDay === b.key;
        return (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: Boolean(on) }}
            key={b.key} style={[dc.chip, on && dc.chipActive]} onPress={() => onPick(b.key)}>
            <Text style={[dc.chipText, on && dc.chipTextActive]}>{dayChipLabel(b.key, tripStartDate)}</Text>
            {b.items.length > 0 && <View style={[dc.dot, on && dc.dotActive]} />}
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
            accessibilityState={{ selected: Boolean(on) }}
            key={c.key} style={[cc.chip, on && cc.chipActive]} onPress={() => onPick(c.key)}>
            <Text style={[cc.chipText, on && cc.chipTextActive]}>{c.label}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

// ── Non-member locked view ─────────────────────────────────────────────────────

function PlanLockedView() {
  return (
    <View style={lk.wrap}>
      <View style={lk.iconWrap}><Lock size={22} color={color.mute} /></View>
      <Text style={lk.title}>{tr('tripPayments.membersOnly')}</Text>
      <Text style={lk.body}>{tr('tripPayments.joinTripSeeCollaborateDayDayPlan')}</Text>
    </View>
  );
}

// ── Pending-invite view ────────────────────────────────────────────────────────

function PendingInviteView() {
  return (
    <View style={lk.wrap}>
      <View style={lk.iconWrap}><Lock size={22} color={color.signal} /></View>
      <Text style={lk.title}>{tr('tripPayments.invitePending')}</Text>
      <Text style={lk.body}>{tr('tripPayments.acceptTripInviteContributePlan')}</Text>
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
        accessibilityState={{ selected: Boolean(mode === 'timeline') }}
        style={[vt.btn, mode === 'timeline' && vt.btnActive]} onPress={() => onChange('timeline')}>
        <List size={14} color={mode === 'timeline' ? '#fff' : color.mute} />
        <Text style={[vt.btnText, mode === 'timeline' && vt.btnTextActive]}>{tr('tripPayments.timeline')}</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected: Boolean(mode === 'map') }}
        style={[vt.btn, mode === 'map' && vt.btnActive]} onPress={() => onChange('map')}>
        <MapIcon size={14} color={mode === 'map' ? '#fff' : color.mute} />
        <Text style={[vt.btnText, mode === 'map' && vt.btnTextActive]}>{tr('tripPayments.map')}</Text>
      </Pressable>
    </View>
  );
}

// ── Background-sync merge ──────────────────────────────────────────────────────

// Cheap per-item equality: `updatedAt` changes on any server-side field edit,
// `sortOrder` covers reorders, and warnings are advisory and recomputed per fetch.
function planItemEqual(a: TripPlanItem, b: TripPlanItem): boolean {
  return (
    a.id === b.id &&
    a.updatedAt === b.updatedAt &&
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
  tripEndDate,
  pageScrollRef,
  onSafeReturnSign,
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
  tripEndDate?: string | null;
  pageScrollRef?: React.RefObject<ScrollView | null>;
  /** What the page says while Safe Return is being checked for a stop, or null. Drawn there, it is in view wherever the page is scrolled to. */
  onSafeReturnSign?: (text: string | null) => void;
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
  const [refreshFailed, setRefreshFailed] = useState(false);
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
      Alert.alert(tr('tripPayments.editClosed'), tr('tripPayments.thisStopNoLongerAvailableEdit'));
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
      if (!reopening) Alert.alert(tr('tripPayments.editClosed'), stop ? tr('tripPayments.thisStopNoLongerAvailableEdit') : tr('tripPayments.thisStopWasRemoved'));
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
      loadedFor.current = scope;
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
        (_x, y) => { pageScrollRef.current?.scrollTo({ y: Math.max(0, y - 16), animated: true }); },
        () => {},
      );
    }, 120);
  }, [items, pageScrollRef]);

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
    setDetailItem(item);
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
        <RefreshCw size={11} color={color.onInk} />
        <Text style={ps.updatedToastText}>{tr('tripPayments.planUpdated')}</Text>
      </Animated.View>

      {/* Header */}
      <View style={ps.head}>
        <Text style={ps.title}>{tr('tripPayments.tripPlan')}</Text>
        <View style={{ flex: 1 }} />
        {!accessDenied && hasContent && (
          <ViewToggle mode={viewMode} onChange={handleViewModeChange} />
        )}
        {!accessDenied && (
          <>
            <Pressable accessibilityRole="button" accessibilityLabel={tr('tripPayments.refreshTripPlan')} style={ps.refreshBtn} onPress={load} hitSlop={8}>
              <RotateCcw size={15} color={color.mute} />
            </Pressable>
            {isOwner && (
              <Pressable accessibilityRole="button" accessibilityLabel={tr('tripPayments.tripPlanSettings')} style={ps.settingsBtn} onPress={() => setSettingsOpen(true)} hitSlop={8}>
                <Settings2 size={15} color={color.mute} />
              </Pressable>
            )}
            {hasContent && (
              <Pressable style={ps.routeBtn} onPress={() => setRouteBuilderOpen(true)} hitSlop={8}>
                <Route size={14} color={color.deep} />
                <Text style={ps.routeBtnText}>{tr('tripPayments.route')}</Text>
              </Pressable>
            )}
            {canEdit && (
              <Pressable style={ps.addBtn} onPress={() => openAdd(null)}>
                <Plus size={15} color={color.onInk} />
                <Text style={ps.addBtnText}>{tr('common.add')}</Text>
              </Pressable>
            )}
          </>
        )}
      </View>

      {!loading && !accessDenied && incomplete && <Text style={[ps.readOnlyText, { flex: 0, marginHorizontal: space.lg, marginBottom: space.sm }]} testID="trip-plan-incomplete">{tr('tripPayments.weCouldNotCheckEverythingSharedPlan')}</Text>}{/* Read-only notice for members without edit permission */}
      {!loading && !accessDenied && !canEdit && !isOwner && items.length > 0 && (
        <View style={ps.readOnlyBanner}>
          <Lock size={12} color={color.mute} />
          <Text style={ps.readOnlyText}>{tr('tripPayments.onlyOrganizerCanEditPlan')}</Text>
        </View>
      )}

      {/* Warning summary banner */}
      {!loading && !accessDenied && warnCount > 0 && (
        <Pressable style={ps.warnBanner} onPress={handleNeedsAttention}>
          <AlertTriangle size={12} color="#8B5E00" />
          <Text style={ps.warnBannerText}>
            {tr('tripPayments.itemsNeedAttention', { count: warnCount })}
          </Text>
          <Text style={ps.warnBannerLink}>{tr('tripPayments.jumpToFirst')}</Text>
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
                style={[wf.chip, showWarningsOnly && wf.chipActive]}
                onPress={() => setShowWarningsOnly((v) => !v)}
              >
                <AlertTriangle
                  size={11}
                  color={showWarningsOnly ? '#8B5E00' : color.mute}
                />
                <Text style={[wf.chipText, showWarningsOnly && wf.chipTextActive]}>
                  {tr('tripPayments.warnings', { warnCount })}
                </Text>
              </Pressable>
            </View>
          )}
        </>
      )}

      {loading && <ActivityIndicator color={color.signal} style={{ marginVertical: space.lg }} />}

      {/* The trip owner/creator is always a member — never show the members-only
          gate for them, even if the server response briefly looked denied. */}
      {!loading && accessDenied && !isOwner && (isPendingInvite ? <PendingInviteView /> : <PlanLockedView />)}

      {!loading && refreshFailed && (
        <Text accessibilityRole="alert" style={ps.emptyBody}>{tr('tripPayments.couldNotRefreshTripPlanShowingLast')}</Text>
      )}
      {!loading && readFailed && (
        <Text accessibilityRole="alert" style={ps.emptyBody}>{tr('tripPayments.couldNotLoadTripPlanUseRefresh')}</Text>
      )}
      {!loading && !accessDenied && !readFailed && items.length === 0 && (
        <View style={ps.empty}>
          <Text style={ps.emptyTitle}>{tr('tripPayments.noPlansYet')}</Text>
          <Text style={ps.emptyBody}>
            {canEdit
              ? tr('tripPayments.addPlacesMeetupsActivitiesBuildDayDay')
              : tr('tripPayments.theOrganizerHasntAddedAnyItemsYet')}
          </Text>
          {canEdit && (
            <Pressable style={ps.emptyBtn} onPress={() => openAdd(null)}>
              <Text style={ps.emptyBtnText}>{tr('tripPayments.addYourFirstItem')}</Text>
            </Pressable>
          )}
        </View>
      )}

      {!loading && !accessDenied && hasContent && viewMode === 'timeline' && (
        <TimelineView
          buckets={visibleBuckets}
          categoryFiltered={activeCat !== 'all'}
          onOrderUncertain={refreshOrder}
          tripStartDate={tripStartDate}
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
          totalItemsCount={items.length}
        />
      )}

      {!loading && !accessDenied && hasContent && viewMode === 'map' && (
        map.failed ? (
          <View style={ps.empty}>
            <Text accessibilityRole="alert" style={ps.emptyBody}>{tr('tripPayments.couldNotLoadSharedMap')}</Text>
            <Pressable accessibilityRole="button" style={ps.emptyBtn} onPress={map.retry}>
              <Text style={ps.emptyBtnText}>{tr('tripPayments.retryMap')}</Text>
            </Pressable>
          </View>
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
  wrap:           { marginTop: space.lg },
  head:           { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', paddingHorizontal: space.lg, marginBottom: space.sm, gap: 8 },
  title:          { ...t.title, color: color.ink, fontSize: 20 },
  refreshBtn:     { width: 30, height: 30, alignItems: 'center', justifyContent: 'center', borderRadius: radius.md },
  settingsBtn:    { width: 30, height: 30, alignItems: 'center', justifyContent: 'center', borderRadius: radius.md },
  routeBtn:       { flexDirection: 'row', alignItems: 'center', gap: 4, borderWidth: 1, borderColor: color.deep, borderRadius: radius.md, paddingHorizontal: 8, paddingVertical: 5 },
  routeBtnText:   { ...t.small, color: color.deep, fontWeight: '600' },
  addBtn:         { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: color.deep, borderRadius: radius.md, paddingHorizontal: 10, paddingVertical: 6 },
  addBtnText:     { ...t.small, color: color.onInk, fontWeight: '700' },
  readOnlyBanner: { flexDirection: 'row', alignItems: 'center', gap: 6, marginHorizontal: space.lg, marginBottom: space.sm, paddingHorizontal: space.md, paddingVertical: 8, backgroundColor: color.haze, borderRadius: radius.md },
  readOnlyText:   { ...t.small, color: color.muteStrong, flex: 1 },
  warnBanner:     { flexDirection: 'row', alignItems: 'center', gap: 6, marginHorizontal: space.lg, marginBottom: space.sm, backgroundColor: '#FFFBEB', borderRadius: radius.md, borderWidth: 1, borderColor: '#F5D77B', paddingHorizontal: space.md, paddingVertical: 8 },
  warnBannerText: { ...t.small, color: '#8B5E00', fontWeight: '600' as const, flex: 1 },
  warnBannerLink: { ...t.small, color: '#F59E0B', fontWeight: '700' as const, flexShrink: 1 },
  updatedToast:     { position: 'absolute', top: -4, alignSelf: 'center', zIndex: 50, flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: color.deep, borderRadius: 20, paddingHorizontal: 12, paddingVertical: 6 },
  updatedToastText: { ...t.small, color: color.onInk, fontWeight: '700' },
  empty:      { padding: space.lg, alignItems: 'center', gap: 8, paddingVertical: 40 },
  emptyTitle: { ...t.title, fontSize: 18, color: color.ink },
  emptyBody:  { ...t.body, color: color.mute, textAlign: 'center', maxWidth: 280, lineHeight: 22 },
  emptyBtn:   { marginTop: 8, backgroundColor: color.deep, borderRadius: radius.md, paddingHorizontal: 20, paddingVertical: 10 },
  emptyBtnText:{ ...t.body, color: '#fff', fontWeight: '700' },
});

const vt = StyleSheet.create({
  wrap:         { flexDirection: 'row', backgroundColor: color.haze, borderRadius: radius.md, padding: 2 },
  btn:          { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 },
  btnActive:    { backgroundColor: color.deep },
  btnText:      { ...t.small, color: color.muteStrong, fontWeight: '600', fontSize: 11 },
  btnTextActive:{ color: '#fff' },
});

const dc = StyleSheet.create({
  scroll: { marginBottom: 4 },
  strip:  { paddingHorizontal: space.lg, gap: 6, paddingVertical: 4 },
  chip:   { borderRadius: 20, borderWidth: 1, borderColor: color.haze, backgroundColor: '#fff', paddingHorizontal: 12, paddingVertical: 5, flexDirection: 'row', alignItems: 'center', gap: 4 },
  chipActive:     { backgroundColor: color.deep, borderColor: color.deep },
  chipText:       { ...t.small, color: color.mute, fontWeight: '600', flexShrink: 1 },
  chipTextActive: { color: '#fff' },
  dot:            { width: dot.s5, height: dot.s5, borderRadius: dot.s5 / 2, backgroundColor: color.signal },
  dotActive:      { backgroundColor: '#fff' },
});

const cc = StyleSheet.create({
  scroll: { marginBottom: 8 },
  strip:  { paddingHorizontal: space.lg, gap: 6, paddingVertical: 2 },
  chip:   { borderRadius: 12, borderWidth: 1, borderColor: color.haze, backgroundColor: '#fff', paddingHorizontal: 10, paddingVertical: 3 },
  chipActive:     { backgroundColor: '#EEF4FF', borderColor: color.deep },
  chipText:       { ...t.small, color: color.mute, fontSize: 11 },
  chipTextActive: { color: color.deep, fontWeight: '600' },
});

const lk = StyleSheet.create({
  wrap:    { padding: space.lg, alignItems: 'center', gap: 8, paddingVertical: 36 },
  iconWrap:{ width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2, backgroundColor: color.haze, alignItems: 'center', justifyContent: 'center' },
  title:   { ...t.title, fontSize: 16, color: color.ink },
  body:    { ...t.body, color: color.mute, textAlign: 'center', maxWidth: 260, lineHeight: 22 },
});

const wf = StyleSheet.create({
  row:          { paddingHorizontal: space.lg, marginBottom: 8, flexDirection: 'row' },
  chip:         { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 12, borderWidth: 1, borderColor: '#F5D77B', backgroundColor: '#FFFBEB', paddingHorizontal: 10, paddingVertical: 4 },
  chipActive:   { backgroundColor: '#F59E0B', borderColor: '#D97706' },
  chipText:     { ...t.small, color: '#8B5E00', fontWeight: '600' as const, fontSize: 11, flexShrink: 1 },
  chipTextActive: { color: '#fff' },
});
