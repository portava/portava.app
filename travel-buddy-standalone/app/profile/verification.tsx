/**
 * Verification — shows the user's current verification status and lets them
 * submit a verification request. Uses the existing verification service which
 * talks to POST /api/verification/session and GET /api/verification/status.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, ActivityIndicator, StyleSheet, Linking, Alert,
} from 'react-native';
import { router } from 'expo-router';
import {
  Ban, BadgeCheck, Check, CheckCircle, Clock, Handshake, KeyRound, Lock, RefreshCw, Shield, ShieldAlert, ShieldCheck, XCircle, type LucideIcon,
} from 'lucide-react-native';
import { SettingsButton, SettingsDivider, SettingsHeaderButton, SettingsNote, SettingsScreen, SettingsSection } from '../../src/components/settings/SettingsUI.tsx';
import { TicketShape } from '../../src/components/ui/Ticket.tsx';
import {
  getVerificationStatus, createVerificationSession,
  type VerificationStatusResult, type VerificationLevel, type NormalizedVerificationStatus,
} from '../../src/services/verification';
import { brand, voice } from '../../src/theme/brand.ts'; import { errorCopy } from '../../src/lib/errorCopy'; import { useOnScreen } from '../../src/hooks/useIsOnScreen.ts';
import { space } from '../../src/theme/tokens'; import { verificationFailureCopy, verificationRetryAllowed, VERIFICATION_NEVER_STORED, VERIFICATION_KEPT, AGE_POLICY_ROUTE } from '../../src/lib/verificationDisclosure'; // one line: census-trust cites this file by line

// ── Status helpers ────────────────────────────────────────────────────────────

const LEVEL_LABELS: Record<VerificationLevel, string> = {
  none:             'Not Verified',
  id_verified:      'ID Verified',
  id_selfie_verified: 'ID + Selfie Verified',
};

const STATUS_LABELS: Record<NormalizedVerificationStatus, string> = {
  created:    'Session created',
  pending:    'Pending review',
  processing: 'Processing',
  verified:   'Verified',
  failed:     'Verification failed',
  expired:    'Session expired',
  canceled:   'Canceled',
};

const POLL_INTERVAL_MS = 4_000;
const ACTIVE_STATUSES: NormalizedVerificationStatus[] = ['created', 'pending', 'processing'];

/** The ticket of the brand: orange once the check is passed. */
function StatusIcon({ level }: { level: VerificationLevel }) {
  const on = level !== 'none';
  return (
    <View style={v.ticket}>
      <View style={StyleSheet.absoluteFill}><TicketShape width={84} height={60} fill={on ? brand.orange : brand.ink} /></View>
      {/* In a box of its own: on web a bare drawing lies under the ticket, whatever the order here. */}
      <View>{on ? <ShieldCheck size={32} color={brand.ink} strokeWidth={2.2} /> : <Shield size={32} color={brand.paper} strokeWidth={2.2} />}</View>
    </View>
  );
}

/** One line of a list that only says something. */
function Fact({ icon: Icon, children }: { icon: LucideIcon; children: string }) {
  return (
    <View style={v.fact}>
      <View style={v.factIcon}><Icon size={20} color={brand.ink} strokeWidth={2.2} /></View>
      <Text style={v.factText}>{children}</Text>
    </View>
  );
}

/** A heading with buttons below it instead of a panel. */
function Step({ title, hint, children }: { title?: string; hint: string; children: React.ReactNode }) {
  return (
    <View style={v.step}>
      {title ? <Text accessibilityRole="header" style={v.stepTitle}>{title}</Text> : null}
      <Text style={v.stepHint}>{hint}</Text>
      <View style={v.stepButtons}>{children}</View>
    </View>
  );
}

// ── Screen ────────────────────────────────────────────────────────────────────

export default function VerificationScreen() {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [status, setStatus] = useState<VerificationStatusResult | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null); const onScreen = useOnScreen(); // a page opened from here covers this one, which stays mounted
  const aliveRef = useRef(true);

  const loadStatus = useCallback(async (quiet = false) => {
    if (!quiet) setRefreshing(true);
    const res = await getVerificationStatus();
    if (!aliveRef.current) return;
    if (res.ok) {
      setStatus(res.result);
      setFetchError(null);
    } else {
      setFetchError(errorCopy(res.error, 'Your verification status could not be loaded. Please try again.'));
    }
    setLoading(false);
    setRefreshing(false);
  }, []);

  // Poll while a session is active
  useEffect(() => {
    aliveRef.current = true;
    loadStatus();
    return () => {
      aliveRef.current = false;
      if (pollTimer.current) clearTimeout(pollTimer.current);
    };
  }, [loadStatus]);

  useEffect(() => {
    if (pollTimer.current) clearTimeout(pollTimer.current);
    const rowStatus = status?.verificationRow?.status;
    if (onScreen && rowStatus && ACTIVE_STATUSES.includes(rowStatus)) {
      pollTimer.current = setTimeout(() => loadStatus(true), POLL_INTERVAL_MS);
    }
  }, [status, loadStatus, onScreen]);

  const handleStartVerification = async (level: 'id' | 'id_selfie') => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const res = await createVerificationSession(level);
      if (!res.ok) {
        Alert.alert('Could not start verification', errorCopy(res.error, 'Please try again.'));
        return;
      }
      const { redirectUrl } = res.result;
      if (redirectUrl) {
        // Open the provider redirect (mock deep link or real provider URL)
        const canOpen = await Linking.canOpenURL(redirectUrl).catch(() => false);
        if (canOpen) {
          await Linking.openURL(redirectUrl).catch(() => Alert.alert('Verification page not opened', 'Please try again.'));
        } else {
          Alert.alert('Verification started', 'Your verification request has been submitted. Check back shortly for a status update.');
        }
      }
      // Reload status after kicking off
      await loadStatus();
    } finally {
      setSubmitting(false);
    }
  };

  const level = status?.verificationLevel ?? 'none';
  const row = status?.verificationRow ?? null;
  const isActive = row?.status ? ACTIVE_STATUSES.includes(row.status) : false;
  const isFailed = row?.status === 'failed' || row?.status === 'expired';
  const isVerified = level !== 'none'; const retryAllowed = verificationRetryAllowed(row); // census-trust §31 (TV-2d): an underage result is not re-offered

  return (
    <SettingsScreen
      title="Verification"
      right={(
        <SettingsHeaderButton
          icon={RefreshCw}
          label="Refresh verification status"
          onPress={() => loadStatus()}
          disabled={refreshing || loading}
          busy={refreshing}
        />
      )}
    >
      {loading ? (
        <View style={v.center}>
          <ActivityIndicator color={brand.ink} size="large" />
        </View>
      ) : fetchError ? (
        <View style={v.failed}>
          <SettingsNote icon={ShieldAlert} tone="danger" alert>{fetchError}</SettingsNote>
          <SettingsButton tone="ink" small label="Retry" onPress={() => loadStatus()} />
        </View>
      ) : (
        <>
          {/* Status card */}
          <SettingsSection>
            <View style={v.status}>
              <StatusIcon level={level} />
              <View style={v.statusWords}>
                <Text style={v.levelLabel}>{LEVEL_LABELS[level]}</Text>
                {isVerified && status?.verifiedAt ? (
                  <Text style={v.verifiedAt}>
                    Verified {new Date(status.verifiedAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}
                  </Text>
                ) : null}
              </View>
            </View>
          </SettingsSection>

          {/* Current session row */}
          {row ? (
            <SettingsSection title="Latest request">
              <View style={v.sessionRow}>
                <View style={v.sessionIcon}>
                  {isActive ? (
                    <Clock size={20} color={brand.ink} strokeWidth={2.2} />
                  ) : row.status === 'verified' ? (
                    <CheckCircle size={20} color="#2E7D5B" strokeWidth={2.2} />
                  ) : (
                    <XCircle size={20} color="#B3261E" strokeWidth={2.2} />
                  )}
                </View>
                <View style={v.sessionBody}>
                  <Text style={v.sessionStatus}>
                    {STATUS_LABELS[row.status] ?? row.status}
                  </Text>
                  {row.failureReason ? (
                    <Text style={v.sessionHint}>
                      {verificationFailureCopy(row.failureReason)}
                    </Text>
                  ) : null}
                  {isActive ? (
                    <Text style={v.sessionHint}>Checking for updates…</Text>
                  ) : null}
                  <Text style={v.sessionDate}>
                    Submitted {new Date(row.createdAt).toLocaleDateString('en-US', {
                      month: 'short', day: 'numeric', year: 'numeric',
                    })}
                  </Text>
                </View>
              </View>
            </SettingsSection>
          ) : null}

          {/* What verification unlocks */}
          <SettingsSection title="What you get">
            {[
              { icon: BadgeCheck, text: 'Verified badge on your passport' },
              { icon: Handshake, text: 'Higher trust score for meetups' },
              { icon: KeyRound, text: 'Access to verified-only features' },
            ].map((item, i) => (
              <React.Fragment key={item.text}>
                {i > 0 ? <SettingsDivider /> : null}
                <Fact icon={item.icon}>{item.text}</Fact>
              </React.Fragment>
            ))}
          </SettingsSection>
          <PrivacyDisclosure />
          {/* CTA */}
          {!isActive && (!isVerified || isFailed) && retryAllowed ? (
            <Step
              title="Get verified"
              hint="Choose a verification level. A basic ID check is quick; adding a selfie provides the highest trust level."
            >
              <SettingsButton
                label="ID Verification"
                accessibilityLabel="ID Verification"
                onPress={() => handleStartVerification('id')}
                busy={submitting}
                disabled={submitting}
              />
              <SettingsButton
                tone="main"
                label="ID + Selfie"
                accessibilityLabel="ID + Selfie"
                onPress={() => handleStartVerification('id_selfie')}
                busy={submitting}
                disabled={submitting}
              />
            </Step>
          ) : null}

          {/* AGE REQUIREMENT: in place of the check, which is not offered again */}
          {!retryAllowed && !isActive ? (
            <Step title="Age requirement" hint="Running the check again won't change this result, so it isn't offered here.">
              <SettingsButton tone="main" label="See age requirements" onPress={() => router.push(AGE_POLICY_ROUTE as any)} />
            </Step>
          ) : null}

          {isVerified && !isActive && retryAllowed ? (
            <Step hint="Your identity is verified. You can re-verify to upgrade your verification level.">
              <SettingsButton
                label="Re-verify (ID + Selfie)"
                accessibilityLabel="Re-verify (ID + Selfie)"
                onPress={() => handleStartVerification('id_selfie')}
                busy={submitting}
                disabled={submitting}
              />
            </Step>
          ) : null}

          <SettingsNote icon={Lock}>
            Verification is handled securely. No document images are stored on our servers.
          </SettingsNote>
        </>
      )}
    </SettingsScreen>
  );
}

/**
 * "What we never store" (census-trust §31, TV-2b) — the plan's intro is
 * what / why / WHAT WE NEVER STORE, and the screen had no privacy disclosure.
 * Rendered above the Get verified buttons, so it is read before the hand-off.
 * The lists are facts about the identity_verifications schema, pinned by
 * src/lib/__tests__/verificationDisclosure.test.ts.
 */
function PrivacyDisclosure() {
  return (
    <>
      <SettingsSection title="What we never store">
        {VERIFICATION_NEVER_STORED.map((item, i) => (
          <React.Fragment key={item.label}>
            {i > 0 ? <SettingsDivider /> : null}
            <Fact icon={Ban}>{item.label}</Fact>
          </React.Fragment>
        ))}
      </SettingsSection>
      <SettingsSection title="What we keep">
        {VERIFICATION_KEPT.map((item, i) => (
          <React.Fragment key={item.label}>
            {i > 0 ? <SettingsDivider /> : null}
            <Fact icon={Check}>{item.label}</Fact>
          </React.Fragment>
        ))}
      </SettingsSection>
    </>
  );
}

const v = StyleSheet.create({
  center: { paddingVertical: 80, alignItems: 'center' },
  failed: { gap: space.md },
  status: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.lg, padding: space.xl },
  statusWords: { flexGrow: 1, flexShrink: 1, flexBasis: 150, gap: 2 },
  ticket: { width: 84, height: 60, alignItems: 'center', justifyContent: 'center' },
  levelLabel: { ...voice.section, color: brand.ink },
  verifiedAt: { fontSize: 15, lineHeight: 20, color: brand.secondary },
  sessionRow: { flexDirection: 'row', alignItems: 'flex-start', padding: space.lg, gap: space.md },
  sessionIcon: { width: 40, height: 40, borderRadius: 13, backgroundColor: brand.paper, alignItems: 'center', justifyContent: 'center' },
  sessionBody: { flex: 1, gap: 4 },
  sessionStatus: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  sessionHint: { fontSize: 15, lineHeight: 21, color: brand.ink },
  sessionDate: { fontSize: 14, lineHeight: 19, color: brand.secondary },
  fact: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md, paddingHorizontal: space.lg, paddingVertical: 14 },
  factIcon: { paddingTop: 1 },
  factText: { flex: 1, fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.ink },
  step: { gap: space.xs },
  stepTitle: { ...voice.card, color: brand.ink, marginBottom: 4 },
  stepHint: { fontSize: 15, lineHeight: 21, color: brand.secondary },
  stepButtons: { gap: space.md, marginTop: space.md },
});
