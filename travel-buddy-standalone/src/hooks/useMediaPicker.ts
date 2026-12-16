/**
 * useMediaPicker — lightweight hook that presents a "Take Photo / Choose from
 * Library" chooser before launching expo-image-picker.
 *
 * On native:  shows a native Alert with three options.
 * On web:     opens the system file picker directly from the user gesture.
 *
 * Usage:
 *   const { pickMedia } = useMediaPicker();
 *   const assets = await pickMedia({ title: 'Add photo' });
 *   if (assets) { ... }
 *
 * Every existing caller that previously called launchImageLibraryAsync
 * directly should switch to pickMedia() so users always get the
 * platform-appropriate picker.
 */
import { beginCaptureSession, bindCameraRecording } from '../features/capture-stamps/recordingStamp.ts';
import { useCallback } from 'react';
import { Alert, Linking, Platform } from 'react-native';
import { browserPickedFile } from '../lib/media/browserPickedFile';
import * as ImagePicker from 'expo-image-picker';
import { CAPTURE_QUALITY } from '../constants/mediaLimits.ts';
import { COMPATIBLE_LIBRARY_OPTIONS, normalizeAllForUpload } from '../lib/media/normalizeUpload.ts';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface UseMediaPickerOptions {
  recordingStamp?: boolean;
  /** Alert/sheet title. Default: "Add photo" */
  title?: string;
  /** Media types to allow. Default: ['images'] */
  mediaTypes?: ImagePicker.MediaType[];
  /** Open an in-picker crop editor after selection. Default: false */
  allowsEditing?: boolean;
  /** Aspect ratio [w, h] for the crop editor (only when allowsEditing=true). */
  aspect?: [number, number];
  /** Output quality 0–1. Default: CAPTURE_QUALITY (shared across all pickers). */
  quality?: number;
  /** Allow picking multiple items from the library. Default: false */
  allowsMultipleSelection?: boolean;
  /** Max items when allowsMultipleSelection=true. */
  selectionLimit?: number;
  /** Max video duration in seconds. Default: 60 */
  videoMaxDuration?: number;
}

export interface UseMediaPickerReturn {
  /**
   * Show the Take Photo / Choose from Library chooser, then launch the
   * appropriate picker. Returns an array of assets (≥1) on success, or
   * null if the user cancelled or permission was denied.
   */
  pickMedia: (options?: UseMediaPickerOptions) => Promise<ImagePicker.ImagePickerAsset[] | null>;
}

// ---------------------------------------------------------------------------
// Web file-input fallback
// ---------------------------------------------------------------------------

function pickViaFileInputWeb(
  accept: string,
  allowsMultipleSelection: boolean,
  limit?: number,
): Promise<ImagePicker.ImagePickerAsset[] | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    if (allowsMultipleSelection) input.multiple = true;

    let settled = false;
    const settle = (v: ImagePicker.ImagePickerAsset[] | null) => {
      if (settled) return;
      settled = true;
      resolve(v);
    };

    let picking = false;
    input.onchange = async () => {
      picking = true;
      const selected = Array.from(input.files ?? []);
      const files = limit && limit > 0 ? selected.slice(0, limit) : selected;
      if (!files.length) { settle(null); return; }
      const assets: ImagePicker.ImagePickerAsset[] = [];
      try {
        for (const file of files) assets.push(await browserPickedFile(file));
        settle(assets);
      } catch (error) {
        for (const asset of assets) URL.revokeObjectURL(asset.uri);
        window.alert(error instanceof Error ? error.message : 'Could not prepare this file. Choose another file.');
        settle(null);
      }
    };
    input.oncancel = () => settle(null);
    // Fallback: focus-based cancel detection for browsers that don't fire oncancel
    const onFocus = () => {
      window.removeEventListener('focus', onFocus);
      setTimeout(() => { if (!settled && !picking) settle(null); }, 500);
    };
    window.addEventListener('focus', onFocus, { once: true });

    input.click();
  });
}

// ---------------------------------------------------------------------------
// Permission helpers
// ---------------------------------------------------------------------------

async function requestCamera(): Promise<boolean> {
  const perm = await ImagePicker.requestCameraPermissionsAsync();
  if (!perm.granted) {
    if (!perm.canAskAgain) {
      Alert.alert(
        'Camera access blocked',
        'Open Settings to enable camera access.',
        [
          { text: 'Open Settings', onPress: () => Linking.openSettings() },
          { text: 'Cancel', style: 'cancel' },
        ],
      );
    } else {
      Alert.alert(
        'Camera access required',
        'Enable camera access in Settings to take photos.',
        [
          { text: 'Open Settings', onPress: () => Linking.openSettings() },
          { text: 'Cancel', style: 'cancel' },
        ],
      );
    }
    return false;
  }
  return true;
}

async function requestLibrary(): Promise<boolean> {
  const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!perm.granted) {
    if (!perm.canAskAgain) {
      Alert.alert(
        'Photo access blocked',
        'Open Settings to enable photo library access.',
        [
          { text: 'Open Settings', onPress: () => Linking.openSettings() },
          { text: 'Cancel', style: 'cancel' },
        ],
      );
    } else {
      Alert.alert(
        'Photo access required',
        'Enable photo library access in Settings to choose photos.',
        [
          { text: 'Open Settings', onPress: () => Linking.openSettings() },
          { text: 'Cancel', style: 'cancel' },
        ],
      );
    }
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useMediaPicker(): UseMediaPickerReturn {
  const pickMedia = useCallback(
    async (options: UseMediaPickerOptions = {}): Promise<ImagePicker.ImagePickerAsset[] | null> => {
      const {
        title = 'Add photo',
        mediaTypes = ['images'],
        allowsEditing = false,
        aspect,
        quality = CAPTURE_QUALITY,
        allowsMultipleSelection = false,
        selectionLimit,
        videoMaxDuration = 60,
      } = options;

      const hasVideo = mediaTypes.includes('videos' as ImagePicker.MediaType);
      const accept = hasVideo ? 'image/*,video/*' : 'image/*';

      // ── Web path ────────────────────────────────────────────────────────────
      if (Platform.OS === 'web') {
        // Open the OS picker in the click handler. React Native Web's Alert has no button implementation.
        return pickViaFileInputWeb(accept, allowsMultipleSelection, selectionLimit);
      }

      // ── Native path ─────────────────────────────────────────────────────────
      return new Promise((resolve) => {
        const launchCamera = async () => {
          const ok = await requestCamera();
          if (!ok) { resolve(null); return; }
          const session = options.recordingStamp && hasVideo ? await beginCaptureSession() : null;
          const result = await ImagePicker.launchCameraAsync({ exif: true,
            mediaTypes,
            allowsEditing,
            aspect,
            quality,
            videoMaxDuration,
          });
          // Every pick leaves here uploadable: HEIC → JPEG, oversize photos fitted without distortion, .mov labelled QuickTime.
          const picked = result.canceled ? null : await normalizeAllForUpload(result.assets);
          bindCameraRecording(session, result.assets?.[0] ?? null, picked?.[0] ?? null);
          resolve(picked);
        };

        const launchLibrary = async () => {
          const ok = await requestLibrary();
          if (!ok) { resolve(null); return; }
          const result = await ImagePicker.launchImageLibraryAsync({
            ...COMPATIBLE_LIBRARY_OPTIONS, // JPEG not HEIC, H.264 MP4 not HEVC — from iOS itself, aspect ratio kept
            mediaTypes,
            allowsEditing,
            aspect,
            quality,
            allowsMultipleSelection,
            selectionLimit,
            videoMaxDuration,
          });
          // Every pick leaves here uploadable: HEIC → JPEG, oversize photos fitted without distortion, .mov labelled QuickTime.
          resolve(result.canceled ? null : await normalizeAllForUpload(result.assets));
        };

        Alert.alert(title, undefined, [
          { text: 'Take Photo', onPress: launchCamera },
          { text: 'Choose from Library', onPress: launchLibrary },
          { text: 'Cancel', style: 'cancel', onPress: () => resolve(null) },
        ]);
      });
    },
    [],
  );

  return { pickMedia };
}
