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
import { color, radius, type as t } from '../../theme/tokens.ts';
import type { NeedHelpFailureCopy } from './needHelpCopy.ts'; import { tr, titleThen } from '../../i18n/index.ts';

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
    if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(titleThen(next.title, next.body));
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
            style={s.btn}
            onPress={() => { failure.again?.(); }}
            disabled={alerting}
            accessibilityRole="button"
            accessibilityLabel={alerting ? tr('circle.alertingTheHost') : tr('common.tryAgain2')}
            accessibilityState={{ busy: alerting, disabled: alerting }}
          >
            <Text style={s.btnText}>{alerting ? tr('circle.alertingTheHost2') : tr('common.tryAgain2')}</Text>
          </Pressable>
        ) : null}
        <Pressable style={s.btn} onPress={onSafeReturn} accessibilityRole="button" accessibilityLabel={tr('circle.openSafeReturn')}>
          <Text style={s.btnText}>{tr('circle.openSafeReturn')}</Text>
        </Pressable>
        <Pressable style={s.btn} onPress={clearFailure} accessibilityRole="button" accessibilityLabel={tr('common.dismiss')}>
          <Text style={s.btnText}>{tr('common.dismiss')}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  // Large text scrolls, so that the buttons stay in reach.
  wrap: { maxHeight: '60%', gap: 8, paddingHorizontal: 16, paddingTop: 12, backgroundColor: '#FFEBEE', borderTopWidth: 2, borderTopColor: '#B71C1C' },
  scroll: { flexGrow: 0, flexShrink: 1 },
  title: { fontWeight: '700', color: '#B71C1C' },
  body: { ...t.body, color: color.ink },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  btn: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 14, borderRadius: radius.md, backgroundColor: '#fff' },
  btnText: { ...t.small, color: '#B71C1C', fontWeight: '600' },
});
