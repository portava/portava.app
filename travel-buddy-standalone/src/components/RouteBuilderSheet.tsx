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
  View, Text, Pressable,
  StyleSheet, ActivityIndicator, AccessibilityInfo, Platform,
} from 'react-native'; import { FormScrollView } from './ui/FormScrollView.tsx'; import { Modal, DraftChoices, DraftDismiss } from './ui/Modal.tsx'; import { ClockRoom } from './ui/ClockRoom.tsx';
import { ArrowDown, ArrowUp, Car, Check, ChevronRight, Flag, Landmark, Map as MapIcon, MoonStar, Navigation, Plus, Trash2, TriangleAlert, UtensilsCrossed, X, type LucideIcon } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { avatar } from '../theme/tokens.ts';
import { brand, displayText, voice } from '../theme/brand.ts';
import { FieldInput, choice, field, sheet } from './ui/formKit.tsx';
import { RouteStopMark } from './RouteStopMark.tsx';
import { KeyboardSafeScrollView } from './ui/KeyboardSafeView.tsx';
import { createRoutePlan, isStopNotInPlan, type CandidateStopInput, type RouteStyle, type FullRoutePlan } from '../services/routePlan.ts';
import { showAlert } from '../lib/showAlert.ts';
import { fetchTripPlan } from '../features/trips/planning/tripPlan.ts';
import { GlobalPlacePicker } from './selectors/GlobalPlacePicker.tsx'; import { errorCopy, UNCONFIRMED_CHANGE } from '../lib/errorCopy.ts';
import type { Place } from '../lib/location/placeTypes.ts';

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

const STYLE_OPTIONS: Array<{ value: RouteStyle; label: string; Icon: LucideIcon; desc: string }> = [
  { value: 'nightlife',    label: 'Night Out',   Icon: MoonStar, desc: 'Bars & clubs later in the evening' },
  { value: 'scenic',       label: 'Scenic',       Icon: Landmark, desc: 'Landmarks & attractions first' },
  { value: 'foodie',       label: 'Food Crawl',   Icon: UtensilsCrossed, desc: 'Restaurants & cafés first, bars last' },
  { value: 'low_walking',  label: 'Low Walking',  Icon: Car, desc: 'Suggests a ride where stops are far apart' },
  { value: 'custom',       label: 'Custom',       Icon: MapIcon, desc: 'Keeps the way between your stops short' },
];

/** Says that stops are gone, never which ones, where, or through whom. One read of the plan can miss a stop, so it does not say for good. */
const withdrawnNotice = (count: number) => (count === 1
  ? 'A stop was removed from this route because it is not available in the plan right now. If it becomes available again, it goes back in its place.'
  : `${count} stops were removed from this route because they are not available in the plan right now. Any that become available again go back in their places.`);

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
      showAlert('Not enough stops', 'Add at least 2 stops to create a route.');
      return;
    }

    const validStops = stops.filter((s) => s.lat != null && s.lng != null);
    const skipped    = stops.length - validStops.length;
    if (skipped > 0) {
      showAlert('Missing locations', `${skipped === 1 ? 'One stop has' : `${skipped} stops have`} no place on the map and will be left out.`);
    }
    if (validStops.length < 2) {
      showAlert('Not enough stops', 'At least 2 stops need a place on the map to create a route.');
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
          'Route created',
          route.warnings.join('\n') + '\n\nAll distances are approximate.',
          [{ text: 'Got it', onPress: () => onRouteCreated(route) }],
        );
      } else {
        onRouteCreated(route);
      }
    } catch (e: unknown) {
      if (isStopNotInPlan(e)) {
        showAlert('Route not created', errorCopy(e, 'A stop is no longer in the plan. Check the stops and try again.'));
        void dropStopsNotInPlan();
        return;
      }
      showAlert('There was a problem', errorCopy(e, 'Failed to create route. Please try again.', UNCONFIRMED_CHANGE));
    } finally {
      setGenerating(false);
    }
  }, [stops, routeStyle, title, tripId, startPin, endPin, onRouteCreated, dropStopsNotInPlan]);

  return (
    <>
      <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}><ClockRoom sheet /><DraftChoices now={[order.map((s) => s.id), routeStyle, startPin, endPin]} />
        <KeyboardSafeScrollView offset={insets.top} style={styles.root}>
          <View style={styles.header}>
            <Text accessibilityRole="header" style={styles.headerTitle}>Build Route</Text>
            <DraftDismiss accessibilityRole="button" accessibilityLabel="Close route builder" onPress={onClose} hitSlop={8} style={sheet.close}>
              <X size={21} strokeWidth={2.3} color={brand.ink} />
            </DraftDismiss>
          </View>
          <View accessibilityLiveRegion={Platform.OS === 'web' ? 'polite' : 'none'}>
            {withdrawn > 0 && (
              <View style={styles.withdrawn}>
                <TriangleAlert size={22} strokeWidth={2.2} color={brand.ink} />
                <Text style={styles.withdrawnNotice}>{withdrawnNotice(withdrawn)}</Text>
              </View>
            )}
          </View>

          <FormScrollView style={styles.body} contentContainerStyle={{ paddingBottom: 48 }} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            <Text style={styles.sectionLabel}>Route name (optional)</Text>
            <FieldInput draft
              value={title}
              onChangeText={setTitle}
              placeholder="e.g. Saturday Night Out" accessibilityLabel="Route name (optional)"
              maxLength={80}
            />

            {/* Start / End pins */}
            <Text style={styles.sectionLabel}>Start point (optional)</Text>
            <Pressable accessibilityRole="button" style={({ pressed }) => [field.box, field.row, pressed && choice.pressed]} disabled={generating} onPress={() => setStartPickerOpen(true)}>
              <Navigation size={20} strokeWidth={2.2} color={startPin ? brand.ink : brand.secondary} />
              <Text style={[field.text, styles.pinLabel, !startPin && field.empty]} numberOfLines={2}>
                {startPin ? startPin.label : 'Set starting location'}
              </Text>
              <ChevronRight size={20} strokeWidth={2.2} color={brand.secondary} />
            </Pressable>
            {startPin ? (
              <Pressable accessibilityRole="button" accessibilityLabel="Clear start point" style={styles.clearPin} onPress={() => setStartPin(null)}>
                <Text style={styles.clearPinText}>Clear start point</Text>
              </Pressable>
            ) : null}

            <Text style={styles.sectionLabel}>End point (optional)</Text>
            <Pressable accessibilityRole="button" style={({ pressed }) => [field.box, field.row, pressed && choice.pressed]} disabled={generating} onPress={() => setEndPickerOpen(true)}>
              <Flag size={20} strokeWidth={2.2} color={endPin ? brand.ink : brand.secondary} />
              <Text style={[field.text, styles.pinLabel, !endPin && field.empty]} numberOfLines={2}>
                {endPin ? endPin.label : 'Set ending location'}
              </Text>
              <ChevronRight size={20} strokeWidth={2.2} color={brand.secondary} />
            </Pressable>
            {endPin ? (
              <Pressable accessibilityRole="button" accessibilityLabel="Clear end point" style={styles.clearPin} onPress={() => setEndPin(null)}>
                <Text style={styles.clearPinText}>Clear end point</Text>
              </Pressable>
            ) : null}

            <Text style={styles.sectionLabel}>Route style</Text>
            <View style={styles.kinds} accessibilityRole="radiogroup">
              {STYLE_OPTIONS.map((opt) => {
                const on = routeStyle === opt.value;
                return (
                  <Pressable
                    key={opt.value} accessibilityRole="radio" accessibilityLabel={opt.label} accessibilityHint={opt.desc} accessibilityState={{ checked: on }} aria-checked={on}
                    style={({ pressed }) => [styles.kind, opt.value === 'custom' && styles.kindWide, on && choice.on, pressed && choice.pressed]}
                    onPress={() => setRouteStyle(opt.value)}
                  >
                    <View style={styles.kindTop}>
                      <opt.Icon size={24} strokeWidth={2.1} color={on ? brand.accent : brand.ink} />
                      {on ? <Check size={20} strokeWidth={2.8} color={brand.paper} /> : null}
                    </View>
                    <Text style={[styles.kindName, on && choice.textOn]}>{opt.label}</Text>
                    <Text style={[choice.small, on && choice.smallOn]}>{opt.desc}</Text>
                  </Pressable>
                );
              })}
            </View>

            <View style={styles.stopHeader}>
              <Text accessibilityRole="header" style={styles.stopTitle}>Stops ({stops.length})</Text>
              <Text style={field.hint}>Tap arrows to reorder</Text>
            </View>

            {stops.length === 0 && (
              <View style={styles.emptyStops}>
                <Text style={styles.emptyStopsText}>No stops added. Come back from a place card or Discovery.</Text>
              </View>
            )}

            {stops.map((stop, idx) => (
              <View key={stop.id} style={[styles.stopRow, idx > 0 && styles.stopRule]}>
                <View style={styles.stopWords}>
                  <RouteStopMark number={idx + 1} />
                  <View style={styles.stopInfo}>
                    <Text style={styles.stopName} numberOfLines={3}>{stop.title}</Text>
                    {stop.category ? <Text style={field.hint}>{codeWords(stop.category)}</Text> : null}
                  </View>
                </View>
                <View style={styles.stopActions}>
                  <Pressable
                    accessibilityRole="button" accessibilityLabel={`Move stop ${idx + 1}, ${stop.title}, up`} accessibilityState={{ disabled: idx === 0 }} onPress={() => moveStop(idx, 'up')}
                    style={({ pressed }) => [styles.round, idx === 0 && sheet.off, pressed && choice.pressed]}
                    disabled={idx === 0}
                  >
                    <ArrowUp size={20} strokeWidth={2.4} color={brand.ink} />
                  </Pressable>
                  <Pressable
                    accessibilityRole="button" accessibilityLabel={`Move stop ${idx + 1}, ${stop.title}, down`} accessibilityState={{ disabled: idx === stops.length - 1 }} onPress={() => moveStop(idx, 'down')}
                    style={({ pressed }) => [styles.round, idx === stops.length - 1 && sheet.off, pressed && choice.pressed]}
                    disabled={idx === stops.length - 1}
                  >
                    <ArrowDown size={20} strokeWidth={2.4} color={brand.ink} />
                  </Pressable>
                  <Pressable accessibilityRole="button" accessibilityLabel={`Remove stop ${idx + 1}: ${stop.title}`} onPress={() => removeStop(stop.id)} style={({ pressed }) => [styles.round, styles.bare, pressed && choice.pressed]}>
                    <Trash2 size={20} strokeWidth={2.2} color={brand.ink} />
                  </Pressable>
                </View>
              </View>
            ))}

            {/* Add a stop from search */}
            <Pressable accessibilityRole="button" style={({ pressed }) => [sheet.second, styles.add, pressed && choice.pressed]} disabled={generating} onPress={() => setAddStopPickerOpen(true)}>
              <Plus size={21} strokeWidth={2.4} color={brand.ink} />
              <Text style={sheet.secondText}>Add a stop</Text>
            </Pressable>

            <View>
              <Text style={[field.hint, styles.approx]}>
                All walking distances and times are approximate (straight-line). No live routing provider is used.
              </Text>
            </View>

            <Pressable
              style={({ pressed }) => [sheet.main, styles.generate, stops.length < 2 && sheet.mainOff, pressed && choice.pressed]}
              accessibilityRole="button" accessibilityLabel="Generate Route" accessibilityState={{ busy: generating, disabled: generating || stops.length < 2 }} onPress={handleGenerate}
              disabled={generating || stops.length < 2}
            >
              {generating
                ? <ActivityIndicator color={brand.ink} />
                : <Text style={[sheet.mainText, stops.length < 2 && sheet.mainTextOff]}>Generate Route</Text>
              }
            </Pressable>
          </FormScrollView>
        </KeyboardSafeScrollView>

        {/* Inside this sheet, and drawn only while open: iOS shows no sheet beside an open one. The fields that
            open them rest while the route is made, because this sheet closes afterwards. */}
        {startPickerOpen && (
          <GlobalPlacePicker
            visible
            title="Set start point"
            onSelect={handleSelectStart}
            onClose={() => setStartPickerOpen(false)}
            allowGPS
            usedFor="route_start"
            placeholder="Search city or landmark…"
          />
        )}
        {endPickerOpen && (
          <GlobalPlacePicker
            visible
            title="Set end point"
            onSelect={handleSelectEnd}
            onClose={() => setEndPickerOpen(false)}
            allowGPS
            usedFor="route_end"
            placeholder="Search city or landmark…"
          />
        )}
        {addStopPickerOpen && (
          <GlobalPlacePicker
            visible
            title="Add a stop"
            onSelect={handleAddStop}
            onClose={() => setAddStopPickerOpen(false)}
            allowGPS={false}
            usedFor="route_stop"
            placeholder="Search restaurants, museums, bars…"
          />
        )}
      </Modal>
    </>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  header: { ...sheet.head, width: '100%', maxWidth: 720, alignSelf: 'center', paddingTop: 20 },
  headerTitle: { ...displayText(34), flex: 1, color: brand.ink },
  withdrawn: { flexDirection: 'row', gap: 12, marginHorizontal: 12, marginBottom: 6, padding: 18, borderRadius: 22, backgroundColor: brand.tint },
  withdrawnNotice: { flex: 1, fontSize: 15.5, lineHeight: 22, letterSpacing: -0.2, color: brand.ink },
  body: { flex: 1, paddingHorizontal: 20, width: '100%', maxWidth: 720, alignSelf: 'center' },
  sectionLabel: { ...field.label, marginTop: 22, marginBottom: 9 },
  pinLabel: { flex: 1 },
  clearPin: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' },
  clearPinText: { ...field.label, textDecorationLine: 'underline' },
  kinds: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  kind: { ...choice.tile, flexGrow: 1, flexBasis: 148, minHeight: 128, borderRadius: 24, padding: 16, justifyContent: 'flex-start' },
  kindWide: { flexBasis: '100%', minHeight: 0 },
  kindTop: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 14 },
  kindName: { ...voice.button, fontWeight: '800', color: brand.ink, marginBottom: 2 },
  stopHeader: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, marginTop: 38, marginBottom: 6 },
  stopTitle: { ...voice.section, color: brand.ink },
  emptyStops: { borderRadius: 24, backgroundColor: brand.soft, padding: 20, marginTop: 8 },
  emptyStopsText: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.ink },
  stopRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, rowGap: 8, paddingVertical: 14 },
  stopRule: { borderTopWidth: 1, borderTopColor: brand.line },
  stopWords: { flexDirection: 'row', alignItems: 'center', gap: 13, flexGrow: 1, flexShrink: 1, flexBasis: 150 },
  stopInfo: { flex: 1 },
  stopName: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  stopActions: { flexDirection: 'row', alignItems: 'center', gap: 4, marginLeft: 'auto' },
  round: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  bare: { backgroundColor: 'transparent' },
  add: { marginTop: 12 },
  approx: { marginTop: 22 },
  generate: { marginTop: 14, minHeight: 60 },
});
