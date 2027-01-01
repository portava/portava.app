/**
 * AskCompassBar — NL search bar anchored above the bottom safe area on the
 * full-screen map.  Calls fetchCompassRecommendations with the user's query,
 * maps returned CompassRecommendation[] to MapEntity[], and hands results up
 * via onResults so the map can filter its visible markers.
 *
 * Prompt chips appear when the input is empty (idle state).
 * Keyboard-aware via KeyboardSafeScrollView so the bar lifts above the keyboard
 * without resizing the map itself.
 */
import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  Pressable,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
  Platform, Keyboard,
  Animated,
} from 'react-native';
import { AlertTriangle, ArrowUp, Compass, X } from 'lucide-react-native';
import { KeyboardSafeScrollView } from '../ui/KeyboardSafeView.tsx';
import { space, radius, avatar, maxTextScale } from '../../theme/tokens.ts';
import { brand } from '../../theme/brand.ts';
import { mapChrome } from '../../theme/mapChrome.ts';
import { MAP_EDGE, mapInk, mapLook } from './mapLook.ts';
import {
  fetchCompassRecommendations,
  type CompassRecommendation,
} from '../../services/compass.ts';
import type { MapEntity } from '../../types/mapTypes.ts';
import { mapObjectToEntity } from '../../types/mapTypes.ts';
import { projectCompassResult } from '../../features/map/projection/clientProjection.ts';
import {
  cellFor,
  clearActiveDecision,
  currentDecisionId,
  emitMapEvent,
} from '../../features/map/telemetry/mapTelemetry.ts';
import { useOptionalMapStore } from '../../stores/mapStore.tsx';
import { intentToRankingContext } from '../../features/map/intent/intentModel.ts'; import { readCompassAnswer, type CompassAnswer } from '../../features/map/compass/compassAnswer.ts'; import { listPartialNotice } from '../../services/discoveryCoverageNotice.ts';

// ── Prompt chips ──────────────────────────────────────────────────────────────

/** Only what the map can answer: Buddies, friends and trips are not among the results (compassAnswer.ts). */
const PROMPT_CHIPS = [
  'Somewhere to eat',
  'Events this weekend',
  'Hidden gems nearby',
  'Bars tonight',
  'Sights to see',
];

/**
 * Map a CompassRecommendation to a MapEntity, THROUGH THE PROJECTION.
 *
 * This used to hand the raw `CompassRecommendation` straight through as
 * `entity.payload`, which gave the map cards a third payload shape to guess at —
 * and two of their reads (`buddy.categories.slice`, `trip.visibility.replace`)
 * threw outright on it. Compass results now go through `projectCompassResult`
 * like every other producer, so a card sees exactly one contract.
 *
 * Returns null for unsupported types and for results with no real coordinates.
 * We intentionally do NOT fall back to the user's current location: placing
 * un-geocoded results at the user's dot causes the camera "fly-to" in
 * map/index.tsx to target where the user already is, making the camera appear
 * not to move after a city search. The caller's geocodeAndFly moves the camera
 * to the queried location independently.
 */
function toMapEntity(rec: CompassRecommendation): MapEntity | null {
  const obj = projectCompassResult(rec);
  if (!obj) return null;
  return mapObjectToEntity(obj);
}

// ── Component ─────────────────────────────────────────────────────────────────

export interface AskCompassBarProps { /** Told when a question is sent; its answer can be a while. */ onAsk?: () => void;
  /** Called with the filtered MapEntity[] and the query string when a search completes. */
  onResults: (entities: MapEntity[], query: string, answer: CompassAnswer | null) => void;
  /** Called when the user dismisses an active filter. */
  onClear: () => void;
  /** Active city name — passed to the Compass API. */
  city: string; /** The map shows a place whose city is not known, and not the traveler: Compass then asks which city is meant. */ cityUnknown?: boolean;
  /** User's current latitude — used only for the coarse cell of `compass_requested`. */
  userLat?: number | null;
  /** User's current longitude — used only for the coarse cell of `compass_requested`. */
  userLng?: number | null;
  /** Bottom inset so the bar clears the safe area. */
  bottomInset?: number; /** Told when its text field comes into use, and when it no longer is. */ onAsking?: (asking: boolean) => void;
  /** Only the text field, without the suggestions above it. */
  compact?: boolean; /** Goes up by one each time "Ask Compass" is chosen elsewhere on the map: the field takes the cursor. */ askNow?: number;
}

export function AskCompassBar({ onAsk,
  onResults,
  onClear,
  city, cityUnknown = false,
  userLat,
  userLng,
  bottomInset = 0, onAsking, compact = false, askNow = 0,
}: AskCompassBarProps) {
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const inputRef = useRef<TextInput>(null); // Android's "back" closes the keyboard and leaves the field in use, so nobody would hear that the asking is over.
  useEffect(() => { if (Platform.OS !== 'android') return; const s = Keyboard.addListener('keyboardDidHide', () => inputRef.current?.blur()); return () => s.remove(); }, []); useEffect(() => { if (!askNow) return; const t = setTimeout(() => inputRef.current?.focus(), 350); return () => clearTimeout(t); }, [askNow]); // after the menu has faded out: a closing Modal takes the keyboard down with it
  // §35 telemetry context. Optional store: this bar renders inside the map
  // screen's MapStoreProvider, but the hook fails soft so a stray mount (or a
  // test) can never crash on a missing provider.
  const mapStore = useOptionalMapStore();

  /**
   * §35 `compass_requested` — the event that MINTS the decisionId every later
   * outcome (`compass_option_selected` → `recommendation_accepted` →
   * `route_started` → `contribution_submitted`) is joined on.
   *
   * Before minting a new one, an unresolved previous decision is closed out:
   * asking Compass a second question without acting on the first answer IS the
   * negative arm, and leaving the old id active would mis-attribute the NEXT
   * ask's outcomes to the PREVIOUS question. `clearActiveDecision()` exists for
   * exactly this.
   *
   * The query text is deliberately absent — §35 payloads carry an intent slug,
   * never free text, and a search string is a location by another route.
   */
  function emitCompassRequested(trigger: 'action_rail' | 'empty_state'): void {
    try {
      if (currentDecisionId() !== null) {
        emitMapEvent('recommendation_declined', {
          reason: 'unspecified',
          explicit: false,
        });
        clearActiveDecision();
      }
      const lat = typeof userLat === 'number' ? userLat : null;
      const lng = typeof userLng === 'number' ? userLng : null;
      const intentKind = mapStore?.intent?.kind;
      emitMapEvent('compass_requested', {
        trigger,
        mode: mapStore?.machine.mode ?? 'LIVE',
        contextCell: lat != null && lng != null ? cellFor(lat, lng) : null,
        ...(intentKind ? { intent: intentKind } : {}),
      });
    } catch {
      // Telemetry may never block, reorder or break the ask.
    }
  }

  async function submit(q: string, trigger: 'action_rail' | 'empty_state' = 'action_rail') {
    const trimmed = q.trim();
    if (!trimmed || loading) return;

    emitCompassRequested(trigger); onAsk?.();

    setLoading(true);
    setErrorMsg(null);
    inputRef.current?.blur();

    // §13 TemporaryIntent addend (Table 9). intentToRankingContext is the ONE
    // blessed projection of the store's intent into ranking input: it routes
    // through activeIntent, so an EXPIRED intent projects to nulls and is not
    // sent — a stale mood can never reach the ranker from here. When a live
    // intent exists, its kind + sliders + horizon ride along so the map's
    // Compass results are ranked for what the user wants right now, and the
    // server can mark which picks "Match current intent".
    const intentCtx = intentToRankingContext(mapStore?.intent ?? null);

    const res = await fetchCompassRecommendations({
      q: trimmed,
      city: city || undefined, cityUnknown,
      surface: 'map',
      limit: 20, // the most the server gives: it refuses a question that asks for more
      ...(intentCtx.kind
        ? {
            intent: intentCtx.kind,
            intentEnergy: intentCtx.energy ?? undefined,
            intentNovelty: intentCtx.novelty ?? undefined,
            intentExpiresAt: intentCtx.expiresAt ?? undefined,
          }
        : {}),
    });

    setLoading(false);

    if (!res.ok || !res.data) {
      setErrorMsg(res.error?.startsWith('http_') ? 'Compass can’t answer right now. Try again in a moment.' : "Couldn't reach Compass. Check your connection");
      // Leave existing markers unchanged (do NOT call onResults)
      return;
    }

    const recs = res.data.recommendations ?? [];
    const entities: MapEntity[] = recs
      .map((r) => toMapEntity(r))
      .filter((e): e is MapEntity => e !== null);

    // onResults([]) triggers carousel empty state — intentional for zero results.
    // Where the map goes then is for the parent to decide (map/index.tsx).
    if (res.data.unreadSources?.length) setErrorMsg(listPartialNotice('results', 'map'));
    onResults(entities, trimmed, readCompassAnswer(res.data.question));
  }

  function handleChipPress(chip: string) {
    setQuery(chip);
    // Chips only appear in the idle/empty state — record that as the trigger
    // rather than flattening every ask into 'action_rail'.
    submit(chip, 'empty_state');
  }

  function handleClearError() {
    setErrorMsg(null);
  }

  return (
    <KeyboardSafeScrollView hangsAtBottom>
      {/* The empty room below the bar lies over "Center map on my location" and the map's credit: a touch there is theirs. */}
      <View testID="ask-compass-frame" pointerEvents="box-none" style={[s.container, { paddingBottom: Math.max(bottomInset, space.md) }]}>
        {/* Error toast */}
        {errorMsg && !loading && (
          <View style={s.errorToast}>
            <AlertTriangle size={17} color={mapInk.accent} strokeWidth={2.3} />
            <Text style={s.errorText} numberOfLines={2}>{errorMsg}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Dismiss" onPress={handleClearError} hitSlop={{ top: 16, bottom: 15, left: 19, right: 12 }}>
              <X size={17} color={mapInk.words} strokeWidth={2.4} />
            </Pressable>
          </View>
        )}

        {/* Prompt chips — only shown when idle (no query typed) and there is room */}
        {!query && !loading && !compact && (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={s.chips}
            contentContainerStyle={s.chipRow}
            pointerEvents="box-none"
            keyboardShouldPersistTaps="handled"
          >
            {PROMPT_CHIPS.map((chip) => (
              <Pressable accessibilityRole="button" key={chip} style={({ pressed }) => [s.chip, pressed && mapLook.pressed]} hitSlop={{ top: 4, bottom: 4 }} onPress={() => handleChipPress(chip)}>
                <Text style={s.chipText} maxFontSizeMultiplier={maxTextScale.control}>{chip}</Text>
              </Pressable>
            ))}
          </ScrollView>
        )}

        {/* Input bar */}
        <View style={s.barRow}>
          {/* Compass icon */}
          <View style={[s.iconWrap, query.length > 0 && s.iconWrapQuiet]}>
            {loading ? (
              <ActivityIndicator size="small" color={query.length > 0 ? mapInk.words : brand.ink} />
            ) : (
              <Compass size={22} color={query.length > 0 ? mapInk.words : brand.ink} strokeWidth={2.3} />
            )}
          </View>

          <TextInput
            ref={inputRef}
            style={s.input}
            value={query}
            onChangeText={setQuery}
            placeholder="Ask Compass…" accessibilityLabel="Your question for Compass"
            placeholderTextColor={mapInk.quiet}
            onSubmitEditing={() => submit(query)} onFocus={() => onAsking?.(true)} onBlur={() => onAsking?.(false)}
            returnKeyType="search"
            maxLength={400}
            multiline={false}
            editable={!loading}
            selectionColor={mapInk.accent}
          />

          {/* Send / clear */}
          {query.length > 0 ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Send"
              style={({ pressed }) => [s.sendBtn, loading && mapLook.off, pressed && mapLook.pressed]}
              onPress={() => submit(query)}
              disabled={loading}
              hitSlop={8}
            >
              <ArrowUp size={22} color={brand.ink} strokeWidth={2.6} />
            </Pressable>
          ) : null}
        </View>
      </View>
    </KeyboardSafeScrollView>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  container: {
    paddingHorizontal: MAP_EDGE,
    gap: space.sm,
  },
  // Error toast
  errorToast: { ...mapLook.notice, minHeight: 44 },
  errorText: { ...mapLook.noticeText, flex: 1, fontSize: 14, lineHeight: 18 },
  // Chips row, from edge to edge
  chips: { marginHorizontal: -MAP_EDGE, flexGrow: 0 },
  chipRow: {
    gap: space.sm,
    paddingHorizontal: MAP_EDGE,
  },
  chip: {
    minHeight: avatar.s36,
    justifyContent: 'center',
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    backgroundColor: mapChrome.surface, // opaque: the names on the map must not show through
    borderWidth: 1,
    borderColor: mapChrome.hairlineStrong,
  },
  chipText: { fontSize: 14, lineHeight: 18, fontWeight: '700', letterSpacing: -0.25, color: mapInk.words },
  // The field where the city is asked: the one main thing at the foot of the map
  barRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 56,
    backgroundColor: mapChrome.surface,
    borderWidth: 1,
    borderColor: mapChrome.hairlineStrong,
    borderRadius: radius.pill,
    paddingHorizontal: 6,
    paddingVertical: 5,
    gap: 11,
    ...mapChrome.float,
  },
  iconWrap: {
    width: avatar.s44, height: avatar.s44,
    borderRadius: avatar.s44 / 2,
    backgroundColor: brand.orange,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Once a question is typed, the button that sends it is the orange one.
  iconWrapQuiet: { backgroundColor: mapChrome.surfaceInset },
  input: {
    flex: 1,
    minHeight: 26,
    color: mapInk.words,
    fontSize: 17,
    fontWeight: '600',
    letterSpacing: -0.35,
    paddingVertical: 0,
  },
  sendBtn: {
    width: avatar.s44, height: avatar.s44,
    borderRadius: avatar.s44 / 2,
    backgroundColor: brand.orange,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
