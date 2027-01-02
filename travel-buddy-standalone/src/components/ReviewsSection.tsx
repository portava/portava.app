/**
 * ReviewsSection — embeddable reviews panel for event/trip/booking/place detail screens.
 *
 * Event reviews use the legacy GET /api/events/:id/reviews endpoint (event_reviews table).
 * Trip reviews use GET /api/trips/:id/reviews (reviews table).
 * Place reviews use GET /api/places/:id/reviews (reviews table).
 *
 * Shows aggregate rating (stars + count) + recent reviews.
 * Shows "Write a Review" CTA if canReview=true and the user has not yet reviewed.
 * Shows "Edit your review" + "Remove" CTAs if the user already has a review on file.
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Flag, PenLine, Star } from 'lucide-react-native';
import { ReportSheet } from './ReportSheet.tsx';
import { router, useFocusEffect } from 'expo-router';
import { UserIdentityLink } from './interaction/UserIdentityLink.tsx';
import {
  getTripReviews,
  getEventReviews,
  getPlaceReviews,
  getMyReview,
  deleteReview,
  type Review,
  type ReviewsResponse,
  type EventReviewsResponse,
  type ReviewEntityType,
} from '../services/reviews.ts';
import { useSession } from '../context/SessionContext.tsx';
import { VerifiedBadge } from './trust/VerifiedBadge.tsx'; /* census-trust TV-2c */ import { ReviewPhotos } from './ReviewPhotos.tsx'; import { primaryIdentityText } from '../lib/displayIdentity.ts';
import { DANGER, Stars, choice, field, sheet } from './ui/formKit.tsx';
import { avatar, maxTextScale, radius, space } from '../theme/tokens.ts';
import { brand, corner, displayText, voice } from '../theme/brand.ts'; import { dayOnly } from '../lib/dateTime/dayTime.ts';

// ── Review card ───────────────────────────────────────────────────────────────

function ReviewCard({ review, currentUserId, onReport }: {
  review: Review;
  currentUserId?: string | null;
  onReport?: (reviewId: string, authorId: string | null) => void;
}) {
  const authorTappable = !review.anonymous && !!review.reviewer?.handle;

  return (
    <Pressable
      onLongPress={() => onReport?.(review.id, review.reviewer?.id ?? null)}
      delayLongPress={400}
      accessible={false} tabIndex={-1 /* the flag below is the named way to report */}
    >
      {/* What the person says comes first, then what they saw, then who they are. */}
      <View style={s.reviewCard}>
        {review.body ? (
          <Text style={s.reviewBody} numberOfLines={6}>{review.body}</Text>
        ) : null}
        <ReviewPhotos photos={review.photos} />
        {review.tags && review.tags.length > 0 && (
          <View style={s.tagRow}>
            {review.tags.slice(0, 4).map((tag) => (
              <View key={tag} style={s.tag}>
                <Text style={s.tagText}>{tag.replace(/_/g, ' ')}</Text>
              </View>
            ))}
          </View>
        )}
        <View style={s.reviewFoot}>
          <View style={s.reviewer}>
            {!review.anonymous && review.reviewer ? (
              <UserIdentityLink groupIdentityText
                userId={review.reviewer.id}
                handle={review.reviewer.handle}
                currentUserId={currentUserId}
                style={[s.reviewerRow, authorTappable && s.reviewerRowTappable]}
              >
                <Text style={s.reviewerName}>
                  {primaryIdentityText(review.reviewer)}
                </Text>
                <VerifiedBadge badge={review.reviewer.identityBadge} size={17} />
              </UserIdentityLink>
            ) : (
              <Text style={s.reviewerName}>Anonymous</Text>
            )}
            <Text style={s.reviewDate}>{dayOnly(review.createdAt)}</Text>
          </View>
          <View style={s.reviewEnd}>
            <Stars rating={review.rating} size={17} />
            {onReport && currentUserId ? (
              <Pressable accessibilityRole="button" accessibilityLabel={`Report the review by ${review.anonymous ? 'an anonymous person' : primaryIdentityText(review.reviewer)}`}
                onPress={() => onReport(review.id, review.reviewer?.id ?? null)} style={({ pressed }) => [s.report, pressed && choice.pressed]}>
                <Flag size={18} color={brand.secondary} strokeWidth={2.2} />
              </Pressable>
            ) : null}
          </View>
        </View>
      </View>
    </Pressable>
  );
}

// ── Props ─────────────────────────────────────────────────────────────────────

interface ReviewsSectionProps {
  entityType: ReviewEntityType;
  entityId: string;
  entityName?: string;
  canReview?: boolean;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function ReviewsSection({
  entityType,
  entityId,
  entityName,
  canReview = false,
}: ReviewsSectionProps) {
  const { isAuthed } = useSession();

  const [reviews, setReviews]         = useState<Review[]>([]);
  const [total, setTotal]             = useState(0);
  const [avgRating, setAvg]           = useState<number | null>(null);
  const [loading, setLoading]         = useState(true); const [loadError, setLoadError] = useState(false); const [reloadKey, setReloadKey] = useState(0); // TM-social TRUST-F13
  const [alreadyReviewed, setAlready] = useState(false);
  const [myReviewId, setMyReviewId]   = useState<string | null>(null);
  const [deleting, setDeleting]       = useState(false);
  const [reportTarget, setReportTarget] = useState<{ reviewId: string; authorId: string | null } | null>(null);
  const { userId: currentUserId } = useSession();

  // Refetch reviews and aggregate stats every time the screen comes into focus
  // so avgRating is fresh after the user writes or edits a review and returns.
  useFocusEffect(
    useCallback(() => {
      let active = true;
      const load = async () => {
        try { if (active) setLoadError(false);
          if (entityType === 'trip') {
            const resp: ReviewsResponse = await getTripReviews(entityId, 1, 5);
            if (active) {
              setReviews(resp.reviews);
              setTotal(resp.total);
              setAvg(resp.avgRating);
            }
          } else if (entityType === 'place') {
            const resp: ReviewsResponse = await getPlaceReviews(entityId, 1, 5);
            if (active) {
              setReviews(resp.reviews);
              setTotal(resp.total);
              setAvg(resp.avgRating);
            }
          } else if (entityType === 'event') {
            const resp: EventReviewsResponse = await getEventReviews(entityId, 1, 5);
            if (active) {
              setReviews(resp.reviews);
              setTotal(resp.reviews.length);
              setAvg(
                resp.reviews.length > 0
                  ? resp.reviews.reduce((sum, r) => sum + r.rating, 0) / resp.reviews.length
                  : null,
              );
            }
          }
        } catch {
          if (active) setLoadError(true); // DV-83: a failed read is an error state (below), never "No reviews yet"; the parent screen is still not blocked
        } finally {
          if (active) setLoading(false);
        }
      };
      load();
      return () => { active = false; };
    }, [entityType, entityId, reloadKey]),
  );

  // Separately check whether the current user has already submitted a review.
  // Only runs when the review CTA would otherwise be shown, and only for non-event
  // entities (event reviews don't use the my-review endpoint).
  useEffect(() => {
    if (!canReview || !isAuthed || entityType === 'event') return;
    let active = true;
    getMyReview(entityType, entityId)
      .then((result) => {
        if (!active) return;
        setAlready(result.exists);
        setMyReviewId(result.reviewId);
      })
      .catch(() => {
        // Fail open — don't prevent writing a review if the check fails
      });
    return () => { active = false; };
  }, [canReview, isAuthed, entityType, entityId]);

  const openComposer = () => {
    router.push({
      pathname: `/review/${entityType}/${entityId}` as any,
      params: { entityName: entityName ?? '' },
    });
  };

  if (loading) {
    return (
      <View style={s.container}>
        <Text accessibilityRole="header" style={s.sectionTitle}>Reviews</Text>
        <View accessible accessibilityRole="progressbar" accessibilityLabel="Loading reviews" style={s.waiting}>
          <View style={s.waitingScore} />
          <View style={s.waitingCard} />
        </View>
      </View>
    );
  }

  return (
    <View style={s.container}>
      <Text accessibilityRole="header" style={s.sectionTitle}>Reviews</Text>
      {avgRating !== null && (
        <View style={s.avgRow}>
          <Text style={s.avg} maxFontSizeMultiplier={maxTextScale.tight}>{avgRating.toFixed(1)}<Text style={s.avgCount}> ({total})</Text></Text>
          <Stars rating={avgRating} size={24} silent />
        </View>
      )}

      {/* Review CTA */}
      {canReview && (
        alreadyReviewed ? (
          <View style={s.ctaRow}>
            <Pressable accessibilityRole="button" style={({ pressed }) => [sheet.second, s.cta, pressed && choice.pressed]} onPress={openComposer}>
              <PenLine size={19} color={brand.ink} strokeWidth={2.3} />
              <Text style={sheet.secondText}>Edit your review</Text>
            </Pressable>
            {myReviewId && (
              <Pressable accessibilityRole="button" accessibilityLabel="Remove" accessibilityState={{ busy: deleting, disabled: deleting }}
                style={({ pressed }) => [sheet.second, s.cta, pressed && choice.pressed]}
                disabled={deleting}
                onPress={() => {
                  Alert.alert(
                    'Remove review',
                    'Are you sure you want to delete your review?',
                    [
                      { text: 'Cancel', style: 'cancel' },
                      {
                        text: 'Delete',
                        style: 'destructive',
                        onPress: async () => {
                          const idToDelete = myReviewId;
                          setDeleting(true);
                          try {
                            await deleteReview(idToDelete);
                            // Optimistic update: remove the review and recompute aggregate
                            // from remaining local rows (full refresh on next focus via useFocusEffect).
                            const remaining = reviews.filter((r) => r.id !== idToDelete);
                            setReviews(remaining);
                            setTotal((t) => Math.max(0, t - 1));
                            setAvg(
                              remaining.length > 0
                                ? Math.round(
                                    (remaining.reduce((s, r) => s + r.rating, 0) / remaining.length) * 10,
                                  ) / 10
                                : null,
                            );
                            setAlready(false);
                            setMyReviewId(null);
                          } catch {
                            Alert.alert('There was a problem', 'Could not delete your review. Please try again.');
                          } finally {
                            setDeleting(false);
                          }
                        },
                      },
                    ],
                  );
                }}
              >
                {deleting ? <ActivityIndicator size="small" color={DANGER} /> : <Text style={[sheet.secondText, s.removeText]}>Remove</Text>}
              </Pressable>
            )}
          </View>
        ) : (
          <Pressable accessibilityRole="button" style={({ pressed }) => [sheet.second, s.cta, s.write, pressed && choice.pressed]} onPress={openComposer}>
            <Star size={20} color={brand.orange} fill={brand.orange} strokeWidth={2} />
            <Text style={[sheet.secondText, s.writeText]}>Write a Review</Text>
          </Pressable>
        )
      )}

      {/* Review list */}
      {loadError ? (<ReviewsLoadError onRetry={() => { setLoading(true); setReloadKey((k) => k + 1); }} />) : reviews.length === 0 ? (
        <Text style={s.emptyText}>
          <Text style={s.emptyLead}>No reviews yet.</Text>{canReview && !alreadyReviewed ? ' Be the first to share your experience.' : ''}
        </Text>
      ) : (
        <View style={s.list}>{reviews.map((r) => (
          <ReviewCard
            key={r.id}
            review={r}
            currentUserId={currentUserId}
            onReport={
              // Only offer report for reviews by other users (not own reviews)
              r.reviewer?.id && r.reviewer.id !== currentUserId
                ? (reviewId, authorId) => setReportTarget({ reviewId, authorId })
                : undefined
            }
          />
        ))}</View>
      )}

      {!loadError && total > 5 && (
        <Text style={s.moreText}>+ {total - 5} more reviews</Text>
      )}

      {reportTarget && (
        <ReportSheet
          visible
          onClose={() => setReportTarget(null)}
          subjectType="review"
          subjectId={reportTarget.reviewId}
          subjectUserId={reportTarget.authorId ?? undefined}
        />
      )}
    </View>
  );
}

const s = StyleSheet.create({
  container: { paddingVertical: space.lg, gap: space.md },
  sectionTitle: { ...voice.section, color: brand.ink },
  avgRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: space.lg, rowGap: space.xs },
  avg: { ...displayText(72), color: brand.ink, fontVariant: ['tabular-nums'] },
  avgCount: { fontSize: 20, lineHeight: 24, fontWeight: '700', letterSpacing: -0.4, color: brand.secondary },

  ctaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  cta: { alignSelf: 'flex-start' },
  write: { backgroundColor: brand.ink },
  writeText: { color: brand.paper },
  removeText: { color: DANGER },

  list: { gap: space.md },
  reviewCard: { backgroundColor: brand.soft, borderRadius: corner.tile, paddingHorizontal: 18, paddingVertical: 18, gap: 14 },
  reviewBody: { fontSize: 18, lineHeight: 25, fontWeight: '600', letterSpacing: -0.35, color: brand.ink },
  reviewFoot: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: space.md, rowGap: space.sm },
  reviewer: { flexShrink: 1 },
  reviewEnd: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  /** 44 for the finger, and the flag ends where the words of the card do. */
  report: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginVertical: -8, marginRight: -13 },
  reviewerRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  // The name alone is a line; the finger gets the height of a button.
  reviewerRowTappable: { minHeight: avatar.s44, marginVertical: -11 },
  reviewerName: { flexShrink: 1, fontSize: 15, lineHeight: 20, fontWeight: '800', letterSpacing: -0.25, color: brand.ink },
  reviewDate: { fontSize: 13, lineHeight: 18, color: brand.secondary },

  tagRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  tag: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: brand.paper },
  tagText: { fontSize: 13, lineHeight: 17, fontWeight: '700', color: brand.ink, textTransform: 'capitalize' },

  waiting: { gap: space.md },
  waitingScore: { width: 150, height: 64, borderRadius: 18, backgroundColor: brand.soft },
  waitingCard: { height: 148, borderRadius: corner.tile, backgroundColor: brand.soft },

  emptyText: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.secondary },
  emptyLead: { fontWeight: '800', color: brand.ink },
  loadErrorRow: { alignItems: 'flex-start', gap: space.md },
  moreText: { ...field.hint, fontWeight: '600' },
});

// ── Load failure — TM-social TRUST-F13 (DV-83) ───────────────────────────────
// A reviews read that failed is not a place with no reviews: say so, and let
// the reader try again instead of inviting them to "be the first".
function ReviewsLoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <View style={s.loadErrorRow}>
      <Text style={s.emptyText}>Couldn't load reviews.</Text>
      <Pressable style={({ pressed }) => [sheet.second, pressed && choice.pressed]} onPress={onRetry} accessibilityRole="button" accessibilityLabel="Retry loading reviews" testID="reviews-retry" hitSlop={8}>
        <Text style={sheet.secondText}>Try again</Text>
      </Pressable>
    </View>
  );
}
