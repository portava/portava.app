/**
 * Stories — /stories (PLAT-F32 / PLAT-F33).
 *
 * StoriesStrip, StoryViewer and StoryComposer were built and nothing under
 * app/ mounted any of them: no story could be opened, so none could be
 * reacted to, replied to or saved to a highlight. This is where they live.
 *
 *   Your story  — GET /me/stories (the feed never includes your own). With a
 *                 live story it opens the viewer, where Save to highlight is;
 *                 without one it opens the composer.
 *   Others      — GET /stories/feed: exactly the stories the server decided
 *                 you may see (audience, close friends, blocks, expiry).
 *
 * A feed that could not be read is an error with a retry, never "no stories";
 * stories switched off says so.
 */
import { usePrivateSurfaceKey } from '../src/hooks/usePrivateSurfaceKey.ts';
import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Play, Plus, RotateCcw } from 'lucide-react-native';
import { layout, avatar } from '../src/theme/tokens.ts';
import { brand, corner, displayText, voice } from '../src/theme/brand.ts';
import { TiltHeading } from '../src/components/ui/TiltHeading.tsx';
import { ShimmerBox } from '../src/components/ui/ShimmerBox.tsx'; import { ImagePressable } from '../src/components/ui/ImagePressable.tsx';
import { sheet } from '../src/components/ui/formKit.tsx';
import { IconTicket } from '../src/components/WayTile.tsx';
import { MediaTile } from '../src/components/photoPage.tsx';
import { isVideoRef, derivedVideoPosterRef } from '../src/lib/media/videoPosterRef.ts';
import { useMediaSurfaceActivity } from '../src/hooks/useMediaSurfaceActivity.ts';
import { getStory, getStoriesFeed, getMyStories, type StoryFeedUser } from '../src/services/stories.ts';
import { StoryViewer } from '../src/components/StoryViewer.tsx';
import { StoryComposer } from '../src/components/StoryComposer.tsx';
import { AvatarImage } from '../src/components/ui/DisplayMediaImage.tsx';
import { primaryIdentityText } from '../src/lib/displayIdentity.ts'; import { errorCopy } from '../src/lib/errorCopy.ts'; import { router } from 'expo-router'; import { useSession } from '../src/context/SessionContext.tsx'; import { clearPostAuthRedirect, getPostAuthRedirect, setPostAuthRedirect } from '../src/lib/postAuthRedirect.ts';

type State =
  | { kind: 'loading' }
  | { kind: 'disabled' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; mine: StoryFeedUser | null; mineError: string | null; others: StoryFeedUser[] };

export default function StoriesRoute() {
  const scope = usePrivateSurfaceKey();
  return <StoriesForViewer key={scope} />;
}

function StoriesForViewer() {
  const insets = useSafeAreaInsets(), oneByOne = useWindowDimensions().fontScale > 1.3; // with large letters half a line holds no name
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [author, setAuthor] = useState<string | null>(null);
  const viewing = state.kind !== 'ready' || !author ? null
    : state.mine?.userId === author ? state.mine : state.others.find(u => u.userId === author) ?? null;
  const { active, isCurrent } = useMediaSurfaceActivity(() => {}, { requireActive: true });
  const [composerOpen, setComposerOpen] = useState(false);
  const { configured, loading: signingIn, isAuthed } = useSession(), signedOut = configured && !signingIn && !isAuthed;
  useEffect(() => { if (!signedOut && !signingIn && getPostAuthRedirect() === '/stories') clearPostAuthRedirect(); }, [signedOut, signingIn]); // signed in and back on the stories

  const revision = React.useRef(0);
  const load = useCallback(async () => {
    const request = ++revision.current;
    setAuthor(null);
    setState({ kind: 'loading' });
    const [mine, feed] = await Promise.all([getMyStories(), getStoriesFeed()]);
    if (request !== revision.current) return;
    if (!mine.ok && mine.disabled) { setState({ kind: 'disabled' }); return; }
    if (!feed.ok) { setState({ kind: 'error', message: 'Stories could not be loaded right now.' }); return; }
    setState({
      kind: 'ready',
      mine: mine.ok ? mine.user : null,
      mineError: mine.ok ? null : errorCopy(mine.message, 'Your own stories could not be loaded.'),
      others: feed.users.filter((u) => u.stories.length > 0),
    });
  }, []);

  useEffect(() => { if (!signedOut) void load(); return () => { revision.current++; }; }, [load, signedOut]);

  // The detail owner upserts story_views. The feed ring changes only after
  // the same account and author receive an acknowledgement for this item.
  const recordView = useCallback(async (id: string) => {
    if (!author || !isCurrent()) return false;
    const request = revision.current;
    const current = () => request === revision.current && isCurrent();
    const result = await getStory(id, author, current);
    if (!current()) return false;
    const removed = !result.ok && result.unavailable;
    if (!removed && (!result.ok || result.story.viewedByMe !== true)) return false;
    setState(previous => {
      if (previous.kind !== 'ready') return previous;
      const others = previous.others.map(user => {
        if (user.userId !== author) return user;
        const stories = removed ? user.stories.filter(s => s.id !== id)
          : user.stories.map(s => s.id === id ? { ...s, viewedByMe: true } : s);
        return { ...user, stories, hasUnviewed: stories.some(s => !s.viewedByMe) };
      }).filter(user => user.stories.length > 0);
      return { ...previous, others };
    });
    return !removed;
  }, [author, isCurrent]);

  const openMine = () => {
    if (state.kind !== 'ready') return;
    if (state.mineError) { void load(); return; }
    if (state.mine && state.mine.stories.length > 0) setAuthor(state.mine.userId);
    else setComposerOpen(true);
  };

  const mine = state.kind === 'ready' ? state.mine : null;
  const live = mine?.stories.length ?? 0;
  const latest = live > 0 ? mine!.stories[live - 1]!.media_url : null; // your own: nobody else's story is shown before it is opened
  const title = <TiltHeading accent="Stories" size={56} accentColor={brand.strong} style={s.title} />;

  return (
    <View style={s.screen}>
      <View style={[s.topBar, { paddingTop: insets.top + 8 }]}>
        <Pressable onPress={() => returnToPreviousScreen('/(tabs)/passport')} hitSlop={8} accessibilityRole="button" accessibilityLabel="Go back" style={({ pressed }) => [sheet.close, pressed && s.pressed]}>
          <ArrowLeft size={22} strokeWidth={2.3} color={brand.ink} />
        </Pressable>
        {signedOut ? null : <Pressable onPress={() => setComposerOpen(true)} hitSlop={8} accessibilityRole="button" accessibilityLabel="Post a story" testID="stories-new" style={({ pressed }) => [sheet.close, s.new, pressed && s.pressed]}>
          <Plus size={23} strokeWidth={2.5} color={brand.ink} />
        </Pressable>}
      </View>

      {signedOut ? (
        <View style={s.list} testID="stories-signed-out">
          {title}
          <Text style={s.big}>Sign in to see stories</Text>
          <Pressable onPress={() => { setPostAuthRedirect('/stories'); router.replace('/(auth)/sign-in'); }} style={({ pressed }) => [sheet.main, s.retry, pressed && s.pressed]} accessibilityRole="button" accessibilityLabel="Sign in"><Text style={sheet.mainText}>Sign in</Text></Pressable>
        </View>
      ) : state.kind === 'loading' ? (
        <View style={s.list} accessible accessibilityLabel="Loading stories" accessibilityState={{ busy: true }}>
          {title}
          <ShimmerBox height={MINE} borderRadius={corner.card} />
          <View style={[s.pair, s.waiting]}>{[0, 1].map(n => <View key={n} style={s.cell}><ShimmerBox height={TALL} borderRadius={corner.tile} /></View>)}</View>
        </View>
      ) : state.kind === 'disabled' ? (
        <View style={s.list} testID="stories-disabled">
          <TiltHeading accent="Stories" size={56} accentColor={brand.strong} style={s.title} />
          <Text style={s.big}>Stories are not available yet</Text>
        </View>
      ) : state.kind === 'error' ? (
        <View style={s.list} testID="stories-error">
          <TiltHeading accent="Stories" size={56} accentColor={brand.strong} style={s.title} />
          <Text style={s.big}>{state.message}</Text>
          <Pressable onPress={load} style={({ pressed }) => [sheet.main, s.retry, pressed && s.pressed]} accessibilityRole="button" testID="stories-retry"><Text style={sheet.mainText}>Try again</Text></Pressable>
        </View>
      ) : (
        <FlatList
          key={oneByOne ? 'one' : 'two'}
          data={state.others}
          keyExtractor={(u) => u.userId}
          numColumns={oneByOne ? 1 : 2}
          columnWrapperStyle={oneByOne ? undefined : s.pair}
          contentContainerStyle={[s.list, { paddingBottom: insets.bottom + 32 }]}
          ListHeaderComponent={(
            <View>
              <TiltHeading accent="Stories" size={56} accentColor={brand.strong} style={s.title} />
              <ImagePressable style={({ pressed }) => pressed && s.pressed} onPress={openMine} accessibilityRole="button" testID="stories-mine">
                <MediaTile uri={isVideoRef(latest) ? derivedVideoPosterRef(latest) : latest} bare pixels={900} style={s.mine}>
                  <View style={s.mineBody}>
                    <View style={s.mineTop}>
                      <IconTicket icon={state.mineError ? RotateCcw : live > 0 ? Play : Plus} width={84} />
                      <View style={[s.mineRing, live > 0 && s.mineRingOn]}>
                        <AvatarImage uri={state.mine?.avatarUrl ?? null} user={state.mine && { name: state.mine.name, handle: state.mine.handle }} size={avatar.s56} />
                      </View>
                    </View>
                    <View>
                      <Text style={s.mineName}>Your story</Text>
                      <Text style={s.mineText}>
                        {state.mineError ? `${state.mineError} Tap to retry.` : (state.mine && state.mine.stories.length > 0
                          ? `${state.mine.stories.length} live · tap to view, react to viewers or save to a highlight`
                          : 'Tap to post a story')}
                      </Text>
                    </View>
                  </View>
                </MediaTile>
              </ImagePressable>
              <Text accessibilityRole="header" style={s.section}>From people you follow and travel with</Text>
              {state.others.length > 0 && <Text style={s.caption}>When you watch a story, its author can see your profile in the viewer list.</Text>}
            </View>
          )}
          ListEmptyComponent={(
            <View style={s.empty} testID="stories-empty">
              <Text style={s.emptyText}>No stories to see right now.</Text>
            </View>
          )}
          renderItem={({ item }) => (
            <Pressable style={({ pressed }) => [oneByOne ? s.whole : s.cell, s.person, !item.hasUnviewed && s.personSeen, pressed && s.pressed]} onPress={() => setAuthor(item.userId)} accessibilityRole="button" testID={`stories-user-${item.userId}`}
              accessibilityLabel={`${primaryIdentityText({ name: item.name, handle: item.handle })}, ${item.stories.length === 1 ? '1 story' : item.stories.length + ' stories'}, ${item.hasUnviewed ? 'unseen' : 'all seen'}`}
              accessibilityHint="The author can see your profile in the viewer list.">
              <View style={[s.ring, item.hasUnviewed ? s.ringOn : s.ringOff]}>
                <AvatarImage uri={item.avatarUrl} user={{ name: primaryIdentityText({ name: item.name, handle: item.handle }) }} size={avatar.s96} />
              </View>
              <View>
                <Text style={[s.name, !item.hasUnviewed && s.nameSeen]} numberOfLines={2}>{primaryIdentityText({ name: item.name, handle: item.handle })}</Text>
                <Text style={[s.count, !item.hasUnviewed && s.countSeen]}>{item.stories.length === 1 ? '1 story' : `${item.stories.length} stories`}</Text>
              </View>
            </Pressable>
          )}
        />
      )}

      <StoryViewer visible={viewing !== null} feedUser={viewing} onClose={() => setAuthor(null)}
        onStoryViewed={active && !composerOpen && viewing !== null && state.kind === 'ready' && viewing !== state.mine ? recordView : undefined} />
      <StoryComposer visible={composerOpen} onCheckLater={() => { void load(); }} onClose={() => setComposerOpen(false)} onPosted={() => { setComposerOpen(false); void load(); }} />
    </View>
  );
}

const MINE = 236, TALL = 248;
const COLUMN = { width: '100%', maxWidth: layout.maxWidth, alignSelf: 'center' } as const;

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: brand.paper },
  topBar: { ...COLUMN, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingBottom: 4 },
  new: { backgroundColor: brand.orange },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
  list: { ...COLUMN, paddingHorizontal: 20, paddingTop: 6 },
  title: { marginBottom: 20 },
  big: { ...voice.section, color: brand.ink, marginTop: 4 },
  retry: { alignSelf: 'flex-start', marginTop: 22 },
  waiting: { flexDirection: 'row', marginTop: 34 },
  mine: { minHeight: MINE, borderRadius: corner.card },
  mineBody: { flex: 1, justifyContent: 'space-between', gap: 24, padding: 20 },
  mineTop: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between' },
  mineRing: { padding: 3, borderRadius: 36, backgroundColor: brand.paper },
  mineRingOn: { backgroundColor: brand.orange },
  mineName: { ...displayText(36), color: brand.paper },
  mineText: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.paper, marginTop: 4 },
  section: { ...voice.section, color: brand.ink, marginTop: 34 },
  caption: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary, marginTop: 6 },
  // Two in a row, and the last one alone keeps its half.
  pair: { gap: 10, marginTop: 14 },
  cell: { flexGrow: 1, flexShrink: 1, flexBasis: 0, maxWidth: '49%' },
  whole: { width: '100%', marginTop: 14 },
  /** Unseen stands on ink with an orange ring; seen steps back. */
  person: { minHeight: TALL, borderRadius: corner.tile, backgroundColor: brand.ink, padding: 16, gap: 24, justifyContent: 'space-between' },
  personSeen: { backgroundColor: brand.soft },
  ring: { alignSelf: 'flex-start', padding: 4, borderRadius: 60, borderWidth: 4 },
  ringOn: { borderColor: brand.orange },
  ringOff: { borderColor: '#C9CAD1' },
  name: { ...voice.card, color: brand.paper },
  nameSeen: { color: brand.ink },
  count: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.15, color: brand.onInk, marginTop: 3, fontVariant: ['tabular-nums'] },
  countSeen: { color: brand.secondary },
  empty: { marginTop: 14, borderRadius: corner.tile, backgroundColor: brand.soft, padding: 20, minHeight: 130, justifyContent: 'flex-end' },
  emptyText: { ...voice.card, color: brand.ink },
});
