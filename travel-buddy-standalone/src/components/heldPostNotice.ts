import { Alert } from 'react-native';
import { router } from 'expo-router';

/** A created post the server is holding: say so, and where it is, instead of closing as if it were live. */
export function notifyHeldPost(postStatus: string, also?: string): void {
  const why =
    postStatus === 'pending_location_exit' ? "To keep your live location private, it goes live once you've left this spot."
    : postStatus === 'pending_delay' ? 'It goes live later. Pending posts shows when.'
    : postStatus === 'pending_safety_review' ? 'It goes live once a quick safety check is done.'
    : 'It will go live shortly.';
  Alert.alert('Posted — not live yet', also ? `${why}\n\n${also}` : why, [
    { text: 'View pending posts', onPress: () => router.push('/pending-posts' as never) },
    { text: 'OK', style: 'cancel' },
  ]);
}

/** The post had already arrived with another request, for other people than now asked for: say who can see it, and open it. */
export function notifyEarlierPost(postId: string, visibility: string, whoSeesIt: string): void {
  Alert.alert(`Already posted as ${visibility}`, whoSeesIt, [
    { text: 'View post', onPress: () => router.push(`/post/${postId}` as never) },
    { text: 'OK', style: 'cancel' },
  ]);
}

/**
 * The post had already arrived with another request, and others cannot see it: say why, and open what its author can
 * still open. `state` is 'deleted', 'hidden', or the post_status: 'private' is what a moderator's rejection writes.
 */
export function notifyUnseenPost(postId: string, state: string): void {
  const [title, why] =
    state === 'deleted' ? ['This post was deleted', 'It had already arrived, and it has been deleted since. Nobody can see it, and nothing new was posted.']
    : state === 'hidden' ? ['This post is hidden', 'It had already arrived, and it has been hidden since. Other people cannot see it, and nothing new was posted.']
    : state === 'canceled' ? ['This post was cancelled', 'It had already arrived, and it was cancelled before it went live. Only you can see it. You can post it again from Pending posts.']
    : state === 'private' ? ['This post was taken down', 'It had already arrived, and a moderator took it down. Only you can see it.']
    : ['This post is not live', 'It had already arrived, but it is not live. Only you can see it.'];
  Alert.alert(title!, why, [
    ...(state === 'deleted' || state === 'hidden' ? [] // the server opens neither, not even for its author
      : state === 'canceled' ? [{ text: 'View pending posts', onPress: () => router.push('/pending-posts' as never) }]
      : [{ text: 'View post', onPress: () => router.push(`/post/${postId}` as never) }]),
    { text: 'OK', style: 'cancel' as const },
  ]);
}

/** POST /posts and /postcards say why others do not see the exact place of a new post ("Privacy blur near stays"). Null: they said nothing. */
export function placeHiddenWords(why: unknown): string | null {
  return why === 'near_stay' ? 'The exact place is not shown to others because it is near your stay.'
    : why === 'near_stay_unknown' ? 'We could not check if this place is near your stay, so others do not see the exact place.'
    : null;
}

/** The post is out, but without its exact place: its author still sees the place, so nothing on the post would tell them. */
export function notifyPlaceHidden(words: string): void {
  Alert.alert('Posted', words, [{ text: 'OK', style: 'cancel' }]);
}
