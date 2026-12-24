/**
 * Pure presentation rules for Discovery Trails. No I/O.
 */
import type { TrailModuleItem, TrailReportReason } from './trailsApi.ts'; import { codeLabel, tr } from '../../../i18n/index.ts';

export const MODULE_LABEL: Record<string, string> = {
  just_arrived: tr('gems.justArrived'),
  trending_now: tr('gems.trendingNow'),
  evergreen: tr('gems.alwaysWorthIt'),
  local_picks: tr('gems.localPicks'),
  hidden_gems: tr('gems.hiddenGems'),
  personalized_picks: tr('gems.pickedForYou'),
};

export function moduleLabel(key: string): string {
  return MODULE_LABEL[key] ?? codeLabel(key);
}

/** Where tapping a Trail member goes. Null when this app has no screen for it — never a guessed route. */
export function hrefForItem(item: Pick<TrailModuleItem, 'sourceType' | 'sourceId'>): string | null {
  const id = encodeURIComponent(item.sourceId);
  switch (item.sourceType) {
    case 'place': return `/place/${id}`;
    case 'post': return `/post/${id}`;
    case 'event': return `/event/${id}`;
    case 'route': return `/route/${id}`;
    default: return null;
  }
}

export const SOURCE_LABEL: Record<string, string> = {
  place: tr('gems.place'), post: tr('gems.post'), event: tr('gems.event'), itinerary: tr('gems.itinerary'), route: tr('gems.route'),
};

export const REPORT_REASON_LABEL: Record<TrailReportReason, string> = {
  unrelated_content: tr('gems.somethingHereDoesNotBelong'),
  duplicate_trail: tr('gems.thisDuplicatesAnotherTrail'),
  wrong_place_link: tr('gems.aPlaceLinkedWrongly'),
  stale: tr('gems.itOutDate'),
  abuse: tr('gems.abuseOrHarmfulContent'),
};

export function lifecycleNote(lifecycle: string): string | null {
  switch (lifecycle) {
    case 'proposed': return tr('gems.newTrailNotYetActive');
    case 'needs_update': return tr('gems.thisTrailNeedsUpdate');
    case 'stale': return tr('gems.thisTrailMayOutDate');
    default: return null;
  }
}

/** `02` §5's checks, by the names the server sends (lib/discoveryTrailObject.ts). */
export const CANONICAL_CHECK_COPY: Record<string, string> = {
  duplicate_title_similarity: tr('gems.aTrailVerySimilarTitleAlreadyExists'),
  semantic_overlap: tr('gems.thisOverlapsExistingTrail'),
  destination_overlap: tr('gems.anExistingTrailAlreadyCoversDestination'),
  existing_parent_child: tr('gems.thisBelongsInsideExistingTrail'),
  uncanonicalisable_title: tr('gems.thisTitleCannotMadeIntoTrailName'),
};
export function canonicalCheckCopy(check: string): string {
  return CANONICAL_CHECK_COPY[check] ?? tr('gems.refusedTrailRules', { check });
}

/**
 * Lead ruling D-66: what the creator is told about a Trail under review. Null
 * for an approved Trail (or one the server did not mark), which needs no note.
 */
export function reviewNote(review: { state: string; reason: string | null } | undefined): string | null {
  if (!review) return null;
  if (review.state === 'pending') return tr('gems.waitingReviewOnlyCanSeeTrailUntil');
  if (review.state === 'rejected') {
    return review.reason
      ? tr('gems.notApprovedOnlyCanSeeTrail', { reason: review.reason })
      : tr('gems.notApprovedOnlyCanSeeTrail2');
  }
  return null;
}

/** Is this Trail one only its creator can see (pending or rejected)? */
export function isUnderReview(review: { state: string } | undefined): boolean {
  return !!review && review.state !== 'approved';
}

// The state of a Trail comes as an English word ("Fresh today", never a number).
const STATUS_WORDS: Record<string, string> = {
  active: tr('gems.trailActive'),
  'fresh today': tr('gems.trailFreshToday'),
  'needs updates': tr('gems.trailNeedsUpdates'),
  seasonal: tr('gems.trailSeasonal'),
  'quiet right now': tr('gems.trailQuiet'),
};
export function trailStatusText(status: string): string {
  return STATUS_WORDS[status.toLowerCase()] ?? status.charAt(0).toUpperCase() + status.slice(1);
}
