import React, { useState } from 'react'; import { showAlert } from '../../lib/showAlert.ts'; import type { AccountAlertOptions } from '../../lib/webAlert.ts';
import { View, Text, Pressable, StyleSheet, Alert, ActivityIndicator } from 'react-native';
import { MapPin, Users, LogOut, Shield, AlertTriangle, type LucideIcon } from 'lucide-react-native';
import { captureMessagingLogin, type MessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';
import { ANONYMOUS_VIEWER } from '../../services/discoveryViewerScope.ts';
import { currentAccountKey } from '../../services/observedOwnerSnapshot.ts';
import { postCheckIn, postNeedHelp } from '../../services/circle.ts';
import { brand } from '../../theme/brand.ts'; import { circle } from './circleLook.ts'; import { needHelpFailureCopy, NEED_HELP_SENT_BODY, NEED_HELP_SENT_TITLE } from './needHelpCopy.ts';
import { useHostAlert, type HostAlert } from './hostAlert.tsx';

export type CheckinType = 'arrived' | 'with_group' | 'leaving' | 'safe';

interface ActionConfig {
  type: CheckinType;
  label: string;
  Icon: LucideIcon;
}

const ACTIONS: ActionConfig[] = [
  { type: 'arrived', label: 'I arrived', Icon: MapPin },
  { type: 'with_group', label: "I'm with the group", Icon: Users },
  { type: 'leaving', label: "I'm leaving", Icon: LogOut },
  { type: 'safe', label: "I'm safe", Icon: Shield },
];

interface Props {
  contextType: 'trip' | 'event';
  contextId: string;
  /** Turns off the check-in buttons, as while sharing is paused. Never the call for help: it shares no location. */
  disabled?: boolean; /** Only the call for help, for somebody whose circle sharing is off: a check-in is for the circle, the call goes to the host. */ helpOnly?: boolean;
  onCheckInComplete?: (checkinType: CheckinType) => void;
  /** Opens Safe Return setup. */
  onNeedHelp: () => void;
  /**
   * True when the viewer HOSTS this trip/event. The circle need-help alert
   * goes to the host only (routes/circle.ts), so a host pressing it would
   * alert nobody — the option is not offered to them.
   */
  isHost?: boolean;
  /** Called after the host alert was accepted by the server. */
  onHostAlerted?: () => void;
  /** Held by a screen that shows the last failure itself (HostAlertFailure). Without it a dialog tells every failure. */
  hostAlert?: HostAlert;
}

const NOT_ON_SCREEN = () => true;

export function CheckInActions({ contextType, contextId, disabled, helpOnly = false, onCheckInComplete, onNeedHelp, isHost = false, onHostAlerted, hostAlert }: Props) {
  const [loading, setLoading] = useState<CheckinType | null>(null);
  const ownAlert = useHostAlert(NOT_ON_SCREEN);
  const { pending: alertPending, alerting, setAlerting } = hostAlert ?? ownAlert;

  // TM-social MAP-F08 — POST /circle/contexts/:type/:id/need-help. The copy
  // says exactly what the server does: one alert to the HOST, no location, no
  // broadcast to members. A refusal is shown as a refusal, never as "sent".
  function hostAction(login: MessagingOwnerRequest) {
    const account = currentAccountKey();
    return () => alertHost(login, account);
  }

  async function alertHost(login: MessagingOwnerRequest, account: string | undefined) {
    if (alertPending.current) return;
    if (!login.isCurrent() || currentAccountKey() !== account) {
      showNeedHelpFailure(null, { reason: 'login_changed' }, { account: account ?? null });
      return;
    }
    // Never reveal an earlier alert to a new account. After signing out, or in
    // again, the same person still needs an outcome and a way to open Safe Return.
    function endedLogin(unsent: boolean) {
      const viewer = currentAccountKey();
      if (viewer === account || viewer === ANONYMOUS_VIEWER || viewer === undefined) {
        showNeedHelpFailure(null, { reason: unsent ? 'login_changed' : 'no_answer' }, { account: account ?? null });
      }
    }
    alertPending.current = true;
    setAlerting(true);
    try {
      // A token lookup may invalidate its own request after timeout. Keep
      // the dialog bound to the original login across independent attempts.
      let valid = true;
      const res = await postNeedHelp(contextType, contextId, undefined, {
        ...login, isCurrent: () => valid && login.isCurrent() && currentAccountKey() === account, invalidate: () => { valid = false; },
      });
      if (!login.isCurrent() || currentAccountKey() !== account) {
        endedLogin(!res.ok && (res.error === 'sign_in_unchecked' || res.error === 'not_sent'));
        return;
      }
      if (res.ok) {
        hostAlert?.clearFailure();
        onHostAlerted?.();
        showAlert(
          NEED_HELP_SENT_TITLE,
          NEED_HELP_SENT_BODY,
        );
      } else {
        // Owner decision K (2026-12-18): the server's reason picks the wording (needHelpCopy.ts).
        showNeedHelpFailure(login, { reason: res.error, status: res.status });
      }
    } catch {
      // No answer at all: the alert may or may not have been stored. "Alert status unknown".
      if (login.isCurrent() && currentAccountKey() === account) showNeedHelpFailure(login, { reason: 'no_answer' });
      else endedLogin(false);
    } finally {
      alertPending.current = false;
      setAlerting(false);
    }
  }

  async function handleCheckIn(type: CheckinType) {
    if (loading || disabled) return;
    setLoading(type);
    try {
      const res = await postCheckIn(contextType, contextId, { checkinType: type });
      if (res.ok) {
        onCheckInComplete?.(type);
      } else {
        showAlert('Could not check in', res.error === 'forbidden' ? 'You are not a member of this context.' : 'Please try again.');
      }
    } catch {
      showAlert('Could not check in', 'Network error. Please try again.');
    } finally {
      setLoading(null);
    }
  }

  function handleNeedHelp() {
    if (isHost) {
      showAlert(
        'I need help',
        'Set up a check-in timer and choose in-app contacts to alert if you miss it. Opening Safe Return sends no immediate alert.',
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Open Safe Return', onPress: onNeedHelp, style: 'destructive' },
        ],
      );
      return;
    }
    // Native dialogs may outlive the login that opened them.
    const login = captureMessagingLogin();
    if (!login) {
      showNeedHelpFailure(null, { reason: 'sign_in_unchecked' });
      return;
    }
    Alert.alert(
      'I need help',
      `Alert the host of this ${contextType} that you need help (your location is not shared), or set up a Safe Return timer for a later check-in.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Alert the host', onPress: hostAction(login), style: 'destructive' },
        { text: 'Open Safe Return', onPress: onNeedHelp },
      ],
    );
  }

  // Owner decision K: reason-specific wording, "Try Again" only where it can help, Safe Return always.
  // `whose` names the caller where the login has ended: the next person who signs in must not read it.
  function showNeedHelpFailure(login: MessagingOwnerRequest | null, failure: { reason?: string | null; status?: number }, whose?: AccountAlertOptions) {
    const copy = needHelpFailureCopy(failure, contextType);
    const again = login && copy.retry ? hostAction(login) : undefined;
    if (hostAlert?.showFailure({ ...copy, again })) return;
    // No text in sight (the screen is left, covered or signed out): a dialog tells it.
    const safeReturn = { text: 'Open Safe Return', onPress: onNeedHelp };
    const close = { text: 'Close', style: 'cancel' as const };
    Alert.alert(copy.title, copy.body, [
      ...(again ? [{ text: 'Try Again', onPress: again }] : []),
      safeReturn,
      close,
    ], whose);
  }

  return (
    <View style={s.wrap}>
      {helpOnly ? null : <Text style={circle.title} accessibilityRole="header">Check in</Text>}
      {helpOnly ? null : <View style={s.row}>
        {ACTIONS.map((action) => (
          <Pressable accessibilityRole="button" accessibilityLabel={action.label} accessibilityState={{ busy: loading === action.type }}
            key={action.type}
            style={({ pressed }) => [
              s.btn,
              (disabled || (loading && loading !== action.type)) && circle.off,
              pressed && circle.pressed,
            ]}
            onPress={() => handleCheckIn(action.type)}
            disabled={Boolean(loading || disabled)}
          >
            {loading === action.type ? (
              <ActivityIndicator size="small" color={brand.ink} />
            ) : (
              <action.Icon size={20} strokeWidth={2.2} color={brand.ink} style={s.icon} />
            )}
            <Text style={s.btnText}>
              {action.label}
            </Text>
          </Pressable>
        ))}
      </View>}
      <Pressable
        style={({ pressed }) => [s.helpBtn, pressed && circle.pressed]}
        onPress={handleNeedHelp}
        disabled={alerting}
        accessibilityRole="button"
        accessibilityLabel={alerting ? 'Alerting the host' : 'I need help'}
        accessibilityState={{ busy: alerting, disabled: alerting }}
        testID="circle-need-help"
      >
        {alerting ? <ActivityIndicator size="small" color={HELP} /> : <AlertTriangle size={20} strokeWidth={2.3} color={HELP} />}
        <Text style={s.helpText}>{alerting ? 'Alerting the host…' : 'I need help'}</Text>
      </Pressable>
      {alerting ? (
        // Safe Return stays one press away while the host alert is being sent (up to ten seconds).
        <Pressable style={({ pressed }) => [s.helpBtn, pressed && circle.pressed]} onPress={onNeedHelp} accessibilityRole="button" accessibilityLabel="Open Safe Return" testID="circle-need-help-safe-return">
          <Shield size={20} strokeWidth={2.3} color={HELP} />
          <Text style={s.helpText}>Open Safe Return</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** The red of a call for help: on its pale ground 5.6:1. */
const HELP = '#B71C1C';

const s = StyleSheet.create({
  wrap: { gap: 10, alignSelf: 'stretch' },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  btn: { flexGrow: 1, flexBasis: '46%', minHeight: 54, flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20, backgroundColor: brand.paper },
  icon: { flexShrink: 0 }, // a browser squeezes the drawing before it breaks the words
  btnText: { ...circle.quietActText, flexShrink: 1 },
  helpBtn: { minHeight: 54, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, paddingHorizontal: 20, borderRadius: 27, backgroundColor: '#FDE3E1' },
  helpText: { fontSize: 16, lineHeight: 21, fontWeight: '800', letterSpacing: -0.3, color: HELP },
});
