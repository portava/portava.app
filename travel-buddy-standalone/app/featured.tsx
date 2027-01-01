/**
 * Featured Hub — "Featured by Portava" browsing screen.
 *
 * An editorial page: the first of this week's winners is the picture at the top, the others stand below it, and
 * then every category as a small wall of unequal tiles. What a wall has no room for goes on in a row beside it.
 *
 * Entry points: Discover tab header shortcut, profile trophy "View Featured" link.
 * Tapping any card opens the normal post-detail screen.
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  View, Text, Pressable, StyleSheet, FlatList, ScrollView, RefreshControl, useWindowDimensions,
  type StyleProp, type ViewStyle,
} from 'react-native';
import { router, useFocusEffect } from 'expo-router'; import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Camera, Clapperboard, Gem, Moon, Mountain, Play, Sparkles, Trophy, UtensilsCrossed, type LucideIcon } from 'lucide-react-native';
import { layout, space } from '../src/theme/tokens';
import { brand, corner, fitDisplay, voice } from '../src/theme/brand.ts';
import { CityPhoto } from '../src/components/ui/CityPhoto.tsx';
import { EmptyState } from '../src/components/ui/EmptyState.tsx';
import { FrontStatusBar } from '../src/components/ui/FrontStatusBar.tsx'; import { ImagePressable } from '../src/components/ui/ImagePressable.tsx';
import { ShimmerBox } from '../src/components/ui/ShimmerBox.tsx';
import { TiltHeading } from '../src/components/ui/TiltHeading.tsx';
import { sheet } from '../src/components/ui/formKit.tsx';
import { FLOATING_BAR, FloatingBar, floatingTop, GLASS, MediaTile } from '../src/components/photoPage.tsx';
import { useHeroClock } from '../src/components/trips/PageHero.tsx';
import { getFeaturedHub, type FeaturedGroup, type FeaturedPost } from '../src/services/featured'; import { errorCopy } from '../src/lib/errorCopy'; import { spokenValue } from '../src/lib/spokenValue.ts'; import { primaryIdentityText, withoutHandleAsName } from '../src/lib/displayIdentity.ts';

// ── Category icon map ─────────────────────────────────────────────────────────

const CATEGORY_ICON: Record<string, LucideIcon> = {
  best_video:       Clapperboard,
  best_hidden_gem:  Gem,
  best_nightlife:   Moon,
  best_restaurant:  UtensilsCrossed,
  best_adventure:   Mountain,
  best_photo:       Camera,
};

const nameOf = (post: FeaturedPost) => primaryIdentityText(withoutHandleAsName(post.author));
const placeOf = (post: FeaturedPost) => [post.locationCity, post.locationCountry].filter(Boolean).join(', ');

/** A post that was picked. `winner`: its category stands on it, since no heading above says it. */
function PickTile({ post, winner, large, orange, style }: { post: FeaturedPost; winner?: boolean; large?: boolean; orange?: boolean; style?: StyleProp<ViewStyle> }) {
  const name = nameOf(post), video = post.mediaType === 'video';
  const place = winner ? placeOf(post) : post.locationCity;
  const ink = orange && !post.thumbnailUrl && styles.onOrange;
  return (
    <ImagePressable
      style={({ pressed }) => [style, pressed && styles.pressed]}
      onPress={() => router.push(`/post/${post.postId}` as any)}
      accessibilityRole="button"
      accessibilityLabel={winner ? `Featured post by ${name}` : `Post by ${name}`}
      accessibilityValue={spokenValue([winner && post.categoryLabel, video && 'Video', place].filter(Boolean).join(', '))}
    >
      <MediaTile uri={post.thumbnailUrl} icon={CATEGORY_ICON[post.category] ?? Trophy} orange={orange} shade={large ? 'foot' : 'words'} pixels={large ? 1000 : 600} style={styles.tile}>
        <View style={[styles.words, large && styles.wordsLarge, video && styles.wordsVideo]}>
          {winner ? <Text style={[styles.kind, !!ink && styles.kindOnOrange]}>{post.categoryLabel}</Text> : null}
          <Text style={[large ? styles.nameLarge : styles.name, ink]} numberOfLines={2}>{name}</Text>
          {place ? <Text style={[styles.place, ink]} numberOfLines={1}>{place}</Text> : null}
        </View>
        {video ? <View style={styles.video}><Play size={16} strokeWidth={2.4} color={brand.paper} fill={brand.paper} /></View> : null}
      </MediaTile>
    </ImagePressable>
  );
}

// ── This Week's Winners ───────────────────────────────────────────────────────

/** The winners after the first, which is the picture at the top of the page. */
function Winners({ posts }: { posts: FeaturedPost[] }) {
  if (posts.length === 0) return null;
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.heading}>This Week's Winners</Text>
      <Mosaic posts={posts} winner />
    </View>
  );
}

// ── Category ──────────────────────────────────────────────────────────────────

function CategoryRow({ group, turn }: { group: FeaturedGroup; turn: number }) {
  return (
    <View style={styles.section}>
      <View style={styles.headingRow}>
        <Text accessibilityRole="header" style={styles.heading}>{group.categoryLabel}</Text>
        <Text style={styles.count} accessibilityLabel={`${group.posts.length} ${group.posts.length === 1 ? 'post' : 'posts'}`}>{group.posts.length}</Text>
      </View>
      <Mosaic posts={group.posts} turn={turn} />
    </View>
  );
}

/** One: across the page. Two: unequal halves. Three: one tall and two beside it, on either side in turn. The rest: a row to swipe. */
function Mosaic({ posts, winner, turn = 0 }: { posts: FeaturedPost[]; winner?: boolean; turn?: number }) {
  const [first, second, third] = posts, rest = posts.slice(3), turned = turn % 2 === 1;
  const { fontScale } = useWindowDimensions();
  if (!first) return null;
  // With large text the names need the whole width: one tile under the other.
  const oneByOne = fontScale > 1.3;
  return (
    <>
      {oneByOne ? posts.slice(0, 3).map((post, n) => <PickTile key={post.id} post={post} winner={winner} large orange={n % 2 === 1} style={styles.alone} />)
        : <View style={[styles.mosaic, turned && !!second && styles.mosaicTurned]}>
        <PickTile post={first} winner={winner} large orange={turned} style={second ? styles.tall : styles.across} />
        {second && !third ? <PickTile post={second} winner={winner} orange={!turned} style={styles.beside} /> : null}
        {second && third ? (
          <View style={styles.pair}>
            <PickTile post={second} winner={winner} orange={!turned} style={styles.half} />
            <PickTile post={third} winner={winner} style={styles.half} />
          </View>
        ) : null}
      </View>}
      {rest.length > 0 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.more} contentContainerStyle={styles.moreRow}>
          {rest.map((post, n) => <PickTile key={post.id} post={post} winner={winner} orange={n % 3 === 1} style={[styles.moreTile, oneByOne && styles.moreTileWide]} />)}
        </ScrollView>
      ) : null}
    </>
  );
}

// ── Fallback notice ───────────────────────────────────────────────────────────
//
// Shown when the API returns isFallback:true — portava_featured had no live
// rows and the server synthesised content from @Portava's own posts instead.

function FallbackNotice() {
  return (
    <View style={styles.fallbackNotice}>
      <Sparkles size={24} strokeWidth={2.2} color={brand.ink} />
      <Text style={styles.fallbackNoticeText}>
        Showcasing Rumazi's top posts while new featured selections are being curated.
      </Text>
    </View>
  );
}

// ── The top ───────────────────────────────────────────────────────────────────

/** The first winner fills the top of the page. Without one it is a travel photograph, which is nobody's post. */
function Top({ winner, onLayout }: { winner?: FeaturedPost; onLayout: React.ComponentProps<typeof View>['onLayout'] }) {
  const { width: windowWidth, height, fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(Math.min(windowWidth, layout.maxWidth));
  const insets = useSafeAreaInsets();
  const size = Math.round(fitDisplay(['Featured by', 'Rumazi'], width - 40, 74) / Math.max(1, Math.min(fontScale, 1.35)));
  const heading = <TiltHeading lead="Featured by" accent="Rumazi" size={size} color={brand.paper} label="Featured by Rumazi" />;
  const tall = { minHeight: Math.max(winner ? 520 : 380, Math.min(680, height * (winner ? 0.74 : 0.52))) };
  const below = { paddingTop: floatingTop(insets.top) + FLOATING_BAR + 24 };
  return (
    <View onLayout={(event) => { setWidth(event.nativeEvent.layout.width); onLayout?.(event); }}>
      {winner ? (
        <ImagePressable onPress={() => router.push(`/post/${winner.postId}` as any)} style={({ pressed }) => pressed && styles.topPressed}
          accessibilityRole="button" accessibilityLabel={`Featured post by ${nameOf(winner)}`}
          accessibilityValue={spokenValue([winner.categoryLabel, winner.mediaType === 'video' && 'Video', placeOf(winner)].filter(Boolean).join(', '))}>
          <MediaTile uri={winner.thumbnailUrl} icon={CATEGORY_ICON[winner.category] ?? Trophy} shade="cover" pixels={1200} style={[styles.top, tall]}>
            <View style={[styles.topWords, below]}>
              {heading}
              <View style={styles.topPick}>
                <View style={styles.topKind}><Trophy size={18} strokeWidth={2.3} color={brand.ink} /><Text style={styles.topKindText}>{winner.categoryLabel}</Text></View>
                <Text style={styles.topName}>{nameOf(winner)}</Text>
                {placeOf(winner) ? <Text style={styles.topPlace}>{placeOf(winner)}</Text> : null}
              </View>
            </View>
          </MediaTile>
        </ImagePressable>
      ) : (
        <CityPhoto scene="sunset" shade="hero" width={1000} height={1000} style={[styles.top, tall]}>
          <View style={[styles.topWords, below]}>{heading}</View>
        </CityPhoto>
      )}
    </View>
  );
}

// ── Main screen ───────────────────────────────────────────────────────────────

export default function FeaturedHubScreen() {
  const insets = useSafeAreaInsets();
  const [groups, setGroups] = useState<FeaturedGroup[]>([]);
  const [winners, setWinners] = useState<FeaturedPost[]>([]);
  const [isFallback, setIsFallback] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);

    const result = await getFeaturedHub();
    if (result.ok && result.data) {
      setGroups(result.data.groups);
      setWinners(result.data.thisWeeksWinners);
      setIsFallback(result.data.isFallback === true);
    } else {
      setError(errorCopy(result.message, 'Could not load featured posts'));
    }

    if (isRefresh) setRefreshing(false);
    else setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useFocusEffect(
    useCallback(() => {
      // Silently refresh on re-focus (non-blocking)
      load();
    }, [load]),
  );

  const nothing = groups.length === 0 && winners.length === 0;
  // What is on the page stays there while it is read again.
  const waiting = loading && nothing;
  const lead = error || waiting ? undefined : winners[0];
  const { onScroll, onHeroLayout, past } = useHeroClock(undefined, floatingTop(insets.top) + FLOATING_BAR);

  const sections = waiting || error ? [] : [
    ...(isFallback ? [{ key: 'fallback-notice', render: () => <FallbackNotice /> }] : []),
    { key: 'winners', render: () => <Winners posts={winners.slice(1)} /> },
    ...groups.map((group, turn) => ({ key: group.category, render: () => <CategoryRow group={group} turn={turn} /> })),
  ];

  return (
    <View style={styles.screen}>
      <FrontStatusBar style={past ? 'dark' : 'light'} />
      <FloatingBar onLeave={() => returnToPreviousScreen('/')} past={past} title="Featured by Rumazi" />
      <FlatList
        data={sections}
        keyExtractor={(item) => item.key}
        renderItem={({ item }) => item.render()}
        showsVerticalScrollIndicator={false}
        onScroll={onScroll}
        scrollEventThrottle={16}
        contentContainerStyle={[styles.listContent, { paddingBottom: insets.bottom + space.xxl }]}
        ListHeaderComponent={<Top key={lead?.id ?? 'none'} winner={lead} onLayout={onHeroLayout} />}
        ListEmptyComponent={waiting ? (
          <View style={styles.section} accessible accessibilityLabel="Loading featured posts" accessibilityState={{ busy: true }}>
            <ShimmerBox height={30} width="62%" borderRadius={10} />
            <View style={styles.mosaic}>
              <View style={styles.tall}><ShimmerBox height={320} borderRadius={corner.tile} /></View>
              <View style={styles.pair}><ShimmerBox height={155} borderRadius={corner.tile} /><ShimmerBox height={155} borderRadius={corner.tile} /></View>
            </View>
          </View>
        ) : error ? (
          <View style={styles.section}>
            <Text style={styles.heading}>{error}</Text>
            <Pressable accessibilityRole="button" style={({ pressed }) => [sheet.main, styles.retryBtn, pressed && styles.pressed]} onPress={() => load()}>
              <Text style={sheet.mainText}>Retry</Text>
            </Pressable>
          </View>
        ) : null}
        ListFooterComponent={nothing && !waiting && !error ? (
          <EmptyState icon={Trophy} title="Nothing featured yet" description="Check back soon. Rumazi features the best travel content every week." />
        ) : null}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => load(true)}
            tintColor={brand.paper}
          />
        }
      />
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: brand.paper },
  listContent: { width: '100%', maxWidth: layout.maxWidth, alignSelf: 'center' },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },

  top: { borderRadius: 0, borderBottomLeftRadius: corner.card + 8, borderBottomRightRadius: corner.card + 8 },
  topPressed: { opacity: 0.92 },
  topWords: { flex: 1, justifyContent: 'space-between', gap: 40, paddingHorizontal: 20, paddingBottom: 26 },
  topPick: { alignItems: 'flex-start', gap: 4 },
  topKind: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 20, backgroundColor: brand.orange, paddingHorizontal: 15, paddingVertical: 9, marginBottom: 8 },
  topKindText: { fontSize: 15, lineHeight: 20, fontWeight: '800', letterSpacing: -0.3, color: brand.ink },
  topName: { ...voice.section, color: brand.paper },
  topPlace: { fontSize: 17, lineHeight: 22, fontWeight: '600', letterSpacing: -0.3, color: brand.paper },

  section: { paddingHorizontal: 20, paddingTop: 34, gap: 14 },
  headingRow: { flexDirection: 'row', alignItems: 'baseline', gap: 10 },
  heading: { ...voice.section, color: brand.ink, flexShrink: 1 },
  count: { ...voice.section, color: brand.strong, fontVariant: ['tabular-nums'] },

  mosaic: { flexDirection: 'row', gap: 10 },
  mosaicTurned: { flexDirection: 'row-reverse' },
  tall: { flexGrow: 1.28, flexShrink: 1, flexBasis: 0, minHeight: 320 },
  beside: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minHeight: 320 },
  across: { flex: 1, minHeight: 280 },
  alone: { height: 300 },
  pair: { flexGrow: 1, flexShrink: 1, flexBasis: 0, gap: 10 },
  half: { flexGrow: 1, minHeight: 168 },
  tile: { flex: 1 },
  more: { marginHorizontal: -20, marginTop: -4 },
  moreRow: { paddingHorizontal: 20, gap: 10 },
  moreTile: { width: 158, minHeight: 200 },
  moreTileWide: { width: 260, minHeight: 280 },

  words: { flex: 1, justifyContent: 'flex-end', paddingHorizontal: 12, paddingVertical: 14, gap: 1 },
  wordsLarge: { padding: 18 },
  wordsVideo: { paddingTop: 56 }, // under the play mark
  kind: { alignSelf: 'flex-start', overflow: 'hidden', borderRadius: 14, backgroundColor: brand.orange, paddingHorizontal: 10, paddingVertical: 5, marginBottom: 6, fontSize: 13, lineHeight: 17, fontWeight: '800', letterSpacing: -0.35, color: brand.ink },
  kindOnOrange: { backgroundColor: brand.ink, color: brand.paper },
  onOrange: { color: brand.ink },
  name: { fontSize: 17, lineHeight: 21, fontWeight: '800', letterSpacing: -0.4, color: brand.paper },
  nameLarge: { ...voice.card, color: brand.paper },
  place: { fontSize: 14, lineHeight: 18, fontWeight: '600', letterSpacing: -0.15, color: brand.paper },
  video: { position: 'absolute', top: 12, right: 12, borderRadius: 18, backgroundColor: GLASS, padding: 10 },

  fallbackNotice: { flexDirection: 'row', alignItems: 'center', gap: 14, marginHorizontal: 20, marginTop: 20, borderRadius: 22, backgroundColor: brand.tint, padding: 18 },
  fallbackNoticeText: { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
  retryBtn: { alignSelf: 'flex-start' },
});
