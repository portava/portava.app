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
import { View, Text, ActivityIndicator, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { useIsFocused } from '@react-navigation/native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Share2 } from 'lucide-react-native';
import { usePassport } from '../../hooks/usePassport.ts';
import { useSession } from '../../context/SessionContext.tsx';
import { ErrorState } from '../../components/ui/ErrorState.tsx';
import { PassportQrSheet } from './PassportQrSheet.tsx';
import { MemoryHeader } from './memorySurfaceParts.tsx';
import { buildQrProjection } from './passportQrProjection.ts';
import { color, space, type as t } from '../../theme/tokens.ts'; import { tr } from '../../i18n/index.ts';

export default function PassportShareScreen() {
  const { profile, stamps, loading, sectionLoading, stampsError, reload } = usePassport();
  const { isAuthed } = useSession();
  const inFront = useIsFocused();

  const goBack = React.useCallback(() => {
    if (router.canGoBack?.()) router.back();
    else router.replace('/(tabs)/passport' as any);
  }, []);

  /** Without the sheet the page needs a title and a way back of its own. */
  const bare = (state: React.ReactNode) => (
    <SafeAreaView style={s.root} edges={['top']}>
      <MemoryHeader title={tr('passport.sharePassport2')} Icon={Share2} onBack={goBack} />
      <View style={s.center}>{state}</View>
    </SafeAreaView>
  );

  if (loading && !profile) return bare(<ActivityIndicator color={color.signal} />);

  if (!profile) {
    return bare(isAuthed
      ? <ErrorState message={tr('passport.yourPassportCouldNotLoadedSoCannot')} onRetry={reload} />
      : <Text style={s.msg}>{tr('passport.signSharePassport')}</Text>);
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
  root: { flex: 1, backgroundColor: color.paperRaised },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.paper,
    paddingHorizontal: space.xl,
  },
  msg: { ...t.body, color: color.mute, textAlign: 'center' },
});
