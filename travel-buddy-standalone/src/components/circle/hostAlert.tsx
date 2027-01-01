/**
 * The state of a call for help to the host, held above the screen that makes it: the
 * check-in buttons come and go with the state of the Circle screen.
 *
 * The last failure stays on the screen as text until the person dismisses it or a later
 * call succeeds. A dialog alone can be lost: Android closes the one before it, unread,
 * when another opens.
 */
import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, AppState, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { ANONYMOUS_VIEWER, onDiscoveryScopeChange } from '../../services/discoveryViewerScope.ts';
import { currentAccountKey, onObservedLoginChange } from '../../services/observedOwnerSnapshot.ts';
import { brand, corner, voice } from '../../theme/brand.ts'; import { circle } from './circleLook.ts';
import type { NeedHelpFailureCopy } from './needHelpCopy.ts';

/** `again` sends the alert once more, where that can help. */
type Failure = NeedHelpFailureCopy & { again?: () => void };

/** `isCovered`: whether the text would be out of sight now. */
export function useHostAlert(isCovered: () => boolean) {
  const covered = useRef(isCovered);
  useLayoutEffect(() => { covered.current = isCovered; }, [isCovered]);
  /** One alert at a time, whichever button sends it. */
  const pending = useRef(false);
  const [alerting, setAlerting] = useState(false);
  const [failure, setFailure] = useState<(Failure & { account: string }) | null>(null);

  // The text belongs to the account that called for help. A failed token refresh does not end it.
  useLayoutEffect(() => {
    if (!failure) return;
    const check = () => { if (currentAccountKey() !== failure.account) setFailure(null); };
    const stops = [onDiscoveryScopeChange(check), onObservedLoginChange(check)];
    check();
    return () => stops.forEach(stop => stop());
  }, [failure]);

  /** Keeps the failure on the screen. Returns false where a dialog has to tell it: out of sight, or signed out. */
  const showFailure = useCallback((next: Failure): boolean => {
    const account = currentAccountKey();
    if (account === undefined || account === ANONYMOUS_VIEWER) return false;
    setFailure({ ...next, account });
    if (covered.current() || AppState.currentState === 'background') return false;
    if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(`${next.title}. ${next.body}`);
    return true;
  }, []);
  const clearFailure = useCallback(() => setFailure(null), []);

  return useMemo(
    () => ({ pending, alerting, setAlerting, failure, showFailure, clearFailure }),
    [alerting, failure, showFailure, clearFailure],
  );
}

export type HostAlert = ReturnType<typeof useHostAlert>;

export function HostAlertFailure({ hostAlert, onSafeReturn, bottomInset }: {
  hostAlert: HostAlert;
  onSafeReturn: () => void;
  bottomInset: number;
}) {
  const { failure, alerting, clearFailure } = hostAlert;
  if (!failure) return null;
  return (
    <View style={[s.wrap, { paddingBottom: bottomInset }]} testID="circle-help-failure">
      <ScrollView style={s.scroll}>
        <Text accessibilityRole="alert" accessibilityLiveRegion="assertive" style={s.body}>
          <Text style={s.title}>{failure.title}</Text>
          {`\n${failure.body}`}
        </Text>
      </ScrollView>
      <View style={s.row}>
        {failure.again ? (
          <Pressable
            style={({ pressed }) => [s.btn, pressed && circle.pressed]}
            onPress={() => { failure.again?.(); }}
            disabled={alerting}
            accessibilityRole="button"
            accessibilityLabel={alerting ? 'Alerting the host' : 'Try Again'}
            accessibilityState={{ busy: alerting, disabled: alerting }}
          >
            <Text style={s.btnText}>{alerting ? 'Alerting the host…' : 'Try Again'}</Text>
          </Pressable>
        ) : null}
        <Pressable style={({ pressed }) => [s.btn, pressed && circle.pressed]} onPress={onSafeReturn} accessibilityRole="button" accessibilityLabel="Open Safe Return">
          <Text style={s.btnText}>Open Safe Return</Text>
        </Pressable>
        <Pressable style={({ pressed }) => [s.btn, pressed && circle.pressed]} onPress={clearFailure} accessibilityRole="button" accessibilityLabel="Dismiss">
          <Text style={s.btnText}>Dismiss</Text>
        </Pressable>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  // Large text scrolls, so that the buttons stay in reach.
  wrap: { maxHeight: '60%', gap: 14, paddingHorizontal: 20, paddingTop: 20, backgroundColor: '#FDE3E1', borderTopLeftRadius: corner.card, borderTopRightRadius: corner.card },
  scroll: { flexGrow: 0, flexShrink: 1 },
  title: { ...voice.card, color: '#B71C1C' },
  body: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.ink },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  btn: { minHeight: 48, justifyContent: 'center', paddingHorizontal: 18, borderRadius: 24, backgroundColor: brand.paper },
  btnText: { ...circle.quietActText, color: '#B71C1C' },
});
