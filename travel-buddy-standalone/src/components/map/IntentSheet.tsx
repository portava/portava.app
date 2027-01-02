/**
 * IntentSheet — the Intent Mode surface (Map spec §13, sheet mechanics §32).
 *
 * "Tell Portava what you want right now": the nine primary intents as a
 * tappable grid, the Energy (Low ↔ High) and Novelty (Familiar ↔ Adventurous)
 * controls, a VISIBLE countdown to expiry, and an explicit Clear.
 *
 * WHY THE COUNTDOWN IS ON SCREEN
 * ==============================
 * §13's constraint is that an intent is temporary context, not a preference
 * rewrite. That is enforced in the model (features/map/intent/intentModel.ts),
 * but it also has to be VISIBLE — from the user's side of the glass, an
 * invisible expiry is indistinguishable from a settings change. So the sheet
 * always shows "Clears in 1h 58m" next to a plain statement that the intent
 * does not touch saved preferences, and the countdown ticks while the sheet is
 * open rather than freezing at whatever it read on mount.
 *
 * WHAT THIS COMPONENT DOES NOT DO
 * ===============================
 * No API calls, no AsyncStorage, no store access. It is a controlled component:
 * it receives the current intent and emits `onChange` / `onClear`. Persisting
 * the intent — and, crucially, persisting it somewhere OTHER than the user's
 * preference record — is the map screen's job. All intent construction goes
 * through `createIntent` / `withScales` so the TTL policy has exactly one home.
 *
 * STYLING
 * =======
 * Map chrome, so dark-first per §4 ("near-black/navy interface chrome"),
 * matching the dark treatment AskCompassBar already uses for bottom-anchored
 * map surfaces — while keeping MapFilterSheet's sheet skeleton (transparent
 * Modal + backdrop Pressable + grab handle + token spacing/radii) so the two
 * sheets feel like one system.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  Pressable,
  ScrollView,
  StyleSheet,
} from 'react-native';
import { Modal } from '../ui/Modal.tsx';
import Slider from '@react-native-community/slider';
import {
  Timer, RotateCcw, Utensils, Footprints, Gift, Leaf, MapPin, Martini, Heart, Users, Zap, type LucideIcon,
} from 'lucide-react-native';
import { space } from '../../theme/tokens.ts';
import { brand, corner } from '../../theme/brand.ts';
import { mapChrome } from '../../theme/mapChrome.ts';
import { mapInk, mapLook } from './mapLook.ts';
import { MAP_SHEET_PAD, MapSheetButton, MapSheetGrip, MapSheetHeader, mapSheet } from './MapSheetParts.tsx';
import {
  MAP_INTENT_KINDS,
  MAP_INTENT_LABELS,
  MAP_INTENT_HINTS,
  INTENT_SCALE_MIN,
  INTENT_SCALE_MAX,
  INTENT_SCALE_DEFAULT,
  activeIntent,
  createIntent,
  energyLabel,
  formatRemaining,
  noveltyLabel,
  remainingMs,
  ttlMinutesFor,
  withScales,
  type MapIntentKind,
  type TemporaryIntent,
} from '../../features/map/intent/intentModel.ts';
import { webState } from '../../lib/spokenOnWeb.ts';

const INTENT_SIGN: Record<MapIntentKind, LucideIcon> = {
  bored: Zap, eat: Utensils, party: Martini, explore: Footprints, meet_people: Users, date_night: Heart, chill: Leaf, local: MapPin, surprise_me: Gift,
};

/** How often the "clears in …" countdown re-renders while the sheet is open. */
const TICK_MS = 30_000;

// ── Props ─────────────────────────────────────────────────────────────────────

export interface IntentSheetProps {
  visible: boolean;
  onClose: () => void;
  /** The current intent, or null when none is set. May be expired — the sheet
   *  routes it through `activeIntent` and treats an expired one as none. */
  intent: TemporaryIntent | null;
  /** Emitted whenever the user picks an intent or moves a slider. */
  onChange: (intent: TemporaryIntent) => void;
  /** Emitted by the explicit Clear action and by de-selecting the active tile. */
  onClear: () => void;
  /** Bottom safe-area inset, forwarded by the map screen. */
  bottomInset?: number;
  /**
   * Clock injection point. Defaults to the real clock; tests and Time Machine
   * (§15) can drive the sheet from a supplied instant.
   */
  now?: () => Date;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function IntentSheet({
  visible,
  onClose,
  intent,
  onChange,
  onClear,
  bottomInset = 0,
  now = () => new Date(),
}: IntentSheetProps) {
  // Re-render on a timer so the countdown is honest while the sheet is open.
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!visible) return;
    const id = setInterval(() => setTick((n) => n + 1), TICK_MS);
    return () => clearInterval(id);
  }, [visible]);

  const current = useMemo(
    () => activeIntent(intent, now()),
    // `tick` is a deliberate dependency: it is what re-evaluates expiry while
    // the sheet sits open, so an intent that dies on screen disappears on screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [intent, tick, visible],
  );

  /**
   * Slider draft. Seeded from the live intent so re-opening the sheet shows
   * what is actually in force; kept locally so the two sliders still work
   * before any intent has been picked (the values are then used as the initial
   * energy/novelty of whichever tile the user taps).
   */
  const [energy, setEnergy] = useState<number>(current?.energy ?? INTENT_SCALE_DEFAULT);
  const [novelty, setNovelty] = useState<number>(current?.novelty ?? INTENT_SCALE_DEFAULT);

  useEffect(() => {
    if (!visible) return;
    setEnergy(current?.energy ?? INTENT_SCALE_DEFAULT);
    setNovelty(current?.novelty ?? INTENT_SCALE_DEFAULT);
  }, [visible, current?.kind, current?.energy, current?.novelty]);

  const handlePickIntent = useCallback(
    (kind: MapIntentKind) => {
      // Tapping the tile that is already active de-selects it. This is the
      // second explicit-clear path §13 asks for, alongside the Clear button.
      if (current?.kind === kind) {
        onClear();
        return;
      }
      onChange(createIntent(kind, { energy, novelty }, now()));
    },
    [current?.kind, energy, novelty, onChange, onClear, now],
  );

  /**
   * Commit a slider. When an intent is live this REFINES it via `withScales`,
   * which deliberately does not restart the TTL — nudging a slider is not a new
   * intent, and letting it renew the clock would be a slow route back to the
   * permanence §13 forbids. With no intent live there is nothing to refine, so
   * the value is just held as the draft for the next tile tap.
   */
  const commitEnergy = useCallback(
    (value: number) => {
      setEnergy(value);
      if (current) onChange(withScales(current, { energy: value }));
    },
    [current, onChange],
  );

  const commitNovelty = useCallback(
    (value: number) => {
      setNovelty(value);
      if (current) onChange(withScales(current, { novelty: value }));
    },
    [current, onChange],
  );

  const countdown = current ? formatRemaining(remainingMs(current, now())) : null;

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
      <View style={[mapSheet.page, s.sheet, { paddingBottom: Math.max(bottomInset, space.xl) }]}>
        <MapSheetGrip />

        <MapSheetHeader
          title="What do you want right now?"
          subtitle="Intent is temporary. It shapes today's map and never changes your saved preferences."
          onClose={onClose}
        />

        <ScrollView
          style={s.scroll}
          contentContainerStyle={s.scrollContent}
          showsVerticalScrollIndicator={false}
        >
          {/* Nine primary intents */}
          <View style={s.grid} testID="intent-grid">
            {MAP_INTENT_KINDS.map((kind) => {
              const selected = current?.kind === kind, Sign = INTENT_SIGN[kind];
              return (
                <Pressable
                  key={kind}
                  testID={`intent-tile-${kind}`}
                  onPress={() => handlePickIntent(kind)}
                  style={({ pressed }) => [
                    s.tile,
                    selected && s.tileSelected,
                    pressed && mapLook.pressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityState={{ selected }} {...webState({ selected })}
                  accessibilityLabel={MAP_INTENT_LABELS[kind]}
                  accessibilityHint={
                    selected
                      ? 'Currently active. Tap to clear this intent.'
                      : `${MAP_INTENT_HINTS[kind]}. Clears after ${formatRemaining(
                          ttlMinutesFor(kind) * 60_000,
                        )}.`
                  }
                >
                  <Sign size={22} color={selected ? brand.ink : mapInk.words} strokeWidth={2.2} />
                  <Text style={[s.tileLabel, selected && s.tileLabelSelected]}>
                    {MAP_INTENT_LABELS[kind]}
                  </Text>
                  <Text style={[s.tileHint, selected && s.tileHintSelected]}>
                    {MAP_INTENT_HINTS[kind]}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {/* Energy — Low ↔ High */}
          <ScaleControl
            testID="intent-energy"
            title="Energy"
            minLabel="Low"
            maxLabel="High"
            valueLabel={energyLabel(energy)}
            value={energy}
            onValueChange={setEnergy}
            onSlidingComplete={commitEnergy}
          />

          {/* Novelty — Familiar ↔ Adventurous */}
          <ScaleControl
            testID="intent-novelty"
            title="Novelty"
            minLabel="Familiar"
            maxLabel="Adventurous"
            valueLabel={noveltyLabel(novelty)}
            value={novelty}
            onValueChange={setNovelty}
            onSlidingComplete={commitNovelty}
          />
        </ScrollView>

        {/* TTL affordance + explicit clear */}
        <View style={s.footer}>
          <View style={s.ttlRow}>
            <Timer size={19} color={current ? brand.orange : mapInk.quiet} strokeWidth={2.3} />
            <Text style={s.ttlText} testID="intent-ttl">
              {current ? `Clears in ${countdown}` : 'No intent set'}
            </Text>
          </View>

          <MapSheetButton
            testID="intent-clear"
            tone="quiet"
            small
            icon={RotateCcw}
            label="Clear"
            onPress={onClear}
            disabled={!current}
            accessibilityLabel="Clear intent"
            accessibilityState={{ disabled: !current }}
            accessibilityHint="Removes the temporary intent immediately."
          />
        </View>
      </View>
      </View>
    </Modal>
  );
}

// ── Sub-component: one labelled 0…1 slider ────────────────────────────────────

interface ScaleControlProps {
  testID: string;
  title: string;
  minLabel: string;
  maxLabel: string;
  valueLabel: string;
  value: number;
  onValueChange: (value: number) => void;
  onSlidingComplete: (value: number) => void;
}

function ScaleControl({
  testID,
  title,
  minLabel,
  maxLabel,
  valueLabel,
  value,
  onValueChange,
  onSlidingComplete,
}: ScaleControlProps) {
  return (
    <View style={s.control} testID={testID}>
      <View style={s.controlHead}>
        <Text style={s.controlTitle}>{title}</Text>
        <Text style={s.controlValue}>{valueLabel}</Text>
      </View>
      <Slider
        style={s.slider}
        minimumValue={INTENT_SCALE_MIN}
        maximumValue={INTENT_SCALE_MAX}
        step={0.05}
        value={value}
        // Continuous updates keep the band label live under the thumb; the
        // committed change is emitted once, on release, so a drag is one event.
        onValueChange={onValueChange}
        onSlidingComplete={onSlidingComplete}
        minimumTrackTintColor={brand.orange}
        maximumTrackTintColor="#4A535D"
        thumbTintColor={mapInk.words}
        accessibilityLabel={`${title}: ${valueLabel}`}
      />
      <View style={s.controlEnds}>
        <Text style={s.endLabel}>{minLabel}</Text>
        <Text style={s.endLabel}>{maxLabel}</Text>
      </View>
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  foot: { flex: 1, justifyContent: 'flex-end' },
  // §32: Half snap point — the map must stay visible behind the sheet.
  sheet: { maxHeight: '78%' },
  scroll: { flexGrow: 0 },
  scrollContent: { paddingHorizontal: MAP_SHEET_PAD, paddingBottom: 16 },
  // Intent grid — two per row on a phone, wrapping gracefully when wider.
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tile: {
    flexBasis: '40%',
    flexGrow: 1,
    minWidth: 130,
    minHeight: 104,
    padding: 14,
    borderRadius: corner.ticket,
    backgroundColor: mapChrome.surfaceRaised,
  },
  tileSelected: { backgroundColor: mapInk.words },
  tileLabel: { fontSize: 18, lineHeight: 22, fontWeight: '800', letterSpacing: -0.5, color: mapInk.words, marginTop: 10 },
  tileLabelSelected: { color: brand.ink },
  tileHint: { ...mapSheet.small, marginTop: 1 },
  tileHintSelected: { color: '#4C535B' },
  // Sliders
  control: { marginTop: 26 },
  controlHead: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 12 },
  controlTitle: { fontSize: 19, lineHeight: 24, fontWeight: '800', letterSpacing: -0.6, color: mapInk.words },
  controlValue: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: mapInk.accent, flexShrink: 1, textAlign: 'right' },
  slider: { width: '100%', height: 44 },
  controlEnds: { flexDirection: 'row', justifyContent: 'space-between', marginTop: -4 },
  endLabel: { ...mapSheet.small },
  // Footer
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: MAP_SHEET_PAD,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: mapChrome.hairlineStrong,
  },
  ttlRow: { flexDirection: 'row', alignItems: 'center', gap: 9, flex: 1, minWidth: 0 },
  ttlText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: mapInk.words, flexShrink: 1 },
});
