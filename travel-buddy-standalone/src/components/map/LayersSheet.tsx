/**
 * LayersSheet — Map spec §16 "Layers and Progressive Disclosure", and the
 * legend half of §2's ninth surface, "Layers / Legend".
 *
 * Two jobs, one sheet:
 *
 *  1. LAYERS — a tri-state control per layer: Auto / On / Off. "Auto" is the
 *     §16 behaviour ("explicit layers PLUS automatic relevance") — the layer
 *     follows its suggested default, and for People / Trip / Crowd Flow that
 *     default is *contextual*, resolved from zoom, mode, trip state and
 *     density. Each row shows the resolved outcome and the reason for it, so
 *     an automatic layer is never mysteriously absent. Choosing On or Off
 *     stores an explicit override that outranks the automatic resolution and
 *     survives every context change.
 *
 *     Safety has no control. §5 and §24 put safety above activity ranking, so
 *     `layerModel` makes it inexpressible in `LayerPreferences`; this sheet
 *     renders it as a locked row rather than a disabled switch, because a
 *     greyed-out switch still reads as "a thing you might be allowed to press".
 *
 *  2. LEGEND — §6's semantic visual language, drawn rather than described:
 *     soft fill, pulsing outline, dashed boundary, arrows, marker, star, gem,
 *     event icon, group icon, avatar, ring, checkpoint pin, shield, gold
 *     marker, blue dot. A user who cannot decode the map cannot trust it.
 *
 * Dark-mode-first (§4): near-black chrome, low-saturation surfaces, bright
 * semantic accents. All decisions live in `features/map/layers/layerModel.ts`;
 * this file only renders them and owns the AsyncStorage round-trip.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Modal } from '../ui/Modal.tsx';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { USER_POSITION_COLOR } from './UserPositionMarker.tsx';
import {
  CalendarDays,
  Heart,
  Lock,
  MapPin,
  MoveRight,
  RotateCcw,
  Shield,
  Sparkles,
  Star,
  User,
  Users,
  Bookmark, Building2, Flame, Footprints, Globe, Plane, TrainFront, Images, type LucideIcon,
} from 'lucide-react-native';
import { avatar, dot, icon, radius } from '../../theme/tokens.ts';
import { brand } from '../../theme/brand.ts';
import { mapChrome } from '../../theme/mapChrome.ts';
import { mapInk } from './mapLook.ts';
import { MAP_SHEET_PAD, MapSheetButton, MapSheetGrip, MapSheetHeader, MapSheetLabel, mapSheet } from './MapSheetParts.tsx';
import {
  DEFAULT_LAYER_CONTEXT,
  EMPTY_LAYER_PREFERENCES,
  LAYER_META,
  LAYER_PREFERENCES_STORAGE_KEY,
  LEGEND_MEANINGS,
  MAP_LAYER_IDS,
  clearLayerChoice,
  isAlwaysOnLayer,
  layerControlValue,
  parseLayerPreferences,
  resolveLayers,
  serializeLayerPreferences,
  setLayerChoice,
  type LayerContext,
  type LayerControlValue,
  type LayerPreferences,
  type LegendGlyph,
  type MapLayerId,
  type ToggleableLayerId,
} from '../../features/map/layers/layerModel.ts'; import { webState } from '../../lib/spokenOnWeb.ts';

// ── Colours of the map itself ─────────────────────────────────────────────────
//
// The chrome is mapChrome and MapSheetParts; these two belong to what is drawn on the map.
const pins = {
  // §6's blue dot, quoted from the component that draws it. These were two
  // independent literals and had already drifted ('#3B82F6' here vs '#2D7FF9'
  // on the map), so the legend swatch and the marker were different colours —
  // part of what census-map M43 is about. One source now.
  blueDot: USER_POSITION_COLOR,
  gold: '#D4A017',
} as const;

/** The sign of each layer, in its own colour: the one its pins carry (EntityMarkers.tsx). */
const LAYER_SIGN: Record<MapLayerId, LucideIcon> = {
  live_activity: Flame, people: Heart, events: CalendarDays, trip: Plane, buddies: Users, saved: Bookmark, crowd_flow: Footprints,
  hidden_gems: Sparkles, safety: Shield, transport: TrainFront, memories: Images, relevant_places: MapPin, world_intelligence: Globe, my_cities: Building2,
};

// ── Persistence (the sheet owns the I/O; the model owns the shape) ────────────

export async function loadLayerPreferences(): Promise<LayerPreferences> {
  try {
    return parseLayerPreferences(await AsyncStorage.getItem(LAYER_PREFERENCES_STORAGE_KEY));
  } catch {
    return EMPTY_LAYER_PREFERENCES;
  }
}

export async function saveLayerPreferences(prefs: LayerPreferences): Promise<void> {
  try {
    await AsyncStorage.setItem(LAYER_PREFERENCES_STORAGE_KEY, serializeLayerPreferences(prefs));
  } catch {
    // Non-fatal: preferences fall back to the §16 defaults on next mount.
  }
}

// ── §6 legend glyphs, drawn ───────────────────────────────────────────────────

function Glyph({ glyph, accent }: { glyph: LegendGlyph; accent: string }) {
  switch (glyph) {
    case 'soft_fill':
      return <View style={[g.box, { backgroundColor: accent + '3D', borderColor: accent + '55' }]} />;
    case 'pulsing_outline':
      return (
        <View style={[g.box, g.transparent, { borderColor: accent, borderWidth: 2 }]}>
          <View style={[g.pulseCore, { backgroundColor: accent }]} />
        </View>
      );
    case 'dashed_boundary':
      return (
        <View
          style={[g.box, g.transparent, { borderColor: accent, borderWidth: 2, borderStyle: 'dashed' }]}
        />
      );
    case 'arrows':
      return (
        <View style={g.row}>
          <MoveRight size={13} color={accent} />
          <MoveRight size={15} color={accent} />
        </View>
      );
    case 'marker':
      return <MapPin size={19} color={accent} />;
    case 'star':
      return <Star size={19} color={accent} fill={accent} />;
    case 'gem':
      return <Sparkles size={19} color={accent} />;
    case 'event_icon':
      return <CalendarDays size={19} color={accent} />;
    case 'group_icon':
      return <Users size={19} color={accent} />;
    case 'avatar':
      return (
        <View style={[g.avatar, { borderColor: accent }]}>
          <User size={11} color={accent} />
        </View>
      );
    case 'ring':
      return <View style={[g.ring, { borderColor: accent, backgroundColor: accent + '22' }]} />;
    case 'checkpoint_pin':
      return (
        <View style={g.checkpoint}>
          <MapPin size={19} color={accent} />
          <View style={[g.checkpointDot, { backgroundColor: accent }]} />
        </View>
      );
    case 'shield':
      return <Shield size={19} color={accent} />;
    case 'gold_marker':
      return <MapPin size={19} color={pins.gold} fill={pins.gold + '55'} />;
    case 'blue_dot':
      return (
        <View style={[g.ring, { borderColor: pins.blueDot + '55', backgroundColor: pins.blueDot + '22' }]}>
          <View style={[g.blueDot, { backgroundColor: pins.blueDot }]} />
        </View>
      );
    default:
      return <View style={g.box} />;
  }
}

/**
 * The legend, in §6's own order. Kept as a literal list rather than derived
 * from LAYER_META so every §6 row appears exactly once, including the ones that
 * belong to no single layer (star, avatar, ring, blue dot).
 */
const LEGEND_ROWS: { glyph: LegendGlyph; accent: string }[] = [
  { glyph: 'soft_fill', accent: LAYER_META.live_activity.accent },
  { glyph: 'pulsing_outline', accent: LAYER_META.live_activity.accent },
  { glyph: 'dashed_boundary', accent: LAYER_META.live_activity.accent },
  { glyph: 'arrows', accent: LAYER_META.crowd_flow.accent },
  { glyph: 'marker', accent: LAYER_META.relevant_places.accent },
  { glyph: 'star', accent: LAYER_META.relevant_places.accent },
  { glyph: 'gem', accent: LAYER_META.hidden_gems.accent },
  { glyph: 'event_icon', accent: LAYER_META.events.accent },
  { glyph: 'group_icon', accent: LAYER_META.people.accent },
  { glyph: 'avatar', accent: LAYER_META.people.accent },
  { glyph: 'ring', accent: LAYER_META.people.accent },
  { glyph: 'checkpoint_pin', accent: LAYER_META.trip.accent },
  { glyph: 'shield', accent: LAYER_META.safety.accent },
  { glyph: 'gold_marker', accent: LAYER_META.saved.accent },
  { glyph: 'blue_dot', accent: pins.blueDot },
];

// ── Tri-state control ─────────────────────────────────────────────────────────

const SEGMENTS: { value: LayerControlValue; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'on', label: 'On' },
  { value: 'off', label: 'Off' },
];

function TriStateControl({
  value,
  label,
  onSelect,
}: {
  value: LayerControlValue;
  label: string;
  onSelect: (next: LayerControlValue) => void;
}) {
  return (
    <View style={s.segments} accessibilityRole="radiogroup">
      {SEGMENTS.map((seg) => {
        const active = seg.value === value;
        return (
          <Pressable
            key={seg.value}
            onPress={() => onSelect(seg.value)}
            hitSlop={{ top: 3, bottom: 3 }}
            accessibilityRole="radio"
            accessibilityState={{ selected: active }} {...webState({ selected: active }, 'radio')}
            accessibilityLabel={`${label}: ${seg.label}`}
            style={[s.segment, active && s.segmentOn]}
          >
            <Text style={[s.segmentText, active && s.segmentTextOn]}>
              {seg.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

// ── Component ─────────────────────────────────────────────────────────────────

export interface LayersSheetProps {
  visible: boolean;
  onClose: () => void;
  /** Stored explicit choices. Absence of a key means "automatic". */
  preferences: LayerPreferences;
  /**
   * Called with the next preferences whenever the user changes a row. The
   * sheet also persists them itself, so the parent only needs to hold state.
   */
  onChangePreferences: (next: LayerPreferences) => void;
  /**
   * Current map context, so contextual layers can show what they resolve to
   * right now. Defaults to a neutral context when the caller has none yet.
   */
  context?: LayerContext;
}

export function LayersSheet({
  visible,
  onClose,
  preferences,
  onChangePreferences,
  context = DEFAULT_LAYER_CONTEXT,
}: LayersSheetProps) {
  const [local, setLocal] = useState<LayerPreferences>(preferences);

  useEffect(() => {
    setLocal(preferences);
  }, [preferences]);

  const resolved = useMemo(() => resolveLayers(local, context), [local, context]);

  const commit = useCallback(
    (next: LayerPreferences) => {
      setLocal(next);
      onChangePreferences(next);
      void saveLayerPreferences(next);
    },
    [onChangePreferences],
  );

  const select = useCallback(
    (layerId: ToggleableLayerId, next: LayerControlValue) => {
      commit(next === 'auto' ? clearLayerChoice(local, layerId) : setLayerChoice(local, layerId, next));
    },
    [commit, local],
  );

  const resetAll = useCallback(() => commit(EMPTY_LAYER_PREFERENCES), [commit]);

  const overrideCount = Object.keys(local).length;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <Pressable style={mapSheet.scrim} onPress={onClose} accessible={false} />

      <View style={s.foot} pointerEvents="box-none">
      <View style={[mapSheet.page, s.sheet]}>
        <MapSheetGrip />
        <MapSheetHeader title="Layers &amp; Legend" onClose={onClose} />

        <ScrollView
          style={s.scroll}
          contentContainerStyle={s.scrollContent}
          showsVerticalScrollIndicator={false}
        >
          <Text style={mapSheet.text}>
            Rumazi keeps the map readable by showing only what is relevant. Leave a layer on Auto and
            it follows context; choose On or Off and your choice sticks.
          </Text>

          {/* ── Layers ── */}
          <MapSheetLabel
            style={s.label}
            right={overrideCount > 0 ? <MapSheetButton small tone="quiet" icon={RotateCcw} label={`Reset ${overrideCount}`} onPress={resetAll} /> : null}
          >Layers</MapSheetLabel>

          <View style={mapSheet.group}>
            {MAP_LAYER_IDS.map((layerId: MapLayerId, i) => {
              const meta = LAYER_META[layerId];
              const state = resolved[layerId];
              const control = layerControlValue(local, layerId);
              const locked = isAlwaysOnLayer(layerId);
              const Sign = LAYER_SIGN[layerId];

              return (
                <View key={layerId} style={[s.layerRow, i > 0 && s.layerLine]}>
                  <View style={[s.sign, { borderColor: meta.accent }]}><Sign size={18} color={mapInk.words} strokeWidth={2.3} /></View>
                  <View style={s.layerText}>
                    <Text style={s.layerLabel}>{meta.label}</Text>
                    <Text style={s.layerDesc}>
                      {meta.description}
                    </Text>
                    <View style={s.statusRow}>
                      <View
                        style={[
                          s.statusDot,
                          { backgroundColor: state.visible ? meta.accent : 'transparent', borderColor: state.visible ? meta.accent : mapInk.quiet },
                        ]}
                      />
                      <Text style={s.statusText}>
                        {state.visible ? 'Showing' : 'Hidden'}: {state.reason}
                      </Text>
                    </View>
                    {locked ? (
                      <View style={s.lockPill}>
                        <Lock size={15} color={mapInk.words} strokeWidth={2.3} />
                        <Text style={s.lockText}>Always on</Text>
                      </View>
                    ) : (
                      <TriStateControl
                        value={control === 'locked' ? 'on' : control}
                        label={meta.label}
                        onSelect={(next) => select(layerId as ToggleableLayerId, next)}
                      />
                    )}
                  </View>
                </View>
              );
            })}
          </View>

          {/* ── Legend ── */}
          <MapSheetLabel style={s.label}>Legend</MapSheetLabel>
          <Text style={[mapSheet.text, s.legendIntro]}>
            Zones show aggregate state. They are deliberately soft-edged: they do not claim exact
            borders.
          </Text>

          <View style={[mapSheet.group, s.legendCard]}>
            {LEGEND_ROWS.map((row) => (
              <View key={row.glyph} style={s.legendRow}>
                <View style={s.legendGlyph}>
                  <Glyph glyph={row.glyph} accent={row.accent} />
                </View>
                <Text style={s.legendText}>{LEGEND_MEANINGS[row.glyph]}</Text>
              </View>
            ))}
          </View>

          <Text style={[mapSheet.text, s.footnote]}>
            A pin with a point below it stands at the place itself. A pin without one, or a plain ring, means an
            approximate area, never an exact position. Dashed edges mean a forecast, not something anyone has seen.
          </Text>
        </ScrollView>
      </View>
      </View>
    </Modal>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const g = StyleSheet.create({
  box: {
    width: 22,
    height: 16,
    borderRadius: 5,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  transparent: { backgroundColor: 'transparent' },
  pulseCore: { width: dot.s6, height: dot.s6, borderRadius: dot.s6 / 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 1 },
  avatar: {
    width: icon.s18,
    height: icon.s18,
    borderRadius: icon.s18 / 2,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ring: {
    width: icon.s20,
    height: icon.s20,
    borderRadius: icon.s20 / 2,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  blueDot: { width: dot.s7, height: dot.s7, borderRadius: dot.s7 / 2 },
  checkpoint: { alignItems: 'center', justifyContent: 'center' },
  checkpointDot: {
    position: 'absolute',
    bottom: -2,
    width: dot.s5,
    height: dot.s5,
    borderRadius: dot.s5 / 2,
  },
});

const s = StyleSheet.create({
  foot: { flex: 1, justifyContent: 'flex-end' },
  sheet: { maxHeight: '90%' },
  scroll: { flexGrow: 0 },
  scrollContent: { paddingHorizontal: MAP_SHEET_PAD, paddingBottom: 40 },
  label: { minHeight: 64, paddingTop: 18 },

  layerRow: { flexDirection: 'row', gap: 14, paddingHorizontal: 14, paddingVertical: 14 },
  layerLine: { borderTopWidth: 1, borderTopColor: mapChrome.hairlineFaint },
  sign: {
    width: avatar.s40, height: avatar.s40, borderRadius: avatar.s40 / 2, borderWidth: 2.5, backgroundColor: mapChrome.surfaceInset,
    alignItems: 'center', justifyContent: 'center', flexShrink: 0,
  },
  layerText: { flex: 1, minWidth: 0 },
  layerLabel: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: mapInk.words },
  layerDesc: { fontSize: 14, lineHeight: 19, letterSpacing: -0.1, color: mapInk.quiet, marginTop: 1 },

  segments: { flexDirection: 'row', alignSelf: 'stretch', maxWidth: 300, backgroundColor: mapChrome.surfaceInset, borderRadius: radius.pill, padding: 3, marginTop: 10 },
  segment: { flex: 1, minHeight: 38, paddingHorizontal: 6, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  segmentOn: { backgroundColor: mapInk.words },
  segmentText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.2, color: mapInk.words },
  segmentTextOn: { color: brand.ink },

  lockPill: { flexDirection: 'row', alignItems: 'center', gap: 7, alignSelf: 'flex-start', minHeight: 34, paddingHorizontal: 13, borderRadius: radius.pill, backgroundColor: mapChrome.surfaceInset, marginTop: 10 },
  lockText: { fontSize: 14, lineHeight: 19, fontWeight: '700', letterSpacing: -0.2, color: mapInk.words },

  statusRow: { flexDirection: 'row', gap: 7, marginTop: 6 },
  statusDot: { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2, borderWidth: 1.5, marginTop: 5 },
  statusText: { ...mapSheet.small, flex: 1, color: mapInk.words },

  legendIntro: { paddingBottom: 12 },
  legendCard: { paddingVertical: 6 },
  legendRow: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 44, paddingHorizontal: 14, paddingVertical: 7 },
  legendGlyph: { width: 30, alignItems: 'center', justifyContent: 'center' },
  legendText: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: mapInk.words, flex: 1 },

  footnote: { paddingTop: 14 },
});
