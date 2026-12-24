import React, { useCallback, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useSession } from '../../context/SessionContext.tsx';
import { supabase } from '../../lib/supabase.ts';
import { memoryOwnerSessionId } from '../../services/memoryOwnerRequest.ts';
import {
  readMemoryDoNotResurface, writeMemoryDoNotResurface,
  type MemoryResurfacingRequest, type MemoryResurfacingResult,
} from '../../services/memoryResurfacingControls.ts';
import { color, radius, space, type as typography } from '../../theme/tokens.ts'; import { tr } from '../../i18n/index.ts';

interface Props { ownerId: string; memoryId: string }

export function MemoryResurfacingControl({ ownerId, memoryId }: Props) {
  const { userId } = useSession();
  const target = useRef({ ownerId, memoryId, userId });
  target.current = { ownerId, memoryId, userId };
  const isTargetCurrent = useCallback(() => target.current.ownerId === ownerId
    && target.current.memoryId === memoryId && target.current.userId === ownerId, [ownerId, memoryId]);
  if (!userId || userId !== ownerId) return null;
  return <OwnerControl key={`${ownerId}:${memoryId}`} ownerId={ownerId} memoryId={memoryId} isTargetCurrent={isTargetCurrent} />;
}

function OwnerControl({ ownerId, memoryId, isTargetCurrent }: Props & { isTargetCurrent: () => boolean }) {
  'use no memo'; const scopeRef = useRef<MemoryResurfacingRequest | null>(null);
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(true);
  const [result, setResult] = useState<MemoryResurfacingResult | null>(null);
  const [attempt, setAttempt] = useState(0);

  const run = useCallback(async (scope: MemoryResurfacingRequest, on?: boolean) => {
    if (busyRef.current || scopeRef.current !== scope || !scope.isCurrent()) return;
    busyRef.current = true; setBusy(true); setResult(null);
    const next = on === undefined ? await readMemoryDoNotResurface(scope) : await writeMemoryDoNotResurface(scope, on);
    if (scopeRef.current !== scope || !scope.isCurrent()) return;
    busyRef.current = false; setBusy(false); setResult(next);
  }, []);

  useFocusEffect(useCallback(() => {
    const controller = new AbortController();
    let active = true;
    let capturedSession: string | null = null;
    scopeRef.current = null; busyRef.current = false; setBusy(true); setResult(null);
    const current = () => active && !controller.signal.aborted && isTargetCurrent();
    const invalidateSession = () => {
      if (!current()) return;
      controller.abort(); scopeRef.current = null; busyRef.current = false;
      setBusy(false); setResult({ ok: false, kind: 'unauthenticated', pending: null });
    };
    const timer = setTimeout(() => {
      if (!current() || capturedSession !== null) return;
      controller.abort(); setBusy(false); setResult({ ok: false, kind: 'unavailable', pending: null });
    }, 15000);
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (!current()) return;
      const sessionId = memoryOwnerSessionId(session?.access_token);
      if (event === 'SIGNED_OUT' || session?.user.id !== ownerId || !sessionId
        || (capturedSession !== null && capturedSession !== sessionId)
        || (capturedSession === null && event !== 'INITIAL_SESSION')) {
        clearTimeout(timer); invalidateSession(); return;
      }
      if (capturedSession !== null) return;
      capturedSession = sessionId;
      clearTimeout(timer);
      const scope: MemoryResurfacingRequest = { ownerId, memoryId, sessionId, signal: controller.signal,
        isCurrent: current, acceptsSession: next => next === sessionId, invalidateSession };
      scopeRef.current = scope;
      void Promise.resolve().then(() => run(scope));
    });
    return () => {
      active = false; controller.abort(); clearTimeout(timer); subscription.unsubscribe();
      scopeRef.current = null; busyRef.current = false; setBusy(false); setResult(null);
    };
  }, [ownerId, memoryId, isTargetCurrent, run, attempt]));

  const pending = result?.pending ?? null;
  const known = result?.ok === true ? result : null;
  const terminal = result && !result.ok && ['feature_disabled', 'not_found', 'unauthenticated', 'cancelled', 'conflict'].includes(result.kind);
  const retry = () => {
    if (busyRef.current || terminal) return;
    const scope = scopeRef.current;
    if (!scope) { setAttempt(value => value + 1); return; }
    void run(scope, pending?.on);
  };
  let message = tr('memories.returnMemoryCheckSetting');
  if (busy) message = tr('memories.checkingResurfacingSetting');
  else if (result && !result.ok) {
    message = result.kind === 'feature_disabled' ? tr('memories.thisSettingNotAvailableYet')
      : result.kind === 'not_found' ? tr('memories.thisMemoryNoLongerAvailable')
      : result.kind === 'unauthenticated' ? tr('memories.yourSessionChangedReopenMemory')
      : result.kind === 'conflict' ? tr('memories.thisChangeConflictsEarlierOperation')
      : tr('memories.theCurrentSettingCouldNotConfirmed');
  }
  return (
    <View style={styles.container} testID="memory-resurfacing-control">
      <Text style={styles.title}>{tr('memories.doNotResurface')}</Text>
      <Text style={styles.explanation}>{tr('memories.keepMemoryLibraryStopProactiveResurfacing')}</Text>
      {known && !busy ? <Text style={styles.status}>{known.on ? tr('memories.lastCheckedOn') : tr('memories.lastCheckedOff')}</Text> : <Text style={styles.status} accessibilityLiveRegion="polite">{message}</Text>}
      {known?.intentMatched === false ? <Text style={styles.status}>{tr('memories.theCurrentSettingDiffersFromChangeReview')}</Text> : null}
      {pending && !busy ? <Text style={styles.status}>{pending.acknowledged
        ? tr('memories.theChangeAcknowledgedCurrentSetting')
        : tr('memories.thePreviousChangeUnconfirmedRetryBefore')}</Text> : null}
      {known && !pending && !busy ? (
        <Pressable style={styles.button} accessibilityRole="switch" accessibilityLabel={tr('memories.doNotResurface')}
          accessibilityState={{ checked: known.on, disabled: busy }}
          onPress={() => { const scope = scopeRef.current; if (scope) void run(scope, !known.on); }}>
          <Text style={styles.buttonText}>{known.on ? tr('common.turnOff') : tr('common.turnOn')}</Text>
        </Pressable>
      ) : null}
      {!busy && result && !terminal && (pending || !result.ok) ? (
        <Pressable style={styles.button} accessibilityRole="button" onPress={retry}>
          <Text style={styles.buttonText}>{pending ? pending.acknowledged ? tr('memories.checkSetting') : tr('memories.retryChange') : tr('common.retry')}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { marginTop: space.lg, padding: space.lg, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, gap: space.sm },
  title: { ...typography.bodyStrong, color: color.ink },
  explanation: { ...typography.small, color: color.mute },
  status: { ...typography.small, color: color.ink },
  button: { minHeight: 44, paddingHorizontal: space.lg, justifyContent: 'center', alignSelf: 'flex-start', backgroundColor: color.deep, borderRadius: radius.sm },
  buttonText: { ...typography.bodyStrong, color: color.onInk },
});
