import { Alert } from 'react-native';
import { router } from 'expo-router'; import { tr } from '../i18n/index.ts';

/** A created post the server is holding: say so, and where it is, instead of closing as if it were live. */
export function notifyHeldPost(postStatus: string, also?: string): void {
  const why =
    postStatus === 'pending_location_exit' ? tr('posts.toKeepLiveLocationPrivateGoesLive')
    : postStatus === 'pending_delay' ? tr('posts.itGoesLiveTimeSet')
    : postStatus === 'pending_safety_review' ? tr('posts.itGoesLiveOnceQuickSafetyCheck')
    : tr('posts.itWillGoLiveShortly');
  Alert.alert(tr('posts.postedNotLiveYet'), also ? `${why}\n\n${also}` : why, [
    { text: tr('posts.viewPendingPosts'), onPress: () => router.push('/pending-posts' as never) },
    { text: tr('common.ok'), style: 'cancel' },
  ]);
}
