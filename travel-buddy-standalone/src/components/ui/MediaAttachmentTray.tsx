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
import { X, Star, RefreshCw, Video as VideoIcon, GripVertical } from 'lucide-react-native'; import { ArrowLeft, ArrowRight } from '../icons/directional.tsx';
import { color, space, radius, type as t, icon } from '../../theme/tokens.ts';
import type { UseMediaComposerReturn, MediaItem } from '../../hooks/useMediaComposer.ts'; import { CachedImage } from '../CachedImage.tsx'; import { isPrivateMediaRefOf } from '../../services/playbackUri.ts'; import { readingSign } from '../../i18n/direction.ts'; import { tr, isRTL } from '../../i18n/index.ts';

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

const THUMB_SIZE = 80;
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
            <VideoIcon size={16} color="#fff" />
          </View>
        )}

        {/* Upload progress overlay */}
        {isUploading && (
          <View style={s.uploadOverlay} testID={`upload-overlay-${item.id}`}>
            <ActivityIndicator size="small" color="#fff" testID={`upload-spinner-${item.id}`} />
            <View style={s.progressBar}>
              <View style={[s.progressFill, { width: `${Math.round(item.uploadProgress * 100)}%` }]} testID={`progress-fill-${item.id}`} />
            </View>
            <Pressable
              style={s.cancelBtn}
              onPress={onCancel}
              hitSlop={8}
              testID={`cancel-media-${item.id}`}
              accessibilityLabel={tr('media.cancelUpload')}
            >
              <X size={10} color="#fff" />
            </Pressable>
          </View>
        )}

        {/* Error overlay */}
        {isError && (
          <View style={s.errorOverlay}>
            {isFormatError ? (
              /* Format errors can't be retried — the file will always fail.
                 Guide the user to remove and pick a different file. */
              <Pressable
                style={s.retryBtn}
                onPress={onRemove}
                hitSlop={8}
                accessibilityLabel={tr('media.removeUnsupportedFile')}
              >
                <X size={14} color="#fff" />
                <Text style={s.retryText}>{tr('common.remove')}</Text>
              </Pressable>
            ) : (
              <Pressable style={s.retryBtn} onPress={onRetry} hitSlop={8} testID={`retry-media-${item.id}`}>
                <RefreshCw size={14} color="#fff" />
                <Text style={s.retryText}>{tr('common.retry')}</Text>
              </Pressable>
            )}
          </View>
        )}

        {/* Remove button */}
        <Pressable accessibilityRole="button" accessibilityLabel={tr('media.removeAttachment')} style={s.removeBtn} onPress={onRemove} hitSlop={8} testID={`remove-media-${item.id}`}>
          <X size={12} color="#fff" />
        </Pressable>

        {/* Cover star (images only; visible when policy supports covers) */}
        {showCover && (
          <Pressable
            style={[s.coverBtn, item.isCover && s.coverBtnActive]}
            onPress={onCoverPress}
            hitSlop={8}
            testID={`cover-media-${item.id}`}
            accessibilityLabel={item.isCover ? tr('media.coverPhoto') : tr('media.setAsCover')}
          >
            <Star
              size={12}
              color={item.isCover ? '#fff' : 'rgba(255,255,255,0.6)'}
              fill={item.isCover ? '#fff' : 'none'}
            />
          </Pressable>
        )}

        {/* Drag active: grip icon overlay */}
        {dragActive && (
          <View style={s.gripOverlay} pointerEvents="none">
            <GripVertical size={20} color="#fff" />
          </View>
        )}
      </View>

      {/* Alt-text field */}
      {showAltText && (
        <TextInput
          style={s.altTextInput}
          placeholder={tr('media.altText')}
          placeholderTextColor={color.faint}
          value={item.altText}
          onChangeText={onAltTextChange}
          maxLength={200}
          testID={`alt-text-${item.id}`}
        />
      )}

      {/* Error message */}
      {isError && item.uploadError && (
        <Text style={s.errorText} numberOfLines={2}>{item.uploadError}</Text>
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
  const value = { text: tr('media.attachmentOf', { index: index + 1, total }) };
  return (
    <View style={s.reorderRow}>
      {(['earlier', 'later'] as const).map(direction => {
        const before = direction === 'earlier';
        const disabled = dragging || (before ? index === 0 : index === total - 1);
        const Icon = before ? ArrowLeft : ArrowRight;
        return (
          <Pressable key={direction} testID={`move-${direction}-${id}`}
            accessibilityRole="button" accessibilityLabel={before ? tr('media.moveEarlier') : tr('media.moveLater')}
            accessibilityValue={value} accessibilityState={{ disabled }} disabled={disabled}
            onPress={before ? earlier : later} style={[s.reorderBtn, disabled && s.reorderBtnDisabled]}>
            <Icon size={18} color={disabled ? color.faint : color.mute} />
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
  const isActive = activeIndex === index; const sign = readingSign(); // read here: the worklets below cannot ask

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
          const steps = Math.round((drag.offsetX.value * sign) / CARD_STEP);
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
    if (!isRTL()) scrollRef.current?.scrollTo({ animated: false }); // x counts from the left: right to left this would jump to the last card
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
  tray: {
    flexGrow: 0,
  },
  trayContent: {
    flexDirection: 'row',
    gap: space.sm,
    paddingVertical: space.xs,
  },
  card: {
    width: THUMB_SIZE,
    gap: 4,
  },
  thumbWrap: {
    width: THUMB_SIZE,
    height: THUMB_SIZE,
    borderRadius: radius.sm,
    overflow: 'hidden',
    backgroundColor: color.haze,
    position: 'relative',
  },
  thumb: {
    width: THUMB_SIZE,
    height: THUMB_SIZE,
  },
  videoOverlay: {
    position: 'absolute',
    bottom: 4,
    start: 4,
    backgroundColor: 'rgba(0,0,0,0.5)',
    borderRadius: 4,
    padding: 2,
  },
  uploadOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    padding: 6,
  },
  progressBar: {
    width: '90%',
    height: 3,
    backgroundColor: 'rgba(17,17,15,0.4)', // was rgba(255,255,255,0.35): the white fill read 2.5:1 on it over a bright photo (census-media §33.13)
    borderRadius: 2,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    backgroundColor: '#fff',
    borderRadius: 2,
  },
  cancelBtn: {
    marginTop: 4,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    width: icon.s20,
    height: icon.s20,
    borderRadius: icon.s20 / 2,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  errorOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(255,77,46,0.6)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  retryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: 'rgba(0,0,0,0.45)',
    borderRadius: 4,
    paddingHorizontal: 6,
    paddingVertical: 3,
  },
  retryText: {
    color: '#fff',
    fontSize: 10,
    fontWeight: '700',
  },
  removeBtn: {
    position: 'absolute',
    top: 4,
    end: 4,
    width: icon.s20, height: icon.s20,
    borderRadius: icon.s20 / 2,
    backgroundColor: 'rgba(0,0,0,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  coverBtn: {
    position: 'absolute',
    top: 4,
    start: 4,
    width: icon.s20, height: icon.s20,
    borderRadius: icon.s20 / 2,
    backgroundColor: 'rgba(0,0,0,0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  coverBtnActive: {
    backgroundColor: color.signal,
  },
  gripOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.25)',
  },
  altTextInput: {
    width: THUMB_SIZE,
    borderWidth: 1,
    borderColor: color.haze,
    borderRadius: radius.sm,
    paddingHorizontal: 6,
    paddingVertical: 4,
    ...t.small, lineHeight: undefined, minHeight: 28,
    color: color.ink,
    fontSize: 11,
    backgroundColor: color.paperRaised,
  },
  errorText: {
    width: THUMB_SIZE,
    fontSize: 10,
    color: color.signalStrong,
    fontWeight: '600',
  },
  reorderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  reorderBtn: {
    flex: 1,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  reorderBtnDisabled: {
    opacity: 0.3,
  },
});
