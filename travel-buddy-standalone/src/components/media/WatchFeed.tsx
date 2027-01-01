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
  StyleSheet,
  useWindowDimensions,
} from 'react-native';
import {
  Camera,
  RefreshCw,
  RotateCw,
  WifiOff,
} from 'lucide-react-native';
import { RoundButton } from '../auth/RoundButton.tsx';
import { BAR_GAP, barPad, barPrint, railBesideToggle, roamBars, TOGGLE_EDGE, TOGGLE_PADDING, toggleRoom } from './roamBars.ts';
import { RoamPage } from './RoamPage.tsx';
import { brand, voice } from '../../theme/brand.ts';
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
import { color, space } from '../../theme/tokens.ts'; import { getOverlayHeaderTotalHeight } from '../ui/AppHeader.tsx';
import { useSession } from '../../context/SessionContext.tsx'; import { useFeatureFlags } from '../../context/FeatureFlagsContext.tsx'; import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { webState } from '../../lib/spokenOnWeb.ts';
// SessionContextValue exposes `userId` (string | null), not `user`

// ── Empty / error state components ───────────────────────────────────────────

/** The empty feed with its own way to post. The page is told, and takes its floating camera away: one button is enough. */
function NothingYet({ onCreate, onOffer, ...message }: React.ComponentProps<typeof RoamPage> & { onCreate?: () => void; onOffer?: (offered: boolean) => void }) {
  const offered = !!onCreate;
  useEffect(() => {
    if (!offered) return;
    onOffer?.(true);
    return () => onOffer?.(false);
  }, [offered, onOffer]);
  return <RoamPage {...message} action={onCreate ? { label: 'Create a post', onPress: onCreate, icon: Camera, main: true } : undefined} />;
}

// ── Feed type toggle bar ──────────────────────────────────────────────────────

interface FeedToggleProps {
  feedType: WatchFeedType;
  onChange: (t: WatchFeedType) => void;
}

const FEEDS: readonly { type: WatchFeedType; label: string }[] = [{ type: 'for_you', label: 'For You' }, { type: 'following', label: 'Following' }];

function FeedToggle({ feedType, onChange }: FeedToggleProps) {
  const { width, fontScale } = useWindowDimensions(), names = FEEDS.map(({ label }) => label), room = toggleRoom(width, fontScale), pad = barPad(names, room, fontScale), print = { fontSize: barPrint(names, room, fontScale) };
  return (
    <View style={ft.row}>
      {FEEDS.map(({ type, label }) => (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected: Boolean(feedType === type) }} {...webState({ selected: Boolean(feedType === type) })}
          key={type}
          onPress={() => onChange(type)}
          style={[ft.tab, { paddingHorizontal: pad }, feedType === type && ft.tabActive]}
          hitSlop={6}
        >
          <Text style={[ft.label, print, feedType === type && ft.labelActive]}>{label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

const ft = StyleSheet.create({
  // Like the mode selector above it, with white for the chosen one: orange says which mode, white which feed.
  row: {
    flexDirection: 'row',
    minHeight: 44, padding: TOGGLE_EDGE, borderRadius: 32, backgroundColor: 'rgba(20,20,22,0.82)', // census-media §31.12: an ink backing at which the inactive label clears 4.5:1 over a white frame
  },
  tab: {
    minHeight: 36, paddingVertical: TOGGLE_PADDING, borderRadius: 28, justifyContent: 'center',
  },
  tabActive: {
    backgroundColor: brand.paper,
  },
  label: {
    ...voice.button, fontSize: 15,
    color: brand.onInk,
  },
  labelActive: {
    color: brand.ink,
  },
});

// ── Main WatchFeed component ──────────────────────────────────────────────────

interface WatchFeedProps {
  /** Opens the camera. The empty feed offers it. */
  onCreate?: () => void;
  /** Whether the feed shows that offer now. */
  onOffer?: (offered: boolean) => void;
  /** The shade behind the header that the tab floats over the feed. Every video draws it below its own buttons. */
  topShade?: React.ReactNode;
}

export function WatchFeed(props: WatchFeedProps) {
  const scope = usePrivateSurfaceKey();
  return <WatchFeedForViewer key={scope} {...props} />;
}

function WatchFeedForViewer({ onCreate, onOffer, topShade }: WatchFeedProps) {
  const feed = useWatchFeed();
  const session = useSession();
  const currentUserId = session?.userId ?? undefined;
  const insets = useSafeAreaInsets(), { fontScale, height, width } = useWindowDimensions(), bars = roamBars(fontScale);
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
  const barsTop = getOverlayHeaderTotalHeight(insets.top) + 4 + bars.mode + BAR_GAP;
  const [toggleTall, setToggleTall] = useState(bars.toggle + BAR_GAP), [moreTall, setMoreTall] = useState(60);
  const toggleBar = followingOn || planningOn ? (
    <View
      style={[s.toggleBar, railBesideToggle(height, width, fontScale) && s.toggleBarLeft, { top: barsTop }]}
      onLayout={({ nativeEvent }) => setToggleTall(nativeEvent.layout.height)}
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
    return <RoamPage loading="Loading videos" />;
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
        <RoamPage
          missing={isOffline ? WifiOff : RefreshCw}
          title={isOffline ? 'You\'re offline' : 'Something went wrong'}
          line={
            isOffline
              ? 'Check your connection and try again.'
              : 'We couldn\'t load the feed right now.'
          }
          action={{ label: 'Retry', onPress: requestPage, icon: RotateCw }}
        />
      </View>
    );
  }

  // ── Empty feed ───────────────────────────────────────────────────────────

  if (!feed.loading && shown.length === 0) {
    return (
      <View style={{ flex: 1, backgroundColor: color.ink }}>
        {toggleBar}
        {feed.continuePage ? (
          <RoamPage title="No videos in this batch" action={{ label: pageLabel, onPress: requestPage }} />
        ) : feed.feedType === 'following' ? (
          <RoamPage title="No videos yet" line="Follow creators to see their videos here." />
        ) : (
          <NothingYet title="Nothing here yet." line="Videos from other travelers will appear here."
            onCreate={onCreate} onOffer={onOffer} />
        )}
      </View>
    );
  }

  // ── Feed list ────────────────────────────────────────────────────────────

  // "Couldn't load more videos" hangs right below the choice of the feed, and the words of the video and the mark of a stopped one keep below both.
  const asksForMore = !feed.loading && !!(feed.error || (feed.manual && feed.continuePage)), togglesEnd = barsTop + (toggleBar ? toggleTall : 0);

  return (
    <View style={s.root}>
      <WatchFeedList
        sessionId={feed.sessionId}
        autoplayOnView
        topShade={topShade} barsEnd={togglesEnd + (asksForMore ? moreTall + BAR_GAP : 0)}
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
      {asksForMore ? (
        <View testID="watch-feed-more" onLayout={({ nativeEvent }) => setMoreTall(nativeEvent.layout.height)}
          style={[s.continuation, !!feed.error && fontScale <= 1.2 && s.continuationRow, { top: togglesEnd, maxWidth: toggleRoom(width, fontScale) }]}>
          {feed.error && <Text accessibilityLiveRegion="polite" style={s.continuationText}>Couldn’t load more videos.</Text>}
          <RoundButton title={pageLabel} accessibilityLabel={pageLabel} onPress={requestPage} style={s.continuationButton} />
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

const s = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: color.ink,
  },
  continuation: {
    // At the left like the choice above it: at the right the rail of a video reaches up beside it.
    position: 'absolute', left: space.lg, alignItems: 'flex-start', gap: 8,
    backgroundColor: color.ink, padding: 6, borderRadius: 28,
  },
  /** With text of the usual size the words stand beside their button, and leave the words of the video more room. */
  continuationRow: { flexDirection: 'row', alignItems: 'center' },
  continuationText: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.paper, flexShrink: 1, paddingLeft: 10, paddingRight: 4 },
  continuationButton: { minHeight: 44, borderRadius: 22, paddingHorizontal: 18, paddingVertical: 9 },
  toggleBar: {
    position: 'absolute', // `top` is inset-aware, set where it is drawn
    left: 0,
    right: 0,
    alignItems: 'center',
    paddingBottom: 8,
    zIndex: 30,
  },
  toggleBarLeft: { alignItems: 'flex-start', paddingLeft: space.lg },
});
