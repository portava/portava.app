import { useEffect, useReducer, useRef } from 'react';
import { AccessibilityInfo, Platform } from 'react-native';

/**
 * Each submission is an event, including when validation returns the exact
 * same text synchronously. Use attempt as the alert key so an unchanged
 * message is reinserted for Android and web. Only iOS needs explicit speech.
 */
export function useAuthAnnouncement(message: string | null | undefined) {
  const [attempt, beginAttempt] = useReducer((value: number) => value + 1, 0);
  const last = useRef<{ attempt: number; message: string } | null>(null);
  useEffect(() => {
    if (!message || Platform.OS !== 'ios') return;
    if (last.current?.attempt === attempt && last.current.message === message) return;
    last.current = { attempt, message };
    try {
      AccessibilityInfo.announceForAccessibility(message);
    } catch {
      // The visible alert remains accessible if the native bridge is unavailable.
    }
  }, [attempt, message]);
  return { attempt, beginAttempt };
}
