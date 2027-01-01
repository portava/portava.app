import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Bookmark, BookmarkCheck, Star } from 'lucide-react-native';
import { avatar, dot } from '../../theme/tokens.ts';
import { brand, corner, fitDisplay, voice } from '../../theme/brand.ts';
import { spokenValue } from '../../lib/spokenValue.ts';
import type { BuddyProfile } from '../../services/rentABuddy.ts';
import { CompassFeedbackMenu } from '../compass/CompassFeedbackMenu.tsx';
import { VerifiedBadge } from '../trust/VerifiedBadge.tsx'; // census-trust TV-2c
import { BuddyName } from './BuddyName.tsx';
import { BuddyPortrait, groundOf, LIVE, nameOf, priceOf, ratingOf, spokenFacts } from './BuddyPortrait.tsx';
import { useBuddyActions } from './useBuddyActions.ts';
import { webName } from '../../lib/spokenOnWeb.ts';

interface BuddyTileProps {
  buddy: BuddyProfile;
  /** Free at this moment, by the list of the server and never by a guess. */
  free: boolean;
  width: number;
  /** One Buddy across the whole column: the first of a group. */
  lead?: boolean;
  /** Where they are, on a wall with Buddies of several cities. */
  city?: string | null;
  fontScale: number;
  failure?: string | null;
  onDismiss: () => void;
  onAccepted: () => void;
  onRestore: (message: string, viewer: unknown) => void;
}

/** "Free now", wherever a Buddy is shown. */
export function FreeMark({ style }: { style?: object }) {
  return (
    <View style={[s.free, style]}>
      <View style={s.freeDot} />
      <Text style={s.freeText}>Free now</Text>
    </View>
  );
}

/** `tone` is the colour of everything on a photograph or a ground; without it the words lie on the page. */
function Rating({ buddy, tone, star = brand.orange }: { buddy: BuddyProfile; tone?: string; star?: string }) {
  const rating = ratingOf(buddy), color = tone && { color: tone };
  if (!rating) return <Text style={[s.quiet, color]}>No reviews yet</Text>;
  return (
    <View style={s.rating}>
      <Star size={14} color={star} fill={star} />
      <Text style={[s.stars, color]}>{rating.stars}</Text>
      {rating.count > 0 && <Text style={[s.quiet, color]}>({rating.count})</Text>}
    </View>
  );
}

/** A Buddy on the wall: the photograph is the way to their page, with Book, Save and the rest beside it. */
export function BuddyTile({ buddy, free, width, lead, city, fontScale, failure, onDismiss, onAccepted, onRestore }: BuddyTileProps) {
  const { viewer, saved, toggleSaved, mine, open, book } = useBuddyActions(buddy);
  const name = nameOf(buddy);
  // Without a photograph the first one is a letter on a colour, and needs no shade and less height.
  const pictured = !!buddy.coverPhotoUrl, ground = groundOf(buddy.id), tone = pictured ? brand.paper : ground.words;
  const usual = Math.round(lead ? (pictured ? Math.max(300, Math.min(430, width * 1.02)) : Math.max(300, Math.min(360, width * 0.86))) : width * 1.24);
  const size = lead ? fitDisplay([name], (width - 44) / fontScale, 58, 30) : fitDisplay([name], (width - 26) / fontScale, 19.5, 17);
  // The letter of the first one stands above its words, however many lines they take.
  const [words, setWords] = useState(142);
  const height = lead ? Math.max(usual, words + (pictured ? 68 : 96)) : usual, letterRoom = height - words - 34; // it grows with larger text, so that the name stays inside and below "Save"
  const nameStyle = { fontSize: size, lineHeight: Math.ceil(size * 1.06), fontWeight: '900' as const, letterSpacing: -0.038 * size };

  return (
    <View style={{ width }}>
      <Pressable accessibilityRole="button" accessibilityLabel="View Profile" accessibilityValue={spokenValue(spokenFacts(buddy, free, city, lead ? buddy.tagline : null))} {...webName('View Profile', spokenFacts(buddy, free, city, lead ? buddy.tagline : null))}
        onPress={open} style={({ pressed }) => pressed && s.pressed}>
        <View style={[s.photo, { height }]}>
          <BuddyPortrait buddy={buddy} letter={Math.round(lead ? Math.max(56, Math.min(height * 0.56, letterRoom / 1.08)) : height * 0.6)} below={lead ? words + 20 : free ? 26 : 0} aside={lead} />
          {lead && pictured && <LinearGradient colors={['rgba(20,20,22,0)', 'rgba(20,20,22,0.66)', 'rgba(20,20,22,0.92)']} locations={[0.36, 0.7, 1]} style={StyleSheet.absoluteFill} pointerEvents="none" />}
          <View style={[s.over, lead && s.overLead]}><View style={lead && s.overWords} onLayout={lead ? (e) => { if (e.nativeEvent.layout.height > 0) setWords(Math.round(e.nativeEvent.layout.height)); } : undefined}>
            <View style={s.marks}>
              {free && <FreeMark />}
              {lead && city ? <View style={s.place}><Text style={s.placeText} numberOfLines={1}>{city}</Text></View> : null}
            </View>
            {lead && <>
              <BuddyName name={name} verified={buddy.verified} mark={27} fill={tone === brand.ink ? brand.ink : brand.accent} check={tone === brand.ink ? brand.paper : brand.ink} style={[nameStyle, s.name, { color: tone }]} />
              {buddy.tagline ? <Text style={[s.tagline, { color: tone }]} numberOfLines={2}>{buddy.tagline}</Text> : null}
              <View style={s.factsLead}>
                <Text style={[s.price, { color: tone }]}>{priceOf(buddy)}</Text>
                <Rating buddy={buddy} tone={tone} star={!pictured && ground.ground === brand.orange ? brand.ink : brand.orange} />
              </View>
            </>}
          </View></View>
        </View>
        {!lead && (
          <View style={s.words}>
            <BuddyName name={name} verified={buddy.verified} mark={18} fill={brand.ink} check={brand.paper} style={[nameStyle, s.name]} />
            {city ? <Text style={s.city} numberOfLines={1}>{city}</Text> : null}
            <View style={s.facts}>
              <Text style={s.price}>{priceOf(buddy)}</Text>
              <Rating buddy={buddy} />
            </View>
          </View>
        )}
      </Pressable>

      <Pressable onPress={toggleSaved} hitSlop={4} accessibilityRole="button" accessibilityLabel={saved ? 'Unsave buddy' : 'Save buddy'} accessibilityValue={spokenValue(name)} {...webName(saved ? 'Unsave buddy' : 'Save buddy', name)}
        style={({ pressed }) => [s.save, pressed && s.pressed]}>
        {saved
          ? <BookmarkCheck size={19} strokeWidth={2.3} color={brand.ink} fill={brand.orange} />
          : <Bookmark size={19} strokeWidth={2.3} color={brand.ink} />}
      </Pressable>

      <View style={s.actions}>
        {mine ? <View style={s.grow} /> : (
          <Pressable onPress={book} accessibilityRole="button" accessibilityLabel="Book" accessibilityValue={spokenValue(name)} {...webName('Book', name)}
            style={({ pressed }) => [s.book, lead && s.bookLead, pressed && s.pressed]}>
            <Text style={[s.bookText, lead && s.light]}>Book</Text>
          </Pressable>
        )}
        <VerifiedBadge badge={buddy.identityBadge} size={13} />
        <CompassFeedbackMenu
          recommendationId={buddy.id} itemId={buddy.userId}
          itemType="buddy" category="rent_a_buddy" sectionName="rent_a_buddy"
          onDismiss={onDismiss} onAccepted={onAccepted} onRestore={message => onRestore(message, viewer)}
        />
      </View>
      {failure ? <Text style={s.failure}>{failure}</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  photo: { borderRadius: corner.tile, overflow: 'hidden', backgroundColor: brand.ink },
  over: { ...StyleSheet.absoluteFillObject, justifyContent: 'flex-end', padding: 9 },
  overLead: { padding: 20 },
  overWords: { gap: 7 },
  marks: { flexDirection: 'row', flexWrap: 'wrap', gap: 5 },
  free: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 6, borderRadius: 14, paddingLeft: 9, paddingRight: 11, paddingVertical: 4, borderWidth: 1, borderColor: 'rgba(255,255,255,0.26)', backgroundColor: brand.ink },
  freeDot: { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2, backgroundColor: LIVE },
  freeText: { fontSize: 13, lineHeight: 17, fontWeight: '700', letterSpacing: -0.25, color: brand.paper },
  place: { borderRadius: 14, paddingHorizontal: 11, paddingVertical: 5, backgroundColor: brand.paper, maxWidth: '100%' },
  placeText: { fontSize: 13, lineHeight: 17, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  city: { fontSize: 14, lineHeight: 19, letterSpacing: -0.2, color: brand.secondary },
  light: { color: brand.paper },
  name: { color: brand.ink },
  tagline: { fontSize: 16, lineHeight: 21, fontWeight: '500', letterSpacing: -0.3, color: brand.paper },
  words: { paddingTop: 10, paddingHorizontal: 3, gap: 4 },
  facts: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, rowGap: 1 },
  factsLead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14, rowGap: 2, paddingTop: 2 },
  price: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  rating: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  stars: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  quiet: { fontSize: 14, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary },
  save: {
    position: 'absolute', top: 8, right: 8, width: avatar.s40, height: avatar.s40, borderRadius: avatar.s40 / 2,
    alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper,
  },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 9, paddingRight: 9 },
  grow: { flex: 1 },
  book: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14, paddingVertical: 10, borderRadius: 22, backgroundColor: brand.soft },
  bookLead: { minHeight: 50, borderRadius: 25, backgroundColor: brand.ink },
  bookText: { ...voice.button, color: brand.ink },
  failure: { fontSize: 14, lineHeight: 19, letterSpacing: -0.2, color: brand.ink, paddingTop: 6 },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.92 },
});
