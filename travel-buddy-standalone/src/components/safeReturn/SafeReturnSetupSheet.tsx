/**
 * SafeReturnSetupSheet
 *
 * Bottom sheet / modal for configuring and starting a Safe Return session.
 * Shown when the user taps "Set up Safe Return" from a plan item or settings.
 */
import React, { useState, useEffect, useRef } from 'react';
import {
  View, Text, Modal, ScrollView, Pressable, Switch,
  TextInput, StyleSheet, ActivityIndicator, Alert,
} from 'react-native';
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
import { captureMessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';
import { usePrivateSurfaceKey } from '../../hooks/usePrivateSurfaceKey.ts';
import { runContactLoad } from './SafeReturnSetupSheet.contactLoad';
import {
  listEmergencyContacts,
  type EmergencyContact,
} from '../../services/emergencyContacts.ts';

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
  const scope = usePrivateSurfaceKey();
  const key = JSON.stringify([scope, props.tripId, props.planItemId, props.layoverSessionId, props.certifiedDeadline, props.planEndsAt]);
  return <SetupForm key={key} {...props} />;
}

function SetupForm({ onClose, onStarted, planItemId, tripId, planEndsAt, suggestionReason, onCheckingChange, onSlowCheck, layoverSessionId, certifiedDeadline }: Props) {
  const insets = useSafeAreaInsets();
  const [timerMinutes, setTimerMinutes] = useState<number | null | ReturnType<typeof remainingPlanMinutes>>(30);
  const planEndMinutes = remainingPlanMinutes(planEndsAt);
  const byPlanEnd = timerMinutes !== null && typeof timerMinutes === 'object';
  const [escalationLevel, setEscalationLevel] = useState<0 | 1 | 2 | 3>(0);
  const trustedCircleEnabled = escalationLevel >= 1;
  const [owner] = useState(captureMessagingOwnerRequest);
  const mounted = useRef(true);
  React.useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const isCurrent = () => mounted.current && owner?.isCurrent() === true;
  const [liveShareEnabled, setLiveShareEnabled] = useState(false);
  const [notifyHostEnabled, setNotifyHostEnabled] = useState(false);
  const [notifyTripCrewEnabled, setNotifyTripCrewEnabled] = useState(false);
  const [emergencyNote, setEmergencyNote] = useState('');
  const [trustedContacts, setTrustedContacts] = useState<TrustedContact[]>([]);
  const [selectedContacts, setSelectedContacts] = useState<Set<string>>(new Set());
  const [emergencyContacts, setEmergencyContacts] = useState<EmergencyContact[]>([]);
  const [selectedEmergencyContacts, setSelectedEmergencyContacts] = useState<Set<string>>(new Set());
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
  useEffect(() => {
    if (!owner) {
      onCheckingChange?.(false);
      Alert.alert('Sign in required', 'Please sign in again to set up Safe Return.');
      onClose();
      return;
    }
    const controller = new AbortController();
    const context = { owner, isCurrent, signal:controller.signal };
    let timer: ReturnType<typeof setTimeout> | undefined;
    function openForm(result?: OpenEffectResult) {
      if (!isCurrent() || !handle.isLive()) return;
      if (result?.pending) setPendingTimer(result.pending as SafeReturnSession);
      if (result?.unresolved) setUnresolved(true);
      setModalVisible(true);
      setContactsLoading(true);
      void runContactLoad({
        getTrustedContacts: () => getTrustedContacts(context),
        listEmergencyContacts: () => listEmergencyContacts(context),
      }).then(result => {
        if (!handle.isLive() || !isCurrent()) return;
        setTrustedContacts(result.trustedContacts);
        setEmergencyContacts(result.emergencyContacts);
        setContactsLoadError(result.loadError);
        setContactsLoading(false);
      });
    }

    // Both normal opening and the slow-check fallback use this review's owner.
    const handle = startCheckedOpenEffect({
      onCheckingChange,
      onStarted: id => { if (isCurrent()) onStarted?.(id); },
      onClose: () => { if (isCurrent()) onClose(); },
      getActiveSession: () => getActiveSession(context),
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
    if (!owner) return false;
    const read = await readTimerRecovery({ owner, isCurrent });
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
    if (rechecking || saving || !owner) return;
    setRechecking(true);
    const read = await readTimerRecovery({ owner, isCurrent });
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
      setSelectedEmergencyContacts(new Set());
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

  function toggleEmergencyContact(id: string) {
    setSelectedEmergencyContacts((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  async function handleStart() {
    if (startLock.current || rechecking || pendingTimer || !owner || !isCurrent()) return;
    const remaining = byPlanEnd ? remainingPlanMinutes(timerMinutes.end) : null;
    if (!layoverSessionId && byPlanEnd && !remaining) {
      Alert.alert('Choose another timer', 'The plan end is outside the available timer range. Select a different check-in time.');
      return;
    }
    const duration = byPlanEnd ? remaining?.minutes : timerMinutes ?? undefined;
    startLock.current = true;
    setSaving(true);
    let createdId: string | null = null;
    try {
      const context = { owner, isCurrent };
      const shareArea = escalationLevel >= 2 && liveShareEnabled;
      const notifyTrip = Boolean(tripId) && escalationLevel === 3;
      const contacts: SafeReturnContactInput[] = !trustedCircleEnabled ? [] : [
        ...trustedContacts
          .filter((c) => selectedContacts.has(c.userId))
          .map((c) => ({
            contactUserId: c.userId,
            contactName: c.displayName,
            contactMethod: 'in_app' as const,
            canReceiveLiveLocation: shareArea,
          })),
        ...emergencyContacts
          .filter((ec) => selectedEmergencyContacts.has(ec.id))
          .map((ec) => ({
            contactName: ec.name,
            contactPhone: ec.phone ?? undefined,
            contactEmail: ec.email ?? undefined,
            contactMethod: ec.notifyMethod,
            canReceiveLiveLocation: shareArea && ec.notifyMethod !== 'sms',
          })),
      ];

      const outcome = await runHandleStart({
        createSession: async () => { const created = await createSession({
          timerMinutes: layoverSessionId ? undefined : duration, layoverSessionId,
          escalationLevel,
          trustedCircleEnabled,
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
        setTimeout(() => owner.isCurrent() && Alert.alert(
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
    <Modal visible={modalVisible} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => { if (!saving) onClose(); }}>
      <KeyboardSafeScrollView offset={insets.top} style={styles.root}>
        {/* Header */}
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            <Shield size={20} color={color.deep} />
            <Text style={styles.title}>Safe Return</Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="Close Safe Return setup" disabled={saving} onPress={onClose} hitSlop={12}>
            <X size={22} color={color.mute} />
          </Pressable>
        </View>

        <ScrollView
          style={styles.body}
          contentContainerStyle={{ paddingBottom: 40 }}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {pendingTimer ? (
            <SafeReturnPendingReview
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
              <Pressable accessibilityRole="button" accessibilityLabel="Check again" disabled={rechecking || saving} onPress={checkAgain} hitSlop={8}>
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
          <Pressable style={styles.whyRow} onPress={() => setShowWhyExpanded((v) => !v)}>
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
          {layoverSessionId ? <Text testID="layover-certified-timer">Airport return deadline: {certifiedDeadline ? new Date(certifiedDeadline).toLocaleTimeString() : 'Checked by the server when you start'}. This timer cannot be extended.</Text> : <View style={styles.optionRow}>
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
                style={[styles.chip, byPlanEnd && styles.chipActive]}
                accessibilityRole="radio" accessibilityLabel="Until plan ends"
                accessibilityHint={`About ${planEndMinutes.minutes} minutes. Recalculated when you start.`}
                accessibilityState={{checked:byPlanEnd,disabled:saving}}
                disabled={saving} onPress={() => setTimerMinutes(planEndMinutes)}
              >
                <Text style={[styles.chipText, byPlanEnd && styles.chipTextActive]}>
                  Until plan ends
                </Text>
              </Pressable>
            )}
          </View>

          }{/* Escalation level */}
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
                  {/* Profile-level emergency contacts */}
                  {emergencyContacts.length > 0 && (
                    <>
                      <Text style={styles.contactGroupLabel}>Saved emergency contacts</Text>
                      {emergencyContacts.map((ec) => (
                        <Pressable
                          key={ec.id}
                          accessibilityRole="checkbox" accessibilityLabel={ec.name}
                          accessibilityState={{checked:selectedEmergencyContacts.has(ec.id), disabled:saving}} disabled={saving}
                          style={[styles.contactRow, selectedEmergencyContacts.has(ec.id) && styles.contactRowActive]}
                          onPress={() => toggleEmergencyContact(ec.id)}
                        >
                          <View style={[styles.checkBox, selectedEmergencyContacts.has(ec.id) && styles.checkBoxActive]}>
                            {selectedEmergencyContacts.has(ec.id) && <Text style={styles.checkMark}>✓</Text>}
                          </View>
                          <View style={{ flex: 1 }}>
                            <Text style={styles.contactName}>{ec.name}</Text>
                            {ec.label ? <Text style={styles.contactHandle}>{ec.label}</Text> : null}
                          </View>
                          <View style={styles.methodBadge}>
                            <Text style={styles.methodBadgeText}>
                              {ec.notifyMethod === 'sms' ? 'SMS' : ec.notifyMethod === 'email' ? 'Email' : 'In-app'}
                            </Text>
                          </View>
                        </Pressable>
                      ))}
                    </>
                  )}

                  {/* In-app trusted contacts */}
                  {trustedContacts.length > 0 && (
                    <>
                      <Text style={styles.contactGroupLabel}>People on this app</Text>
                      {trustedContacts.map((c) => (
                        <Pressable
                          key={c.userId}
                          accessibilityRole="checkbox" accessibilityLabel={c.displayName ?? c.handle ?? 'Traveler'}
                          accessibilityState={{checked:selectedContacts.has(c.userId), disabled:saving}} disabled={saving}
                          style={[styles.contactRow, selectedContacts.has(c.userId) && styles.contactRowActive]}
                          onPress={() => toggleContact(c.userId)}
                        >
                          <View style={[styles.checkBox, selectedContacts.has(c.userId) && styles.checkBoxActive]}>
                            {selectedContacts.has(c.userId) && <Text style={styles.checkMark}>✓</Text>}
                          </View>
                          <View>
                            <Text style={styles.contactName}>{c.displayName ?? c.handle ?? 'Traveler'}</Text>
                            {c.handle ? <Text style={styles.contactHandle}>@{c.handle}</Text> : null}
                          </View>
                        </Pressable>
                      ))}
                    </>
                  )}

                  {emergencyContacts.length === 0 && trustedContacts.length === 0 && (
                    <Text style={styles.emptyMsg}>
                      {contactsLoadError
                        // We could not find out. Saying "no contacts saved yet"
                        // here would tell a user setting up a safety timer that
                        // their alert list is empty when it may be full.
                        ? "Couldn't load your contacts."
                        : 'No contacts saved yet. Add emergency contacts in Settings, or follow people on the app.'}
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
          <TextInput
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
        </ScrollView>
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
