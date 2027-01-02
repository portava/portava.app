/**
 * HostReviewsSummary — the host reviews on a person's profile (About tab):
 * GET /api/users/:id/reviews, the trips and events they hosted.
 * Moved out of app/u/[username].tsx (TM-social, TRUST-F13) so it can be tested.
 *
 * A host with no reviews renders nothing, as before. A read that FAILED used
 * to render the same nothing, so an outage read as "never reviewed"; it now
 * says it could not load, with a retry (DV-83).
 */
import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Star } from 'lucide-react-native';
import { getUserReviews, type Review } from '../../services/reviews.ts'; import { ReviewPhotos } from '../ReviewPhotos.tsx';
import { brand, voice } from '../../theme/brand.ts';
import { RoundAction } from './PersonRow.tsx';

/** Five stars, as many of them filled as the rating rounds to. */
function StarLine({ rating, size = 16 }: { rating: number; size?: number }) {
  const full = Math.round(rating);
  return (
    <View style={s.stars} accessible accessibilityRole="image" accessibilityLabel={`${full} out of 5 stars`}>
      {[1, 2, 3, 4, 5].map((at) => (
        <Star key={at} size={size} strokeWidth={2} color={at <= full ? brand.orange : '#C9C9CF'} fill={at <= full ? brand.orange : 'none'} />
      ))}
    </View>
  );
}

export function HostReviewsSummary({ userId }: { userId: string }) {
  const [data, setData]     = useState<{ avgRating: number | null; reviewCount: number; reviews: Review[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setFailed(false);
    getUserReviews(userId, 3)
      .then((d) => { if (active) setData(d as any); })
      .catch(() => { if (active) setFailed(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [userId, reloadKey]);

  if (!loading && failed) {
    return (
      <View style={s.failed}>
        <Text style={s.failedWords}>Couldn't load host reviews.</Text>
        <RoundAction label="Try again" onPress={() => setReloadKey((k) => k + 1)} testID="host-reviews-retry" />
      </View>
    );
  }

  if (loading || !data || data.reviewCount === 0) return null;

  return (
    <View style={s.section}>
      <Text style={s.heading} accessibilityRole="header">Host Reviews</Text>
      {data.avgRating !== null && (
        <View style={s.average}>
          <Text style={s.figure}>
            {data.avgRating.toFixed(1)} ({data.reviewCount})
          </Text>
          <StarLine rating={data.avgRating} size={22} />
        </View>
      )}
      {data.reviews.slice(0, 3).map((r) => (
        <View key={r.id} style={s.review}>
          {r.body ? (
            <Text style={s.body} numberOfLines={5}>
              {r.body}
            </Text>
          ) : null}<ReviewPhotos photos={r.photos} />
          <View style={s.by}>
            <StarLine rating={r.rating} />
            {r.reviewer && (
              <Text style={s.quiet}>@{r.reviewer.handle ?? r.reviewer.displayName ?? 'traveler'}</Text>
            )}
          </View>
        </View>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  section: { marginTop: 34, gap: 4 },
  heading: { ...voice.section, color: brand.ink },
  average: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14, rowGap: 4, marginBottom: 6 },
  figure: { ...voice.code, color: brand.ink, fontVariant: ['tabular-nums'] },
  stars: { flexDirection: 'row', gap: 3 },
  review: { paddingVertical: 14, gap: 10 },
  body: { fontSize: 18, lineHeight: 25, letterSpacing: -0.35, fontWeight: '500', color: brand.ink },
  by: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, rowGap: 4 },
  quiet: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary },
  failed: { marginTop: 30, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 14 },
  failedWords: { ...voice.card, fontSize: 18, lineHeight: 23, color: brand.ink, flexShrink: 1 },
});
