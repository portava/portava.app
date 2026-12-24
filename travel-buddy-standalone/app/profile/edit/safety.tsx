/**
 * Safety & Verification — Edit Profile & Settings sub-page.
 *
 * Read-only ID-verification status cards (from getMyProfile — no invented data),
 * then navigation rows to the EXISTING Blocked / Muted / Restricted screens,
 * Emergency Contacts, and a link to Location & Availability (Safe Return lives
 * in location prefs, so we link rather than duplicate the toggle).
 */
import React, { useEffect, useState } from 'react';
import { View, Text, ActivityIndicator, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import {
  ShieldCheck, ShieldOff, Clock, BadgeCheck, ScanFace, Globe,
  UserX, VolumeX, EyeOff, LifeBuoy, MapPin, Award, BookOpen, RotateCcw,
} from 'lucide-react-native';
import {
  SettingsScreen, SettingsSection, SettingsRow, SettingsDivider,
} from '../../../src/components/settings/SettingsUI';
import { Flag } from 'lucide-react-native';
import { PP } from '../../../src/theme/passportTokens';
import { space, radius, type as t } from '../../../src/theme/tokens';
import { getMyProfile } from '../../../src/services/profile';
import type { OwnProfile } from '../../../src/types/models';
import { TrustScoreInfoSheet } from '../../../src/components/passport/TrustScoreInfoSheet';
import { EmergencyHelpSheet } from '../../../src/components/safeReturn/EmergencyHelpSheet'; import { errorCopy } from '../../../src/lib/errorCopy'; import { formatDate, tr } from '../../../src/i18n/index.ts';

const VERIF_STATUS_LABEL: Record<OwnProfile['verificationStatus'], { label: string; tone: 'ok' | 'pending' | 'off' }> = {
  unverified: { label: tr('safety.notVerified'), tone: 'off' },
  pending:    { label: tr('safety.verificationPending'), tone: 'pending' },
  verified:   { label: tr('safety.verified'), tone: 'ok' },
  rejected:   { label: tr('safety.verificationRejected'), tone: 'off' },
  expired:    { label: tr('safety.verificationExpired'), tone: 'off' },
};

const LEVEL_LABEL: Record<NonNullable<OwnProfile['verificationLevel']>, string> = {
  none: tr('common.none'),
  basic_verified: tr('safety.basicVerified2'),
  trusted_traveler: tr('safety.trustedTraveler2'),
  host_verified: tr('safety.hostVerified2'),
  buddy_verified: tr('safety.buddyVerified2'),
};

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  try {
    return formatDate(iso, { month: 'short', day: 'numeric', year: 'numeric' });
  } catch {
    return '—';
  }
}

export default function SafetyVerificationScreen() {
  const [profile, setProfile] = useState<OwnProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [trustSheetVisible, setTrustSheetVisible] = useState(false);
  const [emergencyHelpVisible, setEmergencyHelpVisible] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      setLoading(true);
      setLoadError(null);
      setProfile(null);
      try {
        const res = await getMyProfile();
        if (!alive) return;
        if (res.ok && res.data) setProfile(res.data);
        else setLoadError(errorCopy(res.message, tr('safety.couldNotLoadVerificationStatus')));
      } catch {
        if (alive) setLoadError(tr('safety.couldNotLoadVerificationStatusPlease'));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [loadAttempt]);

  return (
    <SettingsScreen title={tr('safety.safetyVerification')} subtitle={tr('safety.verificationBlockedUsersEmergencyContacts')}>
      {/* Verification status (read-only) */}
      <SettingsSection title={tr('safety.identityVerification')}>
        {loading ? (
          <View style={sx.loading}><ActivityIndicator color={PP.ink} /></View>
        ) : loadError ? (
          <>
            <View style={sx.loading}><Text accessibilityRole="alert" style={sx.errorText}>{loadError}</Text></View>
            <SettingsRow icon={<RotateCcw size={18} color={PP.ink} />} title={tr('safety.retryVerificationStatus')}
              onPress={() => setLoadAttempt(value => value + 1)} />
          </>
        ) : profile ? (
          <VerificationCards profile={profile} onTrustRowPress={() => setTrustSheetVisible(true)} />
        ) : null}
        <SettingsDivider />
        <SettingsRow
          icon={<ShieldCheck size={18} color={PP.ink} />}
          title={tr('safety.verificationStatus')}
          subtitle={tr('safety.viewIdentityCheckStartVerification')}
          onPress={() => router.push('/profile/verification' as any)}
        />
      </SettingsSection>

      {profile && !loading && (
        <Text style={sx.note}>
          {tr('safety.verificationRecordsIdentityCheckDoes')}
        </Text>
      )}

      {profile && (
        <TrustScoreInfoSheet
          visible={trustSheetVisible}
          onClose={() => setTrustSheetVisible(false)}
          score={profile.trustScore ?? null}
          label={profile.trustLabel ?? null}
          breakdown={profile.trustScoreBreakdown ?? null}
        />
      )}

      {/* People controls — existing screens */}
      <SettingsSection title={tr('safety.people')}>
        <SettingsRow
          icon={<UserX size={18} color={PP.ink} />}
          title={tr('safety.blockedUsers')}
          subtitle={tr('safety.accountsYouveBlocked')}
          onPress={() => router.push('/blocked-users' as any)}
        />
        <SettingsDivider />
        <SettingsRow
          icon={<VolumeX size={18} color={PP.ink} />}
          title={tr('safety.mutedUsers')}
          subtitle={tr('safety.accountsWhoseActivityYouveMuted')}
          onPress={() => router.push('/muted-users' as any)}
        />
        <SettingsDivider />
        <SettingsRow
          icon={<EyeOff size={18} color={PP.ink} />}
          title={tr('safety.restrictedUsers')}
          subtitle={tr('safety.accountsLimitedAccess')}
          onPress={() => router.push('/restricted-users' as any)}
        />
      </SettingsSection>

      {/* Report history */}
      <SettingsSection title={tr('safety.reports')}>
        <SettingsRow
          icon={<Flag size={18} color={PP.ink} />}
          title={tr('safety.yourReports')}
          subtitle={tr('safety.reportsYouveSubmittedReview')}
          onPress={() => router.push('/profile/edit/reports' as any)}
        />
        <SettingsDivider />
        <SettingsRow
          icon={<ShieldCheck size={18} color={PP.ink} />}
          title={tr('safety.restrictionsAppeals')}
          subtitle={tr('safety.reviewRestrictionsAppealEligibleDecision')}
          onPress={() => router.push('/appeals')}
        />
        <SettingsDivider />
        <SettingsRow title={tr('safety.accountAccessHelp')} subtitle={tr('safety.helpWhenSuspensionBanPreventsSign')}
          onPress={() => router.push('/(auth)/account-access')} />
      </SettingsSection>

      {/* Safety features */}
      <SettingsSection title={tr('safety.safety')}>
        <SettingsRow
          icon={<BookOpen size={18} color={PP.ink} />}
          title={tr('safety.communityGuidelines')}
          subtitle={tr('safety.respectReportingSaferConnections')}
          onPress={() => router.push('/settings/community-guidelines')}
        />
        <SettingsDivider />
        <SettingsRow
          icon={<LifeBuoy size={18} color={PP.ink} />}
          title={tr('safety.sos')}
          subtitle={tr('safety.emergencyHelpOptions')}
          onPress={() => setEmergencyHelpVisible(true)}
        />
        <SettingsDivider />
        <SettingsRow
          icon={<LifeBuoy size={18} color={PP.ink} />}
          title={tr('safety.emergencyContacts')}
          subtitle={tr('safety.savedDetailsOwnReference')}
          onPress={() => router.push('/profile/edit/emergency-contacts' as any)}
        />
        <SettingsDivider />
        <SettingsRow
          icon={<MapPin size={18} color={PP.ink} />}
          title={tr('safety.safeReturn')}
          subtitle={tr('safety.manageInLocationAvailability')}
          onPress={() => router.push('/profile/edit/location' as any)}
        />
      </SettingsSection>
      {emergencyHelpVisible && (
        <EmergencyHelpSheet visible onClose={() => setEmergencyHelpVisible(false)} />
      )}
    </SettingsScreen>
  );
}

function VerificationCards({ profile, onTrustRowPress }: { profile: OwnProfile; onTrustRowPress: () => void }) {
  const status = VERIF_STATUS_LABEL[profile.verificationStatus] ?? VERIF_STATUS_LABEL.unverified;
  const StatusIcon = status.tone === 'ok' ? ShieldCheck : status.tone === 'pending' ? Clock : ShieldOff;
  const statusColor = status.tone === 'ok' ? PP.inkLight : status.tone === 'pending' ? PP.gold : PP.inkMuted;

  const level = profile.verificationLevel && profile.verificationLevel !== 'none'
    ? LEVEL_LABEL[profile.verificationLevel]
    : null;

  return (
    <>
      <SettingsRow
        icon={<StatusIcon size={18} color={statusColor} />}
        title={status.label}
        subtitle={profile.verifiedAt ? tr('safety.verified2', { date: fmtDate(profile.verifiedAt) }) : tr('safety.completeVerificationBuildTrust')}
        chevron={false}
      />

      {level && (
        <>
          <SettingsDivider />
          <SettingsRow
            icon={<Award size={18} color={PP.gold} />}
            title={tr('safety.verificationLevel')}
            subtitle={level}
            chevron={false}
          />
        </>
      )}

      {(profile.trustScore != null || profile.trustScoreBreakdown != null) ? (
        <>
          <SettingsDivider />
          <SettingsRow
            icon={<BadgeCheck size={18} color={PP.inkLight} />}
            title={tr('safety.trust')}
            subtitle={
              profile.trustLabel && profile.trustScore != null
                ? tr('safety.score', { trustLabel: profile.trustLabel, trustScore: profile.trustScore })
                : profile.trustLabel
                ? profile.trustLabel
                : profile.trustScore != null
                ? tr('safety.score2', { trustScore: profile.trustScore })
                : tr('safety.notYetRated')
            }
            onPress={onTrustRowPress}
          />
        </>
      ) : null}

      <SettingsDivider />
      <SettingsRow
        icon={<BadgeCheck size={18} color={profile.idVerifiedAt ? PP.inkLight : PP.inkMuted} />}
        title={tr('safety.idDocument')}
        subtitle={profile.idVerifiedAt ? tr('safety.verified2', { date: fmtDate(profile.idVerifiedAt) }) : tr('safety.notVerified')}
        chevron={false}
      />
      <SettingsDivider />
      <SettingsRow
        icon={<ScanFace size={18} color={profile.selfieVerifiedAt ? PP.inkLight : PP.inkMuted} />}
        title={tr('safety.selfieCheck')}
        subtitle={profile.selfieVerifiedAt ? tr('safety.verified2', { date: fmtDate(profile.selfieVerifiedAt) }) : tr('safety.notVerified')}
        chevron={false}
      />
      <SettingsDivider />
      <SettingsRow
        icon={<Globe size={18} color={profile.homeCountryVerifiedAt ? PP.inkLight : PP.inkMuted} />}
        title={tr('safety.homeCountry')}
        subtitle={profile.homeCountryVerifiedAt ? tr('safety.verified2', { date: fmtDate(profile.homeCountryVerifiedAt) }) : tr('safety.notVerified')}
        chevron={false}
      />
    </>
  );
}

const sx = StyleSheet.create({
  loading: { padding: space.xl, alignItems: 'center' },
  errorText: { ...t.body, color: PP.inkMuted, textAlign: 'center' },
  note: {
    ...t.small, color: PP.inkMuted, fontSize: 11, lineHeight: 15,
    textAlign: 'center', paddingHorizontal: space.md,
  },
});
