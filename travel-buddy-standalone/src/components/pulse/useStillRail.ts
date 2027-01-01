import { useEffect, useState } from 'react';
import { AccessibilityInfo, Platform } from 'react-native';
import { useReducedMotionSetting } from '../../features/wall/hooks/useReducedMotionSetting.ts';

/**
 * True where nothing may move by itself: with "reduce motion" set, and with a screen reader on, which would lose its
 * place on a rail that drifts away under it. A browser cannot tell whether there is a reader and always answers yes, so
 * there only the first counts, and the rail rests as soon as the focus is on it.
 */
export function useStillRail(): boolean {
  const reduced = useReducedMotionSetting();
  const [reader, setReader] = useState(false);
  useEffect(() => {
    if (Platform.OS === 'web') return;
    let mounted = true;
    void Promise.resolve(AccessibilityInfo.isScreenReaderEnabled?.()).then(on => { if (mounted) setReader(on === true); }).catch(() => {});
    const listener = AccessibilityInfo.addEventListener('screenReaderChanged', setReader);
    return () => { mounted = false; listener?.remove?.(); };
  }, []);
  return reduced || reader;
}
