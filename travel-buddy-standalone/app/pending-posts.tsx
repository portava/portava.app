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
  ActivityIndicator,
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
import { ArrowLeft, Clock, MapPin, Pencil, Trash2, XCircle, Zap } from 'lucide-react-native';
import { color, space, radius, type as t } from '../src/theme/tokens';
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
        const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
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

function statusColor(post: PendingPostRow): string {
  switch (post.postStatus) {
    case 'pending_location_exit': return color.deep;
    case 'pending_delay': return '#8B5CF6';
    case 'pending_safety_review': return color.warn;
    default: return color.mute;
  }
}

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
  return (
    <Pressable
      style={({ pressed }) => [s.card, pressed && { opacity: 0.88 }]}
      onPress={() => router.push(`/post/${post.id}` as any)}
      accessible={false}
    >
      <View style={s.cardHeader}>
        <View style={[s.statusChip, { backgroundColor: statusColor(post) + '18' }]}>
          <Clock size={12} color={statusColor(post)} />
          <Text style={[s.statusText, { color: statusColor(post) }]}>{needed ? 'Waiting for you' : statusLabel(post)}</Text>
        </View>
      </View>

      {preview.length > 0 && (
        <Text style={s.preview} numberOfLines={2}>{preview}</Text>
      )}

      {(post.locationName || post.locationCity) && (
        <View style={s.locRow}>
          <MapPin size={12} color={color.mute} />
          <Text style={s.locText}>
            {post.locationName ?? post.locationCity}
            {post.locationCity && post.locationName ? ` · ${post.locationCity}` : ''}
          </Text>
        </View>
      )}

      {needed && <Text style={s.decision}>{DECISION_TEXT[needed]}</Text>}
      {underReview && <Text style={s.decision}>{UNDER_REVIEW_TEXT}</Text>}
      {!needed && waitsForATime(post) && <Text style={s.locText}>We can't tell when you leave this place, so this post waits 24 hours.</Text>}

      <View style={s.actions}>
        {canceled && <><Pressable style={s.actionBtn} accessibilityRole="button" onPress={(e) => { e.stopPropagation?.(); onPostAgain(); }}>
          <Zap size={14} color={color.deep} />
          <Text style={s.actionBtnText}>Post again</Text>
        </Pressable>
        <Pressable style={s.actionBtn} accessibilityRole="button" onPress={(e) => { e.stopPropagation?.(); router.push(`/post/edit/${post.id}` as any); }}>
          <Pencil size={14} color={color.deep} />
          <Text style={s.actionBtnText}>Edit</Text>
        </Pressable></>}
        {!underReview && !canceled && <><Pressable accessibilityRole="button" style={s.actionBtn} onPress={(e) => { e.stopPropagation?.(); onReleaseNow(); }}>
          <Zap size={14} color={color.deep} />
          <Text style={s.actionBtnText}>Release now</Text>
        </Pressable>
        <Pressable accessibilityRole="button" style={[s.actionBtn, s.privateBtn]} onPress={(e) => { e.stopPropagation?.(); onMakePrivate(); }}>
          <XCircle size={14} color={color.mute} />
          <Text style={[s.actionBtnText, { color: color.mute }]}>Make private</Text>
        </Pressable></>}
        {underReview || canceled ? <Pressable style={[s.actionBtn, s.cancelBtn]} accessibilityRole="button" onPress={(e) => { e.stopPropagation?.(); onDelete(); }}>
          <Trash2 size={14} color={color.signal} />
          <Text style={[s.actionBtnText, { color: color.signal }]}>Delete</Text>
        </Pressable> : <Pressable accessibilityRole="button" style={[s.actionBtn, s.cancelBtn]} onPress={(e) => { e.stopPropagation?.(); onCancel(); }}>
          <XCircle size={14} color={color.signal} />
          <Text style={[s.actionBtnText, { color: color.signal }]}>Cancel</Text>
        </Pressable>}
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

  if (loading) {
    return (
      <SafeAreaView style={s.root}>
        <View style={s.header}>
          <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => returnToPreviousScreen('/(tabs)/passport')} hitSlop={8} style={s.back}>
            <ArrowLeft size={20} color={color.ink} />
          </Pressable>
          <Text style={s.title}>Pending Posts</Text>
        </View>
        <View style={s.center}>
          <ActivityIndicator color={color.deep} />
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={s.root}>
      <View style={s.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => returnToPreviousScreen('/(tabs)/passport')} hitSlop={8} style={s.back}>
          <ArrowLeft size={20} color={color.ink} />
        </Pressable>
        <Text style={s.title}>Pending Posts</Text>
      </View>

      {error ? (
        <View style={s.center}>
          <Text style={s.errorText}>{error}</Text>
          <TryAgain onPress={() => { setLoading(true); load(); }} />
        </View>
      ) : posts.length === 0 && canceled?.length === 0 ? (
        <View style={s.center}>
          <Clock size={40} color={color.haze} />
          <Text style={s.emptyTitle}>No pending posts</Text>
          <Text style={s.emptySub}>Posts waiting to share will appear here.</Text>
        </View>
      ) : (
        <FlatList
          data={[...posts, ...(canceled ?? [])]}
          keyExtractor={(p) => p.id}
          contentContainerStyle={s.list}
          renderItem={({ item }) => (
            <>
              {item === canceled?.[0] && (
                <View style={s.section}>
                  <Text style={s.sectionTitle} accessibilityRole="header">Cancelled</Text>
                  <Text style={s.locText}>Only you can see these.</Text>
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
              <View style={s.section}>
                <Text style={s.errorText}>Your cancelled posts could not be loaded.</Text>
                <TryAgain onPress={load} />
              </View>
            )}
            <NavBarFiller />
          </>}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => { setRefreshing(true); load(); }}
              tintColor={color.deep}
            />
          }
        />
      )}
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.paper },
  header: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    paddingHorizontal: space.lg, paddingVertical: 14,
    borderBottomWidth: 1, borderBottomColor: color.haze,
  },
  back: { padding: 4 },
  title: { ...t.heading, color: color.ink },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: space.xl },
  errorText: { ...t.body, color: color.signal, textAlign: 'center' },
  emptyTitle: { ...t.bodyStrong, color: color.ink, fontSize: 15 },
  emptySub: { ...t.small, color: color.mute, textAlign: 'center' },
  list: { padding: space.md, gap: space.md },
  section: { gap: 2, paddingTop: space.sm, paddingBottom: space.md },
  sectionTitle: { ...t.bodyStrong, color: color.ink },
  card: {
    backgroundColor: color.paperRaised,
    borderRadius: radius.lg,
    padding: space.md,
    borderWidth: 1,
    borderColor: color.haze,
    gap: 10,
  },
  cardHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  statusChip: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.pill,
  },
  statusText: { ...t.small, fontWeight: '700', fontSize: 11 },
  preview: { ...t.body, color: color.ink, fontSize: 14 },
  locRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  decision: { ...t.small, color: color.ink },
  locText: { ...t.small, color: color.mute },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
  actionBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    paddingHorizontal: 12, paddingVertical: 8,
    borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze,
    backgroundColor: color.paper,
  },
  cancelBtn: { borderColor: color.signal + '40' },
  privateBtn: { borderColor: color.mute + '40' },
  actionBtnText: { ...t.small, fontWeight: '700', color: color.deep },
});
