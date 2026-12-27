/**
 * Hashtags I follow — opened from Saved.
 *
 * A hashtag could be followed on its page and in its preview, and then nothing in the app showed which ones are.
 * Reads GET /api/me/hashtag-follows. A list that could not be read says so and is never shown as an empty one.
 */
import React, { useCallback, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router'; import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import { Hash } from 'lucide-react-native';
import { AppHeader } from '../src/components/ui/AppHeader';
import { EmptyState } from '../src/components/ui/EmptyState';
import { ErrorState } from '../src/components/ui/ErrorState';
import { NavBarFiller, useNavBarScrollHandler } from '../src/hooks/useNavBarCollapse';
import { useOneAtATime } from '../src/hooks/useOneAtATime';
import { usePrivateSurfaceKey } from '../src/hooks/usePrivateSurfaceKey';
import { notDone } from '../src/lib/notDone';
import { getFollowedHashtags, unfollowHashtag, type FollowedHashtag } from '../src/services/hashtag';
import { color, space, radius, type as t } from '../src/theme/tokens';

export default function FollowedHashtagsScreen() {
  return <FollowedHashtags key={usePrivateSurfaceKey()} />;
}

function FollowedHashtags() {
  const onScroll = useNavBarScrollHandler();
  const once = useOneAtATime();
  const [tags, setTags] = useState<FollowedHashtag[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [leaving, setLeaving] = useState<string | null>(null);

  const read = useCallback(async () => {
    setFailed(false);
    const res = await getFollowedHashtags();
    if (res.ok && res.data) setTags(res.data);
    else setFailed(true);
  }, []);
  useFocusEffect(useCallback(() => { void read(); }, [read]));

  const unfollow = (tag: FollowedHashtag) => void once(async () => {
    setLeaving(tag.id);
    const res = await unfollowHashtag(tag.slug);
    setLeaving(null);
    if (res.ok) setTags((list) => list?.filter((one) => one.id !== tag.id) ?? null);
    else notDone(`unfollow #${tag.name}`, res.error);
  });

  return (
    <View style={s.root}>
      <AppHeader variant="detail" title="Hashtags you follow" onBack={() => returnToPreviousScreen('/saved')} />
      {tags === null && failed ? (
        <ErrorState message="We couldn't load the hashtags you follow." onRetry={() => { void read(); }} />
      ) : tags === null ? (
        <View style={s.center}><ActivityIndicator accessible color={color.signal} accessibilityLabel="Loading" /></View>
      ) : tags.length === 0 ? (
        <EmptyState icon={Hash} title="No hashtags yet" description="Open a hashtag in a post and tap Follow to keep it here." />
      ) : (
        <FlatList
          data={tags}
          keyExtractor={(tag) => tag.id}
          contentContainerStyle={s.list}
          onScroll={onScroll}
          scrollEventThrottle={16}
          ListFooterComponent={<NavBarFiller />}
          renderItem={({ item }) => (
            <View style={s.row}>
              <Pressable
                style={s.open}
                onPress={() => router.push(`/hashtag/${encodeURIComponent(item.slug)}` as never)}
                accessibilityRole="button"
                accessibilityLabel={`Open #${item.name}`} accessibilityValue={{ text: item.usageCount === 1 ? 'Used once' : `Used ${item.usageCount} times` }}
              >
                <Text style={s.name} numberOfLines={1}>#{item.name}</Text>
                <Text style={s.uses}>{item.usageCount === 1 ? 'Used once' : `Used ${item.usageCount} times`}</Text>
              </Pressable>
              <Pressable
                style={s.unfollow}
                onPress={() => unfollow(item)}
                disabled={leaving !== null}
                accessibilityRole="button"
                accessibilityLabel={`Unfollow #${item.name}`}
                accessibilityState={{ busy: leaving === item.id, disabled: leaving !== null }}
              >
                <Text style={s.unfollowText}>{leaving === item.id ? 'Unfollowing…' : 'Following'}</Text>
              </Pressable>
            </View>
          )}
        />
      )}
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.paper },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  list: { padding: space.lg, gap: space.sm },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, padding: space.md,
  },
  open: { flex: 1, minHeight: 44, justifyContent: 'center' },
  name: { ...t.bodyStrong, color: color.ink },
  uses: { ...t.small, color: color.mute },
  unfollow: { minHeight: 44, justifyContent: 'center', paddingHorizontal: space.md, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze },
  unfollowText: { ...t.small, color: color.ink },
});
