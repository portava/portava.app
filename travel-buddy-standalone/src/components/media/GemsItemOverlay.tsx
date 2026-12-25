/**
 * GemsItemOverlay — full-screen overlay for a single Gems feed item.
 *
 * Layout (bottom-anchored, like Watch):
 *   ┌─────────────────────────────────┐
 *   │                                 │
 *   │         (media fills bg)        │
 *   │                                 │
 *   │  [illustrative banner if set]   │
 *   ├─────────────────── ─────────────┤  ← bottom zone
 *   │  PLACE BLOCK (dominant)         │  place name, type badge, city/area
 *   │  [View Place] [Add to Trip]     │  action chips
 *   │  [Directions]                   │
 *   │  ─────────────────────────────  │
 *   │  Creator row: avatar · name     │  secondary
 *   │  Caption (2 lines, expandable)  │
 *   └─────────────────────────────────┘
 *
 *   Right column: Like · Comment · Save · Share · ⋯ (more)
 *   "Wrong place" lives inside the more-menu sheet.
 */
import React, { useCallback, useState } from 'react';
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  Platform,
} from 'react-native';
import { Avatar } from '../ui/Avatar.tsx';
import { LinearGradient } from 'expo-linear-gradient'; import { Bookmark, MessageCircle } from 'lucide-react-native'; // census-media §31.13: the rail's comment and save glyphs
import { avatar, color, space, radius, type as t } from '../../theme/tokens.ts'; import { useLayoverAwareBottomInset } from '../../hooks/useBottomInset.ts'; // census-media §40: the rail clears the Media tab's FAB
import type { GemsFeedItem } from '../../hooks/useGemsFeed.ts';
import { PlaceQuickActions } from '../PlaceQuickActions.tsx';
import { StampButton } from '../stamps/StampButton.tsx';
import { GemStateBadge } from '../gems/GemStateBadge.tsx'; import { countSublabel, isKnownFalse } from '../../lib/unreadCount.ts'; import { codeText, ltrText, placeWithCountry, tr } from '../../i18n/index.ts'; import { OWN_NAMES } from '../../lib/location/shownPlace.ts'; const FOLLOWED = { Following: { text: tr('common.following'), label: 'gems.unfollow' }, Requested: { text: tr('gems.requested'), label: 'gems.requestedToFollow' }, Friends: { text: tr('common.friends'), label: 'gems.friendsNamed' } } as const;

// ── Helper: place type display label ─────────────────────────────────────────

const PLACE_TYPE_LABEL: Record<string, string> = {
  food:       tr('gems.foodDrink'),
  nightlife:  tr('gems.nightlifeName'),
  nature:     tr('gems.nature2'),
  beaches:    tr('gems.beach'),
  waterfalls: tr('gems.waterfall'),
  views:      tr('gems.viewpoint'),
  culture:    tr('gems.cultural'),
  shopping:   tr('gems.shoppingName'),
  wellness:   tr('gems.wellness2'),
  drink:      tr('gems.drink'),
  adventure:  tr('gems.adventureName'),
  local_secret: tr('gems.localSecret'),
  market:     tr('gems.market'),
  viewpoint:  tr('gems.viewpoint'),
  transport:  tr('gems.transport'),
};

function placeTypeLabel(raw: string | null | undefined): string {
  if (!raw) return tr('gems.place');
  return PLACE_TYPE_LABEL[raw] ?? codeText(raw);
}

// ── Props ─────────────────────────────────────────────────────────────────────

export interface GemsItemOverlayProps {
  item: GemsFeedItem;
  onViewPlace?: (item: GemsFeedItem) => void;
  onFollowCreator?: (creatorId: string) => void;
  /** What a follow from here made of it: shown in place of "Follow". */
  followedAs?: 'Following' | 'Requested' | 'Friends';
  onViewCreator?: (item: GemsFeedItem) => void;
  /** Omit to disable comment action for non-post-backed items (e.g. gems). */
  onComment?: (item: GemsFeedItem) => void;
  onSave?: (item: GemsFeedItem) => void;
  onShare?: (item: GemsFeedItem) => void;
  onWrongPlace?: (item: GemsFeedItem) => void;
  /**
   * When provided, tapping ⋯ calls this instead of opening the legacy inline mini-menu.
   * Use this to delegate to a unified MediaMoreMenu (recommended for all new surfaces).
   */
  onMore?: (item: GemsFeedItem) => void;
  /** Optimistic saved state from useMediaSave — overrides item.viewerState.hasSaved when provided. */
  isSaved?: boolean;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function GemsItemOverlay({
  item,
  onViewPlace,
  onFollowCreator,
  followedAs,
  onViewCreator,
  onComment,
  onSave,
  onShare,
  onWrongPlace,
  onMore,
  isSaved,
}: GemsItemOverlayProps) {
  // Legacy inline mini-menu — only used when onMore is not provided.
  const [moreMenuOpen, setMoreMenuOpen] = useState(false); const tabBarClearance = useLayoverAwareBottomInset(); // census-media §40.12: the bottom content ends above the floating tab bar
  const [captionExpanded, setCaptionExpanded] = useState(false); const railBottom = useLayoverAwareBottomInset() + RAIL_FAB_CLEARANCE; // census-media §40: the FAB's top edge, plus a gap

  const loc = item.location;
  const firstMedia = item.media[0] ?? null;
  const isIllustrative = firstMedia?.provenanceLabel === 'illustrative';

  // When onMore is provided (e.g. GemsFeed wires MediaMoreMenu), delegate to it.
  // Otherwise fall back to the legacy inline mini-menu.
  const handleMorePress = useCallback(() => {
    if (onMore) {
      onMore(item);
    } else {
      setMoreMenuOpen((v) => !v);
    }
  }, [item, onMore]);

  const handleWrongPlace = useCallback(() => {
    setMoreMenuOpen(false);
    onWrongPlace?.(item);
  }, [item, onWrongPlace]);

  return (
    <View style={styles.overlay} pointerEvents="box-none">
      {/* ── Illustrative banner ───────────────────────────────────────────── */}
      {isIllustrative && (
        <View style={styles.illustrativeBanner}>
          <Text style={styles.illustrativeBannerText}>
            {tr('gems.illustrativeImageNotActualLocation')}
          </Text>
        </View>
      )}

      {/* ── Bottom gradient scrim ─────────────────────────────────────────── */}
      <LinearGradient
        colors={['transparent', 'rgba(0,0,0,0.72)', 'rgba(0,0,0,0.92)']}
        style={styles.scrim}
        pointerEvents="none"
      />

      {/* ── Right action column ───────────────────────────────────────────── */}
      <View style={[styles.actionColumn, { bottom: railBottom }]} testID="gems-action-rail">
        <StampButton
          entityType="gem"
          entityId={item.id}
          initialCount={item.stats.likeCount} // null = unread (census-media §47): drawn as the mark, never 0
          initialIsStamped={item.viewerState?.hasLiked ?? false}
          iconSize={24} tone="onDark"
          style={styles.stampBtnWrapper}
        />
        {/* Comments are disabled for gem items (not post-backed); only shown when onComment is wired. */}
        {onComment && (
          <ActionButton
            icon={<MessageCircle size={26} color={color.onInk} strokeWidth={1.8} />} // census-media §31.13: was label="💬", a colour emoji the source cannot colour
            sublabel={countSublabel(item.stats.commentCount)}
            onPress={() => onComment(item)}
            accessibilityLabel={tr('common.comment')}
          />
        )}
        <ActionButton
          icon={<Bookmark size={26} color={(isSaved ?? item.viewerState.hasSaved) ? color.signal : color.onInk} fill={(isSaved ?? item.viewerState.hasSaved) ? color.signal : 'transparent'} strokeWidth={(isSaved ?? item.viewerState.hasSaved) ? 0 : 1.8} />} // census-media §31.13: was the emoji swap 🔖 / 🏷; saved is now a filled `signal` bookmark, as on the Watch rail
          sublabel={countSublabel(item.stats.saveCount)}
          active={(isSaved ?? item.viewerState.hasSaved) === true}
          onPress={() => onSave?.(item)}
          accessibilityLabel={tr('common.save')}
        />
        <ActionButton
          label="↑"
          onPress={() => onShare?.(item)}
          accessibilityLabel={tr('common.share')}
        />
        <ActionButton
          label="⋯"
          onPress={handleMorePress}
          accessibilityLabel={tr('gems.moreOptions')}
        />
      </View>

      {/* ── More menu (inline sheet) ──────────────────────────────────────── */}
      {moreMenuOpen && (
        <View style={styles.moreMenu}>
          <Pressable
            style={({ pressed }) => [styles.moreMenuItem, pressed && styles.moreMenuItemPressed]}
            onPress={handleWrongPlace}
          >
            <Text style={styles.moreMenuItemText}>{tr('gems.wrongPlace')}</Text>
          </Pressable>
          <Pressable
            style={({ pressed }) => [styles.moreMenuItem, pressed && styles.moreMenuItemPressed]}
            onPress={() => setMoreMenuOpen(false)}
          >
            <Text style={[styles.moreMenuItemText, styles.moreMenuItemCancel]}>{tr('common.cancel')}</Text>
          </Pressable>
        </View>
      )}

      {/* ── Bottom content ─────────────────────────────────────────────────── */}
      <View style={[styles.bottomContent, { paddingBottom: tabBarClearance }]} testID="gems-bottom-content">
        {/* Place block — dominant */}
        {loc && (
          <View style={styles.placeBlock}>
            {/* Place type badge */}
            <View style={styles.placeTypeBadge}>
              <Text style={styles.placeTypeBadgeText}>{placeTypeLabel(loc.placeType)}</Text>
              {loc.isVerified && (
                <Text style={styles.verifiedDot}> ✓</Text>
              )}
            </View>

            {/* Place name */}
            <Text style={styles.placeName} numberOfLines={2}>
              {loc.name ?? tr('gems.hiddenGem2')}
            </Text>

            {/* §16 / §46.1 — calm gem-state pill + confidence. Renders nothing
                when the item carries no gemState (degrade to today's layout). */}
            <GemStateBadge
              state={item.gemState}
              confidence={item.gemConfidence}
              showConfidence
              style={styles.gemStateBadge}
            />

            {/* City / area */}
            {(loc.city || loc.country) && (
              <Text style={styles.placeArea} numberOfLines={1}>
                {placeWithCountry(loc.city, loc.country)}
              </Text>
            )}

            {/* Action chips */}
            <View style={styles.chipRow}>
              {loc.canonicalPlaceId && (
                <Pressable
                  style={({ pressed }) => [styles.chip, pressed && styles.chipPressed]}
                  onPress={() => onViewPlace?.(item)}
                  accessibilityLabel={tr('gems.viewPlace')}
                >
                  <Text style={styles.chipText}>{tr('gems.viewPlace2')}</Text>
                </Pressable>
              )}
            </View>
            {/* Quick actions: + Trip, + Event, Navigate */}
            <PlaceQuickActions
              place={{
                id: loc.canonicalPlaceId ?? undefined,
                name: loc.name ?? OWN_NAMES.place,
                city: loc.city ?? null,
                lat: loc.lat ?? null,
                lng: loc.lng ?? null,
              }}
              sourceId={item.id}
              variant="dark"
            />
          </View>
        )}

        {/* Divider */}
        <View style={styles.divider} />

        {/* Creator row — falls back to a generic label if the profile join
            failed to resolve (both displayName and username come back empty),
            so attribution is never silently blank. */}
        <View style={styles.creatorRow}>
          <Pressable style={styles.creatorOpen} accessibilityRole="button" disabled={!item.creator.username || !onViewCreator} onPress={() => onViewCreator?.(item)}
            accessibilityLabel={item.creator.displayName || item.creator.username ? tr('gems.openTheProfileOf', { name: item.creator.displayName || item.creator.username }) : tr('gems.openTheProfileOfTraveler')}>
          <Avatar
            uri={item.creator.avatarUrl}
            name={item.creator.displayName || item.creator.username}
            size={36}
            style={styles.avatarRing}
            accessibilityLabel={tr('gems.sAvatar', { displayName: item.creator.displayName || tr('gems.traveler') })}
          />

          <View style={styles.creatorInfo}>
            <Text style={styles.creatorName} numberOfLines={1}>
              {item.creator.displayName || (item.creator.username ? ltrText(`@${item.creator.username}`) : tr('gems.traveler'))}
            </Text>
            {item.creator.username ? (
              <Text style={styles.creatorUsername} numberOfLines={1}>
                {ltrText(`@${item.creator.username}`)}
              </Text>
            ) : null}
          </View>
          </Pressable>

          {isKnownFalse(item.viewerState.isFollowingCreator) && ( /* an unread follow state (null, §47) asserts nothing */
            <Pressable
              style={({ pressed }) => [styles.followBtn, pressed && styles.chipPressed]}
              onPress={() => onFollowCreator?.(item.creator.id)}
              accessibilityRole="button" disabled={followedAs === 'Requested' || followedAs === 'Friends'}
              accessibilityLabel={followedAs ? tr(FOLLOWED[followedAs].label, { name: item.creator.displayName }) : tr('gems.follow2', { displayName: item.creator.displayName })}
            >
              <Text style={styles.followBtnText}>{followedAs ? FOLLOWED[followedAs].text : tr('common.follow')}</Text>
            </Pressable>
          )}
        </View>

        {/* Caption */}
        {item.caption ? (
          <Pressable onPress={() => setCaptionExpanded((v) => !v)}>
            <Text
              style={styles.caption}
              numberOfLines={captionExpanded ? undefined : 2}
            >
              {item.caption}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

// ── ActionButton ──────────────────────────────────────────────────────────────

interface ActionButtonProps {
  label?: string; /** A source-coloured glyph drawn in place of `label` (census-media §31.13): unlike a colour emoji, the contrast test can measure it. */ icon?: React.ReactNode;
  sublabel?: string;
  active?: boolean;
  onPress: () => void;
  accessibilityLabel: string;
}

function ActionButton({ label, icon, sublabel, active, onPress, accessibilityLabel }: ActionButtonProps) {
  return (
    <Pressable
      style={({ pressed }) => [styles.actionBtn, pressed && styles.chipPressed]}
      onPress={onPress}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected: active }}
    >
      {icon ?? <Text style={[styles.actionBtnIcon, active && styles.actionBtnIconActive]}>
        {label}
      </Text>}
      {sublabel ? (
        <Text style={styles.actionBtnSublabel}>{sublabel}</Text>
      ) : null}
    </Pressable>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const BOTTOM_SAFE = Platform.OS === 'ios' ? 34 : 16;

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: 'flex-end',
  },
  illustrativeBanner: {
    position: 'absolute',
    top: 100,
    start: space.lg,
    end: 80, // clear of right action column
    backgroundColor: 'rgba(0,0,0,0.83)', // census-media §31.12: the least alpha at which the `warn` notice clears 4.5:1 over a white image; was 0.55
    borderRadius: radius.sm,
    paddingHorizontal: space.sm,
    paddingVertical: space.xs,
  },
  illustrativeBannerText: {
    ...t.stamp,
    color: color.warn,
    textAlign: 'center',
  },
  scrim: {
    ...StyleSheet.absoluteFillObject,
    top: '40%', // start gradient halfway down
  },
  actionColumn: {
    position: 'absolute', zIndex: 2, // census-media §40: above the bottom content, a later sibling whose full-width 0.81 backing painted over the rail's lower half and took its taps
    end: space.md,
    // bottom: railBottom, set at render (census-media §40); was bottom: BOTTOM_SAFE + 120, inside the Media tab FAB's box, so ⋯ sat under the FAB
    alignItems: 'center',
    gap: space.lg, paddingVertical: space.sm, paddingHorizontal: space.xs, borderRadius: 999, backgroundColor: 'rgba(0,0,0,0.89)', // census-media §31.12/§31.13: a backing under the action column. Under the StampButton's onDark tone every asserted pair on it clears from 0.74; 0.89 is kept because the rail's emoji, whose colours come from the platform font and are not measured, sit on it too
  },
  stampBtnWrapper: {
    minHeight: 44,
    minWidth: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionBtn: {
    alignItems: 'center',
    minWidth: 44,
    minHeight: 44,
    justifyContent: 'center',
  },
  actionBtnIcon: {
    fontSize: 26,
    color: color.onInk,
  },
  actionBtnIconActive: {
    color: color.signal,
  },
  actionBtnSublabel: {
    ...t.stamp,
    color: color.onInkMute,
    marginTop: 2,
  },
  moreMenu: {
    position: 'absolute',
    end: space.xl + space.lg,
    bottom: BOTTOM_SAFE + 60,
    backgroundColor: color.paperRaised,
    borderRadius: radius.md,
    overflow: 'hidden',
    minWidth: 160,
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  moreMenuItem: {
    paddingVertical: space.md,
    paddingHorizontal: space.lg,
  },
  moreMenuItemPressed: {
    backgroundColor: color.haze,
  },
  moreMenuItemText: {
    ...t.body,
    color: color.ink,
  },
  moreMenuItemCancel: {
    color: color.mute,
  },
  bottomContent: {
    paddingHorizontal: space.lg,
    // paddingBottom: tabBarClearance, set at render (census-media §40.12); was BOTTOM_SAFE + space.md (28 on web), which left the handle and caption under the floating tab bar
    paddingEnd: 80, // clear of right action column
    gap: space.sm, paddingTop: space.md, backgroundColor: 'rgba(0,0,0,0.81)', // census-media §31.12: a backing under the place block and creator row, the least alpha at which each line clears AA over a white image
  },
  placeBlock: {
    gap: space.xs,
  },
  placeTypeBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(255,255,255,0.18)',
    borderRadius: radius.sm,
    paddingHorizontal: space.sm,
    paddingVertical: 3,
  },
  placeTypeBadgeText: {
    ...t.stamp,
    color: color.onInk,
    textTransform: 'uppercase',
  },
  verifiedDot: {
    ...t.stamp,
    color: '#B6D2C6', // census-media §31.12: `success` tinted 0.65 toward white, the least tint at 4.5:1 on the type badge over the backing (`success` is 1.48 there)
  },
  placeName: {
    ...t.title,
    color: color.onInk,
    marginTop: space.xs,
  },
  gemStateBadge: {
    marginTop: space.xs,
  },
  placeArea: {
    ...t.small,
    color: color.onInkMute,
  },
  chipRow: {
    flexDirection: 'row',
    gap: space.sm,
    marginTop: space.xs,
    flexWrap: 'wrap',
  },
  chip: {
    height: 32,
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.40)',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.30)',
  },
  chipText: {
    ...t.stamp,
    color: color.onInk,
  },
  chipPressed: {
    opacity: 0.72,
  },
  divider: {
    height: 1,
    backgroundColor: 'rgba(255,255,255,0.15)',
    marginVertical: space.xs,
  },
  creatorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
  },
  creatorOpen: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.sm },
  // Sizing/shape come from <Avatar size>; this is the contrast ring only.
  avatarRing: {
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.5)',
  },
  creatorInfo: {
    flex: 1,
    gap: 1,
  },
  creatorName: {
    ...t.bodyStrong,
    color: color.onInk,
    fontSize: 14,
  },
  creatorUsername: {
    ...t.small,
    color: color.onInkMute,
  },
  followBtn: {
    paddingHorizontal: space.md,
    paddingVertical: 6,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.onInk,
  },
  followBtnText: {
    ...t.stamp,
    color: color.onInk,
  },
  caption: {
    ...t.small,
    color: color.onInkMute,
    lineHeight: 18,
  },
});

// census-media §40 — where the action rail sits. The Media tab's FAB
// (app/(tabs)/media.tsx `fab`) floats 16 above useLayoverAwareBottomInset()
// and is avatar.s52 tall, over this overlay's right edge; the rail's bottom
// edge starts space.sm above the FAB's top edge, so its lowest control (⋯) is
// never under the FAB. The rail takes the same inset hook as the FAB, so an
// active layover pill lifts both. Pinned by
// __tests__/GemsItemOverlay.railLayer.component.test.tsx.
const RAIL_FAB_CLEARANCE = 16 + avatar.s52 + space.sm;
