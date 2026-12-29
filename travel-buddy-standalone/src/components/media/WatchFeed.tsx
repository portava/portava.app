/**
 * WatchFeed — full-screen vertical video feed for Watch mode.
 *
 * Fetches from GET /api/media/feed?mode=fullscreen, renders a paging list,
 * and manages like/save state with real API calls (optimistic updates).
 *
 * Empty, error, offline, and end-of-feed states all render intentional UI.
 */

import React, { useEffect, useCallback, useMemo, useState } from 'react';
import {
  View,
  Text,
  Pressable,
  ScrollView, StyleSheet, useWindowDimensions,
  ActivityIndicator,
} from 'react-native';
import {
  WifiOff,
  Frown,
  Film,
} from 'lucide-react-native';
import { TiltWord } from '../ui/TiltWord.tsx';
import { brand } from '../../theme/brand.ts';
import { WatchPlanningChoice } from '../../features/roam/WatchPlanningChoice.tsx';
import { useWatchFeed } from '../../hooks/useWatchFeed.ts';
import { useMediaSave } from '../../hooks/useMediaSave.ts';
import { usePrivateSurfaceKey } from '../../hooks/usePrivateSurfaceKey.ts';
import { SaveToCollectionSheet } from '../SaveToCollectionSheet.tsx';
import { WatchFeedList } from './WatchFeedList.tsx';
import { MediaCommentSheet } from './MediaCommentSheet.tsx';
import { MediaMoreMenu } from './MediaMoreMenu.tsx'; import { fromFeedback, isHiddenCard, useHiddenChoices } from '../../services/hiddenChoices.ts';
import { WhyThisSheet } from './WhyThisSheet.tsx';
import type { WatchFeedType } from '../../types/media.ts';
import { color, type as t, space } from '../../theme/tokens.ts'; import { getOverlayHeaderTotalHeight } from '../ui/AppHeader.tsx'; import { floatingTabBarMetrics } from '../navigation/floatingTabBarGeometry.ts';
import { useSession } from '../../context/SessionContext.tsx'; import { useFeatureFlags } from '../../context/FeatureFlagsContext.tsx'; import { useSafeAreaInsets } from 'react-native-safe-area-context';
// SessionContextValue exposes `userId` (string | null), not `user`

// ── Empty / error state components ───────────────────────────────────────────

function EmptyState({
  icon,
  title,
  subtitle,
  accent,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  subtitle?: string;
  accent?: string;
  action?: { label: string; onPress: () => void };
}) {
  // Larger text makes this taller than the page: it starts under the bars that float over it, and scrolls.
  const { fontScale } = useWindowDimensions(), insets = useSafeAreaInsets(), top = getOverlayHeaderTotalHeight(insets.top) + 4 + MODE_SELECTOR_HEIGHT + TOGGLE_GAP + 44;
  return (
    <ScrollView testID="watch-feed-message" style={e.page} alwaysBounceVertical={false} contentContainerStyle={[e.container, { paddingTop: top, paddingBottom: insets.bottom + floatingTabBarMetrics(fontScale).height + 24 }]}>
      {icon}
      {accent ? (
        <View style={e.headline} accessible accessibilityRole="header" accessibilityLabel={title + ' ' + accent}>
          <Text style={e.title}>{title}</Text>
          <TiltWord style={[e.title, e.accent]}>{accent}</TiltWord>
        </View>
      ) : <Text style={e.title}>{title}</Text>}
      {subtitle ? <Text style={e.subtitle}>{subtitle}</Text> : null}
      {action ? (
        <Pressable accessibilityRole="button" accessibilityLabel={action.label} onPress={action.onPress} style={e.btn}>
          <Text style={e.btnText}>{action.label}</Text>
        </Pressable>
      ) : null}
    </ScrollView>
  );
}

const e = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.ink },
  container: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.ink,
    gap: 12,
    paddingHorizontal: 24,
  },
  headline: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 7, justifyContent: 'center', paddingBottom: 4 },
  accent: { color: brand.orange },
  title: {
    ...t.heading,
    color: color.onInk,
    fontSize: 29, lineHeight: 35, letterSpacing: -0.95,
    textAlign: 'center',
  },
  subtitle: {
    ...t.body,
    color: color.onInkMute,
    maxWidth: 270,
    textAlign: 'center',
  },
  btn: {
    marginTop: 8,
    paddingHorizontal: 24,
    minHeight: 44,
    paddingVertical: 10,
    borderRadius: 20,
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.35)',
  },
  btnText: {
    ...t.bodyStrong,
    color: color.onInk,
  },
});

// ── Feed type toggle bar ──────────────────────────────────────────────────────

interface FeedToggleProps {
  feedType: WatchFeedType;
  onChange: (t: WatchFeedType) => void;
}

function FeedToggle({ feedType, onChange }: FeedToggleProps) {
  return (
    <View style={ft.row}>
      {(['for_you', 'following'] as WatchFeedType[]).map((type) => (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected: Boolean(feedType === type) }}
          key={type}
          onPress={() => onChange(type)}
          style={[ft.tab, feedType === type && ft.tabActive]}
          hitSlop={6}
        >
          <Text style={[ft.label, feedType === type && ft.labelActive]}>
            {type === 'for_you' ? 'For You' : 'Following'}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

const ft = StyleSheet.create({
  row: {
    flexDirection: 'row',
    gap: space.md, paddingHorizontal: space.md, paddingTop: space.xs, borderRadius: 999, backgroundColor: 'rgba(17,17,15,0.71)', // census-media §31.12: an ink backing, the least alpha at which the inactive label clears 4.5:1 over a white frame
  },
  tab: {
    paddingBottom: 4,
    borderBottomWidth: 2,
    borderBottomColor: 'transparent',
  },
  tabActive: {
    borderBottomColor: color.onInk,
  },
  label: {
    ...t.bodyStrong,
    color: color.onInkMute,
  },
  labelActive: {
    color: color.onInk,
  },
});

// ── Main WatchFeed component ──────────────────────────────────────────────────

export function WatchFeed() {
  const scope = usePrivateSurfaceKey();
  return <WatchFeedForViewer key={scope} />;
}

function WatchFeedForViewer() {
  const feed = useWatchFeed();
  const session = useSession();
  const currentUserId = session?.userId ?? undefined;
  const insets = useSafeAreaInsets();
  // The Following feed is served only while MEDIA_FOLLOWING_ENABLED is on (off
  // in production, 2026-10-22): the toggle offered it anyway, the server
  // refused with feature_disabled, and the error screen had no way back to
  // For You. With the flag off there is nothing to toggle between, so no
  // toggle; a selection left on Following is moved back to For You.
  const {isEnabled} = useFeatureFlags();
  const followingOn = isEnabled('MEDIA_FOLLOWING_ENABLED');
  const planningOn = isEnabled('roam_watch_planning_enabled') && feed.feedType === 'for_you';
  useEffect(() => {
    if (!followingOn && feed.feedType === 'following') feed.setFeedType('for_you');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [followingOn, feed.feedType]);

  // ── Interaction hooks (optimistic, API-backed) ──────────────────────────
  const saveHook = useMediaSave();

  // ── Sheet state ─────────────────────────────────────────────────────────
  const [commentItemId, setCommentItemId] = useState<string | null>(null);
  const [moreMenuItemId, setMoreMenuItemId] = useState<string | null>(null);
  const [whyThisItemId, setWhyThisItemId] = useState<string | null>(null);
  const [saveItemId, setSaveItemId] = useState<string | null>(null);

  // Seed save state when new items arrive (seeder skips already-known ids).
  useEffect(() => {
    if (feed.items.length === 0) return;
    saveHook.seed(feed.items);
  }, [feed.items]); // eslint-disable-line react-hooks/exhaustive-deps

  // Load initial feed on mount.
  useEffect(() => {
    feed.loadFeed();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Interaction handlers ─────────────────────────────────────────────────

  const handleComment = useCallback((id: string) => {
    setCommentItemId(id);
  }, []);

  const handleSave = useCallback((id: string) => {
    setSaveItemId(id);
  }, []);

  const handleMore = useCallback((id: string) => {
    setMoreMenuItemId(id);
  }, []);

  // ── Feed type switch ─────────────────────────────────────────────────────

  const handleFeedTypeChange = useCallback(
    (type: WatchFeedType) => {
      feed.setFeedType(type);
    },
    [feed],
  );

  // The toggle sits below the media tab's overlay header and its mode selector
  // (app/(tabs)/media.tsx), cleared the way GemsFeed clears its filter bar. At
  // `top: 0` it sat at 12–44pt: behind the Dynamic Island and under the header.
  const toggleBar = followingOn || planningOn ? (
    <View
      style={[s.toggleBar, { top: getOverlayHeaderTotalHeight(insets.top) + 4 + MODE_SELECTOR_HEIGHT + TOGGLE_GAP }]}
      pointerEvents="box-none"
      testID="watch-feed-toggle-bar"
    >
      {followingOn && <FeedToggle feedType={feed.feedType} onChange={handleFeedTypeChange} />}
      {planningOn && <WatchPlanningChoice city={feed.planning?.city} select={feed.selectPlanningCity} />}
    </View>
  ) : null;

  const hidden = useHiddenChoices(); const shown = useMemo(() => (hidden.topic.size + hidden.category.size === 0 ? feed.items : feed.items.filter((item) => !isHiddenCard(hidden, fromFeedback(item.feedback)))), [feed.items, hidden]);
  // ── More-menu active item ────────────────────────────────────────────────
  const moreMenuItem = feed.items.find((i) => i.id === moreMenuItemId) ?? null;
  const whyThisItem = feed.items.find((i) => i.id === whyThisItemId) ?? null;

  // A refusal or correction must not reopen sheets when the next read lands.
  useEffect(() => {
    const retained = (id: string | null) => id && feed.items.some(item => item.id === id) ? id : null;
    setCommentItemId(retained);
    setSaveItemId(retained);
    setMoreMenuItemId(retained);
    setWhyThisItemId(retained);
  }, [feed.items]);

  const pageLabel = feed.error ? (feed.continuePage ? 'Retry' : 'Refresh videos') : 'Show more videos';
  const requestPage = () => { void (feed.continuePage ?? feed.loadFeed)(); };

  // ── Loading state (initial, no items yet) ────────────────────────────────

  if (feed.loading && feed.items.length === 0) {
    return (
      <View style={s.centered}>
        <ActivityIndicator size="large" color={color.signal} />
      </View>
    );
  }

  // ── Error state ──────────────────────────────────────────────────────────

  if (feed.error && feed.items.length === 0) {
    const isOffline =
      feed.error.toLowerCase().includes('network') ||
      feed.error.toLowerCase().includes('failed to fetch');

    // The toggle stays on the error screen: a feed that failed is not a dead
    // end while the other feed is a tap away.
    return (
      <View style={{ flex: 1, backgroundColor: color.ink }}>
        {toggleBar}
        <EmptyState
          icon={
            isOffline
              ? <WifiOff size={48} color={color.onInkMute} />
              : <Frown size={48} color={color.onInkMute} />
          }
          title={isOffline ? 'You\'re offline' : 'Something went wrong'}
          subtitle={
            isOffline
              ? 'Check your connection and try again.'
              : 'We couldn\'t load the feed right now.'
          }
          action={{ label: 'Retry', onPress: requestPage }}
        />
      </View>
    );
  }

  // ── Empty feed ───────────────────────────────────────────────────────────

  if (!feed.loading && shown.length === 0) {
    return (
      <View style={{ flex: 1, backgroundColor: color.ink }}>
        {toggleBar}
        <EmptyState
          icon={<Film size={42} color={brand.accent} strokeWidth={1.65} />}
          action={feed.continuePage ? { label: pageLabel, onPress: requestPage } : undefined}
          title={feed.continuePage ? 'No videos in this batch' :
            feed.feedType === 'following'
              ? 'No videos yet'
              : 'Nothing here'
          }
          accent={!feed.continuePage && feed.feedType !== 'following' ? 'yet.' : undefined}
          subtitle={feed.continuePage ? undefined :
            feed.feedType === 'following'
              ? 'Follow creators to see their videos here.'
              : 'Videos from other travelers will appear here.'
          }
        />
      </View>
    );
  }

  // ── Feed list ────────────────────────────────────────────────────────────

  return (
    <View style={s.root}>
      <WatchFeedList
        sessionId={feed.sessionId}
        autoplayOnView
        items={shown}
        activeIndex={shown === feed.items ? feed.activeIndex : Math.max(0, shown.indexOf(feed.items[feed.activeIndex]))}
        currentUserId={currentUserId}
        onActiveIndexChange={(index: number) => feed.setActiveIndex(shown === feed.items ? index : feed.items.indexOf(shown[index]))}
        onEndReached={feed.loadMore}
        onComment={handleComment}
        onSave={handleSave}
        onMore={handleMore}
        savedSet={saveHook.savedSet}
      />

      {/* Feed type toggle — floated top-center, below the overlay header */}
      {toggleBar}
      {!feed.loading && (feed.error || (feed.manual && feed.continuePage)) ? (
        <View style={[s.continuation, { top: getOverlayHeaderTotalHeight(insets.top) + MODE_SELECTOR_HEIGHT + 112 }]}>
          {feed.error && <Text accessibilityLiveRegion="polite" style={e.subtitle}>Couldn’t load more videos.</Text>}
          <Pressable accessibilityRole="button" accessibilityLabel={pageLabel} onPress={requestPage} style={e.btn}>
            <Text style={e.btnText}>{pageLabel}</Text>
          </Pressable>
        </View>
      ) : null}
      {saveItemId ? <SaveToCollectionSheet
        key={saveItemId}
        visible entityType="post" entityId={saveItemId}
        onStatusRead={saved => saveHook.setSaved(saveItemId, saved)}
        onSaved={() => saveHook.setSaved(saveItemId, true)}
        onUnsaved={() => saveHook.setSaved(saveItemId, false)}
        onClose={() => setSaveItemId(null)}
      /> : null}

      {/* ── Comment sheet ──────────────────────────────────────────────── */}
      <MediaCommentSheet
        mediaId={commentItemId}
        visible={commentItemId !== null}
        onClose={() => setCommentItemId(null)}
        onCountChange={(count) => {
          if (commentItemId) feed.setItemCommentCount(commentItemId, count);
        }}
      />

      {/* ── More menu ──────────────────────────────────────────────────── */}
      <MediaMoreMenu
        visible={moreMenuItemId !== null}
        mediaId={moreMenuItemId}
        creatorId={moreMenuItem?.creator?.id ?? null}
        isOwner={
          !!currentUserId &&
          !!moreMenuItem &&
          moreMenuItem.creator?.id === currentUserId
        }
        isGems={false} hideable={fromFeedback(moreMenuItem?.feedback)}
        onWhyThis={() => {
          setMoreMenuItemId(null);
          setWhyThisItemId(moreMenuItemId);
        }}
        onItemRemoved={() => setMoreMenuItemId(null)}
        onClose={() => setMoreMenuItemId(null)}
      />

      {/* ── Why This? sheet ────────────────────────────────────────────── */}
      <WhyThisSheet
        visible={whyThisItemId !== null}
        explanation={(whyThisItem as any)?.compassExplanation ?? null}
        onClose={() => setWhyThisItemId(null)}
      />
    </View>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────

/** media.tsx's mode selector pill (it sits 4pt below the overlay header), and the gap under it — GemsFeed's values. */
const MODE_SELECTOR_HEIGHT = 44;
const TOGGLE_GAP = 8;

const s = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: color.ink,
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.ink,
  },
  continuation: {
    position: 'absolute', alignSelf: 'center', alignItems: 'center',
    backgroundColor: color.ink, padding: space.sm, borderRadius: 16,
  },
  toggleBar: {
    position: 'absolute', // `top` is inset-aware, set where it is drawn
    left: 0,
    right: 0,
    alignItems: 'center',
    paddingBottom: 8,
    zIndex: 30,
  },
});
