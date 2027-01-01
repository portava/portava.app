import React, { useState } from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { ArrowLeft, ArrowUpRight, LogOut, Scale } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ARRIVAL_COLUMN, PhotoHero } from '../../src/components/auth/PhotoHero.tsx';
import { RoundButton } from '../../src/components/auth/RoundButton.tsx';
import { PhotoScroll, PhotoTop } from '../../src/components/ui/DarkPage.tsx';
import { brand, corner, voice } from '../../src/theme/brand.ts';
import { avatar } from '../../src/theme/tokens.ts';
import { ACCOUNT_REVIEW_GUIDANCE, accountAppealContact } from '../../src/lib/accountAppealContact';
import { ANONYMOUS_VIEWER, currentDiscoveryScope } from '../../src/services/discoveryViewerScope.ts';
import { useSession } from '../../src/context/SessionContext'; import { mayLogOut } from '../../src/features/trips/crew/ownShares.ts';
import { requestPushRegistration } from '../../src/services/pushTokenService'; import { useAuthAnnouncement } from '../../src/hooks/useAuthAnnouncement.ts';

/** Public route: a GoTrue-locked account must not need a working login to find help. */
export default function AccountAccessScreen() {
  const insets = useSafeAreaInsets();
  const { isAuthed, signOut: endLogin } = useSession();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const contact = accountAppealContact(); const { attempt, beginAttempt } = useAuthAnnouncement(error);
  async function openContact() {
    if (!contact || busy) return;
    beginAttempt(); setBusy(true); setError(null);
    try { await Linking.openURL(contact); }
    catch { setError('Could not open the appeal service. Please try again.'); }
    finally { setBusy(false); }
  }
  async function signOut() {
    if (busy) return;
    beginAttempt(); setBusy(true); setError(null);
    try {
      if (!(await mayLogOut())) return; // asked first: after "Cancel" this phone still gets its notifications
      // The same sign-out as in Settings. It takes off the push registration of this phone first, and forgets the login
      // also when the server cannot be reached.
      await endLogin();
      if (currentDiscoveryScope().viewer === ANONYMOUS_VIEWER) router.replace('/(auth)/sign-in');
    } catch { requestPushRegistration(); setError('Could not sign out. Please try again.'); } // review N61: still signed in, so the registration removed above is made again
    finally { setBusy(false); }
  }
  return (
    <PhotoScroll style={styles.page} contentContainerStyle={{ flexGrow: 1, paddingBottom: insets.bottom + 28 }} bounces={false}>
      <View>
        <PhotoHero title="Account access & appeals" top={insets.top} minHeight={320}>
          <Pressable accessibilityRole="button" accessibilityLabel="Go back" hitSlop={10}
            onPress={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)/passport' as any))}
            style={({ pressed }) => [styles.back, pressed && styles.pressed]}>
            <ArrowLeft size={22} strokeWidth={2.3} color={brand.paper} />
          </Pressable>
        </PhotoHero>
        <PhotoTop />
      </View>
      <View style={styles.body}>
        <Text accessibilityRole="header" style={styles.heading}>If your account is restricted</Text>
        <Text style={styles.words}>An account suspension or ban can prevent sign-in as well as activity in the app. A password reset does not overturn a moderation decision.</Text>
        <Text style={styles.words}>Ask for a review if you believe a decision is incorrect. {ACCOUNT_REVIEW_GUIDANCE}</Text>
        {!contact ? <Text accessibilityRole="alert" style={styles.notice}>An external account-review contact is not available here yet. If you received a moderation notice, use the contact or appeal instructions in that notice.</Text> : null}
        {error ? <Text key={attempt} accessibilityRole="alert" accessibilityLiveRegion="assertive" style={styles.error}>{error}</Text> : null}
        <View style={styles.actions}>
          {contact ? <RoundButton title={busy ? 'Opening…' : 'Request an account review'} icon={ArrowUpRight} onPress={() => { void openContact(); }} disabled={busy} /> : null}
          {isAuthed ? <>
            <RoundButton look="ink" iconFirst icon={Scale} title="In-app restrictions & appeals" onPress={() => router.push('/appeals')} />
            <RoundButton look="soft" iconFirst icon={LogOut} title={busy ? 'Please wait…' : 'Sign out of this device'} onPress={() => { void signOut(); }} disabled={busy} />
          </> : null}
        </View>
      </View>
    </PhotoScroll>
  );
}

const box = { borderRadius: corner.ticket, overflow: 'hidden', paddingHorizontal: 20, paddingVertical: 18 } as const;
const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  back: {
    width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.inkLine,
  },
  pressed: { opacity: 0.9, transform: [{ scale: 0.975 }] },
  body: { width: '100%', maxWidth: ARRIVAL_COLUMN, alignSelf: 'center', paddingHorizontal: 24, paddingTop: 30, gap: 14 },
  heading: { ...voice.section, color: brand.ink },
  words: { color: brand.ink, fontSize: 17, lineHeight: 25, letterSpacing: -0.25 },
  notice: { ...box, marginTop: 6, color: brand.ink, backgroundColor: brand.soft, fontSize: 16, lineHeight: 23, fontWeight: '500', letterSpacing: -0.2 },
  error: { ...box, color: '#A33324', backgroundColor: brand.tint, fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2 },
  actions: { gap: 10, marginTop: 10 },
});
