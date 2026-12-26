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
import { router } from 'expo-router';
import { Mail, Download } from 'lucide-react-native'; import { LogOut } from '../../../src/components/icons/directional';
import { supabase } from '../../../src/lib/supabase';
import { useSession } from '../../../src/context/SessionContext';
import {
  SettingsScreen, SettingsSection, SettingsRow, SettingsDivider,
} from '../../../src/components/settings/SettingsUI';
import { PP } from '../../../src/theme/passportTokens';
import { space, radius, type as t } from '../../../src/theme/tokens';
import {
  getAccountStatus, deactivateAccount, reactivateAccount, requestAccountDeletion,
  type AccountStatus,
} from '../../../src/services/profile';
import { downloadMyData, dataExportErrorMessage } from '../../../src/services/dataExport'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../../src/lib/errorCopy.ts'; import { tr } from '../../../src/i18n/index.ts';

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
      tr('profile.deactivateAccount'),
      tr('profile.yourProfileWillHiddenCanSignChoose'),
      [
        { text: tr('common.cancel'), style: 'cancel' },
        {
          text: tr('profile.deactivate'), style: 'destructive',
          onPress: async () => {
            if (!owner || !current()) return;
            const res = await deactivateAccount(owner);
            if (!current()) return;
            if (res.ok) {
              await signOut('everywhere'); // the server ends no login itself, and another device would go on as before
              if (currentDiscoveryScope().viewer === ANONYMOUS_VIEWER) router.replace('/(auth)/sign-in');
            } else {
              Alert.alert(tr('common.error'), errorCopy(res.message, tr('profile.couldNotDeactivateTryAgain'), UNCONFIRMED_CHANGE));
            }
          },
        },
      ],
    );
  }, [signOut, current, owner]);

  const handleReactivate = useCallback(() => {
    Alert.alert(
      tr('profile.reactivateAccount'),
      tr('profile.yourProfileWillBecomeVisibleOtherUsers'),
      [
        { text: tr('common.cancel'), style: 'cancel' },
        {
          text: tr('profile.reactivate'),
          onPress: async () => {
            if (!owner || !current()) return;
            const res = await reactivateAccount(owner);
            if (!current()) return;
            if (res.ok) {
              setAccountStatus('active');
              Alert.alert(tr('profile.accountReactivated'), tr('profile.yourAccountActiveAgainPrivacySettings'));
            } else {
              const msg = res.errorKind === 'forbidden'
                ? tr('profile.thisAccountCannotSelfReactivatedPlease')
                : errorCopy(res.message, tr('profile.couldNotReactivateTryAgain'));
              Alert.alert(tr('common.error'), msg);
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
      tr('profile.requestAccountDeletion'),
      tr('profile.yourProfileWillHiddenCanRecoverSettings'),
      [
        { text: tr('common.cancel'), style: 'cancel' },
        {
          text: tr('common.continue'), style: 'destructive',
          onPress: () => {
            if (!current()) return;
            Alert.alert(
              tr('profile.areYouAbsolutelySure'),
              tr('profile.yourProfileRetainedUntilAdminPermanently'),
              [
                { text: tr('profile.keepMyAccount'), style: 'cancel' },
                {
                  text: tr('profile.deleteMyAccount'), style: 'destructive',
                  onPress: async () => {
                    if (!owner || !current()) return;
                    const res = await requestAccountDeletion(owner);
                    if (!current()) return;
                    if (res.ok) {
                      Alert.alert(tr('profile.requestSubmitted'), tr('profile.yourProfileHiddenCanRecoverSettings'));
                    } else {
                      Alert.alert(tr('common.error'), errorCopy(res.message, tr('profile.couldNotSubmitRequestTryAgain'), UNCONFIRMED_CHANGE));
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
      if (!res.ok) Alert.alert(tr('profile.couldNotDownloadData'), dataExportErrorMessage(res.error));
      else if (!res.complete) Alert.alert(tr('profile.yourDataIsReady'), tr('profile.oneMoreSectionsWereTooLargeInclude'));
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
      <SettingsScreen title={tr('profile.account')}>
        <View style={styles.loading}><ActivityIndicator color={PP.ink} size="large" /></View>
      </SettingsScreen>
    );
  }

  return (
    <SettingsScreen title={tr('profile.account')} subtitle={tr('profile.emailStatusDangerZone')}>
      <SettingsSection title={tr('profile.signIn')}>
        <SettingsRow
          icon={<Mail size={18} color={PP.ink} />}
          title={tr('profile.email')}
          subtitle={email ?? tr('profile.noEmailAddress')}
          chevron={false}
        />
      </SettingsSection>

      {live && (
        <>
          <SettingsSection title={tr('profile.yourData')}>
            {/* For everybody, whether or not they ever reported anything, so that the line itself tells nobody that they did. */}
            <Text style={styles.dataNote}>
              {tr('profile.downloadIncludesSafety')}
            </Text>
            <SettingsRow
              icon={<Download size={18} color={PP.ink} />}
              title={tr('profile.downloadYourData')}
              subtitle={tr('profile.aCopyProfilePostsTripsFollowsSettings')}
              onPress={handleDownloadData}
              disabled={exporting}
              right={exporting ? <ActivityIndicator size="small" color={PP.ink} /> : undefined}
              chevron={!exporting}
              testID="account-download-data"
            />
          </SettingsSection>

          <SettingsSection title={tr('profile.accountStatus')}>
            {statusUnread ? (
              <SettingsRow
                title={tr('profile.accountStatusNotLoaded')}
                subtitle={tr('profile.itCouldNotReadTapTryAgain')}
                onPress={() => setAttempt((n) => n + 1)}
                chevron={false}
                testID="account-status-retry"
              />
            ) : accountStatus === 'deactivated' ? (
              <SettingsRow
                title={tr('profile.reactivateAccount2')}
                subtitle={tr('profile.yourProfileCurrentlyHiddenFromOther')}
                onPress={handleReactivate}
              />
            ) : (
              <SettingsRow
                title={tr('profile.deactivateAccount2')}
                subtitle={tr('profile.hideProfileFromOtherUsers')}
                onPress={handleDeactivate}
              />
            )}
            <SettingsDivider />
            <SettingsRow
              icon={<LogOut size={18} color={PP.seal} />}
              title={tr('profile.logOut')}
              danger
              onPress={handleLogout}
              chevron={false}
            />
          </SettingsSection>

          <View style={styles.dangerCard}>
            <Text style={styles.dangerTitle}>{tr('profile.dangerZone')}</Text>
            <Text style={styles.dangerDesc}>
              {tr('profile.yourProfileWillHiddenCanRecoverSettings2')}
            </Text>
            <Pressable
              style={({ pressed }) => [styles.dangerBtn, pressed && { opacity: 0.8 }]}
              onPress={handleRequestDeletion}
              accessibilityRole="button"
              accessibilityLabel={tr('profile.deleteAccount')}
            >
              <Text style={styles.dangerBtnText}>{tr('profile.deleteAccount')}</Text>
            </Pressable>
          </View>
        </>
      )}
    </SettingsScreen>
  );
}

const styles = StyleSheet.create({
  loading: { paddingVertical: space.xxxl, alignItems: 'center' },
  dangerCard: {
    backgroundColor: PP.sealLight,
    borderRadius: radius.md,
    borderWidth: 1.5, borderColor: PP.seal,
    padding: space.lg, gap: space.sm,
  },
  dangerTitle: {
    fontFamily: 'Courier', fontSize: 11, fontWeight: '700',
    color: PP.seal, letterSpacing: 1.4, textTransform: 'uppercase',
  },
  dataNote: { ...t.small, color: PP.ink, fontSize: 12, lineHeight: 17, paddingHorizontal: space.lg, paddingTop: space.md },
  dangerDesc: { ...t.small, color: PP.ink, fontSize: 12, lineHeight: 17 },
  dangerBtn: {
    marginTop: space.xs, backgroundColor: PP.seal, borderRadius: radius.pill,
    paddingVertical: 12, alignItems: 'center', justifyContent: 'center', minHeight: 44,
  },
  dangerBtnText: { ...t.bodyStrong, color: PP.paper, fontWeight: '700' },
});
