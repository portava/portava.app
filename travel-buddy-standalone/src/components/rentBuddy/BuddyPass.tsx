import React, { useEffect, useRef } from 'react';
import { Animated, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { BadgeCheck, Bookmark, BookmarkCheck, Languages, MapPin, Star, X } from 'lucide-react-native';
import { brand, corner, fitDisplay, voice } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { spokenValue } from '../../lib/spokenValue.ts';
import { moveAccessibilityFocusTo } from '../../platform/input-assistance/components/a11yFocus.ts';
import type { BuddyProfile } from '../../services/rentABuddy.ts';
import { CompassFeedbackMenu } from '../compass/CompassFeedbackMenu.tsx';
import { VerifiedBadge } from '../trust/VerifiedBadge.tsx'; // census-trust TV-2c
import { TicketTear } from '../ui/Ticket.tsx';
import { BuddyPortrait, nameOf, priceOf, ratingOf } from './BuddyPortrait.tsx';
import { FreeMark } from './BuddyTile.tsx';
import { useBuddyActions } from './useBuddyActions.ts';
import { webName } from '../../lib/spokenOnWeb.ts';

interface BuddyPassProps {
  buddy: BuddyProfile;
  free: boolean;
  /** Where their meeting area is, in words. Null when nothing is known about it. */
  where: string | null;
  reduced: boolean;
  onClose: () => void;
  /** They were hidden: the card has nobody to show. */
  onDismiss: () => void;
  onRestore: (message: string) => void;
  failure?: string | null;
  bottom: number;
}

/** The person behind a face on the radar, raised over it as a ticket: who they are, and what can be done. */
export function BuddyPass({ buddy, free, where, reduced, onClose, onDismiss, onRestore, failure, bottom }: BuddyPassProps) {
  const { saved, toggleSaved, mine, open, book } = useBuddyActions(buddy);
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const rise = useRef(new Animated.Value(0)).current;
  const title = useRef<View>(null);
  useEffect(() => {
    if (reduced) rise.setValue(1);
    else Animated.spring(rise, { toValue: 1, damping: 19, stiffness: 210, mass: 0.9, useNativeDriver: Platform.OS !== 'web', isInteraction: false }).start();
    // The card stands apart from the list it was opened from, so a screen reader is taken to it.
    const timer = setTimeout(() => moveAccessibilityFocusTo(title.current), 350);
    return () => clearTimeout(timer);
  }, [reduced, rise]);
  const name = nameOf(buddy), rating = ratingOf(buddy), about = buddy.tagline ?? buddy.bio;
  const wide = Math.min(windowWidth, 560) - 24, narrow = wide / fontScale < 300;
  const size = fitDisplay([name], (wide - (narrow ? 32 : 148) - 44) / fontScale, 31, 21);

  return (
    <View pointerEvents="box-none" style={[s.place, { bottom }]}>
      <Animated.View style={[s.pass, { opacity: rise, transform: [{ translateY: rise.interpolate({ inputRange: [0, 1], outputRange: [90, 0] }) }] }]}>
        <View style={s.top}>
          {!narrow && <View style={s.photo}><BuddyPortrait buddy={buddy} letter={92} /></View>}
          <View style={s.words}>
            <View ref={title} accessible accessibilityRole="header" accessibilityLabel={[name, free && 'free now', buddy.verified && 'verified'].filter(Boolean).join(', ')} style={s.nameRow}>
              <Text style={[s.name, { fontSize: size, lineHeight: Math.ceil(size * 1.06), letterSpacing: -0.04 * size }]} numberOfLines={2}>{name}</Text>
            </View>
            {about ? <Text style={s.about} numberOfLines={3}>{about}</Text> : null}
            <View style={s.facts}>
              <Text style={s.fact}>{priceOf(buddy)}</Text>
              {rating ? (
                <View accessible accessibilityLabel={`Rated ${rating.stars}${rating.count > 0 ? ` from ${rating.count} ${rating.count === 1 ? 'review' : 'reviews'}` : ''}`} style={s.rating}>
                  <Star size={15} color={brand.orange} fill={brand.orange} />
                  <Text style={s.fact}>{rating.stars}</Text>
                  {rating.count > 0 && <Text style={s.quiet}>({rating.count})</Text>}
                </View>
              ) : <Text style={s.quiet}>No reviews yet</Text>}
            </View>
            <View style={s.marks}>
              {free && <FreeMark />}
              {buddy.verified && <BadgeCheck size={23} strokeWidth={2.2} color={brand.paper} fill={brand.ink} />}
              <VerifiedBadge badge={buddy.identityBadge} size={14} />
            </View>
          </View>
        </View>
        <View style={s.more}>
          {buddy.languages.length > 0 && (
            <View style={s.line}><Languages size={17} strokeWidth={2.2} color={brand.ink} /><Text style={s.lineText} numberOfLines={2}>{buddy.languages.slice(0, 4).join(', ')}</Text></View>
          )}
          {where ? <View style={s.line}><MapPin size={17} strokeWidth={2.2} color={brand.ink} /><Text style={s.lineText}>{where}</Text></View> : null}
          {failure ? <Text accessibilityRole="alert" style={s.lineText}>{failure}</Text> : null}
        </View>
        <TicketTear ground={brand.ink} line="#B9B9C0" />
        <View style={s.stub}>
          {!mine && (
            <Pressable accessibilityRole="button" accessibilityLabel="Book" accessibilityValue={spokenValue(name)} {...webName('Book', name)} onPress={book} style={({ pressed }) => [s.book, pressed && s.pressed]}>
              <Text style={s.buttonText}>Book</Text>
            </Pressable>
          )}
          <Pressable accessibilityRole="button" accessibilityLabel="View Profile" accessibilityValue={spokenValue(name)} {...webName('View Profile', name)} onPress={open} style={({ pressed }) => [s.book, s.profile, pressed && s.pressed]}>
            <Text style={s.buttonText}>View Profile</Text>
          </Pressable>
          <Pressable onPress={toggleSaved} accessibilityRole="button" accessibilityLabel={saved ? 'Unsave buddy' : 'Save buddy'} accessibilityValue={spokenValue(name)} {...webName(saved ? 'Unsave buddy' : 'Save buddy', name)} style={({ pressed }) => [s.round, pressed && s.pressed]}>
            {saved ? <BookmarkCheck size={21} strokeWidth={2.2} color={brand.ink} fill={brand.orange} /> : <Bookmark size={21} strokeWidth={2.2} color={brand.ink} />}
          </Pressable>
          <CompassFeedbackMenu recommendationId={buddy.id} itemId={buddy.userId} itemType="buddy" category="rent_a_buddy" sectionName="rent_a_buddy" onDismiss={onDismiss} onRestore={onRestore} />
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="Close" accessibilityValue={spokenValue(name)} {...webName('Close', name)} onPress={onClose} hitSlop={4} style={({ pressed }) => [s.close, pressed && s.pressed]}>
          <X size={20} strokeWidth={2.4} color={brand.ink} />
        </Pressable>
      </Animated.View>
    </View>
  );
}

const s = StyleSheet.create({
  place: { position: 'absolute', left: 0, right: 0, alignItems: 'center', paddingHorizontal: 12 },
  pass: { width: '100%', maxWidth: 560, borderRadius: corner.ticket + 4, overflow: 'hidden', backgroundColor: brand.paper },
  top: { flexDirection: 'row', gap: 14, padding: 14, paddingBottom: 8 },
  photo: { width: 104, minHeight: 128, borderRadius: 18, overflow: 'hidden', backgroundColor: brand.soft },
  words: { flex: 1, minWidth: 0, gap: 5, paddingTop: 2 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingRight: 38 },
  name: { fontWeight: '900', color: brand.ink, flexShrink: 1 },
  about: { fontSize: 15, lineHeight: 20, letterSpacing: -0.25, color: brand.ink },
  facts: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 2 },
  fact: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  quiet: { fontSize: 14, lineHeight: 19, letterSpacing: -0.2, color: brand.secondary },
  rating: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  marks: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 2 },
  more: { paddingHorizontal: 16, gap: 5, paddingBottom: 2 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  lineText: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.25, color: brand.ink, flexShrink: 1 },
  stub: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingBottom: 14, paddingTop: 2 },
  book: { flexGrow: 1, flexBasis: 92, minHeight: 52, alignItems: 'center', justifyContent: 'center', borderRadius: 26, paddingHorizontal: 14, paddingVertical: 12, backgroundColor: brand.orange },
  profile: { flexBasis: 112, backgroundColor: brand.soft },
  buttonText: { ...voice.button, color: brand.ink, textAlign: 'center' },
  round: { width: avatar.s52, height: avatar.s52, borderRadius: avatar.s52 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  close: { position: 'absolute', top: 10, right: 10, width: avatar.s40, height: avatar.s40, borderRadius: avatar.s40 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.9 },
});
