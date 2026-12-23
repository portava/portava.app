import React, { useState } from 'react'; import { showAlert } from '../../lib/showAlert.ts';
import { View, Text, Pressable, StyleSheet, Alert, ActivityIndicator, Platform } from 'react-native';
import { MapPin, Users, LogOut, Shield, AlertTriangle } from 'lucide-react-native';
import { captureMessagingLogin, type MessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';
import { ANONYMOUS_VIEWER } from '../../services/discoveryViewerScope.ts';
import { currentAccountKey } from '../../services/observedOwnerSnapshot.ts';
import { postCheckIn, postNeedHelp } from '../../services/circle.ts';
import { color, type as t } from '../../theme/tokens.ts'; import { needHelpFailureCopy, NEED_HELP_SENT_BODY, NEED_HELP_SENT_TITLE } from './needHelpCopy.ts';
import { useHostAlert, type HostAlert } from './hostAlert.tsx';

export type CheckinType = 'arrived' | 'with_group' | 'leaving' | 'safe';

interface ActionConfig {
  type: CheckinType;
  label: string;
  bg: string;
  textColor: string;
  icon: (color: string) => React.ReactNode;
}

const ACTIONS: ActionConfig[] = [
  {
    type: 'arrived',
    label: 'I arrived',
    bg: '#E3F2FD',
    textColor: '#1565C0',
    icon: (c) => <MapPin size={14} color={c} />,
  },
  {
    type: 'with_group',
    label: "I'm with the group",
    bg: '#E0F2F1',
    textColor: '#00695C',
    icon: (c) => <Users size={14} color={c} />,
  },
  {
    type: 'leaving',
    label: "I'm leaving",
    bg: '#FFF3E0',
    textColor: '#E65100',
    icon: (c) => <LogOut size={14} color={c} />,
  },
  {
    type: 'safe',
    label: "I'm safe",
    bg: '#E8F5E9',
    textColor: '#2E7D32',
    icon: (c) => <Shield size={14} color={c} />,
  },
];

interface Props {
  contextType: 'trip' | 'event';
  contextId: string;
  /** Turns off the check-in buttons, as while sharing is paused. Never the call for help: it shares no location. */
  disabled?: boolean;
  onCheckInComplete: (checkinType: CheckinType) => void;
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

export function CheckInActions({ contextType, contextId, disabled, onCheckInComplete, onNeedHelp, isHost = false, onHostAlerted, hostAlert }: Props) {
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
      showNeedHelpFailure(null, { reason: 'login_changed' });
      return;
    }
    // Never reveal an earlier alert to a new account. After signing out, or in
    // again, the same person still needs an outcome and a way to open Safe Return.
    function endedLogin(unsent: boolean) {
      const viewer = currentAccountKey();
      if (viewer === account || viewer === ANONYMOUS_VIEWER || viewer === undefined) {
        showNeedHelpFailure(null, { reason: unsent ? 'login_changed' : 'no_answer' });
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
        onCheckInComplete(type);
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
    if (Platform.OS === 'web') {
      // A browser's question has two answers. Safe Return has its own button there.
      showAlert('I need help', `Alert the host of this ${contextType} that you need help? Your location is not shared.`, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Alert the host', onPress: hostAction(login) },
      ]);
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
  function showNeedHelpFailure(login: MessagingOwnerRequest | null, failure: { reason?: string | null; status?: number }) {
    const copy = needHelpFailureCopy(failure, contextType);
    const again = login && copy.retry ? hostAction(login) : undefined;
    if (hostAlert?.showFailure({ ...copy, again })) return;
    // No text in sight (the screen is left, covered or signed out): a dialog tells it.
    const safeReturn = { text: 'Open Safe Return', onPress: onNeedHelp };
    const close = { text: 'Close', style: 'cancel' as const };
    if (Platform.OS === 'web') {
      // Two answers only: to try again, the person presses "I need help" again.
      showAlert(copy.title, copy.body, [close, safeReturn]);
      return;
    }
    Alert.alert(copy.title, copy.body, [
      ...(again ? [{ text: 'Try Again', onPress: again }] : []),
      safeReturn,
      close,
    ]);
  }

  return (
    <View style={s.wrap}>
      <Text style={s.label}>Check in</Text>
      <View style={s.row}>
        {ACTIONS.map((action) => (
          <Pressable
            key={action.type}
            style={[
              s.btn,
              { backgroundColor: disabled ? color.haze : action.bg },
              (loading && loading !== action.type) && s.btnFaded,
            ]}
            onPress={() => handleCheckIn(action.type)}
            disabled={Boolean(loading || disabled)}
          >
            {loading === action.type ? (
              <ActivityIndicator size="small" color={action.textColor} />
            ) : (
              action.icon(disabled ? color.faint : action.textColor)
            )}
            <Text style={[s.btnText, { color: disabled ? color.faint : action.textColor }]}>
              {action.label}
            </Text>
          </Pressable>
        ))}
      </View>
      <Pressable
        style={s.helpBtn}
        onPress={handleNeedHelp}
        disabled={alerting}
        accessibilityRole="button"
        accessibilityLabel={alerting ? 'Alerting the host' : 'I need help'}
        accessibilityState={{ busy: alerting, disabled: alerting }}
        testID="circle-need-help"
      >
        {alerting ? <ActivityIndicator size="small" color="#B71C1C" /> : <AlertTriangle size={14} color="#B71C1C" />}
        <Text style={s.helpText}>{alerting ? 'Alerting the host…' : 'I need help'}</Text>
      </Pressable>
      {alerting || (Platform.OS === 'web' && !isHost) ? (
        // Safe Return stays one press away while the host alert is being sent (up to ten seconds),
        // and always on web, where the question cannot offer it.
        <Pressable style={s.helpBtn} onPress={onNeedHelp} accessibilityRole="button" accessibilityLabel="Open Safe Return" testID="circle-need-help-safe-return">
          <Shield size={14} color="#B71C1C" />
          <Text style={s.helpText}>Open Safe Return</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { gap: 8, paddingHorizontal: 16, paddingBottom: 12 },
  label: {
    ...t.small,
    color: color.mute,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  btn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
  },
  btnFaded: { opacity: 0.4 },
  btnText: { ...t.small, fontWeight: '600' },
  helpBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    alignSelf: 'flex-start',
    paddingVertical: 4,
    marginTop: 2,
  },
  helpText: { ...t.small, color: '#B71C1C', fontWeight: '600' },
});
