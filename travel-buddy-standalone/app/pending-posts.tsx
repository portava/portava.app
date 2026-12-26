/**
 * Pending Posts Screen
 *
 * Shows the authenticated user's posts that are waiting to be published
 * (pending_location_exit, pending_delay, pending_safety_review).
 *
 * For each post the user can:
 *   • Release now — strips the geotag and publishes immediately
 *   • Make private — saves it on the profile, visible to the author only
 *   • Cancel — cancels the delayed publish, leaving the post as a draft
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
import { router } from 'expo-router';
import { useReadAfterLeaving } from '../src/hooks/useRefreshOnReturn.ts';
import { Clock, MapPin, XCircle, Zap } from 'lucide-react-native'; import { ArrowLeft } from '../src/components/icons/directional';
import { color, space, radius, type as t } from '../src/theme/tokens';
import {
  getPendingPosts,
  publishWithoutLocation,
  cancelDelayedPublish,
  makePostPrivate,
  type PendingPostRow,
} from '../src/services/posts';
import { decisionNeeded, DECISION_TEXT, phoneCannotTellExit } from '../src/lib/postsWaitingForAuthor';
import { useNavBarScrollHandler } from '../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../src/hooks/useNavBarCollapse'; import { errorCopy } from '../src/lib/errorCopy'; import { TryAgain } from '../src/components/ui/TryAgain'; import { codeText, formatDate, formatTime, joinDateTime, tr } from '../src/i18n/index.ts';

function statusLabel(post: PendingPostRow): string {
  switch (post.postStatus) {
    case 'pending_location_exit': return tr('posts.waitingToLeave');
    case 'pending_delay':
      if (post.publishEligibleAt) {
        const d = new Date(post.publishEligibleAt);
        const time = formatTime(d, { hour: '2-digit', minute: '2-digit' });
        return tr('posts.publishingAt', { time: joinDateTime(formatDate(d, { weekday: 'short', day: 'numeric', month: 'short' }), time) });
      }
      return tr('posts.pendingDelay');
    case 'pending_safety_review': return tr('posts.underReview');
    default: return post.postStatus ? codeText(post.postStatus) : tr('posts.pending');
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
}

function PendingPostCard({ post, needed, onReleaseNow, onCancel, onMakePrivate }: PostCardProps) {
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
          <Text style={[s.statusText, { color: statusColor(post) }]}>{needed ? tr('posts.waitingForYou') : statusLabel(post)}</Text>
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
      {!needed && waitsForATime(post) && <Text style={s.locText}>{tr('posts.cantTellWhenLeavePostWaits')}</Text>}

      <View style={s.actions}>
        {post.postStatus !== 'pending_safety_review' && <><Pressable style={s.actionBtn} onPress={(e) => { e.stopPropagation?.(); onReleaseNow(); }}>
          <Zap size={14} color={color.deep} />
          <Text style={s.actionBtnText}>{tr('posts.releaseNow')}</Text>
        </Pressable>
        <Pressable style={[s.actionBtn, s.privateBtn]} onPress={(e) => { e.stopPropagation?.(); onMakePrivate(); }}>
          <XCircle size={14} color={color.mute} />
          <Text style={[s.actionBtnText, { color: color.mute }]}>{tr('posts.makePrivate')}</Text>
        </Pressable></>}
        <Pressable style={[s.actionBtn, s.cancelBtn]} onPress={(e) => { e.stopPropagation?.(); onCancel(); }}>
          <XCircle size={14} color={color.signal} />
          <Text style={[s.actionBtnText, { color: color.signal }]}>{tr('common.cancel')}</Text>
        </Pressable>
      </View>
    </Pressable>
  );
}

export default function PendingPostsScreen() {
  const [posts, setPosts] = useState<PendingPostRow[]>([]);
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
      setError(null);
    } else {
      setError(errorCopy(result.message, tr('posts.couldNotLoadPendingPosts')));
    }
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => { load(); }, [load]);
  useReadAfterLeaving(load);

  async function handleMakePrivate(post: PendingPostRow) {
    Alert.alert(
      tr('posts.makePostPrivate'),
      tr('posts.thePostWillSavedProfileButVisible'),
      [
        { text: tr('posts.keep'), style: 'cancel' },
        {
          text: tr('posts.makePrivate'),
          style: 'default',
          onPress: async () => {
            const result = await makePostPrivate(post.id);
            if (result.ok) {
              setPosts((prev) => prev.filter((p) => p.id !== post.id));
              return;
            }
            // Somebody who wanted it private must know where it stands: read what is still waiting, and say that.
            const now = await getPendingPosts();
            if (now.ok && now.data) setPosts(now.data);
            if (!now.ok || !now.data) {
              Alert.alert(tr('posts.notConfirmed'), tr('posts.couldNotCheckPrivate'));
            } else if (now.data.some((p) => p.id === post.id)) {
              Alert.alert(tr('posts.notMadePrivate'), tr('posts.notMadePrivateStillWaiting'));
            } else {
              Alert.alert(tr('posts.noLongerWaiting'), tr('posts.noLongerWaitingLookProfile'));
            }
          },
        },
      ],
    );
  }

  async function handleReleaseNow(post: PendingPostRow) {
    Alert.alert(
      tr('posts.releaseNow2'),
      tr('posts.yourPostWillGoPublicImmediatelyWithout'),
      [
        { text: tr('posts.keepWaiting'), style: 'cancel' },
        {
          text: tr('posts.releaseNow'),
          style: 'default',
          onPress: async () => {
            const result = await publishWithoutLocation(post.id);
            if (result.ok) {
              setPosts((prev) => prev.filter((p) => p.id !== post.id));
            } else {
              Alert.alert(tr('common.error'), errorCopy(result.message, tr('posts.couldNotPublish')));
            }
          },
        },
      ],
    );
  }

  async function handleCancel(post: PendingPostRow) {
    Alert.alert(
      tr('posts.cancelThisPost'),
      tr('posts.thePostWontPublishedCanStillEdit'),
      [
        { text: tr('posts.keep'), style: 'cancel' },
        {
          text: tr('posts.cancelPost'),
          style: 'destructive',
          onPress: async () => {
            const result = await cancelDelayedPublish(post.id);
            if (result.ok) {
              setPosts((prev) => prev.filter((p) => p.id !== post.id));
            } else {
              Alert.alert(tr('common.error'), errorCopy(result.message, tr('posts.couldNotCancel')));
            }
          },
        },
      ],
    );
  }

  if (loading) {
    return (
      <SafeAreaView style={s.root}>
        <View style={s.header}>
          <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} onPress={() => router.back()} hitSlop={8} style={s.back}>
            <ArrowLeft size={20} color={color.ink} />
          </Pressable>
          <Text style={s.title}>{tr('posts.pendingPosts')}</Text>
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
        <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} onPress={() => router.back()} hitSlop={8} style={s.back}>
          <ArrowLeft size={20} color={color.ink} />
        </Pressable>
        <Text style={s.title}>{tr('posts.pendingPosts')}</Text>
      </View>

      {error ? (
        <View style={s.center}>
          <Text style={s.errorText}>{error}</Text>
          <TryAgain onPress={() => { setLoading(true); load(); }} />
        </View>
      ) : posts.length === 0 ? (
        <View style={s.center}>
          <Clock size={40} color={color.haze} />
          <Text style={s.emptyTitle}>{tr('posts.noPendingPosts')}</Text>
          <Text style={s.emptySub}>{tr('posts.postsWaitingShareWillAppearHere')}</Text>
        </View>
      ) : (
        <FlatList
          data={posts}
          keyExtractor={(p) => p.id}
          contentContainerStyle={s.list}
          renderItem={({ item }) => (
            <PendingPostCard
              post={item}
              needed={decisionNeeded(item, cannotTellExit)}
              onReleaseNow={() => handleReleaseNow(item)}
              onMakePrivate={() => handleMakePrivate(item)}
              onCancel={() => handleCancel(item)}
            />
          )}
          onScroll={navBarScrollHandler}
          scrollEventThrottle={16}
          ListFooterComponent={<NavBarFiller />}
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
  title: { ...t.heading, color: color.ink, flexShrink: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: space.xl },
  errorText: { ...t.body, color: color.signal, textAlign: 'center' },
  emptyTitle: { ...t.bodyStrong, color: color.ink, fontSize: 15 },
  emptySub: { ...t.small, color: color.mute, textAlign: 'center' },
  list: { padding: space.md, gap: space.md },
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
  statusText: { ...t.small, fontWeight: '700', fontSize: 11, flexShrink: 1 },
  preview: { ...t.body, color: color.ink, fontSize: 14 },
  locRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  decision: { ...t.small, color: color.ink },
  locText: { ...t.small, color: color.mute, flexShrink: 1 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
  actionBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    paddingHorizontal: 12, paddingVertical: 8,
    borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze,
    backgroundColor: color.paper,
  },
  cancelBtn: { borderColor: color.signal + '40' },
  privateBtn: { borderColor: color.mute + '40' },
  actionBtnText: { ...t.small, fontWeight: '700', color: color.deep, flexShrink: 1 },
});
