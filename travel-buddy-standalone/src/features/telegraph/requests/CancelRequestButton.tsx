/**
 * Telegraph WP-08 / TEL-F03 — the sender withdraws a pending message request.
 *
 * Shown on the sender's "Waiting for reply" banner, the one place the sender
 * sees a pending request. `POST /api/message-requests/:id/cancel` is the
 * authority: it lets only the sender cancel, only while `pending`, and moves
 * the state with a compare-and-swap so an accept that lands first wins. The
 * button asks once, then reports what the server said:
 *
 *   - cancelled → `onCancelled()` (the caller re-reads the request status, so
 *     the banner disappears because the SERVER says nothing is pending, not
 *     because this button assumed it);
 *   - "no longer pending" (they accepted or declined meanwhile) → said, and
 *     the caller re-reads too, so the screen shows the real state;
 *   - uncertain outcome → ask the parent to reconcile, without claiming success.
 */
import React, { useLayoutEffect, useRef, useState } from 'react';
import { captureObservedOwnerSnapshot } from '../../../services/observedOwnerSnapshot.ts';
import { Alert, Pressable, Text, ActivityIndicator, StyleSheet } from 'react-native';
import { cancelMessageRequest } from '../../../services/messaging.ts'; import { useTelegraphTheme, type TelegraphPalette } from '../theme/telegraphTheme.ts';

export interface CancelRequestButtonProps {
  requestId: string;
  onCancelled: () => void;
  onRecheck?: () => void;
  isCurrent?: () => boolean;
}

export function CancelRequestButton({ requestId, onCancelled, onRecheck, isCurrent }: CancelRequestButtonProps) {
  const [busy, setBusy] = useState(false);
  const { palette, styles: s } = useTelegraphTheme(makeStyles);
  const prompt = useRef<symbol | null>(null);
  const running = useRef<symbol | null>(null);
  useLayoutEffect(() => {
    setBusy(false);
    return () => { prompt.current = running.current = null; };
  }, [requestId]);

  function ask() {
    if (running.current || isCurrent?.() === false) return;
    const owner = captureObservedOwnerSnapshot();
    if (!owner?.isCurrent()) return;
    const key = Symbol();
    prompt.current = key;
    async function confirm() {
      if (prompt.current !== key || isCurrent?.() === false || !owner?.isCurrent() || running.current) return;
      prompt.current = null;
      running.current = key;
      setBusy(true);
      const result = await cancelMessageRequest(requestId).catch(() => null);
      if (running.current !== key) return;
      running.current = null;
      setBusy(false);
      if (!owner.isCurrent() || isCurrent?.() === false) return;
      if (result?.ok && result.data?.requestId === requestId && result.data.status === 'cancelled') {
        onCancelled();
        return;
      }
      if (result && !result.ok && result.errorKind === 'invalid_payload'
        && /^Request is already (accepted|declined)$/.test(result.message ?? '')) {
        Alert.alert('Already answered', 'They responded to your request before it was cancelled.');
        onCancelled();
        return;
      }
      if (result && !result.ok && result.errorKind === 'invalid_payload'
        && ['Request is no longer pending','Request is already cancelled'].includes(result.message ?? '')) {
        Alert.alert('Request closed', 'This request is no longer pending.');
        onCancelled();
        return;
      }
      Alert.alert('Cancellation not confirmed', 'Check the latest request status before trying again.');
      onRecheck?.();
    }
    Alert.alert('Cancel request?', 'Your message request will be withdrawn from their requests.', [
      { text: 'Keep waiting', style: 'cancel', onPress: () => { if (prompt.current === key) prompt.current = null; } },
      { text: 'Cancel request', style: 'destructive', onPress: () => { void confirm(); } },
    ]);
  }

  return (
    <Pressable
      style={s.btn}
      disabled={busy}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel="Cancel message request"
      testID="telegraph-cancel-request"
      onPress={ask}
    >
      {busy ? <ActivityIndicator size="small" color={amberFor(palette)} /> : <Text style={s.label}>Cancel</Text>}
    </Pressable>
  );
}

// Same amber as the banner it sits in (app/messages/[id].tsx `waitingBanner`), per scheme (census T123).
const amberFor = (p: TelegraphPalette) => (p.scheme === 'dark' ? '#F2C66D' : '#92400E');
const makeStyles = (p: TelegraphPalette) => StyleSheet.create({
  btn: { marginLeft: 'auto', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, borderWidth: 1, borderColor: amberFor(p) },
  label: { fontSize: 12, fontWeight: '700', color: amberFor(p) },
});

export default CancelRequestButton;
