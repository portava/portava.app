/**
 * Pass: a passport one person shows another, as a boarding pass. Orange with the name and the face above the tear; the
 * stub below it is white, because a code to scan needs a plain white ground on every side.
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { MapPin } from 'lucide-react-native';
import { brand, corner, displayText, fitDisplay, TILT_DEG } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { CachedImage } from '../../components/CachedImage.tsx';
import { TicketShape, TicketTear } from '../../components/ui/Ticket.tsx';
import { VerifiedStamp } from '../../components/ui/VerifiedStamp.tsx';

const FACE = avatar.s96;

interface PassProps {
  /** How wide the pass is drawn, which sets the size of the name. */
  width: number;
  name: string;
  verified?: boolean;
  /** With its @. */
  handle?: string | null;
  home?: string | null;
  /** A photograph the app may show (avatarImageUri). Without one the pass carries a ticket with the initials. */
  portrait?: string | null;
  portraitLabel?: string;
  /** What this traveler is into or up for. */
  words?: readonly string[];
  /** The colour of the page the pass lies on, which shows through the bites of its tear. */
  ground: string;
  /** The stub is ink where no code stands on it. */
  ink?: boolean;
  /** More of the upper part. */
  head?: React.ReactNode;
  /** The stub. */
  children?: React.ReactNode;
}

export function Pass({ width, name, verified, handle, home, portrait, portraitLabel, words = [], ground, ink, head, children }: PassProps) {
  const size = fitDisplay(name.split(/\s+/), width - 40 - FACE - 14, 46, 22);
  return (
    <View style={[s.pass, ink && s.ink]}>
      <View style={s.holder}>
        <View style={s.row}>
          <View style={s.words}>
            <View style={s.nameRow}>
              <Text style={[displayText(size), s.name]} maxFontSizeMultiplier={1.3}>{name}</Text>
              {verified ? <VerifiedStamp size="md" /> : null}
            </View>
            {handle ? <Text style={s.handle}>{handle}</Text> : null}
            {home ? (
              <View style={s.home}>
                <MapPin size={17} color={brand.ink} strokeWidth={2.4} />
                <Text style={s.homeText}>{home}</Text>
              </View>
            ) : null}
          </View>
          {portrait
            ? <CachedImage source={{ uri: portrait }} style={s.face} fallbackLabel="" accessibilityLabel={portraitLabel} />
            : (
              <View style={s.noFace} aria-hidden>
                <TicketShape width={FACE - 8} height={64} fill={brand.ink} tilted />
                <Text style={s.initials} allowFontScaling={false}>{name.split(/\s+/).map(word => word[0]).slice(0, 2).join('').toUpperCase()}</Text>
              </View>
            )}
        </View>
        {words.length > 0 ? (
          <View style={s.chips}>
            {words.map(word => <View key={word} style={s.chip}><Text style={s.chipText}>{word}</Text></View>)}
          </View>
        ) : null}
        {head}
      </View>
      <TicketTear ground={ground} line={ink ? '#5A5A62' : '#A9A9B1'} />
      <View style={s.stub}>{children}</View>
    </View>
  );
}

const s = StyleSheet.create({
  pass: { borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.paper },
  holder: { backgroundColor: brand.orange, padding: 20, gap: 16 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 14 },
  words: { flex: 1, gap: 3 },
  nameRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8 },
  name: { color: brand.ink, flexShrink: 1 },
  handle: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  home: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 4 },
  homeText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink, flexShrink: 1 },
  face: { width: FACE, height: FACE + 22, borderRadius: 20 },
  noFace: { width: FACE, height: 78, alignItems: 'center', justifyContent: 'center' },
  initials: { ...displayText(30), position: 'absolute', color: brand.accent, transform: [{ rotate: TILT_DEG }] },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  chip: { borderRadius: 16, paddingHorizontal: 13, paddingVertical: 6, backgroundColor: brand.ink },
  chipText: { fontSize: 14.5, lineHeight: 19, fontWeight: '700', letterSpacing: -0.2, color: brand.paper },
  ink: { backgroundColor: brand.ink },
  stub: { paddingHorizontal: 22, paddingBottom: 24 },
});
