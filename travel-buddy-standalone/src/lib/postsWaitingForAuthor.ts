/**
 * Waiting posts that will never go out by themselves. Only their author can
 * decide, so the profile and the list of waiting posts say so.
 */
import * as Location from 'expo-location';
import type { PendingPostRow } from '../services/posts.ts';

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
  place: "We can't tell when you left this place. Post it now or delete it.",
  time: 'This post has no time to go out. Post it now or delete it.',
};
