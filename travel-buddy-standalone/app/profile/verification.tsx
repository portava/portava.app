/**
 * Verification — shows the user's current verification status and lets them
 * submit a verification request. Uses the existing verification service which
 * talks to POST /api/verification/session and GET /api/verification/status.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, ScrollView, Pressable, ActivityIndicator, StyleSheet, Linking, Alert,
} from 'react-native';
import { router } from 'expo-router';
import { ShieldCheck, ShieldAlert, Shield, Clock, CheckCircle, XCircle, RefreshCw } from 'lucide-react-native'; import { ArrowLeft } from '../../src/components/icons/directional';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  getVerificationStatus, createVerificationSession,
  type VerificationStatusResult, type VerificationLevel, type NormalizedVerificationStatus,
} from '../../src/services/verification';
import { PP, PP_LABEL } from '../../src/theme/passportTokens'; import { errorCopy } from '../../src/lib/errorCopy';
import { space } from '../../src/theme/tokens'; import { verificationFailureCopy, verificationRetryAllowed, VERIFICATION_NEVER_STORED, VERIFICATION_KEPT, AGE_POLICY_ROUTE } from '../../src/lib/verificationDisclosure'; import { formatDate, tr } from '../../src/i18n/index.ts'; // one line: census-trust cites this file by line

// ── Status helpers ────────────────────────────────────────────────────────────

const LEVEL_LABELS: Record<VerificationLevel, string> = {
  none:             tr('intel.notVerified'),
  id_verified:      tr('intel.idVerified'),
  id_selfie_verified: tr('intel.idSelfieVerified2'),
};

const LEVEL_COLORS: Record<VerificationLevel, string> = {
  none:             PP.inkMuted,
  id_verified:      '#2E7D5B',
  id_selfie_verified: '#1565C0',
};

const STATUS_LABELS: Record<NormalizedVerificationStatus, string> = {
  created:    tr('intel.sessionCreated'),
  pending:    tr('intel.pendingReview'),
  processing: tr('intel.processing'),
  verified:   tr('intel.verified'),
  failed:     tr('intel.verificationFailed'),
  expired:    tr('intel.sessionExpired'),
  canceled:   tr('intel.canceled'),
};

const POLL_INTERVAL_MS = 4_000;
const ACTIVE_STATUSES: NormalizedVerificationStatus[] = ['created', 'pending', 'processing'];

function StatusIcon({ level }: { level: VerificationLevel }) {
  if (level === 'id_selfie_verified') return <ShieldCheck size={40} color="#1565C0" />;
  if (level === 'id_verified') return <ShieldCheck size={40} color="#2E7D5B" />;
  return <Shield size={40} color={PP.inkMuted} />;
}

// ── Screen ────────────────────────────────────────────────────────────────────

export default function VerificationScreen() {
  const insets = useSafeAreaInsets();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [status, setStatus] = useState<VerificationStatusResult | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const aliveRef = useRef(true);

  const loadStatus = useCallback(async (quiet = false) => {
    if (!quiet) setRefreshing(true);
    const res = await getVerificationStatus();
    if (!aliveRef.current) return;
    if (res.ok) {
      setStatus(res.result);
      setFetchError(null);
    } else {
      setFetchError(errorCopy(res.error, tr('intel.yourVerificationStatusCouldNotLoaded')));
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
    if (rowStatus && ACTIVE_STATUSES.includes(rowStatus)) {
      pollTimer.current = setTimeout(() => loadStatus(true), POLL_INTERVAL_MS);
    }
  }, [status, loadStatus]);

  const handleStartVerification = async (level: 'id' | 'id_selfie') => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const res = await createVerificationSession(level);
      if (!res.ok) {
        Alert.alert(tr('intel.couldNotStartVerification'), errorCopy(res.error, tr('common.pleaseTryAgain')));
        return;
      }
      const { redirectUrl } = res.result;
      if (redirectUrl) {
        // Open the provider redirect (mock deep link or real provider URL)
        const canOpen = await Linking.canOpenURL(redirectUrl).catch(() => false);
        if (canOpen) {
          await Linking.openURL(redirectUrl);
        } else {
          Alert.alert(tr('intel.verificationStarted'), tr('intel.yourVerificationRequestHasBeenSubmitted'));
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
    <View style={[v.root, { backgroundColor: PP.paper }]}>
      {/* Header */}
      <View style={[v.header, { paddingTop: Math.max(insets.top + space.sm, 54) }]}>
        <Pressable
          style={v.backBtn}
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)/passport' as any))}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={tr('common.goBack')}
        >
          <ArrowLeft size={22} color={PP.ink} />
        </Pressable>
        <Text style={v.headerTitle}>{tr('intel.verification')}</Text>
        <Pressable
          style={v.refreshBtn}
          onPress={() => loadStatus()}
          disabled={refreshing || loading}
          hitSlop={8}
          accessibilityLabel={tr('intel.refreshVerificationStatus')}
        >
          {refreshing ? (
            <ActivityIndicator size="small" color={PP.inkMuted} />
          ) : (
            <RefreshCw size={18} color={PP.inkMuted} />
          )}
        </Pressable>
      </View>

      {loading ? (
        <View style={v.center}>
          <ActivityIndicator color={PP.ink} size="large" />
        </View>
      ) : fetchError ? (
        <View style={v.center}>
          <ShieldAlert size={40} color={PP.seal} />
          <Text style={v.errorText}>{fetchError}</Text>
          <Pressable style={v.retryBtn} onPress={() => loadStatus()}>
            <Text style={v.retryBtnText}>{tr('common.retry')}</Text>
          </Pressable>
        </View>
      ) : (
        <ScrollView contentContainerStyle={v.content}>
          {/* Status card */}
          <View style={v.statusCard}>
            <StatusIcon level={level} />
            <Text style={[v.levelLabel, { color: LEVEL_COLORS[level] }]}>
              {LEVEL_LABELS[level]}
            </Text>
            {isVerified && status?.verifiedAt ? (
              <Text style={v.verifiedAt}>
                {tr('intel.verified2', { date: formatDate(status.verifiedAt, { month: 'long', day: 'numeric', year: 'numeric' }) })}
              </Text>
            ) : null}
          </View>

          {/* Current session row */}
          {row ? (
            <View style={v.section}>
              <Text style={v.sectionTitle}>{tr('intel.latestRequest')}</Text>
              <View style={v.card}>
                <View style={v.sessionRow}>
                  {isActive ? (
                    <Clock size={18} color="#D97706" />
                  ) : row.status === 'verified' ? (
                    <CheckCircle size={18} color="#2E7D5B" />
                  ) : (
                    <XCircle size={18} color={PP.seal} />
                  )}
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
                      <Text style={v.sessionHint}>{tr('intel.checkingForUpdates')}</Text>
                    ) : null}
                    <Text style={v.sessionDate}>
                      {tr('intel.submitted', { date: formatDate(row.createdAt, {
                        month: 'short', day: 'numeric', year: 'numeric',
                      }) })}
                    </Text>
                  </View>
                </View>
              </View>
            </View>
          ) : null}

          {/* What verification unlocks */}
          <View style={v.section}>
            <Text style={v.sectionTitle}>{tr('intel.whatYouGet')}</Text>
            <View style={v.card}>
              {[
                { icon: '🛡️', text: tr('intel.verifiedBadgePassport') },
                { icon: '🤝', text: tr('intel.higherTrustScoreMeetups') },
                { icon: '🌍', text: tr('intel.accessVerifiedOnlyFeatures') },
              ].map((item, i, arr) => (
                <View key={item.text}>
                  <View style={v.benefitRow}>
                    <Text style={v.benefitIcon}>{item.icon}</Text>
                    <Text style={v.benefitText}>{item.text}</Text>
                  </View>
                  {i < arr.length - 1 && <View style={v.divider} />}
                </View>
              ))}
            </View>
          </View>
          <PrivacyDisclosure />
          {/* CTA */}
          {!isActive && (!isVerified || isFailed) && retryAllowed ? (
            <View style={v.section}>
              <Text style={v.sectionTitle}>{tr('intel.getVerified')}</Text>
              <Text style={v.ctaHint}>
                {tr('intel.chooseVerificationLevelBasicIdCheck')}
              </Text>
              <View style={v.ctaRow}>
                <Pressable
                  accessibilityLabel={tr('intel.idVerification')}
                  accessibilityState={{ busy: Boolean(submitting) }}
                  style={[v.ctaBtn, submitting && v.ctaBtnDisabled]}
                  onPress={() => handleStartVerification('id')}
                  disabled={submitting}
                  accessibilityRole="button"
                >
                  {submitting
                    ? <ActivityIndicator size="small" color={PP.paper} />
                    : <Text style={v.ctaBtnText}>{tr('intel.idVerification')}</Text>}
                </Pressable>
                <Pressable
                  accessibilityLabel={tr('intel.idSelfie')}
                  accessibilityState={{ busy: Boolean(submitting) }}
                  style={[v.ctaBtn, v.ctaBtnPrimary, submitting && v.ctaBtnDisabled]}
                  onPress={() => handleStartVerification('id_selfie')}
                  disabled={submitting}
                  accessibilityRole="button"
                >
                  {submitting
                    ? <ActivityIndicator size="small" color={PP.paper} />
                    : <Text style={v.ctaBtnText}>{tr('intel.idSelfie')}</Text>}
                </Pressable>
              </View>
            </View>
          ) : null}

          {!retryAllowed && !isActive ? (
            <View style={v.section}>
              <Text style={v.sectionTitle}>{tr('intel.ageRequirement')}</Text>
              <Text style={v.ctaHint}>
                {tr('intel.runningCheckAgainWontChangeResultSo')}
              </Text>
              <Pressable
                style={v.ctaBtn}
                onPress={() => router.push(AGE_POLICY_ROUTE as any)}
                accessibilityRole="button"
              >
                <Text style={v.ctaBtnText}>{tr('intel.seeAgeRequirements')}</Text>
              </Pressable>
            </View>
          ) : null}

          {isVerified && !isActive && retryAllowed ? (
            <View style={v.section}>
              <Text style={v.ctaHint}>
                {tr('intel.yourIdentityVerifiedCanReVerifyUpgrade')}
              </Text>
              <Pressable
                accessibilityLabel={tr('intel.reVerifyIdSelfie')}
                accessibilityState={{ busy: Boolean(submitting) }}
                style={[v.ctaBtn, submitting && v.ctaBtnDisabled]}
                onPress={() => handleStartVerification('id_selfie')}
                disabled={submitting}
                accessibilityRole="button"
              >
                {submitting
                  ? <ActivityIndicator size="small" color={PP.paper} />
                  : <Text style={v.ctaBtnText}>{tr('intel.reVerifyIdSelfie')}</Text>}
              </Pressable>
            </View>
          ) : null}

          <Text style={v.disclaimer}>
            {tr('intel.verificationHandledSecurelyNoDocument')}
          </Text>
        </ScrollView>
      )}
    </View>
  );
}

/**
 * "What we never store" (census-trust §31, TV-2b) — the plan's intro is
 * what / why / WHAT WE NEVER STORE, and the screen had no privacy disclosure.
 * Rendered above the GET VERIFIED buttons, so it is read before the hand-off.
 * The lists are facts about the identity_verifications schema, pinned by
 * src/lib/__tests__/verificationDisclosure.test.ts.
 */
function PrivacyDisclosure() {
  return (
    <>
      <View style={v.section}>
        <Text style={v.sectionTitle}>{tr('intel.whatWeNeverStore')}</Text>
        <View style={v.card}>
          {VERIFICATION_NEVER_STORED.map((item, i, arr) => (
            <View key={item.label}>
              <View style={v.benefitRow}>
                <Text style={v.benefitIcon}>🚫</Text>
                <Text style={v.benefitText}>{item.label}</Text>
              </View>
              {i < arr.length - 1 && <View style={v.divider} />}
            </View>
          ))}
        </View>
      </View>
      <View style={v.section}>
        <Text style={v.sectionTitle}>{tr('intel.whatWeKeep')}</Text>
        <View style={v.card}>
          {VERIFICATION_KEPT.map((item, i, arr) => (
            <View key={item.label}>
              <View style={v.benefitRow}>
                <Text style={v.benefitIcon}>•</Text>
                <Text style={v.benefitText}>{item.label}</Text>
              </View>
              {i < arr.length - 1 && <View style={v.divider} />}
            </View>
          ))}
        </View>
      </View>
    </>
  );
}

const v = StyleSheet.create({
  root: { flex: 1 },
  header: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: space.lg, paddingBottom: space.md,
    borderBottomWidth: 1, borderBottomColor: PP.borderLight,
    backgroundColor: PP.paper,
  },
  backBtn: { padding: 4 },
  headerTitle: {
    flex: 1, textAlign: 'center',
    fontFamily: 'Courier', fontWeight: '700',
    fontSize: 17, color: PP.ink, letterSpacing: 0.5,
  },
  refreshBtn: { width: 30, alignItems: 'flex-end' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.md, padding: space.xl },
  errorText: { fontSize: 15, color: PP.seal, textAlign: 'center' },
  retryBtn: {
    paddingHorizontal: space.xl, paddingVertical: space.sm,
    backgroundColor: PP.ink, borderRadius: 20, marginTop: space.sm,
  },
  retryBtnText: { color: PP.paper, fontWeight: '700', fontSize: 14 },
  content: { padding: space.lg, gap: space.xl, paddingBottom: 60 },
  statusCard: {
    alignItems: 'center', gap: space.sm,
    backgroundColor: PP.paper, borderRadius: 16,
    borderWidth: 1, borderColor: PP.borderLight,
    padding: space.xl,
  },
  levelLabel: { fontFamily: 'Courier', fontSize: 18, fontWeight: '700', letterSpacing: 0.5 },
  verifiedAt: { fontSize: 13, color: PP.inkMuted },
  section: { gap: space.sm },
  sectionTitle: { ...PP_LABEL, fontSize: 10, color: PP.ink, letterSpacing: 2 },
  card: {
    backgroundColor: PP.paper,
    borderRadius: 12, borderWidth: 1, borderColor: PP.borderLight,
    overflow: 'hidden',
  },
  sessionRow: {
    flexDirection: 'row', alignItems: 'flex-start',
    padding: space.md, gap: space.sm,
  },
  sessionBody: { flex: 1, gap: 3 },
  sessionStatus: { fontFamily: 'Courier', fontSize: 14, fontWeight: '700', color: PP.ink },
  sessionHint: { fontSize: 13, color: PP.inkMuted },
  sessionDate: { fontSize: 12, color: PP.inkMuted },
  divider: { height: 1, backgroundColor: PP.borderLight },
  benefitRow: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: space.md, paddingVertical: 12, gap: space.sm,
  },
  benefitIcon: { fontSize: 18, width: 28, textAlign: 'center' },
  benefitText: { fontSize: 14, color: PP.ink, flex: 1 },
  ctaHint: { fontSize: 14, color: PP.inkMuted, lineHeight: 20 },
  ctaRow: { flexDirection: 'row', gap: space.sm },
  ctaBtn: {
    flex: 1, paddingHorizontal: space.xs, paddingVertical: 14, borderRadius: 12,
    backgroundColor: PP.ink, alignItems: 'center', justifyContent: 'center',
    minHeight: 48,
  },
  ctaBtnPrimary: { backgroundColor: '#1565C0' },
  ctaBtnDisabled: { opacity: 0.5 },
  ctaBtnText: {
    color: PP.paper, textAlign: 'center', fontFamily: 'Courier',
    fontWeight: '700', fontSize: 14, letterSpacing: 0.3,
  },
  disclaimer: {
    fontSize: 12, color: PP.inkMuted, textAlign: 'center',
    lineHeight: 18, paddingHorizontal: space.lg,
  },
});
