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
  Platform,
  useWindowDimensions,
} from 'react-native';
import { Modal } from './ui/Modal.tsx';
import type { StyleProp, ViewStyle } from 'react-native';
import Slider from '@react-native-community/slider';
import { X, RotateCcw, PlayCircle, Check } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { space, radius, avatar } from '../theme/tokens.ts';
import { brand, voice } from '../theme/brand.ts';
import { choice } from './ui/formKit.tsx';
import { mediaFilters, getMediaFilter, resolveFilterStyle } from '../lib/media/filters.ts';
import { renderFilteredImage } from '../lib/media/renderFilteredImage.ts'; import { errorCopy } from '../lib/errorCopy.ts';
import { webState } from '../lib/spokenOnWeb.ts';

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
  const { width, height } = useWindowDimensions();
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
      setApplyError(errorCopy(e, 'Filter failed. You can post as Original.'));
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
            style={({ pressed }) => [s.headerBtn, pressed && choice.pressed]}
            onPress={onCancel}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Close filter editor"
          >
            <X size={21} strokeWidth={2.3} color={brand.paper} />
          </Pressable>
          <Text accessibilityRole="header" style={s.headerTitle} maxFontSizeMultiplier={2}>Filters</Text>
          <Pressable
            style={({ pressed }) => [s.applyBtn, pressed && choice.pressed]}
            onPress={handleApply}
            disabled={applying}
            accessibilityRole="button"
            accessibilityLabel={applying ? 'Applying filter' : `Apply ${currentFilter.name} filter`}
            accessibilityState={{ disabled: applying, busy: applying }}
          >
            {applying
              ? <ActivityIndicator size="small" color={brand.ink} />
              : <><Check size={18} strokeWidth={2.6} color={brand.ink} /><Text style={s.applyBtnText} maxFontSizeMultiplier={1.6}>Apply</Text></>}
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
        <View style={[s.preview, { height: Math.min(width * 1.1, height * 0.5) }]}>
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
              <PlayCircle size={34} strokeWidth={2.1} color={brand.paper} />
              <Text style={s.videoTagText}>Video filter preview</Text>
            </View>
          )}
          {applying && (
            <View style={s.bakingOverlay} pointerEvents="none">
              <ActivityIndicator size="large" color="#fff" />
              <Text style={s.bakingText}>Applying filter…</Text>
            </View>
          )}
        </View>

        {/* Error banner */}
        {applyError && (
          <View style={s.errorRow}>
            <Text style={s.errorText} numberOfLines={2}>{applyError}</Text>
            <Pressable
              onPress={handleApplyAsOriginal}
              style={({ pressed }) => [s.errorActionBtn, pressed && choice.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Post as Original, without a filter"
            >
              <Text style={s.errorAction}>Post as Original</Text>
            </Pressable>
          </View>
        )}

        {/* Intensity slider */}
        <View style={s.sliderRow}>
          <Text style={s.sliderLabel} maxFontSizeMultiplier={1.8} numberOfLines={1}>Intensity</Text>
          <Slider
            style={s.slider}
            minimumValue={0}
            maximumValue={100}
            step={1}
            value={intensity}
            onValueChange={setIntensity}
            minimumTrackTintColor={brand.orange}
            maximumTrackTintColor="#5B5B63"
            thumbTintColor={brand.paper}
            disabled={isOriginal}
            accessibilityLabel="Filter intensity"
            accessibilityHint={
              isOriginal
                ? 'Unavailable while Original is selected. Choose a filter first.'
                : 'Adjusts how strongly the selected filter is applied'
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
                  style={({ pressed }) => [s.filterItem, pressed && choice.pressed]}
                  onPress={() => handleFilterSelect(f.id)}
                  // Visually, selection is already carried by the Check glyph and
                  // the bolder name, not by the border colour alone. This is the
                  // non-visual half of that: without accessibilityState a screen
                  // reader announces twelve filter names and no current choice.
                  accessibilityRole="radio"
                  accessibilityState={{ selected: isSelected, checked: isSelected }} {...webState({ selected: isSelected, checked: isSelected }, 'radio')}
                  accessibilityLabel={f.name}
                  accessibilityHint={f.description}
                >
                  {/* Thumbnail with filter preview */}
                  <View style={[s.thumb, isSelected && s.thumbOn]}>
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
                        <Check size={18} strokeWidth={3} color={brand.ink} />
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
            style={({ pressed }) => [s.resetBtn, isOriginal && s.resetBtnDisabled, pressed && choice.pressed]}
            onPress={handleReset}
            disabled={isOriginal}
            accessibilityRole="button"
            accessibilityLabel="Reset to Original"
            accessibilityHint={isOriginal ? 'Already showing the unfiltered original' : undefined}
            accessibilityState={{ disabled: isOriginal }}
          >
            <RotateCcw size={18} strokeWidth={2.3} color={isOriginal ? brand.onInk : brand.paper} />
            <Text
              style={[s.resetText, isOriginal && s.resetTextDisabled]}
              maxFontSizeMultiplier={1.8}
              numberOfLines={2}
            >
              Reset to Original
            </Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

/** iOS HIG minimum is 44pt, Android Material is 48dp; 44 is the shared floor. */
const MIN_TOUCH = 44;
const THUMB_W = 92;

// The page is ink, so that nothing beside the photo has a colour of its own.
const s = StyleSheet.create({
  container: { flex: 1, backgroundColor: brand.ink },

  body: { flex: 1 },
  bodyContent: { flexGrow: 1, paddingBottom: space.lg },

  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: 10, gap: space.md },
  headerBtn: {
    width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2,
    alignItems: 'center', justifyContent: 'center', backgroundColor: brand.inkLine,
  },
  headerTitle: { ...voice.section, color: brand.paper, flex: 1 },
  applyBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    backgroundColor: brand.orange, borderRadius: radius.pill,
    paddingHorizontal: 20, paddingVertical: 10, minHeight: 50, minWidth: 100,
  },
  applyBtnText: { ...voice.button, color: brand.ink },

  preview: { width: '100%', backgroundColor: '#000', overflow: 'hidden' },
  videoTag: { position: 'absolute', bottom: space.lg, left: 0, right: 0, alignItems: 'center', gap: 6 },
  videoTagText: {
    color: brand.paper, fontSize: 14, lineHeight: 18, fontWeight: '700', overflow: 'hidden',
    backgroundColor: 'rgba(20,20,22,0.72)', paddingHorizontal: 14, paddingVertical: 6, borderRadius: radius.pill,
  },
  bakingOverlay: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(20,20,22,0.6)', alignItems: 'center', justifyContent: 'center', gap: space.md },
  bakingText: { ...voice.card, color: brand.paper },

  errorRow: {
    backgroundColor: '#3D0F0A', paddingHorizontal: space.lg, paddingVertical: space.md,
    flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: space.md, rowGap: space.xs,
  },
  errorText: { fontSize: 15, lineHeight: 20, fontWeight: '600', color: '#FFB3A3', flexGrow: 1, flexShrink: 1, flexBasis: 180 },
  // Was a bare Text in a Pressable, an 18pt tap target.
  errorActionBtn: { minHeight: MIN_TOUCH, justifyContent: 'center', paddingHorizontal: space.lg, borderRadius: radius.pill, backgroundColor: brand.paper },
  errorAction: { fontSize: 15, lineHeight: 20, fontWeight: '800', color: brand.ink },

  sliderRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: space.md, gap: space.md },
  // minWidth, not width: at 2x "Intensity" needs roughly twice the old 60pt and
  // was previously clipped. flexShrink lets it give ground to the slider first.
  sliderLabel: { fontSize: 15, lineHeight: 20, fontWeight: '700', color: brand.paper, minWidth: 64, flexShrink: 1 },
  slider: { flex: 1, minWidth: 80, minHeight: MIN_TOUCH },
  sliderValue: { fontSize: 22, lineHeight: 26, fontWeight: '900', letterSpacing: -0.6, color: brand.paper, minWidth: 42, textAlign: 'right', fontVariant: ['tabular-nums'] },

  carouselWrap: { paddingTop: 4 },
  carousel: { paddingHorizontal: space.lg, gap: space.md, paddingBottom: 4 },

  filterItem: { alignItems: 'center', gap: space.sm },
  thumb: { width: THUMB_W, height: 116, borderRadius: 18, overflow: 'hidden', backgroundColor: brand.inkLine, borderWidth: 3, borderColor: 'transparent' },
  thumbOn: { borderColor: brand.orange },
  thumbImage: { width: '100%', height: '100%' },
  thumbSelected: {
    position: 'absolute', right: 6, bottom: 6, width: avatar.s28, height: avatar.s28, borderRadius: avatar.s28 / 2,
    backgroundColor: brand.orange, alignItems: 'center', justifyContent: 'center',
  },
  filterName: { fontSize: 13, lineHeight: 17, fontWeight: '600', color: brand.onInk, width: THUMB_W, textAlign: 'center' },
  filterNameSelected: { color: brand.paper, fontWeight: '800' },

  footer: { paddingHorizontal: space.lg, paddingTop: space.sm, alignItems: 'center' },
  resetBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm,
    paddingHorizontal: space.xl, paddingVertical: 12, borderRadius: radius.pill, backgroundColor: brand.inkLine, minHeight: 50,
  },
  resetBtnDisabled: { backgroundColor: 'transparent' },
  resetText: { ...voice.button, color: brand.paper },
  resetTextDisabled: { color: brand.onInk },
});
