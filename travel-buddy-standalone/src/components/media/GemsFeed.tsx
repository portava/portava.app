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
  Pressable,
  Image,
  Text,
  ActivityIndicator,
  StyleSheet,
  useWindowDimensions,
  Platform,
} from 'react-native';
import { captureObservedOwnerSnapshot } from '../../services/observedOwnerSnapshot.ts';
import { getCurrentGps } from '../../services/location.ts';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { color, space, type as t } from '../../theme/tokens.ts';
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
import { GemsFilterBar } from './GemsFilterBar.tsx';
import { GemsItemOverlay } from './GemsItemOverlay.tsx';
import { MediaCommentSheet } from './MediaCommentSheet.tsx';
import { MediaMoreMenu } from './MediaMoreMenu.tsx'; import { isHiddenCard, useHiddenChoices, type HideableCard } from '../../services/hiddenChoices.ts';
import { WhyThisSheet } from './WhyThisSheet.tsx';
import { recordMediaShare, mediaSignalRecorder } from '../../services/mediaInteractions.ts'; import { emitMediaSignal } from '../../features/media/telemetry/mediaTelemetry.ts'; import { tr } from '../../i18n/index.ts';

/** What stands in place of the gems while the chosen area has no place to look in. */
const MISSING = {
  city: { title: tr('gems.cityNotKnownYet'), body: tr('gems.allowLocationOrChooseCity') },
  trip: { title: tr('gems.noTripPlanned'), body: tr('gems.planATripGemsOfItsCity') },
  trips_unread: { title: tr('trips.couldntLoadYourTrips2'), body: tr('gems.tripsSayWhichCity') },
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
}

// ── Component ─────────────────────────────────────────────────────────────────

export function GemsFeed(props: GemsFeedProps) {
  const scope = usePrivateSurfaceKey();
  return <GemsFeedForViewer key={scope} {...props} />;
}

function GemsFeedForViewer({
  nearMeEnabled = true,
  onViewPlace,
}: GemsFeedProps) {
  const { height: screenHeight, width: screenWidth } = useWindowDimensions();
  const insets = useSafeAreaInsets();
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
        showAlert(tr('gems.locationNotKnown'), gps.granted ? tr('gems.tryNearMeAgain') : tr('gems.allowLocationInSettings'));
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
      showAlert(tr('gems.shared'), gem.location?.name ? tr('gems.wasSharedChat', { name: gem.location.name }) : tr('gems.theGemWasSharedToChat'));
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
    setFollowed((all) => ({ ...all, [creatorId]: leaving ? undefined : instead === 'friends' ? 'Friends' : instead ? 'Requested' : 'Following' })); // i18n-ignore: states, GemsItemOverlay has the words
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
      setGemsModeState({ activeItemId: first.item.id });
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
            accessibilityLabel={item.location?.name ?? tr('gems.gemImage')}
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
        />
      </View>
    );
  }, [screenWidth, screenHeight, onViewPlace, handleFollow, followed, openCreator, handleSave, handleShare, handleMore, saveHook.isSaved]);

  const keyExtractor = useCallback((item: GemsFeedItem) => item.id, []);

  const showAction = !loading && !loadingMore && errorKind !== 'unauthenticated'
    && (!!error || (hasMore && (manual || items.length === 0)));
  const actionLabel = errorKind === 'refresh' ? tr('gems.refreshGems') : error ? tr('common.retry') : tr('gems.showMoreGems');
  const renderAction = useCallback(() => showAction ? (
    <Pressable accessibilityRole="button" accessibilityLabel={actionLabel}
      onPress={hasMore ? loadMore : refresh} style={styles.next}>
      <Text style={styles.emptyTitle}>{actionLabel}</Text>
    </Pressable>
  ) : null, [showAction, actionLabel, hasMore, loadMore, refresh]);

  const renderFooter = useCallback(() => {
    if (!items.length || (!loadingMore && !showAction)) return null;
    return (
      <View style={[styles.footerLoader, { width: screenWidth, height: screenHeight }]}>
        {loadingMore ? <ActivityIndicator size="large" color={color.onInk} /> : renderAction()}
      </View>
    );
  }, [items.length, loadingMore, showAction, renderAction, screenWidth, screenHeight]);

  // ── Empty / error states ──────────────────────────────────────────────────
  const renderEmpty = useCallback(() => {
    if (loading) return null;
    return (
      <View style={[styles.emptyState, { width: screenWidth, height: screenHeight }]}>
        {loadingMore || area.missing === 'loading' ? <ActivityIndicator size="large" color={color.onInk} /> : area.missing ? (
          <>
            <Text style={styles.emptyTitle}>{MISSING[area.missing].title}</Text>
            <Text style={styles.emptyBody}>{MISSING[area.missing].body}</Text>
            {area.missing === 'city' ? null : (
              <Pressable accessibilityRole="button" style={styles.next} onPress={area.missing === 'trip' ? () => router.push('/trip/new') : area.retry}>
                <Text style={styles.emptyTitle}>{area.missing === 'trip' ? tr('trips.planATrip') : tr('common.tryAgain')}</Text>
              </Pressable>
            )}
          </>
        ) : error ? (
          <>
            {/* Never render the server's own message. It is diagnostic text —
                the gems tab used to explain itself to users with "Missing or
                malformed Authorization header", which is both meaningless to
                them and an internals leak. */}
            <Text style={styles.emptyTitle}>
              {errorKind === 'unauthenticated' ? tr('gems.signSeeHiddenGems') : tr('gems.couldntLoadGems')}
            </Text>
            <Text style={styles.emptyBody}>
              {errorKind === 'unauthenticated'
                ? tr('gems.gemsSharedTravellersCanFollowOnceHave')
                : tr('gems.tryLoadingPageAgain')}
            </Text>
          </>
        ) : hasMore ? <Text style={styles.emptyTitle}>{tr('gems.noGemsBatch')}</Text> : (
          <>
            <Text style={styles.emptyTitle}>{tr('gems.noGemsHereYet')}</Text>
            <Text style={styles.emptyBody}>
              {tr('gems.tryDifferentAreaCategory')}
            </Text>
          </>
        )}
        {renderAction()}
      </View>
    );
  }, [loading, loadingMore, hasMore, error, errorKind, renderAction, screenWidth, screenHeight, area.missing, area.retry]);

  // ── Layout ────────────────────────────────────────────────────────────────
  return (
    <View style={styles.container}>
      {/* Full-screen paging list */}
      {loading && items.length === 0 ? (
        <View style={styles.initialLoader}>
          <ActivityIndicator size="large" color={color.onInk} />
        </View>
      ) : (
        <FlatList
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

      {/* Filter bar — floats above the list, cleared below the overlay header + mode selector */}
      <View
        style={[styles.filterBarWrapper, { top: getOverlayHeaderTotalHeight(insets.top) + 4 + MODE_SELECTOR_HEIGHT + FILTER_BAR_GAP }]}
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

      {shareItem ? <ThreadPickerSheet visible title={tr('gems.shareToAChat')} onCancel={() => setShareItem(null)} onPick={submitShare} /> : null}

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

// Must match MediaModeSelector's chip height (media.tsx) so the filter bar never
// overlaps the mode-selector chips — a hardcoded platform guess drifted out of
// sync with the real selector geometry and caused visual overlap + swallowed
// taps on the mode chips underneath it.
const MODE_SELECTOR_HEIGHT = 44;
const FILTER_BAR_GAP = 8;

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: color.ink,
  },
  initialLoader: {
    flex: 1,
    alignItems: 'center',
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
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.xxl,
    gap: space.sm,
    backgroundColor: color.ink,
  },
  next: { minHeight: 48, justifyContent: 'center', paddingHorizontal: space.md, borderRadius: 24, borderColor: color.onInk, borderWidth: 1 },
  emptyTitle: {
    ...t.heading,
    color: color.onInk,
    textAlign: 'center',
  },
  emptyBody: {
    ...t.body,
    color: color.onInkMute,
    textAlign: 'center',
  },
});

/** A gem's category comes with its location. */
const hideableGem = (gem: { tags: string[]; location?: { placeType: string | null } | null }): HideableCard => ({ category: gem.location?.placeType, topics: gem.tags });
