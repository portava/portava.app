/**
 * SafeReturnSetupSheet
 *
 * Bottom sheet / modal for configuring and starting a Safe Return session.
 * Shown when the user taps "Set up Safe Return" from a plan item or settings.
 */
import React, { useState, useEffect, useRef } from 'react';
import {
  View, Text, Pressable, Switch,
  StyleSheet, ActivityIndicator, Alert,
} from 'react-native'; import { Modal, DraftChoices, DraftInput, DraftDismiss } from '../ui/Modal.tsx'; import { ClockRoom } from '../ui/ClockRoom.tsx'; import { FormScrollView } from '../ui/FormScrollView.tsx';
import { X, Shield, ChevronDown, ChevronUp, Info } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { color, space, radius, type as t, icon } from '../../theme/tokens.ts';
import { KeyboardSafeScrollView } from '../ui/KeyboardSafeView.tsx';
import {
  createSession,
  startSession,
  getActiveSession,
  getTrustedContacts,
  readTimerRecovery,
  type TrustedContact,
  type SafeReturnContactInput,
  type SafeReturnSession,
} from '../../services/safeReturn.ts';
import { startCheckedOpenEffect, type OpenEffectResult } from './SafeReturnSetupSheet.openEffect';
import { SafeReturnPendingReview } from './SafeReturnPendingReview.tsx';
import { runHandleStart } from './SafeReturnSetupSheet.handleStart';
import { captureMessagingLogin, captureMessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';
import { usePrivateSurfaceKey } from '../../hooks/usePrivateSurfaceKey.ts';
import { runContactLoad } from './SafeReturnSetupSheet.contactLoad';
import { showAlert } from '../../lib/showAlert.ts';
import { NEED_HELP_EMERGENCY } from '../circle/needHelpCopy.ts';
import { clockTime } from '../../lib/dateTime/dayTime.ts'; import { spokenValue } from '../../lib/spokenValue.ts'; import { handleUnderName, primaryIdentityText } from '../../lib/displayIdentity.ts';
// ── Types ─────────────────────────────────────────────────────────────────────

interface Props {
  visible: boolean;
  onClose: () => void;
  onStarted?: (sessionId: string) => void;
  planItemId?: string; layoverSessionId?: string; certifiedDeadline?: string;
  tripId?: string;
  /** ISO timestamp of when the linked plan item ends (enables "Until plan ends" timer chip). */
  planEndsAt?: string | null;
  suggestionReason?: string | null;
  /**
   * Called with `true` when the active-session pre-check starts and `false`
   * when it resolves. Callers can use this to show an inline spinner on the
   * trigger button so the user knows something is happening.
   */
  onCheckingChange?: (checking: boolean) => void;
  /**
   * Called when the session pre-check times out (slow connection). The
   * caller can use this to update its indicator label (e.g. "Still
   * checking…") before the form opens fail-open after a brief linger.
   */
  onSlowCheck?: () => void;
}

// ── Timer options ─────────────────────────────────────────────────────────────

// Fixed presets run from creation. A plan choice remains attached to the
// reviewed end even if its current duration equals a preset. The API accepts
// whole minutes only. Never round up past the end or extend a short window.
function remainingPlanMinutes(end?: string | null) {
  if (!end) return null;
  const remaining = Date.parse(end) - Date.now();
  if (!Number.isFinite(remaining) || remaining < 5 * 60_000 || remaining > 480 * 60_000) return null;
  return { end, minutes: Math.floor(remaining / 60_000) };
}

const TIMER_OPTIONS: Array<{ label: string; minutes: number | null }> = [
  { label: '15 minutes', minutes: 15 },
  { label: '30 minutes', minutes: 30 },
  { label: '1 hour', minutes: 60 },
  { label: '2 hours', minutes: 120 },
  { label: 'Until I confirm', minutes: null },
];

const ESCALATION_OPTIONS: Array<{ level: 0 | 1 | 2 | 3; label: string; desc: string }> = [
  { level: 0, label: 'Notify me only', desc: 'Only you will be reminded. No alerts are sent to anyone else.' },
  { level: 1, label: 'Alert Trusted Circle', desc: 'Your selected contacts are notified if you miss the check-in.' },
  { level: 2, label: 'Alert + Share location', desc: 'Contacts are alerted and can see your approximate area.' },
  { level: 3, label: 'Full escalation', desc: 'Contacts alerted, trip host and crew notified, live area shared.' },
];

// ── Component ─────────────────────────────────────────────────────────────────

// How long to keep the "still checking…" overlay visible before opening the
// form fail-open when the session pre-check times out. Tune this constant
// (or expose as a prop) to adjust the feedback window.
const SLOW_CHECK_LINGER_MS = 1_500;

export function SafeReturnSetupSheet(props: Props) {
  return props.visible ? <SetupForViewer {...props} /> : null;
}

function SetupForViewer(props: Props) {
  const login = usePrivateSurfaceKey(true);
  const key = JSON.stringify([login, props.tripId, props.planItemId, props.layoverSessionId, props.certifiedDeadline]); // not the plan's end: that can change under an open form, whose other answers stay
  return <SetupForm key={key} {...props} />;
}

function SetupForm({ onClose, onStarted, planItemId, tripId, planEndsAt, suggestionReason, onCheckingChange, onSlowCheck, layoverSessionId, certifiedDeadline }: Props) {
  const insets = useSafeAreaInsets();
  const [timerMinutes, setTimerMinutes] = useState<number | null | ReturnType<typeof remainingPlanMinutes>>(30);
  const planEndMinutes = remainingPlanMinutes(planEndsAt);
  const byPlanEnd = timerMinutes !== null && typeof timerMinutes === 'object';
  // The end that was chosen is no longer the plan's: it is not started, and no other timer is put in its place.
  const planEndChanged = byPlanEnd && timerMinutes.end !== planEndsAt;
  const [escalationLevel, setEscalationLevel] = useState<0 | 1 | 2 | 3>(0);
  const trustedCircleEnabled = escalationLevel >= 1;
  // A failed token refresh makes Discovery anonymous, not the person: only a real sign-out refuses the setup.
  const [owner] = useState(() => captureMessagingOwnerRequest() ?? captureMessagingLogin());
  const mounted = useRef(true);
  React.useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  // The form lives as long as the login, and so does what it sends: Discovery can turn anonymous and back meanwhile. Each
  // request gets its own copy, since one that finds no token ends its owner for good.
  const [login] = useState(captureMessagingLogin);
  const isCurrent = () => mounted.current && login?.isCurrent() === true;
  const request = (signal?: AbortSignal) => {
    let valid = true;
    return { owner: { ...login!, isCurrent: () => valid && login!.isCurrent(), invalidate: () => { valid = false; } }, isCurrent, signal };
  };
  const scope = usePrivateSurfaceKey();
  const [liveShareEnabled, setLiveShareEnabled] = useState(false);
  const [notifyHostEnabled, setNotifyHostEnabled] = useState(false);
  const [notifyTripCrewEnabled, setNotifyTripCrewEnabled] = useState(false);
  const [emergencyNote, setEmergencyNote] = useState('');
  const [trustedContacts, setTrustedContacts] = useState<TrustedContact[]>([]);
  const [selectedContacts, setSelectedContacts] = useState<Set<string>>(new Set());
  const [contactsLoading, setContactsLoading] = useState(false);
  // True when the contact lists could not be READ. Distinct from "both lists
  // are empty": on a safety surface the user must not be told they have no one
  // to alert when we simply could not find out.
  const [contactsLoadError, setContactsLoadError] = useState(false);
  const [showWhyExpanded, setShowWhyExpanded] = useState(false);
  const [saving, setSaving] = useState(false);
  // Tracks whether the Modal itself should be open. We only open it after the
  // active-session pre-check resolves with no session, so the user never sees
  // a modal that immediately dismisses itself on slower connections.
  const [modalVisible, setModalVisible] = useState(false);
  // A timer that was created but never started (the app closed or a reply was
  // lost between the two steps). It is reviewed and resolved, never replaced.
  const [pendingTimer, setPendingTimer] = useState<SafeReturnSession | null>(null);
  // The existing-timer check failed: the form stays usable (the server still
  // refuses a second open timer) but the traveler can see it and check again.
  const [unresolved, setUnresolved] = useState(false);
  const [rechecking, setRechecking] = useState(false);
  const startLock = useRef(false);
  const contactRead = useRef(0);
  async function loadContacts(signal?: AbortSignal) {
    const read = contactRead.current += 1;
    const result = await runContactLoad({ getTrustedContacts: () => getTrustedContacts(request(signal)) });
    if (signal?.aborted || !isCurrent() || read !== contactRead.current) return;
    setContactsLoading(false);
    if (result.loadError && trustedContacts.length > 0) return; // those that were read stay
    setTrustedContacts(result.trustedContacts.filter(c => Boolean(c.userId?.trim())));
    setContactsLoadError(result.loadError);
  }
  // Discovery changed under the open form: somebody may be blocked now, or a read that failed can succeed.
  const readIn = useRef(scope);
  useEffect(() => {
    if (readIn.current === scope) return;
    readIn.current = scope;
    if (modalVisible && isCurrent()) void loadContacts();
  }, [scope]);
  useEffect(() => {
    if (!owner || !login) {
      onCheckingChange?.(false);
      Alert.alert('Sign in required', 'Please sign in again to set up Safe Return.');
      onClose();
      return;
    }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    function openForm(result?: OpenEffectResult) {
      if (!isCurrent() || !handle.isLive()) return;
      if (result?.pending) setPendingTimer(result.pending as SafeReturnSession);
      if (result?.unresolved) setUnresolved(true);
      setModalVisible(true);
      setContactsLoading(true);
      void loadContacts(controller.signal);
    }

    // Both normal opening and the slow-check fallback use this review's owner.
    const handle = startCheckedOpenEffect({
      onCheckingChange,
      onStarted: id => { if (isCurrent()) onStarted?.(id); },
      onClose: () => { if (isCurrent()) onClose(); },
      getActiveSession: () => getActiveSession(request(controller.signal)),
      onSwitchedOff: () => { if (isCurrent()) showAlert('Safe Return is not available', `Safe Return is switched off right now, so no timer was set up.\n\n${NEED_HELP_EMERGENCY}`); },
      onModalShouldOpen: openForm,
      onTimeout: () => {
        if (!isCurrent()) return;
        onSlowCheck?.();
        timer = setTimeout(() => {
          if (!handle.isLive() || !isCurrent()) return;
          onCheckingChange?.(false);
          openForm({ modalShouldOpen: true, unresolved: true });
        }, SLOW_CHECK_LINGER_MS);
      },
    });
    return () => {
      handle.cancel();
      controller.abort();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [owner]);

  /**
   * Settle what happened from the authoritative record. Never repeats a create
   * or start. Returns true when the record was shown (a pending timer to review
   * or the recovered receipt of the timer this sheet created).
   */
  async function settleFromRecord(createdId: string | null): Promise<boolean> {
    const read = await readTimerRecovery(request());
    if (!isCurrent()) return true;
    setUnresolved(read.kind === 'unresolved');
    if (read.kind === 'pending') { setPendingTimer(read.session); return true; }
    if (read.kind === 'running' && createdId !== null && read.session.id === createdId) {
      onStarted?.(read.session.id);
      onClose();
      return true;
    }
    return false;
  }

  async function checkAgain() {
    if (rechecking || saving || !isCurrent()) return;
    setRechecking(true);
    const read = await readTimerRecovery(request());
    if (!isCurrent()) return;
    setRechecking(false);
    setUnresolved(read.kind === 'unresolved');
    if (read.kind === 'pending') setPendingTimer(read.session);
    else if (read.kind === 'running') { onStarted?.(read.session.id); onClose(); }
  }

  function selectEscalation(next: 0 | 1 | 2 | 3) {
    if (saving || next === escalationLevel) return;
    if (next === 0) {
      setSelectedContacts(new Set());
    }
    // Keep a refusal when moving between the two location-capable levels.
    if (next < 2) setLiveShareEnabled(false);
    else if (escalationLevel < 2) setLiveShareEnabled(true);
    setNotifyHostEnabled(Boolean(tripId) && next === 3);
    setNotifyTripCrewEnabled(Boolean(tripId) && next === 3);
    setEscalationLevel(next);
  }

  function toggleContact(userId: string) {
    setSelectedContacts((prev) => {
      const next = new Set(prev);
      if (next.has(userId)) next.delete(userId); else next.add(userId);
      return next;
    });
  }

  async function handleStart() {
    if (startLock.current || rechecking || pendingTimer || !isCurrent()) return;
    const remaining = byPlanEnd && !planEndChanged ? remainingPlanMinutes(timerMinutes.end) : null;
    if (!layoverSessionId && byPlanEnd && !remaining) {
      Alert.alert('Choose another timer', planEndChanged ? 'The end of this plan has changed. Select a check-in time again.' : 'The plan end is outside the available timer range. Select a different check-in time.');
      return;
    }
    const duration = byPlanEnd ? remaining?.minutes : timerMinutes ?? undefined;
    startLock.current = true;
    setSaving(true);
    let createdId: string | null = null;
    try {
      const context = request();
      const shareArea = escalationLevel >= 2 && liveShareEnabled;
      const notifyTrip = Boolean(tripId) && escalationLevel === 3;
      const contacts: SafeReturnContactInput[] = !trustedCircleEnabled ? [] : [
        ...trustedContacts
          .filter((c) => selectedContacts.has(c.userId))
          .map((c) => ({
            contactUserId: c.userId,
            contactName: c.displayName ?? (c.handle ? `@${c.handle}` : null),
            contactMethod: 'in_app' as const,
            canReceiveLiveLocation: shareArea,
          })),
      ];
      if (trustedCircleEnabled && !contacts.length && !(notifyTrip && (notifyHostEnabled || notifyTripCrewEnabled))) {
        Alert.alert('Choose who to alert', 'Select an in-app contact or choose Notify me only.');
        return;
      }

      const outcome = await runHandleStart({
        createSession: async () => { const created = await createSession({
          timerMinutes: layoverSessionId ? undefined : duration, layoverSessionId,
          escalationLevel,
          trustedCircleEnabled: contacts.length > 0,
          liveShareEnabled: shareArea,
          notifyHostEnabled: notifyTrip && notifyHostEnabled,
          notifyTripCrewEnabled: notifyTrip && notifyTripCrewEnabled,
          emergencyNote: emergencyNote.trim() || undefined,
          planItemId,
          tripId,
          contacts,
        }, context); if (created.ok && created.session) createdId = created.session.id; return created; },
        startSession: id => startSession(id, context),
        onStarted: id => { if (isCurrent()) onStarted?.(id); },
        onClose: () => { if (isCurrent()) onClose(); },
      });

      if (!isCurrent()) return;
      // Creation and start have separate receipts. When either is missing or
      // refused, the record decides: a pending timer is shown for review, and
      // the timer this sheet created recovers its receipt if it is running.
      if (outcome === 'conflict' || outcome === 'createFailed' || outcome === 'startFailed') {
        if (await settleFromRecord(createdId) || !isCurrent()) return;
      }
      if (outcome === 'conflict') {
        Alert.alert(
          'Session already active',
          'You already have an active Safe Return session. Cancel or confirm that one before starting a new one.',
        );
      } else if (outcome === 'createFailed') {
        Alert.alert('Error', 'Could not confirm setup. Check Safe Return before trying again.');
      } else if (outcome === 'startFailed') {
        Alert.alert('Error', 'Timer start could not be confirmed. Check Safe Return before trying again.');
      } else if (outcome === 'startedContactsNotSaved') {
        // The server's `trusted_contacts_not_saved` warning used to be dropped: the traveller believed the people
        // they chose would be alerted if the timer ran out, and none would be. The sheet has already closed
        // (runHandleStart), so the alert waits out the dismissal — an alert raised mid-dismissal can be lost on iOS.
        setTimeout(() => login?.isCurrent() && Alert.alert(
          'Your contacts were NOT saved',
          'Your Safe Return timer is running, but we could not save your trusted contacts. They will not be alerted if you miss your check-in — please add them again.',
        ), 400);
      }
      // 'started' → onStarted + onClose already fired inside runHandleStart
    } finally {
      startLock.current = false;
      setSaving(false);
    }
  }

  return (
    <Modal visible={modalVisible} dirty={saving ? false : undefined} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => { if (!saving) onClose(); }}><ClockRoom sheet />
      {pendingTimer ? null : <DraftChoices now={[timerMinutes, escalationLevel, [...selectedContacts], liveShareEnabled, notifyHostEnabled, notifyTripCrewEnabled]} saved={[30, 0, [], false, false, false]} />}
      <KeyboardSafeScrollView offset={insets.top} style={styles.root}>
        {/* Header */}
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            <Shield size={20} color={color.deep} />
            <Text style={styles.title}>Safe Return</Text>
          </View>
          <DraftDismiss accessibilityRole="button" accessibilityLabel="Close Safe Return setup" disabled={saving} onPress={onClose} hitSlop={12}>
            <X size={22} color={color.mute} />
          </DraftDismiss>
        </View>

        <FormScrollView
          style={styles.body}
          contentContainerStyle={{ paddingBottom: 40 }}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {pendingTimer ? (
            <SafeReturnPendingReview key={scope}
              session={pendingTimer}
              onStarted={(session) => { if (isCurrent()) { onStarted?.(session.id); onClose(); } }}
              onEnded={() => { if (isCurrent()) setPendingTimer(null); }}
            />
          ) : <>
          {unresolved ? (
            <View style={styles.reasonBanner} testID="safe-return-check-unresolved">
              <Info size={14} color={color.signal} />
              <Text style={[styles.reasonText, { color: color.signal }]}>
                We couldn&apos;t check whether you already have a Safe Return timer.
              </Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Check again" accessibilityState={{ busy: rechecking }} disabled={rechecking || saving} onPress={checkAgain} hitSlop={8}>
                {rechecking ? <ActivityIndicator color={color.deep} /> : <Text style={styles.whyLabel}>Check again</Text>}
              </Pressable>
            </View>
          ) : null}
          {/* Suggestion reason */}
          {suggestionReason ? (
            <View style={styles.reasonBanner}>
              <Info size={14} color={color.deep} />
              <Text style={styles.reasonText}>{suggestionReason}</Text>
            </View>
          ) : null}

          {/* Why Safe Return */}
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: showWhyExpanded }} style={styles.whyRow} onPress={() => setShowWhyExpanded((v) => !v)}>
            <Text style={styles.whyLabel}>Why Safe Return?</Text>
            {showWhyExpanded ? <ChevronUp size={16} color={color.mute} /> : <ChevronDown size={16} color={color.mute} />}
          </Pressable>
          {showWhyExpanded && (
            <Text style={styles.whyBody}>
              Safe Return lets you set a timer for when you expect to be back. If you miss the check-in, we'll prompt you
              and — based on your settings — can quietly alert your trusted contacts. No emergency services are contacted
              automatically; all actions are your choice.
            </Text>
          )}

          {/* Timer picker */}
          <Text style={styles.sectionLabel}>Check-in timer</Text>
          {layoverSessionId ? <Text testID="layover-certified-timer">Airport return deadline: {certifiedDeadline ? clockTime(certifiedDeadline) : 'Checked by the server when you start'}. This timer cannot be extended.</Text> : <View style={styles.optionRow}>
            {TIMER_OPTIONS.map((opt) => (
              <Pressable
                key={opt.label}
                style={[styles.chip, timerMinutes === opt.minutes && styles.chipActive]}
                accessibilityRole="radio" accessibilityState={{checked:timerMinutes === opt.minutes,disabled:saving}}
                disabled={saving} onPress={() => setTimerMinutes(opt.minutes)}
              >
                <Text style={[styles.chipText, timerMinutes === opt.minutes && styles.chipTextActive]}>
                  {opt.label}
                </Text>
              </Pressable>
            ))}
            {planEndMinutes && (
              <Pressable
                key="plan-ends"
                style={[styles.chip, byPlanEnd && !planEndChanged && styles.chipActive]}
                accessibilityRole="radio" accessibilityLabel="Until plan ends"
                accessibilityHint={`About ${planEndMinutes.minutes} minutes. Recalculated when you start.`}
                accessibilityState={{checked:byPlanEnd && !planEndChanged,disabled:saving}}
                disabled={saving} onPress={() => setTimerMinutes(planEndMinutes)}
              >
                <Text style={[styles.chipText, byPlanEnd && !planEndChanged && styles.chipTextActive]}>
                  Until plan ends
                </Text>
              </Pressable>
            )}
          </View>

          }
          {planEndChanged && !saving ? <Text accessibilityLiveRegion="polite" style={styles.emptyMsg}>The end of this plan has changed. Choose the timer again.</Text> : null}
          {/* Escalation level */}
          <Text style={styles.sectionLabel}>If I miss the check-in…</Text>
          {ESCALATION_OPTIONS.filter(opt => opt.level !== 3 || tripId).map((opt) => (
            <Pressable
              key={opt.level}
              style={[styles.escalationRow, escalationLevel === opt.level && styles.escalationRowActive]}
              accessibilityRole="radio" accessibilityLabel={opt.label} accessibilityHint={opt.desc}
              accessibilityState={{checked:escalationLevel === opt.level, disabled:saving}}
              disabled={saving} onPress={() => selectEscalation(opt.level)}
            >
              <View style={[styles.radio, escalationLevel === opt.level && styles.radioActive]} />
              <View style={{ flex: 1 }}>
                <Text style={styles.escalationLabel}>{opt.label}</Text>
                <Text style={styles.escalationDesc}>{opt.desc}</Text>
              </View>
            </Pressable>
          ))}

          {/* Trusted contacts (shown when escalation >= 1) */}
          {escalationLevel >= 1 && (
            <>
              <Text style={styles.sectionLabel}>Contacts to alert</Text>
              {contactsLoading ? (
                <ActivityIndicator color={color.deep} style={{ marginVertical: space.md }} />
              ) : (
                <>
                  <Text style={styles.emptyMsg}>Only in-app contacts can receive Safe Return alerts. SMS and email alerts are unavailable.</Text>
                  {/* In-app trusted contacts */}
                  {trustedContacts.length > 0 && (
                    <>
                      <Text style={styles.contactGroupLabel}>People on this app</Text>
                      {trustedContacts.map((c) => (
                        <Pressable
                          key={c.userId}
                          accessibilityRole="checkbox" accessibilityLabel={primaryIdentityText(c)} accessibilityValue={spokenValue(handleUnderName(c))}
                          accessibilityState={{checked:selectedContacts.has(c.userId), disabled:saving}} disabled={saving}
                          style={[styles.contactRow, selectedContacts.has(c.userId) && styles.contactRowActive]}
                          onPress={() => toggleContact(c.userId)}
                        >
                          <View style={[styles.checkBox, selectedContacts.has(c.userId) && styles.checkBoxActive]}>
                            {selectedContacts.has(c.userId) && <Text style={styles.checkMark}>✓</Text>}
                          </View>
                          <View>
                            <Text style={styles.contactName}>{primaryIdentityText(c)}</Text>
                            {handleUnderName(c) ? <Text style={styles.contactHandle}>{handleUnderName(c)}</Text> : null}
                          </View>
                        </Pressable>
                      ))}
                    </>
                  )}

                  {trustedContacts.length === 0 && (
                    <Text style={styles.emptyMsg}>
                      {contactsLoadError
                        // We could not find out. Saying "no contacts saved yet"
                        // here would tell a user setting up a safety timer that
                        // their alert list is empty when it may be full.
                        ? "Couldn't load your contacts."
                        : 'No in-app contacts available. Follow people in the app or choose Notify me only.'}
                    </Text>
                  )}
                </>
              )}
            </>
          )}

          {/* Toggles */}
          <Text style={styles.sectionLabel}>Options</Text>

          {escalationLevel >= 2 && (
            <View style={styles.toggleRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.toggleLabel}>Share my approximate area</Text>
                <Text style={styles.toggleSub}>Contacts see city/district only, never exact GPS</Text>
              </View>
              <Switch
                accessibilityLabel="Share my approximate area"
                disabled={saving} accessibilityState={{checked:liveShareEnabled, disabled:saving}} value={liveShareEnabled}
                onValueChange={setLiveShareEnabled}
                trackColor={{ true: color.deep }}
              />
            </View>
          )}

          {tripId && escalationLevel === 3 && (
            <>
              <View style={styles.toggleRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.toggleLabel}>Notify trip host</Text>
                  <Text style={styles.toggleSub}>Host gets a calm heads-up if you miss check-in</Text>
                </View>
                <Switch
                  accessibilityLabel="Notify trip host"
                  disabled={saving} accessibilityState={{checked:notifyHostEnabled, disabled:saving}} value={notifyHostEnabled}
                  onValueChange={setNotifyHostEnabled}
                  trackColor={{ true: color.deep }}
                />
              </View>
              <View style={styles.toggleRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.toggleLabel}>Notify trip crew</Text>
                  <Text style={styles.toggleSub}>Fellow trip members get a calm notification</Text>
                </View>
                <Switch
                  accessibilityLabel="Notify trip crew"
                  disabled={saving} accessibilityState={{checked:notifyTripCrewEnabled, disabled:saving}} value={notifyTripCrewEnabled}
                  onValueChange={setNotifyTripCrewEnabled}
                  trackColor={{ true: color.deep }}
                />
              </View>
            </>
          )}

          {/* Emergency note */}
          <Text style={styles.sectionLabel}>Emergency note (optional)</Text>
          <DraftInput
            accessibilityLabel="Emergency note" editable={!saving}
            style={styles.noteInput}
            value={emergencyNote}
            onChangeText={setEmergencyNote}
            placeholder="e.g. I'll be at the night market near Khao San Rd"
            placeholderTextColor={color.mute}
            multiline
            maxLength={500}
          />

          {/* Privacy callout */}
          <View style={styles.privacyBox}>
            <Text style={styles.privacyText}>
              {trustedCircleEnabled
                ? 'If you miss check-in, only the contacts and trip alerts you choose can be notified.'
                : 'Only you will be reminded.'} Exact GPS is never shared. Emergency services are never contacted automatically.
            </Text>
          </View>

          {/* Start button */}
          <Pressable
            style={[styles.startBtn, saving && { opacity: 0.6 }]}
            accessibilityRole="button" accessibilityLabel="Start Safe Return" accessibilityState={{busy:saving, disabled:saving}}
            onPress={handleStart}
            disabled={saving}
          >
            {saving
              ? <ActivityIndicator color="#fff" />
              : <Text style={styles.startBtnText}>Start Safe Return</Text>
            }
          </Pressable>
          </>}
        </FormScrollView>
      </KeyboardSafeScrollView>
    </Modal>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.paper },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: space.lg, paddingVertical: space.md,
    borderBottomWidth: 1, borderBottomColor: color.haze,
    backgroundColor: color.paperRaised,
  },
  headerLeft: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  title: { ...t.bodyStrong, color: color.ink, fontSize: 17 },
  body: { flex: 1, paddingHorizontal: space.lg },
  reasonBanner: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    backgroundColor: '#EAF2F4', borderRadius: radius.md,
    padding: space.md, marginTop: space.lg,
  },
  reasonText: { ...t.small, color: color.deep, flex: 1, fontSize: 13 },
  whyRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingVertical: space.md, marginTop: space.sm,
  },
  whyLabel: { ...t.bodyStrong, color: color.deep, fontSize: 13 },
  whyBody: { ...t.small, color: color.mute, fontSize: 12, lineHeight: 18, marginBottom: space.md },
  sectionLabel: { ...t.bodyStrong, color: color.ink, fontSize: 13, marginTop: space.lg, marginBottom: space.sm },
  optionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: {
    paddingHorizontal: space.md, paddingVertical: 7, borderRadius: radius.pill,
    borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised,
  },
  chipActive: { backgroundColor: color.deep, borderColor: color.deep },
  chipText: { ...t.small, color: color.ink, fontSize: 12, fontWeight: '600' },
  chipTextActive: { color: '#fff' },
  escalationRow: {
    flexDirection: 'row', alignItems: 'flex-start', gap: space.md,
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze, padding: space.md, marginBottom: space.sm,
  },
  escalationRowActive: { borderColor: color.deep, backgroundColor: '#EAF2F4' },
  radio: {
    width: icon.s18, height: icon.s18, borderRadius: icon.s18 / 2, borderWidth: 2, borderColor: color.haze, marginTop: 2,
  },
  radioActive: { borderColor: color.deep, backgroundColor: color.deep },
  escalationLabel: { ...t.bodyStrong, color: color.ink, fontSize: 13 },
  escalationDesc: { ...t.small, color: color.mute, fontSize: 11, lineHeight: 16 },
  contactRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze, padding: space.md, marginBottom: space.sm,
  },
  contactRowActive: { borderColor: color.deep },
  checkBox: {
    width: 20, height: 20, borderRadius: 4, borderWidth: 2, borderColor: color.haze,
    alignItems: 'center', justifyContent: 'center',
  },
  checkBoxActive: { backgroundColor: color.deep, borderColor: color.deep },
  checkMark: { color: '#fff', fontSize: 12, fontWeight: '700' },
  contactName: { ...t.bodyStrong, color: color.ink, fontSize: 13 },
  contactHandle: { ...t.small, color: color.mute, fontSize: 11 },
  emptyMsg: { ...t.small, color: color.mute, fontSize: 12 },
  contactGroupLabel: { ...t.small, color: color.mute, fontSize: 11, fontWeight: '600', marginTop: space.sm, marginBottom: 4, textTransform: 'uppercase', letterSpacing: 0.5 },
  methodBadge: { backgroundColor: color.haze, borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 3 },
  methodBadgeText: { ...t.small, color: color.ink, fontSize: 10, fontWeight: '600' },
  toggleRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze, padding: space.md, marginBottom: space.sm,
  },
  toggleLabel: { ...t.bodyStrong, color: color.ink, fontSize: 13 },
  toggleSub: { ...t.small, color: color.mute, fontSize: 11 },
  noteInput: {
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze, padding: space.md,
    ...t.body, color: color.ink, fontSize: 13, minHeight: 80, textAlignVertical: 'top',
  },
  privacyBox: {
    backgroundColor: '#F0F7F4', borderRadius: radius.md, padding: space.md, marginTop: space.lg,
  },
  privacyText: { ...t.small, color: '#2D6A4F', fontSize: 12, lineHeight: 18 },
  startBtn: {
    backgroundColor: color.deep, borderRadius: radius.md, padding: space.lg,
    alignItems: 'center', marginTop: space.xl,
  },
  startBtnText: { ...t.bodyStrong, color: '#fff', fontSize: 15 },
});
