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
