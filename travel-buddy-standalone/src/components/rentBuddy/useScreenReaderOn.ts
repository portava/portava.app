import { useEffect, useState } from 'react';
import { AccessibilityInfo, Platform } from 'react-native';

/** Whether VoiceOver or TalkBack is on. A browser never says so: React Native for the web answers "yes" to everybody. */
export function useScreenReaderOn(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (Platform.OS === 'web') return;
    let mounted = true;
    AccessibilityInfo.isScreenReaderEnabled().then(value => { if (mounted) setOn(value); }).catch(() => {});
    const changes = AccessibilityInfo.addEventListener('screenReaderChanged', setOn);
    return () => { mounted = false; changes?.remove?.(); };
  }, []);
  return on;
}
