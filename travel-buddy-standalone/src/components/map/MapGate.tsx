/**
 * A whole page in place of the map: where the phone keeps the position to itself, and in a browser, which cannot draw it.
 * A photograph that fills the page, the headline with its last word at the angle of the logo, one main button.
 */
import React from 'react';
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { brand, voice } from '../../theme/brand.ts';
import { radius } from '../../theme/tokens.ts';
import { CityPhoto } from '../ui/CityPhoto.tsx'; import { PhotoTop } from '../ui/DarkPage.tsx';
import { TiltHeading } from '../ui/TiltHeading.tsx';

export function MapGate({ lead, accent, text, top = 0, bottom = 0, back, children }: {
  /** The headline: its last word hangs. */
  lead: string; accent: string;
  text: string;
  /** The safe area. */
  top?: number; bottom?: number;
  /** The way back, where the page does not have it below. */
  back?: React.ReactNode;
  /** The buttons, and what went wrong. */
  children: React.ReactNode;
}) {
  const { width, height, fontScale } = useWindowDimensions();
  // Large text makes the headline larger too, up to where its longest word still fits the page.
  const size = Math.round(Math.min(64, Math.max(40, (Math.min(width, 640) - 48) / 6.2)) / Math.max(1, fontScale / 1.1));
  // On a small phone, and in large text, the words reach into the sky of the photograph.
  const everywhere = height < 700 || fontScale > 1.2;
  return (
    <CityPhoto scene="road" shade={everywhere ? 'even' : 'hero'} width={Math.min(width, 1200)} height={Math.min(height, 1200)} style={gate.page}>
      <PhotoTop />
      <ScrollView contentContainerStyle={[gate.inside, { paddingTop: top + 8, paddingBottom: Math.max(bottom, 20) + 8 }]} showsVerticalScrollIndicator={false}>
        <View style={gate.back}>{back}</View>
        <View style={gate.words}>
          <TiltHeading lead={lead} accent={accent} size={size} color={brand.paper} />
          <Text style={gate.text}>{text}</Text>
          {children}
        </View>
      </ScrollView>
    </CityPhoto>
  );
}

export const gate = StyleSheet.create({
  page: { flex: 1 },
  inside: { flexGrow: 1, paddingHorizontal: 24 },
  back: { minHeight: 44, flexGrow: 1 },
  words: { width: '100%', maxWidth: 640, alignSelf: 'center', gap: 12, paddingTop: 40 },
  text: { fontSize: 17, lineHeight: 25, letterSpacing: -0.25, color: brand.paper, maxWidth: 460 },
  /** The one thing to do. */
  main: { minHeight: 56, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24, paddingVertical: 14, marginTop: 8, backgroundColor: brand.orange },
  mainText: { ...voice.button, fontSize: 17, color: brand.ink, textAlign: 'center' },
  second: { minHeight: 52, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24, paddingVertical: 12, backgroundColor: 'rgba(20,20,22,0.72)', borderWidth: 1.5, borderColor: brand.paper },
  secondText: { ...voice.button, color: brand.paper, textAlign: 'center' },
  alert: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.25, color: brand.accent },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
});
