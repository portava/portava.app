import { ANONYMOUS_VIEWER, currentDiscoveryScope } from '../../../src/services/discoveryViewerScope.ts';
import { usePrivateSurfaceKey } from '../../../src/hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest } from '../../../src/services/messagingOwnerRequest.ts'; import { mayLogOut } from '../../../src/features/trips/crew/ownShares.ts';
/**
 * Account — email display, download your data, account status,
 * reactivate/deactivate/delete flows, and log out. All confirmation flows are preserved verbatim from
 * app/settings/index.tsx. Delete uses a two-step confirmation inside a
 * danger-zone card. No unsaved guard (no form fields).
 */
import React, { useState, useEffect, useCallback } from 'react';
import { View, Text, Pressable, Alert, ActivityIndicator, StyleSheet } from 'react-native';
import { brand, corner, voice } from '../../../src/theme/brand.ts';
import { router } from 'expo-router';
import { LogOut, Mail, Download } from 'lucide-react-native';
import { supabase } from '../../../src/lib/supabase';
import { useSession } from '../../../src/context/SessionContext';
import {
  SettingsScreen, SettingsSection, SettingsRow, SettingsDivider,
} from '../../../src/components/settings/SettingsUI';
import { PP } from '../../../src/theme/passportTokens';
import { space, radius } from '../../../src/theme/tokens';
import {
  getAccountStatus, deactivateAccount, reactivateAccount, requestAccountDeletion,
  type AccountStatus,
} from '../../../src/services/profile';
import { downloadMyData, dataExportErrorMessage } from '../../../src/services/dataExport'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../../src/lib/errorCopy.ts';

export default function AccountScreen() {
  const scope = usePrivateSurfaceKey();
  const { userId } = useSession();
  return <ViewerSettings key={JSON.stringify([scope, userId])} />;
}

function ViewerSettings() {
  const { signOut, isAuthed, configured, userId } = useSession();
  const [owner] = useState(captureMessagingOwnerRequest);
  const current = useCallback(() => !!owner && owner.ownerId === userId && owner.isCurrent(), [owner, userId]);
  const live = configured && isAuthed && current();

  const [loading, setLoading] = useState(true);
  const [email, setEmail] = useState<string | null>(null);
  const [accountStatus, setAccountStatus] = useState<AccountStatus | null>(null);
  const [statusUnread, setStatusUnread] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (!live) { setLoading(false); return; }
    let alive = true;
    setLoading(true);
    supabase.auth.getSession().then(({ data }) => {
      if (!alive || !current() || data.session?.user.id !== userId) return;
      setEmail(data.session?.user?.email ?? null);
    }).catch(() => {});
    getAccountStatus().then((res) => {
      if (!alive || !current()) return;
      if (res.ok && res.data) setAccountStatus(res.data.accountStatus);
      setStatusUnread(!(res.ok && res.data));
      setLoading(false);
    }).catch(() => { if (alive) { setStatusUnread(true); setLoading(false); } });
    return () => { alive = false; };
  }, [live, userId, current, attempt]);

  // ── Confirmation flows — copied verbatim from settings/index.tsx ──────────

  const handleDeactivate = useCallback(() => {
    Alert.alert(
      'Deactivate account?',
      'Your profile will be hidden. You can sign in and choose Reactivate account within one year of deactivating. After that, contact an admin for help.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Deactivate', style: 'destructive',
          onPress: async () => {
            if (!owner || !current()) return;
            const res = await deactivateAccount(owner);
            if (!current()) return;
            if (res.ok) {
              await signOut('everywhere'); // the server ends no login itself, and another device would go on as before
              if (currentDiscoveryScope().viewer === ANONYMOUS_VIEWER) router.replace('/(auth)/sign-in');
            } else {
              Alert.alert('There was a problem', errorCopy(res.message, 'Could not deactivate. Try again.', UNCONFIRMED_CHANGE));
            }
          },
        },
      ],
    );
  }, [signOut, current, owner]);

  const handleReactivate = useCallback(() => {
    Alert.alert(
      'Reactivate account?',
      'Your profile will become visible to other users again.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Reactivate',
          onPress: async () => {
            if (!owner || !current()) return;
            const res = await reactivateAccount(owner);
            if (!current()) return;
            if (res.ok) {
              setAccountStatus('active');
              Alert.alert('Account reactivated', 'Your account is active again. Your privacy settings still apply.');
            } else {
              const msg = res.errorKind === 'forbidden'
                ? 'This account cannot be self-reactivated. Please contact support.'
                : errorCopy(res.message, 'Could not reactivate. Try again.');
              Alert.alert('There was a problem', msg);
            }
          },
        },
      ],
    );
  }, [current, owner]);

  // Delete — two-step confirmation. First Alert, then a second confirm before
  // hitting requestAccountDeletion (whose success flow is copied verbatim).
  const handleRequestDeletion = useCallback(() => {
    Alert.alert(
      'Request account deletion?',
      'Your profile will be hidden. You can recover it in Settings for 90 days while it remains available.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Continue', style: 'destructive',
          onPress: () => {
            if (!current()) return;
            Alert.alert(
              'Are you absolutely sure?',
              'Your profile is retained until an admin permanently deletes it. Admin recovery remains available after your 90-day recovery window.',
              [
                { text: 'Keep my account', style: 'cancel' },
                {
                  text: 'Delete my account', style: 'destructive',
                  onPress: async () => {
                    if (!owner || !current()) return;
                    const res = await requestAccountDeletion(owner);
                    if (!current()) return;
                    if (res.ok) {
                      Alert.alert('Request submitted', 'Your profile is hidden. You can recover it in Settings for 90 days unless an admin permanently deletes it.');
                    } else {
                      Alert.alert('There was a problem', errorCopy(res.message, 'Could not submit request. Try again.', UNCONFIRMED_CHANGE));
                    }
                  },
                },
              ],
            );
          },
        },
      ],
    );
  }, [current, owner]);

  // Download your data — the in-app access and portability the privacy policy
  // promises. The server answers all-or-nothing, so a failure means no file.
  const handleDownloadData = useCallback(async () => {
    if (!owner || !current() || exporting) return;
    setExporting(true);
    try {
      const res = await downloadMyData(undefined, owner);
      if (!current()) return;
      if (!res.ok) Alert.alert('Could not download your data', dataExportErrorMessage(res.error));
      else if (!res.complete) Alert.alert('Your data is ready', 'One or more sections were too large to include in full; the file marks which ones.');
    } finally {
      setExporting(false);
    }
  }, [exporting, current, owner]);

  const handleLogout = useCallback(async () => {
    if (!current() || !(await mayLogOut()) || !current()) return;
    await signOut();
    if (currentDiscoveryScope().viewer === ANONYMOUS_VIEWER) router.replace('/(auth)/sign-in');
  }, [signOut, current]);

  if (loading) {
    return (
      <SettingsScreen title="Account">
        <View style={styles.loading}><ActivityIndicator accessible color={brand.ink} size="large" accessibilityLabel="Loading" /></View>
      </SettingsScreen>
    );
  }

  return (
    <SettingsScreen title="Account" subtitle="Email, status & danger zone">
      <SettingsSection title="Sign In">
        <SettingsRow
          icon={<Mail size={20} color={brand.ink} strokeWidth={2.2} />}
          title="Email"
          subtitle={email ?? 'Not available'}
          chevron={false}
        />
      </SettingsSection>

      {live && (
        <>
          <SettingsSection title="Your Data">
            {/* For everybody, whether or not they ever reported anything, so that the line itself tells nobody that they did. */}
            <Text style={styles.dataNote}>
              Your download includes any safety reports, alerts and Safe Return sessions you have made. Save it where only you can open it.
            </Text>
            <SettingsRow
              icon={<Download size={20} color={brand.ink} strokeWidth={2.2} />}
              title="Download your data"
              subtitle="A copy of your profile, posts, trips, follows and settings, as a file"
              onPress={handleDownloadData}
              disabled={exporting} accessibilityState={{ busy: exporting }}
              right={exporting ? <ActivityIndicator size="small" color={brand.ink} /> : undefined}
              chevron={!exporting}
              testID="account-download-data"
            />
          </SettingsSection>

          <SettingsSection title="Account Status">
            {statusUnread ? (
              <SettingsRow
                title="Account status not loaded"
                subtitle="It could not be read. Tap to try again."
                onPress={() => setAttempt((n) => n + 1)}
                chevron={false}
                testID="account-status-retry"
              />
            ) : accountStatus === 'deactivated' ? (
              <SettingsRow
                title="Reactivate account"
                subtitle="Your profile is currently hidden from other users"
                onPress={handleReactivate}
              />
            ) : (
              <SettingsRow
                title="Deactivate account"
                subtitle="Hide your profile from other users"
                onPress={handleDeactivate}
              />
            )}
            <SettingsDivider />
            <SettingsRow
              icon={<LogOut size={20} color={PP.seal} strokeWidth={2.2} />}
              title="Log out"
              danger
              onPress={handleLogout}
              chevron={false}
            />
          </SettingsSection>

          <View style={styles.danger}>
            <Text accessibilityRole="header" style={styles.dangerTitle}>Danger Zone</Text>
            <View style={styles.dangerCard}>
              <Text style={styles.dangerDesc}>
                Your profile will be hidden. You can recover it in Settings for 90 days, unless an admin permanently deletes it.
              </Text>
              <Pressable
                style={({ pressed }) => [styles.dangerBtn, pressed && styles.pressed]}
                onPress={handleRequestDeletion}
                accessibilityRole="button"
                accessibilityLabel="Delete account"
              >
                <Text style={styles.dangerBtnText}>Delete account</Text>
              </Pressable>
            </View>
          </View>
        </>
      )}
    </SettingsScreen>
  );
}

const styles = StyleSheet.create({
  loading: { paddingVertical: 80, alignItems: 'center' },
  dataNote: { fontSize: 14, lineHeight: 20, color: brand.secondary, paddingHorizontal: space.lg, paddingTop: space.lg, paddingBottom: space.xs },
  danger: { gap: space.sm },
  dangerTitle: { ...voice.card, color: brand.ink },
  dangerCard: { backgroundColor: PP.sealLight, borderRadius: corner.tile, padding: space.lg, gap: space.lg },
  dangerDesc: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.ink },
  dangerBtn: {
    backgroundColor: PP.seal, borderRadius: radius.pill, minHeight: 52,
    paddingHorizontal: space.xl, paddingVertical: space.md, alignItems: 'center', justifyContent: 'center',
  },
  dangerBtnText: { ...voice.button, color: brand.paper },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
});
