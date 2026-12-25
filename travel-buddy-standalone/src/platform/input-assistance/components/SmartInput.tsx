/**
 * SmartInput — the shared assisted TextInput primitive (spec §39, §27, §33, §46).
 *
 * A drop-in TextInput that consumes a registered field's POLICY (via fieldId)
 * and renders live suggestions through SuggestionOverlay. It is the single
 * primitive the app's ~25 assisted fields migrate onto in later phases; this
 * Phase-1 version is additive and wired to NO existing screen.
 *
 * What it wires for free:
 *   - policy resolution from the field registry (falls back to `context`);
 *   - the shared assistance hook (debounce/cancel/sequence guard/SWR, §33)
 *     with graceful degradation when the endpoint is unavailable (§38);
 *   - overlay visibility tied to focus + non-empty results;
 *   - keyboard navigation (Arrow/Enter/Escape) with an active-row highlight,
 *     and screen-reader announcement of field purpose, result count and the
 *     SELECTION RESULT (§46 — see `selectionAnnouncement` below);
 *   - §46 focus management: when the overlay closes while the user is still in
 *     the field, the accessibility cursor is pulled back to the input instead
 *     of being orphaned on a node that no longer exists. Opening the overlay
 *     deliberately does NOT steal focus — see `a11yFocus.ts` for why, and for
 *     what a green test of it does and does not prove;
 *   - §46 keyboard + dynamic-type fit: the overlay's height is capped to the
 *     band actually visible between the field and the software keyboard, and
 *     that cap grows with the OS text scale (`overlayFit.ts`);
 *   - suggestion selection: applies `replacementText` (never silently replaces
 *     more than the field text, §22) and reports the chosen suggestion up.
 *
 * `no_assistance` fields render a plain TextInput (no overlay) — the policy, not
 * the component, decides how much help a field gets (§2 "the field owns
 * behavior").
 */
import React, { forwardRef, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Dimensions,
  Keyboard,
  PixelRatio,
  View,
  Text,
  TextInput,
  StyleSheet,
  type LayoutChangeEvent,
  type TextInputProps,
  type NativeSyntheticEvent,
  type TextInputKeyPressEventData,
} from 'react-native';
import type { InputContext } from '../types/inputContext.ts';
import type { InputSuggestion, InputSessionContext } from '../types/inputSuggestion.ts';
import { useInputAssistance } from '../hooks/useInputAssistance.ts';
import { SuggestionOverlay } from './SuggestionOverlay.tsx';
import { moveAccessibilityFocusTo, shouldRestoreFieldFocus } from './a11yFocus.ts';
import { overlayFit, DEFAULT_OVERLAY_MAX_HEIGHT } from './overlayFit.ts';
import { SDK_CAPABILITIES, type ClientCapabilities } from '../contexts/clientCapabilities.ts';
import { offlineSurfaceAllowed } from '../contexts/policyFallback.ts';
import {
  emitInputEvent,
  emitSuggestionsRendered,
  emitValidationShown,
  emitSuggestionsDismissed,
  emitManualValueKept,
  emitRawSearchSubmitted,
  emitCorrectionAccepted,
  emitDisambiguationSelected,
  emitSelectionReversed,
  type TelemetryField,
} from '../services/inputTelemetry.ts';
import { recordSuggestionSelection } from '../services/selectionRecorder.ts';
import { recordLocalSelection } from '../services/localZeroState.ts'; import { bindLocally } from '../services/entityResolution.ts';
import { color, space, radius, type as t } from '../../../theme/tokens.ts'; import { tr } from '../../../i18n/index.ts'; import { rowTitle } from './suggestionBadges.ts';

export interface SmartInputProps extends Omit<TextInputProps, 'onChange'> {
  /** Registered field id (or a to-be-registered id used with `context`). */
  fieldId: string;
  /** Fallback context when the field is not pre-registered. */
  context?: InputContext;
  value: string;
  onChangeText: (text: string) => void;
  /** Bounded task/session context forwarded to the server (§16). */
  sessionContext?: InputSessionContext;
  /** Called when a suggestion is accepted. Return false to suppress the default
   *  replacementText application (the caller handled it, e.g. inserted a chip). */
  onSelectSuggestion?: (s: InputSuggestion) => void | boolean; /** §48: what THIS surface can render/dispatch; defaults to the shared overlay's. */ capabilities?: ClientCapabilities;
  /** Accessible label describing the field's PURPOSE (§46). */
  label?: string;
  /** Show suggestions? Defaults to true; false forces plain-input behavior. */
  assist?: boolean;
  /** Max overlay height. */
  overlayMaxHeight?: number;
  /** Empty/no-match content (§37 fallback actions). */
  emptyState?: React.ReactNode;
  /**
   * §27 zero-state panel heading. When the field is EMPTY the rows the gateway
   * returned are the pre-typing set (§14 recents / defaults), and they are
   * framed as such rather than rendered as if they had matched something.
   */
  zeroStateTitle?: string;
  /** §27 pre-typing hint shown when the zero-state set is empty. */
  zeroStateHint?: string;
  /** Optional leading renderer for entity rows (e.g. sanctioned avatar). */
  renderLeading?: (s: InputSuggestion) => React.ReactNode;
}

/**
 * §46 — the sentence a screen reader hears when a suggestion is ACCEPTED.
 *
 * §46 asks for four announcements: field purpose, suggestion count, the active
 * suggestion, "and selection result". The first three were wired; the fourth was
 * not, and its absence is not cosmetic. `handleSelect` emits telemetry, applies
 * the replacement text and closes the overlay — three state changes, none of
 * which a screen-reader user can perceive. What they get is the suggestion list
 * disappearing and silence, with no confirmation that anything was chosen or
 * that the field they are sitting in now holds different text.
 *
 * `applied` is load-bearing rather than decorative: a row that carries
 * `replacementText` rewrites the field under the cursor, and a row that does not
 * (an action, a validation, a caller that handled insertion itself and returned
 * false) leaves it exactly as typed. Announcing "field updated" in the second
 * case would be a false statement about the user's own text, which is worse than
 * saying nothing.
 *
 * Pure and exported so the sentence is testable without a screen reader.
 */
export function selectionAnnouncement(s: InputSuggestion, applied: boolean): string {
  const what = rowTitle({ ...s, label: s.label ?? '' }).trim() || tr('input.suggestion');
  return applied ? tr('input.selectedFieldUpdated', { what }) : tr('input.selected', { what });
}

export const SmartInput = forwardRef<TextInput, SmartInputProps>(function SmartInput(
  {
    fieldId,
    context,
    value,
    onChangeText,
    sessionContext,
    onSelectSuggestion, capabilities,
    label,
    assist = true,
    overlayMaxHeight,
    emptyState,
    zeroStateTitle,
    zeroStateHint,
    renderLeading,
    style,
    onFocus,
    onBlur,
    onKeyPress,
    ...textInputProps
  },
  ref,
) {
  const [focused, setFocused] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  // ── §46 focus management + keyboard fit ─────────────────────────────────────
  // The component needs its own handle on the TextInput (to pull the
  // accessibility cursor back to it, and to know where its bottom edge sits),
  // while still honouring a ref the caller forwarded. `attachInput` is the one
  // place both are set.
  const inputRef = useRef<TextInput | null>(null);
  const attachInput = useCallback(
    (node: TextInput | null) => {
      inputRef.current = node;
      if (typeof ref === 'function') ref(node);
      else if (ref) (ref as React.MutableRefObject<TextInput | null>).current = node;
    },
    [ref],
  );

  // Keyboard height (0 = down) and the field's bottom edge in window
  // coordinates. Both are measurements, not opinions: until one exists the fit
  // grants the full cap rather than guessing (see overlayFit.ts).
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const [fieldBottomY, setFieldBottomY] = useState<number | null>(null);

  // ── §44/§45 funnel state ────────────────────────────────────────────────────
  // `shownRef` is what is currently in front of the user; `acceptedRef` says
  // whether they took any of it. Together they are what separates the IGNORED
  // arm from the ACCEPTED one — §45 requires both, and only acceptance was ever
  // recorded. Refs, not state: an analytics fact must not cause a re-render.
  const shownRef = useRef<{ signature: string; count: number } | null>(null);
  const acceptedRef = useRef(false);
  // §57 G368 — the RESOLUTION a suggestion made: the text it put in the field,
  // the type of the row, and when. Set only when the row's replacementText was
  // actually applied by this component (a caller that handled insertion itself
  // owns its own value and is not tracked); cleared the first time the value
  // moves away from that text, which is the reversal.
  const resolvedRef = useRef<{ text: string; type: string; at: number; requestId: string | null } | null>(null);

  const { suggestions, loading, unavailable, policy, requestId } = useInputAssistance({
    fieldId,
    text: value,
    context,
    sessionContext,
    // §48 capability handshake (census G343). The shared overlay renders every
    // assistance type — `SuggestionList` dispatches `action` and
    // `ai_suggestion` to their own primitives and everything else to
    // `EntitySuggestionRow` — so this declaration narrows nothing today, and
    // says so rather than trimming the list to look like it is working. Its job
    // is to be WRONG the moment a row primitive is removed, which is the case
    // a handshake exists for.
    capabilities: capabilities ?? SDK_CAPABILITIES,
    enabled: assist && focused,
  });

  // `requestId` is part of the identity of what the user is looking at: every
  // event this field emits names the SERVE that produced the rows in front of
  // them (§44 action/result linkage, census G355). It is in the dependency list
  // deliberately — a new serve must produce a new TelemetryField, or an
  // impression and the selection that followed it would be attributed to
  // different requests.
  const telemetryField: TelemetryField | null = useMemo(
    () => (policy ? { fieldId, context: policy.context, policy: policy.telemetryPolicy, requestId } : null),
    [fieldId, policy, requestId],
  );

  const assistEnabled = assist && !!policy && policy.mode !== 'no_assistance';
  // §27 — nothing typed, so whatever is in front of the user is the zero-state
  // set. The distinction is the surface's whole point: a result list asserts
  // "these matched", and there is nothing to match yet.
  const zeroState = value.trim().length === 0;
  // NOT widened to "focused && zeroState": whether an empty focused field opens
  // a panel at all is the FIELD's call (§2 "the field owns behaviour"), and
  // making every assisted field in the app pop a panel on focus is a product
  // decision this component does not get to take on its own. The panel is the
  // surface the zero-char rows land in when the gateway returns them.
  const overlayVisible = assistEnabled && focused && (loading || suggestions.length > 0 || unavailable);
  const activeId = activeIndex >= 0 && activeIndex < suggestions.length ? suggestions[activeIndex].id : null;

  // ── §46 "no suggestion overlay trapped behind the software keyboard" ────────
  // Subscribed only while the overlay can appear, so an unassisted field costs
  // nothing. `keyboardDidShow`/`Hide` rather than `WillShow`: the end
  // coordinates are final by then, and a cap computed against a mid-animation
  // height would be wrong for the frame that matters.
  useEffect(() => {
    if (!assistEnabled) return;
    const show = Keyboard.addListener('keyboardDidShow', (e) => {
      setKeyboardHeight(e?.endCoordinates?.height ?? 0);
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => setKeyboardHeight(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, [assistEnabled]);

  // The field's bottom edge in WINDOW coordinates. `onLayout` gives parent-
  // relative numbers, which are useless against a window-relative keyboard, so
  // it is only the trigger; `measureInWindow` is the measurement. A platform
  // that cannot measure leaves `fieldBottomY` null and the fit grants the cap.
  const measureField = useCallback(() => {
    const node = inputRef.current as unknown as {
      measureInWindow?: (cb: (x: number, y: number, w: number, h: number) => void) => void;
    } | null;
    if (!node?.measureInWindow) return;
    try {
      node.measureInWindow((_x, y, _w, h) => {
        if (Number.isFinite(y) && Number.isFinite(h)) setFieldBottomY(y + h);
      });
    } catch {
      // A measurement that cannot be taken stays absent, never zero: y=0 would
      // read as "the field is at the top of the window" and grant a full card.
    }
  }, []);

  const handleInputLayout = useCallback(
    (e: LayoutChangeEvent) => {
      measureField();
      textInputProps.onLayout?.(e);
    },
    [measureField, textInputProps],
  );

  const fit = useMemo(
    () =>
      overlayFit({
        fieldBottomY,
        windowHeight: Dimensions.get('window').height,
        keyboardHeight,
        cap: overlayMaxHeight ?? DEFAULT_OVERLAY_MAX_HEIGHT,
        fontScale: PixelRatio.getFontScale(),
      }),
    [fieldBottomY, keyboardHeight, overlayMaxHeight],
  );

  // ── §44 `suggestion_rendered` / `validation_shown` ──────────────────────────
  // Both were declared and never emitted. This is the funnel's denominator: an
  // impression, keyed by the id-signature of the list, so a re-render of the
  // SAME rows does not inflate the count and a genuinely new list does.
  const renderSignature =
    overlayVisible && suggestions.length > 0 ? suggestions.map((x) => x.id).join('|') : '';
  useEffect(() => {
    if (!telemetryField) return;
    if (renderSignature === '') {
      // A list that WAS shown has gone away. If nothing in it was taken, that is
      // §45's IGNORED arm — the signal the learning loop has never had.
      const prev = shownRef.current;
      if (prev && !acceptedRef.current) {
        emitSuggestionsDismissed(telemetryField, prev.count, focused ? 'no_results' : 'blur');
      }
      shownRef.current = null;
      acceptedRef.current = false;
      return;
    }
    if (shownRef.current?.signature === renderSignature) return;
    shownRef.current = { signature: renderSignature, count: suggestions.length };
    acceptedRef.current = false;
    emitSuggestionsRendered(telemetryField, suggestions);
    const validations = suggestions.filter((x) => x.type === 'validation').length;
    if (validations > 0) emitValidationShown(telemetryField, validations);
    // `suggestions` is addressed through renderSignature, which is its identity
    // for this purpose; depending on the array itself would re-fire on every
    // re-render that produced an equal list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [renderSignature, telemetryField]);

  // ── §46 VoiceOver/TalkBack focus management (census G326) ───────────────────
  // The overlay is a transient surface. When it unmounts, a screen-reader
  // cursor that had walked into the list is on a node that is gone — iOS
  // VoiceOver answers by jumping to the top of the screen — so the cursor is
  // pulled back to the input the user is still sitting in. The decision is
  // `shouldRestoreFieldFocus`, kept pure in a11yFocus.ts so the POLICY can be
  // asserted separately from the bridge call it leads to.
  const overlayWasVisibleRef = useRef(false);
  useEffect(() => {
    const restore = shouldRestoreFieldFocus({
      overlayWasVisible: overlayWasVisibleRef.current,
      overlayIsVisible: overlayVisible,
      stillFocused: focused,
    });
    overlayWasVisibleRef.current = overlayVisible;
    if (restore) moveAccessibilityFocusTo(inputRef.current);
  }, [overlayVisible, focused]);

  // ── §57 wrong-selection reversal (census G368) ──────────────────────────────
  // A field resolved from a suggestion, then edited AWAY from the accepted text:
  // the user un-took the row. Emitted once per resolution — the ref is cleared
  // on the first departure, so typing on afterwards is one reversal, not many.
  // Arriving AT the accepted text (the parent applying onChangeText) is not a
  // departure, and neither is a re-render with the value unchanged.
  useEffect(() => {
    const r = resolvedRef.current;
    if (!r || value === r.text) return;
    resolvedRef.current = null;
    // Attributed to the serve that produced the SELECTION (§44 linkage, G355),
    // not to whatever serve the edit has since triggered.
    if (telemetryField) emitSelectionReversed({ ...telemetryField, requestId: r.requestId }, r.type, Date.now() - r.at);
  }, [value, telemetryField]);

  const handleSelect = useCallback(
    (picked: InputSuggestion) => { const s = bindLocally(picked, policy); // §11 G260 — see entityResolution.ts
      if (policy) {
        emitInputEvent(
          'suggestion_selected',
          fieldId,
          policy.context,
          { suggestionType: s.type, source: s.source },
          policy.telemetryPolicy,
          requestId,
        );
      }
      // §44 — the per-KIND acceptance events, each declared and never emitted.
      // They are not redundant with `suggestion_selected`: §57 asks for a
      // wrong-selection reversal rate and a duplicate-prevention count, and both
      // need to know WHICH kind of row resolved the field, not merely that one
      // did. `acceptedRef` closes the impression so the dismissal branch above
      // cannot also count this list as ignored.
      acceptedRef.current = true;
      if (telemetryField) {
        if (s.type === 'correction') emitCorrectionAccepted(telemetryField, s);
        if (s.type === 'disambiguation') emitDisambiguationSelected(telemetryField, s);
        if (s.action?.type === 'submit_search') {
          emitRawSearchSubmitted(telemetryField, (s.replacementText ?? value ?? '').length, true);
        }
      }
      const result = onSelectSuggestion?.(s);
      // Default: apply replacementText to the field (never touches text outside
      // the field, §22). A caller returning false has handled insertion itself.
      const applied = result !== false && s.replacementText != null;
      // Recorded BEFORE onChangeText so the value effect below sees the field
      // arrive at the accepted text and does not mistake it for a departure.
      resolvedRef.current = applied
        ? { text: s.replacementText as string, type: s.type, at: Date.now(), requestId: requestId ?? null }
        : null;
      if (applied) {
        onChangeText(s.replacementText as string);
      }
      // §46 — announce the SELECTION RESULT. The overlay is about to close; on a
      // screen reader that is the disappearance of the live region that had been
      // reading the list, and nothing replaces it. This is the replacement.
      // Wrapped because an announcement must never be able to break a selection:
      // `announceForAccessibility` is a native bridge call and a platform where
      // it is unavailable must cost the user nothing.
      try {
        AccessibilityInfo.announceForAccessibility(selectionAnnouncement(s, applied));
      } catch {
        // best-effort — assistive announcement failure is never a UX failure
      }
      // §35 Phase 8 — record this EXPLICIT accept as selection memory so the
      // gateway can personalize THIS user's future rank + zero-char recents. It
      // is a fire-and-forget, fail-soft SIDE-EFFECT: it runs only on an explicit
      // accept (never on view/hover/type), never awaits, never throws, and never
      // gates or changes the selection above. `value` is the query that led here.
      recordSuggestionSelection(s, { policy, query: value });
      // §34 "prefer local" — the DEVICE-side half of the same explicit accept.
      // `recordSuggestionSelection` above writes the server's selection memory
      // (`input_selection_history`), which is absent from production and, being
      // a round trip, cannot answer the next open of this field instantly. This
      // keeps the accepted row in the process-local ring buffer so the field's
      // zero-state is available with no network at all. Same trigger, same
      // explicit-accept-only rule (§35), and gated by the field's privacyClass
      // so a viewer-scoped row is never retained — see localZeroState.ts.
      recordLocalSelection(policy, s);
      setActiveIndex(-1);
    },
    [fieldId, policy, telemetryField, onSelectSuggestion, onChangeText, value, requestId],
  );

  const handleKeyPress = useCallback(
    (e: NativeSyntheticEvent<TextInputKeyPressEventData>) => {
      onKeyPress?.(e);
      if (!overlayVisible || suggestions.length === 0 || composing(e.nativeEvent)) return;
      const key = e.nativeEvent.key;
      if (key === 'ArrowDown') {
        setActiveIndex((i) => (i + 1) % suggestions.length);
      } else if (key === 'ArrowUp') {
        setActiveIndex((i) => (i <= 0 ? suggestions.length - 1 : i - 1));
      } else if (key === 'Enter') {
        if (activeIndex >= 0 && activeIndex < suggestions.length) {
          handleSelect(suggestions[activeIndex]);
        }
      } else if (key === 'Escape') {
        if (telemetryField && shownRef.current && !acceptedRef.current) {
          emitSuggestionsDismissed(telemetryField, shownRef.current.count, 'escape');
          shownRef.current = null;
        }
        setActiveIndex(-1);
        setFocused(false);
      }
    },
    [onKeyPress, overlayVisible, suggestions, activeIndex, handleSelect, telemetryField],
  );

  const a11yLabel = label ?? textInputProps.placeholder ?? fieldId;

  const mergedSessionAnnounce = useMemo(
    () => (overlayVisible ? tr('input.suggestionsAvailable', { count: suggestions.length }) : undefined),
    [overlayVisible, suggestions.length],
  );

  return (
    <View style={styles.wrap}>
      <TextInput
        ref={attachInput}
        value={value}
        onChangeText={onChangeText}
        style={[styles.input, style]}
        placeholderTextColor={color.faint}
        accessibilityLabel={a11yLabel}
        accessibilityHint={mergedSessionAnnounce}
        // Suggestions come from the platform layer; suppress the OS autocomplete
        // bar so the two don't fight for the space above the keyboard.
        autoCorrect={textInputProps.autoCorrect ?? false}
        autoCapitalize={textInputProps.autoCapitalize ?? 'none'}
        onFocus={(e) => {
          setFocused(true);
          // §46 — re-measure on focus, not only on layout: a field inside a
          // scroll view moves without ever re-laying-out, and a stale bottom
          // edge is what would hand the overlay a height for where the field
          // used to be.
          measureField();
          if (policy) emitInputEvent('input_opened', fieldId, policy.context, undefined, policy.telemetryPolicy, requestId);
          onFocus?.(e);
        }}
        onBlur={(e) => {
          // §44 `manual_value_kept` — the EDITED arm of §45's loop: the field
          // had assistance in front of it and the user kept their own text. It
          // carries a LENGTH, never the text, so it is emittable on a caption or
          // a private message whose policy forbids raw capture.
          if (telemetryField && shownRef.current && !acceptedRef.current && value.trim().length > 0) {
            emitManualValueKept(telemetryField, value.trim().length);
          }
          setFocused(false);
          setActiveIndex(-1);
          onBlur?.(e);
        }}
        onSubmitEditing={(e) => {
          // §44 `raw_search_submitted` — submitted as typed, resolving nothing.
          if (telemetryField && value.trim().length > 0 && !acceptedRef.current) {
            emitRawSearchSubmitted(telemetryField, value.trim().length, false);
          }
          textInputProps.onSubmitEditing?.(e);
        }}
        onKeyPress={handleKeyPress}
        {...textInputProps}
        // AFTER the spread on purpose: `onLayout` is not destructured out of
        // `textInputProps`, so a caller's handler would otherwise replace the
        // §46 measurement instead of running beside it. `handleInputLayout`
        // calls through to it.
        onLayout={handleInputLayout}
      />

      {overlayVisible ? (
        <View style={styles.overlayHost}>
          <SuggestionOverlay
            visible
            loading={loading}
            unavailable={unavailable}
            // §32 — the AUTHORITY's answer to "may this field be assisted with
            // no network at all", read from the resolved policy and re-derived
            // through the same predicate the hook's retention gate uses rather
            // than passed down from it. It selects the degraded SENTENCE only:
            // the rows are already gone by here, dropped by
            // `useInputAssistance.ts#mayRetain`, and nothing on this path can
            // bring one back.
            offlineSurface={offlineSurfaceAllowed(policy?.offlinePolicy)}
            suggestions={suggestions}
            onSelect={handleSelect}
            activeId={activeId}
            renderLeading={renderLeading}
            grouped={policy?.mode === 'search'}
            emptyState={emptyState}
            zeroState={zeroState}
            zeroStateTitle={zeroStateTitle}
            zeroStateHint={zeroStateHint}
            // §46 — the band that is actually visible between this field and
            // the software keyboard, grown for the OS text scale. NOT the
            // caller's cap: that is the ceiling this fit works down from
            // (`fit` is computed above with `cap: overlayMaxHeight ?? …`), so
            // the §27 zero-state panel this overlay now mounts is bounded by
            // the same visible band as the suggestion list.
            maxHeight={fit.maxHeight}
          />
        </View>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  wrap: {
    position: 'relative',
  },
  input: {
    ...t.body, lineHeight: undefined, minHeight: 44,
    color: color.ink,
    backgroundColor: color.paperRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.haze,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  overlayHost: {
    marginTop: space.xs,
  },
});

/**
 * While a Korean, Chinese or Japanese word is put together out of several keys, Enter, Escape and the arrows belong to the
 * keyboard's own list of words, and must not choose or close our suggestions. Only a browser says so, in the ways that
 * react-native-web looks for before it submits a field.
 */
function composing(event: object): boolean {
  const { isComposing, keyCode } = event as { isComposing?: boolean; keyCode?: number };
  return isComposing === true || keyCode === 229;
}
