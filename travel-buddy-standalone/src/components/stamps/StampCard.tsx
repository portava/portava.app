/**
 * stamps/StampCard — grid card for a single PassportStampNew.
 * Wraps the existing StampArtwork component and adds text labels,
 * a lock badge for private/friends-only stamps visible to the owner,
 * and an earned date line.
 */
import React from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { Lock, EyeOff } from 'lucide-react-native';
import { PassportStampFace } from '../passport/PassportStampFace.tsx';
import type { PassportStampNew } from '../../services/passportStamps.ts';
import { icon } from '../../theme/tokens.ts';
import { brand, TILT_DEG } from '../../theme/brand.ts';
import { DANGER } from '../ui/formKit.tsx';
import { normalizeRarity, RARITY_LABEL } from '../../lib/stampRarity.ts';

const VISIBILITY_LABEL: Record<string, string> = {
  private:      'Private',
  circle_only:  'Friends',
  friends_only: 'Friends',
  trip_crew:    'Crew',
};

// Re-exported for existing importers — implementation lives in the pure
// mappers module so hooks can use it without pulling in component code.
export { toLegacyStamp as toLegacy } from '../../services/passportStampMappers.ts';
import { toLegacyStamp as toLegacy } from '../../services/passportStampMappers.ts';

interface Props {
  stamp: PassportStampNew;
  isOwner: boolean;
  onPress?: () => void;
}

export function StampCard({ stamp, isOwner, onPress }: Props) {
  const legacy = toLegacy(stamp);
  const rarity = normalizeRarity(stamp.definition?.rarity);
  const isNonPublic = stamp.visibility !== 'public' && !stamp.isRevoked;
  const isHidden = isOwner && !stamp.displayOnPassport && !stamp.isRevoked;
  const visLabel = VISIBILITY_LABEL[stamp.visibility];

  const inner = (
    <View style={[styles.card, isHidden && styles.cardHidden]}>
      <View style={styles.artworkWrap}>
        <PassportStampFace
          isOwner={isOwner}
          activeArtworkUrl={stamp.activeArtworkUrl ?? stamp.definition?.universalArtworkUrl}
          thumbnailUrl={stamp.thumbnailUrl}
          stamp={legacy}
          size={92}
        />
        {isOwner && isNonPublic && (
          <View style={styles.lockBadge}>
            <Lock size={13} color={brand.paper} strokeWidth={2.6} />
          </View>
        )}
        {isHidden && (
          <View style={styles.hiddenBadge}>
            <EyeOff size={13} color={brand.paper} strokeWidth={2.6} />
          </View>
        )}
      </View>

      <Text style={styles.name} numberOfLines={2}>{legacy.label}</Text>

      {(stamp.neighborhood || stamp.city || stamp.country) && (
        <Text style={styles.date} numberOfLines={2}>
          {[stamp.neighborhood, stamp.city, stamp.country].filter(Boolean).join(', ')}
        </Text>
      )}

      <Text style={styles.date}>
        {new Date(stamp.earnedAt).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })}
      </Text>
      {/* In words: the coloured dot that used to stand here said it to nobody who does not know the colours. */}
      {rarity !== 'common' ? <Text style={styles.rarity}>{RARITY_LABEL[rarity]}</Text> : null}

      {isOwner && isNonPublic && visLabel && (
        <Text style={styles.visText}>{visLabel}</Text>
      )}
      {isHidden && (
        <Text style={styles.visText}>Hidden</Text>
      )}
      {/* The artwork of a revoked stamp is a pale lock, which looks like one that was never earned. */}
      {isOwner && stamp.isRevoked ? <Text style={styles.revoked}>Revoked</Text> : null}
    </View>
  );

  return onPress ? (
    <Pressable accessibilityRole="button" onPress={onPress} hitSlop={4} style={({ pressed }) => [styles.pressable, pressed && styles.pressed]}>
      {inner}
    </Pressable>
  ) : inner;
}

const BADGE = icon.s26;
const badge = { position: 'absolute', width: BADGE, height: BADGE, borderRadius: BADGE / 2, backgroundColor: brand.ink, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: brand.paper } as const;

const styles = StyleSheet.create({
  pressable: { flex: 1 },
  pressed: { opacity: 0.86, transform: [{ scale: 0.975 }] },
  card: { flex: 1, alignItems: 'center', paddingVertical: 14, paddingHorizontal: 5, gap: 1 },
  artworkWrap: { marginBottom: 14, transform: [{ rotate: TILT_DEG }] },
  lockBadge: { ...badge, top: -9, right: -9 },
  hiddenBadge: { ...badge, bottom: -9, right: -9 },
  name: { fontSize: 15, lineHeight: 19, fontWeight: '800', letterSpacing: -0.35, color: brand.ink, textAlign: 'center' },
  date: { fontSize: 13, lineHeight: 17, letterSpacing: -0.1, color: brand.secondary, textAlign: 'center' },
  rarity: { fontSize: 13, lineHeight: 17, fontWeight: '700', letterSpacing: -0.1, color: brand.strong, textAlign: 'center' },
  visText: { fontSize: 13, lineHeight: 17, fontWeight: '700', letterSpacing: -0.1, color: brand.ink, textAlign: 'center' },
  revoked: { fontSize: 13, lineHeight: 17, fontWeight: '700', letterSpacing: -0.1, color: DANGER, textAlign: 'center' },
  cardHidden: { opacity: 0.75 },
});
