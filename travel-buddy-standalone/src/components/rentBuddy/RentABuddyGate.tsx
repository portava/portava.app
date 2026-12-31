import React from 'react';
import { AppState, View, Text, ActivityIndicator, Pressable, StyleSheet, ScrollView, useWindowDimensions } from 'react-native';
import { RefreshCw } from 'lucide-react-native';
import { useSession } from '../../context/SessionContext.tsx';
import { forgetMeetingCard } from '../../services/rabMeetingCard.ts';
import { OfflineMeetingCard } from './OfflineMeetingCard.tsx';
import { BuddyCover } from './BuddyCover.tsx'; import { PhotoScroll } from '../ui/DarkPage.tsx';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRentABuddyGate } from '../../hooks/useRentABuddyFlag.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { space } from '../../theme/tokens.ts';
import { RabGateRefusalState } from '../rentabuddy/RabGateRefusalState.tsx';
import { SafetyAlertPanel } from '../rentabuddy/SafetyAlertPanel.tsx';
import { masterSwitchOffRefusal } from '../../services/rentABuddyGates.ts';

/**
 * Guards the whole (rent-a-buddy) group on `rent_buddy_enabled`.
 *
 * Three outcomes, kept apart (testing mode, lane tm-rab): ON renders the stack;
 * OFF is a gate refusal and says so — which flag, and that an admin turns it on
 * in Admin → Feature flags; UNKNOWN (the flags could not be read) is a failed
 * read with a retry, never the "off" screen. The server enforces the same flag
 * on every non-admin write; this is only the app's honest reading of it.
 *
 * A session does not end when the switch is turned or the network is gone. So
 * whoever is signed in, traveller or Buddy, can alert the safety team and call
 * emergency services on both of those screens, and on the first one when it takes
 * long. The server takes that alert although the product is off.
 */
export function RentABuddyGate({ children, tabBottomInset }: React.PropsWithChildren<{ tabBottomInset?: number }>) {
  const { state, retry, transportFailed } = useRentABuddyGate();
  const {userId}=useSession();
  React.useEffect(()=>{if(state==='off' && userId)void forgetMeetingCard(userId).catch(()=>{});},[state,userId]);
  const loading = state === 'loading';
  const enabled = state === 'on';
  // Opened directly, this page can ask before there is a connection, and nothing on it would ask again. So it asks by
  // itself, after 2 seconds, growing to 30, never in the background, and at once on the return to the front. The page
  // stays as it is meanwhile, with the meeting card it may show: only the button brings the spinner.
  const [quiet, setQuiet] = React.useState<{ offline: boolean } | null>(null);
  const ask = React.useRef(retry), failures = React.useRef(0), offline = React.useRef(transportFailed);
  ask.current = retry; offline.current = transportFailed;
  React.useEffect(() => {
    if (state === 'on' || state === 'off') { failures.current = 0; setQuiet(null); }
    if (state !== 'unknown') return;
    const again = () => { setQuiet({ offline: !!offline.current }); ask.current(); };
    const wait = () => setTimeout(again, Math.min(30_000, 2_000 * 2 ** failures.current));
    let timer = AppState.currentState === 'background' ? undefined : wait();
    failures.current += 1;
    const front = AppState.addEventListener('change', now => {
      clearTimeout(timer);
      if (now === 'active') { failures.current = 0; again(); }
      else if (now !== 'background') timer = wait();
    });
    return () => { clearTimeout(timer); front?.remove?.(); };
  }, [state]);
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const clearance = tabBottomInset ?? insets.bottom + space.xl;
  const [slow, setSlow] = React.useState(false);
  React.useEffect(() => {
    if (!loading) { setSlow(false); return; }
    const timer = setTimeout(() => setSlow(true), 2_000);
    return () => clearTimeout(timer);
  }, [loading]);
  const help = userId ? <View style={[styles.help, { paddingBottom: clearance }]}><SafetyAlertPanel /></View> : null;
  const top = { paddingTop: insets.top + space.sm };
  const back = (
    <View style={[styles.top, top]}>
      <Text accessibilityRole="button" style={styles.back} onPress={() => router.canGoBack() ? router.back() : router.push('/(tabs)/' as any)}>← Back</Text>
    </View>
  );

  // The two share one photograph, so a retry does not change the page under the finger.
  if (loading && !quiet) {
    return (
      <ScrollView style={styles.dark} contentContainerStyle={styles.fill} showsVerticalScrollIndicator={false}>
        <BuddyCover scene="road" lead="Rent a" accent="Buddy" top={slow ? back : null} foot={slow && help ? 32 : clearance + 14} style={styles.cover}>
          <View style={styles.wait}><ActivityIndicator accessible color={brand.paper} accessibilityLabel="Loading" /></View>
        </BuddyCover>
        {slow && help}
      </ScrollView>
    );
  }

  if (state === 'unknown' || loading) {
    return (
      <ScrollView style={styles.dark} contentContainerStyle={styles.fill} showsVerticalScrollIndicator={false}>
        <BuddyCover scene="road" lead={'Can’t reach\nRent a'} accent="Buddy" top={back} foot={help ? 32 : clearance + 14} style={styles.cover}>
          {(loading ? quiet?.offline : transportFailed) && <OfflineMeetingCard/>}
          <Text style={styles.sub}>Check your connection and try again.</Text>
          <Pressable accessibilityRole="button" style={({ pressed }) => [styles.retry, pressed && styles.pressed]} onPress={() => { setQuiet(null); retry(); }}>
            <RefreshCw size={19} strokeWidth={2.4} color={brand.ink} />
            <Text style={styles.retryText}>Try again</Text>
          </Pressable>
        </BuddyCover>
        {help}
      </ScrollView>
    );
  }

  if (!enabled) {
    return (
      <PhotoScroll style={styles.screen} contentContainerStyle={!help && { paddingBottom: clearance }} showsVerticalScrollIndicator={false}>
        <BuddyCover scene="friends" lead="Rent a" accent="Buddy" top={back} foot={34} style={[styles.short, { minHeight: Math.max(440, Math.min(620, height * 0.66)) }]}>
          <Text style={styles.sub}>
            Connect with local Buddies who help you navigate your destination, for arrival support, city tours, nightlife, and more.
          </Text>
          <View style={styles.soon}><Text style={styles.soonText}>Coming soon</Text></View>
        </BuddyCover>
        <View>
          <RabGateRefusalState refusal={masterSwitchOffRefusal()} onRetry={retry} testID="rab-layout-gate" />
        </View>
        {help}
      </PhotoScroll>
    );
  }

  return <>{children}</>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: brand.paper },
  dark: { flex: 1, backgroundColor: brand.ink },
  fill: { flexGrow: 1 },
  cover: { flexGrow: 1, minHeight: 480 },
  short: { borderBottomLeftRadius: corner.card + 8, borderBottomRightRadius: corner.card + 8 },
  top: { alignItems: 'flex-start', paddingHorizontal: 16 },
  back: {
    ...voice.button, lineHeight: 20, color: brand.paper, minHeight: 44, minWidth: 44, paddingVertical: 12, paddingHorizontal: 18,
    borderRadius: 22, overflow: 'hidden', backgroundColor: 'rgba(20,20,22,0.55)',
  },
  sub: { fontSize: 18, lineHeight: 25, fontWeight: '500', letterSpacing: -0.35, color: brand.paper, maxWidth: 460 },
  wait: { minHeight: 58, alignItems: 'flex-start', justifyContent: 'center' },
  retry: {
    minHeight: 58, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, marginTop: 6,
    paddingHorizontal: 28, paddingVertical: 14, borderRadius: 29, backgroundColor: brand.orange,
  },
  retryText: { ...voice.button, fontSize: 18, lineHeight: 23, color: brand.ink, flexShrink: 1 },
  soon: { alignSelf: 'flex-start', borderRadius: 20, paddingHorizontal: 16, paddingVertical: 9, marginTop: 4, backgroundColor: brand.orange },
  soonText: { ...voice.button, color: brand.ink },
  help: { backgroundColor: brand.paper },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.92 },
});
