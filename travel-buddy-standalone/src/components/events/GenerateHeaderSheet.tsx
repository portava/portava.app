/**
 * GenerateHeaderSheet — slide-up sheet for AI-generated event/place header images.
 *
 * Flow for events (no config phase):
 *   1. Mount: trigger POST /api/visuals/generate immediately.
 *   2. Poll GET /api/visuals/:id every 3 s until status is terminal
 *      (ready | failed | blocked).
 *   3. Show the preview image.
 *   4. Host taps "Use this image" → POST /api/visuals/:id/accept → onAccepted(url).
 *   5. Host taps "Regenerate" → POST /api/visuals/:id/regenerate → poll again.
 *
 * Flow for places (with config phase):
 *   1. Mount: show optional style controls (style, time of day, render mode).
 *   2. Admin taps "Generate now" (with or without choosing preferences).
 *   3. Continue as above from step 1 of the events flow.
 *
 * Every opening of the sheet, for one viewer and one entity, is its own Scope.
 * Closing, unmounting, or a change of viewer or entity retires it, and a reply
 * that belongs to a retired scope is dropped: it cannot change the preview, stop
 * the current poll, start a generation, or call onAccepted / onDismiss.
 *
 * Mirrors the generate + review flow used for stamp artwork.
 */
import React, { useLayoutEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Modal } from '../ui/Modal.tsx';
import { CachedImage } from '../CachedImage.tsx';
import { RefreshCw, Sparkles, X, Check } from 'lucide-react-native';
import {
  generateVisual,
  getVisual,
  acceptVisual,
  regenerateVisual,
  type VisualApiResult,
  type VisualStatus,
} from '../../services/visuals.ts';
import { useSession } from '../../context/SessionContext.tsx';
import { color, radius, space, type as t } from '../../theme/tokens.ts'; import { errorCopy } from '../../lib/errorCopy.ts';

// ── Constants ─────────────────────────────────────────────────────────────────

const POLL_INTERVAL_MS = 3000;
/** Consecutive unanswered polls before the sheet stops and offers a retry. */
const MAX_POLL_FAILURES = 5;
const TERMINAL_STATUSES: VisualStatus[] = ['ready', 'failed', 'blocked', 'replaced'];

// ── Types ─────────────────────────────────────────────────────────────────────

interface Props {
  visible: boolean;
  /** Entity kind — determines the purpose sent to the API. */
  entityType: 'event' | 'place';
  /** ID of the event or place to generate a header for. */
  entityId: string;
  onDismiss: () => void;
  /** Called with the accepted hero image URL so the parent can update its state. */
  onAccepted: (imageUrl: string) => void;
}

type Phase =
  | 'config'       // Place-only: preference controls shown before generation starts
  | 'generating'   // Requesting + waiting for the worker
  | 'ready'        // Image available for review
  | 'accepting'    // POST /accept in-flight
  | 'error';       // Unrecoverable failure

interface Scope {
  viewerId: string | null;
  entityType: Props['entityType'];
  entityId: string;
  /** A generate, regenerate or accept is in flight, or the visual was applied. */
  busy: boolean;
  /** The visual being waited for. Replaced, never reused, by each new wait. */
  poll: { timer: ReturnType<typeof setTimeout> | null } | null;
  /** Abandons reads when the scope is retired. Writes are left to finish. */
  reads: AbortController;
}

interface Failure {
  title: string;
  message: string;
  /** Contact was lost while this job was running: retry waits for it again. */
  resumeId?: string;
}

type TimeOfDay = 'morning' | 'afternoon' | 'sunset' | 'evening' | 'night';
type RenderMode = 'realistic' | 'illustrated';

interface PlacePreferences {
  style?: string;
  timeOfDay?: TimeOfDay;
  renderMode?: RenderMode;
}

// ── Style presets ─────────────────────────────────────────────────────────────

const STYLE_PRESETS: { label: string; value: string }[] = [
  { label: 'Cinematic', value: 'cinematic' },
  { label: 'Watercolour', value: 'watercolor' },
  { label: 'Minimalist', value: 'minimalist' },
  { label: 'Vibrant', value: 'vibrant' },
];

const TIME_OPTIONS: { label: string; value: TimeOfDay }[] = [
  { label: 'Morning', value: 'morning' },
  { label: 'Afternoon', value: 'afternoon' },
  { label: 'Sunset', value: 'sunset' },
  { label: 'Evening', value: 'evening' },
  { label: 'Night', value: 'night' },
];

const RENDER_OPTIONS: { label: string; value: RenderMode }[] = [
  { label: 'Realistic', value: 'realistic' },
  { label: 'Illustrated', value: 'illustrated' },
];

// ── Sub-components ────────────────────────────────────────────────────────────

interface ChipGroupProps<T extends string> {
  label: string;
  options: { label: string; value: T }[];
  selected: T | undefined;
  onSelect: (v: T | undefined) => void;
}

function ChipGroup<T extends string>({ label, options, selected, onSelect }: ChipGroupProps<T>) {
  return (
    <View style={cs.group}>
      <Text style={cs.groupLabel}>{label}</Text>
      <View style={cs.chips}>
        {options.map(opt => {
          const active = selected === opt.value;
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: Boolean(active) }}
              key={opt.value}
              style={[cs.chip, active && cs.chipActive]}
              onPress={() => onSelect(active ? undefined : opt.value)}
            >
              <Text style={[cs.chipText, active && cs.chipTextActive]}>{opt.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

/** A service call that throws is an unconfirmed result, not a crash. */
async function settle<T>(call: () => Promise<VisualApiResult<T>>): Promise<VisualApiResult<T>> {
  try {
    return (await call()) ?? { ok: false, failure: 'unconfirmed' };
  } catch {
    return { ok: false, failure: 'unconfirmed' };
  }
}

// ── Component ─────────────────────────────────────────────────────────────────

export function GenerateHeaderSheet({ visible, entityType, entityId, onDismiss, onAccepted }: Props) {
  const { userId: viewerId, sessionRevision } = useSession();
  const [phase, setPhase]       = useState<Phase>('generating');
  const [visualId, setVisualId] = useState<string | null>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [failure, setFailure]   = useState<Failure | null>(null);
  const [regenerating, setRegenerating] = useState(false);

  // Place-specific preference state
  const [prefStyle, setPrefStyle]       = useState<string | undefined>(undefined);
  const [prefTime, setPrefTime]         = useState<TimeOfDay | undefined>(undefined);
  const [prefRender, setPrefRender]     = useState<RenderMode | undefined>(undefined);

  const scopeRef = useRef<Scope | null>(null);
  /** Who opened the sheet; undefined while it is closed. */
  const openedBy = useRef<{ viewerId: string | null; sessionRevision: number } | undefined>(undefined);

  const isCurrent = (scope: Scope) => scopeRef.current === scope;

  function fail(message: string, title = 'Generation failed', resumeId?: string) {
    setFailure({ title, message, resumeId });
    setPhase('error');
  }

  // ── Polling ──────────────────────────────────────────────────────────────────

  function stopPoll(scope: Scope) {
    if (scope.poll?.timer) clearTimeout(scope.poll.timer);
    scope.poll = null;
  }

  // Each poll is scheduled only after the previous one has answered, so two
  // reads for the same visual never overlap.
  function startPoll(scope: Scope, id: string) {
    stopPoll(scope);
    const poll: NonNullable<Scope['poll']> = { timer: null };
    scope.poll = poll;
    let failures = 0;

    const schedule = () => { poll.timer = setTimeout(() => { void tick(); }, POLL_INTERVAL_MS); };

    const tick = async () => {
      poll.timer = null;
      const res = await settle(() => getVisual(id, { viewerId: scope.viewerId, signal: scope.reads.signal }));
      if (!isCurrent(scope) || scope.poll !== poll) return;

      const v = res.ok ? res.data?.visual : undefined;
      const matches = v?.id === id && v.entity_type === scope.entityType && v.entity_id === scope.entityId;
      if (!v || !matches) {
        if (res.failure === 'refused' || res.failure === 'missing') {
          stopPoll(scope);
          fail(errorCopy(res.message, 'You no longer have access to this image.'), 'Image unavailable',
            // Refused: retry re-checks access. Missing: there is nothing left to wait for.
            res.failure === 'refused' ? id : undefined);
        } else if (++failures >= MAX_POLL_FAILURES) {
          stopPoll(scope);
          fail('Your image may still be on its way. Check your connection and try again.', 'Could not check progress', id);
        } else {
          schedule(); // transient error — keep polling
        }
        return;
      }
      failures = 0;
      if (!TERMINAL_STATUSES.includes(v.status)) { schedule(); return; } // still in-flight

      stopPoll(scope);

      if (v.status === 'ready' && v.source_image_url) {
        setImageUrl(v.source_image_url);
        setPhase('ready');
      } else if (v.status === 'blocked') {
        fail('The AI provider blocked this image (content policy). Try regenerating with different settings.');
      } else if (v.status === 'replaced') {
        fail('Generation was replaced by a newer request.');
      } else {
        fail('Image generation failed. Tap Regenerate to try again.');
      }
    };

    schedule();
  }

  // ── Trigger generation ────────────────────────────────────────────────────────

  function waitFor(scope: Scope, id: string) {
    setVisualId(id);
    setImageUrl(null);
    setFailure(null);
    setPhase('generating');
    startPoll(scope, id);
  }

  async function triggerGenerate(scope: Scope, prefs?: PlacePreferences) {
    if (!isCurrent(scope) || scope.busy) return;
    scope.busy = true;
    stopPoll(scope);
    setPhase('generating');
    setImageUrl(null);
    setFailure(null);
    setVisualId(null);

    const purpose = scope.entityType === 'place' ? 'place_header' : 'event_header';
    const preferences: Record<string, string> = {};
    if (prefs?.timeOfDay) preferences.timeOfDay = prefs.timeOfDay;
    if (prefs?.renderMode) preferences.renderMode = prefs.renderMode;

    const res = await settle(() => generateVisual({
      entityType: scope.entityType,
      entityId: scope.entityId,
      purpose,
      ...(prefs?.style ? { style: prefs.style } : {}),
      ...(Object.keys(preferences).length > 0 ? { preferences } : {}),
    }, { viewerId: scope.viewerId }));

    if (!isCurrent(scope)) return;
    scope.busy = false;

    if (!res.ok || !res.data?.id) {
      fail(errorCopy(res.message, 'Failed to start image generation.'));
      return;
    }

    // If the server returned a ready image immediately (cache hit), show it.
    if (res.data.status === 'ready' && res.data.imageUrl) {
      setVisualId(res.data.id);
      setImageUrl(res.data.imageUrl);
      setPhase('ready');
      return;
    }

    waitFor(scope, res.data.id);
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────────

  // A layout effect, so a retired scope's preview is never painted for the next one.
  useLayoutEffect(() => {
    if (!visible) { openedBy.current = undefined; return; }
    // A fresh sign-in can reuse the same user ID. Token refreshes retain this revision.
    const viewerChanged = openedBy.current !== undefined &&
      (openedBy.current.viewerId !== viewerId || openedBy.current.sessionRevision !== sessionRevision);
    openedBy.current = { viewerId, sessionRevision };

    const scope: Scope = {
      viewerId, entityType, entityId, busy: false, poll: null, reads: new AbortController(),
    };
    scopeRef.current = scope;
    setVisualId(null);
    setImageUrl(null);
    setFailure(null);
    setRegenerating(false);
    setPrefStyle(undefined);
    setPrefTime(undefined);
    setPrefRender(undefined);

    if (entityType === 'place') {
      // Show preference controls before generating
      setPhase('config');
    } else if (viewerChanged) {
      // This account did not open the sheet: never generate on its behalf.
      fail('Your sign-in changed while this was open.', 'Account changed');
    } else {
      void triggerGenerate(scope);
    }

    return () => {
      scopeRef.current = null;
      stopPoll(scope);
      scope.reads.abort();
    };
  }, [visible, viewerId, sessionRevision, entityType, entityId]); // eslint-disable-line react-hooks/exhaustive-deps -- one scope per opening, viewer and entity

  // ── Handlers ─────────────────────────────────────────────────────────────────

  const chosenPrefs = (): PlacePreferences => ({ style: prefStyle, timeOfDay: prefTime, renderMode: prefRender });

  function handleGenerateNow() {
    if (scopeRef.current) void triggerGenerate(scopeRef.current, chosenPrefs());
  }

  async function handleAccept() {
    const scope = scopeRef.current;
    if (!scope || scope.busy || !visualId || !imageUrl) return;
    scope.busy = true;
    setPhase('accepting');
    const res = await settle(() => acceptVisual(visualId, { viewerId: scope.viewerId }));
    if (!isCurrent(scope)) return;
    if (res.ok && res.data?.ok === true) {
      // Stays busy: an applied visual is never sent again by this opening.
      onAccepted(imageUrl);
      onDismiss();
    } else {
      scope.busy = false;
      setPhase('ready'); // revert so they can retry
      Alert.alert('Could not apply', errorCopy(res.message, 'We could not confirm that this image was applied. Please try again.'));
    }
  }

  async function handleRegenerate() {
    const scope = scopeRef.current;
    if (!scope || scope.busy) return;

    if (failure?.resumeId) {
      waitFor(scope, failure.resumeId);
      return;
    }

    if (visualId) {
      scope.busy = true;
      setRegenerating(true);
      const res = await settle(() => regenerateVisual(visualId, { viewerId: scope.viewerId }));
      if (!isCurrent(scope)) return;
      scope.busy = false;
      setRegenerating(false);
      if (res.ok && res.data?.id) {
        waitFor(scope, res.data.id);
        return;
      }
      if (res.failure === 'refused' || res.failure === 'rate_limited') {
        fail(errorCopy(res.message, 'This image cannot be regenerated.'));
        return;
      }
    }

    // Fallback: trigger a fresh generation with same preferences
    void triggerGenerate(scope, chosenPrefs());
  }

  // ── Render ────────────────────────────────────────────────────────────────────

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onDismiss}
      statusBarTranslucent
    >
      <View style={s.backdrop}>
        <View style={s.sheet}>
          {/* Handle */}
          <View style={s.handle} />

          {/* Header row */}
          <View style={s.head}>
            <View style={s.headLeft}>
              <Sparkles size={18} color={color.signal} />
              <Text style={s.headTitle}>Generate header image</Text>
            </View>
            <Pressable
              onPress={onDismiss}
              hitSlop={12}
              style={s.closeBtn}
              accessibilityRole="button"
              accessibilityLabel="Close header image generator"
            >
              <X size={20} color={color.mute} />
            </Pressable>
          </View>

          {/* Body */}
          <View style={s.body}>

            {/* Config state — place admins choose style before generating */}
            {phase === 'config' && (
              <ScrollView showsVerticalScrollIndicator={false} style={s.configScroll} contentContainerStyle={s.configContent}>
                <Text style={s.configIntro}>
                  Optionally fine-tune the style before generating. All controls are optional — tap{' '}
                  <Text style={s.configIntroEm}>Generate now</Text> to use defaults.
                </Text>

                <ChipGroup
                  label="Visual style"
                  options={STYLE_PRESETS}
                  selected={prefStyle}
                  onSelect={setPrefStyle}
                />

                <ChipGroup
                  label="Time of day"
                  options={TIME_OPTIONS}
                  selected={prefTime}
                  onSelect={setPrefTime}
                />

                <ChipGroup
                  label="Render mode"
                  options={RENDER_OPTIONS}
                  selected={prefRender}
                  onSelect={setPrefRender}
                />

                <Pressable accessibilityRole="button" style={s.generateBtn} onPress={handleGenerateNow}>
                  <Sparkles size={15} color={color.onInk} />
                  <Text style={s.generateBtnText}>Generate now</Text>
                </Pressable>
              </ScrollView>
            )}

            {/* Generating state */}
            {phase === 'generating' && (
              <View style={s.loadingContainer}>
                <ActivityIndicator size="large" color={color.signal} />
                <Text style={s.loadingTitle}>Creating your image…</Text>
                <Text style={s.loadingSubtitle}>
                  AI is generating a header image based on the{' '}
                  {entityType === 'place' ? 'place' : 'event'} details.{'\n'}
                  This usually takes 15–30 seconds.
                </Text>
              </View>
            )}

            {/* Ready state — preview */}
            {(phase === 'ready' || phase === 'accepting') && imageUrl && (
              <>
                <Text style={s.previewLabel}>Preview</Text>
                <CachedImage
                  source={{ uri: imageUrl }}
                  style={s.previewImage}
                  resizeMode="cover"
                />
                <Text style={s.previewNote}>
                  AI-generated from your {entityType === 'place' ? 'place' : 'event'} title, category, and location.
                </Text>

                <View style={s.actions}>
                  <Pressable accessibilityRole="button" accessibilityLabel={regenerating ? 'Requesting…' : 'Regenerate'} accessibilityState={{ busy: regenerating }}
                    style={[s.regenBtn, (phase === 'accepting' || regenerating) && s.btnDisabled]}
                    onPress={handleRegenerate}
                    disabled={phase === 'accepting' || regenerating}
                  >
                    {regenerating
                      ? <ActivityIndicator size="small" color={color.mute} />
                      : <RefreshCw size={15} color={color.mute} />
                    }
                    <Text style={s.regenBtnText}>
                      {regenerating ? 'Requesting…' : 'Regenerate'}
                    </Text>
                  </Pressable>

                  <Pressable accessibilityRole="button" accessibilityLabel={phase === 'accepting' ? 'Applying…' : 'Use this image'} accessibilityState={{ busy: phase === 'accepting' }}
                    style={[s.acceptBtn, (phase === 'accepting' || regenerating) && s.btnDisabled]}
                    onPress={handleAccept}
                    disabled={phase === 'accepting' || regenerating}
                  >
                    {phase === 'accepting'
                      ? <ActivityIndicator size="small" color={color.onInk} />
                      : <Check size={15} color={color.onInk} />
                    }
                    <Text style={s.acceptBtnText}>
                      {phase === 'accepting' ? 'Applying…' : 'Use this image'}
                    </Text>
                  </Pressable>
                </View>
              </>
            )}

            {/* Error state */}
            {phase === 'error' && (
              <View style={s.errorContainer}>
                <Text style={s.errorTitle}>{failure?.title ?? 'Generation failed'}</Text>
                <Text style={s.errorMsg}>{failure?.message ?? 'Something went wrong.'}</Text>
                <Pressable accessibilityRole="button" accessibilityLabel={regenerating ? 'Requesting…' : 'Try again'} accessibilityState={{ busy: regenerating }}
                  style={[s.regenBtn, s.regenBtnFull, regenerating && s.btnDisabled]}
                  onPress={handleRegenerate}
                  disabled={regenerating}
                >
                  {regenerating
                    ? <ActivityIndicator size="small" color={color.mute} />
                    : <RefreshCw size={15} color={color.mute} />
                  }
                  <Text style={s.regenBtnText}>
                    {regenerating ? 'Requesting…' : 'Try again'}
                  </Text>
                </Pressable>
              </View>
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  backdrop:        { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-end' },
  sheet:           { backgroundColor: color.paperRaised, borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingBottom: 36 },
  handle:          { width: 40, height: 4, borderRadius: 2, backgroundColor: color.haze, alignSelf: 'center', marginTop: 10, marginBottom: 4 },
  head:            { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: space.lg, paddingVertical: space.md, borderBottomWidth: 1, borderBottomColor: color.haze },
  headLeft:        { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  headTitle:       { ...t.title, color: color.ink, fontWeight: '700' },
  closeBtn:        { padding: 4 },
  body:            { padding: space.lg, gap: space.md },

  // Config phase
  configScroll:    { maxHeight: 420 },
  configContent:   { gap: space.lg, paddingBottom: space.sm },
  configIntro:     { ...t.body, color: color.mute, lineHeight: 20 },
  configIntroEm:   { color: color.ink, fontWeight: '600' },
  generateBtn:     { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm, backgroundColor: color.signal, borderRadius: radius.pill, paddingVertical: space.md, marginTop: space.sm },
  generateBtnText: { ...t.body, color: color.onInk, fontWeight: '700' },

  // Generating
  loadingContainer:{ alignItems: 'center', paddingVertical: space.xxl, gap: space.md },
  loadingTitle:    { ...t.title, color: color.ink, fontWeight: '700', marginTop: space.sm },
  loadingSubtitle: { ...t.body, color: color.mute, textAlign: 'center', lineHeight: 20 },

  // Preview
  previewLabel:    { ...t.small, color: color.mute, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5 },
  previewImage:    { width: '100%', height: 200, borderRadius: radius.md, backgroundColor: color.haze },
  previewNote:     { ...t.small, color: color.mute, textAlign: 'center' },

  // Actions
  actions:         { flexDirection: 'row', gap: space.sm, marginTop: space.sm },
  regenBtn:        { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.xs, backgroundColor: color.haze, borderRadius: radius.pill, paddingVertical: space.md, borderWidth: 1, borderColor: color.haze },
  regenBtnFull:    { flex: 0, alignSelf: 'stretch' },
  regenBtnText:    { ...t.body, color: color.mute, fontWeight: '600' },
  acceptBtn:       { flex: 2, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.xs, backgroundColor: color.signal, borderRadius: radius.pill, paddingVertical: space.md },
  acceptBtnText:   { ...t.body, color: color.onInk, fontWeight: '700' },
  btnDisabled:     { opacity: 0.6 },

  // Error
  errorContainer:  { alignItems: 'center', paddingVertical: space.xl, gap: space.md },
  errorTitle:      { ...t.title, color: color.ink, fontWeight: '700' },
  errorMsg:        { ...t.body, color: color.mute, textAlign: 'center', lineHeight: 20 },
});

// ── Chip group styles ──────────────────────────────────────────────────────────

const cs = StyleSheet.create({
  group:         { gap: space.sm },
  groupLabel:    { ...t.small, color: color.mute, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5 },
  chips:         { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip:          { paddingHorizontal: space.md, paddingVertical: space.xs + 2, borderRadius: radius.pill, borderWidth: 1.5, borderColor: color.haze, backgroundColor: color.paper },
  chipActive:    { borderColor: color.signal, backgroundColor: '#FFF1EE' },
  chipText:      { ...t.body, color: color.mute, fontWeight: '500' },
  chipTextActive:{ color: color.signal, fontWeight: '700' },
});
