/**
 * GemsFeed — full-screen paging feed for the Gems (hidden gems) mode.
 *
 * One item per viewport, same paging list pattern as Watch.
 * GemsItemOverlay provides the place-dominant UI layer on top of each image.
 * GemsFilterBar (area + category chips) floats above the list.
 *
 * Near Me flow:
 *   1. User taps "Near Me" chip → onRequestNearMe fires
 *   2. expo-location permission is requested
 *   3. On grant, coords are stored in local state and forwarded to useGemsFeed
 *
 * Feature flags consumed:
 *   nearMeEnabled  — driven by MEDIA_HIDDEN_GEMS_NEARBY_ENABLED (prop)
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  FlatList,
  Image,
  ActivityIndicator,
  StyleSheet,
  useWindowDimensions,
  Platform,
} from 'react-native';
import { captureObservedOwnerSnapshot } from '../../services/observedOwnerSnapshot.ts';
import { getCurrentGps } from '../../services/location.ts';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { color } from '../../theme/tokens.ts';
import { getOverlayHeaderTotalHeight } from '../ui/AppHeader.tsx';
import { useMediaStore, type GeoAreaMode, type GemCategory } from '../../stores/mediaStore.ts';
import { useGemsFeed, type GemsFeedItem } from '../../hooks/useGemsFeed.ts';
import { usePrivateSurfaceKey } from '../../hooks/usePrivateSurfaceKey.ts';
import { SaveToCollectionSheet } from '../SaveToCollectionSheet.tsx';
import { useMediaSave } from '../../hooks/useMediaSave.ts';
import { useSession } from '../../context/SessionContext.tsx';
import { router } from 'expo-router';
import { useGemsArea } from '../../hooks/useGemsArea.ts';
import { useOneAtATime } from '../../hooks/useOneAtATime.ts';
import { bumpSocialVersion } from '../../hooks/useSocialVersion.ts';
import { notDone } from '../../lib/notDone.ts';
import { showAlert } from '../../lib/showAlert.ts';
import { CONNECTED_INSTEAD, followUser, unfollowUser } from '../../services/follows.ts';
import { shareGemToTelegraph } from '../../services/hiddenGems.ts';
import { ThreadPickerSheet } from '../ThreadPickerSheet.tsx';
import { MapPin, RefreshCw, RotateCw } from 'lucide-react-native';
import { RoundButton } from '../auth/RoundButton.tsx';
import { BAR_GAP, roamBars } from './roamBars.ts';
import { RoamMessage } from './RoamMessage.tsx';
import { GemsFilterBar } from './GemsFilterBar.tsx';
import { GemsItemOverlay } from './GemsItemOverlay.tsx'; import { useHeldByText } from './useHeldByText.ts';
import { MediaCommentSheet } from './MediaCommentSheet.tsx';
import { MediaMoreMenu } from './MediaMoreMenu.tsx'; import { isHiddenCard, useHiddenChoices, type HideableCard } from '../../services/hiddenChoices.ts';
import { WhyThisSheet } from './WhyThisSheet.tsx';
import { recordMediaShare, mediaSignalRecorder } from '../../services/mediaInteractions.ts'; import { emitMediaSignal } from '../../features/media/telemetry/mediaTelemetry.ts';

/** What stands in place of the gems while the chosen area has no place to look in. */
const MISSING = {
  city: { title: 'Your city is not known yet', body: 'Allow location, or choose a city on the Pulse page. Then the gems of that city show here.' },
  trip: { title: 'No trip planned', body: 'Plan a trip, and the gems of its city show here.' },
  trips_unread: { title: "Couldn't load your trips", body: 'Your trips say which city to show gems for.' },
} as const;

// ── Props ─────────────────────────────────────────────────────────────────────

export interface GemsFeedProps {
  /**
   * Driven by MEDIA_HIDDEN_GEMS_NEARBY_ENABLED feature flag.
   * When false the Near Me chip is hidden.
   */
  nearMeEnabled?: boolean;
  /** Callbacks for item actions */
  onViewPlace?: (item: GemsFeedItem) => void;
  /** The shade under the header of the page. It lies on the pictures and under the filters, which it dimmed. */
  topShade?: React.ReactNode;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function GemsFeed(props: GemsFeedProps) {
  const scope = usePrivateSurfaceKey();
  return <GemsFeedForViewer key={scope} {...props} />;
}

function GemsFeedForViewer({
  nearMeEnabled = true,
  onViewPlace, topShade,
}: GemsFeedProps) {
  const { height: screenHeight, width: windowWidth, fontScale } = useWindowDimensions();
  // Beside the menu of a wide window the feed is a column, narrower than the window.
  const [columnWidth, setColumnWidth] = useState<number | null>(null);
  const screenWidth = columnWidth ?? windowWidth;
  const insets = useSafeAreaInsets();
  /** Below the overlay header and the mode selector: where the filter bar begins. */
  const barsTop = getOverlayHeaderTotalHeight(insets.top) + 4 + roamBars(fontScale).mode + BAR_GAP;
  const [filtersTall, setFiltersTall] = useState(FILTER_BAR_HEIGHT);
  const list = useRef<FlatList<GemsFeedItem>>(null), [at, setAt] = useState(0), { held, onTextTouch } = useHeldByText(list, screenHeight * at);
  const { getGemsModeState, setGemsModeState } = useMediaStore();
  const session = useSession();
  const currentUserId = session?.userId ?? undefined;

  // ── Interaction hooks ────────────────────────────────────────────────────
  const saveHook = useMediaSave();

  // ── Sheet state ──────────────────────────────────────────────────────────
  const [saveItem, setSaveItem] = useState<GemsFeedItem | null>(null);
  const [shareItem, setShareItem] = useState<GemsFeedItem | null>(null);
  /** What a follow from here made of it, by creator. */
  const [followed, setFollowed] = useState<Record<string, 'Following' | 'Requested' | 'Friends' | undefined>>({});
  const followOnce = useOneAtATime(), shareOnce = useOneAtATime();
  const [commentItemId, setCommentItemId] = useState<string | null>(null);
  const [moreMenuItemId, setMoreMenuItemId] = useState<string | null>(null);
  const [whyThisItemId, setWhyThisItemId] = useState<string | null>(null);

  const [owner] = useState(captureObservedOwnerSnapshot);
  const gemsState = getGemsModeState();

  // ── Filter state (synced to store) ────────────────────────────────────────
  const [areaMode, setAreaMode] = useState<GeoAreaMode>(gemsState.areaMode);
  const [category, setCategory] = useState<GemCategory | null>(gemsState.category);
  const [nearMeLoading, setNearMeLoading] = useState(false);
  const [userLat, setUserLat] = useState<number | null>(null);
  const [userLng, setUserLng] = useState<number | null>(null);

  const handleAreaModeChange = useCallback((mode: GeoAreaMode) => {
    setAreaMode(mode);
    setGemsModeState({ areaMode: mode });
  }, [setGemsModeState]);

  const handleCategoryChange = useCallback((cat: GemCategory | null) => {
    setCategory(cat);
    setGemsModeState({ category: cat });
  }, [setGemsModeState]);

  // ── Near Me permission flow ───────────────────────────────────────────────
  const handleRequestNearMe = useCallback(async () => {
    setNearMeLoading(true);
    try {
      const gps = await getCurrentGps();
      if (!owner?.isCurrent()) return;
      if (!gps.granted || gps.lat == null || gps.lng == null) {
        // Permission denied or GPS failed — revert to "All"
        setAreaMode('all');
        setGemsModeState({ areaMode: 'all' });
        showAlert('Your location is not known', gps.granted ? 'Try "Near Me" again in a moment.' : 'Allow location for Rumazi in the settings of your phone to see gems near you.');
        return;
      }
      setUserLat(gps.lat);
      setUserLng(gps.lng);
    } catch {
      if (!owner?.isCurrent()) return;
      setAreaMode('all');
      setGemsModeState({ areaMode: 'all' });
    } finally {
      if (owner?.isCurrent()) setNearMeLoading(false);
    }
  }, [owner, setGemsModeState]);

  // ── Resolve area-specific params ──────────────────────────────────────────
  const area = useGemsArea(areaMode);
  const resolvedLat = areaMode === 'near_me' ? userLat : null;
  const resolvedLng = areaMode === 'near_me' ? userLng : null;

  // ── Feed data ─────────────────────────────────────────────────────────────
  const { items: served, loading, loadingMore, error, errorKind, hasMore, manual, refresh, loadMore } = useGemsFeed({
    areaMode,
    category,
    tripId: area.tripId,
    city: area.city,
    userLat: resolvedLat,
    userLng: resolvedLng,
  }); const hidden = useHiddenChoices(); const items = useMemo(() => served.filter((item) => item.creator?.id === currentUserId || !isHiddenCard(hidden, hideableGem(item))), [served, hidden, currentUserId]);

  // ── Seed interaction state when feed items arrive ─────────────────────────
  useEffect(() => {
    if (items.length === 0) return;
    saveHook.seed(items.map((i) => ({
      id: i.id,
      savedByMe: i.viewerState?.hasSaved ?? null, // unread (§47) is not seeded as "not saved"
    })));
  }, [items]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Interaction handlers ──────────────────────────────────────────────────
  const handleSave = useCallback((item: GemsFeedItem) => {
    setSaveItem(item);
  }, []);

  const handleComment = useCallback((item: GemsFeedItem) => {
    setCommentItemId(item.id);
  }, []);

  // A gem goes into one of the person's chats, as from its own page. It counts as shared once it has been.
  const handleShare = useCallback((item: GemsFeedItem) => setShareItem(item), []);
  const submitShare = (threadId: string) => void shareOnce(async () => {
    const gem = shareItem;
    setShareItem(null);
    if (!gem) return;
    try {
      await shareGemToTelegraph(gem.gemId ?? gem.id, threadId);
      if (!owner?.isCurrent()) return;
      void recordMediaShare(gem.id, 'telegraph');
      showAlert('Shared', `${gem.location?.name ?? 'The gem'} was shared to the chat.`);
    } catch (e) {
      if (owner?.isCurrent()) notDone('share this gem', e);
    }
  });

  const handleFollow = useCallback((creatorId: string) => void followOnce(async () => {
    const leaving = followed[creatorId] === 'Following';
    const res = leaving ? await unfollowUser(creatorId) : await followUser(creatorId);
    if (!owner?.isCurrent()) return;
    if (!res.ok) { notDone(leaving ? 'unfollow this traveler' : 'follow this traveler', res.message); return; }
    // Following a private account sends a friend request: that is not "Following".
    const instead = !leaving && res.data?.friendRequest ? res.data.status ?? 'outgoing_pending' : null;
    setFollowed((all) => ({ ...all, [creatorId]: leaving ? undefined : instead === 'friends' ? 'Friends' : instead ? 'Requested' : 'Following' }));
    bumpSocialVersion();
    if (instead) showAlert(...CONNECTED_INSTEAD[instead]);
  }), [followOnce, followed, owner]);
  const openCreator = useCallback((item: GemsFeedItem) => {
    if (item.creator.username) router.push(`/u/${encodeURIComponent(item.creator.username)}`);
  }, []);

  const handleMore = useCallback((item: GemsFeedItem) => {
    setMoreMenuItemId(item.id);
  }, []);

  // ── Viewability tracking ──────────────────────────────────────────────────
  const viewabilityConfig = useRef({ itemVisiblePercentThreshold: 60 }).current;
  const onViewableItemsChanged = useCallback(({ viewableItems }: any) => {
    const first = viewableItems[0];
    if (owner?.isCurrent() && first) {
      setGemsModeState({ activeItemId: first.item.id }); setAt(first.index ?? 0);
    }
  }, [owner, setGemsModeState]);

  // ── More-menu and Why This? resolution ───────────────────────────────────
  const moreMenuItem = items.find((i) => i.id === moreMenuItemId) ?? null;
  const whyThisItem = items.find((i) => i.id === whyThisItemId) ?? null;

  // ── Render helpers ────────────────────────────────────────────────────────
  const renderItem = useCallback(({ item }: { item: GemsFeedItem }) => {
    const media = item.media[0];
    return (
      <View style={{ width: screenWidth, height: screenHeight }}>
        {/* Background image */}
        {media?.url ? (
          <Image
            source={{ uri: media.url }}
            style={StyleSheet.absoluteFill}
            resizeMode="cover"
            accessibilityLabel={item.location?.name ?? 'Gem image'}
          />
        ) : (
          <View style={[StyleSheet.absoluteFill, styles.imageFallback]} />
        )}
        {/* Overlay */}
        <GemsItemOverlay
          item={item}
          onViewPlace={onViewPlace ? (it: GemsFeedItem) => { if (it.gemId && it.location?.canonicalPlaceId) emitMediaSignal(mediaSignalRecorder, 'gem_open', { mediaId: it.id, gemId: it.gemId, placeId: it.location.canonicalPlaceId, surface: 'gems_feed' }); onViewPlace(it); } : undefined}
          onFollowCreator={handleFollow}
          followedAs={followed[item.creator.id]}
          onViewCreator={openCreator}
          onSave={handleSave}
          isSaved={saveHook.isSaved(item.id)}
          onShare={handleShare}
          onMore={handleMore}
          barsEnd={barsTop + filtersTall} onTextTouch={onTextTouch}
        />
      </View>
    );
  }, [screenWidth, screenHeight, onViewPlace, handleFollow, followed, openCreator, handleSave, handleShare, handleMore, saveHook.isSaved, barsTop, filtersTall, onTextTouch]);

  const keyExtractor = useCallback((item: GemsFeedItem) => item.id, []);

  const showAction = !loading && !loadingMore && errorKind !== 'unauthenticated'
    && (!!error || (hasMore && (manual || items.length === 0)));
  const actionLabel = errorKind === 'refresh' ? 'Refresh Gems' : error ? 'Retry' : 'Show more Gems';
  const pageAction = useMemo(() => showAction
    ? { label: actionLabel, onPress: () => { void (hasMore ? loadMore : refresh)(); }, icon: error ? RotateCw : undefined } : undefined,
  [showAction, actionLabel, hasMore, loadMore, refresh, error]);

  const renderFooter = useCallback(() => {
    if (!items.length || (!loadingMore && !showAction)) return null;
    return (
      <View style={[styles.footerLoader, { width: screenWidth, height: screenHeight }]}>
        {loadingMore ? <ActivityIndicator size="large" color={color.onInk} />
          : pageAction ? <RoundButton title={pageAction.label} icon={pageAction.icon} iconFirst accessibilityLabel={pageAction.label} onPress={pageAction.onPress} /> : null}
      </View>
    );
  }, [items.length, loadingMore, showAction, pageAction, screenWidth, screenHeight]);

  // ── Empty / error states ──────────────────────────────────────────────────
  const renderEmpty = useCallback(() => {
    if (loading) return null;
    return (
      <View style={[styles.emptyState, { width: screenWidth, minHeight: screenHeight, paddingTop: barsTop + filtersTall, paddingBottom: insets.bottom + 88 }]}>
        {loadingMore || area.missing === 'loading' ? <RoamMessage compact loading="Loading gems" /> : area.missing ? (
          <RoamMessage compact missing={area.missing === 'trips_unread' ? RefreshCw : MapPin}
            title={MISSING[area.missing].title} line={MISSING[area.missing].body}
            action={area.missing === 'city' ? pageAction : area.missing === 'trip'
              ? { label: 'Plan a trip', onPress: () => router.push('/trip/new') } : { label: 'Try again', onPress: area.retry, icon: RotateCw }} />
        ) : error ? (
          // Never render the server's own message. It is diagnostic text —
          // the gems tab used to explain itself to users with "Missing or
          // malformed Authorization header", which is both meaningless to
          // them and an internals leak.
          <RoamMessage compact missing={errorKind === 'unauthenticated' ? undefined : RefreshCw}
            title={errorKind === 'unauthenticated' ? 'Sign in to see hidden gems' : "Couldn't load gems"}
            line={errorKind === 'unauthenticated'
              ? 'Gems are shared by travelers you can follow once you have an account.'
              : 'Try loading this page again.'}
            action={pageAction} />
        ) : hasMore ? <RoamMessage compact title="No Gems in this batch" action={pageAction} /> : (
          <RoamMessage compact title="No gems here yet" line="Try a different area or category." action={pageAction} />
        )}
      </View>
    );
  }, [loading, loadingMore, hasMore, error, errorKind, pageAction, screenWidth, screenHeight, barsTop, filtersTall, insets.bottom, area.missing, area.retry]);

  // ── Layout ────────────────────────────────────────────────────────────────
  return (
    <View style={styles.container} onLayout={event => setColumnWidth(event.nativeEvent.layout.width)}>
      {/* Full-screen paging list */}
      {loading && items.length === 0 ? (
        <View style={[styles.initialLoader, { paddingTop: barsTop + filtersTall, paddingBottom: insets.bottom + 88 }]}>
          <RoamMessage compact loading="Loading gems" />
        </View>
      ) : (
        <FlatList
          ref={list} scrollEnabled={!held}
          data={items}
          renderItem={renderItem}
          keyExtractor={keyExtractor}
          pagingEnabled
          showsVerticalScrollIndicator={false}
          snapToInterval={screenHeight}
          snapToAlignment="start"
          decelerationRate={Platform.OS === 'ios' ? 'fast' : 0.98}
          getItemLayout={(_, index) => ({
            length: screenHeight,
            offset: screenHeight * index,
            index,
          })}
          onEndReached={items.length && hasMore && !manual && !error ? loadMore : undefined}
          onEndReachedThreshold={0.5}
          ListFooterComponent={renderFooter}
          ListEmptyComponent={renderEmpty}
          onRefresh={refresh}
          refreshing={loading && items.length > 0}
          viewabilityConfig={viewabilityConfig}
          onViewableItemsChanged={onViewableItemsChanged}
          removeClippedSubviews={Platform.OS !== 'web'}
          initialNumToRender={2}
          maxToRenderPerBatch={3}
          windowSize={5}
        />
      )}

      {topShade}
      {/* Filter bar — floats above the list, cleared below the overlay header + mode selector */}
      <View
        style={[styles.filterBarWrapper, { top: barsTop }]}
        onLayout={event => setFiltersTall(event.nativeEvent.layout.height)}
        pointerEvents="box-none"
      >
        <GemsFilterBar
          areaMode={areaMode}
          category={category}
          onAreaModeChange={handleAreaModeChange}
          onCategoryChange={handleCategoryChange}
          nearMeEnabled={nearMeEnabled}
          onRequestNearMe={handleRequestNearMe}
          nearMeLoading={nearMeLoading}
        />
      </View>

      {saveItem ? <SaveToCollectionSheet key={saveItem.id} visible entityType="gem" entityId={saveItem.gemId ?? saveItem.id}
        isSaved={saveHook.isSaved(saveItem.id)} onClose={() => setSaveItem(null)}
        onStatusRead={(saved) => saveHook.setSaved(saveItem.id, saved)}
        onSaved={() => saveHook.setSaved(saveItem.id, true)}
        onUnsaved={() => { saveHook.setSaved(saveItem.id, false); setSaveItem(null); }} /> : null}

      {shareItem ? <ThreadPickerSheet visible title="Share to a chat" onCancel={() => setShareItem(null)} onPick={submitShare} /> : null}

      {/* ── Comment sheet ────────────────────────────────────────────────── */}
      <MediaCommentSheet
        mediaId={commentItemId}
        visible={commentItemId !== null}
        onClose={() => setCommentItemId(null)}
      />

      {/* ── More menu (viewer + owner + wrong-place) ────────────────────── */}
      <MediaMoreMenu
        visible={moreMenuItemId !== null}
        mediaId={moreMenuItemId}
        creatorId={moreMenuItem?.creator?.id ?? null}
        isOwner={
          !!currentUserId &&
          !!moreMenuItem &&
          moreMenuItem.creator?.id === currentUserId
        }
        isGems={true} hideable={moreMenuItem ? hideableGem(moreMenuItem) : undefined}
        gemId={moreMenuItem?.gemId}
        onWhyThis={() => {
          setMoreMenuItemId(null);
          setWhyThisItemId(moreMenuItemId);
        }}
        onItemRemoved={() => setMoreMenuItemId(null)}
        onClose={() => setMoreMenuItemId(null)}
      />

      {/* ── Why This? sheet ──────────────────────────────────────────────── */}
      <WhyThisSheet
        visible={whyThisItemId !== null}
        explanation={(whyThisItem as any)?.compassExplanation ?? null}
        onClose={() => setWhyThisItemId(null)}
      />
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

/** Its two rows of chips, until it is measured: with large text the first row wraps. */
const FILTER_BAR_HEIGHT = 96;

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: color.ink,
  },
  initialLoader: {
    flex: 1,
    justifyContent: 'center',
  },
  imageFallback: {
    backgroundColor: '#1A1A18',
  },
  filterBarWrapper: {
    position: 'absolute',
    left: 0,
    right: 0,
  },
  footerLoader: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.ink,
  },
  emptyState: {
    justifyContent: 'center',
    backgroundColor: color.ink,
  },
});

/** A gem's category comes with its location. */
const hideableGem = (gem: { tags: string[]; location?: { placeType: string | null } | null }): HideableCard => ({ category: gem.location?.placeType, topics: gem.tags });
