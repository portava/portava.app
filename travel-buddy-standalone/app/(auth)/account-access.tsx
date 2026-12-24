import React, { useState } from 'react';
import { Linking, Text, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { SettingsScreen, SettingsSection, SettingsRow } from '../../src/components/settings/SettingsUI';
import { accountAppealContact } from '../../src/lib/accountAppealContact';
import { supabase } from '../../src/lib/supabase';
import { useSession } from '../../src/context/SessionContext'; import { mayLogOut } from '../../src/features/trips/crew/ownShares.ts';
import { unregisterPushDeviceOnSignOut, requestPushRegistration } from '../../src/services/pushTokenService'; import { tr } from '../../src/i18n/index.ts';

/** Public route: a GoTrue-locked account must not need a working login to find help. */
export default function AccountAccessScreen() {
  const { isAuthed } = useSession();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const contact = accountAppealContact();
  async function openContact() {
    if (!contact || busy) return;
    setBusy(true); setError(null);
    try { await Linking.openURL(contact); }
    catch { setError(tr('auth.couldNotOpenAppealServicePleaseTry')); }
    finally { setBusy(false); }
  }
  async function signOut() {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      if (!(await mayLogOut())) return; // asked first: after "Cancel" this phone still gets its notifications
      await unregisterPushDeviceOnSignOut({ timeoutMs: 2500 }).catch(() => 'failed'); // D38-1, review N54: this sign-out removes the push registration too (bounded; a failure is finished later)
      const result = await supabase.auth.signOut({ scope: 'local' });
      if (result.error) throw result.error;
      router.replace('/(auth)/sign-in');
    } catch { requestPushRegistration(); setError(tr('auth.couldNotSignOutPleaseTryAgain')); } // review N61: still signed in, so the registration removed above is made again
    finally { setBusy(false); }
  }
  return <SettingsScreen title={tr('auth.accountAccessAppeals')}>
    <SettingsSection title={tr('auth.ifAccountRestricted')}>
      <Text style={styles.body}>{tr('auth.anAccountSuspensionBanCanPreventSign')}</Text>
      <Text style={styles.body}>{tr('auth.askReviewIfBelieveDecisionIncorrect')}</Text>
      {contact ? <SettingsRow title={busy ? tr('auth.opening') : tr('auth.requestAnAccountReview')} onPress={() => { void openContact(); }} disabled={busy} />
        : <Text accessibilityRole="alert" style={styles.body}>{tr('auth.anExternalAccountReviewContactNotAvailable')}</Text>}
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      {isAuthed ? <>
        <SettingsRow title={tr('auth.inAppRestrictionsAppeals')} onPress={() => router.push('/appeals')} />
        <SettingsRow title={busy ? tr('auth.pleaseWait') : tr('auth.signOutDevice')} onPress={() => { void signOut(); }} disabled={busy} />
      </> : null}
    </SettingsSection>
  </SettingsScreen>;
}
const styles = StyleSheet.create({ body: { padding: 16, color: '#111827', fontSize: 15 }, error: { padding: 16, color: '#B91C1C' } });
