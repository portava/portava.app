/**
 * MissedCheckinPrompt
 *
 * Shown when the Safe Return timer expires without confirmation.
 * Calm, non-alarming language with escalation-level-aware options.
 *
 * Level 0: Show only to user — confirm or extend.
 * Level 1: Offer TC alert button.
 * Level 2: Offer TC alert + live location share.
 * Level 3: Open Emergency Help sheet.
 */
import React, { useState } from 'react';
import { View, Text, Platform, Pressable, StyleSheet, ActivityIndicator } from 'react-native';
import { Shield, Clock, AlertCircle } from 'lucide-react-native';
import { color, space, radius, type as t } from '../../theme/tokens.ts';
import { confirmSafe, extendTimer, type SafeReturnSession } from '../../services/safeReturn.ts';
import { captureMessagingLogin } from '../../services/messagingOwnerRequest.ts';
import { forgetShareStarts } from '../../services/safeReturnShareReceipt.ts';
import { closeThenNavigate } from '../../lib/deferredNavigate.ts';
import { LayoverNote } from './LayoverNote.tsx';
import { tellTimerAnswer } from './timerAnswers.ts';
import { ARRIVED, layoverRule, SAFE, useLayoverArrival, withinArrivalLimit, withKnownLayover, type ArrivalResult } from './timerLayover.ts';
import { readTimerNow, refusalWords } from './timerRefusal.ts';
import { showAlert } from '../../lib/showAlert.ts';
import { useOneAtATime } from '../../hooks/useOneAtATime.ts';
import { useOnScreen } from '../../hooks/useIsOnScreen.ts';
import { EmergencyHelp } from './EmergencyHelpSheet.tsx';
import { AboveSheets } from '../AboveSheets.tsx';

interface Props {
  visible: boolean;
  session: SafeReturnSession;
  onDismiss: () => void;
  /** Also called when the question has been put away while its answer was on the way. */
  onSafe?: (timerId: string) => void;
  onExtended?: (session: SafeReturnSession) => void;
  onShareLocation?: () => void;
  onAlertContacts?: () => void;
}

export function MissedCheckinPrompt(props: Props) {
  // On iOS it is asked on its own page, and once more when the person is back there: the question of a page further
  // down would lie above the whole app, above the sheets of the page in front too. Elsewhere it comes up over any page.
  const onScreen = useOnScreen();
  return props.visible && (onScreen || Platform.OS !== 'ios') ? <MissedTimer key={props.session.id} {...props} /> : null;
}

/**
 * Like the running card's own actions, the answer goes by the login. A failed token refresh makes Discovery
 * anonymous, not the person, and the press itself can bring the Discovery viewer back by renewing the token.
 * So the question does not start over then: a press goes out and its failure is told as long as the login
 * lasts. A confirmed answer reaches the page also when the question has been put away meanwhile. A layover's timer
 * is closed by the arrival at the airport, as on the card.
 */
function MissedTimer({ visible, session, onDismiss, onSafe, onExtended, onShareLocation, onAlertContacts }: Props) {
  const [loading, setLoading] = useState<string | null>(null);
  // Shown in place of the question: a sheet of its own would come up below this layer on iOS.
  const [showEmergency, setShowEmergency] = useState(false);
  const closeEmergency = () => setShowEmergency(false);

  const once = useOneAtATime();
  // The login that is asked. Another one cannot answer for it.
  const [asked] = useState(captureMessagingLogin);
  const live = React.useRef(true);
  React.useLayoutEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);

  const arrive = useLayoverArrival(session);
  const closeLabel = arrive ? ARRIVED : SAFE;

  const submit = (action: 'safe' | 'extend') => once(async () => {
    const login = asked ?? captureMessagingLogin();
    // Of its own, because a request can end the owner it is given, and the person must still be told.
    const owner = captureMessagingLogin();
    if (!owner || !login?.isCurrent()) {
      showAlert('Sign in required', 'Reopen Safe Return to check your timer.');
      return;
    }
    const isCurrent = () => login.isCurrent();
    setLoading(action);
    try {
      let closed = false;
      const ended = () => {
        closed = true;
        onSafe?.(session.id);
        if (live.current) onDismiss();
      };
      let reason: string | undefined;
      if (action === 'extend') {
        const result = await extendTimer(session.id, 15, {owner, isCurrent});
        if (!isCurrent()) return;
        if (result.ok && result.session) {
          onExtended?.(withKnownLayover(result.session, session));
          if (live.current) onDismiss();
          return;
        }
        reason = result.reason;
      } else {
        const confirm = async (): Promise<ArrivalResult> => {
          const result: ArrivalResult = await (arrive ? arrive() : confirmSafe(session.id, {owner, isCurrent})).catch(() => ({ok: false}));
          if (result.ok && arrive) void forgetShareStarts(login.ownerId, session.id);
          if (result.ok && isCurrent()) {
            ended();
            if (arrive) tellTimerAnswer(login, { kind: 'closed', timerId: session.id });
          }
          return result;
        };
        const result = await (arrive ? withinArrivalLimit(confirm()) : confirm());
        if (result.ok || !isCurrent()) return;
        reason = result.reason;
      }
      const now = await readTimerNow(session, isCurrent, reason);
      if (!isCurrent() || closed) return;
      if (now.state === 'closed') ended();
      else if (now.state === 'open' && now.session.status !== 'missed') {
        // Answered elsewhere: the question is over, and the page shows the timer as it runs.
        onExtended?.(now.session);
        if (live.current) onDismiss();
      }
      showAlert(...refusalWords(action, now, reason, session));
    } finally {
      if (live.current) setLoading(null);
    }
  });

  return (
      <AboveSheets visible={visible} transparent animationType="fade" onRequestClose={showEmergency ? closeEmergency : onDismiss}>
        {showEmergency ? <EmergencyHelp onClose={closeEmergency} tripId={session.tripId} onShareLocation={onShareLocation} /> : <View style={styles.overlay}>
          <View style={styles.sheet}>
            {/* Icon */}
            <View style={styles.iconWrap}>
              <AlertCircle size={36} color="#F5A623" />
            </View>

            <Text style={styles.headline}>We couldn't confirm you're safe</Text>
            <Text style={styles.sub}>
              {arrive ? 'Your return time to the airport has passed. When you are back there, tell us below.'
                : "Your Safe Return timer has expired. Please let us know you're okay, or use one of the options below."}
            </Text>

            {/* Level 0+ actions */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={closeLabel}
              accessibilityState={{ busy: Boolean(loading === 'safe') }}
              style={[styles.btn, styles.btnPrimary, loading === 'safe' && styles.btnDisabled]}
              onPress={() => submit('safe')}
              disabled={!!loading}
            >
              {loading === 'safe'
                ? <ActivityIndicator color="#fff" />
                : <Text style={styles.btnPrimaryText}>✓  {closeLabel}</Text>
              }
            </Pressable>

            {layoverRule(session) === 'none' ? <Pressable
              accessibilityRole="button"
              accessibilityLabel="Extend 15 minutes"
              accessibilityState={{ busy: Boolean(loading === 'extend') }}
              style={[styles.btn, styles.btnSecondary, loading === 'extend' && styles.btnDisabled]}
              onPress={() => submit('extend')}
              disabled={!!loading}
            >
              {loading === 'extend'
                ? <ActivityIndicator color={color.ink} />
                : <>
                    <Clock size={15} color={color.ink} />
                    <Text style={styles.btnSecondaryText}>Extend 15 minutes</Text>
                  </>
              }
            </Pressable> : <LayoverNote session={session} disabled={!!loading} onOpenLayover={(path) => closeThenNavigate(onDismiss, path)} />}

            {/* Level 1+: Alert Trusted Circle */}
            {session.escalationLevel >= 1 && session.trustedCircleEnabled && onAlertContacts && ( // no handler = no button: an alert that goes nowhere is worse than none
              <Pressable accessibilityRole="button" style={[styles.btn, styles.btnSecondary]} onPress={() => { onAlertContacts(); onDismiss(); }}>
                <Shield size={15} color={color.ink} />
                <Text style={styles.btnSecondaryText}>Alert my Trusted Circle</Text>
              </Pressable>
            )}

            {/* Level 2+: Share location */}
            {session.escalationLevel >= 2 && session.liveShareEnabled && onShareLocation && (
              <Pressable accessibilityRole="button" style={[styles.btn, styles.btnSecondary]} onPress={() => { onShareLocation(); onDismiss(); }}>
                <Text style={styles.btnSecondaryText}>Share my approximate location</Text>
              </Pressable>
            )}

            {/* Level 3+: Emergency help */}
            {session.escalationLevel >= 3 && (
              <Pressable accessibilityRole="button" style={[styles.btn, styles.btnEmergency]} onPress={() => setShowEmergency(true)}>
                <Text style={styles.btnEmergencyText}>Emergency Help</Text>
              </Pressable>
            )}

            {/* Dismiss */}
            <Pressable accessibilityRole="button" style={styles.dismissLink} onPress={onDismiss}>
              <Text style={styles.dismissText}>Dismiss for now</Text>
            </Pressable>
          </View>
        </View>}
      </AboveSheets>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1, backgroundColor: 'rgba(0,0,0,0.5)',
    alignItems: 'center', justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: color.paper, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg,
    padding: space.xl, width: '100%', gap: space.sm, paddingBottom: 40,
  },
  iconWrap: { alignItems: 'center', marginBottom: space.sm },
  headline: { ...t.bodyStrong, color: color.ink, fontSize: 18, textAlign: 'center' },
  sub: { ...t.body, color: color.mute, fontSize: 14, textAlign: 'center', lineHeight: 20 },
  btn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: space.sm, borderRadius: radius.md, padding: space.lg, marginTop: space.sm,
  },
  btnPrimary: { backgroundColor: color.success },
  btnPrimaryText: { ...t.bodyStrong, color: '#fff', fontSize: 16 },
  btnSecondary: {
    backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze,
  },
  btnSecondaryText: { ...t.bodyStrong, color: color.ink, fontSize: 14 },
  btnEmergency: { backgroundColor: '#FFF0EE', borderWidth: 1, borderColor: color.signal },
  btnEmergencyText: { ...t.bodyStrong, color: color.signal, fontSize: 14 },
  btnDisabled: { opacity: 0.5 },
  dismissLink: { alignItems: 'center', paddingVertical: space.md },
  dismissText: { ...t.small, color: color.mute, fontSize: 12 },
});
