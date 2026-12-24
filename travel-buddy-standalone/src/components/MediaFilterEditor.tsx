/**
 * MediaFilterEditor — full-screen filter editor for photos and videos.
 *
 * Props:
 *   file         — { uri, mimeType, width?, height? }
 *   mediaType    — 'image' | 'video'
 *   initialFilterId   — pre-selected filter (default 'original')
 *   initialIntensity  — pre-set intensity 0–100 (default from filter preset)
 *   onApply      — called with { uri, filterId, filterIntensity, mimeType }
 *   onCancel     — close without applying
 *
 * Photos: tapping Apply resizes via renderFilteredImage and returns the new URI.
 * Videos: tapping Apply returns the original URI + filter metadata (CSS-only).
 */
import React, { useState, useCallback } from 'react';
import {
  View,
  Text,
  Image,
  Pressable,
  StyleSheet,
  ScrollView,
  ActivityIndicator,
  Modal,
  Dimensions,
  Platform,
} from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import Slider from '@react-native-community/slider';
import { X, RotateCcw, PlayCircle, Check } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { color, space, radius, type as t, shadow, avatar } from '../theme/tokens.ts';
import { mediaFilters, getMediaFilter, resolveFilterStyle } from '../lib/media/filters.ts';
import { renderFilteredImage } from '../lib/media/renderFilteredImage.ts'; import { errorCopy } from '../lib/errorCopy.ts'; import { sliderInverted } from '../i18n/direction.ts'; import { tr } from '../i18n/index.ts';

const { width: SCREEN_W } = Dimensions.get('window');

export interface FilterApplyResult {
  uri: string;
  filterId: string;
  filterIntensity: number;
  mimeType: string;
  /** True if the photo was resized/processed; false for video (metadata only). */
  processed: boolean;
}

interface Props {
  file: { uri: string; mimeType?: string | null; width?: number | null; height?: number | null };
  mediaType: 'image' | 'video';
  initialFilterId?: string;
  initialIntensity?: number;
  onApply: (result: FilterApplyResult) => void;
  onCancel: () => void;
}

export function MediaFilterEditor({
  file,
  mediaType,
  initialFilterId = 'original',
  initialIntensity,
  onApply,
  onCancel,
}: Props) {
  const insets = useSafeAreaInsets();
  const initialFilter = getMediaFilter(initialFilterId);
  const [selectedId, setSelectedId] = useState(initialFilter.id);
  const [intensity, setIntensity] = useState<number>(
    initialIntensity ?? initialFilter.defaultIntensity,
  );
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);

  const currentFilter = getMediaFilter(selectedId);
  // Same resolver every rendering surface uses, so the preview here is the
  // look the feed will actually show. Previously this was a CSS string on web
  // and a tinted-overlay approximation on native — which, for Noir, was a
  // fully transparent overlay, i.e. black-and-white previewed as no change.
  const previewPlatform = Platform.OS === 'web' ? 'web' : 'native';
  const previewFilterStyle = resolveFilterStyle(selectedId, intensity, previewPlatform);

  function handleFilterSelect(id: string) {
    setSelectedId(id);
    setApplyError(null);
    const f = getMediaFilter(id);
    setIntensity(f.defaultIntensity);
  }

  function handleReset() {
    setSelectedId('original');
    setIntensity(100);
    setApplyError(null);
  }

  const handleApply = useCallback(async () => {
    if (applying) return;
    setApplyError(null);
    setApplying(true);
    try {
      if (mediaType === 'video') {
        onApply({
          uri: file.uri,
          filterId: selectedId,
          filterIntensity: intensity,
          mimeType: file.mimeType ?? 'video/mp4',
          processed: false,
        });
        return;
      }

      const result = await renderFilteredImage({
        uri: file.uri,
        filterId: selectedId,
        intensity,
      });

      onApply({
        uri: result.uri,
        filterId: result.filterId,
        filterIntensity: result.filterIntensity,
        mimeType: result.mimeType,
        processed: true,
      });
    } catch (e) {
      setApplyError(errorCopy(e, tr('media.filterFailedCanPostOriginal')));
    } finally {
      setApplying(false);
    }
  }, [applying, mediaType, file, selectedId, intensity, onApply]);

  function handleApplyAsOriginal() {
    setApplyError(null);
    onApply({
      uri: file.uri,
      filterId: 'original',
      filterIntensity: 100,
      mimeType: file.mimeType ?? 'image/jpeg',
      processed: false,
    });
  }

  const isOriginal = selectedId === 'original';

  return (
    <Modal visible animationType="slide" statusBarTranslucent onRequestClose={onCancel}>
      <View style={[s.container, { paddingTop: insets.top }]}>
        {/* Header */}
        <View style={s.header}>
          <Pressable
            style={s.headerBtn}
            onPress={onCancel}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={tr('media.closeFilterEditor')}
          >
            <X size={20} color={color.onInk} />
          </Pressable>
          <Text style={s.headerTitle} maxFontSizeMultiplier={2}>{tr('media.filters')}</Text>
          <Pressable
            style={[s.applyBtn, applying && s.applyBtnDisabled]}
            onPress={handleApply}
            disabled={applying}
            accessibilityRole="button"
            accessibilityLabel={applying ? tr('media.applyingFilter') : tr('media.applyFilter', { name: currentFilter.name })}
            accessibilityState={{ disabled: applying, busy: applying }}
          >
            {applying
              ? <ActivityIndicator size="small" color="#fff" />
              : <><Check size={15} color="#fff" /><Text style={s.applyBtnText} maxFontSizeMultiplier={1.6}>{tr('common.apply')}</Text></>}
          </Pressable>
        </View>

        {/* Everything between the header and the footer scrolls vertically.
            Without this the column is fixed height: as text scales the carousel
            grows and pushes "Reset to Original" off the bottom of the screen
            with no way to reach it. */}
        <ScrollView
          style={s.body}
          contentContainerStyle={s.bodyContent}
          showsVerticalScrollIndicator={false}
        >
        {/* Preview */}
        <View style={s.preview}>
          {/* file.uri is a local pick, so no hydration is needed here — but the
              filter must resolve exactly as it will on the feed. */}
          <View style={[StyleSheet.absoluteFill, previewFilterStyle as StyleProp<ViewStyle>]}>
            <Image
              source={{ uri: file.uri }}
              style={StyleSheet.absoluteFill}
              resizeMode="contain"
            />
          </View>
          {mediaType === 'video' && (
            <View style={s.videoTag} pointerEvents="none">
              <PlayCircle size={28} color="rgba(255,255,255,0.85)" />
              <Text style={s.videoTagText}>{tr('media.videoFilterPreview')}</Text>
            </View>
          )}
          {applying && (
            <View style={s.bakingOverlay} pointerEvents="none">
              <ActivityIndicator size="large" color="#fff" />
              <Text style={s.bakingText}>{tr('media.applyingFilter2')}</Text>
            </View>
          )}
        </View>

        {/* Error banner */}
        {applyError && (
          <View style={s.errorRow}>
            <Text style={s.errorText} numberOfLines={2}>{applyError}</Text>
            <Pressable
              onPress={handleApplyAsOriginal}
              style={s.errorActionBtn}
              accessibilityRole="button"
              accessibilityLabel={tr('media.postOriginalWithoutFilter')}
            >
              <Text style={s.errorAction}>{tr('media.postAsOriginal')}</Text>
            </Pressable>
          </View>
        )}

        {/* Intensity slider */}
        <View style={s.sliderRow}>
          <Text style={s.sliderLabel} maxFontSizeMultiplier={1.8} numberOfLines={1}>{tr('media.intensity')}</Text>
          <Slider inverted={sliderInverted()}
            style={s.slider}
            minimumValue={0}
            maximumValue={100}
            step={1}
            value={intensity}
            onValueChange={setIntensity}
            minimumTrackTintColor={color.signal}
            maximumTrackTintColor={color.haze}
            thumbTintColor={color.onInk}
            disabled={isOriginal}
            accessibilityLabel={tr('media.filterIntensity')}
            accessibilityHint={
              isOriginal
                ? tr('media.unavailableWhileOriginalSelectedChoose')
                : tr('media.adjustsHowStronglySelectedFilterApplied')
            }
            accessibilityState={{ disabled: isOriginal }}
            accessibilityValue={{ min: 0, max: 100, now: Math.round(intensity) }}
          />
          <Text style={s.sliderValue} maxFontSizeMultiplier={1.8}>{Math.round(intensity)}</Text>
        </View>

        {/* Filter carousel */}
        <View style={s.carouselWrap}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={s.carousel}
          >
            {mediaFilters.map((f) => {
              const isSelected = f.id === selectedId;
              return (
                <Pressable
                  key={f.id}
                  style={[s.filterItem, isSelected && s.filterItemSelected]}
                  onPress={() => handleFilterSelect(f.id)}
                  // Visually, selection is already carried by the Check glyph and
                  // the bolder name, not by the border colour alone. This is the
                  // non-visual half of that: without accessibilityState a screen
                  // reader announces twelve filter names and no current choice.
                  accessibilityRole="radio"
                  accessibilityState={{ selected: isSelected, checked: isSelected }}
                  accessibilityLabel={f.name}
                  accessibilityHint={f.description}
                >
                  {/* Thumbnail with filter preview */}
                  <View style={s.thumb}>
                    <View
                      style={[
                        s.thumbImage,
                        resolveFilterStyle(f.id, f.defaultIntensity, previewPlatform) as StyleProp<ViewStyle>,
                      ]}
                    >
                      <Image
                        source={{ uri: file.uri }}
                        style={StyleSheet.absoluteFill}
                        resizeMode="cover"
                      />
                    </View>
                    {isSelected && (
                      <View style={s.thumbSelected} pointerEvents="none">
                        <Check size={16} color="#fff" />
                      </View>
                    )}
                  </View>
                  <Text
                    style={[s.filterName, isSelected && s.filterNameSelected]}
                    numberOfLines={2}
                    // The name is the only text identifying a filter, so it must
                    // stay readable as text scales. Two lines plus a capped
                    // multiplier keeps "Golden Hour" legible instead of "Gol…".
                    maxFontSizeMultiplier={1.8}
                  >
                    {f.name}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
        </ScrollView>

        {/* Reset button */}
        <View style={[s.footer, { paddingBottom: Math.max(insets.bottom, 16) }]}>
          <Pressable
            style={[s.resetBtn, isOriginal && s.resetBtnDisabled]}
            onPress={handleReset}
            disabled={isOriginal}
            accessibilityRole="button"
            accessibilityLabel={tr('media.resetToOriginal')}
            accessibilityHint={isOriginal ? tr('media.alreadyShowingUnfilteredOriginal') : undefined}
            accessibilityState={{ disabled: isOriginal }}
          >
            <RotateCcw size={14} color={isOriginal ? color.faint : color.ink} />
            <Text
              style={[s.resetText, isOriginal && s.resetTextDisabled]}
              maxFontSizeMultiplier={1.8}
              numberOfLines={2}
            >
              {tr('media.resetToOriginal')}
            </Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const PREVIEW_H = SCREEN_W * 0.72;

/** iOS HIG minimum is 44pt, Android Material is 48dp; 44 is the shared floor. */
const MIN_TOUCH = 44;

const s = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0B0B0A' },

  body: { flex: 1 },
  bodyContent: { flexGrow: 1 },

  header: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: space.lg, paddingVertical: 10, gap: space.md,
  },
  headerBtn: {
    width: avatar.s36, height: avatar.s36, borderRadius: avatar.s36 / 2,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  headerTitle: { ...t.heading, color: '#fff', flex: 1, textAlign: 'center' },
  applyBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5,
    backgroundColor: color.signal, borderRadius: radius.pill,
    paddingHorizontal: space.md, paddingVertical: 8,
    // 8 + 18 line-height + 8 = 34pt without this — under the 44pt minimum.
    minHeight: MIN_TOUCH,
  },
  applyBtnDisabled: { opacity: 0.5 },
  applyBtnText: { ...t.small, color: '#fff', fontWeight: '700' },

  preview: {
    width: '100%', height: PREVIEW_H,
    backgroundColor: '#000',
    overflow: 'hidden',
  },
  videoTag: {
    position: 'absolute', bottom: space.lg, left: 0, right: 0,
    alignItems: 'center', gap: 6,
  },
  videoTagText: {
    color: 'rgba(255,255,255,0.85)', fontSize: 12, fontWeight: '700',
    backgroundColor: 'rgba(0,0,0,0.45)', paddingHorizontal: 10, paddingVertical: 3,
    borderRadius: radius.sm,
  },
  bakingOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.55)',
    alignItems: 'center', justifyContent: 'center', gap: space.sm,
  },
  bakingText: { color: '#fff', fontWeight: '600', fontSize: 14 },

  errorRow: {
    backgroundColor: '#3D0F0A', paddingHorizontal: space.lg, paddingVertical: 10,
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
  },
  errorText: { ...t.small, color: '#FF9B85', flex: 1 },
  // Was a bare Text in a Pressable — an 18pt tap target.
  errorActionBtn: { minHeight: MIN_TOUCH, justifyContent: 'center', paddingHorizontal: space.xs },
  errorAction: { ...t.small, color: color.signal, fontWeight: '700', textDecorationLine: 'underline' },

  sliderRow: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: space.lg, paddingVertical: 8, gap: space.sm,
  },
  // minWidth, not width: at 2x "Intensity" needs roughly twice the old 60pt and
  // was previously clipped. flexShrink lets it give ground to the slider first.
  sliderLabel: { ...t.small, color: 'rgba(255,255,255,0.6)', minWidth: 60, flexShrink: 1 },
  slider: { flex: 1, minWidth: 80 },
  sliderValue: { ...t.small, color: 'rgba(255,255,255,0.7)', minWidth: 28, textAlign: 'right', fontFamily: 'Courier', fontSize: 12 },

  carouselWrap: { paddingTop: 4 },
  carousel: { paddingHorizontal: space.lg, gap: space.sm, paddingBottom: 4 },

  filterItem: {
    alignItems: 'center', gap: 5,
    borderRadius: radius.sm,
    padding: 4,
    borderWidth: 2, borderColor: 'transparent',
  },
  filterItemSelected: { borderColor: color.signal },

  thumb: {
    width: 68, height: 68,
    borderRadius: radius.sm,
    overflow: 'hidden',
    backgroundColor: '#222',
  },
  thumbImage: { width: '100%', height: '100%' },
  thumbSelected: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(255,77,46,0.35)',
    alignItems: 'center', justifyContent: 'center',
  },

  filterName: { ...t.small, color: 'rgba(255,255,255,0.6)', fontSize: 10, lineHeight: 13, width: 68, textAlign: 'center' },
  filterNameSelected: { color: color.signal, fontWeight: '700' },

  footer: {
    paddingHorizontal: space.lg, paddingTop: space.sm, alignItems: 'center',
    borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: 'rgba(255,255,255,0.1)',
  },
  resetBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    paddingHorizontal: space.lg, paddingVertical: 10,
    borderRadius: radius.pill, borderWidth: 1, borderColor: 'rgba(255,255,255,0.2)',
    // 10 + 18 + 10 = 38pt without this — under the 44pt minimum.
    minHeight: MIN_TOUCH,
  },
  resetBtnDisabled: { borderColor: 'rgba(255,255,255,0.08)' },
  resetText: { ...t.small, color: color.onInk, fontWeight: '700' },
  resetTextDisabled: { color: color.faint },
});
