/**
 * Call device permissions — mic and camera checks used before starting or
 * accepting calls (spec §21). Mic is required for any call; a camera denial
 * must never block voice-only calling.
 */
import { Alert, Linking, Platform } from 'react-native';
import { Audio } from 'expo-av';
import * as ImagePicker from 'expo-image-picker'; import { tr } from '../i18n/index.ts';

export interface PermissionOutcome {
  granted: boolean;
  canAskAgain: boolean;
}

export async function requestMicPermission(): Promise<PermissionOutcome> {
  if (Platform.OS === 'web') return { granted: true, canAskAgain: true };
  try {
    const res = await Audio.requestPermissionsAsync();
    return { granted: res.granted, canAskAgain: res.canAskAgain ?? true };
  } catch {
    return { granted: false, canAskAgain: false };
  }
}

export async function requestCameraPermission(): Promise<PermissionOutcome> {
  if (Platform.OS === 'web') return { granted: true, canAskAgain: true };
  try {
    const res = await ImagePicker.requestCameraPermissionsAsync();
    return { granted: res.granted, canAskAgain: res.canAskAgain ?? true };
  } catch {
    return { granted: false, canAskAgain: false };
  }
}

function openSettingsSupported(): boolean {
  return Platform.OS === 'ios' || Platform.OS === 'android';
}

/** Explain a mic denial. Calls cannot proceed without the microphone. */
export function showMicDeniedAlert(): void {
  const buttons: { text: string; onPress?: () => void; style?: 'cancel' }[] = [
    { text: tr('common.ok'), style: 'cancel' },
  ];
  if (openSettingsSupported()) {
    buttons.push({ text: tr('common.openSettings'), onPress: () => { Linking.openSettings().catch(() => {}); } });
  }
  Alert.alert(
    tr('calls.microphoneNeeded'),
    tr('calls.callsNeedMicrophoneAccessEnableMicrophone'),
    buttons,
  );
}

/**
 * Gate a call attempt on device permissions.
 * Returns null when the call cannot proceed (mic denied), otherwise the
 * call type to use — a camera denial downgrades video to voice with consent.
 */
export async function ensureCallMediaPermissions(
  requested: 'voice' | 'video',
  current: () => boolean = () => true,
): Promise<'voice' | 'video' | null> {
  if (!current()) return null;
  const mic = await requestMicPermission();
  if (!current()) return null;
  if (!mic.granted) {
    showMicDeniedAlert();
    return null;
  }
  if (requested === 'voice') return 'voice';
  const cam = await requestCameraPermission();
  if (!current()) return null;
  if (cam.granted) return 'video';
  // Camera denied → voice-only is still allowed (spec §21).
  return await new Promise<'voice' | null>((resolve) => {
    Alert.alert(
      tr('calls.cameraUnavailable'),
      tr('calls.cameraPermissionOffSoVideoIsntAvailable'),
      [
        { text: tr('common.cancel'), style: 'cancel', onPress: () => resolve(null) },
        { text: tr('calls.callWithoutVideo'), onPress: () => resolve(current() ? 'voice' : null) },
      ],
      { cancelable: true, onDismiss: () => resolve(null) },
    );
  });
}
