/**
 * PassportShareScreen — the owner's Share entry point (spec §25).
 *
 * Reached from the passport tab's "Share passport" action. It builds the
 * deliberately MINIMAL QR projection from the owner's own profile (via the same
 * usePassport pipeline the tab uses) and presents it in the PassportQrSheet
 * (QR · Share Link · Copy Link · Bump). All privacy invariants live in
 * buildQrProjection / PassportQrSheet — this screen only wires the owner's
 * profile into that allow-list and dismisses back on close.
 */
import React from 'react';
import { View, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { useIsFocused } from '@react-navigation/native';
import { RotateCcw, Share2, TriangleAlert } from 'lucide-react-native';
import { usePassport } from '../../hooks/usePassport.ts';
import { useSession } from '../../context/SessionContext.tsx';
import { FrontStatusBar } from '../../components/ui/FrontStatusBar.tsx';
import { PassportEmpty } from '../../components/passport/PassportEmpty.tsx';
import { PassportQrSheet } from './PassportQrSheet.tsx';
import { BookPage, BookWaiting } from './book.tsx';
import { buildQrProjection } from './passportQrProjection.ts';
import { brand } from '../../theme/brand.ts';

export default function PassportShareScreen() {
  const { profile, stamps, loading, sectionLoading, stampsError, error, reload } = usePassport();
  const { isAuthed } = useSession();
  const inFront = useIsFocused();

  const goBack = React.useCallback(() => {
    if (router.canGoBack?.()) router.back();
    else router.replace('/(tabs)/passport' as any);
  }, []);

  /** Without the sheet the page needs a title and a way back of its own. */
  const bare = (state: React.ReactNode) => (
    <BookPage name="Share Passport" lead="Pass it" accent="on" onBack={goBack}>
      <View style={s.state}>{state}</View>
    </BookPage>
  );

  if (loading && !profile) return bare(<BookWaiting label="Loading your passport" tall={340} rows={0} />);

  // An `error` beside a profile is the server's no (a closed account, an ended login): what was read before is not passed on then.
  if (!profile || error) {
    return bare(isAuthed
      ? <PassportEmpty icon={TriangleAlert} title="Your passport could not be loaded, so it cannot be shared right now." action={{ label: 'Try again', onPress: () => { void reload(); }, icon: RotateCcw }} />
      : <PassportEmpty icon={Share2} scene="friends" title="Sign in to share your passport." />);
  }

  const projection = buildQrProjection({
    name: profile.displayName ?? profile.name,
    handle: profile.handle,
    username: profile.username,
    avatarUrl: profile.avatarUrl,
    verified: profile.verified,
    verificationLevel: profile.verificationLevel ?? null,
    homeCountry: profile.homeCountry,
    interests: profile.interests,
  });

  const verifiedStamps = (stamps ?? []).filter((st) => !st.locked).length;
  const stampsUnread = sectionLoading.stamps || stampsError === 'initial';

  return (
    <View style={s.root}>
      <FrontStatusBar style="light" />
      <PassportQrSheet
        visible={inFront} // else a page opened from outside, by a link or a notice, lies behind the sheet, and "Close" closes that one
        onClose={goBack}
        username={profile.username}
        projection={projection}
        stats={{
          tripCount: profile.tripCount ?? 0,
          stampCount: verifiedStamps === 0 && stampsUnread ? null : verifiedStamps,
          tagline: profile.bio ?? null,
        }}
      />
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.ink },
  state: { paddingTop: 22 },
});
