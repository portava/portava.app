/**
 * GeneratedHeaderPicker — self-contained AI header image picker for events.
 *
 * Renders the current header image (or a shimmer skeleton while generating),
 * a source badge (Upload / AI / Fallback), and a context-sensitive action row.
 *
 * State machine:
 *   not_requested → queued → generating → ready / failed / blocked
 *   replaced       → resets to not_requested
 *
 * The parent owns the cover (currentImageUri). A generated picture that is not
 * that cover is shown as a proposal, and says so, until it is accepted. The
 * server puts a picture on the item by itself only while there is no cover;
 * onCoverFound tells the parent about that one, onAccepted and onRemoved about
 * what the user did here, so that a save does not undo it.
 *
 * When entityId is null (event not yet created), the "Generate" button is
 * hidden; the component calls onRequestEntityId() to obtain one, then retries
 * the pending generation automatically.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, Pressable, StyleSheet, Image, Animated, ActivityIndicator,
} from 'react-native';
import {
  Sparkles, Check, Trash2, Upload, Palette, AlertCircle, ImagePlus, type LucideIcon,
} from 'lucide-react-native';
import { radius, space } from '../../theme/tokens.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { DANGER, choice, field, sheet } from '../ui/formKit.tsx';
import { useReducedMotionSetting } from '../../features/wall/hooks/useReducedMotionSetting.ts';
import { useVisualGeneration } from '../../hooks/useVisualGeneration.ts';
import type { VisualStyle, VisualEntityType, VisualPurpose, GeneratedVisual, GenerationStatus } from '../../hooks/useVisualGeneration.ts';
import { useVisualStatusChannel } from '../../hooks/useVisualStatusChannel.ts';
import { StylePickerSheet } from './StylePickerSheet.tsx';

// ── Shimmer skeleton ──────────────────────────────────────────────────────────

function GeneratingSkeleton() {
  const opacity = useRef(new Animated.Value(1)).current;
  const still = useReducedMotionSetting();

  useEffect(() => {
    if (still) { opacity.setValue(1); return; }
    const anim = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 1, duration: 800, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 0.55, duration: 800, useNativeDriver: true }),
      ]),
    );
    anim.start();
    return () => anim.stop();
  }, [opacity, still]);

  return (
    <Animated.View style={[s.skeleton, { opacity }]}>
      <Sparkles size={40} strokeWidth={2} color={brand.orange} />
      <Text style={s.emptyText}>Generating AI header…</Text>
    </Animated.View>
  );
}

// ── Source badge ──────────────────────────────────────────────────────────────

type BadgeSource = 'upload' | 'ai' | 'fallback';

const SOURCES: Record<BadgeSource, { label: string; icon: LucideIcon }> = {
  upload:   { label: 'Upload',   icon: Upload },
  ai:       { label: 'AI',       icon: Sparkles },
  fallback: { label: 'Fallback', icon: ImagePlus },
};

function SourceBadge({ source }: { source: BadgeSource }) {
  const { label, icon: Icon } = SOURCES[source];
  return (
    <View style={s.badge}>
      <Icon size={14} strokeWidth={2.4} color={brand.ink} />
      <Text style={s.badgeText}>{label}</Text>
    </View>
  );
}

// ── Props ─────────────────────────────────────────────────────────────────────

interface Props {
  entityType: VisualEntityType;
  /** Pass null in create-form flows before the entity is persisted. */
  entityId: string | null;
  purpose: VisualPurpose;
  /** The cover as the parent has it: an upload, or a generated picture that is the cover. */
  currentImageUri?: string | null;
  /** Triggers the parent's media picker for user uploads. */
  onUpload: () => void;
  /**
   * Called when the user clicks "Generate" but entityId is null.
   * Should create a draft entity and return its ID (or null on failure).
   * The picker will then fire the generation automatically.
   */
  onRequestEntityId?: () => Promise<string | null>;
  /**
   * Increment this number to externally trigger a regeneration (e.g. from
   * the "Your details changed — update header?" edit-mode banner).
   */
  regenerateTrigger?: number;
  /** The accepted picture is the item's cover now. Null: this device has no address for it. */
  onAccepted?: (url: string | null) => void;
  /** The server reports this generated picture as the item's cover. */
  onCoverFound?: (url: string) => void;
  /** This generated picture was removed, also from the item where it was the cover. */
  onRemoved?: (url: string) => void;
  style?: object;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function GeneratedHeaderPicker({
  entityType,
  entityId,
  purpose,
  currentImageUri,
  onUpload,
  onRequestEntityId,
  regenerateTrigger,
  onAccepted,
  onCoverFound,
  onRemoved,
  style: containerStyle,
}: Props) {
  const gen = useVisualGeneration(entityType, entityId, purpose);
  const genRef = useRef(gen);
  genRef.current = gen;

  const [stylePickerOpen, setStylePickerOpen] = useState(false);
  const [currentStyle, setCurrentStyle]       = useState<VisualStyle>('portava_editorial');
  /** Generated pictures seen here, so that one that became the cover is not labelled an upload. */
  const aiUris = useRef(new Set<string>());
  const onCoverFoundRef = useRef(onCoverFound);
  onCoverFoundRef.current = onCoverFound;

  // ── Realtime status channel — auto-resolves queued/generating → ready ──────
  // These local overrides take effect the moment the realtime payload arrives,
  // eliminating the need to wait for the next poll cycle.
  const [rtVisual, setRtVisual]   = useState<GeneratedVisual | null>(null);
  const [rtStatus, setRtStatus]   = useState<GenerationStatus | null>(null);

  useVisualStatusChannel({
    entityType,
    entityId,
    // Picker manages generation directly — no competing higher-priority source.
    currentSource: null,
    onReady: (payload) => {
      setRtStatus('ready');
      setRtVisual({
        id:       payload.id,
        imageUrl: payload.imageUrl,
        style:    payload.style,
        status:   'ready',
      });
    },
  });

  // Clear rt overrides whenever the entity changes (matches gen hook reset).
  useEffect(() => {
    setRtVisual(null);
    setRtStatus(null);
  }, [entityId]);

  // Clear rt overrides whenever the poll-driven status moves away from 'ready'
  // (e.g. the user taps Remove → not_requested, or Regenerate → queued).
  // This ensures Remove and subsequent generation cycles are never masked by
  // a stale realtime snapshot.
  useEffect(() => {
    if (gen.status !== 'ready') {
      setRtVisual(null);
      setRtStatus(null);
    }
  }, [gen.status]);

  /**
   * pendingStyle: set when the user clicked Generate but entityId was null.
   * Once entityId becomes non-null the effect below fires the deferred request.
   */
  const [pendingStyle, setPendingStyle] = useState<VisualStyle | null>(null);

  // Fire deferred generation once entityId arrives.
  useEffect(() => {
    if (entityId && pendingStyle !== null) {
      const style = pendingStyle;
      setPendingStyle(null);
      void genRef.current.requestGeneration(style);
    }
  }, [entityId, pendingStyle]);

  // External regenerate trigger — fired by the "details changed" banner in edit mode.
  // Initialise to the *current* prop value so the effect does NOT fire on mount —
  // it only fires when the parent increments the number post-mount.
  const lastTriggerRef = useRef<number | undefined>(regenerateTrigger);
  useEffect(() => {
    if (regenerateTrigger === undefined) return;
    if (lastTriggerRef.current === regenerateTrigger) return;
    lastTriggerRef.current = regenerateTrigger;
    if (entityId) {
      void genRef.current.regenerate(currentStyle);
    } else {
      // No entity yet — defer via the same pending-style mechanism.
      setPendingStyle(currentStyle);
      if (onRequestEntityId) void onRequestEntityId();
    }
  }, [regenerateTrigger, entityId, currentStyle, onRequestEntityId]);

  // ── Action handlers ─────────────────────────────────────────────────────────

  const handleGenerate = useCallback(async (style?: VisualStyle) => {
    const s = style ?? currentStyle;
    if (entityId) {
      void gen.requestGeneration(s);
      return;
    }
    // No entity yet — defer.
    setPendingStyle(s);
    if (onRequestEntityId) {
      void onRequestEntityId();
    }
  }, [entityId, currentStyle, gen, onRequestEntityId]);

  const handleRegenerate = useCallback(async (style?: VisualStyle) => {
    const s = style ?? currentStyle;
    if (entityId) {
      void gen.regenerate(s);
      return;
    }
    setPendingStyle(s);
    if (onRequestEntityId) {
      void onRequestEntityId();
    }
  }, [entityId, currentStyle, gen, onRequestEntityId]);

  const handleStyleSelect = useCallback((style: VisualStyle) => {
    setCurrentStyle(style);
    void handleRegenerate(style);
  }, [handleRegenerate]);

  // ── Derived state ───────────────────────────────────────────────────────────

  const { error, isLoading, generationEnabled } = gen;
  // rtStatus/rtVisual override the poll-driven values the moment a realtime
  // event arrives — eliminating the need to wait for the next poll cycle.
  const status         = rtStatus ?? gen.status;
  const generatedVisual = rtVisual ?? gen.generatedVisual;
  const hasUpload  = !!(currentImageUri);
  const isInFlight = status === 'queued' || status === 'generating' || isLoading || pendingStyle !== null;
  const isReady    = status === 'ready';
  const isFailed   = status === 'failed';
  const isBlocked  = status === 'blocked';
  // "Generate" label becomes "Regenerate" once the user has uploaded (or a
  // prior generation exists) so the button accurately reflects state.
  const hasHadPriorGeneration = generatedVisual !== null || hasUpload;

  // What image to display in the picker preview area:
  //   a ready picture that is not the cover, as a proposal > the cover > nothing
  const aiUri = (isReady ? generatedVisual?.imageUrl : null) ?? null;
  if (aiUri) aiUris.current.add(aiUri);
  const isProposal = aiUri !== null && aiUri !== currentImageUri;
  const displayUri = isProposal ? aiUri : currentImageUri ?? null;
  const badgeSource: BadgeSource | null =
    !displayUri ? null : aiUris.current.has(displayUri) ? 'ai' : 'upload';

  // Only the answer to a poll says whether the picture is the cover.
  const coverFound = aiUri !== null && gen.generatedVisual?.isCover === true && gen.generatedVisual.imageUrl === aiUri;
  useEffect(() => {
    if (coverFound && aiUri) onCoverFoundRef.current?.(aiUri);
  }, [coverFound, aiUri]);

  const handleAccept = async () => {
    if (await gen.accept()) onAccepted?.(aiUri);
  };
  const handleRemove = async () => {
    if (await gen.remove() && aiUri) onRemoved?.(aiUri);
  };

  // ── Render ──────────────────────────────────────────────────────────────────

  if (!generationEnabled) {
    // Feature is disabled — just show the upload button as the only action.
    return (
      <View style={[s.root, containerStyle]}>
        <Pressable
          style={({ pressed }) => [s.empty, pressed && choice.pressed]}
          onPress={onUpload}
          accessibilityRole="button"
          accessibilityLabel="Upload cover image"
        >
          <ImagePlus size={42} strokeWidth={2} color={brand.orange} />
          <Text style={s.emptyText}>Upload cover image</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={[s.root, containerStyle]}>

      {/* ── Preview area ── */}
      {isInFlight && !displayUri ? (
        <GeneratingSkeleton />
      ) : displayUri ? (
        <View style={s.previewWrap}>
          <Image source={{ uri: displayUri }} style={s.preview} resizeMode="cover" />
          {badgeSource && (
            <View style={s.badgeOverlay}>
              <SourceBadge source={badgeSource} />
            </View>
          )}
          {isInFlight && (
            <View style={s.regeneratingOverlay}>
              <ActivityIndicator color={brand.paper} size="small" />
              <Text style={s.regeneratingText}>Updating…</Text>
            </View>
          )}
        </View>
      ) : (
        <View style={s.empty}>
          <Sparkles size={40} strokeWidth={2} color={brand.orange} />
          <Text style={s.emptyText}>AI header image</Text>
          <Text style={s.emptySubtext}>Generate a header image for your event</Text>
        </View>
      )}

      {isProposal && (
        <Text style={s.proposalText}>
          Preview only. This is not the header yet. Tap Accept to use it.
        </Text>
      )}

      {/* ── Error / blocked messages — also for an Accept or Remove that failed ── */}
      {error && (
        <View style={s.errorRow} accessibilityLiveRegion="polite">
          <AlertCircle size={19} strokeWidth={2.3} color={DANGER} />
          <Text style={s.errorText} numberOfLines={3}>{error}</Text>
        </View>
      )}
      {isBlocked && (
        <View style={s.errorRow}>
          <AlertCircle size={19} strokeWidth={2.3} color={brand.ink} />
          <Text style={[s.errorText, { color: brand.ink }]}>
            Image generation was blocked by content policy.
          </Text>
        </View>
      )}

      {/* ── Action row ── */}
      <View style={choice.row}>
        {/* Upload — always present */}
        <Pressable
          style={({ pressed }) => [choice.chip, isInFlight && sheet.off, pressed && choice.pressed]}
          onPress={onUpload}
          disabled={isInFlight} accessibilityState={{ disabled: isInFlight }}
          accessibilityRole="button"
          accessibilityLabel="Upload image"
        >
          <Upload size={18} strokeWidth={2.3} color={brand.ink} />
          <Text style={choice.text}>Upload</Text>
        </Pressable>

        {/* Generate / Regenerate.
            Hidden only when the user has an active upload AND has never generated
            before (there's no AI image to compete with). Once any generation has
            occurred the button stays visible as "Regenerate" even with an upload.
            Renders exactly once — no duplicate branch. */}
        {(!hasUpload || hasHadPriorGeneration) &&
          (isReady || isFailed || isBlocked || status === 'not_requested') && (
          <Pressable
            style={({ pressed }) => [choice.chip, choice.on, isInFlight && sheet.off, pressed && choice.pressed]}
            onPress={() => {
              // First-time: Generate. Subsequent (or after upload): Regenerate.
              if (hasHadPriorGeneration) {
                void handleRegenerate();
              } else {
                void handleGenerate();
              }
            }}
            disabled={isInFlight} accessibilityState={{ disabled: isInFlight }}
            accessibilityRole="button"
            accessibilityLabel={hasHadPriorGeneration ? 'Regenerate AI header' : 'Generate AI header'}
          >
            <Sparkles size={18} strokeWidth={2.3} color={brand.orange} />
            <Text style={[choice.text, choice.textOn]}>
              {hasHadPriorGeneration ? 'Regenerate' : 'Generate'}
            </Text>
          </Pressable>
        )}

        {/* Change style — only when ready */}
        {isReady && (
          <Pressable
            style={({ pressed }) => [choice.chip, isInFlight && sheet.off, pressed && choice.pressed]}
            onPress={() => setStylePickerOpen(true)}
            disabled={isInFlight} accessibilityState={{ disabled: isInFlight }}
            accessibilityRole="button"
            accessibilityLabel="Change visual style"
          >
            <Palette size={18} strokeWidth={2.3} color={brand.ink} />
            <Text style={choice.text}>Style</Text>
          </Pressable>
        )}

        {/* Accept — only when ready */}
        {isReady && (
          <Pressable
            style={({ pressed }) => [choice.chip, s.accept, isInFlight && sheet.off, pressed && choice.pressed]}
            onPress={() => void handleAccept()}
            disabled={isInFlight} accessibilityState={{ disabled: isInFlight }}
            accessibilityRole="button"
            accessibilityLabel="Accept AI header"
          >
            <Check size={18} strokeWidth={2.6} color={brand.ink} />
            <Text style={choice.text}>Accept</Text>
          </Pressable>
        )}

        {/* Remove — only when ready */}
        {isReady && (
          <Pressable
            style={({ pressed }) => [choice.chip, isInFlight && sheet.off, pressed && choice.pressed]}
            onPress={() => void handleRemove()}
            disabled={isInFlight} accessibilityState={{ disabled: isInFlight }}
            accessibilityRole="button"
            accessibilityLabel="Remove AI header"
          >
            <Trash2 size={18} strokeWidth={2.3} color={brand.ink} />
            <Text style={choice.text}>Remove</Text>
          </Pressable>
        )}
      </View>

      {/* ── Style picker sheet ── */}
      <StylePickerSheet
        visible={stylePickerOpen}
        currentStyle={currentStyle}
        onSelect={handleStyleSelect}
        onClose={() => setStylePickerOpen(false)}
      />
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const PREVIEW_HEIGHT = 216;

const s = StyleSheet.create({
  root: { gap: space.md },

  // ── Skeleton ────────────────────────────────────────────────────────────────
  skeleton: { minHeight: PREVIEW_HEIGHT, borderRadius: corner.tile, backgroundColor: brand.soft, alignItems: 'center', justifyContent: 'center', gap: space.md, padding: space.xl },

  // ── Preview ─────────────────────────────────────────────────────────────────
  previewWrap: { height: PREVIEW_HEIGHT, borderRadius: corner.tile, overflow: 'hidden', position: 'relative', backgroundColor: brand.soft },
  preview: { width: '100%', height: PREVIEW_HEIGHT },
  badgeOverlay: { position: 'absolute', top: space.md, left: space.md },
  regeneratingOverlay: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(20,20,22,0.6)', alignItems: 'center', justifyContent: 'center', gap: space.sm },
  regeneratingText: { ...voice.card, color: brand.paper },
  proposalText: { ...field.hint, color: brand.ink, fontWeight: '600' },

  // ── Empty state ─────────────────────────────────────────────────────────────
  empty: { minHeight: 172, borderRadius: corner.tile, backgroundColor: brand.soft, alignItems: 'center', justifyContent: 'center', gap: space.sm, padding: space.xl },
  emptyText: { ...voice.card, color: brand.ink, textAlign: 'center' },
  emptySubtext: { ...field.hint, textAlign: 'center' },

  // ── Error ───────────────────────────────────────────────────────────────────
  errorRow: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  errorText: { ...field.error, flex: 1 },

  accept: { backgroundColor: brand.orange },

  // ── Badge ────────────────────────────────────────────────────────────────────
  badge: { flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: radius.pill, backgroundColor: brand.paper, paddingHorizontal: 11, paddingVertical: 6 },
  badgeText: { fontSize: 13, lineHeight: 17, fontWeight: '800', color: brand.ink },
});
