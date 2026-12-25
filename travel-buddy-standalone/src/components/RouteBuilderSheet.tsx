/**
 * RouteBuilderSheet
 *
 * Bottom-sheet style modal for assembling and launching a walking route.
 * Accepts a pre-populated list of activities; user can drag-reorder,
 * set start/end points with GlobalPlacePicker, pick a route style,
 * and tap "Generate route".
 */
import { codeWords } from '../lib/codeWords.ts';
import React, { useState, useCallback } from 'react';
import {
  View, Text, Modal, ScrollView, Pressable, TextInput,
  StyleSheet, ActivityIndicator, AccessibilityInfo, Platform,
} from 'react-native'; import { ClockRoom } from './ui/ClockRoom.tsx';
import { X, Route, Trash2, MapPin, Plus } from 'lucide-react-native'; import { ChevronRight } from './icons/directional.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { color, space, radius, type as t, icon } from '../theme/tokens.ts';
import { KeyboardSafeScrollView } from './ui/KeyboardSafeView.tsx';
import { createRoutePlan, isStopNotInPlan, type CandidateStopInput, type RouteStyle, type FullRoutePlan } from '../services/routePlan.ts';
import { showAlert } from '../lib/showAlert.ts';
import { fetchTripPlan } from '../features/trips/planning/tripPlan.ts';
import { GlobalPlacePicker } from './selectors/GlobalPlacePicker.tsx'; import { errorCopy, UNCONFIRMED_CHANGE } from '../lib/errorCopy.ts';
import type { Place } from '../lib/location/placeTypes.ts'; import { tr } from '../i18n/index.ts';

// ── Types ──────────────────────────────────────────────────────────────────────

export interface RouteStopDraft {
  id: string;
  title: string;
  lat: number | null;
  lng: number | null;
  sourceType?: string;
  sourceId?: string;
  category?: string | null;
}

interface LocationPin {
  label: string;
  lat: number;
  lng: number;
}

interface Props {
  visible: boolean;
  onClose: () => void;
  onRouteCreated: (route: FullRoutePlan) => void;
  initialStops?: RouteStopDraft[];
  tripId?: string | null;
}

// ── Style options ─────────────────────────────────────────────────────────────

const STYLE_OPTIONS: Array<{ value: RouteStyle; label: string; emoji: string; desc: string }> = [
  { value: 'nightlife',    label: tr('itinerary.nightOut'),   emoji: '🎉', desc: tr('itinerary.barsClubsLaterEvening') },
  { value: 'scenic',       label: tr('itinerary.scenic'),       emoji: '🏛️', desc: tr('itinerary.landmarksAttractionsFirst') },
  { value: 'foodie',       label: tr('itinerary.foodCrawl'),   emoji: '🍜', desc: tr('itinerary.restaurantsCafesOptimized') },
  { value: 'low_walking',  label: tr('itinerary.lowWalking'),  emoji: '🚗', desc: tr('itinerary.flagLongLegsRideshare') },
  { value: 'custom',       label: tr('itinerary.custom'),       emoji: '🗺️', desc: tr('itinerary.nearestNeighborNoAdjustments') },
];

/** Says that stops are gone, never which ones, where, or through whom. One read of the plan can miss a stop, so it does not say for good. */
const withdrawnNotice = (count: number) => (tr('itinerary.stopsWereRemovedFromRouteBecauseThey', { count }

));

const PLAN_REREAD_MS = 10_000;

/** A plan stop keeps only its position here. What it is and where it is always comes from the plan above. */
const arranged = (stop: RouteStopDraft): RouteStopDraft =>
  (stop.sourceType === 'plan_item' ? { ...stop, title: '', lat: null, lng: null } : stop);

// ── Component ─────────────────────────────────────────────────────────────────

export function RouteBuilderSheet({ visible, onClose, onRouteCreated, initialStops = [], tripId }: Props) {
  const insets = useSafeAreaInsets();
  // The order the person arranged. It includes plan stops that are out of the route for now.
  const [order, setOrder]           = useState<RouteStopDraft[]>(() => initialStops.map(arranged));
  const [routeStyle, setRouteStyle] = useState<RouteStyle>('custom');
  const [title, setTitle]           = useState('');
  const [generating, setGenerating] = useState(false);

  // Plan stops the server no longer shows this person, before the plan above has refreshed.
  const [notInPlan, setNotInPlan]   = useState<readonly string[]>([]);

  const [startPin, setStartPin]         = useState<LocationPin | null>(null);
  const [endPin, setEndPin]             = useState<LocationPin | null>(null);
  const [startPickerOpen, setStartPickerOpen] = useState(false);
  const [endPickerOpen, setEndPickerOpen]     = useState(false);
  const [addStopPickerOpen, setAddStopPickerOpen] = useState(false);

  // `initialStops` is a fresh array on every parent re-render (location polling,
  // saved-count timers, a plan refresh), not just when the sheet opens. So the
  // reset happens only on the closed → open transition; otherwise any incidental
  // re-render would wipe the person's stops, title and style.
  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) {
      setOrder(initialStops.map(arranged));
      setRouteStyle('custom');
      setTitle('');
      setStartPin(null);
      setEndPin(null);
      setNotInPlan([]);
    } else {
      // The sheet can be closed from outside while a place search is open above it.
      setStartPickerOpen(false);
      setEndPickerOpen(false);
      setAddStopPickerOpen(false);
    }
  }

  // The route as it is now. A plan stop is shown and sent as the plan has it at this moment,
  // so a new title or place arrives here too. One the plan does not offer (removed, or its
  // place withheld) is left out, and takes its old position when the plan offers it again.
  // The sheet stays open: with too few stops left the person can add another one.
  const stops = React.useMemo(() => {
    const plan = new Map(initialStops.map((s) => [s.id, s]));
    return order.flatMap((s) => {
      if (s.sourceType !== 'plan_item') return [s];
      const offered = notInPlan.includes(s.id) ? undefined : plan.get(s.id);
      return offered ? [offered] : [];
    });
  }, [order, initialStops, notInPlan]);
  // The person's own removals do not count.
  const withdrawn = order.length - stops.length;

  // By stop, not by number: one refresh can bring a stop back and take another one out.
  const announced = React.useRef<readonly string[]>([]);
  React.useEffect(() => {
    const out = order.filter((s) => !stops.some((kept) => kept.id === s.id)).map((s) => s.id);
    if (out.some((id) => !announced.current.includes(id)) && visible) {
      // Queued: an alert about the refused route may be being read out. A browser has no such call; there the line itself is a live region.
      try { AccessibilityInfo.announceForAccessibilityWithOptions(withdrawnNotice(out.length), { queue: true }); } catch { /* not available */ }
    }
    announced.current = out;
  }, [visible, order, stops]);

  // After a refusal: ask the plan which stops this person can still see. If it cannot be
  // read, the next refresh of the plan above takes the stop out.
  const readStopsInPlan = useCallback(async (then: (seen: ReadonlySet<string>) => void) => {
    if (!tripId) return;
    try {
      const { items } = await fetchTripPlan(tripId);
      then(new Set(items.filter((i) => i.lat != null && i.lng != null && i.status !== 'cancelled').map((i) => i.id)));
    } catch { /* the refusal has been shown */ }
  }, [tripId]);
  const dropStopsNotInPlan = useCallback(() => readStopsInPlan((seen) => {
    const gone = stops.filter((s) => s.sourceType === 'plan_item' && !seen.has(s.id)).map((s) => s.id);
    setNotInPlan((held) => [...held, ...gone]);
  }), [stops, readStopsInPlan]);

  // That one read can miss a stop as well. So while the plan above still offers a stop
  // that is held back here, the plan is asked again until it shows it.
  const holdsBack = visible && initialStops.some((s) => notInPlan.includes(s.id));
  React.useEffect(() => {
    if (!holdsBack) return;
    const timer = setInterval(() => {
      void readStopsInPlan((seen) => setNotInPlan((held) => held.filter((id) => !seen.has(id))));
    }, PLAN_REREAD_MS);
    return () => clearInterval(timer);
  }, [holdsBack, readStopsInPlan]);

  const removeStop = useCallback((id: string) => {
    setOrder((prev) => prev.filter((s) => s.id !== id));
  }, []);

  const moveStop = useCallback((fromIdx: number, dir: 'up' | 'down') => {
    // The two stops the person sees next to each other; one that is left out may lie between them.
    const moved = stops[fromIdx]?.id;
    const other = stops[dir === 'up' ? fromIdx - 1 : fromIdx + 1]?.id;
    if (!moved || !other) return;
    setOrder((prev) => {
      const next = [...prev];
      const from = next.findIndex((s) => s.id === moved);
      const to = next.findIndex((s) => s.id === other);
      if (from < 0 || to < 0) return prev;
      [next[from], next[to]] = [next[to]!, next[from]!];
      return next;
    });
  }, [stops]);

  const handleSelectStart = useCallback((place: Place) => {
    if (place.lat == null || place.lng == null) return;
    setStartPin({ label: place.displayName ?? place.name, lat: place.lat, lng: place.lng });
    setStartPickerOpen(false);
  }, []);

  const handleSelectEnd = useCallback((place: Place) => {
    if (place.lat == null || place.lng == null) return;
    setEndPin({ label: place.displayName ?? place.name, lat: place.lat, lng: place.lng });
    setEndPickerOpen(false);
  }, []);

  const handleAddStop = useCallback((place: Place) => {
    const draft: RouteStopDraft = {
      id:         `place-${Date.now()}`,
      title:      place.displayName ?? place.name,
      lat:        place.lat ?? null,
      lng:        place.lng ?? null,
      sourceType: 'discovery',
      sourceId:   place.id ?? undefined,
    };
    setOrder((prev) => [...prev, draft]);
    setAddStopPickerOpen(false);
  }, []);

  const handleGenerate = useCallback(async () => {
    if (stops.length < 2) {
      showAlert(tr('itinerary.notEnoughStops'), tr('itinerary.addLeast2StopsCreateRoute'));
      return;
    }

    const validStops = stops.filter((s) => s.lat != null && s.lng != null);
    const skipped    = stops.length - validStops.length;
    if (skipped > 0) {
      showAlert(tr('itinerary.missingLocations'), tr('itinerary.stopSMissingCoordinatesWillSkipped', { count: skipped }));
    }
    if (validStops.length < 2) {
      showAlert(tr('itinerary.notEnoughStops'), tr('itinerary.atLeast2StopsMustHaveCoordinates'));
      return;
    }

    setGenerating(true);
    try {
      const candidateStops: CandidateStopInput[] = validStops.map((s) => ({
        title: s.title,
        lat: s.lat as number,
        lng: s.lng as number,
        sourceType: s.sourceType ?? 'manual',
        sourceId: s.sourceId,
        category: s.category ?? null,
      }));

      const route = await createRoutePlan({
        title: title.trim() || undefined,
        tripId: tripId ?? null,
        routeStyle,
        stops: candidateStops,
        startLocation: startPin
          ? { label: startPin.label, lat: startPin.lat, lng: startPin.lng }
          : undefined,
        endLocation: endPin
          ? { label: endPin.label, lat: endPin.lat, lng: endPin.lng }
          : undefined,
      });

      if (route.warnings && route.warnings.length > 0) {
        showAlert(
          tr('itinerary.routeCreated'),
          tr('itinerary.allDistancesAreApproximate', { warnings: route.warnings.join('\n') }),
          [{ text: tr('common.gotIt'), onPress: () => onRouteCreated(route) }],
        );
      } else {
        onRouteCreated(route);
      }
    } catch (e: unknown) {
      if (isStopNotInPlan(e)) {
        showAlert(tr('itinerary.routeNotCreated'), errorCopy(e, tr('itinerary.aStopNoLongerInPlan')));
        void dropStopsNotInPlan();
        return;
      }
      showAlert(tr('common.error'), errorCopy(e, tr('itinerary.failedCreateRoutePleaseTryAgain'), UNCONFIRMED_CHANGE));
    } finally {
      setGenerating(false);
    }
  }, [stops, routeStyle, title, tripId, startPin, endPin, onRouteCreated, dropStopsNotInPlan]);

  return (
    <>
      <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}><ClockRoom sheet />
        <KeyboardSafeScrollView offset={insets.top} style={styles.root}>
          <View style={styles.header}>
            <View style={styles.headerLeft}>
              <Route size={20} color={color.deep} />
              <Text style={styles.headerTitle}>{tr('itinerary.buildRoute')}</Text>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel={tr('itinerary.closeRouteBuilder')} onPress={onClose} hitSlop={12}>
              <X size={22} color={color.mute} />
            </Pressable>
          </View>
          <View accessibilityLiveRegion={Platform.OS === 'web' ? 'polite' : 'none'}>
            {withdrawn > 0 && <Text style={styles.withdrawnNotice}>{withdrawnNotice(withdrawn)}</Text>}
          </View>

          <ScrollView style={styles.body} contentContainerStyle={{ paddingBottom: 48 }} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            <Text style={styles.sectionLabel}>{tr('itinerary.routeNameOptional')}</Text>
            <TextInput
              style={styles.nameInput}
              value={title}
              onChangeText={setTitle}
              placeholder={tr('itinerary.eGSaturdayNightOut')}
              placeholderTextColor={color.mute}
              maxLength={80}
            />

            {/* Start / End pins */}
            <Text style={styles.sectionLabel}>{tr('itinerary.startPointOptional')}</Text>
            <Pressable style={styles.pinRow} disabled={generating} onPress={() => setStartPickerOpen(true)}>
              <MapPin size={15} color={startPin ? color.deep : color.mute} />
              <Text style={[styles.pinLabel, !startPin && styles.pinLabelPlaceholder]} numberOfLines={1}>
                {startPin ? startPin.label : tr('itinerary.setStartingLocation')}
              </Text>
              <ChevronRight size={14} color={color.mute} />
            </Pressable>
            {startPin ? (
              <Pressable accessibilityRole="button" accessibilityLabel={tr('itinerary.clearStartPoint')} style={styles.clearPin} onPress={() => setStartPin(null)}>
                <Text style={styles.clearPinText}>{tr('itinerary.clearStartPoint2')}</Text>
              </Pressable>
            ) : null}

            <Text style={styles.sectionLabel}>{tr('itinerary.endPointOptional')}</Text>
            <Pressable style={styles.pinRow} disabled={generating} onPress={() => setEndPickerOpen(true)}>
              <MapPin size={15} color={endPin ? color.signal : color.mute} />
              <Text style={[styles.pinLabel, !endPin && styles.pinLabelPlaceholder]} numberOfLines={1}>
                {endPin ? endPin.label : tr('itinerary.setEndingLocation')}
              </Text>
              <ChevronRight size={14} color={color.mute} />
            </Pressable>
            {endPin ? (
              <Pressable accessibilityRole="button" accessibilityLabel={tr('itinerary.clearEndPoint')} style={styles.clearPin} onPress={() => setEndPin(null)}>
                <Text style={styles.clearPinText}>{tr('itinerary.clearEndPoint2')}</Text>
              </Pressable>
            ) : null}

            <Text style={styles.sectionLabel}>{tr('itinerary.routeStyle')}</Text>
            <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.styleRow}>
              {STYLE_OPTIONS.map((opt) => (
                <Pressable
                  key={opt.value} accessibilityRole="radio" accessibilityLabel={opt.label} accessibilityState={{ checked: routeStyle === opt.value }}
                  style={[styles.styleChip, routeStyle === opt.value && styles.styleChipActive]}
                  onPress={() => setRouteStyle(opt.value)}
                >
                  <Text style={styles.styleEmoji}>{opt.emoji}</Text>
                  <Text style={[styles.styleLabel, routeStyle === opt.value && styles.styleLabelActive]}>
                    {opt.label}
                  </Text>
                  {routeStyle === opt.value && (
                    <Text style={styles.styleDesc}>{opt.desc}</Text>
                  )}
                </Pressable>
              ))}
            </ScrollView>

            <View style={styles.stopHeader}>
              <Text style={[styles.sectionLabel, { flexShrink: 1 }]}>{tr('itinerary.stops', { count: stops.length })}</Text>
              <Text style={styles.stopHint}>{tr('itinerary.tapArrowsToReorder')}</Text>
            </View>

            {stops.length === 0 && (
              <View style={styles.emptyStops}>
                <Text style={styles.emptyStopsText}>{tr('itinerary.noStopsAddedComeBackFromPlace')}</Text>
              </View>
            )}

            {stops.map((stop, idx) => (
              <View key={stop.id} style={styles.stopRow}>
                <View style={styles.stopIndex}>
                  <Text style={styles.stopIndexText}>{idx + 1}</Text>
                </View>
                <View style={styles.stopInfo}>
                  <Text style={styles.stopTitle} numberOfLines={1}>{stop.title}</Text>
                  {stop.category ? <Text style={styles.stopCategory}>{codeWords(stop.category)}</Text> : null}
                </View>
                <View style={styles.stopActions}>
                  <Pressable
                    accessibilityRole="button" accessibilityLabel={tr('itinerary.moveStopUp', { idx: idx + 1, title: stop.title })} accessibilityState={{ disabled: idx === 0 }} onPress={() => moveStop(idx, 'up')}
                    style={[styles.arrowBtn, idx === 0 && styles.arrowBtnDisabled]}
                    disabled={idx === 0}
                    hitSlop={6}
                  >
                    <Text style={styles.arrowText}>▲</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button" accessibilityLabel={tr('itinerary.moveStopDown', { idx: idx + 1, title: stop.title })} accessibilityState={{ disabled: idx === stops.length - 1 }} onPress={() => moveStop(idx, 'down')}
                    style={[styles.arrowBtn, idx === stops.length - 1 && styles.arrowBtnDisabled]}
                    disabled={idx === stops.length - 1}
                    hitSlop={6}
                  >
                    <Text style={styles.arrowText}>▼</Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" accessibilityLabel={tr('itinerary.removeStop', { idx: idx + 1, title: stop.title })} onPress={() => removeStop(stop.id)} hitSlop={8} style={styles.removeBtn}>
                    <Trash2 size={14} color={color.signal} />
                  </Pressable>
                </View>
              </View>
            ))}

            {/* Add a stop from search */}
            <Pressable style={styles.addStopBtn} disabled={generating} onPress={() => setAddStopPickerOpen(true)}>
              <Plus size={15} color={color.deep} />
              <Text style={styles.addStopBtnText}>{tr('itinerary.addAStop')}</Text>
            </Pressable>

            <View style={styles.approxNotice}>
              <Text style={styles.approxText}>
                {tr('itinerary.allWalkingDistancesTimesApproximate')}
              </Text>
            </View>

            <Pressable
              style={[styles.generateBtn, (generating || stops.length < 2) && styles.generateBtnDisabled]}
              accessibilityRole="button" accessibilityLabel={tr('itinerary.generateRoute')} accessibilityState={{ busy: generating, disabled: generating || stops.length < 2 }} onPress={handleGenerate}
              disabled={generating || stops.length < 2}
            >
              {generating
                ? <ActivityIndicator color="#fff" />
                : <Text style={styles.generateBtnText}>{tr('itinerary.generateRoute')}</Text>
              }
            </Pressable>
          </ScrollView>
        </KeyboardSafeScrollView>

        {/* Inside this sheet, and drawn only while open: iOS shows no sheet beside an open one. The fields that
            open them rest while the route is made, because this sheet closes afterwards. */}
        {startPickerOpen && (
          <GlobalPlacePicker
            visible
            title={tr('itinerary.setStartPoint')}
            onSelect={handleSelectStart}
            onClose={() => setStartPickerOpen(false)}
            allowGPS
            usedFor="route_start"
            placeholder={tr('itinerary.searchCityOrLandmark')}
          />
        )}
        {endPickerOpen && (
          <GlobalPlacePicker
            visible
            title={tr('itinerary.setEndPoint')}
            onSelect={handleSelectEnd}
            onClose={() => setEndPickerOpen(false)}
            allowGPS
            usedFor="route_end"
            placeholder={tr('itinerary.searchCityOrLandmark')}
          />
        )}
        {addStopPickerOpen && (
          <GlobalPlacePicker
            visible
            title={tr('itinerary.addAStop')}
            onSelect={handleAddStop}
            onClose={() => setAddStopPickerOpen(false)}
            allowGPS={false}
            usedFor="route_stop"
            placeholder={tr('itinerary.searchRestaurantsMuseumsBars')}
          />
        )}
      </Modal>
    </>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.paper },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: space.lg, paddingVertical: space.md,
    borderBottomWidth: 1, borderBottomColor: color.haze,
    backgroundColor: color.paperRaised,
  },
  headerLeft: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  headerTitle: { ...t.bodyStrong, color: color.ink, fontSize: 17 },
  withdrawnNotice: { ...t.small, color: color.ink, backgroundColor: color.haze, paddingHorizontal: space.lg, paddingVertical: space.sm },
  body: { flex: 1, paddingHorizontal: space.lg },
  sectionLabel: { ...t.bodyStrong, color: color.ink, fontSize: 13, marginTop: space.lg, marginBottom: space.sm },
  nameInput: {
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze, padding: space.md,
    ...t.body, lineHeight: undefined, minHeight: 44, color: color.ink, fontSize: 14,
  },
  pinRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze, padding: space.md,
  },
  pinLabel: { flex: 1, ...t.body, color: color.ink, fontSize: 14 },
  pinLabelPlaceholder: { color: color.mute },
  clearPin: { marginTop: 4 },
  clearPinText: { ...t.small, color: color.mute, fontSize: 12 },
  styleRow: { gap: space.sm, paddingEnd: space.md },
  styleChip: {
    minWidth: 90, borderRadius: radius.md, borderWidth: 1.5, borderColor: color.haze,
    backgroundColor: color.paperRaised, padding: space.md, alignItems: 'center',
  },
  styleChipActive: { borderColor: color.deep, backgroundColor: '#EAF2F4' },
  styleEmoji: { fontSize: 20 },
  styleLabel: { ...t.small, color: color.ink, fontSize: 12, fontWeight: '600', marginTop: 4 },
  styleLabelActive: { color: color.deep },
  styleDesc: { ...t.small, color: color.mute, fontSize: 10, textAlign: 'center', marginTop: 2 },
  stopHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: space.lg, marginBottom: space.sm },
  stopHint: { ...t.small, color: color.mute, fontSize: 11, flexShrink: 1 },
  emptyStops: {
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze, padding: space.xl, alignItems: 'center',
  },
  emptyStopsText: { ...t.small, color: color.mute, fontSize: 13, textAlign: 'center' },
  stopRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze, padding: space.sm, marginBottom: space.sm,
  },
  stopIndex: {
    width: icon.s26, height: icon.s26, borderRadius: icon.s26 / 2,
    backgroundColor: color.deep, alignItems: 'center', justifyContent: 'center',
  },
  stopIndexText: { ...t.small, color: '#fff', fontSize: 12, fontWeight: '700' },
  stopInfo: { flex: 1 },
  stopTitle: { ...t.body, color: color.ink, fontSize: 13 },
  stopCategory: { ...t.small, color: color.mute, fontSize: 11 },
  stopActions: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  arrowBtn: { padding: 4 },
  arrowBtnDisabled: { opacity: 0.3 },
  arrowText: { fontSize: 12, color: color.ink },
  removeBtn: { padding: 4, marginStart: 4 },
  addStopBtn: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    borderWidth: 1.5, borderColor: color.deep, borderStyle: 'dashed',
    borderRadius: radius.md, padding: space.md, marginTop: space.sm,
    justifyContent: 'center',
  },
  addStopBtnText: { ...t.bodyStrong, color: color.deep, fontSize: 13, flexShrink: 1 },
  approxNotice: {
    backgroundColor: '#FFF8E1', borderRadius: radius.md, padding: space.md, marginTop: space.lg,
  },
  approxText: { ...t.small, color: '#7B5E00', fontSize: 11, lineHeight: 16 },
  generateBtn: {
    backgroundColor: color.deep, borderRadius: radius.md, padding: space.lg,
    alignItems: 'center', marginTop: space.xl,
  },
  generateBtnDisabled: { opacity: 0.5 },
  generateBtnText: { ...t.bodyStrong, color: '#fff', fontSize: 15 },
});
