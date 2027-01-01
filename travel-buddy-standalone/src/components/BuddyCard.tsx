import React, { useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { notDone } from '../lib/notDone.ts';
import { router } from 'expo-router';
import { Star, BadgeCheck, Globe, Zap, Clock, Bookmark, BookmarkCheck, MapPin, Sparkles } from 'lucide-react-native';
import { avatar, color, type as t } from '../theme/tokens.ts';
import { brand, corner, fitDisplay, voice } from '../theme/brand.ts';
import { VerifiedStamp } from './ui/VerifiedStamp.tsx';
import { VerifiedBadge } from './trust/VerifiedBadge.tsx'; // census-trust TV-2c
import { UserIdentityLink } from './interaction/UserIdentityLink.tsx';
import { buddyServiceName } from '../lib/buddyServices.ts';
import type { BuddyProfile } from '../services/rentABuddy.ts';
import { saveBuddy, unsaveBuddy } from '../services/rentABuddy.ts'; import { onDiscoveryScopeChange } from '../services/discoveryViewerScope.ts'; import { currentAccountKey } from '../services/observedOwnerSnapshot.ts';
import { CompassFeedbackMenu } from './compass/CompassFeedbackMenu.tsx';
import { CompassWhySheet } from './compass/CompassWhySheet.tsx';
import { CachedImage } from './CachedImage.tsx';
import { widthOf } from './rentBuddy/widthOf.ts';
import { dollarsText } from '../lib/currencyDigits.ts';

/** "650 m away" / "2.3 km away" / "12 km away" */
export function formatDistanceAway(km: number): string {
  if (km < 1) return `${Math.max(50, Math.round(km * 1000 / 50) * 50)} m away`;
  if (km < 10) return `${km.toFixed(1)} km away`;
  return `${Math.round(km)} km away`;
}

function deriveLevel(reviewCount: number, verified: boolean): string {
  if (!verified || reviewCount < 5) return 'New Buddy';
  if (reviewCount < 25) return 'Rising';
  if (reviewCount < 60) return 'Pro';
  return 'Elite';
}

interface BuddyCardProps {
  buddy: BuddyProfile;
  compatibilityScore?: number;
  whyMatched?: string;
  compact?: boolean;
  availableNow?: boolean; width?: number;
  /** If passed, used as the primary booking CTA handler; if omitted, navigates directly to checkout with buddyId. */
  onBook?: () => void;
  onPress?: () => void;
  onDismiss?: () => void;
  /** Initial saved state — passed from parent when known (e.g. saved list). */
  savedInitial?: boolean;
  /** Signed Compass recommendation token — enables "Why am I seeing this?" when set. */
  recommendationId?: string;
}

export function BuddyCard({
  buddy, compatibilityScore, whyMatched, compact, availableNow, width, onBook, onPress, onDismiss,
  savedInitial = false, recommendationId,
}: BuddyCardProps) {
  const [dismissed, setDismissed] = useState(false); const viewer = useSyncExternalStore(onDiscoveryScopeChange, currentAccountKey); const [failure, setFailure] = useState<{ message: string; viewer: unknown } | null>(null);
  const [whyOpen, setWhyOpen] = useState(false); const whyOpener = useRef<RefObject<View | null> | null>(null);
  const [saved, setSaved] = useState(savedInitial);
  const [savingInProgress, setSavingInProgress] = useState(false);
  const [coverImgFailed, setCoverImgFailed] = useState(false);
  const [cardWidth, setCardWidth] = useState(0);

  if (dismissed) return null;

  const rating = buddy.averageRating ?? 0;
  const level = buddy.buddyLevel ? buddy.buddyLevel : deriveLevel(buddy.reviewCount, buddy.verified);

  const name = buddy.displayName ?? 'Local Buddy';
  // As large as one line of the tag allows. A long name gets two lines instead of small letters.
  const nameRoom = cardWidth > 0 ? cardWidth * 0.9 - 71 : compact ? 150 : 236;
  const nameSize = compact ? fitDisplay([name], nameRoom, 27, 21) : fitDisplay([name], nameRoom, 36, nameRoom < 215 ? 22 : 25);

  const handleSave = async () => {
    if (savingInProgress) return;
    setSavingInProgress(true);
    const next = !saved;
    setSaved(next);
    const res = next ? await saveBuddy(buddy.id) : await unsaveBuddy(buddy.id);
    if (!res.ok) { setSaved(!next); notDone(next ? 'save this buddy' : 'remove this buddy', res.error); }
    setSavingInProgress(false);
  };

  const handleViewProfile = () => {
    router.push(`/(rent-a-buddy)/buddy/${buddy.id}` as any);
  };

  const handleBook = () => {
    if (onBook) {
      onBook();
    } else {
      router.push({ pathname: '/(rent-a-buddy)/checkout' as any, params: { buddyId: buddy.id } });
    }
  };

  return (
    <Pressable accessible={false /* its controls are separate stops */}
      style={({ pressed }) => [styles.card, width != null && { width }, pressed && styles.pressed]}
      onPress={onPress ?? handleViewProfile}
    >
      {/* The person first: their photograph, or their initial as large as one. */}
      <View onLayout={widthOf(setCardWidth)}>
        <View style={[styles.imageWrap, compact && styles.imageCompact]}>
          {buddy.coverPhotoUrl && !coverImgFailed ? (
            <CachedImage source={{ uri: buddy.coverPhotoUrl }} style={styles.image} resizeMode="cover" onError={() => setCoverImgFailed(true)} />
          ) : (
            <View style={styles.imageFallback} aria-hidden importantForAccessibility="no-hide-descendants">
              <Text style={[styles.imageFallbackText, compact && styles.imageFallbackCompact]} allowFontScaling={false}>{buddy.displayName?.[0]?.toUpperCase() ?? '?'}</Text>
            </View>
          )}
          <View style={styles.chips}>
            <View style={[styles.chip, availableNow && styles.chipLive]}>
              {availableNow
                ? <Zap size={13} color={brand.ink} fill={brand.ink} />
                : <Clock size={13} strokeWidth={2.4} color={brand.ink} />
              }
              <Text style={styles.chipText}>
                {availableNow ? 'Available Now' : 'Bookable'}
              </Text>
            </View>
            {compatibilityScore != null && (
              <View style={[styles.chip, styles.chipInk]}>
                <Text style={[styles.chipText, styles.chipInkText]}>{compatibilityScore}% match</Text>
              </View>
            )}
          </View>
        </View>
        {/* A name tag cut out of the photograph, so that the name and its badges always lie on paper. */}
        <View style={styles.nameTag}>
          <UserIdentityLink groupIdentityText
            userId={buddy.userId}
            handle={null}
            onProfilePress={onPress ?? handleViewProfile}
            style={styles.identityRow}
          >
            <Text style={[styles.name, { fontSize: nameSize, lineHeight: Math.ceil(nameSize * 1.14), letterSpacing: -0.037 * nameSize }]} numberOfLines={2}>{name}</Text>
            {buddy.verified ? <VerifiedStamp size="md" /> : null}
            <VerifiedBadge badge={buddy.identityBadge} size={13} />
          </UserIdentityLink>
        </View>
      </View>

      {/* Body */}
      <View style={styles.body}>
        <View style={styles.placeRow}>
          <Text style={styles.city} numberOfLines={2}>
            {buddy.city}{buddy.country ? `, ${buddy.country}` : ''}
          </Text>
          {/* Compass feedback menu */}
          <CompassFeedbackMenu
            recommendationId={buddy.id} itemId={buddy.userId}
            itemType="buddy"
            category="rent_a_buddy" sectionName="rent_a_buddy"
            onWhyPress={recommendationId ? (opener) => { whyOpener.current = opener; setWhyOpen(true); } : undefined}
            onDismiss={() => { setFailure(null); setDismissed(true); onDismiss?.(); }} onAccepted={() => setFailure(null)} onRestore={message => { setFailure({ message, viewer }); setDismissed(false); }}
          />
        </View>
        {failure?.viewer === viewer && failure ? <Text style={styles.failure}>{failure.message}</Text> : null}

        <View style={styles.priceRow}>
          <Text style={[styles.price, compact && styles.priceCompact]}>
            {buddy.hourlyRateUsd != null ? `From ${dollarsText(buddy.hourlyRateUsd)}/hr` : 'Price on request'}
          </Text>
          <View style={styles.ratingRow}>
            {rating > 0 ? (
              <>
                <Star size={15} color={brand.orange} fill={brand.orange} />
                <Text style={styles.rating}>{rating.toFixed(1)}</Text>
                {buddy.reviewCount > 0 && <Text style={styles.ratingCount}>({buddy.reviewCount})</Text>}
              </>
            ) : <Text style={styles.ratingCount}>No reviews yet</Text>}
          </View>
        </View>

        {buddy.languages.length > 0 && (
          <View style={styles.factRow}>
            <Globe size={16} strokeWidth={2.1} color={brand.ink} />
            <Text style={styles.lang} numberOfLines={2}>{buddy.languages.slice(0, 3).join(', ')}</Text>
          </View>
        )}

        <View style={styles.metaRow}>
          {buddy.verified && (
            <View style={styles.factRow}>
              <BadgeCheck size={17} strokeWidth={2.2} color={color.success} />
              <Text style={[styles.fact, styles.factStrong]}>Verified</Text>
            </View>
          )}
          <Text style={styles.fact}>{level}</Text>
          {buddy.distanceKm != null && (
            <View style={styles.factRow}>
              <MapPin size={16} strokeWidth={2.1} color={brand.ink} />
              <Text style={styles.fact}>{formatDistanceAway(buddy.distanceKm)}</Text>
            </View>
          )}
          {buddy.responseTimeH != null && (
            <View style={styles.factRow}>
              <Clock size={16} strokeWidth={2.1} color={brand.ink} />
              <Text style={styles.fact}>~{buddy.responseTimeH}h reply</Text>
            </View>
          )}
        </View>

        {!compact && buddy.categories.length > 0 && (
          <View style={styles.tags}>
            {buddy.categories.slice(0, 3).map(cat => (
              <View key={cat} style={styles.tag}><Text style={styles.tagText}>{buddyServiceName(cat)}</Text></View>
            ))}
          </View>
        )}

        {whyMatched && (
          <View style={styles.why}>
            <Sparkles size={16} strokeWidth={2.1} color={brand.ink} />
            <Text style={styles.whyMatched} numberOfLines={2}>{whyMatched}</Text>
          </View>
        )}

        {/* ── Consistent CTA row: View Profile · Request Booking ── */}
        <View style={styles.ctaRow}>
          {/* View Profile */}
          <Pressable
            style={({ pressed }) => [styles.profileBtn, pressed && styles.pressed]}
            onPress={handleViewProfile} accessibilityRole="button"
          >
            <Text style={styles.btnText}>View Profile</Text>
          </Pressable>

          {/* Request Booking. Nobody can book themselves. */}
          {viewer === `u:${buddy.userId}` ? null : <Pressable
            style={({ pressed }) => [styles.bookBtn, pressed && styles.pressed]}
            onPress={handleBook} accessibilityRole="button"
          >
            <Text style={styles.btnText}>Book</Text>
          </Pressable>}
        </View>
      </View>

      {/* Save / Favorite: over the corner of the photograph, and spoken after the name it belongs to. */}
      <Pressable
        style={({ pressed }) => [styles.saveBtn, pressed && styles.pressed]}
        onPress={handleSave}
        hitSlop={8}
        accessibilityRole="button" accessibilityLabel={saved ? 'Unsave buddy' : 'Save buddy'}
      >
        {saved
          ? <BookmarkCheck size={21} strokeWidth={2.2} color={brand.ink} fill={brand.orange} />
          : <Bookmark size={21} strokeWidth={2.2} color={brand.ink} />
        }
      </Pressable>

      <CompassWhySheet
        visible={whyOpen}
        recommendationId={recommendationId ?? null}
        onClose={() => setWhyOpen(false)} returnFocusRef={whyOpener.current}
      />
    </Pressable>
  );
}

/** The shape of the card while its person is on the way. */
export function BuddyCardSkeleton({ width, compact }: { width?: number; compact?: boolean } = {}) {
  return (
    <View style={[styles.card, width != null && { width }]}>
      <View style={[styles.imageWrap, compact && styles.imageCompact, styles.waiting]}>
        <View style={[styles.nameTag, styles.nameWaiting]}><View style={[styles.line, { height: 24, width: '100%' }]} /></View>
      </View>
      <View style={styles.body}>
        <View style={[styles.line, { width: '42%' }]} />
        <View style={[styles.line, { width: '68%', height: 20 }]} />
        <View style={[styles.line, { width: '54%' }]} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { marginBottom: 30 },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.92 },
  // The name tag fills the lower left corner. It lies beside the photograph and a hair over its edges, not inside it:
  // a clipped tag lets a thin line of the photograph through.
  imageWrap: { height: 330, borderRadius: corner.card, borderBottomLeftRadius: 0, overflow: 'hidden', backgroundColor: brand.ink },
  imageCompact: { height: 252 },
  image: { width: '100%', height: '100%' },
  imageFallback: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  imageFallbackText: { fontSize: 236, lineHeight: 250, fontWeight: '900', letterSpacing: -12, color: brand.accent, marginTop: -6 },
  imageFallbackCompact: { fontSize: 164, lineHeight: 176, letterSpacing: -8 },
  // The top right corner is the bookmark's.
  chips: { position: 'absolute', top: 14, left: 14, right: 68, flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: 16, paddingHorizontal: 11, paddingVertical: 7, backgroundColor: brand.paper },
  chipLive: { backgroundColor: brand.orange },
  chipInk: { backgroundColor: brand.ink },
  chipText: { fontSize: 13, lineHeight: 17, fontWeight: '700', letterSpacing: -0.2, color: brand.ink, flexShrink: 1 },
  chipInkText: { color: brand.paper },
  nameTag: {
    position: 'absolute', left: -1, bottom: -1, maxWidth: '90%', backgroundColor: brand.paper,
    borderTopRightRadius: corner.ticket, paddingTop: 11, paddingRight: 18, paddingLeft: 5,
  },
  identityRow: { minHeight: 34, flexDirection: 'row', alignItems: 'center', gap: 5 },
  name: { fontWeight: '900', color: brand.ink, flexShrink: 1 },

  body: { paddingHorizontal: 4, gap: 9 },
  placeRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  city: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary, flex: 1 },
  priceRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 12, rowGap: 4 },
  price: { ...voice.card, fontSize: 22, lineHeight: 27, color: brand.ink },
  priceCompact: { fontSize: 18, lineHeight: 23 },
  ratingRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  rating: { fontSize: 16, lineHeight: 20, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  ratingCount: { fontSize: 14, lineHeight: 19, letterSpacing: -0.15, color: brand.secondary },
  metaRow: { flexDirection: 'row', alignItems: 'center', columnGap: 16, rowGap: 6, flexWrap: 'wrap' },
  factRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  lang: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.25, color: brand.ink, flexShrink: 1 },
  fact: { fontSize: 14, lineHeight: 19, letterSpacing: -0.15, color: brand.secondary, flexShrink: 1 },
  factStrong: { fontWeight: '700', color: brand.ink },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  tag: { borderRadius: 17, paddingHorizontal: 13, paddingVertical: 8, backgroundColor: brand.soft },
  tagText: { fontSize: 13, lineHeight: 17, fontWeight: '600', letterSpacing: -0.2, color: brand.ink },
  why: { flexDirection: 'row', gap: 8, padding: 14, borderRadius: 18, backgroundColor: brand.tint },
  whyMatched: { fontSize: 14, lineHeight: 19, letterSpacing: -0.15, color: brand.ink, flex: 1 },

  ctaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 5 },
  saveBtn: {
    position: 'absolute', top: 12, right: 12, width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2,
    alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper,
  },
  profileBtn: {
    flexGrow: 1, flexBasis: 112, minHeight: 50, borderRadius: 25, paddingHorizontal: 14, paddingVertical: 12,
    alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft,
  },
  bookBtn: {
    flexGrow: 1, flexBasis: 100, minHeight: 50, borderRadius: 25, paddingHorizontal: 14, paddingVertical: 12,
    alignItems: 'center', justifyContent: 'center', backgroundColor: brand.orange,
  },
  btnText: { ...voice.button, color: brand.ink, textAlign: 'center' },

  failure: { ...t.small, color: color.ink },

  waiting: { backgroundColor: brand.soft },
  nameWaiting: { width: '58%', paddingBottom: 9 },
  line: { height: 14, borderRadius: 7, backgroundColor: brand.line },
});
