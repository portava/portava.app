/**
 * What stands in the place of a trip while it is read, and when it cannot be shown. A photograph and one plain sentence,
 * like the trip itself. Each outer view fills the page, so that a running Safe Return keeps its room below it.
 */
import React from 'react';
import { ScrollView, StyleSheet, Text, View, useWindowDimensions, Pressable } from 'react-native';
import { ChevronLeft } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { brand, corner, displayWidth } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import type { SceneName } from '../../lib/visuals/cityPhotos.ts';
import { RoundButton } from '../auth/RoundButton.tsx';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { FrontStatusBar } from '../ui/FrontStatusBar.tsx'; import { PhotoScroll, PhotoTop } from '../ui/DarkPage.tsx';
import { ShimmerBox } from '../ui/ShimmerBox.tsx';
import { TicketTear } from '../ui/Ticket.tsx';
import { TiltHeading } from '../ui/TiltHeading.tsx';

/** The round way back, on a photograph. */
export function TripBack({ onPress, label = 'Back' }: { onPress: () => void; label?: string }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} hitSlop={8} style={({ pressed }) => [s.back, pressed && s.pressed]}>
      <ChevronLeft size={24} strokeWidth={2.4} color={brand.ink} />
    </Pressable>
  );
}

export function TripLoading({ onBack }: { onBack: () => void }) {
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  return (
    <View style={s.page}>
      <FrontStatusBar style="light" />
      <View style={[s.waitingPhoto, { minHeight: Math.max(400, Math.min(560, height * 0.58)), paddingTop: insets.top + 8 }]}>
        <TripBack onPress={onBack} />
        <View style={s.waitingWords} accessible accessibilityRole="progressbar" accessibilityLabel="Loading this trip">
          <View style={[s.bar, { width: '72%', height: 46 }]} />
          <View style={[s.bar, { width: '46%', height: 46 }]} />
        </View>
      </View>
      <View style={s.waitingPass} aria-hidden>
        <View style={s.waitingBody}><ShimmerBox height={38} width="62%" /><ShimmerBox height={20} width="86%" /></View>
        <TicketTear ground={brand.paper} line="#A9A9B1" />
        <View style={s.waitingStub}><ShimmerBox height={40} width={130} borderRadius={20} /></View>
      </View>
    </View>
  );
}

export function TripNotice({ lead, accent, text, scene, onBack, backLabel, underBar, action, second, children }: {
  /** The headline is `lead` and `accent` together. */
  lead: string; accent: string; text: string; scene: SceneName;
  /** The round button on the photograph. Without it the page has its way back below. */
  onBack?: () => void;
  backLabel?: string;
  /** The phone's own title bar stands above the page. */
  underBar?: boolean;
  action?: { label: string; onPress: () => void; testID?: string };
  second?: { label: string; onPress: () => void };
  children?: React.ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const { width, height, fontScale } = useWindowDimensions();
  const room = Math.min(width, 720) - 48;
  const widest = Math.max(displayWidth(accent), ...lead.split(' ').map(displayWidth));
  const size = Math.round(Math.max(32, Math.min(64, room / widest)) / Math.max(1, Math.min(fontScale, 1.35)));
  const inside = [s.notice, { paddingBottom: insets.bottom + 24 }];
  const notice = (
    <>
        <CityPhoto scene={scene} shade="hero" width={1000} height={1100} style={[s.photo, { minHeight: Math.max(340, Math.min(560, height * 0.52)), paddingTop: (underBar ? 0 : insets.top) + 8 }]}>
          {underBar ? null : <PhotoTop />}
          {onBack ? <TripBack onPress={onBack} label={backLabel} /> : <View />}
          <TiltHeading key={accent} lead={lead} accent={accent} size={size} color={brand.paper} />
        </CityPhoto>
        <View style={s.words}>
          <Text style={s.text}>{text}</Text>
          {action ? <RoundButton title={action.label} onPress={action.onPress} testID={action.testID} /> : null}
          {second ? <RoundButton title={second.label} look="soft" onPress={second.onPress} /> : null}
        </View>
        {children}
    </>
  );
  // Under the phone's own white title bar the clock stays dark.
  return (
    <View style={s.page}>
      {underBar ? <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={inside}>{notice}</ScrollView>
        : <PhotoScroll keyboardShouldPersistTaps="handled" contentContainerStyle={inside}>{notice}</PhotoScroll>}
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  back: { width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper, alignSelf: 'flex-start' },
  pressed: { opacity: 0.9, transform: [{ scale: 0.975 }] },
  notice: { flexGrow: 1, width: '100%', maxWidth: 720, alignSelf: 'center' },
  photo: { justifyContent: 'space-between', paddingHorizontal: 20, paddingBottom: 28, gap: 60, borderBottomLeftRadius: corner.card + 8, borderBottomRightRadius: corner.card + 8 },
  words: { padding: 20, paddingTop: 26, gap: 10 },
  text: { fontSize: 19, lineHeight: 26, fontWeight: '600', letterSpacing: -0.35, color: brand.ink, marginBottom: 14 },
  waitingPhoto: { width: '100%', maxWidth: 720, alignSelf: 'center', justifyContent: 'space-between', backgroundColor: brand.ink, paddingHorizontal: 20, paddingBottom: 84, borderBottomLeftRadius: corner.card + 8, borderBottomRightRadius: corner.card + 8 },
  waitingWords: { gap: 12 },
  bar: { borderRadius: 14, backgroundColor: brand.inkLine },
  waitingPass: { marginHorizontal: 12, marginTop: -46, borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.soft },
  waitingBody: { padding: 22, gap: 18 },
  waitingStub: { paddingHorizontal: 22, paddingBottom: 18 },
});
