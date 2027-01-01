/**
 * VideoStoryTrimSheet — post-pick crop-preview modal for story videos.
 *
 * iOS's expo-image-picker silently ignores allowsEditing/aspect for video
 * assets, so in-picker cropping cannot enforce the 9:16 story ratio.
 * This sheet fills that gap: after a video is picked it is shown inside a
 * 9:16 clip frame so the user can see exactly how it will appear in their
 * story before confirming.
 *
 * The video plays looped and muted for preview. The user either confirms
 * ("Use video") — the original asset URI is forwarded to onConfirm — or
 * cancels ("Re-pick") — onReject is called so the caller can re-open the
 * source sheet.
 *
 * Actual pixel cropping to 9:16 is enforced at upload/render time by the
 * ResizeMode.COVER + fixed 9:16 container; no native video-processing
 * dependency is required here.
 */
import React, { useRef, useState, useCallback, useEffect } from 'react';
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  ActivityIndicator,
  Platform,
  useWindowDimensions,
} from 'react-native';
import { Modal } from './Modal.tsx';
import { Video, ResizeMode, type AVPlaybackStatus } from 'expo-av';
import { RefreshCw } from 'lucide-react-native';
import { maxTextScale, radius, space } from '../../theme/tokens.ts';
import { brand } from '../../theme/brand.ts';
import { choice, field, sheet } from './formKit.tsx';
import type { ImagePickerAsset } from 'expo-image-picker';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface VideoStoryTrimSheetProps {
  /** Whether the sheet is visible. */
  visible: boolean;
  /** The video asset to preview. */
  asset: ImagePickerAsset | null;
  /** Called when the user confirms — receives the original asset. */
  onConfirm: (asset: ImagePickerAsset) => void;
  /** Called when the user wants to re-pick (cancel). */
  onReject: () => void;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function VideoStoryTrimSheet({
  visible,
  asset,
  onConfirm,
  onReject,
}: VideoStoryTrimSheetProps) {
  const videoRef = useRef<Video>(null);
  const { height, fontScale } = useWindowDimensions();
  // As tall as the window leaves beside the words and the two buttons.
  const frameHeight = Math.max(200, Math.min(FRAME_HEIGHT, height - 330 * Math.min(1.5, Math.max(1, fontScale))));
  const [loading, setLoading] = useState(true);
  const [hasError, setHasError] = useState(false);

  const handlePlaybackStatus = useCallback((status: AVPlaybackStatus) => {
    if (!status.isLoaded) {
      if ((status as any).error) setHasError(true);
      return;
    }
    setLoading(false);
  }, []);

  // Reset loading/error state whenever the asset URI or visibility changes so
  // that a re-pick (new URI) or a sheet re-open always starts fresh.
  const uri = asset?.uri ?? '';
  useEffect(() => {
    setLoading(true);
    setHasError(false);
  }, [uri, visible]);

  function handleConfirm() {
    if (asset) onConfirm(asset);
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onReject}
      statusBarTranslucent
    >
      <View style={s.overlay}>
        <View style={[sheet.body, s.sheet]}>
          <Text accessibilityRole="header" style={s.title} maxFontSizeMultiplier={maxTextScale.title}>Preview your story video</Text>
          <Text style={s.subtitle}>
            Stories display in 9:16. Your video will be cropped to fit.
          </Text>

          {/* 9:16 crop frame */}
          <View style={s.frameOuter}>
            <View style={[s.frame, { height: frameHeight, width: Math.round((frameHeight * 9) / 16) }]}>
              {isLoadablePlaybackUri(uri) && !hasError ? ( // 2026-10-24: the one playback rule
                <Video
                  ref={videoRef}
                  source={{ uri }}
                  style={StyleSheet.absoluteFill}
                  resizeMode={ResizeMode.COVER}
                  shouldPlay
                  isLooping
                  isMuted
                  useNativeControls={false}
                  onPlaybackStatusUpdate={handlePlaybackStatus}
                />
              ) : null}

              {/* Loading overlay */}
              {loading && !hasError && uri !== '' && (
                <View style={s.loadingOverlay} pointerEvents="none">
                  <ActivityIndicator size="large" color={brand.paper} />
                </View>
              )}

              {hasError && (
                <View style={s.errorOverlay}>
                  <Text style={s.errorText}>Could not load video preview</Text>
                </View>
              )}

              {/* Crop guide corners */}
              {!hasError && (
                <>
                  <View style={[s.corner, s.cornerTL]} />
                  <View style={[s.corner, s.cornerTR]} />
                  <View style={[s.corner, s.cornerBL]} />
                  <View style={[s.corner, s.cornerBR]} />
                </>
              )}
              {/* 9:16 badge */}
              <View style={s.badge}>
                <Text style={s.badgeText} maxFontSizeMultiplier={maxTextScale.tight}>9:16</Text>
              </View>
            </View>
          </View>

          {/* Actions */}
          <View style={s.actions}>
            <Pressable
              style={({ pressed }) => [sheet.second, pressed && choice.pressed]}
              onPress={onReject}
              accessibilityRole="button"
              accessibilityLabel="Re-pick video"
            >
              <RefreshCw size={19} strokeWidth={2.3} color={brand.ink} />
              <Text style={sheet.secondText}>Re-pick</Text>
            </Pressable>

            <Pressable
              style={({ pressed }) => [sheet.main, s.confirm, hasError && sheet.mainOff, pressed && choice.pressed]}
              onPress={handleConfirm}
              disabled={hasError}
              accessibilityRole="button"
              accessibilityLabel="Use this video" accessibilityState={{ disabled: hasError }}
            >
              <Text style={[sheet.mainText, hasError && sheet.mainTextOff]}>Use this video</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const FRAME_HEIGHT = 440;
const CORNER = 18;

const s = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(20,20,22,0.6)', justifyContent: 'flex-end' },
  sheet: { paddingHorizontal: 20, paddingBottom: Platform.OS === 'ios' ? 40 : 28 },
  title: { ...sheet.title, flex: undefined },
  subtitle: { ...field.hint, fontSize: 15, lineHeight: 21, marginTop: 4, marginBottom: space.lg },
  frameOuter: { alignItems: 'center', marginBottom: space.lg },
  frame: { borderRadius: 22, overflow: 'hidden', backgroundColor: brand.ink, position: 'relative' },
  loadingOverlay: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(20,20,22,0.4)' },
  errorOverlay: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.ink, paddingHorizontal: space.md },
  errorText: { fontSize: 15, lineHeight: 20, fontWeight: '700', color: brand.paper, textAlign: 'center' },
  // Crop-guide corners
  corner: { position: 'absolute', width: CORNER, height: CORNER, borderColor: brand.paper },
  cornerTL: { top: 12, left: 12, borderTopWidth: 3, borderLeftWidth: 3 },
  cornerTR: { top: 12, right: 12, borderTopWidth: 3, borderRightWidth: 3 },
  cornerBL: { bottom: 12, left: 12, borderBottomWidth: 3, borderLeftWidth: 3 },
  cornerBR: { bottom: 12, right: 12, borderBottomWidth: 3, borderRightWidth: 3 },
  badge: { position: 'absolute', bottom: 12, alignSelf: 'center', backgroundColor: brand.paper, borderRadius: radius.pill, paddingHorizontal: 12, paddingVertical: 4 },
  badgeText: { fontSize: 13, lineHeight: 17, fontWeight: '800', color: brand.ink, fontVariant: ['tabular-nums'] },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  confirm: { flexGrow: 1 },
});
import { isLoadablePlaybackUri } from '../../services/playbackUri.ts'; // 2026-10-24 video playback: the one playback rule
