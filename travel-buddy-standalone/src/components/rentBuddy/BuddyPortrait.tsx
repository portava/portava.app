import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { brand } from '../../theme/brand.ts';
import { dollarsText } from '../../lib/currencyDigits.ts';
import type { BuddyProfile } from '../../services/rentABuddy.ts';
import { CachedImage } from '../CachedImage.tsx';
import { initialsFor } from '../ui/Avatar.tsx';

/** The dot of somebody who is free now. Green, so that it is seen on orange and on ink. */
export const LIVE = '#3DDC97';

/** Without a photograph a Buddy is a large letter. Three grounds, so that a wall of them does not look like one person. */
const GROUNDS = [
  { ground: brand.orange, letter: brand.ink, words: brand.ink },
  { ground: brand.ink, letter: brand.accent, words: brand.paper },
  { ground: brand.tint, letter: brand.strong, words: brand.ink },
] as const;

/** The same ground for the same person everywhere. */
export function groundOf(id: string) {
  let sum = 0;
  for (let i = 0; i < id.length; i += 1) sum = (sum * 31 + id.charCodeAt(i)) >>> 0;
  return GROUNDS[sum % GROUNDS.length]!;
}

export const nameOf = (buddy: Pick<BuddyProfile, 'displayName'>) => buddy.displayName ?? 'Local Buddy';
export const priceOf = (buddy: Pick<BuddyProfile, 'hourlyRateUsd'>) => (buddy.hourlyRateUsd != null ? `From ${dollarsText(buddy.hourlyRateUsd)}/hr` : 'Price on request');
export const ratingOf = (buddy: Pick<BuddyProfile, 'averageRating' | 'reviewCount'>) =>
  (buddy.averageRating ?? 0) > 0 ? { stars: buddy.averageRating!.toFixed(1), count: buddy.reviewCount } : null;

/** The facts of a Buddy in the words of a screen reader. */
export function spokenFacts(buddy: BuddyProfile, free?: boolean, place?: string | null, words?: string | null): string {
  const rating = ratingOf(buddy);
  return [
    nameOf(buddy), free && 'free now', buddy.verified && 'verified', place, words, priceOf(buddy),
    rating ? `rated ${rating.stars}${rating.count > 0 ? ` from ${rating.count} ${rating.count === 1 ? 'review' : 'reviews'}` : ''}` : 'no reviews yet',
  ].filter(Boolean).join(', ');
}

interface BuddyPortraitProps {
  buddy: Pick<BuddyProfile, 'id' | 'displayName' | 'coverPhotoUrl'>;
  /** The size of the letter that stands in for the photograph. */
  letter: number;
  /** Two letters in a small circle, one on a large tile. */
  initials?: boolean;
  /** Room for what stands under the letter. */
  below?: number;
  /** The letter begins where the words under it begin. */
  aside?: boolean;
}

/** Fills its parent, which gives it a size and a shape. What it shows is said beside it. */
export function BuddyPortrait({ buddy, letter, initials, below = 0, aside }: BuddyPortraitProps) {
  const [failed, setFailed] = useState<string | null>(null);
  const look = groundOf(buddy.id), uri = buddy.coverPhotoUrl;
  if (uri && failed !== uri) {
    return <CachedImage source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" fallbackLabel="" onError={() => setFailed(uri)} />;
  }
  return (
    <View style={[StyleSheet.absoluteFill, s.ground, { backgroundColor: look.ground, paddingBottom: below }, aside && s.aside]} aria-hidden importantForAccessibility="no-hide-descendants">
      <Text allowFontScaling={false} style={{ fontSize: letter, lineHeight: Math.ceil(letter * 1.08), fontWeight: '900', letterSpacing: -letter * 0.05, color: look.letter }}>
        {initials ? initialsFor(buddy.displayName) : initialsFor(buddy.displayName)[0]}
      </Text>
    </View>
  );
}

const s = StyleSheet.create({ ground: { alignItems: 'center', justifyContent: 'center' }, aside: { alignItems: 'flex-start', paddingLeft: 16 } });
