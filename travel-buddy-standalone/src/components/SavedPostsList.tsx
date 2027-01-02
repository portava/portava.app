/**
 * SavedPostsList — the "Saved posts" view of the Saved screen (app/saved.tsx).
 *
 * A post bookmark writes post_saves (GET /posts/saved-by-me lists them), which
 * no collection shows, so a post the user saved appeared nowhere on the Saved
 * screen. This lists those posts, newest save first.
 *
 * Each row is read through GET /posts/:id, so the post's own visibility rules
 * decide what the saver sees. States are true ones: a failed read of the list
 * is "couldn't load" with a retry (never "no saved posts"), a row that failed
 * to load says so and retries on tap, and a post that is gone says that.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, FlatList, Pressable, StyleSheet, useWindowDimensions } from 'react-native';
import { useFocusEffect, router } from 'expo-router';
import { BookmarkX, EyeOff, FolderPlus, Play, RotateCcw } from 'lucide-react-native';
import { EmptyState } from './ui/EmptyState.tsx';
import { ErrorState } from './ui/ErrorState.tsx';
import { getMySavedPostIds } from '../services/collections.ts';
import { getPostById, type PostRow } from '../services/posts.ts';
import { useNavBarScrollHandler, NavBarFiller } from '../hooks/useNavBarCollapse.ts';
import { avatar, layout, space } from '../theme/tokens.ts';
import { brand, corner, voice } from '../theme/brand.ts';
import { postTileStill } from '../lib/media/videoPosterRef.ts';
import { ShimmerBox } from './ui/ShimmerBox.tsx'; import { ImagePressable } from './ui/ImagePressable.tsx';
import { GLASS, MediaTile } from './photoPage.tsx';
import { SavedListHead } from './SavedListHead.tsx';

type RowState =
  | { state: 'loading' }
  | { state: 'ok'; post: PostRow }
  | { state: 'gone' }
  | { state: 'error' };

function SavedPostRow({ postId, onOrganize, wide }: { postId: string; onOrganize?: (postId: string) => void; /** The only one in its line. */ wide: boolean }) {
  const cell = wide ? s.whole : s.cell;
  const [row, setRow] = useState<RowState>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    setRow({ state: 'loading' });
    getPostById(postId)
      .then((res) => {
        if (!alive) return;
        if (res.ok && res.data) setRow({ state: 'ok', post: res.data });
        // not_found is also the answer for a post the saver can no longer read
        // (deleted, made private, blocked); any other failure is retryable.
        else setRow(res.errorKind === 'not_found' ? { state: 'gone' } : { state: 'error' });
      })
      .catch(() => { if (alive) setRow({ state: 'error' }); });
    return () => { alive = false; };
  }, [postId, attempt]);

  if (row.state === 'ok') {
    const firstLine = row.post.content.trim().split('\n')[0] ?? '';
    const handle = row.post.author?.handle;
    const { uri, isVideo } = postTileStill(row.post);
    return (
      <View style={cell}>
        <ImagePressable
          onPress={() => router.push(`/post/${postId}` as any)}
          style={({ pressed }) => pressed && s.pressed}
          accessibilityRole="button"
          testID={`saved-post-${postId}`}
        >
          <MediaTile uri={uri} bare={!!firstLine} orange={onOrange(postId)} filterId={row.post.filterId} filterIntensity={row.post.filterIntensity} style={s.tile}>
            {isVideo && uri ? <View style={s.play}><Play size={15} strokeWidth={2.4} color={brand.paper} fill={brand.paper} /></View> : null}
            {/* Without a picture the words are the picture: they stand at the top, in the size of a headline. */}
            <View style={[s.words, !uri && s.wordsAlone]}>
              <Text style={[uri ? s.title : s.titleAlone, !uri && onOrange(postId) && s.onOrange]} numberOfLines={uri ? 2 : 5}>{firstLine || 'Post'}</Text>
              <Text style={[s.meta, !uri && onOrange(postId) && s.onOrange]} numberOfLines={1}>{handle ? `@${handle}` : 'Post'}</Text>
            </View>
          </MediaTile>
        </ImagePressable>
        {onOrganize ? (
          <Pressable onPress={() => onOrganize(postId)} style={({ pressed }) => [s.organize, pressed && s.pressed]} hitSlop={6} accessibilityRole="button" accessibilityLabel={`Add ${firstLine || 'post'} to collection`}>
            <FolderPlus size={20} strokeWidth={2.2} color={brand.paper} />
          </Pressable>
        ) : null}
      </View>
    );
  }

  if (row.state === 'loading') return <View accessible accessibilityLabel="Loading…" accessibilityState={{ busy: true }} style={cell}><ShimmerBox height={TILE} borderRadius={corner.tile} /></View>;

  const title = row.state === 'gone' ? 'Post unavailable' : 'Couldn’t load this post';
  const meta = row.state === 'gone' ? 'Deleted or no longer visible to you' : 'Tap to try again';
  const Icon = row.state === 'gone' ? EyeOff : RotateCcw;
  const content = (
    <>
      <Icon size={24} strokeWidth={2.2} color={brand.ink} />
      <View>
        <Text style={s.lostTitle}>{title}</Text>
        <Text style={s.lostMeta}>{meta}</Text>
      </View>
    </>
  );
  if (row.state === 'gone') return <View style={[cell, s.lost]}>{content}</View>;

  return (
    <Pressable
      style={({ pressed }) => [cell, s.lost, pressed && s.pressed]}
      onPress={() => setAttempt((n) => n + 1)}
      accessibilityRole="button"
      testID={`saved-post-retry-${postId}`}
    >
      {content}
    </Pressable>
  );
}

/** Of the posts without a picture every other one lies on orange. */
const onOrange = (id: string) => (id.charCodeAt(id.length - 1) || 0) % 3 === 0;

type ListState =
  | { state: 'loading' }
  | { state: 'error' }
  | { state: 'ok'; postIds: string[] };

export function SavedPostsList({ onBack, onOrganize, revision = 0 }: { onBack: () => void; onOrganize?: (postId: string) => void; revision?: number }) {
  'use no memo'; const navBarScrollHandler = useNavBarScrollHandler(), oneByOne = useWindowDimensions().fontScale > 1.3; // with large letters half a line holds no words
  const [list, setList] = useState<ListState>({ state: 'loading' });
  const generation = useRef(0);

  const fetchIds = useCallback(async () => {
    const attempt = ++generation.current;
    // Keep the list on screen while a refocus re-reads it.
    setList((prev) => (prev.state === 'ok' ? prev : { state: 'loading' }));
    const res = await getMySavedPostIds();
    if (generation.current !== attempt) return;
    setList(res.ok ? { state: 'ok', postIds: res.postIds } : { state: 'error' });
  }, [revision]);

  // Re-read on focus, so a post unsaved on its detail screen drops off here.
  useFocusEffect(useCallback(() => {
    void fetchIds();
    return () => { generation.current += 1; };
  }, [fetchIds]));

  const count = list.state === 'ok' ? list.postIds.length : null;
  const header = <SavedListHead name="Saved posts" backLabel="Back" onBack={onBack} count={count !== null ? `${count} ${count === 1 ? 'post' : 'posts'}` : null} />;

  if (list.state !== 'ok' || list.postIds.length === 0) {
    return (
      <View style={{ flex: 1 }}>
        <View style={s.headAlone}>{header}</View>
        {list.state === 'loading' ? (
          <View style={s.waiting} testID="saved-posts-loading" accessible accessibilityLabel="Loading your saved posts" accessibilityState={{ busy: true }}>
            {[0, 1].map(row => <View key={row} style={s.waitingPair}>{[0, 1].map(n => <View key={n} style={s.cell}><ShimmerBox height={TILE} borderRadius={corner.tile} /></View>)}</View>)}
          </View>
        ) : list.state === 'error' ? (
          <ErrorState message="We couldn't load your saved posts." onRetry={() => { void fetchIds(); }} />
        ) : (
          <EmptyState
            icon={BookmarkX}
            title="No saved posts yet"
            description="Tap the bookmark on a post to keep it here."
          />
        )}
      </View>
    );
  }

  return (
    <FlatList
      key={oneByOne ? 'one' : 'two'}
      data={list.postIds}
      keyExtractor={(id) => id}
      numColumns={oneByOne ? 1 : 2}
      columnWrapperStyle={oneByOne ? undefined : s.pair}
      contentContainerStyle={s.list}
      renderItem={({ item }) => <SavedPostRow postId={item} onOrganize={onOrganize} wide={oneByOne} />}
      onScroll={navBarScrollHandler}
      scrollEventThrottle={16}
      ListHeaderComponent={header}
      ListFooterComponent={<NavBarFiller />}
    />
  );
}

const TILE = 226;

const s = StyleSheet.create({
  list: { width: '100%', maxWidth: layout.maxWidth, alignSelf: 'center', paddingHorizontal: 20, paddingBottom: space.xl, gap: 10 },
  headAlone: { paddingHorizontal: 20 },
  pair: { gap: 10 },
  // Two in a row, and the last one alone keeps its half.
  cell: { flexGrow: 1, flexShrink: 1, flexBasis: 0, maxWidth: '49%' },
  whole: { width: '100%' },
  waiting: { width: '100%', maxWidth: layout.maxWidth, alignSelf: 'center', gap: 10, paddingHorizontal: 20 },
  waitingPair: { flexDirection: 'row', gap: 10 },
  tile: { minHeight: TILE },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
  play: { position: 'absolute', top: 12, left: 12, width: avatar.s34, height: avatar.s34, borderRadius: avatar.s34 / 2, backgroundColor: GLASS, alignItems: 'center', justifyContent: 'center' },
  words: { flex: 1, justifyContent: 'flex-end', padding: 14, gap: 3 },
  wordsAlone: { justifyContent: 'space-between', paddingTop: 16, paddingRight: 54 },
  title: { fontSize: 17, lineHeight: 21, fontWeight: '800', letterSpacing: -0.45, color: brand.paper },
  titleAlone: { ...voice.card, fontSize: 20, lineHeight: 24, color: brand.paper },
  meta: { fontSize: 14, lineHeight: 18, fontWeight: '600', letterSpacing: -0.15, color: brand.paper },
  onOrange: { color: brand.ink },
  organize: { position: 'absolute', top: 8, right: 8, width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: GLASS, alignItems: 'center', justifyContent: 'center' },
  lost: { minHeight: TILE, borderRadius: corner.tile, backgroundColor: brand.soft, padding: 16, justifyContent: 'space-between' },
  lostTitle: { fontSize: 17, lineHeight: 21, fontWeight: '800', letterSpacing: -0.45, color: brand.ink },
  lostMeta: { fontSize: 14, lineHeight: 19, letterSpacing: -0.15, color: brand.secondary, marginTop: 3 },
});
