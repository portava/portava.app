import React, { useEffect, useState } from 'react';
import { Linking, Text, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { SettingsScreen, SettingsSection, SettingsRow } from '../../src/components/settings/SettingsUI';
import { accountAppealContact } from '../../src/lib/accountAppealContact';
import { ANONYMOUS_VIEWER, currentDiscoveryScope } from '../../src/services/discoveryViewerScope.ts';
import { useSession } from '../../src/context/SessionContext'; import { mayLogOut } from '../../src/features/trips/crew/ownShares.ts';
import { requestPushRegistration } from '../../src/services/pushTokenService';
import { useFeatureFlags } from '../../src/context/FeatureFlagsContext';
import { mySafety } from '../../src/services/fiveMarkets.ts';
import { captureMessagingOwnerRequest } from '../../src/services/messagingOwnerRequest.ts';

/** Public route: a GoTrue-locked account must not need a working login to find help. */
export default function AccountAccessScreen() {
  const { isAuthed, signOut: endLogin } = useSession();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const contact = accountAppealContact();
  // Shown while reviews are switched on, and also after a stop to somebody who has a restriction or a question open.
  const { isEnabled } = useFeatureFlags(), [mine, setMine] = useState(false);
  useEffect(() => {
    let current = true; const owner = isAuthed ? captureMessagingOwnerRequest() : null; if (!owner) { setMine(false); return; }
    void mySafety({ owner, isCurrent: () => current }).then(result => { if (current && result.ok) setMine(result.data.restrictions.length + result.data.questions.length > 0); });
    return () => { current = false; };
  }, [isAuthed]);
  async function openContact() {
    if (!contact || busy) return;
    setBusy(true); setError(null);
    try { await Linking.openURL(contact); }
    catch { setError('Could not open the appeal service. Please try again.'); }
    finally { setBusy(false); }
  }
  async function signOut() {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      if (!(await mayLogOut())) return; // asked first: after "Cancel" this phone still gets its notifications
      // The same sign-out as in Settings. It takes off the push registration of this phone first, and forgets the login
      // also when the server cannot be reached.
      await endLogin();
      if (currentDiscoveryScope().viewer === ANONYMOUS_VIEWER) router.replace('/(auth)/sign-in');
    } catch { requestPushRegistration(); setError('Could not sign out. Please try again.'); } // review N61: still signed in, so the registration removed above is made again
    finally { setBusy(false); }
  }
  return <SettingsScreen title="Account access & appeals">
    <SettingsSection title="If your account is restricted">
      <Text style={styles.body}>An account suspension or ban can prevent sign-in as well as activity in the app. A password reset does not overturn a moderation decision.</Text>
      <Text style={styles.body}>Ask for a review if you believe a decision is incorrect. Include your account email or handle and any decision reference you received. Do not include your password, identity documents, or another person’s private details.</Text>
      {contact ? <SettingsRow title={busy ? 'Opening…' : 'Request an account review'} onPress={() => { void openContact(); }} disabled={busy} />
        : <Text accessibilityRole="alert" style={styles.body}>An external account-review contact is not available here yet. If you received a moderation notice, use the contact or appeal instructions in that notice.</Text>}
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      {mine || isEnabled('safety_review_enabled') ? <SettingsRow title={mine ? 'What is restricted, and why' : 'Request review with a case number'} subtitle={mine ? 'Read the reasons and object' : 'The number and the code are in the notice you received'} onPress={() => router.push('/safety-review')} /> : null}
      {isAuthed ? <>
        <SettingsRow title="In-app restrictions & appeals" onPress={() => router.push('/appeals')} />
        <SettingsRow title={busy ? 'Please wait…' : 'Sign out of this device'} onPress={() => { void signOut(); }} disabled={busy} />
      </> : null}
    </SettingsSection>
  </SettingsScreen>;
}
const styles = StyleSheet.create({ body: { padding: 16, color: '#111827', fontSize: 15 }, error: { padding: 16, color: '#B91C1C' } });
