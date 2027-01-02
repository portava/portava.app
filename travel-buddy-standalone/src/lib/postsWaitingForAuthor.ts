/**
 * Waiting posts that will never go out by themselves. Only their author can
 * decide, so the profile and the list of waiting posts say so.
 */
import * as Location from 'expo-location';
import type { PendingPostRow } from '../services/posts.ts';
import { locationPrivacyHint } from '../services/media/mediaPrivacy.ts';

/**
 * This phone does not notice when a place is left: it may not use the location,
 * or it is switched off. Does not ask for permission. Unknown is false: nothing
 * is claimed.
 */
export async function phoneCannotTellExit(): Promise<boolean> {
  try {
    const { status } = await Location.getForegroundPermissionsAsync();
    return status !== 'granted' || !(await Location.hasServicesEnabledAsync());
  } catch {
    return false;
  }
}

/** The server knows about the post, the phone about its own location. */
export function decisionNeeded(post: PendingPostRow, cannotTellExit: boolean): 'place' | 'time' | null {
  return post.decisionNeeded ?? (cannotTellExit && post.postStatus === 'pending_location_exit' ? 'place' : null);
}

export const DECISION_TEXT = {
  place: "We can't tell when you left this place. Post it now or cancel it.",
  time: 'This post has no time to go out. Post it now or cancel it.',
};

// ── What the buttons of that list do, said before they are pressed ────────────

/** On the profile, when nothing waits. */
export const canceledPostsLine = (count: number) => (count === 1 ? '1 cancelled post you can post again' : `${count} cancelled posts you can post again`);

/** A post keeps the audience it was written for, whichever way it goes out. */
function whoSees(post: PendingPostRow, when: string): string {
  switch (post.visibility) {
    case 'public': return `Everybody will be able to see this post${when}.`;
    case 'trip_only': return `The people on your trip will be able to see this post${when}.`;
    case 'private': return 'Only you will see this post.';
    default: return `The people you chose will be able to see this post${when}.`;
  }
}

/** Posted at once, a post tells others nothing of where it was made. Its author keeps the place on their passport card. */
const saysNoPlace = (post: PendingPostRow): string =>
  post.locationName || post.locationCity || post.locationCountry ? "It won't show its place, town or country." : '';

/** Waiting again, a post whose place was not to be named keeps its town and country. */
function whatStays(post: PendingPostRow): string {
  const town = [post.locationCity, post.locationCountry].filter(Boolean).join(', ');
  if (post.locationName) return town ? `The place is not named, but ${town} stays on it.` : 'The place is not named.';
  return town ? `${town} stays on it.` : '';
}

export const releaseNowText = (post: PendingPostRow): string => [whoSees(post, ' now'), saysNoPlace(post)].filter(Boolean).join(' ');

/** "After I leave" is offered only where this phone would notice it: nothing else would let the post go. */
export const canWaitAgain = (post: PendingPostRow, cannotTellExit: boolean): boolean =>
  !cannotTellExit && post.locationLat != null && post.locationLng != null;

/** What the server keeps when a post waits again: a place that was not to be named is not named then either. */
const namesItsPlace = (post: PendingPostRow) => post.locationPrivacyMode === 'none' || post.locationPrivacyMode.startsWith('delayed_');

export function postAgainText(post: PendingPostRow, cannotTellExit: boolean): string {
  if (!canWaitAgain(post, cannotTellExit)) return releaseNowText(post);
  const later = namesItsPlace(post) ? locationPrivacyHint('delayed_until_exit', { hasPlace: true }) : `Your post waits until you've left this spot. ${whatStays(post)}`;
  return [whoSees(post, ''), `Post now: ${saysNoPlace(post) || 'It goes out at once.'}`, `After I leave: ${later}`].join('\n\n').trim();
}

export const CANCEL_TEXT = "The post won't be published. You'll find it on this page under Cancelled, where you can edit it and post it again.";
export const UNDER_REVIEW_TEXT = "We are checking this post, so you can't publish it yourself. It goes out only if it is approved. You get a notice either way.";
