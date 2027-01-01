/**
 * Media tab screen — Watch · Grid · Gems navigation shell.
 *
 * Gated by MEDIA_TAB_ENABLED feature flag (the tab is hidden from the nav bar
 * when the flag is off, but the route is registered so deep-links still work).
 *
 * Each mode owns independent state via MediaStoreProvider. The mode selector
 * sits inside the safe area at the top of the screen. A floating camera/create
 * button (bottom-right) navigates to /create in Watch and Grid modes. In Gems
 * mode the button opens MediaQuickCreateSheet which offers both "Add a Gem"
 * (when MEDIA_HIDDEN_GEMS_CREATE_ENABLED is on) and all standard creation types.
 *
 * useFocusEffect emits MEDIA_PAUSE_ALL when the screen blurs so any future
 * player instances pause automatically on tab switch.
 */

import React, { useCallback, useMemo, useState } from 'react';
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  Platform, useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router, useFocusEffect } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { LinearGradient } from 'expo-linear-gradient';
import { CalendarDays, Camera, Gem, Globe, Users } from 'lucide-react-native';

import { useFeatureFlags } from '../../src/context/FeatureFlagsContext';
import {
  MediaStoreProvider,
  useMediaStore,
  type MediaMode,
} from '../../src/stores/mediaStore';
import { MediaModeSelector } from '../../src/components/media/MediaModeSelector';
import { WatchFeed } from '../../src/components/media/WatchFeed';
import { GridFeed } from '../../src/components/media/GridFeed'; import { RoamPage } from '../../src/components/media/RoamPage.tsx'; import { roamBars } from '../../src/components/media/roamBars.ts';
import { GemsFeed } from '../../src/components/media/GemsFeed'; import { MediaWorldTabSurface } from '../../src/features/media/screens/MediaWorldTabSurface.tsx'; import { resolveMediaSurfaceDecisions } from '../../src/features/media/state/mediaSurfaceFlags.ts';
import { MediaQuickCreateSheet } from '../../src/components/media/MediaQuickCreateSheet';
import { mediaEvents } from '../../src/lib/mediaEvents';
import { color, shadow, avatar } from '../../src/theme/tokens'; import { brand } from '../../src/theme/brand.ts';
import { AppHeader, getOverlayHeaderTotalHeight } from '../../src/components/ui/AppHeader';
import { useLayoverAwareBottomInset } from '../../src/hooks/useBottomInset';

// ── Mode definitions ──────────────────────────────────────────────────────────

interface ModeItem {
  key: MediaMode;
  label: string;
  /** Feature flag that controls whether this mode is visible. */
  flagKey: string;
}

const ALL_MODES: ModeItem[] = [{ key: 'world', label: 'World', flagKey: 'MEDIA_TAB_WORLD_DEFAULT_ENABLED' }, // census-media §34 (F1): first, so the tab opens on it whenever it is listed, and listed only while MEDIA_WORLD_SHELL_ENABLED is on too (both filters below read it through resolveMediaSurfaceDecisions). Off (the seed): filtered out, and the tab is exactly as before.
  { key: 'watch', label: 'Watch', flagKey: 'MEDIA_VIEW_MODE_FULLSCREEN_ENABLED' },
  { key: 'grid',  label: 'Grid',  flagKey: 'MEDIA_VIEW_MODE_GRID_ENABLED' },
  { key: 'gems',  label: 'Gems',  flagKey: 'MEDIA_VIEW_MODE_HIDDEN_GEMS_ENABLED' },
];

// ── Inner screen (reads store after provider is mounted) ──────────────────────

function MediaScreenInner() {
  const insets = useSafeAreaInsets();
  const bottomInset = useLayoverAwareBottomInset();
  const { isEnabled, loading: flagsLoading } = useFeatureFlags(); // census-media MD286/MD419/MD427 (2026-10-24): nothing autoplays before the flags say which surface opens
  const { selectedMode, setMode, restored } = useMediaStore(); // restored: the saved mode is back (World on: 'world' arrives only then)

  const [quickSheetOpen, setQuickSheetOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const [emptyOffersPost, setEmptyOffersPost] = useState(false); // the empty Watch feed has "Create a post" in the middle of the page

  // Filter out modes disabled by feature flags.
  const enabledModes = useMemo(
    () => ALL_MODES.filter(({ key, flagKey }) => (key === 'world' ? resolveMediaSurfaceDecisions(isEnabled).worldDefault : isEnabled(flagKey))),
    [isEnabled],
  );

  // Emit MEDIA_PAUSE_ALL when the tab loses focus so future players pause cleanly.
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => {
        setFocused(false);
        mediaEvents.emit('MEDIA_PAUSE_ALL');
      };
    }, []),
  );

  // Grid mode uses a solid paper surface; Watch and Gems use the dark immersive bg.
  const isImmersive = selectedMode !== 'grid';
  const screenBg = isImmersive ? color.ink : color.paper;

  // In Gems mode: open the quick-create sheet (which offers "Add a Gem" + others).
  // In Watch/Grid mode: navigate directly to /create.
  const isGemsMode = selectedMode === 'gems';

  function handleFabPress() {
    if (isGemsMode) {
      setQuickSheetOpen(true);
    } else {
      router.push('/create');
    }
  }

  // Grid mode: content must clear the mode-selector pill, which sits at
  // (insets.top + 8) and is 44 px tall, more with large text, plus a 4 px breathing gap.
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const GRID_SELECTOR_CLEARANCE = 8 + roamBars(fontScale).mode + 4;

  // The shade under the header of a full-screen picture, and how far it runs out below it.
  const headerTall = getOverlayHeaderTotalHeight(insets.top), topShadeTall = headerTall + 110;
  const topShade = useMemo(() => (
    <LinearGradient pointerEvents="none" colors={TOP_SHADE} locations={[0, headerTall / topShadeTall, 1]} style={[styles.topShade, { height: topShadeTall }]} />
  ), [headerTall, topShadeTall]);
  const watching = selectedMode === 'watch' && !flagsLoading && restored; // each video carries the shade itself then, so that it lies under the buttons on the video and not over them

  // The World entry of the grid stands beside the mode selector, which is centred. It says its name where there is room.
  const worldEntry = isEnabled('MEDIA_WORLD_SHELL_ENABLED') && !enabledModes.some(({ key }) => key === 'world') && !isImmersive;
  const [row, setRow] = useState({ all: windowWidth, modes: 0 }), print = Math.max(1, fontScale);
  const beside = (row.all - (row.modes || (72 * enabledModes.length + 24) * print)) / 2 + 12; // the selector keeps 12 at its sides
  const entryNamed = beside >= 24 + 88 * print, entryLeft = Math.max(8, Math.min(16, beside - 52));
  const modesMoved = worldEntry ? Math.min(entryLeft + 40, 2 * Math.max(0, entryLeft + 52 - beside)) : 0;

  return (
    <View style={[styles.screen, { backgroundColor: screenBg }]}>
      {focused && <StatusBar style={isImmersive ? 'light' : 'dark'} />}
      {/* The bars float over the content (zIndex) and stand before it here: with the keyboard and with a screen reader
          the choice between Watch, Grid and Gems comes first, and not after the last tile. */}
      {/* ── World shell entry (additive; flag-gated) ─────────────────
          A subtle top-left pill opening the new World-first Media shell
          (/media-world). Hidden unless MEDIA_WORLD_SHELL_ENABLED is on, so
          this tab's default behaviour is completely unchanged when the flag
          is absent (fail-soft isEnabled → false). Additive: the Watch/Grid/
          Gems surface below is untouched. In Watch / Gems the overlay header carries it as a Globe action instead. */}
      {worldEntry && (
        <Pressable
          style={({ pressed }) => [
            styles.worldEntryBtn,
            { top: insets.top + 8, left: entryLeft }, !entryNamed && styles.worldEntryRound,
            pressed && styles.pressed,
          ]}
          onPress={() => router.push('/media-world')}
          accessibilityRole="button"
          accessibilityLabel="Open the World media shell"
          hitSlop={8}
        >
          {entryNamed ? <>
            <Globe size={16} color={brand.accent} strokeWidth={2.2} />
            <Text style={styles.worldEntryText}>World</Text>
          </> : <Globe size={20} color={brand.accent} strokeWidth={2.2} />}
        </Pressable>
      )}

      {/* ── Overlay header for immersive modes (Watch / Gems) ───────── */}
      {isImmersive && selectedMode !== 'world' && (
        <AppHeader
          variant="overlay" transparent rightActions={[
            ...(isEnabled('roam_v2_for_you_enabled') ? [{ icon: <Users size={22} color="#fff" strokeWidth={2.2} />, onPress: () => router.push('/roam/communities' as never), accessibilityLabel: 'Manage community follows' }] : []),
            ...(isEnabled('shared_moments_enabled') && isEnabled('roam_public_live_plans_enabled') ? [{ icon: <CalendarDays size={22} color="#fff" strokeWidth={2.2} />, onPress: () => router.push('/roam/live-plans' as any), accessibilityLabel: 'Open public Live Plans' }] : []),
            ...(isEnabled('MEDIA_WORLD_SHELL_ENABLED') && !enabledModes.some(({ key }) => key === 'world') ? [{ icon: <Globe size={22} color="#fff" strokeWidth={2.2} />, onPress: () => router.push('/media-world'), accessibilityLabel: 'Open the World media shell' }] : []),
          ]}
          title="Roam" // the chips right below it say which part of Roam this is
        />
      )}

      {/* ── Mode selector — overlaid at the top, inside safe area ───── */}
      {enabledModes.length > 1 && selectedMode !== 'world' && (
        <View
          style={[styles.selectorOverlay, { top: isImmersive ? getOverlayHeaderTotalHeight(insets.top) + 4 : insets.top + 8, paddingLeft: modesMoved }]}
          pointerEvents="box-none"
          onLayout={(event) => { const all = event.nativeEvent.layout.width; setRow((was) => (was.all === all ? was : { ...was, all })); }}
        >
          <View style={styles.selector} pointerEvents="box-none"
            onLayout={(event) => { const modes = event.nativeEvent.layout.width; setRow((was) => (was.modes >= modes ? was : { ...was, modes })); }}>{/* the widest it was: moved aside, it can be narrower, and must not move back for that */}
            <MediaModeSelector
              modes={enabledModes}
              selectedMode={selectedMode}
              onSelect={setMode}
            />
          </View>
        </View>
      )}

      {/* ── Mode content (fills remaining space) ────────────────────── */}
      <View style={styles.content}>
        {selectedMode === 'watch' && !flagsLoading && restored && <WatchFeed onCreate={handleFabPress} onOffer={setEmptyOffersPost} topShade={topShade} />}{selectedMode === 'watch' && (flagsLoading || !restored) && <RoamPage loading="Loading videos" />}{selectedMode === 'world' && <MediaWorldTabSurface modeSwitcher={enabledModes.length > 1 ? <MediaModeSelector modes={enabledModes} selectedMode={selectedMode} onSelect={setMode} /> : null} />}
        {selectedMode === 'grid'  && (
          <View style={{ flex: 1, paddingTop: insets.top + GRID_SELECTOR_CLEARANCE }}>
            <GridFeed gems={enabledModes.some(({ key }) => key === 'gems')} />
          </View>
        )}
        {selectedMode === 'gems'  && (
          <GemsFeed topShade={topShade}
            nearMeEnabled={isEnabled('MEDIA_HIDDEN_GEMS_NEARBY_ENABLED')}
            onViewPlace={(item) => {
              const placeId = item.location?.canonicalPlaceId;
              if (placeId) router.push(`/place/${placeId}` as any);
            }}
          />
        )}
      </View>
      {isImmersive && selectedMode !== 'world' && !watching && !isGemsMode ? topShade : null}

      {/* Grid mode has no second, top-right create button: the FAB below is
          already "Create a post" in Grid, and the extra one sat in the mode
          selector's row, where four chips (World · Watch · Grid · Gems) reach
          it on 375 and 390 pt wide phones. */}
      {/* ── Floating create button ───────────────────────────────────── */}
      {/* In Gems mode: Gem icon that opens the quick-create sheet.
          In Watch / Grid: Camera icon that navigates directly to /create. */}
      {selectedMode === 'watch' && emptyOffersPost ? null : <Pressable
        style={({ pressed }) => [
          styles.fab,
          { bottom: bottomInset + 16 }, !isImmersive && styles.fabOnTiles,
          pressed && styles.pressed,
        ]}
        onPress={handleFabPress}
        accessibilityRole="button"
        accessibilityLabel={isGemsMode ? 'Add a Gem' : 'Create a post'}
        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
      >
        {isGemsMode ? (
          <Gem size={24} color={brand.ink} strokeWidth={2.2} />
        ) : (
          <Camera size={24} color={brand.ink} strokeWidth={2.2} />
        )}
      </Pressable>}

      {/* ── Quick-create sheet (Gems mode only) ─────────────────────── */}
      <MediaQuickCreateSheet
        visible={quickSheetOpen}
        onClose={() => setQuickSheetOpen(false)}
        showGemEntry={isGemsMode}
      />
    </View>
  );
}

// ── Root export (wraps in MediaStoreProvider) ─────────────────────────────────

export default function MediaScreen() {
  const { isEnabled, loading: flagsLoading } = useFeatureFlags();

  // Determine enabled modes to pass as hint to the store for defaultMode logic.
  // When flags are still loading, pass all modes so the store doesn't snap to
  // an empty set; reconciliation runs again once flagsLoading becomes false.
  const enabledModes = useMemo<MediaMode[]>(
    () =>
      flagsLoading
        ? ['watch', 'grid', 'gems']
        : ALL_MODES
            .filter(({ key, flagKey }) => (key === 'world' ? resolveMediaSurfaceDecisions(isEnabled).worldDefault : isEnabled(flagKey)))
            .map(({ key }) => key),
    [isEnabled, flagsLoading],
  );

  // Resolve default mode: first enabled mode after flags load.
  const defaultMode: MediaMode = flagsLoading ? 'watch' : (enabledModes[0] ?? 'watch');

  return (
    <MediaStoreProvider
      defaultMode={defaultMode}
      enabledModes={enabledModes}
      flagsLoading={flagsLoading} openOnDefault={defaultMode === 'world'}
    >
      <MediaScreenInner />
    </MediaStoreProvider>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────────

/** From the top edge, to the end of the header, to nothing. In one piece: a tinted bar over a fade met it in a visible line. */
const TOP_SHADE = ['rgba(20,20,22,0.70)', 'rgba(20,20,22,0.62)', 'rgba(20,20,22,0)'] as const;

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  content: {
    flex: 1,
  },
  topShade: { position: 'absolute', top: 0, left: 0, right: 0 },
  selector: { alignSelf: 'center', maxWidth: '100%' },
  selectorOverlay: {
    position: 'absolute',
    left: 0,
    right: 0,
    zIndex: 10,
    // pointerEvents="box-none" set on the View so touches pass through
    // to the content behind, except for the selector itself.
  },
  fab: {
    position: 'absolute',
    right: 20,
    width: avatar.s52, height: avatar.s52,
    borderRadius: avatar.s52 / 2,
    backgroundColor: brand.orange,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 20,
    ...shadow.float,
  },
  /** Over the grid it can lie on a ticket that is as orange as it is. */
  fabOnTiles: { borderWidth: 3, borderColor: brand.paper },
  pressed: { opacity: 0.92, transform: [{ scale: 0.975 }] },
  // World shell entry pill — top-left, in the ink of the mode selector beside it; additive (flag-gated).
  worldEntryBtn: {
    position: 'absolute', // `left` is set where it is drawn
    minHeight: 44, // as tall as the mode selector beside it
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: brand.ink,
    zIndex: 20,
  },
  worldEntryRound: { width: 44, justifyContent: 'center', paddingHorizontal: 0 },
  worldEntryText: {
    fontSize: 14,
    fontWeight: '800',
    letterSpacing: -0.3,
    color: brand.paper,
  },
});
