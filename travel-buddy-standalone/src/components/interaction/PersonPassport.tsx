/**
 * PersonPassport: a person on one small passport page, for a preview that rises over a page. The portrait is large and
 * square as in a passport, the name is the largest print, and what the person has counted stands on the stub.
 *
 * It only prints what it is given: a sheet decides what may be shown, and an absent number has no place on the stub.
 */
import React, { useState } from 'react';
import { Platform, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { space } from '../../theme/tokens.ts';
import { PassportSecurityPattern } from '../passport/PassportSecurityPattern.tsx';
import { machineReadable } from '../passport/machineReadable.ts';
import { AvatarImage } from '../ui/DisplayMediaImage.tsx';
import { RumaziMark } from '../ui/RumaziMark.tsx';
import { sizeThatFits } from '../ui/SheetParts.tsx';
import { TicketTear } from '../ui/Ticket.tsx';

const PORTRAIT = 116;
/** The picture is drawn round: this much wider than its frame, the round edge lies outside the corners of the frame. */
const PICTURE = 148;
const COLUMNS = 34;
/** Every advance of a monospaced face is about this share of its size. */
const MONO_ADVANCE = 0.602;
const MONO = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'ui-monospace, Menlo, Consolas, monospace' });

export function PersonPassport({ name, handle, username, avatarUrl, bio, counts = [] }: {
  name: string;
  /** Under the name, where it says something the name does not. */
  handle?: string | null;
  username?: string | null;
  avatarUrl?: string | null;
  bio?: string | null;
  counts?: { n: string | number; label: string }[];
}) {
  const [width, setWidth] = useState(320);
  const { fontScale } = useWindowDimensions();
  const inner = width - PAD * 2;
  const beside = inner - PORTRAIT - space.lg;
  const nameSize = Math.floor(sizeThatFits(name, beside, fontScale, 30, 17));
  return (
    <View style={s.page} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
      <PassportSecurityPattern opacity={0.34} size={300} />
      <View style={s.body}>
        <View style={s.portrait}><AvatarImage uri={avatarUrl} user={{ displayName: name, username }} size={PICTURE} bg={brand.ink} thumbnailWidth={PICTURE * 3} /></View>
        <View style={s.words}>
          <RumaziMark size={30} />
          <View>
            <Text accessibilityRole="header" style={[s.name, { fontSize: nameSize, lineHeight: Math.round(nameSize * 1.08) }]} numberOfLines={3}>{name}</Text>
            {handle ? <Text style={s.handle} numberOfLines={1}>{handle}</Text> : null}
          </View>
        </View>
      </View>
      {bio ? <Text style={s.bio} numberOfLines={3}>{bio}</Text> : null}
      <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={s.print}>
        {machineReadable({ name, username }, COLUMNS).map(line => (
          <Text key={line} style={[s.mono, { fontSize: Math.min(15, inner / (COLUMNS * MONO_ADVANCE)) }]} numberOfLines={1} maxFontSizeMultiplier={1}>{line}</Text>
        ))}
      </View>
      {counts.length > 0 ? (
        <>
          <TicketTear ground={brand.paper} line="rgba(20,20,22,0.45)" />
          <View style={s.stub}>
            {counts.map(({ n, label }) => (
              <View key={label} style={s.count}>
                <Text style={s.figure}>{n}</Text>
                <Text style={s.unit}>{label}</Text>
              </View>
            ))}
          </View>
        </>
      ) : <View style={s.end} />}
    </View>
  );
}

const PAD = 18;

const s = StyleSheet.create({
  page: { backgroundColor: brand.tint, borderRadius: corner.card, overflow: 'hidden' },
  body: { flexDirection: 'row', gap: space.lg, padding: PAD, paddingBottom: space.md },
  portrait: { width: PORTRAIT, height: PORTRAIT, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', borderRadius: 22 },
  words: { flex: 1, justifyContent: 'space-between', gap: space.sm },
  name: { fontWeight: '800', letterSpacing: -1, color: brand.ink },
  handle: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: brand.ink, marginTop: 4 },
  bio: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.ink, paddingHorizontal: PAD, paddingBottom: space.md },
  print: { paddingHorizontal: PAD, paddingBottom: 4 },
  mono: { fontFamily: MONO, lineHeight: 19, color: 'rgba(20,20,22,0.72)' },
  stub: { flexDirection: 'row', flexWrap: 'wrap', columnGap: space.xxl, rowGap: space.sm, paddingHorizontal: PAD + 4, paddingTop: 2, paddingBottom: PAD - 2 },
  count: { flexShrink: 1 },
  figure: { ...voice.code, color: brand.ink, fontVariant: ['tabular-nums'] },
  unit: { ...voice.print, fontSize: 14, lineHeight: 18, color: brand.ink },
  end: { height: PAD - 6 },
});
