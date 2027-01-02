/**
 * MediaSourceSheet — shared source-chooser bottom sheet used by every
 * media-capable composer (Memories, Events, Postcards, Highlights, …).
 *
 * Opens as a Modal slide-up with two large tiles and a way out:
 *   • Camera        — take a new photo or record a video
 *   • Photo Library — browse existing photos / videos
 *   • Cancel
 *
 * Handles permissions internally:
 *   - Permission requested only when the user taps a source row.
 *   - If denied: the row stays visible but a "Enable in Settings" note
 *     appears; the other source remains fully accessible.
 *   - The sheet never crashes; every permission/picker edge case is caught.
 *
 * Web: Camera row is hidden (browser capture via <input> is unreliable on
 * desktop); Library row uses a hidden <input type="file"> fallback.
 *
 * Props:
 *   visible          — controlled open/close
 *   onClose()        — called when the sheet should close (cancel or after pick)
 *   onResult(asset)  — called with the selected ImagePickerAsset; sheet closes
 *   allowsVideo      — whether to offer video in addition to photos (default true)
 *   videoMaxDuration — seconds; passed to the picker (default 60)
 *   title            — optional label shown at the top of the sheet
 */
import { beginCaptureSession, bindCameraRecording } from '../../features/capture-stamps/recordingStamp.ts';
import React, { useState } from 'react';
import {
  Alert, View, Text, Pressable, StyleSheet,
  ActivityIndicator, Linking, Platform, useWindowDimensions,
} from 'react-native'; import { Modal } from './Modal.tsx';
import * as ImagePicker from 'expo-image-picker'; import { phonePicker } from '../../lib/media/phonePicker.ts';
import { Camera, Images } from 'lucide-react-native';
import { radius, space } from '../../theme/tokens.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { choice, sheet } from './formKit.tsx';
import { VideoStoryTrimSheet } from './VideoStoryTrimSheet.tsx';
import { CAPTURE_QUALITY } from '../../constants/mediaLimits.ts'; import { COMPATIBLE_LIBRARY_OPTIONS, normalizeForUpload } from '../../lib/media/normalizeUpload.ts'; import { spokenValue } from '../../lib/spokenValue.ts';

export interface MediaSourceSheetProps {
  recordingStamp?: boolean;
  visible: boolean;
  onClose: () => void;
  onResult: (asset: ImagePicker.ImagePickerAsset) => void;
  allowsVideo?: boolean;
  videoMaxDuration?: number;
  title?: string;
  /** When true the picker opens an in-picker crop editor after selection. */
  allowsEditing?: boolean;
  /** Aspect ratio [width, height] for the crop editor; only used when allowsEditing=true. */
  aspect?: [number, number];
  /**
   * When true, video picks are intercepted by a post-pick 9:16 crop-preview
   * sheet before being forwarded to onResult. Has no effect on image picks
   * or on web (file-input path). Replaces in-picker crop for video — keep
   * this in sync with the `effectiveAllowsEditing` guard below.
   */
  storyVideoTrim?: boolean;
}

export function MediaSourceSheet({
  visible,
  onClose,
  onResult,
  allowsVideo = true,
  videoMaxDuration = 60,
  title = 'Add media',
  allowsEditing = false,
  aspect,
  storyVideoTrim = false, recordingStamp = false,
}: MediaSourceSheetProps) {
  const [busy, setBusy] = useState<'camera' | 'library' | null>(null);
  const [cameraDenied, setCameraDenied] = useState(false);
  const [libraryDenied, setLibraryDenied] = useState(false);
  // Holds a video asset awaiting the post-pick 9:16 confirm step.
  const [pendingVideoAsset, setPendingVideoAsset] = useState<ImagePicker.ImagePickerAsset | null>(null);

  // Platform limitation: expo-image-picker's allowsEditing / aspect is silently
  // ignored for video assets on iOS (the OS controls video trimming separately).
  // When video picks are enabled we suppress the crop editor entirely — showing
  // a crop UI that does nothing for the picked asset would confuse users.
  // Callers that need cropping AND video support should either restrict
  // allowedTypes to ['images'] in their policy, or apply the crop post-pick.
  const effectiveAllowsEditing = allowsEditing && !allowsVideo;

  // ── Web file-input fallback ────────────────────────────────────────────────
  function pickViaFileInput() {
    const accept = allowsVideo ? 'image/*,video/*' : 'image/*';
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return;
      const uri = URL.createObjectURL(file);
      const isVideo = file.type.startsWith('video/');
      // Synthesise a minimal ImagePickerAsset so callers get a uniform type
      const synth: ImagePicker.ImagePickerAsset = {
        uri,
        mimeType: file.type,
        fileName: file.name,
        fileSize: file.size,
        width: 0,
        height: 0,
        type: isVideo ? 'video' : 'image',
        assetId: null,
        base64: null,
        exif: null,
        duration: null,
        pairedVideoAsset: undefined,
      } as unknown as ImagePicker.ImagePickerAsset;

      // Web: expo-av is unavailable so VideoStoryTrimSheet cannot render a
      // preview. Instead, show a lightweight Alert warning the user that their
      // video will be cropped to 9:16, giving them a chance to cancel and
      // pick a better-framed file.
      if (storyVideoTrim && isVideo) {
        Alert.alert(
          'Video will display in 9:16',
          'Stories are shown in portrait 9:16 format. Your video will be cropped to fit, and any content outside the center frame may be cut off.',
          [
            { text: 'Choose different file', style: 'cancel', onPress: () => URL.revokeObjectURL(uri) },
            { text: 'Post anyway', onPress: () => onResult(synth) },
          ],
        );
        return;
      }

      onResult(synth);
      onClose();
    };
    input.click();
  }

  // ── Camera ────────────────────────────────────────────────────────────────
  async function handleCamera() {
    setBusy('camera');
    setCameraDenied(false);
    try {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) {
        setCameraDenied(true);
        setBusy(null);
        return;
      }
      const mediaTypes: ImagePicker.MediaType[] = allowsVideo
        ? ['images', 'videos']
        : ['images'];
      const session = recordingStamp && allowsVideo ? await beginCaptureSession() : null;
      const result = await phonePicker(ImagePicker.launchCameraAsync({ exif: true,
        mediaTypes,
        quality: CAPTURE_QUALITY,
        videoMaxDuration: allowsVideo ? videoMaxDuration : undefined,
        allowsEditing: effectiveAllowsEditing,
        aspect: effectiveAllowsEditing ? aspect : undefined,
      }));
      const picked = result.canceled || !result.assets?.[0] ? null : await normalizeForUpload(result.assets[0]); setBusy(null); // re-encoded (HEIC → JPEG, oversize → fitted) while the sheet still shows busy
      bindCameraRecording(session, result.assets?.[0] ?? null, picked);
      if (!picked) return;
      deliverAsset(picked);
    } catch {
      setBusy(null);
    }
  }

  // ── Library ───────────────────────────────────────────────────────────────
  async function handleLibrary() {
    if (Platform.OS === 'web') {
      pickViaFileInput();
      onClose();
      return;
    }
    setBusy('library');
    setLibraryDenied(false);
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        setLibraryDenied(true);
        setBusy(null);
        return;
      }
      // iOS 14+: user granted access to a limited selection — offer to expand.
      if (Platform.OS === 'ios' && (perm as any).accessPrivileges === 'limited') {
        // Don't block the pick; just surface the upgrade option after.
        // We show the alert after the picker closes so it doesn't fight the sheet.
        setTimeout(() => {
          Alert.alert(
            'Limited photo access',
            'You\'ve given access to a limited set of photos. Expand your selection or grant full access in Settings.',
            [
              { text: 'Select more photos', onPress: () => ImagePicker.requestMediaLibraryPermissionsAsync().catch(() => {}) },
              { text: 'Allow full access', onPress: () => Linking.openSettings() },
              { text: 'Continue', style: 'cancel' },
            ],
          );
        }, 500);
      }
      const mediaTypes: ImagePicker.MediaType[] = allowsVideo
        ? ['images', 'videos']
        : ['images'];
      const result = await phonePicker(ImagePicker.launchImageLibraryAsync({ ...COMPATIBLE_LIBRARY_OPTIONS, // JPEG not HEIC, H.264 MP4 not HEVC, aspect ratio kept
        mediaTypes,
        allowsEditing: effectiveAllowsEditing,
        aspect: effectiveAllowsEditing ? aspect : undefined,
        quality: CAPTURE_QUALITY,
        videoMaxDuration: allowsVideo ? videoMaxDuration : undefined,
      }));
      const picked = result.canceled || !result.assets?.[0] ? null : await normalizeForUpload(result.assets[0]); setBusy(null); // re-encoded (HEIC → JPEG, oversize → fitted) while the sheet still shows busy
      if (!picked) return;
      deliverAsset(picked);
    } catch {
      setBusy(null);
    }
  }

  // ── Asset delivery (with optional post-pick video crop step) ─────────────
  /**
   * Route a picked asset to onResult.
   * If storyVideoTrim is enabled and the asset is a video, hold it in state
   * so VideoStoryTrimSheet can show the 9:16 preview before confirming.
   * Image assets and web picks always go straight through.
   */
  function deliverAsset(asset: ImagePicker.ImagePickerAsset) {
    const isVideo = asset.type === 'video' || (asset.mimeType ?? '').startsWith('video/');
    if (storyVideoTrim && isVideo && Platform.OS !== 'web') {
      // Keep the source sheet visible (so its scrim remains) and
      // show the trim preview on top — VideoStoryTrimSheet is a Modal inside it.
      setPendingVideoAsset(asset);
      return;
    }
    onResult(asset);
    onClose();
  }

  function handleTrimConfirm(asset: ImagePicker.ImagePickerAsset) {
    setPendingVideoAsset(null);
    onResult(asset);
    onClose();
  }

  function handleTrimReject() {
    // User wants to re-pick — dismiss the trim sheet but keep the source
    // sheet open so they can choose again immediately.
    setPendingVideoAsset(null);
  }

  function handleClose() {
    if (busy) return; // don't close while a picker is open
    setCameraDenied(false);
    setLibraryDenied(false);
    onClose();
  }

  const { width, fontScale } = useWindowDimensions();
  // Side by side as long as the words have room there.
  const stacked = width < 340 || fontScale > 1.3;
  const mediaLabel = allowsVideo ? 'photo or video' : 'photo';

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={handleClose}
    >
      <Pressable accessible={false} style={s.scrim} onPress={handleClose} />

      <View style={[sheet.body, s.sheet]}>
        <Text accessibilityRole="header" style={s.title}>{title}</Text>

        <View style={stacked ? s.tilesStacked : s.tiles}>
          {/* Camera: hidden on web (unreliable for desktop browsers) */}
          {Platform.OS !== 'web' && (
            <Pressable
              style={({ pressed }) => [s.tile, !stacked && s.beside, s.camera, pressed && choice.pressed]}
              onPress={cameraDenied ? () => { void Linking.openSettings(); } : handleCamera}
              disabled={!!busy}
              accessibilityRole="button"
              accessibilityLabel={cameraDenied ? 'Open camera settings' : `Take ${mediaLabel} with camera`} accessibilityValue={spokenValue(cameraDenied && 'Camera access denied')} accessibilityState={{ busy: busy === 'camera' }}
            >
              <View style={s.mark}>
                {busy === 'camera' ? (
                  <ActivityIndicator size="small" color={brand.paper} />
                ) : (
                  <Camera size={34} strokeWidth={2.1} color={brand.orange} />
                )}
              </View>
              <View style={s.words}>
                <Text style={[s.label, choice.textOn]}>Camera</Text>
                <Text style={[choice.small, choice.smallOn]}>
                  {cameraDenied
                    ? 'Camera access denied. Tap to open Settings'
                    : `Take a new ${mediaLabel}`}
                </Text>
                {cameraDenied && <Text style={s.settings}>Settings</Text>}
              </View>
            </Pressable>
          )}

          {/* Library */}
          <Pressable
            style={({ pressed }) => [s.tile, !stacked && s.beside, Platform.OS === 'web' && s.only, pressed && choice.pressed]}
            onPress={libraryDenied ? () => { void Linking.openSettings(); } : handleLibrary}
            disabled={!!busy}
            accessibilityRole="button"
            accessibilityLabel={libraryDenied ? 'Open library settings' : `Choose ${mediaLabel} from library`} accessibilityValue={spokenValue(libraryDenied && 'Library access denied')} accessibilityState={{ busy: busy === 'library' }}
          >
            <View style={s.mark}>
              {busy === 'library' ? (
                <ActivityIndicator size="small" color={brand.ink} />
              ) : (
                <Images size={34} strokeWidth={2.1} color={brand.ink} />
              )}
            </View>
            <View style={s.words}>
              <Text style={s.label}>
                {Platform.OS === 'web' ? 'Choose file' : 'Photo Library'}
              </Text>
              <Text style={[choice.small, Platform.OS === 'web' && s.onOrange]}>
                {libraryDenied
                  ? 'Library access denied. Tap to open Settings'
                  : Platform.OS === 'web'
                    ? `Select a ${mediaLabel} from your device`
                    : `Choose an existing ${mediaLabel}`}
              </Text>
              {libraryDenied && <Text style={s.settings}>Settings</Text>}
            </View>
          </Pressable>
        </View>

        {/* Cancel */}
        <Pressable
          style={({ pressed }) => [s.cancel, pressed && choice.pressed]}
          onPress={handleClose}
          disabled={!!busy}
          accessibilityRole="button"
          accessibilityLabel="Cancel" accessibilityState={{ disabled: !!busy }}
        >
          <Text style={sheet.secondText}>Cancel</Text>
        </Pressable>
      </View>

      {/* Post-pick 9:16 crop-preview for story videos. Inside, and drawn only while open: iOS shows no sheet beside an open one. */}
      {pendingVideoAsset ? <VideoStoryTrimSheet visible asset={pendingVideoAsset} onConfirm={handleTrimConfirm} onReject={handleTrimReject} /> : null}
    </Modal>
  );
}

const s = StyleSheet.create({
  scrim: { ...sheet.shade, position: 'relative', flex: 1, marginBottom: -corner.card },
  sheet: { paddingHorizontal: 20 },
  title: { ...sheet.title, flex: undefined, marginBottom: space.lg },
  tiles: { flexDirection: 'row', gap: space.sm },
  tilesStacked: { gap: space.sm },
  tile: { minHeight: 176, borderRadius: corner.tile, backgroundColor: brand.soft, padding: 18, justifyContent: 'space-between', gap: space.lg },
  beside: { flex: 1 },
  camera: { backgroundColor: brand.ink },
  // The one way in on the web is the main one.
  only: { backgroundColor: brand.orange },
  mark: { minHeight: 36, alignSelf: 'flex-start', justifyContent: 'center' },
  words: { gap: 3 },
  label: { ...voice.card, color: brand.ink },
  onOrange: { color: brand.ink },
  settings: {
    alignSelf: 'flex-start', marginTop: space.sm, overflow: 'hidden', borderRadius: radius.pill, backgroundColor: brand.paper,
    paddingHorizontal: 14, paddingVertical: 7, fontSize: 14, lineHeight: 18, fontWeight: '800', color: brand.ink,
  },
  cancel: { minHeight: 52, marginTop: space.md, marginBottom: space.xl, alignItems: 'center', justifyContent: 'center' },
});
