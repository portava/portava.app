/**
 * GemsItemOverlay — full-screen overlay for a single Gems feed item.
 *
 * Layout, as in Watch: the picture fills the screen and one shade rises from its bottom edge behind the words.
 *   - what kind of place it is, the name of the place in large print, its city or area, View Place
 *   - its state as a hidden gem
 *   - creator row: avatar, name, Follow; and the caption (2 lines, expandable)
 *   - two round buttons (Trip, Event) and Navigate as a link
 *
 *   Right column: Like, Comment, Save, Share, More, each on its own round glass.
 *   "Wrong place" lives inside the more-menu sheet.
 */
import React, { useCallback, useState } from 'react';
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  Platform, useWindowDimensions,
} from 'react-native';
import { Avatar } from '../ui/Avatar.tsx';
import { BadgeCheck, Bookmark, ChevronRight, Ellipsis, MessageCircle, Share as ShareGlyph, TriangleAlert, UserPlus } from 'lucide-react-native'; // census-media §31.13: the rail's glyphs
import { avatar, color, space, type as t } from '../../theme/tokens.ts'; import { brand, corner, voice } from '../../theme/brand.ts'; import { useLayoverAwareBottomInset } from '../../hooks/useBottomInset.ts'; // census-media §40: the rail clears the Media tab's FAB
import type { GemsFeedItem } from '../../hooks/useGemsFeed.ts';
import { PlaceQuickActions } from '../PlaceQuickActions.tsx';
import { StampButton } from '../stamps/StampButton.tsx'; import { useStamp } from '../../hooks/useStamp.ts';
import { GEM_SHADE, WordsShade } from './WordsShade.tsx'; import { PlaceTitle } from './PlaceTitle.tsx'; import { railGlass } from './railGlass.ts'; import { captionLines, isLowScreen } from './roamBars.ts'; import { WatchPostText } from './WatchPostText.tsx'; import { LESS_GAP, nameFit } from './watchWords.ts';
import { GemStateBadge } from '../gems/GemStateBadge.tsx'; import { countSublabel, isKnownFalse, spokenCount, UNREAD_COUNT_MARK } from '../../lib/unreadCount.ts'; import { spokenValue } from '../../lib/spokenValue.ts'; import { handleUnderName, primaryIdentityText, withoutHandleAsName } from '../../lib/displayIdentity.ts';
import { webState } from '../../lib/spokenOnWeb.ts';

// ── Helper: place type display label ─────────────────────────────────────────

const PLACE_TYPE_LABEL: Record<string, string> = {
  food:       'Food & Drink',
  nightlife:  'Nightlife',
  nature:     'Nature',
  beaches:    'Beach',
  waterfalls: 'Waterfall',
  views:      'Viewpoint',
  culture:    'Cultural',
  shopping:   'Shopping',
  wellness:   'Wellness',
  drink:      'Drink',
  adventure:  'Adventure',
  local_secret: 'Local Secret',
  market:     'Market',
  viewpoint:  'Viewpoint',
  transport:  'Transport',
};

function placeTypeLabel(raw: string | null | undefined): string {
  if (!raw) return 'Place';
  return PLACE_TYPE_LABEL[raw] ?? raw;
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
  /** Where the bars over the picture end. An opened text reaches no higher. */
  barsEnd?: number;
  /** A finger is on a long text, and the list has to stand still. */
  onTextTouch?: (touching: boolean) => void;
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
  barsEnd = 0,
  onTextTouch,
}: GemsItemOverlayProps) {
  // Legacy inline mini-menu — only used when onMore is not provided.
  const [moreMenuOpen, setMoreMenuOpen] = useState(false); const tabBarClearance = useLayoverAwareBottomInset(); // census-media §40.12: the bottom content ends above the floating tab bar
  const [captionExpanded, setCaptionExpanded] = useState(false); const railBottom = useLayoverAwareBottomInset() + RAIL_FAB_CLEARANCE; // census-media §40: the FAB's top edge, plus a gap

  const { width: windowW, height: windowH, fontScale } = useWindowDimensions();
  const [wordsWidth, setWordsWidth] = useState(windowW - WORDS_LEFT - RAIL_ROOM); // until it is measured
  // How high the words are while the text is closed, the name, the person and the text among them, and all of the text.
  const [tall, setTall] = useState({ words: 0, name: 0, person: 0, text: 0, whole: 0 }), line = styles.caption.lineHeight * fontScale;
  const tell = (part: keyof typeof tall, height: number) => setTall((was) => (Math.abs(was[part] - height) < 1 ? was : { ...was, [part]: height }));
  // Closed, the name of the place takes what the bars and the other words leave. Open, on a low screen the person and all but one line of the name make way for the text.
  const low = isLowScreen(windowH), name = item.location?.name ?? 'Hidden Gem', free = windowH - barsEnd - 8, others = tall.words - tall.name - tall.text;
  const nameRoom = tall.words && barsEnd ? Math.max(1, free - others - tall.text) : undefined;
  const less = LESS_GAP + styles.captionMore.lineHeight * fontScale, reads = captionExpanded && free - others - tall.name - less < Math.min(tall.whole, 4 * line);
  const left = Math.max(2.5 * line, free - others - less - (reads ? nameFit(name, wordsWidth, { fontScale, low, room: 1 }).height - (tall.person ? tall.person + WORDS_GAP : 0) : tall.name));
  // The last line that can be seen is cut in half, so that everybody sees that the text goes on.
  const textRoom = left < tall.whole ? Math.floor((Math.floor(left / line - 0.5) + 0.5) * line) : left;
  const saved = (isSaved ?? item.viewerState.hasSaved) === true;
  // Held here, so that the glass under the button knows whether it is stamped.
  const stamp = useStamp({ entityType: 'gem', entityId: item.id, initialCount: item.stats.likeCount, initialIsStamped: item.viewerState?.hasLiked ?? false }); // null count = unread (census-media §47): drawn as the mark, never 0

  const loc = item.location, creator = withoutHandleAsName(item.creator), creatorName = primaryIdentityText(creator), creatorHandle = handleUnderName(creator);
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
            Illustrative image, not the actual location
          </Text>
        </View>
      )}

      {/* ── Right action column ───────────────────────────────────────────── */}
      <View style={[styles.actionColumn, { bottom: railBottom }, low && styles.closeTogether]} testID="gems-action-rail" pointerEvents="box-none">
        <StampButton
          entityType="gem"
          entityId={item.id}
          controlledStamp={stamp}
          iconSize={27} tone="onDark"
          style={[railGlass.button, stamp.isStamped && railGlass.buttonOn, styles.stampGlass]}
        />
        {/* Comments are disabled for gem items (not post-backed); only shown when onComment is wired. */}
        {onComment && (
          <ActionButton
            icon={<MessageCircle size={23} color={brand.paper} strokeWidth={2.1} />}
            sublabel={countSublabel(item.stats.commentCount)}
            onPress={() => onComment(item)}
            accessibilityLabel="Comment"
          />
        )}
        <ActionButton
          icon={<Bookmark size={23} color={saved ? color.signal : brand.paper} fill={saved ? color.signal : 'transparent'} strokeWidth={2.1} />}
          sublabel={countSublabel(item.stats.saveCount)}
          active={saved}
          onPress={() => onSave?.(item)}
          accessibilityLabel="Save"
        />
        <ActionButton
          icon={<ShareGlyph size={22} color={brand.paper} strokeWidth={2.1} />}
          onPress={() => onShare?.(item)}
          accessibilityLabel="Share"
        />
        <ActionButton
          icon={<Ellipsis size={24} color={brand.paper} strokeWidth={2.4} />}
          onPress={handleMorePress}
          accessibilityLabel="More options"
        />
      </View>

      {/* ── More menu (inline sheet) ──────────────────────────────────────── */}
      {moreMenuOpen && (
        <View style={styles.moreMenu}>
          <Pressable accessibilityRole="button"
            style={({ pressed }) => [styles.moreMenuItem, pressed && styles.moreMenuItemPressed]}
            onPress={handleWrongPlace}
          >
            <TriangleAlert size={18} color={color.ink} strokeWidth={2.2} />
            <Text style={styles.moreMenuItemText}>Wrong place</Text>
          </Pressable>
          <Pressable accessibilityRole="button"
            style={({ pressed }) => [styles.moreMenuItem, pressed && styles.moreMenuItemPressed]}
            onPress={() => setMoreMenuOpen(false)}
          >
            <Text style={[styles.moreMenuItemText, styles.moreMenuItemCancel]}>Cancel</Text>
          </Pressable>
        </View>
      )}

      {/* ── The words ───────────────────────────────────────────────────────── */}
      <View style={[styles.bottomContent, { paddingBottom: tabBarClearance }]} testID="gems-bottom-content" pointerEvents="box-none"
        onLayout={({ nativeEvent: { layout } }) => { setWordsWidth(layout.width - WORDS_LEFT - RAIL_ROOM); if (!captionExpanded) tell('words', layout.height); }}>
        <WordsShade colors={GEM_SHADE} />
        {/* Place block — dominant */}
        {loc && (
          <View style={styles.placeBlock}>
            <View style={styles.kindRow}>
              <Text style={styles.placeKind} numberOfLines={1}>{placeTypeLabel(loc.placeType)}</Text>
              {loc.isVerified && <BadgeCheck size={17} color={brand.paper} strokeWidth={2.3} accessible accessibilityLabel="Verified place" />}
            </View>

            <View onLayout={({ nativeEvent }) => { if (!captionExpanded) tell('name', nativeEvent.layout.height); }}><PlaceTitle name={name} width={wordsWidth} room={reads ? 1 : nameRoom} /></View>

            {/* City / area, and the way to the place itself */}
            <View style={styles.areaRow}>
              {(loc.city || loc.country) && (
                <Text style={styles.placeArea} numberOfLines={1}>
                  {[loc.city, loc.country].filter(Boolean).join(', ')}
                </Text>
              )}
              {loc.canonicalPlaceId && (
                <Pressable accessibilityRole="button"
                  style={({ pressed }) => [styles.viewPlace, pressed && styles.pressed]}
                  onPress={() => onViewPlace?.(item)}
                  accessibilityLabel="View place" hitSlop={8}
                >
                  <Text style={styles.linkText}>View Place</Text>
                  <ChevronRight size={17} color={brand.paper} strokeWidth={2.6} />
                </Pressable>
              )}
            </View>

            {/* §16 / §46.1 — calm gem-state pill + confidence. Renders nothing
                when the item carries no gemState (degrade to today's layout). */}
            <GemStateBadge
              state={item.gemState}
              confidence={item.gemConfidence}
              showConfidence
              style={styles.gemStateBadge}
            />
          </View>
        )}

        {/* Creator row — falls back to a generic label if the profile join
            failed to resolve (both displayName and username come back empty),
            so attribution is never silently blank. */}
        {reads ? null : <View style={styles.creatorRow} onLayout={({ nativeEvent }) => { if (!captionExpanded) tell('person', nativeEvent.layout.height); }}>
          <Pressable style={styles.creatorOpen} accessibilityRole="button" disabled={!item.creator.username || !onViewCreator} onPress={() => onViewCreator?.(item)}
            accessibilityLabel={`Open the profile of ${primaryIdentityText(creator, 'this traveler')}`} accessibilityValue={spokenValue(creatorHandle)}>
          <Avatar
            uri={item.creator.avatarUrl}
            name={primaryIdentityText(creator, '')}
            size={36}
            style={styles.avatarRing}
            accessibilityLabel={`${creatorName}'s avatar`}
          />

          <View style={styles.creatorInfo}>
            <Text style={styles.creatorName} numberOfLines={1}>
              {creatorName}
            </Text>
            {creatorHandle ? (
              <Text style={styles.creatorUsername} numberOfLines={1}>
                {creatorHandle}
              </Text>
            ) : null}
          </View>
          </Pressable>

          {isKnownFalse(item.viewerState.isFollowingCreator) && ( /* an unread follow state (null, §47) asserts nothing */
            <Pressable
              style={({ pressed }) => [styles.followBtn, pressed && styles.pressed]}
              onPress={() => onFollowCreator?.(item.creator.id)}
              accessibilityRole="button" disabled={followedAs === 'Requested' || followedAs === 'Friends'} hitSlop={6}
              accessibilityLabel={followedAs === 'Following' ? `Unfollow ${creatorName}` : `${followedAs ?? 'Follow'} ${creatorName}`}
            >
              {followedAs ? null : <UserPlus size={16} color={brand.paper} strokeWidth={2.4} />}
              <Text style={styles.linkText}>{followedAs ?? 'Follow'}</Text>
            </Pressable>
          )}
        </View>}

        {/* Caption */}
        {item.caption ? (
          <View onLayout={({ nativeEvent }) => { if (!captionExpanded) tell('text', nativeEvent.layout.height); }}>
            <WatchPostText
              text={item.caption} lines={captionLines(windowH)}
              cut={tall.whole === 0 ? 'unmeasured' : tall.whole > captionLines(windowH) * line + 2}
              open={captionExpanded} room={textRoom} scrolls={tall.whole > textRoom + 1}
              onOpen={setCaptionExpanded} onHeight={(height) => tell('whole', height)} onTouching={onTextTouch}
              look={CAPTION_LOOK}
            />
          </View>
        ) : null}

        {/* Quick actions: + Trip, + Event, Navigate */}
        {loc && (
          <PlaceQuickActions
            place={{
              id: loc.canonicalPlaceId ?? undefined,
              name: loc.name ?? 'Place',
              city: loc.city ?? null,
              lat: loc.lat ?? null,
              lng: loc.lng ?? null,
            }}
            sourceId={item.id}
            variant="dark"
          />
        )}
      </View>
    </View>
  );
}

// ── ActionButton ──────────────────────────────────────────────────────────────

interface ActionButtonProps {
  /** A source-coloured glyph (census-media §31.13): unlike a colour emoji, the contrast test can measure it. */
  icon: React.ReactNode;
  sublabel?: string;
  active?: boolean;
  onPress: () => void;
  accessibilityLabel: string;
}

function ActionButton({ icon, sublabel, active, onPress, accessibilityLabel }: ActionButtonProps) {
  return (
    <Pressable accessibilityRole="button"
      style={({ pressed }) => [railGlass.button, active && railGlass.buttonOn, !!sublabel && railGlass.counted, pressed && styles.pressed]}
      onPress={onPress} hitSlop={6}
      accessibilityLabel={accessibilityLabel} accessibilityValue={spokenValue(sublabel === UNREAD_COUNT_MARK ? spokenCount(null) : sublabel)}
      accessibilityState={{ selected: active }} {...webState({ selected: active })}
    >
      {icon}
      {sublabel ? (
        <Text style={railGlass.count}>{sublabel}</Text>
      ) : null}
    </Pressable>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const BOTTOM_SAFE = Platform.OS === 'ios' ? 34 : 16;

const WORDS_LEFT = space.lg, WORDS_GAP = 12;
/** Clear of the right action column. */
const RAIL_ROOM = 84;

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: 'flex-end', overflow: 'hidden',
  },
  illustrativeBanner: {
    position: 'absolute',
    top: 100,
    left: space.lg,
    right: 80, // clear of right action column
    backgroundColor: 'rgba(0,0,0,0.83)', // census-media §31.12: the least alpha at which the `warn` notice clears 4.5:1 over a white image; was 0.55
    borderRadius: 999,
    paddingHorizontal: space.md,
    paddingVertical: 6,
  },
  illustrativeBannerText: {
    ...t.stamp,
    color: color.warn,
    textAlign: 'center',
  },
  actionColumn: {
    position: 'absolute', zIndex: 2, // census-media §40: above the bottom content, a later sibling whose shade reaches across the full width and would take the rail's taps
    right: space.lg,
    // bottom: railBottom, set at render (census-media §40); was bottom: BOTTOM_SAFE + 120, inside the Media tab FAB's box, so ⋯ sat under the FAB
    alignItems: 'flex-end',
    gap: space.lg, // no ground of its own: each button stands on its own glass (railGlass)
  },
  /** On a low screen the first of them would lie under the filters. */
  closeTogether: { gap: 4 },
  stampGlass: { paddingLeft: 9, paddingRight: 10 },
  moreMenu: {
    position: 'absolute',
    right: space.xl + space.lg,
    bottom: BOTTOM_SAFE + 60, zIndex: 3,
    backgroundColor: color.paperRaised,
    borderRadius: corner.ticket,
    overflow: 'hidden',
    minWidth: 180,
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  moreMenuItem: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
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
    paddingLeft: WORDS_LEFT,
    // paddingBottom: tabBarClearance, set at render (census-media §40.12); was BOTTOM_SAFE + space.md (28 on web), which left the handle and caption under the floating tab bar
    paddingRight: RAIL_ROOM,
    gap: WORDS_GAP, // it stands on GEM_SHADE (WordsShade), never thinner than its first colour behind a word
  },
  placeBlock: { gap: 4 },
  kindRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  placeKind: {
    ...voice.button, fontSize: 15,
    color: brand.accent, flexShrink: 1,
  },
  gemStateBadge: { marginTop: space.xs },
  areaRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 12 },
  placeArea: {
    ...voice.button, fontWeight: '500', flexShrink: 1,
    color: brand.paper,
  },
  viewPlace: { flexDirection: 'row', alignItems: 'center', gap: 1, minHeight: 32 },
  linkText: {
    fontSize: 15, lineHeight: 20, fontWeight: '800', letterSpacing: -0.3,
    color: brand.paper,
  },
  pressed: {
    opacity: 0.72, transform: [{ scale: 0.975 }],
  },
  creatorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
  },
  creatorOpen: { flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 10 },
  // Sizing/shape come from <Avatar size>; this is the contrast ring only.
  avatarRing: {
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.85)',
  },
  creatorInfo: { flexShrink: 1 },
  creatorName: {
    fontSize: 16, lineHeight: 20, fontWeight: '700', letterSpacing: -0.35,
    color: brand.paper,
  },
  creatorUsername: {
    fontSize: 13, lineHeight: 17, letterSpacing: -0.1,
    color: color.onInkMute,
  },
  followBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 36, paddingHorizontal: 6 },
  caption: {
    fontSize: 16, lineHeight: 22, letterSpacing: -0.2,
    color: brand.paper,
  },
  captionMore: { fontSize: 14, lineHeight: 20, fontWeight: '700', letterSpacing: -0.2, color: color.onInkMute },
});

// census-media §40 — where the action rail sits. The Media tab's FAB
// (app/(tabs)/media.tsx `fab`) floats 16 above useLayoverAwareBottomInset()
// and is avatar.s52 tall, over this overlay's right edge; the rail's bottom
// edge starts space.sm above the FAB's top edge, so its lowest control (⋯) is
// never under the FAB. The rail takes the same inset hook as the FAB, so an
// active layover pill lifts both. Pinned by
// __tests__/GemsItemOverlay.railLayer.component.test.tsx.
const RAIL_FAB_CLEARANCE = 16 + avatar.s52 + space.sm;

const CAPTION_LOOK = { words: styles.caption, more: styles.captionMore };
