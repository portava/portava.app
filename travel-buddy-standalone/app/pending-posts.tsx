/**
 * Pending Posts Screen
 *
 * Shows the authenticated user's posts that are waiting to be published
 * (pending_location_exit, pending_delay, pending_safety_review) and, below them,
 * the posts they cancelled.
 *
 * For each waiting post the user can:
 *   • Release now — publishes it at once, without the name of the place
 *   • Make private — saves it on the profile, visible to the author only
 *   • Cancel — it is not published, and moves to the cancelled posts
 * A cancelled post can be edited, posted again and deleted. A post under review
 * can only be deleted: whether it goes out is not its author's decision.
 *
 * Geofence exit detection is handled by the background task registered in
 * useGeofenceMonitor (app/(tabs)/_layout.tsx) — no on-screen polling needed.
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context'; // React Native's own keeps clear of the clock on an iPhone only
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import { useReadAfterLeaving } from '../src/hooks/useRefreshOnReturn.ts';
import { CalendarClock, Clock, Hand, Hourglass, Lock, MapPin, Pencil, ShieldCheck, Trash2, X, XCircle, Zap, type LucideIcon } from 'lucide-react-native';
import { layout } from '../src/theme/tokens';
import { brand, corner, voice } from '../src/theme/brand.ts';
import { ArchiveEmpty, ArchiveHead } from '../src/components/ArchiveWall.tsx';
import { choice } from '../src/components/ui/formKit.tsx';
import { EmptyState } from '../src/components/ui/EmptyState.tsx';
import { ShimmerBox } from '../src/components/ui/ShimmerBox.tsx';
import {
  getPendingPosts,
  deletePost,
  publishWithoutLocation,
  cancelDelayedPublish,
  makePostPrivate,
  postAgainAfterLeaving,
  type PendingPostRow,
  type PostResult,
} from '../src/services/posts';
import {
  CANCEL_TEXT, canWaitAgain, decisionNeeded, DECISION_TEXT, phoneCannotTellExit, postAgainText, releaseNowText, UNDER_REVIEW_TEXT,
} from '../src/lib/postsWaitingForAuthor';
import { useNavBarScrollHandler } from '../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../src/hooks/useNavBarCollapse'; import { errorCopy, UNCONFIRMED_CHANGE } from '../src/lib/errorCopy'; import { TryAgain } from '../src/components/ui/TryAgain';

function statusLabel(post: PendingPostRow): string {
  switch (post.postStatus) {
    case 'pending_location_exit': return 'Waiting to leave';
    case 'pending_delay':
      if (post.publishEligibleAt) {
        const d = new Date(post.publishEligibleAt);
        const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        return `Publishing ${d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}, ${time}`;
      }
      return 'Pending delay';
    case 'pending_safety_review': return 'Under review';
    case 'canceled': return 'Cancelled';
    default: return post.postStatus ?? 'Pending';
  }
}

/** Its place cannot be watched, and the time was not chosen by the author. */
const waitsForATime = (post: PendingPostRow) =>
  post.postStatus === 'pending_delay' && post.publishAfterExit === false && post.locationPrivacyMode !== 'delayed_until_time';

function statusIcon(post: PendingPostRow): LucideIcon {
  switch (post.postStatus) {
    case 'pending_location_exit': return MapPin;
    case 'pending_delay': return CalendarClock;
    case 'pending_safety_review': return ShieldCheck;
    case 'canceled': return XCircle;
    default: return Clock;
  }
}

/** Orange waits for its author, ink goes out by itself, and what its author cannot send now lies on a light ground. */
const GROUND = {
  needed: { card: brand.orange, words: brand.ink, quiet: brand.ink, pill: brand.ink, pillWords: brand.paper, main: brand.ink, mainWords: brand.paper, other: 'rgba(255,255,255,0.42)', otherWords: brand.ink },
  waiting: { card: brand.ink, words: brand.paper, quiet: brand.onInk, pill: brand.orange, pillWords: brand.ink, main: brand.paper, mainWords: brand.ink, other: brand.inkLine, otherWords: brand.paper },
  held: { card: brand.soft, words: brand.ink, quiet: brand.secondary, pill: brand.paper, pillWords: brand.ink, main: brand.ink, mainWords: brand.paper, other: brand.paper, otherWords: brand.ink },
} as const;

interface PostCardProps {
  post: PendingPostRow;
  /** It will never go out by itself, and why. */
  needed: 'place' | 'time' | null;
  onReleaseNow: () => void;
  onCancel: () => void;
  onMakePrivate: () => void;
  onPostAgain: () => void;
  onDelete: () => void;
}

function PendingPostCard({ post, needed, onReleaseNow, onCancel, onMakePrivate, onPostAgain, onDelete }: PostCardProps) {
  const underReview = post.postStatus === 'pending_safety_review';
  const canceled = post.postStatus === 'canceled';
  const preview = post.content.replace(/^\[[^\]]+\]\s*/, '').slice(0, 120);
  const look = GROUND[needed ? 'needed' : underReview || canceled ? 'held' : 'waiting'];
  const Status = needed ? Hand : statusIcon(post);
  /** A button inside a card that opens the post: its press stays with it. */
  const action = (label: string, Icon: LucideIcon, act: () => void, main = false) => (
    <Pressable accessibilityRole="button" style={({ pressed }) => [s.actionBtn, { backgroundColor: main ? look.main : look.other }, pressed && choice.pressed]} onPress={(e) => { e.stopPropagation?.(); act(); }}>
      <Icon size={18} strokeWidth={2.3} color={main ? look.mainWords : look.otherWords} />
      <Text style={[s.actionBtnText, { color: main ? look.mainWords : look.otherWords }]}>{label}</Text>
    </Pressable>
  );
  return (
    <Pressable
      style={({ pressed }) => [s.card, { backgroundColor: look.card }, pressed && { opacity: 0.9 }]}
      onPress={() => router.push(`/post/${post.id}` as any)}
      accessible={false}
    >
      <View style={[s.statusChip, { backgroundColor: look.pill }]}>
        <Status size={17} strokeWidth={2.3} color={look.pillWords} />
        <Text style={[s.statusText, { color: look.pillWords }]}>{needed ? 'Waiting for you' : statusLabel(post)}</Text>
      </View>

      {preview.length > 0 && (
        <Text style={[s.preview, { color: look.words }]} numberOfLines={3}>{preview}</Text>
      )}

      {(post.locationName || post.locationCity) && (
        <View style={s.locRow}>
          <MapPin size={17} strokeWidth={2.3} color={look.words} />
          <Text style={[s.locText, { color: look.words }]}>
            {post.locationName ?? post.locationCity}
            {post.locationCity && post.locationName ? ` · ${post.locationCity}` : ''}
          </Text>
        </View>
      )}

      {needed && <Text style={[s.decision, { color: look.words }]}>{DECISION_TEXT[needed]}</Text>}
      {underReview && <Text style={[s.decision, { color: look.words }]}>{UNDER_REVIEW_TEXT}</Text>}
      {!needed && waitsForATime(post) && <Text style={[s.decision, { color: look.quiet }]}>We can't tell when you leave this place, so this post waits 24 hours.</Text>}

      <View style={s.actions}>
        {canceled && <>
          {action('Post again', Zap, onPostAgain, true)}
          {action('Edit', Pencil, () => router.push(`/post/edit/${post.id}` as any))}
        </>}
        {!underReview && !canceled && <>
          {action('Release now', Zap, onReleaseNow, true)}
          {action('Make private', Lock, onMakePrivate)}
        </>}
        {underReview || canceled ? action('Delete', Trash2, onDelete) : action('Cancel', X, onCancel)}
      </View>
    </Pressable>
  );
}

/**
 * Why it did not happen, in the server's words where it gave any. Without an answer it may have happened.
 * A refusal is final. Anything else may pass, so it can be tried again from here: the post may have left the
 * list although something is still to be done ("published, but its place could not be removed yet").
 */
function sayWhy(failed: string, result: PostResult<unknown>, again: () => Promise<void>) {
  const lost = result.errorKind === 'network_unreachable';
  Alert.alert(lost ? 'Not confirmed' : failed, lost ? UNCONFIRMED_CHANGE : errorCopy(result.message, 'Please try again.'),
    lost || result.errorKind === 'db_error' ? [{ text: 'OK', style: 'cancel' }, { text: 'Try again', onPress: again }] : [{ text: 'OK' }]);
}

export default function PendingPostsScreen() {
  const [posts, setPosts] = useState<PendingPostRow[]>([]);
  /** Cancelled by their author. Null: they could not be read. */
  const [canceled, setCanceled] = useState<PendingPostRow[] | null>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cannotTellExit, setCannotTellExit] = useState(false);

  const navBarScrollHandler = useNavBarScrollHandler();

  const load = useCallback(async () => {
    const [result, blind] = await Promise.all([getPendingPosts(), phoneCannotTellExit()]);
    setCannotTellExit(blind);
    if (result.ok && result.data) {
      setPosts(result.data);
      setCanceled(result.canceled === undefined ? [] : result.canceled);
      setError(null);
    } else {
      setError(errorCopy(result.message, 'Your pending posts could not be loaded.'));
    }
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => { load(); }, [load]);
  useReadAfterLeaving(load);

  async function handleMakePrivate(post: PendingPostRow) {
    Alert.alert(
      'Make post private?',
      "The post will be saved to your profile but visible only to you.",
      [
        { text: 'Keep', style: 'cancel' },
        {
          text: 'Make private',
          style: 'default',
          onPress: async () => {
            const result = await makePostPrivate(post.id);
            if (result.ok) {
              setPosts((prev) => prev.filter((p) => p.id !== post.id));
              return;
            }
            // Somebody who wanted it private must know where it stands: read what is still waiting, and say that.
            const now = await getPendingPosts();
            if (now.ok && now.data) { setPosts(now.data); setCanceled(now.canceled === undefined ? [] : now.canceled); }
            const held = now.data?.find((p) => p.id === post.id);
            if (!now.ok || !now.data) {
              Alert.alert('Not confirmed', 'We could not check whether this post is private now. Open this page again when you are online.');
            } else if (held?.postStatus === 'pending_safety_review') {
              Alert.alert('Not made private', UNDER_REVIEW_TEXT);
            } else if (held) {
              Alert.alert('Not made private', 'This post could not be made private. It has not been published: it is still waiting here.');
            } else {
              Alert.alert('No longer waiting', 'This post is not waiting any more and may already be published. Look for it on your profile.');
            }
          },
        },
      ],
    );
  }

  /** Ask, do it, and show where the post stands now; after a failure too, because somebody else may have decided. */
  function askFirst(title: string, text: string, stay: string, ways: Array<{ label: string; destructive?: true; act: () => Promise<PostResult<unknown>>; failed: string; done?: () => void }>) {
    Alert.alert(title, text, [
      { text: stay, style: 'cancel' as const },
      ...ways.map(({ label, destructive, act, failed, done }) => {
        const go = async (): Promise<void> => {
          const result = await act();
          if (result.ok) done?.();
          else sayWhy(failed, result, go);
          await load();
        };
        return { text: label, style: destructive ? 'destructive' as const : 'default' as const, onPress: go };
      }),
    ]);
  }

  const gone = (id: string) => () => {
    setPosts((prev) => prev.filter((p) => p.id !== id));
    setCanceled((prev) => prev && prev.filter((p) => p.id !== id));
  };

  function handleReleaseNow(post: PendingPostRow) {
    askFirst('Release now?', releaseNowText(post), 'Keep waiting', [
      { label: 'Release now', act: () => publishWithoutLocation(post.id), failed: 'Could not publish', done: gone(post.id) },
    ]);
  }

  function handleCancel(post: PendingPostRow) {
    askFirst('Cancel this post?', CANCEL_TEXT, 'Keep', [
      { label: 'Cancel post', destructive: true, act: () => cancelDelayedPublish(post.id), failed: 'Could not cancel', done: gone(post.id) },
    ]);
  }

  function handlePostAgain(post: PendingPostRow) {
    askFirst('Post again?', postAgainText(post, cannotTellExit), 'Not now', [
      ...(canWaitAgain(post, cannotTellExit) ? [{ label: 'After I leave', act: () => postAgainAfterLeaving(post.id), failed: 'Could not post it again' }] : []),
      { label: 'Post now', act: () => publishWithoutLocation(post.id), failed: 'Could not post it again', done: gone(post.id) },
    ]);
  }

  function handleDelete(post: PendingPostRow) {
    askFirst('Delete post?', 'This cannot be undone.', 'Keep', [
      { label: 'Delete', destructive: true, act: () => deletePost(post.id), failed: 'Could not delete', done: gone(post.id) },
    ]);
  }

  const head = <ArchiveHead lead="Pending" accent="Posts" backLabel="Back" onBack={() => returnToPreviousScreen('/(tabs)/passport')} />;

  if (loading) {
    return (
      <SafeAreaView style={s.root}>
        <View style={s.page}>
          {head}
          <View style={s.waiting} accessible accessibilityLabel="Loading your pending posts" accessibilityState={{ busy: true }}>
            <ShimmerBox height={230} borderRadius={corner.card} />
            <ShimmerBox height={230} borderRadius={corner.card} />
          </View>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={s.root}>
      {error ? (
        <View style={s.page}>
          {head}
          <View style={s.problem}>
            <Text style={s.errorText}>{error}</Text>
            <View style={s.again}><TryAgain onPress={() => { setLoading(true); load(); }} /></View>
          </View>
        </View>
      ) : posts.length === 0 && canceled?.length === 0 ? (
        <View style={s.page}>
          {head}
          <ArchiveEmpty><EmptyState icon={Hourglass} title="No pending posts" description="Posts waiting to share will appear here." /></ArchiveEmpty>
        </View>
      ) : (
        <FlatList
          data={[...posts, ...(canceled ?? [])]}
          keyExtractor={(p) => p.id}
          contentContainerStyle={s.page}
          ListHeaderComponent={<View style={s.head}>{head}</View>}
          renderItem={({ item }) => (
            <>
              {item === canceled?.[0] && (
                <View style={s.section}>
                  <Text style={s.sectionTitle} accessibilityRole="header">Cancelled</Text>
                  <Text style={s.sectionText}>Only you can see these.</Text>
                </View>
              )}
              <PendingPostCard
                post={item}
                needed={decisionNeeded(item, cannotTellExit)}
                onReleaseNow={() => handleReleaseNow(item)}
                onMakePrivate={() => handleMakePrivate(item)}
                onCancel={() => handleCancel(item)}
                onPostAgain={() => handlePostAgain(item)}
                onDelete={() => handleDelete(item)}
              />
            </>
          )}
          onScroll={navBarScrollHandler}
          scrollEventThrottle={16}
          ListFooterComponent={<>
            {canceled === null && (
              <View style={s.problem}>
                <Text style={s.errorText}>Your cancelled posts could not be loaded.</Text>
                <View style={s.again}><TryAgain onPress={load} /></View>
              </View>
            )}
            <NavBarFiller />
          </>}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => { setRefreshing(true); load(); }}
              tintColor={brand.ink}
            />
          }
        />
      )}
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  page: { width: '100%', maxWidth: layout.maxWidth, alignSelf: 'center', paddingHorizontal: 20, paddingBottom: 24 },
  head: { paddingBottom: 26 },
  waiting: { gap: 12, paddingTop: 26 },
  again: { alignSelf: 'flex-start' },
  problem: { alignItems: 'flex-start', gap: 18, paddingTop: 26 },
  errorText: { ...voice.card, fontWeight: '700', color: brand.ink },
  section: { gap: 2, paddingTop: 26, paddingBottom: 16 },
  sectionTitle: { ...voice.section, color: brand.ink },
  sectionText: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.secondary },
  card: { borderRadius: corner.card, padding: 20, gap: 14, marginBottom: 12 },
  statusChip: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 20, paddingHorizontal: 14, paddingVertical: 9 },
  statusText: { fontSize: 15, lineHeight: 19, fontWeight: '800', letterSpacing: -0.3, fontVariant: ['tabular-nums'], flexShrink: 1 },
  preview: { fontSize: 25, lineHeight: 29, fontWeight: '800', letterSpacing: -0.8 },
  locRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  locText: { flex: 1, fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25 },
  decision: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
  actionBtn: { flexGrow: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, minHeight: 48, borderRadius: 24, paddingHorizontal: 15, paddingVertical: 12 },
  actionBtnText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.3 },
});
