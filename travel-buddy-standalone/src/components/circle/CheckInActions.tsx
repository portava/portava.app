import React, { useState } from 'react'; import { showAlert } from '../../lib/showAlert.ts'; import type { AccountAlertOptions } from '../../lib/webAlert.ts';
import { View, Text, Pressable, StyleSheet, Alert, ActivityIndicator } from 'react-native';
import { MapPin, Users, Shield, AlertTriangle } from 'lucide-react-native'; import { LogOut } from '../icons/directional.tsx';
import { captureMessagingLogin, type MessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';
import { ANONYMOUS_VIEWER } from '../../services/discoveryViewerScope.ts';
import { currentAccountKey } from '../../services/observedOwnerSnapshot.ts';
import { postCheckIn, postNeedHelp } from '../../services/circle.ts';
import { color, type as t } from '../../theme/tokens.ts'; import { needHelpFailureCopy, NEED_HELP_SENT_BODY, NEED_HELP_SENT_TITLE } from './needHelpCopy.ts';
import { useHostAlert, type HostAlert } from './hostAlert.tsx'; import { tr } from '../../i18n/index.ts';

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
    label: tr('circle.iArrived'),
    bg: '#E3F2FD',
    textColor: '#1565C0',
    icon: (c) => <MapPin size={14} color={c} />,
  },
  {
    type: 'with_group',
    label: tr('circle.imWithTheGroup'),
    bg: '#E0F2F1',
    textColor: '#00695C',
    icon: (c) => <Users size={14} color={c} />,
  },
  {
    type: 'leaving',
    label: tr('circle.imLeaving'),
    bg: '#FFF3E0',
    textColor: '#E65100',
    icon: (c) => <LogOut size={14} color={c} />,
  },
  {
    type: 'safe',
    label: tr('circle.imSafe'),
    bg: '#E8F5E9',
    textColor: '#2E7D32',
    icon: (c) => <Shield size={14} color={c} />,
  },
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
        showAlert(tr('circle.couldNotCheckIn'), res.error === 'forbidden' ? tr('circle.youNotMemberContext') : tr('common.pleaseTryAgain'));
      }
    } catch {
      showAlert(tr('circle.couldNotCheckIn'), tr('common.networkErrorPleaseTryAgain'));
    } finally {
      setLoading(null);
    }
  }

  function handleNeedHelp() {
    if (isHost) {
      showAlert(
        tr('circle.iNeedHelp'),
        tr('circle.setUpCheckTimerChooseAppContacts'),
        [
          { text: tr('common.cancel'), style: 'cancel' },
          { text: tr('circle.openSafeReturn'), onPress: onNeedHelp, style: 'destructive' },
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
      tr('circle.iNeedHelp'),
      contextType === 'trip' ? tr('circle.alertHostOfTrip') : tr('circle.alertHostOfEvent'),
      [
        { text: tr('common.cancel'), style: 'cancel' },
        { text: tr('circle.alertTheHost'), onPress: hostAction(login), style: 'destructive' },
        { text: tr('circle.openSafeReturn'), onPress: onNeedHelp },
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
    const safeReturn = { text: tr('circle.openSafeReturn'), onPress: onNeedHelp };
    const close = { text: tr('common.close'), style: 'cancel' as const };
    Alert.alert(copy.title, copy.body, [
      ...(again ? [{ text: tr('common.tryAgain2'), onPress: again }] : []),
      safeReturn,
      close,
    ], whose);
  }

  return (
    <View style={s.wrap}>
      {helpOnly ? null : <Text style={s.label}>{tr('circle.checkIn')}</Text>}
      {helpOnly ? null : <View style={s.row}>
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
      </View>}
      <Pressable
        style={s.helpBtn}
        onPress={handleNeedHelp}
        disabled={alerting}
        accessibilityRole="button"
        accessibilityLabel={alerting ? tr('circle.alertingTheHost') : tr('circle.iNeedHelp')}
        accessibilityState={{ busy: alerting, disabled: alerting }}
        testID="circle-need-help"
      >
        {alerting ? <ActivityIndicator size="small" color="#B71C1C" /> : <AlertTriangle size={14} color="#B71C1C" />}
        <Text style={s.helpText}>{alerting ? tr('circle.alertingTheHost2') : tr('circle.iNeedHelp')}</Text>
      </Pressable>
      {alerting ? (
        // Safe Return stays one press away while the host alert is being sent (up to ten seconds).
        <Pressable style={s.helpBtn} onPress={onNeedHelp} accessibilityRole="button" accessibilityLabel={tr('circle.openSafeReturn')} testID="circle-need-help-safe-return">
          <Shield size={14} color="#B71C1C" />
          <Text style={s.helpText}>{tr('circle.openSafeReturn')}</Text>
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
  btnText: { ...t.small, fontWeight: '600', flexShrink: 1 },
  helpBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    alignSelf: 'flex-start',
    paddingVertical: 4,
    marginTop: 2,
  },
  helpText: { ...t.small, color: '#B71C1C', fontWeight: '600', flexShrink: 1 },
});
