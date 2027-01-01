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
  SettingsNote, SettingsScreen, SettingsSection, SettingsRow, SettingsDivider,
} from '../../../src/components/settings/SettingsUI';
import { Flag } from 'lucide-react-native';
import { brand } from '../../../src/theme/brand.ts';
import { space } from '../../../src/theme/tokens';
import { getMyProfile } from '../../../src/services/profile';
import type { OwnProfile } from '../../../src/types/models';
import { TrustScoreInfoSheet } from '../../../src/components/passport/TrustScoreInfoSheet';
import { EmergencyHelpSheet } from '../../../src/components/safeReturn/EmergencyHelpSheet'; import { errorCopy } from '../../../src/lib/errorCopy'; import { checkedIdentity } from '../../../src/lib/verification.ts';

const VERIF_STATUS_LABEL: Record<OwnProfile['verificationStatus'], { label: string; tone: 'ok' | 'pending' | 'off' }> = {
  unverified: { label: 'Not verified', tone: 'off' },
  pending:    { label: 'Verification pending', tone: 'pending' },
  verified:   { label: 'Verified', tone: 'ok' },
  rejected:   { label: 'Verification rejected', tone: 'off' },
  expired:    { label: 'Verification expired', tone: 'off' },
};

const LEVEL_LABEL: Record<NonNullable<OwnProfile['verificationLevel']>, string> = {
  none: 'None', id_verified: 'ID verified', id_selfie_verified: 'ID and selfie verified',
  basic_verified: 'Basic verified',
  trusted_traveler: 'Trusted traveler',
  host_verified: 'Host verified',
  buddy_verified: 'Buddy verified',
};

/** When a check was finished. That it was finished does not depend on the date: one that is missing or
 *  cannot be read is said in words, not as a dash or "Invalid Date". */
function verifiedOn(iso: string | null | undefined): string {
  const at = iso ? new Date(iso) : null;
  if (!at || Number.isNaN(at.getTime())) return 'Verified, date not known';
  const day = at.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  return `Verified ${day}`;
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
        else setLoadError(errorCopy(res.message, 'Could not load verification status'));
      } catch {
        if (alive) setLoadError('Could not load verification status. Please try again.');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [loadAttempt]);

  return (
    <SettingsScreen title="Safety & Verification" subtitle="Verification, blocked users, emergency contacts">
      {/* Verification status (read-only) */}
      <SettingsSection title="Identity Verification">
        {loading ? (
          <View style={sx.loading}><ActivityIndicator color={brand.ink} /></View>
        ) : loadError ? (
          <>
            <View style={sx.loading}><Text accessibilityRole="alert" style={sx.errorText}>{loadError}</Text></View>
            <SettingsRow icon={<RotateCcw size={20} color={brand.ink} strokeWidth={2.2} />} title="Retry verification status"
              onPress={() => setLoadAttempt(value => value + 1)} />
          </>
        ) : profile ? (
          <VerificationCards profile={profile} onTrustRowPress={() => setTrustSheetVisible(true)} />
        ) : null}
        <SettingsDivider />
        <SettingsRow
          icon={<ShieldCheck size={20} color={brand.ink} strokeWidth={2.2} />}
          title="Verification status"
          subtitle="View your identity check or start verification"
          onPress={() => router.push('/profile/verification' as any)}
        />
      </SettingsSection>

      {profile && !loading && (
        <SettingsNote icon={ShieldCheck}>
          Verification records an identity check. It does not guarantee someone’s conduct or safety.
        </SettingsNote>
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
      <SettingsSection title="People">
        <SettingsRow
          icon={<UserX size={20} color={brand.ink} strokeWidth={2.2} />}
          title="Blocked Users"
          subtitle="Accounts you've blocked"
          onPress={() => router.push('/blocked-users' as any)}
        />
        <SettingsDivider />
        <SettingsRow
          icon={<VolumeX size={20} color={brand.ink} strokeWidth={2.2} />}
          title="Muted Users"
          subtitle="Accounts whose activity you've muted"
          onPress={() => router.push('/muted-users' as any)}
        />
        <SettingsDivider />
        <SettingsRow
          icon={<EyeOff size={20} color={brand.ink} strokeWidth={2.2} />}
          title="Restricted Users"
          subtitle="Accounts with limited access to you"
          onPress={() => router.push('/restricted-users' as any)}
        />
      </SettingsSection>

      {/* Report history */}
      <SettingsSection title="Reports">
        <SettingsRow
          icon={<Flag size={20} color={brand.ink} strokeWidth={2.2} />}
          title="Your Reports"
          subtitle="Reports you've submitted for review"
          onPress={() => router.push('/profile/edit/reports' as any)}
        />
        <SettingsDivider />
        <SettingsRow
          icon={<ShieldCheck size={20} color={brand.ink} strokeWidth={2.2} />}
          title="Restrictions & Appeals"
          subtitle="Review restrictions and appeal an eligible decision"
          onPress={() => router.push('/appeals')}
        />
        <SettingsDivider />
        <SettingsRow title="Account access help" subtitle="Help when a suspension or ban prevents sign-in"
          onPress={() => router.push('/(auth)/account-access')} />
      </SettingsSection>

      {/* Safety features */}
      <SettingsSection title="Safety">
        <SettingsRow
          icon={<BookOpen size={20} color={brand.ink} strokeWidth={2.2} />}
          title="Community Guidelines"
          subtitle="Respect, reporting, and safer connections"
          onPress={() => router.push('/settings/community-guidelines')}
        />
        <SettingsDivider />
        <SettingsRow
          icon={<LifeBuoy size={20} color={brand.ink} strokeWidth={2.2} />}
          title="SOS"
          subtitle="Emergency help options"
          onPress={() => setEmergencyHelpVisible(true)}
        />
        <SettingsDivider />
        <SettingsRow
          icon={<LifeBuoy size={20} color={brand.ink} strokeWidth={2.2} />}
          title="Emergency Contacts"
          subtitle="Saved details for your own reference"
          onPress={() => router.push('/profile/edit/emergency-contacts' as any)}
        />
        <SettingsDivider />
        <SettingsRow
          icon={<MapPin size={20} color={brand.ink} strokeWidth={2.2} />}
          title="Safe Return"
          subtitle="Manage in Location & Availability"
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
  // A finished identity check writes the level and `verifiedAt`. It does not write the status or the two older dates.
  const checked = checkedIdentity({ verificationLevel: profile.verificationLevel });
  const idAt = profile.idVerifiedAt ?? (checked ? profile.verifiedAt : null);
  const selfieAt = profile.selfieVerifiedAt ?? (checked === 'id_selfie' ? profile.verifiedAt : null);
  const known = VERIF_STATUS_LABEL[profile.verificationStatus] ? profile.verificationStatus : 'unverified';
  const status = VERIF_STATUS_LABEL[checked && known === 'unverified' ? 'verified' : known];
  const StatusIcon = status.tone === 'ok' ? ShieldCheck : status.tone === 'pending' ? Clock : ShieldOff;
  const statusColor = status.tone === 'off' ? brand.secondary : brand.ink;

  const level = profile.verificationLevel && profile.verificationLevel !== 'none'
    ? LEVEL_LABEL[profile.verificationLevel]
    : null;

  return (
    <>
      <SettingsRow
        icon={<StatusIcon size={20} color={statusColor} strokeWidth={2.2} />}
        title={status.label}
        subtitle={profile.verifiedAt ? verifiedOn(profile.verifiedAt) : checked ? 'Your identity check is complete' : 'Complete verification to build trust'}
        chevron={false}
      />

      {level && (
        <>
          <SettingsDivider />
          <SettingsRow
            icon={<Award size={20} color={brand.ink} strokeWidth={2.2} />}
            title="Verification level"
            subtitle={level}
            chevron={false}
          />
        </>
      )}

      {(profile.trustScore != null || profile.trustScoreBreakdown != null) ? (
        <>
          <SettingsDivider />
          <SettingsRow
            icon={<BadgeCheck size={20} color={brand.ink} strokeWidth={2.2} />}
            title="Trust"
            subtitle={
              profile.trustLabel && profile.trustScore != null
                ? `${profile.trustLabel} · Score ${profile.trustScore}`
                : profile.trustLabel
                ? profile.trustLabel
                : profile.trustScore != null
                ? `Score ${profile.trustScore}`
                : 'Not yet rated'
            }
            onPress={onTrustRowPress}
          />
        </>
      ) : null}

      <SettingsDivider />
      <SettingsRow
        icon={<BadgeCheck size={20} color={idAt ? brand.ink : brand.secondary} strokeWidth={2.2} />}
        title="ID document"
        subtitle={idAt ? verifiedOn(idAt) : checked ? 'Verified' : 'Not verified'}
        chevron={false}
      />
      <SettingsDivider />
      <SettingsRow
        icon={<ScanFace size={20} color={selfieAt ? brand.ink : brand.secondary} strokeWidth={2.2} />}
        title="Selfie check"
        subtitle={selfieAt ? verifiedOn(selfieAt) : checked === 'id_selfie' ? 'Verified' : 'Not verified'}
        chevron={false}
      />
      <SettingsDivider />
      <SettingsRow
        icon={<Globe size={20} color={profile.homeCountryVerifiedAt ? brand.ink : brand.secondary} strokeWidth={2.2} />}
        title="Home country"
        subtitle={profile.homeCountryVerifiedAt ? verifiedOn(profile.homeCountryVerifiedAt) : 'Not verified'}
        chevron={false}
      />
    </>
  );
}

const sx = StyleSheet.create({
  loading: { padding: space.xl, alignItems: 'center' },
  errorText: { alignSelf: 'stretch', fontSize: 15, lineHeight: 21, color: brand.secondary },
});
