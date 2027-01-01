import React from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Star } from 'lucide-react-native';
import { brand, voice } from '../../theme/brand.ts';
import { spokenValue } from '../../lib/spokenValue.ts';
import { avatar, dot } from '../../theme/tokens.ts';
import type { BuddyProfile } from '../../services/rentABuddy.ts';
import { BuddyName } from './BuddyName.tsx';
import { BuddyPortrait, LIVE, nameOf, priceOf, ratingOf } from './BuddyPortrait.tsx';
import { webName, webState } from '../../lib/spokenOnWeb.ts';

interface BuddyRowProps {
  id: string;
  buddy: BuddyProfile;
  /** Undefined for a row far off the screen: its photograph is not asked for yet. */
  avatarUrl?: string | null;
  avatarPriority?: 'high' | 'normal';
  /** One line about them. */
  line?: string | null;
  /** On ink. */
  dark?: boolean;
  free?: boolean;
  chosen?: boolean;
  /** The word for what the press does, drawn as a button at the end of the row. */
  does?: string;
  /** A fact at the end of the row instead: a distance. */
  end?: string;
  onPress: () => void;
}

/** One Buddy in a list. The whole row is one button. */
export function BuddyRow({ buddy, avatarUrl, line, dark, free, chosen, does, end, onPress }: BuddyRowProps) {
  const name = nameOf(buddy), rating = ratingOf(buddy);
  // In the list of the search, as before. Beside the radar the distance has its place.
  const trusted = buddy.trustScore != null && !!does;
  // On the narrowest phones the words need the room of the price, and with large letters the button goes under them.
  const { width, fontScale } = useWindowDimensions(), below = !!does && fontScale > 1.3, tight = !!does && !below && width < 350;
  const facts = [
    line, priceOf(buddy), rating ? `rated ${rating.stars}${rating.count > 0 ? ` from ${rating.count} ${rating.count === 1 ? 'review' : 'reviews'}` : ''}` : 'no reviews yet',
    trusted && `trust score ${Math.round(buddy.trustScore!)}`, end, free && 'free now', buddy.verified && 'verified',
  ].filter(Boolean).join(', ');
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={does ? `${does} ${name}` : name} accessibilityValue={spokenValue(facts)} {...webName(does ? `${does} ${name}` : name, facts)} accessibilityState={chosen === undefined ? undefined : { selected: chosen }} {...webState(chosen === undefined ? undefined : { selected: chosen })}
      onPress={onPress} style={({ pressed }) => [s.row, below && s.rowBelow, dark && s.rowDark, chosen && s.chosen, pressed && s.pressed]}>
      <View>
        <View style={[s.photo, tight && s.photoTight, dark && s.round]}>{avatarUrl === undefined && buddy.coverPhotoUrl ? null : <BuddyPortrait buddy={{ ...buddy, coverPhotoUrl: avatarUrl ?? null }} letter={dark ? 23 : 27} initials />}</View>
        {free && <View style={[s.live, dark && s.liveDark]} />}
      </View>
      <View style={s.words}>
        <BuddyName name={name} verified={buddy.verified} mark={18} fill={dark ? brand.accent : brand.ink} check={dark ? brand.ink : brand.paper} style={[s.name, dark && s.light]} />
        {line ? <Text style={[s.line, dark && s.quietDark]} numberOfLines={2}>{line}</Text> : null}
        <View style={s.facts}>
          {(!does || tight) && <Text style={[s.fact, dark && s.light]}>{priceOf(buddy)}</Text>}
          {rating ? (
            <View style={s.rating}>
              <Star size={13} color={brand.orange} fill={brand.orange} />
              <Text style={[s.fact, dark && s.light]}>{rating.stars}</Text>
              {rating.count > 0 && <Text style={[s.line, dark && s.quietDark]}>({rating.count})</Text>}
            </View>
          ) : <Text style={[s.line, dark && s.quietDark]}>No reviews yet</Text>}
          {trusted && <Text style={[s.line, dark && s.quietDark]}>Trust {Math.round(buddy.trustScore!)}</Text>}
        </View>
      </View>
      {/* The price stands at the button, so the facts beside the picture stay on one line. */}
      {does ? (
        <View style={[s.deal, below && s.dealBelow]}>
          {!tight && <Text style={[s.fact, !below && s.dealPrice, dark && s.light]} numberOfLines={2}>{priceOf(buddy)}</Text>}
          <View style={[s.does, dark && s.doesDark]}><Text style={s.doesText}>{does}</Text></View>
        </View>
      ) : null}
      {end ? <Text style={[s.end, dark && s.light]}>{end}</Text> : null}
    </Pressable>
  );
}

/** The shape of the rows while their people are on the way. */
export function BuddyRowSkeleton({ dark, count = 3 }: { dark?: boolean; count?: number }) {
  return (
    <View accessible accessibilityLabel="Loading Buddies…" style={s.list}>
      {Array.from({ length: count }, (_, i) => (
        <View key={i} style={[s.row, dark && s.rowDark]}>
          <View style={[s.photo, dark && s.round, dark ? s.waitDark : s.wait]} />
          <View style={[s.words, { gap: 9 }]}>
            <View style={[s.bar, { width: '52%' }, dark ? s.waitDark : s.wait]} />
            <View style={[s.bar, { width: '80%', height: 11 }, dark ? s.waitDark : s.wait]} />
          </View>
        </View>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  list: { gap: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 92, paddingVertical: 10, paddingHorizontal: 10, borderRadius: 26, backgroundColor: brand.paper },
  rowBelow: { flexWrap: 'wrap' },
  photoTight: { width: 58, height: 58, borderRadius: 18 },
  rowDark: { backgroundColor: brand.ink },
  chosen: { backgroundColor: '#26262B' },
  photo: { width: 72, height: 72, borderRadius: 22, overflow: 'hidden', backgroundColor: brand.soft },
  round: { width: avatar.s64, height: avatar.s64, borderRadius: avatar.s64 / 2 },
  live: { position: 'absolute', right: 0, bottom: 0, width: dot.s12 + 5, height: dot.s12 + 5, borderRadius: 9, borderWidth: 3, borderColor: brand.paper, backgroundColor: LIVE },
  liveDark: { borderColor: brand.ink },
  words: { flex: 1, minWidth: 0, gap: 2 },
  name: { ...voice.card, fontSize: 19, lineHeight: 23, color: brand.ink },
  light: { color: brand.paper },
  line: { fontSize: 14, lineHeight: 19, letterSpacing: -0.2, color: brand.secondary },
  quietDark: { color: brand.onInk },
  facts: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 1, paddingTop: 1 },
  fact: { fontSize: 14, lineHeight: 19, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  rating: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  deal: { alignItems: 'flex-end', gap: 7, maxWidth: 104 },
  dealBelow: { flexBasis: '100%', maxWidth: '100%', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  dealPrice: { textAlign: 'right' },
  does: { minHeight: 44, justifyContent: 'center', borderRadius: 22, paddingHorizontal: 18, backgroundColor: brand.soft },
  doesDark: { backgroundColor: brand.paper },
  doesText: { ...voice.button, color: brand.ink },
  end: { ...voice.button, fontSize: 15, color: brand.ink },
  wait: { backgroundColor: brand.soft },
  waitDark: { backgroundColor: '#26262B' },
  bar: { height: 16, borderRadius: 8 },
  pressed: { transform: [{ scale: 0.985 }], opacity: 0.88 },
});
