/**
 * MediaAttachmentTray — horizontal scroll strip of picked media items.
 *
 * Each card shows:
 *   - Thumbnail (image) or video-icon overlay
 *   - Remove × button
 *   - Move buttons for every gallery, plus long-press drag when motion is enabled
 *   - Cover ★ badge (when policy.supportsCover)
 *   - Alt-text input (when policy.supportsAltText)
 *   - Per-item upload progress bar
 *   - Retry button on error
 *
 * The component is stateless — all state lives in useMediaComposer.
 */
import React, { useEffect, useRef, useState } from 'react';
import {
  View, Text, ScrollView, Image, Pressable, TextInput,
  ActivityIndicator, StyleSheet, AccessibilityInfo,
} from 'react-native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withSpring,
  runOnJS,
  type SharedValue,
} from 'react-native-reanimated';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { X, Star, RefreshCw, Video as VideoIcon, GripVertical, ArrowLeft, ArrowRight } from 'lucide-react-native';
import { color, space, avatar, radius } from '../../theme/tokens.ts';
import { brand } from '../../theme/brand.ts';
import { DANGER, choice, field } from './formKit.tsx';
import type { UseMediaComposerReturn, MediaItem } from '../../hooks/useMediaComposer.ts'; import { CachedImage } from '../CachedImage.tsx'; import { isPrivateMediaRefOf } from '../../services/playbackUri.ts';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface MediaAttachmentTrayProps {
  composer: Pick<
    UseMediaComposerReturn,
    | 'policy'
    | 'items'
    | 'removeItem'
    | 'reorderItems'
    | 'setCover'
    | 'setAltText'
    | 'retryUpload'
    | 'cancelUpload'
  >;
  /** Whether reorder handles are shown (defaults to true when supportsGallery). */
  showReorder?: boolean;
  testID?: string;
}

// ---------------------------------------------------------------------------
// Constants (declared early — referenced by DraggableMediaCard and styles)
// ---------------------------------------------------------------------------

const THUMB_SIZE = 128;
/** Width of one card slot (thumbnail + gap) used to compute drag target index. */
const CARD_STEP = THUMB_SIZE + space.sm;

// ---------------------------------------------------------------------------
// Reduce-motion hook
// ---------------------------------------------------------------------------

function useIsReduceMotionEnabled(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled().then((v) => {
      if (alive) setEnabled(v);
    });
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', (v) => {
      if (alive) setEnabled(v);
    });
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);
  return enabled;
}

// ---------------------------------------------------------------------------
// Card content (shared between tap-based and drag-based rendering)
// ---------------------------------------------------------------------------

function MediaCardContent({
  item,
  showCover,
  showAltText,
  onRemove,
  onCoverPress,
  onAltTextChange,
  onRetry,
  onCancel,
  dragActive,
}: {
  item: MediaItem;
  showCover: boolean;
  showAltText: boolean;
  onRemove: () => void;
  onCoverPress: () => void;
  onAltTextChange: (text: string) => void;
  onRetry: () => void;
  onCancel: () => void;
  dragActive: boolean;
}) {
  const isUploading = item.uploadState === 'uploading';
  const isError = item.uploadState === 'error';
  const isFormatError = isError && item.uploadErrorKind === 'format_unsupported';

  return (
    <>
      {/* Thumbnail */}
      <View style={s.thumbWrap}>
        {isPrivateMediaRefOf(item.uri) ? <CachedImage source={{ uri: item.uri }} style={s.thumb} fallbackLabel="" /> : <Image source={{ uri: item.uri }} style={s.thumb} resizeMode="cover" />}{/* a photo that was saved before has to be signed first */}

        {/* Video indicator */}
        {item.type === 'video' && (
          <View style={s.videoOverlay}>
            <VideoIcon size={18} strokeWidth={2.3} color={brand.paper} />
          </View>
        )}

        {/* Upload progress overlay */}
        {isUploading && (
          <View style={s.uploadOverlay} testID={`upload-overlay-${item.id}`}>
            <ActivityIndicator size="small" color={brand.paper} testID={`upload-spinner-${item.id}`} />
            <View style={s.progressBar}>
              <View style={[s.progressFill, { width: `${Math.round(item.uploadProgress * 100)}%` }]} testID={`progress-fill-${item.id}`} />
            </View>
            <Pressable accessibilityRole="button"
              style={s.cancelBtn}
              onPress={onCancel}
              hitSlop={12}
              testID={`cancel-media-${item.id}`}
              accessibilityLabel="Cancel upload"
            >
              <X size={17} strokeWidth={2.6} color={brand.ink} />
            </Pressable>
          </View>
        )}

        {/* Error overlay */}
        {isError && (
          <View style={s.errorOverlay}>
            {isFormatError ? (
              /* Format errors can't be retried — the file will always fail.
                 Guide the user to remove and pick a different file. */
              <Pressable accessibilityRole="button"
                style={s.retryBtn}
                onPress={onRemove}
                hitSlop={8}
                accessibilityLabel="Remove unsupported file"
              >
                <X size={16} strokeWidth={2.6} color={brand.ink} />
                <Text style={s.retryText}>Remove</Text>
              </Pressable>
            ) : (
              <Pressable accessibilityRole="button" style={s.retryBtn} onPress={onRetry} hitSlop={8} testID={`retry-media-${item.id}`}>
                <RefreshCw size={16} strokeWidth={2.4} color={brand.ink} />
                <Text style={s.retryText}>Retry</Text>
              </Pressable>
            )}
          </View>
        )}

        {/* Remove button */}
        <Pressable accessibilityRole="button" accessibilityLabel="Remove attachment" style={s.removeBtn} onPress={onRemove} hitSlop={12} testID={`remove-media-${item.id}`}>
          <X size={17} strokeWidth={2.6} color={brand.paper} />
        </Pressable>

        {/* Cover star (images only; visible when policy supports covers) */}
        {showCover && (
          <Pressable accessibilityRole="button" accessibilityState={{ selected: !!item.isCover }}
            style={[s.coverBtn, item.isCover && s.coverBtnActive]}
            onPress={onCoverPress}
            hitSlop={12}
            testID={`cover-media-${item.id}`}
            accessibilityLabel={item.isCover ? 'Cover photo' : 'Set as cover'}
          >
            <Star
              size={17} strokeWidth={2.3}
              color={item.isCover ? brand.ink : brand.paper}
              fill={item.isCover ? brand.ink : 'none'}
            />
          </Pressable>
        )}

        {/* Drag active: grip icon overlay */}
        {dragActive && (
          <View style={s.gripOverlay} pointerEvents="none">
            <GripVertical size={34} strokeWidth={2.3} color={brand.paper} />
          </View>
        )}
      </View>

      {/* Alt-text field */}
      {showAltText && (
        <TextInput
          style={s.altTextInput}
          placeholder="Alt text…" accessibilityLabel="Alt text"
          placeholderTextColor={brand.secondary}
          value={item.altText}
          onChangeText={onAltTextChange}
          maxLength={200}
          testID={`alt-text-${item.id}`}
        />
      )}

      {/* Error message */}
      {isError && item.uploadError && (
        <Text style={s.errorText} numberOfLines={3}>{item.uploadError}</Text>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Tap-based reorder card (reduce-motion fallback)
// ---------------------------------------------------------------------------

function MoveControls({ id, index, total, earlier, later, dragging = false }: {
  id: string; index: number; total: number; earlier: () => void; later: () => void; dragging?: boolean;
}) {
  if (total < 2) return null;
  const value = { text: `Attachment ${index + 1} of ${total}` };
  return (
    <View style={s.reorderRow}>
      {(['earlier', 'later'] as const).map(direction => {
        const before = direction === 'earlier';
        const disabled = dragging || (before ? index === 0 : index === total - 1);
        const Icon = before ? ArrowLeft : ArrowRight;
        return (
          <Pressable key={direction} testID={`move-${direction}-${id}`}
            accessibilityRole="button" accessibilityLabel={before ? 'Move earlier' : 'Move later'}
            accessibilityValue={value} accessibilityState={{ disabled }} disabled={disabled}
            onPress={before ? earlier : later} style={({ pressed }) => [s.reorderBtn, disabled && s.reorderBtnDisabled, pressed && choice.pressed]}>
            <Icon size={20} strokeWidth={2.4} color={brand.ink} />
          </Pressable>
        );
      })}
    </View>
  );
}

function TapMediaCard({
  item,
  index,
  totalCount,
  showCover,
  showAltText,
  showReorder,
  onRemove,
  onMoveBefore,
  onMoveAfter,
  onCoverPress,
  onAltTextChange,
  onRetry,
  onCancel,
}: {
  item: MediaItem;
  index: number;
  totalCount: number;
  showCover: boolean;
  showAltText: boolean;
  showReorder: boolean;
  onRemove: () => void;
  onMoveBefore: () => void;
  onMoveAfter: () => void;
  onCoverPress: () => void;
  onAltTextChange: (text: string) => void;
  onRetry: () => void;
  onCancel: () => void;
}) {
  return (
    <View style={s.card} testID={`media-card-${item.id}`}>
      <MediaCardContent
        item={item}
        showCover={showCover}
        showAltText={showAltText}
        onRemove={onRemove}
        onCoverPress={onCoverPress}
        onAltTextChange={onAltTextChange}
        onRetry={onRetry}
        onCancel={onCancel}
        dragActive={false}
      />

      {showReorder && <MoveControls id={item.id} index={index} total={totalCount}
        earlier={onMoveBefore} later={onMoveAfter} />}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Drag-based card (when reduce-motion is off)
// ---------------------------------------------------------------------------

interface DragSharedState {
  fromIndex: SharedValue<number>;
  offsetX: SharedValue<number>;
}

function DraggableMediaCard({
  item,
  index,
  totalCount,
  showCover,
  showAltText,
  drag,
  activeIndex,
  onRemove,
  onCoverPress,
  onAltTextChange,
  onRetry,
  onCancel,
  onDragStart,
  onDragEnd,
}: {
  item: MediaItem;
  index: number;
  totalCount: number;
  showCover: boolean;
  showAltText: boolean;
  drag: DragSharedState;
  activeIndex: number;
  onRemove: () => void;
  onCoverPress: () => void;
  onAltTextChange: (text: string) => void;
  onRetry: () => void;
  onCancel: () => void;
  onDragStart: (fromIndex: number) => void;
  onDragEnd: (fromIndex: number, toIndex: number) => void;
}) {
  const isActive = activeIndex === index;

  const animStyle = useAnimatedStyle(() => {
    if (drag.fromIndex.value === index) {
      return {
        transform: [{ translateX: drag.offsetX.value }],
        zIndex: 10,
        opacity: 0.9,
      };
    }
    return { transform: [{ translateX: 0 }], zIndex: 1, opacity: 1 };
  });

  const gesture = Gesture.Simultaneous(
    Gesture.LongPress()
      .minDuration(400)
      .onStart(() => {
        'worklet';
        drag.fromIndex.value = index;
        drag.offsetX.value = 0;
        runOnJS(onDragStart)(index);
      }),
    Gesture.Pan()
      .onUpdate((e) => {
        'worklet';
        if (drag.fromIndex.value >= 0) {
          drag.offsetX.value = e.translationX;
        }
      })
      .onEnd(() => {
        'worklet';
        const from = drag.fromIndex.value;
        if (from >= 0) {
          const steps = Math.round(drag.offsetX.value / CARD_STEP);
          const to = Math.max(0, Math.min(totalCount - 1, from + steps));
          drag.fromIndex.value = -1;
          drag.offsetX.value = withSpring(0, { duration: 200 });
          runOnJS(onDragEnd)(from, to);
        }
      })
      .onFinalize(() => {
        'worklet';
        // A stationary long press skips onEnd. Release the React controls
        // as well as the animation, without committing a cancelled move.
        if (drag.fromIndex.value === index) {
          drag.fromIndex.value = -1;
          drag.offsetX.value = 0;
          runOnJS(onDragEnd)(index, index);
        }
      }),
  );

  // With only one item there is nothing to reorder. Skip the GestureDetector
  // entirely so the long-press never fires and the grip overlay never appears.
  // This also prevents the gesture from intercepting scroll in parent views.
  if (totalCount === 1) {
    return (
      <Animated.View style={[s.card, animStyle]} testID={`media-card-${item.id}`}>
        <MediaCardContent
          item={item}
          showCover={showCover}
          showAltText={showAltText}
          onRemove={onRemove}
          onCoverPress={onCoverPress}
          onAltTextChange={onAltTextChange}
          onRetry={onRetry}
          onCancel={onCancel}
          dragActive={false}
        />
      </Animated.View>
    );
  }

  return (
    <GestureDetector gesture={gesture}>
      <Animated.View style={[s.card, animStyle]} testID={`media-card-${item.id}`}>
        <MediaCardContent
          item={item}
          showCover={showCover}
          showAltText={showAltText}
          onRemove={onRemove}
          onCoverPress={onCoverPress}
          onAltTextChange={onAltTextChange}
          onRetry={onRetry}
          onCancel={onCancel}
          dragActive={isActive}
        />
      </Animated.View>
    </GestureDetector>
  );
}

// ---------------------------------------------------------------------------
// Draggable tray (reduce-motion off)
// ---------------------------------------------------------------------------

function DraggableTray({
  items,
  policy,
  removeItem,
  reorderItems,
  setCover,
  setAltText,
  retryUpload,
  cancelUpload,
  testID,
}: {
  items: MediaItem[];
  policy: UseMediaComposerReturn['policy'];
  removeItem: (id: string) => void;
  reorderItems: (from: number, to: number) => void;
  setCover: (id: string) => void;
  setAltText: (id: string, text: string) => void;
  retryUpload: (id: string) => void;
  cancelUpload: (id: string) => void;
  testID?: string;
}) {
  const scrollRef = useRef<ScrollView>(null);
  const [activeIndex, setActiveIndex] = useState(-1);

  // Shared values for gesture tracking (stable across renders)
  const fromIndex = useSharedValue(-1);
  const offsetX = useSharedValue(0);
  const drag: DragSharedState = { fromIndex, offsetX };

  const handleDragStart = (idx: number) => {
    setActiveIndex(idx);
    // Disable scroll during drag by scrolling to current position
    scrollRef.current?.scrollTo({ animated: false });
  };

  const handleDragEnd = (from: number, to: number) => {
    setActiveIndex(-1);
    if (from !== to) {
      reorderItems(from, to);
    }
  };

  return (
    <ScrollView keyboardShouldPersistTaps="handled"
      ref={scrollRef}
      horizontal
      showsHorizontalScrollIndicator={false}
      style={s.tray}
      contentContainerStyle={s.trayContent}
      scrollEnabled={activeIndex < 0}
      testID={testID ?? 'media-attachment-tray'}
    >
      {items.map((item, index) => (
        <View key={item.id} style={s.card}>
          <DraggableMediaCard
            item={item}
            index={index}
            totalCount={items.length}
            showCover={policy.supportsCover}
            showAltText={policy.supportsAltText}
            drag={drag}
            activeIndex={activeIndex}
            onRemove={() => removeItem(item.id)}
            onCoverPress={() => setCover(item.id)}
            onAltTextChange={(text) => setAltText(item.id, text)}
            onRetry={() => retryUpload(item.id)}
            onCancel={() => cancelUpload(item.id)}
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
          />
          <MoveControls id={item.id} index={index} total={items.length} dragging={activeIndex >= 0}
            earlier={() => reorderItems(index, index - 1)} later={() => reorderItems(index, index + 1)} />
        </View>
      ))}
    </ScrollView>
  );
}

// ---------------------------------------------------------------------------
// Tray (public)
// ---------------------------------------------------------------------------

export function MediaAttachmentTray({
  composer,
  showReorder,
  testID,
}: MediaAttachmentTrayProps) {
  const { policy, items, removeItem, reorderItems, setCover, setAltText, retryUpload, cancelUpload } = composer;
  const reduceMotion = useIsReduceMotionEnabled();

  if (items.length === 0) return null;

  const shouldShowReorder = showReorder ?? policy.supportsGallery;

  // Reduce-motion: fall back to tap-based buttons
  if (reduceMotion || !shouldShowReorder) {
    return (
      <ScrollView keyboardShouldPersistTaps="handled"
        horizontal
        showsHorizontalScrollIndicator={false}
        style={s.tray}
        contentContainerStyle={s.trayContent}
        testID={testID ?? 'media-attachment-tray'}
      >
        {items.map((item, index) => (
          <TapMediaCard
            key={item.id}
            item={item}
            index={index}
            totalCount={items.length}
            showCover={policy.supportsCover}
            showAltText={policy.supportsAltText}
            showReorder={shouldShowReorder}
            onRemove={() => removeItem(item.id)}
            onMoveBefore={() => reorderItems(index, index - 1)}
            onMoveAfter={() => reorderItems(index, index + 1)}
            onCoverPress={() => setCover(item.id)}
            onAltTextChange={(text) => setAltText(item.id, text)}
            onRetry={() => retryUpload(item.id)}
            onCancel={() => cancelUpload(item.id)}
          />
        ))}
      </ScrollView>
    );
  }

  // Default: drag-to-reorder
  return (
    <DraggableTray
      items={items}
      policy={policy}
      removeItem={removeItem}
      reorderItems={reorderItems}
      setCover={setCover}
      setAltText={setAltText}
      retryUpload={retryUpload}
      cancelUpload={cancelUpload}
      testID={testID}
    />
  );
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const s = StyleSheet.create({
  tray: { flexGrow: 0 },
  trayContent: { flexDirection: 'row', gap: space.sm, paddingVertical: space.xs },
  card: { width: THUMB_SIZE, gap: 6 },
  thumbWrap: { width: THUMB_SIZE, height: THUMB_SIZE, borderRadius: 20, overflow: 'hidden', backgroundColor: color.haze, position: 'relative' },
  thumb: { width: THUMB_SIZE, height: THUMB_SIZE },
  videoOverlay: { position: 'absolute', bottom: 7, left: 7, width: avatar.s30, height: avatar.s30, borderRadius: avatar.s30 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(20,20,22,0.72)' },
  uploadOverlay: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(20,20,22,0.6)', alignItems: 'center', justifyContent: 'center', gap: space.sm, padding: space.sm },
  progressBar: {
    width: '80%', height: 5, borderRadius: 3, overflow: 'hidden',
    backgroundColor: 'rgba(17,17,15,0.4)', // was rgba(255,255,255,0.35): the white fill read 2.5:1 on it over a bright photo (census-media §33.13)
  },
  progressFill: { height: '100%', backgroundColor: brand.paper, borderRadius: 3 },
  cancelBtn: { width: avatar.s32, height: avatar.s32, borderRadius: avatar.s32 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
  errorOverlay: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(20,20,22,0.66)', alignItems: 'center', justifyContent: 'center' },
  retryBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 36, backgroundColor: brand.paper, borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 6 },
  retryText: { fontSize: 14, lineHeight: 18, fontWeight: '800', color: brand.ink },
  removeBtn: { width: avatar.s32, height: avatar.s32, borderRadius: avatar.s32 / 2, alignItems: 'center', justifyContent: 'center', position: 'absolute', top: 6, right: 6, backgroundColor: 'rgba(20,20,22,0.72)' },
  coverBtn: { width: avatar.s32, height: avatar.s32, borderRadius: avatar.s32 / 2, alignItems: 'center', justifyContent: 'center', position: 'absolute', top: 6, left: 6, backgroundColor: 'rgba(20,20,22,0.72)' },
  coverBtnActive: { backgroundColor: brand.orange },
  gripOverlay: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(20,20,22,0.35)' },
  altTextInput: {
    width: THUMB_SIZE, minHeight: 44, borderRadius: 14, backgroundColor: brand.soft, paddingHorizontal: space.md, paddingVertical: space.sm,
    fontSize: 14, lineHeight: undefined, fontWeight: '500', color: brand.ink,
  },
  errorText: { ...field.error, width: THUMB_SIZE, fontSize: 13, lineHeight: 17, color: DANGER },
  reorderRow: { flexDirection: 'row', gap: 6 },
  reorderBtn: { flex: 1, minHeight: 44, borderRadius: 14, backgroundColor: brand.soft, alignItems: 'center', justifyContent: 'center' },
  reorderBtnDisabled: { opacity: 0.35 },
});
