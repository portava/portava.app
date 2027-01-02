/**
 * Hashtags I follow — opened from Saved.
 *
 * A hashtag could be followed on its page and in its preview, and then nothing in the app showed which ones are.
 * Reads GET /api/me/hashtag-follows. A list that could not be read says so and is never shown as an empty one.
 */
import React, { useCallback, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router'; import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import { Hash } from 'lucide-react-native';
import { AppHeader } from '../src/components/ui/AppHeader';
import { EmptyState } from '../src/components/ui/EmptyState';
import { ErrorState } from '../src/components/ui/ErrorState';
import { ShimmerBox } from '../src/components/ui/ShimmerBox.tsx';
import { RoundAction, peopleList } from '../src/components/profile/PersonRow.tsx';
import { NavBarFiller, useNavBarScrollHandler } from '../src/hooks/useNavBarCollapse';
import { useOneAtATime } from '../src/hooks/useOneAtATime';
import { usePrivateSurfaceKey } from '../src/hooks/usePrivateSurfaceKey';
import { notDone } from '../src/lib/notDone';
import { getFollowedHashtags, unfollowHashtag, type FollowedHashtag } from '../src/services/hashtag';
import { brand, displayText } from '../src/theme/brand';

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
    <View style={peopleList.page}>
      <AppHeader variant="detail" title="Hashtags you follow" onBack={() => returnToPreviousScreen('/saved')} />
      {tags === null && failed ? (
        <View style={peopleList.middle}><ErrorState message="We couldn't load the hashtags you follow." onRetry={() => { void read(); }} /></View>
      ) : tags === null ? (
        <View accessible accessibilityLabel="Loading" style={s.waiting}>
          {(['58%', '44%', '72%', '50%'] as const).map((width) => <ShimmerBox key={width} width={width} height={30} borderRadius={15} />)}
        </View>
      ) : tags.length === 0 ? (
        <View style={peopleList.middle}><EmptyState icon={Hash} title="No hashtags yet" description="Open a hashtag in a post and tap Follow to keep it here." /></View>
      ) : (
        <FlatList
          data={tags}
          keyExtractor={(tag) => tag.id}
          contentContainerStyle={peopleList.content}
          onScroll={onScroll}
          scrollEventThrottle={16}
          ListFooterComponent={<NavBarFiller />}
          renderItem={({ item }) => (
            <View style={s.row}>
              <Pressable
                style={({ pressed }) => [s.open, pressed && s.pressed]}
                onPress={() => router.push(`/hashtag/${encodeURIComponent(item.slug)}` as never)}
                accessibilityRole="button"
                accessibilityLabel={`Open #${item.name}`} accessibilityValue={{ text: item.usageCount === 1 ? 'Used once' : `Used ${item.usageCount} times` }}
              >
                <Text style={s.name} numberOfLines={1}>#{item.name}</Text>
                <Text style={s.uses}>{item.usageCount === 1 ? 'Used once' : `Used ${item.usageCount} times`}</Text>
              </Pressable>
              <RoundAction
                label="Following"
                spoken={`Unfollow #${item.name}`}
                busyLabel="Unfollowing…"
                busy={leaving === item.id}
                disabled={leaving !== null}
                onPress={() => unfollow(item)}
              />
            </View>
          )}
        />
      )}
    </View>
  );
}

const s = StyleSheet.create({
  waiting: { paddingHorizontal: 20, paddingTop: 24, gap: 38 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', minHeight: 88, paddingVertical: 12, columnGap: 14, rowGap: 8 },
  open: { flexGrow: 1, flexShrink: 1, flexBasis: 176, minHeight: 44, justifyContent: 'center' },
  // The words are the picture here: a hashtag has no other.
  name: { ...displayText(28), lineHeight: 32, color: brand.ink },
  uses: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
});
