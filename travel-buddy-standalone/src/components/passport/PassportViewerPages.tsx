/**
 * PassportViewerPages: what stands around somebody else's passport. The bar at its top, and the pages that are there
 * when the passport is not: nobody has that name, it is closed to this viewer, it did not load, or it is private.
 */
import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { ArrowLeft, Clock, Lock } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { avatar } from '../../theme/tokens.ts';
import { brand, corner, displayText, fitDisplay, voice, displayWidth } from '../../theme/brand.ts';
import type { SceneName } from '../../lib/visuals/cityPhotos.ts';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { FrontStatusBar } from '../ui/FrontStatusBar.tsx';
import { PrivateRequestButton } from '../ui/PrivateRequestButton.tsx';
import { TicketTear } from '../ui/Ticket.tsx';
import { TiltHeading } from '../ui/TiltHeading.tsx';
import { PassportSecurityPattern } from './PassportSecurityPattern.tsx';

/** Stays at the top, so the way back and the menu are never scrolled away. The cover under it is the same ink. */
export function PassportViewerBar({ title, onBack, right, clear }: { title: string; onBack: () => void; right?: React.ReactNode; /** Over a photograph. */ clear?: boolean }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[s.bar, !clear && s.barInk, { paddingTop: insets.top + 4 }]}>
      <Pressable onPress={onBack} accessibilityRole="button" accessibilityLabel="Back" style={({ pressed }) => [s.barButton, pressed && s.pressed]} hitSlop={8}>
        <ArrowLeft size={25} strokeWidth={2.3} color={brand.paper} />
      </Pressable>
      <Text style={s.barTitle} numberOfLines={1} maxFontSizeMultiplier={1.6}>{title}</Text>
      {right ?? <View style={s.barButton} />}
    </View>
  );
}

interface ClosedPageProps {
  /** On the bar. */
  title: string;
  onBack: () => void;
  lead: string;
  accent: string;
  body: string;
  action?: { label: string; onPress: () => void };
  /** A photograph behind it. Without one the page is ink, with the pattern of the passport. */
  scene?: SceneName;
}

/** A page that says why there is no passport on it. */
export function PassportClosedPage({ title, onBack, lead, accent, body, action, scene }: ClosedPageProps) {
  const { width, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const size = Math.round(Math.min(fitDisplay([lead, accent], Math.min(width, 720) - 52, 86) / Math.max(1, Math.min(fontScale, 1.35)), (Math.min(width, 720) - 52) / displayWidth(accent) / Math.max(1, fontScale))); // with larger text the word that hangs stays on its line
  return (
    <View style={s.closed}>
      <FrontStatusBar style="light" />
      {scene ? <CityPhoto scene={scene} shade="hero" width={1200} height={1800} style={StyleSheet.absoluteFill} />
        : <PassportSecurityPattern color="#3E3E46" size={Math.min(620, width * 1.3)} style={s.rosette} />}
      <PassportViewerBar title={title} onBack={onBack} clear />
      <ScrollView contentContainerStyle={[s.closedBody, { paddingBottom: insets.bottom + 40 }]} showsVerticalScrollIndicator={false}>
        <TiltHeading lead={lead} accent={accent} size={size} color={brand.paper} />
        <Text style={s.closedWords}>{body}</Text>
        {action ? (
          <Pressable accessibilityRole="button" onPress={action.onPress} style={({ pressed }) => [s.action, pressed && s.pressed]}>
            <Text style={s.actionText}>{action.label}</Text>
          </Pressable>
        ) : null}
      </ScrollView>
    </View>
  );
}

/**
 * Under the identity page of a private passport: the rest of it, sealed. The words are those of PrivateProfileWall,
 * which draws the portrait and the name once more; here the page above has them already.
 */
export function PassportSealedPage({ userId, pending, isOwnProfile, onRequestSent }: { userId: string; pending: boolean; isOwnProfile: boolean; onRequestSent: () => void }) {
  const { fontScale } = useWindowDimensions();
  const Icon = pending ? Clock : Lock;
  return (
    <View style={s.sealed} testID="passport-sealed">
      <View style={s.sealedBody}>
        <Icon size={38} strokeWidth={2.2} color={brand.ink} />
        <Text style={[displayText(fontScale > 1.3 ? 34 : 46), s.sealedTitle]} accessibilityRole="header" maxFontSizeMultiplier={1.3}>Private account</Text>
        <Text style={s.sealedWords}>
          {pending
            ? 'Your request is pending. The owner must accept before you can view their Passport.'
            : 'Send a friend request to view this Passport.'}
        </Text>
      </View>
      {!isOwnProfile ? (
        <>
          <TicketTear ground={brand.paper} line={brand.ink} />
          <View style={s.sealedStub}>
            <PrivateRequestButton userId={userId} initialPending={pending} onRequestSent={onRequestSent} style={s.request} />
          </View>
        </>
      ) : <View style={s.sealedEnd} />}
    </View>
  );
}

const s = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingBottom: 4 },
  barInk: { backgroundColor: brand.ink },
  barButton: { width: avatar.s44, height: avatar.s44, alignItems: 'center', justifyContent: 'center' },
  barTitle: { ...voice.button, flex: 1, textAlign: 'center', color: brand.paper },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },

  closed: { flex: 1, backgroundColor: brand.ink, overflow: 'hidden' },
  rosette: { right: '-30%', bottom: undefined, top: -40 },
  closedBody: { flexGrow: 1, justifyContent: 'flex-end', paddingHorizontal: 24, paddingTop: 40, width: '100%', maxWidth: 720, alignSelf: 'center' },
  closedWords: { fontSize: 20, lineHeight: 27, letterSpacing: -0.4, fontWeight: '600', color: brand.paper, maxWidth: 460 },
  action: { minHeight: 56, marginTop: 26, paddingHorizontal: 26, paddingVertical: 14, borderRadius: 28, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.orange, maxWidth: 460 },
  actionText: { ...voice.button, fontSize: 18, lineHeight: 22, color: brand.ink },

  sealed: { marginHorizontal: 16, marginTop: 14, borderRadius: corner.card, backgroundColor: brand.orange, overflow: 'hidden' },
  sealedBody: { paddingHorizontal: 22, paddingTop: 26, paddingBottom: 14 },
  sealedTitle: { color: brand.ink, marginTop: 16 },
  sealedWords: { fontSize: 18, lineHeight: 25, letterSpacing: -0.3, fontWeight: '600', color: brand.ink, marginTop: 8, maxWidth: 440 },
  sealedStub: { paddingHorizontal: 22, paddingTop: 12, paddingBottom: 24 },
  sealedEnd: { height: 14 },
  request: { minHeight: 54, borderRadius: 27 },
});
