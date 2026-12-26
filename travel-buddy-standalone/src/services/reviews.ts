import { supabase } from '../lib/supabase.ts'; import { storedAnswer } from './storedAnswer.ts';
import { freshToken as freshApiToken } from './apiToken.ts'; import { tr } from '../i18n/index.ts';

export type ReviewEntityType = 'event' | 'trip' | 'rent_buddy_booking' | 'place';

export interface ReviewTag {
  label: string;
  value: string;
}

export const REVIEW_TAGS: ReviewTag[] = [
  { value: 'safe',         label: tr('posts.safe') },
  { value: 'friendly',     label: tr('posts.friendly') },
  { value: 'on_time',      label: tr('posts.onTime') },
  { value: 'great_host',   label: tr('posts.greatHost') },
  { value: 'well_planned', label: tr('posts.wellPlanned') },
  { value: 'inclusive',    label: tr('posts.inclusive') },
  { value: 'misleading',   label: tr('posts.misleading') },
  { value: 'disorganized', label: tr('posts.disorganized') },
  { value: 'no_show',      label: tr('posts.noShow') },
];

export interface ReviewAuthor {
  id: string;
  handle: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  /** census-trust TV-2c — the server's current identity-verification badge, or null/absent. */
  identityBadge?: { tier: 'id' | 'id_selfie' } | null;
}

export interface Review {
  id: string;
  rating: number;
  body: string | null;
  tags: string[];
  anonymous: boolean;
  createdAt: string; /** An address for each photo, for this reader only (components/ReviewPhotos.tsx). Absent on an older server. */ photos?: string[];
  reviewer: ReviewAuthor | null;
}

export interface ReviewsResponse {
  reviews: Review[];
  avgRating: number | null;
  total: number;
  page: number;
  limit: number;
}

export interface UserReviewsResponse {
  avgRating: number | null;
  reviewCount: number;
  reviews: Array<Review & { entityType: ReviewEntityType; entityId: string }>;
}

async function freshToken(): Promise<string | null> {
  return freshApiToken();
}

async function authHeaders(): Promise<Record<string, string>> {
  const token = await freshToken();
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

const apiBase = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
const api = (path: string) => `${apiBase}/api/${path}`;

export async function createReview(params: {
  entityType: ReviewEntityType;
  entityId: string;
  rating: number;
  body?: string;
  tags?: string[];
  anonymous?: boolean;
  /** Optional photo URLs attached to the review (max 3). */
  photos?: string[];
}): Promise<Review> {
  const res = await fetch(api('reviews'), {
    method: 'POST',
    headers: await authHeaders(),
    body: JSON.stringify({
      entityType: params.entityType,
      entityId:   params.entityId,
      rating:     params.rating,
      body:       params.body,
      tags:       params.tags ?? [],
      anonymous:  params.anonymous ?? false,
      ...(params.photos?.length ? { photos: params.photos } : {}),
    }),
  });
  if (!res.ok) {
    const json = await res.json().catch(() => ({}));
    throw Object.assign(new Error((json as any).message ?? tr('posts.failedCreateReview')), {
      code: (json as any).error,
    });
  }
  return storedAnswer<Review>(res);
}

export async function getTripReviews(
  tripId: string,
  page = 1,
  limit = 20,
): Promise<ReviewsResponse> {
  const res = await fetch(api(`trips/${tripId}/reviews?page=${page}&limit=${limit}`), {
    headers: await authHeaders(),
  });
  if (!res.ok) throw new Error('Failed to load trip reviews'); // i18n-ignore: caught, the screens have a text of their own
  return res.json();
}

export async function getUserReviews(userId: string, limit = 10): Promise<UserReviewsResponse> {
  const res = await fetch(api(`users/${userId}/reviews?limit=${limit}`), {
    headers: await authHeaders(),
  });
  if (!res.ok) throw new Error('Failed to load user reviews'); // i18n-ignore: caught, the screens have a text of their own
  return res.json();
}

export async function reportReview(reviewId: string, reason: string): Promise<void> {
  const res = await fetch(api(`reviews/${reviewId}/report`), {
    method: 'POST',
    headers: await authHeaders(),
    body: JSON.stringify({ reason }),
  });
  if (!res.ok) {
    const json = await res.json().catch(() => ({}));
    throw new Error((json as any).message ?? tr('posts.failedReportReview'));
  }
}

export interface MyReviewResult {
  exists: boolean;
  reviewId: string | null;
  rating?: number;
  body?: string | null;
  tags?: string[]; /** As they are stored, to be sent back with an edit. Absent on an older server. */ photos?: string[];
  anonymous?: boolean;
}

export async function getMyReview(
  entityType: ReviewEntityType,
  entityId: string,
): Promise<MyReviewResult> {
  const params = new URLSearchParams({ entityType, entityId });
  const res = await fetch(api(`reviews/my-review?${params.toString()}`), {
    headers: await authHeaders(),
  });
  if (!res.ok) {
    // Treat errors as "not reviewed" so the UI doesn't block the user
    return { exists: false, reviewId: null };
  }
  return res.json();
}

export interface UpdatedReview {
  id: string;
  rating: number;
  body: string | null;
  tags: string[];
  anonymous: boolean;
  updatedAt: string;
}

export async function updateReview(
  reviewId: string,
  params: {
    rating?: number;
    body?: string | null;
    tags?: string[];
    anonymous?: boolean;
    /** Optional photo URLs attached to the review (max 3). */
    photos?: string[];
  },
): Promise<UpdatedReview> {
  const res = await fetch(api(`reviews/${reviewId}`), {
    method: 'PATCH',
    headers: await authHeaders(),
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const json = await res.json().catch(() => ({}));
    throw Object.assign(
      new Error((json as any).message ?? tr('posts.failedUpdateReview')),
      { code: (json as any).error },
    );
  }
  return storedAnswer<UpdatedReview>(res);
}

export async function deleteReview(reviewId: string): Promise<void> {
  const res = await fetch(api(`reviews/${reviewId}`), {
    method: 'DELETE',
    headers: await authHeaders(),
  });
  if (!res.ok) throw new Error('Failed to delete review'); // i18n-ignore: caught, the screens have a text of their own
}

export async function getPlaceReviews(
  placeId: string,
  page = 1,
  limit = 20,
): Promise<ReviewsResponse> {
  const res = await fetch(api(`places/${placeId}/reviews?page=${page}&limit=${limit}`), {
    headers: await authHeaders(),
  });
  if (!res.ok) throw new Error('Failed to load place reviews'); // i18n-ignore: caught, the screens have a text of their own
  return res.json();
}

// ── Event reviews (uses the legacy event_reviews endpoint in events.ts) ───────

export interface EventReviewsResponse {
  reviews: Review[];
  page: number;
  limit: number;
}

export async function createEventReview(params: {
  eventId: string;
  rating: number;
  body?: string;
  anonymous?: boolean;
}): Promise<Review> {
  const res = await fetch(api(`events/${params.eventId}/reviews`), {
    method: 'POST',
    headers: await authHeaders(),
    body: JSON.stringify({
      rating:    params.rating,
      body:      params.body,
      anonymous: params.anonymous ?? false,
    }),
  });
  if (!res.ok) {
    const json = await res.json().catch(() => ({}));
    throw Object.assign(
      new Error((json as any).message ?? tr('posts.failedCreateEventReview')),
      { code: (json as any).error },
    );
  }
  return storedAnswer<Review>(res);
}

export async function getEventReviews(
  eventId: string,
  page = 1,
  limit = 20,
): Promise<EventReviewsResponse> {
  const res = await fetch(api(`events/${eventId}/reviews?page=${page}&limit=${limit}`), {
    headers: await authHeaders(),
  });
  if (!res.ok) throw new Error('Failed to load event reviews'); // i18n-ignore: caught, the screens have a text of their own
  return res.json();
}

// ── Place / gem votes (Worth It / Skip It) ────────────────────────────────────

export type PlaceVoteType = 'worth_it' | 'skip_it';

export interface PlaceVotesResponse {
  worthItCount: number;
  skipItCount:  number;
  myVote:       PlaceVoteType | null;
}

export async function getPlaceVotes(
  entityId:   string,
  entityType: 'place' | 'gem' = 'place',
): Promise<PlaceVotesResponse> {
  const params = new URLSearchParams({ entityType });
  const res = await fetch(api(`places/${entityId}/votes?${params}`), {
    headers: await authHeaders(),
  });
  if (!res.ok) throw new Error('Failed to load votes'); // i18n-ignore: caught, the screens have a text of their own
  return res.json();
}

/**
 * Cast or retract a Worth-It / Skip-It vote.
 * Passing `vote = null` retracts the current vote.
 * Returns updated tallies from the server.
 */
export async function castPlaceVote(
  entityId:   string,
  entityType: 'place' | 'gem' = 'place',
  vote:       PlaceVoteType | null,
): Promise<PlaceVotesResponse> {
  const res = await fetch(api(`places/${entityId}/votes`), {
    method:  'POST',
    headers: await authHeaders(),
    body:    JSON.stringify({ vote, entityType }),
  });
  if (!res.ok) {
    const json = await res.json().catch(() => ({}));
    throw Object.assign(
      new Error((json as any).message ?? 'Failed to cast vote'), // i18n-ignore: caught, WorthItVoteRow has a text of its own
      { code: (json as any).error },
    );
  }
  return res.json();
}
