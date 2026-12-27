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
import React, { useLayoutEffect, useRef, useState } from 'react'; import { showAlert } from '../../../lib/showAlert.ts';
import { captureObservedOwnerSnapshot } from '../../../services/observedOwnerSnapshot.ts';
import { Alert, Pressable, Text, ActivityIndicator, StyleSheet } from 'react-native';
import { ALREADY_ACCEPTED_TITLE, wasAlreadyAccepted } from './alreadyAccepted.ts'; import { cancelMessageRequest } from '../../../services/messaging.ts'; import { useTelegraphTheme, type TelegraphPalette } from '../theme/telegraphTheme.ts';

export interface CancelRequestButtonProps {
  requestId: string;
  refreshing?: boolean;
  onCancelled: () => void | Promise<unknown>; // a returned promise (the screen's status reread) keeps the control pending
  onRecheck?: () => void | Promise<unknown>;
  isCurrent?: () => boolean;
}

export function CancelRequestButton({ requestId, refreshing = false, onCancelled, onRecheck, isCurrent }: CancelRequestButtonProps) {
  const [busy, setBusy] = useState(false);
  const { palette, styles: s } = useTelegraphTheme(makeStyles);
  const prompt = useRef<{ refreshed: boolean } | null>(null);
  const running = useRef<symbol | null>(null);
  useLayoutEffect(() => {
    setBusy(false);
    return () => { prompt.current = running.current = null; };
  }, [requestId]);

  // A foreground or realtime read can supersede the first reread. Until the
  // newest one settles, the last known request cannot authorize another tap.
  const pending = busy || refreshing;
  useLayoutEffect(() => {
    if (refreshing && prompt.current) prompt.current.refreshed = true;
  }, [refreshing]);

  function ask() {
    if (pending || running.current || isCurrent?.() === false) return;
    const owner = captureObservedOwnerSnapshot();
    if (!owner?.isCurrent()) return;
    const question = { refreshed: false };
    prompt.current = question;
    async function confirm() {
      if (prompt.current !== question || isCurrent?.() === false || !owner?.isCurrent() || running.current) return;
      prompt.current = null;
      if (question.refreshed) {
        showAlert('Check request status', 'The app started checking this request again. No cancellation was sent. If the request is still pending, tap Cancel again.');
        return;
      }
      const key = Symbol();
      running.current = key;
      setBusy(true);
      const result = await cancelMessageRequest(requestId).catch(() => null);
      // Their acceptance, read first, takes the banner away with this button. The refusal is still said while the
      // page is open; only the banner that is still there asks for another read.
      const next = owner.isCurrent() && isCurrent?.() !== false ? say(result) : undefined;
      if (running.current !== key) return;
      try {
        await next?.();
      } catch {
        // The request page owns the read error and its explicit Retry action.
      } finally {
        if (running.current === key) {
          running.current = null;
          setBusy(false);
        }
      }
    }
    /** Says what the server refused, and returns the read that a banner still on the page needs. */
    function say(result: Awaited<ReturnType<typeof cancelMessageRequest>> | null) {
      if (result?.ok && result.data?.requestId === requestId && result.data.status === 'cancelled') {
        return onCancelled;
      }
      if (wasAlreadyAccepted(result)) {
        showAlert(ALREADY_ACCEPTED_TITLE, 'They accepted your request before it was cancelled.');
        return onCancelled;
      }
      if (result && !result.ok && result.errorKind === 'invalid_payload'
        && /^Request is already (accepted|declined)$/.test(result.message ?? '')) {
        showAlert('Already answered', 'They responded to your request before it was cancelled.');
        return onCancelled;
      }
      if (result && !result.ok && result.errorKind === 'invalid_payload'
        && ['Request is no longer pending','Request is already cancelled'].includes(result.message ?? '')) {
        showAlert('Request closed', 'This request is no longer pending.');
        return onCancelled;
      }
      showAlert('Cancellation not confirmed', 'Check the latest request status before trying again.');
      return onRecheck;
    }
    Alert.alert('Cancel request?', 'Your message request will be withdrawn from their requests.', [
      { text: 'Keep waiting', style: 'cancel', onPress: () => { if (prompt.current === question) prompt.current = null; } },
      { text: 'Cancel request', style: 'destructive', onPress: () => { void confirm(); } },
    ]);
  }

  return (
    <Pressable
      style={s.btn}
      disabled={pending}
      accessibilityState={{ disabled: pending, busy: pending }}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel="Cancel message request"
      testID="telegraph-cancel-request"
      onPress={ask}
    >
      {pending ? <ActivityIndicator size="small" color={amberFor(palette)} /> : <Text style={s.label}>Cancel</Text>}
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
