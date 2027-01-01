/**
 * LivePlaceSheet — Map spec §8 "Live Place Surface", presented per §32.
 *
 * §32: "Three snap points: Peek ~15-20%, Half ~45-55%, Full ~90-95%. Map stays
 * visible behind Peek and Half states." So this is NOT a Modal: a Modal would
 * put an opaque host view over the map and make it untouchable at every snap
 * point. It is an absolutely-positioned overlay with `pointerEvents="box-none"`,
 * which leaves the map both VISIBLE and INTERACTIVE at Peek and Half. A scrim
 * appears only at Full, where the map is genuinely covered.
 *
 * §8's sections, in order: hero, name · type · distance, LIVE STATE, CROWD /
 * TREND / VIBE, SOCIAL, ACCESS, WHY SHOWN, ACTIONS.
 *
 * Every section is optional and the decision about whether it may render is
 * `livePlaceModel`'s, not this file's. A place with no live claim renders no
 * LIVE STATE block — not "Quiet". Where a section is missing and the object
 * accepts contributions, §22's one-tap prompt takes its place, which is the
 * honest way to fill a hole: ask, rather than guess.
 *
 * §9's Why? affordance sits next to the live state. It is a callback, not a
 * sheet — `WhyShownSheet` is owned elsewhere.
 *
 * Dark-mode-first (§4).
 */
import { HideCardMenu } from '../compass/HideCardMenu.tsx'; import { fromMapObject } from '../../services/hiddenChoices.ts'; import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import {
  Ban, Briefcase, CalendarCheck, CalendarDays, CalendarPlus, CircleQuestionMark, Compass, Eye, Flag, Flame, Footprints, Heart, Landmark, MapPin,
  MessageCircle, Navigation, Plane, Plus, Sparkles, UserPlus, Users, X, type LucideIcon,
} from 'lucide-react-native';
import { StampIcon } from '../stamps/StampIcon.tsx'; import { PortavaShareIcon } from '../icons/PortavaShareIcon.tsx';
import { avatar, dot, maxTextScale, radius } from '../../theme/tokens.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { mapChrome } from '../../theme/mapChrome.ts';
import { mapInk, mapLook } from './mapLook.ts';
import { MAP_SHEET_PAD, MAP_SHEET_WIDTH, MapSheetLabel, MapSheetSign, mapSheet } from './MapSheetParts.tsx';
import { DisplayMediaImage } from '../ui/DisplayMediaImage.tsx';
import {
  isForecastKind,
  type MapAction,
  type MapObject,
  type MapObjectKind,
} from '../../types/mapObjects.ts';
import { isApproximate } from '../../types/mapTypes.ts';
import {
  clearActiveDecision,
  currentDecisionId,
  describeMapObject,
  distanceBucket,
  durationBucketMs,
  emitMapEvent,
  type PlaceOpenSource,
} from '../../features/map/telemetry/mapTelemetry.ts';
import {
  LIVE_PLACE_ACTION_LABELS,
  buildLivePlaceView,
  isSectionMissing,
  liveStateHeadline,
  missingReason,
  placeMetaLine,
  type LivePlaceContext,
  type LivePlaceDetail,
  type LivePlaceViewModel,
} from '../../features/map/place/livePlaceModel.ts'; import { SheetHandle } from './SheetHandle.tsx'; import { mapPinShare } from '../../services/shareAdapters.ts';

// ── §32 snap points ───────────────────────────────────────────────────────────

export const LIVE_PLACE_SNAP_FRACTIONS = {
  /** §32 "Peek ~15-20%". */
  peek: 0.18,
  /** §32 "Half ~45-55%". */
  half: 0.5,
  /** §32 "Full ~90-95%". */
  full: 0.92,
} as const;

export type LivePlaceSnapPoint = keyof typeof LIVE_PLACE_SNAP_FRACTIONS;

/** Ordered smallest to largest, so a drag can step to the neighbouring snap. */
export const SNAP_ORDER: readonly LivePlaceSnapPoint[] = ['peek', 'half', 'full'];

/** §18 kinds that are zones/forecasts rather than places (§35 `zone_selected`). */
const TELEMETRY_ZONE_KINDS: readonly MapObjectKind[] = [
  'activity_zone',
  'crowd_flow',
  'social_zone',
  'prediction',
];

/** The snap point whose height is nearest a dragged height. */
export function nearestSnap(fraction: number): LivePlaceSnapPoint {
  let best: LivePlaceSnapPoint = 'peek';
  let bestDist = Number.POSITIVE_INFINITY;
  for (const snap of SNAP_ORDER) {
    const d = Math.abs(LIVE_PLACE_SNAP_FRACTIONS[snap] - fraction);
    if (d < bestDist) {
      bestDist = d;
      best = snap;
    }
  }
  return best;
}

// ── What the actions and the kinds look like ─────────────────────────────────

const ACTION_SIGN: Record<MapAction, LucideIcon> = {
  navigate: Navigation, save: Plus, ask_compass: Compass, add_to_trip: CalendarPlus, meet_here: Users, share: Plus, contribute: Plus,
  report: Flag, view: Eye, join: CalendarCheck, follow: UserPlus, book: Briefcase, message: MessageCircle, block: Ban, create_checkpoint: Flag,
};
const KIND_SIGN: Partial<Record<MapObjectKind, LucideIcon>> = {
  event: CalendarDays, hidden_gem: Sparkles, trip_stop: Plane, buddy_zone: Users, crew_member: Heart, activity_zone: Flame, crowd_flow: Footprints, social_zone: Users, place: Landmark,
};

function ActionSign({ action, tint, size }: { action: MapAction; tint: string; size: number }) {
  // The two marks of the app itself are drawn finer than the others: larger, they weigh the same.
  if (action === 'save') return <StampIcon size={size + 6} color={tint} />;
  if (action === 'share') return <PortavaShareIcon size={size + 4} color={tint} />;
  const Icon = ACTION_SIGN[action];
  return <Icon size={size} color={tint} strokeWidth={2.3} />;
}

// ── Small pieces ──────────────────────────────────────────────────────────────

function SectionLabel({ children }: { children: string }) {
  return <MapSheetLabel style={s.sectionLabel}>{children}</MapSheetLabel>;
}

function StatRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={s.statRow}>
      <Text style={s.statLabel}>{label}</Text>
      <Text style={s.statValue}>{value}</Text>
    </View>
  );
}

/**
 * §22's one-tap contribution prompt, used where a §8 section could not be
 * built. The copy names the gap in the model's own words instead of inventing
 * a value to fill it.
 */
function ContributePrompt({ reason, onPress }: { reason: string; onPress: () => void }) {
  return (
    <Pressable style={({ pressed }) => [s.contribute, pressed && mapLook.pressed]} onPress={onPress} accessibilityRole="button">
      <View style={s.contributeSign}><Plus size={18} color={brand.ink} strokeWidth={2.6} /></View>
      <Text style={s.contributeText}>
        {reason}. Add what you see?
      </Text>
    </Pressable>
  );
}

// ── Component ─────────────────────────────────────────────────────────────────

export interface LivePlaceSheetProps {
  /** The selected object. `null` closes the sheet. */
  object: MapObject | null;
  /** §8 fields fetched with the place detail. Absent sections simply don't render. */
  detail?: LivePlaceDetail | null;
  /**
   * WHY SHOWN inputs. `now` is supplied by the sheet (and ticked while open),
   * so the caller passes only the viewer-relative facts.
   */
  whyContext?: Omit<LivePlaceContext, 'now'>;
  /** Which snap point to open at. Defaults to Peek, per §8's "bottom sheet". */
  initialSnap?: LivePlaceSnapPoint;
  /**
   * §35 `place_opened.source` — how the object under this sheet was reached.
   * Only the caller knows; it defaults to 'marker' because that is how the map
   * screen opens the sheet today. Pass 'compass_pick' when the object came from
   * a Compass recommendation: that is ALSO what arms `recommendation_declined`
   * on dismissal, so a pick abandoned without action is recorded as the
   * negative arm of the decision instead of silently vanishing.
   */
  openSource?: PlaceOpenSource;
  onClose: () => void;
  /** §9 Why? — opens the provenance surface, which another module owns. */
  onWhyPress?: (object: MapObject) => void;
  /** §8 ACTIONS. Every action re-authorizes server-side. */
  onAction?: (action: MapAction, object: MapObject) => void;
  /** §22 one-tap contribution for a section the projection could not fill. */
  onContribute?: (object: MapObject) => void;
  /**
   * §22 capture is actually switched on for this session (both
   * `map_contributions_enabled` and `intel_capture_quick_signal`). FAIL-CLOSED:
   * absent means off, because a caller that has not thought about the flag has
   * not established that a contribution can reach storage — and with it off the
   * prompt and the Report button lead to a 200 that records nothing.
   */
  contributionsEnabled?: boolean;
  onSnapChange?: (snap: LivePlaceSnapPoint) => void;
}

export function LivePlaceSheet({
  object,
  detail,
  whyContext,
  initialSnap = 'peek',
  openSource = 'marker',
  onClose,
  onWhyPress,
  onAction,
  onContribute,
  contributionsEnabled = false,
  onSnapChange,
}: LivePlaceSheetProps) {
  const { height: screenH, width: screenW } = useWindowDimensions();
  const sheetH = screenH * LIVE_PLACE_SNAP_FRACTIONS.full;

  const [snap, setSnap] = useState<LivePlaceSnapPoint>(initialSnap);
  const translateY = useRef(new Animated.Value(sheetH)).current;
  const snapRef = useRef<LivePlaceSnapPoint>(initialSnap);
  const dragStartY = useRef(0);

  /** Offset from the sheet's fully-open position for a given snap point. */
  const offsetFor = useCallback(
    (point: LivePlaceSnapPoint) => sheetH - screenH * LIVE_PLACE_SNAP_FRACTIONS[point],
    [sheetH, screenH],
  );

  const animateTo = useCallback(
    (point: LivePlaceSnapPoint) => {
      snapRef.current = point;
      setSnap(point);
      onSnapChange?.(point);
      Animated.spring(translateY, {
        toValue: offsetFor(point),
        useNativeDriver: true,
        damping: 24,
        stiffness: 220,
        mass: 0.8,
      }).start();
    },
    [offsetFor, onSnapChange, translateY],
  );

  // Open at the initial snap when an object arrives; slide away when it clears.
  useEffect(() => {
    if (object) {
      snapRef.current = initialSnap;
      setSnap(initialSnap);
      Animated.spring(translateY, {
        toValue: offsetFor(initialSnap),
        useNativeDriver: true,
        damping: 24,
        stiffness: 220,
        mass: 0.8,
      }).start();
    } else {
      Animated.timing(translateY, {
        toValue: sheetH,
        duration: 180,
        useNativeDriver: true,
      }).start();
    }
    // `object?.id` rather than `object` so a re-fetch of the same place does not
    // yank the sheet back to Peek while the user is reading it at Full.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [object?.id, initialSnap, offsetFor, sheetH]);

  // §7 freshness is a moving target: "Updated 4 min ago" must not freeze at 4.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!object) return undefined;
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, [object]);

  const pan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_evt, gesture) => Math.abs(gesture.dy) > 4,
      onPanResponderGrant: () => {
        dragStartY.current = offsetFor(snapRef.current);
      },
      onPanResponderMove: (_evt, gesture) => {
        const next = Math.min(sheetH, Math.max(0, dragStartY.current + gesture.dy));
        translateY.setValue(next);
      },
      onPanResponderRelease: (_evt, gesture) => {
        const settled = Math.min(sheetH, Math.max(0, dragStartY.current + gesture.dy));
        // Height the sheet currently shows, as a fraction of the screen.
        const shownFraction = (sheetH - settled) / screenH;
        // A firm flick past the Peek floor is a dismissal, not a snap.
        if (gesture.vy > 1.2 && snapRef.current === 'peek') {
          // Ref indirection: the PanResponder is created once, so it must not
          // capture the first render's close handler.
          handleCloseRef.current();
          return;
        }
        animateTo(nearestSnap(shownFraction));
      },
    }),
  ).current;

  const vm: LivePlaceViewModel | null = useMemo(() => {
    if (!object) return null;
    return buildLivePlaceView(object, detail ?? null, { now, ...(whyContext ?? {}) });
  }, [object, detail, whyContext, now]);

  // ── §35 telemetry ─────────────────────────────────────────────────────────
  //
  // Everything below is fire-and-forget: it never blocks, reorders or gates a
  // user action, and every object reaches a payload through describeMapObject.

  // The live object, held in a ref so the effects below can key on `object.id`
  // (a re-fetch of the same place must not re-fire an "opened") and still read
  // the current object, and so an unmount cleanup can still describe the object
  // that was on screen.
  const objectRef = useRef<MapObject | null>(object);
  objectRef.current = object;

  const isRecommendation = openSource === 'compass_pick';
  /** Set when this sheet emitted an acceptance, so dismissal is not a decline. */
  const acceptedRef = useRef(false);

  // `place_opened` / `zone_selected` — once per object that opens the sheet.
  useEffect(() => {
    const obj = objectRef.current;
    if (!obj) return;
    acceptedRef.current = false;
    try {
      if (TELEMETRY_ZONE_KINDS.includes(obj.kind)) {
        emitMapEvent('zone_selected', {
          ref: describeMapObject(obj),
          source: isRecommendation ? 'compass_pick' : 'marker',
          forecast: isForecastKind(obj.kind),
        });
      } else {
        emitMapEvent('place_opened', {
          ref: describeMapObject(obj),
          source: openSource,
        });
      }
    } catch {
      // Deliberately swallowed.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [object?.id, openSource]);

  // `live_state_viewed` — only when the LIVE STATE block is genuinely on
  // screen. At Peek the sheet shows ~18% of the screen: the block is mounted
  // inside the ScrollView but clipped away, and reporting that as "viewed"
  // would measure mounting rather than reading. Detent changes re-report,
  // which is what makes "did they actually open it to read this" answerable.
  const hasLiveState = vm?.liveState != null;
  const visibleDetent: 'half' | 'full' | null =
    snap === 'peek' ? null : snap === 'half' ? 'half' : 'full';
  const liveAxesRef = useRef<{ activity?: string; trend?: string }>({});
  liveAxesRef.current = {
    activity: vm?.crowd?.crowdLabel ?? undefined,
    trend: vm?.crowd?.trendLabel ?? undefined,
  };
  const lastDetentRef = useRef<LivePlaceSnapPoint | null>(null);
  const liveStateShownAtRef = useRef<number | null>(null);

  useEffect(() => {
    const obj = objectRef.current;
    if (!obj || !hasLiveState || !visibleDetent) return;
    if (liveStateShownAtRef.current == null) liveStateShownAtRef.current = Date.now();
    lastDetentRef.current = visibleDetent;
    const axes = liveAxesRef.current;
    try {
      emitMapEvent('live_state_viewed', {
        ref: describeMapObject(obj),
        // The §7 axes AS DISPLAYED — the sheet's own claim, not a re-derivation.
        ...(axes.activity ? { activity: axes.activity } : {}),
        ...(axes.trend ? { trend: axes.trend } : {}),
        detent: visibleDetent,
      });
    } catch {
      // Deliberately swallowed.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [object?.id, hasLiveState, visibleDetent]);

  // Dwell, banded, when the live state leaves the screen (object swapped or
  // sheet unmounted). Emitted only if it was ever actually shown.
  useEffect(() => {
    const obj = objectRef.current;
    return () => {
      const shownAt = liveStateShownAtRef.current;
      liveStateShownAtRef.current = null;
      const detent = lastDetentRef.current;
      lastDetentRef.current = null;
      if (!obj || shownAt == null) return;
      try {
        emitMapEvent('live_state_viewed', {
          ref: describeMapObject(obj),
          ...(detent ? { detent } : {}),
          dwell: durationBucketMs(Date.now() - shownAt),
        });
      } catch {
        // Deliberately swallowed.
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [object?.id]);

  /**
   * Dismissal. A Compass pick closed without any acceptance is §35's negative
   * arm: `recommendation_declined` with `explicit: false` (the user never said
   * why — they just left), followed by `clearActiveDecision()` so a later,
   * unrelated route or contribution is not attributed to this recommendation.
   */
  const handleClose = useCallback(() => {
    try {
      const obj = objectRef.current;
      if (isRecommendation && !acceptedRef.current && obj && currentDecisionId() !== null) {
        emitMapEvent('recommendation_declined', {
          ref: describeMapObject(obj),
          reason: 'unspecified',
          explicit: false,
        });
        clearActiveDecision();
      }
    } catch {
      // Deliberately swallowed.
    }
    onClose();
  }, [isRecommendation, onClose]);
  const handleCloseRef = useRef(handleClose);
  handleCloseRef.current = handleClose;

  if (!object || !vm) return null;

  /**
   * §8 ACTIONS. The sheet does not perform them — it hands off to `onAction`.
   * So an event is emitted only when there IS a handler: with none, the button
   * is inert and reporting `route_started` would record a route nothing started.
   *
   * Only 'navigate' is instrumented here. 'add_to_trip', 'meet_here', 'save'
   * and 'join' all COMPLETE somewhere else (a picker, a create call), and this
   * seam cannot see whether they succeeded — see the report notes.
   */
  function handleAction(action: MapAction, obj: MapObject): void {
    if (!onAction) return;
    try {
      if (action === 'navigate') {
        if (isRecommendation && currentDecisionId() !== null) {
          emitMapEvent('recommendation_accepted', {
            ref: describeMapObject(obj),
            via: 'route',
          });
          acceptedRef.current = true;
        }
        emitMapEvent('route_started', {
          ref: describeMapObject(obj),
          // The travel mode and ETA belong to whatever the caller routes with;
          // `external` is likewise unknown at this seam, so none are invented.
          travelMode: 'unknown',
          distance: distanceBucket(obj.distanceKm ?? null),
        });
      }
    } catch {
      // Deliberately swallowed.
    }
    onAction(action, obj);
  }

  const metaLine = placeMetaLine(vm);
  const headline = liveStateHeadline(vm.liveState);
  const canContribute = object.interaction?.contributable === true && contributionsEnabled;
  const peek = snap === 'peek';
  const kindSign = KIND_SIGN[object.kind] ?? MapPin;
  /** A thing the server only gives as an area. Its distance is one to that area, so the sheet says so. A zone is an area by its nature. */
  const areaOnly = isApproximate(object.privacyClass) && !TELEMETRY_ZONE_KINDS.includes(object.kind);

  /**
   * §22: with capture off, a CONTRIBUTABLE object's `report` is removed rather
   * than left to no-op. Contributable-only on purpose — on a person or a
   * listing `report` means MODERATION, which is a different flow behind no flag
   * and must never disappear. And it is removed rather than re-routed into
   * `ReportSheet`: filing a place-observation into the human-moderation queue is
   * the inversion the map screen's own dispatcher documents as forbidden.
   */
  const visibleActions = vm.actions.filter(
    (action) => (action !== 'share' || mapPinShare(object.title, object.interaction?.detailRoute, object.payload) !== null) && // a pin without a page for others has nothing to send
      !(action === 'report' && object.interaction?.contributable === true && !contributionsEnabled),
  );

  const scrimOpacity = translateY.interpolate({
    inputRange: [offsetFor('full'), offsetFor('half')], // the range must rise: Full lies highest
    outputRange: [1, 0],
    extrapolate: 'clamp',
  });

  const [mainAction, ...otherActions] = visibleActions;

  return (
    <View style={s.root} pointerEvents="box-none">
      {/* Scrim only at Full — §32 keeps the map visible behind Peek and Half. */}
      <Animated.View
        style={[s.scrim, { opacity: scrimOpacity }]}
        pointerEvents={snap === 'full' ? 'auto' : 'none'}
      >
        <Pressable accessibilityRole="button"
          style={StyleSheet.absoluteFill}
          onPress={() => animateTo('half')} onAccessibilityTap={() => animateTo('half') /* VoiceOver: the sheet lies over the middle */}
          accessibilityLabel="Collapse place details"
        />
      </Animated.View>

      <Animated.View testID="live-place-sheet" onAccessibilityEscape={handleClose} style={[s.sheet, { height: sheetH, transform: [{ translateY }] }]}>
        {/* Drag region — the PanResponder lives here so the ScrollView below
            keeps its own gestures at Full. It lies over the photo. */}
        <View {...pan.panHandlers} testID="live-place-drag" style={s.dragRegion}>
          <SheetHandle snap={snap} onSnap={animateTo} color={mapInk.words} />
        </View>

        <View style={s.corner}>
          <HideCardMenu card={fromMapObject(object)} label={`Hide or mute from ${vm.title}`} style={s.cornerBtn} face={s.cornerFace} tint={mapInk.words} />
          <Pressable accessibilityRole="button" style={({ pressed }) => [s.cornerBtn, pressed && mapLook.pressed]} onPress={handleClose} accessibilityLabel="Close">
            <View style={s.cornerFace}><X size={19} color={mapInk.words} strokeWidth={2.5} /></View>
          </Pressable>
        </View>

        <ScrollView
          style={s.scroll}
          contentContainerStyle={s.scrollContent}
          showsVerticalScrollIndicator={false}
          scrollEnabled={snap === 'full'}
        >
          {/* ── Hero photo / recent Moment ── At Peek there is room for one row: a small picture, and the name beside it. */}
          {peek ? (
            <View style={s.peekRow}>
              <View style={s.peekPhoto}>
                {vm.heroPhotoUrl
                  ? <DisplayMediaImage uri={vm.heroPhotoUrl} width={PEEK_PHOTO} height={PEEK_PHOTO} alt={vm.title} fallback={<PeekSign icon={kindSign} />} />
                  : <PeekSign icon={kindSign} />}
              </View>
              <View style={s.peekWords}>
                <Text style={s.peekTitle} numberOfLines={2} maxFontSizeMultiplier={maxTextScale.title}>{vm.title}</Text>
                {metaLine || vm.subtitle || areaOnly ? <Text style={s.peekMeta} numberOfLines={areaOnly ? 2 : 1}>{[areaOnly && AREA_ONLY, metaLine, vm.subtitle].filter(Boolean).join(' · ')}</Text> : null}
              </View>
            </View>
          ) : vm.heroPhotoUrl ? (
            <View style={s.hero}>
              <DisplayMediaImage
                uri={vm.heroPhotoUrl}
                width={Math.min(screenW, MAP_SHEET_WIDTH)}
                height={HERO}
                alt={vm.title}
                fallback={<PeekSign icon={kindSign} />}
              />
              {vm.heroIsMoment ? (
                <View style={s.heroBadge}>
                  <Text style={s.heroBadgeText}>Recent moment</Text>
                </View>
              ) : null}
            </View>
          ) : null}

          <View style={[s.body, !peek && !vm.heroPhotoUrl && s.bodyAlone]}>
            {/* ── Name · type · distance ── */}
            {peek ? null : (
              <>
                <Text style={s.title} accessibilityRole="header">
                  {vm.title}
                </Text>
                {metaLine ? <Text style={s.meta}>{metaLine}</Text> : null}
              </>
            )}
            {vm.subtitle && !peek ? (
              <Text style={s.subtitle}>
                {vm.subtitle}
              </Text>
            ) : null}
            {areaOnly && !peek ? <Text style={s.areaOnly}>{AREA_ONLY}, not the exact spot</Text> : null}

            {/* ── LIVE STATE (§8) + Why? (§9) ── */}
            {vm.liveState ? (
              <View style={s.live}>
                <View style={s.liveWords}>
                  <View style={s.headlineRow}>
                    {vm.liveState.isLive ? <View style={s.livePip} /> : null}
                    <Text style={s.headline} accessibilityLabel={`Live state: ${headline}`}>{headline}</Text>
                  </View>
                  <View style={s.freshnessRow}>
                    {vm.liveState.updatedLabel ? (
                      <Text style={mapSheet.small}>{vm.liveState.updatedLabel}</Text>
                    ) : null}
                    {vm.liveState.confidenceLabel ? (
                      <View style={s.confidencePill}>
                        <Text style={s.confidenceText}>{vm.liveState.confidenceLabel}</Text>
                      </View>
                    ) : null}
                  </View>
                </View>
                {onWhyPress ? (
                  <Pressable
                    style={({ pressed }) => [s.whyBtn, pressed && mapLook.pressed]}
                    onPress={() => onWhyPress(object)}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel="Why Rumazi says this"
                  >
                    <CircleQuestionMark size={17} color={mapInk.words} strokeWidth={2.3} />
                    <Text style={s.whyText}>Why?</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : canContribute && isSectionMissing(vm, 'live_state') ? (
              <ContributePrompt
                reason={missingReason(vm, 'live_state') ?? 'No live reading here'}
                onPress={() => onContribute?.(object)}
              />
            ) : null}

            {/* ── ACTIONS ── The first one is the main button of the sheet; the others stand below it. */}
            {mainAction ? (
              <View style={s.actions}>
                <Pressable
                  style={({ pressed }) => [s.mainBtn, pressed && mapLook.pressed]}
                  onPress={() => handleAction(mainAction, object)}
                  accessibilityRole="button"
                  accessibilityLabel={LIVE_PLACE_ACTION_LABELS[mainAction]}
                >
                  <ActionSign action={mainAction} tint={brand.ink} size={20} />
                  <Text style={s.mainText}>{LIVE_PLACE_ACTION_LABELS[mainAction]}</Text>
                </Pressable>
                {otherActions.length > 0 ? (
                  <View style={s.actionRow}>
                    {otherActions.map((action) => (
                      <Pressable
                        key={action}
                        style={({ pressed }) => [s.actionBtn, pressed && mapLook.pressed]}
                        onPress={() => handleAction(action, object)}
                        accessibilityRole="button"
                        accessibilityLabel={LIVE_PLACE_ACTION_LABELS[action]}
                      >
                        <ActionSign action={action} tint={mapInk.words} size={17} />
                        <Text style={s.actionText}>{LIVE_PLACE_ACTION_LABELS[action]}</Text>
                      </Pressable>
                    ))}
                  </View>
                ) : null}
              </View>
            ) : null}

            {/* ── CROWD / TREND / VIBE ── */}
            {vm.crowd ? (
              <View style={s.stats}>
                {vm.crowd.crowdLabel ? <StatRow label="Crowd" value={vm.crowd.crowdLabel} /> : null}
                {vm.crowd.trendLabel ? <StatRow label="Trend" value={vm.crowd.trendLabel} /> : null}
                {vm.crowd.vibeLabel ? <StatRow label="Vibe" value={vm.crowd.vibeLabel} /> : null}
              </View>
            ) : null}

            {/* ── SOCIAL ── */}
            {vm.social ? (
              <View>
                <SectionLabel>Social</SectionLabel>
                {vm.social.friendsHereLabel ? (
                  <Text style={mapSheet.lead}>{vm.social.friendsHereLabel}</Text>
                ) : null}
                {vm.social.travelersInterestedLabel ? (
                  <Text style={mapSheet.lead}>{vm.social.travelersInterestedLabel}</Text>
                ) : null}
                {vm.social.suppressed ? (
                  <Text style={[mapSheet.text, s.privacyNote]}>Presence here is shown in aggregate only.</Text>
                ) : null}
              </View>
            ) : null}

            {/* ── ACCESS ── */}
            {vm.access ? (
              <View>
                <SectionLabel>Access</SectionLabel>
                <View style={s.chipRow}>
                  {[vm.access.queueLabel, vm.access.openUntilLabel, vm.access.priceLabel].map((label) => (label ? (
                    <View key={label} style={s.chip}>
                      <Text style={s.chipText}>{label}</Text>
                    </View>
                  ) : null))}
                </View>
              </View>
            ) : null}

            {/* ── WHY SHOWN ── */}
            {vm.whyShown.length > 0 ? (
              <View>
                <SectionLabel>Why shown</SectionLabel>
                {vm.whyShown.map((line) => (
                  <View key={line.code} style={s.whyLine}>
                    <View style={s.whyDot} />
                    <Text style={[mapSheet.lead, s.whyWords]}>{line.text}</Text>
                  </View>
                ))}
              </View>
            ) : null}
          </View>
        </ScrollView>
      </Animated.View>
    </View>
  );
}

/** In place of a picture: the kind of the thing, on a ticket. */
function PeekSign({ icon }: { icon: LucideIcon }) {
  return <View style={s.noPhoto}><MapSheetSign icon={icon} /></View>;
}

// ── Styles ────────────────────────────────────────────────────────────────────

/** The picture at Half and Full: high enough to lead, and the main button still shows at Half. */
const HERO = 176;
const PEEK_PHOTO = 72;
const AREA_ONLY = 'Approximate area';

const s = StyleSheet.create({
  root: { ...StyleSheet.absoluteFillObject, zIndex: 40 },
  scrim: { ...StyleSheet.absoluteFillObject, backgroundColor: mapChrome.scrimSoft },
  sheet: { // in a wide window a column in the middle, like the other sheets
    position: 'absolute',
    alignSelf: 'center',
    width: '100%', maxWidth: MAP_SHEET_WIDTH,
    bottom: 0,
    backgroundColor: mapChrome.surface,
    borderTopLeftRadius: corner.card,
    borderTopRightRadius: corner.card,
    borderTopWidth: 1,
    borderColor: mapChrome.hairlineStrong,
    overflow: 'hidden',
  },
  dragRegion: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 1, alignItems: 'center' }, // as high as its button
  corner: { position: 'absolute', top: 5, right: 8, zIndex: 2, flexDirection: 'row' },
  /** 44 to touch, 36 to look at. */
  cornerBtn: { width: avatar.s44, height: avatar.s44, alignItems: 'center', justifyContent: 'center' },
  cornerFace: { width: avatar.s36, height: avatar.s36, borderRadius: avatar.s36 / 2, backgroundColor: mapChrome.surfaceInset, alignItems: 'center', justifyContent: 'center' },
  scroll: { flex: 1 },
  scrollContent: { paddingBottom: 40 },

  peekRow: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingTop: 50, paddingHorizontal: MAP_SHEET_PAD },
  peekPhoto: { width: PEEK_PHOTO, height: PEEK_PHOTO, borderRadius: corner.tile - 4, overflow: 'hidden', backgroundColor: mapChrome.surfaceInset },
  peekWords: { flex: 1, gap: 2 },
  peekTitle: { fontSize: 21, lineHeight: 24, fontWeight: '800', letterSpacing: -0.7, color: mapInk.words },
  peekMeta: { fontSize: 14, lineHeight: 19, letterSpacing: -0.1, color: mapInk.quiet },
  noPhoto: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingTop: 10, backgroundColor: mapChrome.surfaceInset },

  hero: { width: '100%', height: HERO, backgroundColor: mapChrome.surfaceInset },
  heroBadge: {
    position: 'absolute',
    left: 14,
    bottom: 14,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: mapInk.words,
  },
  heroBadgeText: { fontSize: 14, lineHeight: 18, fontWeight: '700', letterSpacing: -0.2, color: brand.ink },

  body: { paddingHorizontal: MAP_SHEET_PAD, paddingTop: 14 },
  bodyAlone: { paddingTop: 50 }, // below the handle and the two buttons
  title: { ...voice.section, color: mapInk.words },
  meta: { ...mapSheet.text, marginTop: 3 },
  subtitle: { ...mapSheet.text, marginTop: 3 },
  areaOnly: { ...mapSheet.text, marginTop: 3, fontWeight: '700', color: mapInk.words },

  live: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 12 },
  liveWords: { flex: 1, gap: 3 },
  sectionLabel: { paddingTop: 24, paddingBottom: 6 },
  headlineRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  livePip: { width: dot.s10, height: dot.s10, borderRadius: dot.s10 / 2, backgroundColor: brand.orange },
  headline: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.5, color: mapInk.words, flex: 1 },
  freshnessRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  confidencePill: {
    paddingHorizontal: 9,
    paddingVertical: 2,
    borderRadius: radius.pill,
    backgroundColor: mapChrome.surfaceInset,
  },
  confidenceText: { ...mapSheet.small, fontWeight: '600', color: mapInk.words },

  whyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 40,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    backgroundColor: mapChrome.surfaceInset,
  },
  whyText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: mapInk.words },

  stats: { ...mapSheet.group, marginTop: 20, paddingHorizontal: 16, paddingVertical: 4 },
  statRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 16,
    minHeight: 44,
    paddingVertical: 6,
  },
  statLabel: { ...mapSheet.text },
  statValue: { ...mapSheet.strong, flexShrink: 1, textAlign: 'right' },

  privacyNote: { marginTop: 4 },

  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radius.pill,
    backgroundColor: mapChrome.surfaceInset,
  },
  chipText: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: mapInk.words },

  whyLine: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 3 },
  whyDot: { width: dot.s7, height: dot.s7, borderRadius: dot.s7 / 2, backgroundColor: brand.orange, marginTop: 8 },
  whyWords: { flex: 1 },

  actions: { gap: 10, marginTop: 14 },
  mainBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9,
    minHeight: 56, borderRadius: radius.pill, paddingHorizontal: 22, paddingVertical: 12, backgroundColor: brand.orange,
  },
  mainText: { ...voice.button, color: brand.ink },
  actionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  actionBtn: {
    flexDirection: 'row',
    gap: 7,
    minHeight: 44,
    paddingHorizontal: 16,
    borderRadius: radius.pill,
    backgroundColor: mapChrome.surfaceInset,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: mapInk.words },

  contribute: {
    ...mapSheet.group,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 14,
    minHeight: 60,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  contributeSign: { width: avatar.s36, height: avatar.s36, borderRadius: avatar.s36 / 2, backgroundColor: mapInk.words, alignItems: 'center', justifyContent: 'center' },
  contributeText: { ...mapSheet.lead, fontWeight: '600', flex: 1 },
});
