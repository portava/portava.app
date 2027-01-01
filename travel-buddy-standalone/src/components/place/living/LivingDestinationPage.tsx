/**
 * LivingDestinationPage — full-screen living destination experience.
 *
 * Renders the canonical path for /place/[id] when the living endpoint
 * returns data. Sparse places (< 5 posts) render in sparse mode:
 * photograph + facts + directions + official info + AI summary only.
 *
 * One look answers what it is, whether it is open and whether it is worth it: the photograph with the name, then the
 * facts in large print. Directions stay at the foot. Below: what is known right now, what travelers saw, the details.
 */
import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  FlatList,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  ActivityIndicator,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  AlertTriangle,
  CalendarDays,
  Camera,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  Cloud,
  Flag,
  Globe,
  Map as MapIcon,
  MapPin,
  Navigation,
  Phone,
  Radio,
  Route,
  Sparkles,
  Users,
  type LucideIcon,
} from 'lucide-react-native';
import { router } from 'expo-router'; import { openablePlaceWebsite } from '../../../lib/placeWebsite.ts';
import { CachedImage } from '../../CachedImage.tsx'; import { avatarImageUri } from '../../../lib/avatarImageUri.ts'; // PRIV-FIX-3 (census-telegraph §97): an avatar is Portava storage or nothing
import { PlaceStatusBadge } from '../PlaceStatusBadge.tsx'; import { ContentMedia } from '../../ui/ContentMedia.tsx'; import { MemoryCover } from '../../ui/MemoryCover.tsx';
import { PortavaSheet } from '../../ui/PortavaSheet.tsx'; import { TicketShape } from '../../ui/Ticket.tsx';
import { returnToPreviousScreen } from '../../ui/RouteBackButton.tsx';
import { PhotoShade } from '../../events/PhotoShade.tsx';
import { avatar, dot } from '../../../theme/tokens.ts'; import { brand, corner, voice } from '../../../theme/brand.ts';
import { COLUMN, DetailRow, EDGE, Facts, FootButton, PhotoPage, PillButton, Section, Tabs, TicketCard, Words, type Fact } from '../PhotoPage.tsx';
import { Mosaic, mosaicTile } from '../Mosaic.tsx'; import { PhotoWords } from '../PhotoWords.tsx'; import { placeLine } from '../placeWords.ts';
import { getPlaceTimeline } from '../../../services/places.ts';
import { usePrivateSurfaceKey } from '../../../hooks/usePrivateSurfaceKey.ts';
import { useIntelPrompts } from '../../../hooks/useIntelPrompts.ts';
import { DecisionExposureChips, buildLiveClaims } from '../../intel/DecisionExposureChips.tsx'; import { PlaceLivePanel } from '../../../features/live/PlaceLivePanel.tsx'; import { listedHoursText } from '../../../features/discovery/listedHours.ts';
import type {
  PlaceLivingResponse,
  LivingBucketPost,
  LivingTimelinePost,
  LivingBestOfItem,
  LivingDedupGroup,
  TimelineSlice,
} from '../../../types/placeLiving.ts';
import type { CanonicalPlace } from '../../../types/canonicalPlace.ts'; import { spokenValue } from '../../../lib/spokenValue.ts'; import { primaryIdentityText, withoutHandleAsName } from '../../../lib/displayIdentity.ts';
import { webState } from '../../../lib/spokenOnWeb.ts';

// ── Constants ─────────────────────────────────────────────────────────────────

const PREFERRED_MAPS_APP_KEY = 'preferredMapsApp';
type MapsApp = 'apple_maps' | 'google_maps' | 'waze';

const BUCKET_LABELS: Record<string, string> = {
  night:          'Night',
  drone:          'Drone',
  underwater:     'Underwater',
  adventure:      'Adventure',
  hidden_angles:  'Hidden Angles',
  tips:           'Tips',
};

// ── The pictures of the place ─────────────────────────────────────────────────

interface HeroItem {
  key: string;
  type: 'image' | 'video';
  url: string;
}

function heroItems(living: PlaceLivingResponse): HeroItem[] {
  const items: HeroItem[] = [];
  if (living.hero.videoUrl) {
    items.push({ key: 'video', type: 'video', url: living.hero.videoUrl });
  }
  const photoUrls = (living.bestOf?.photos ?? []).slice(0, 5).map((p) => p.mediaUrl).filter(Boolean) as string[];
  if (photoUrls.length === 0 && living.hero.imageUrl) {
    photoUrls.push(living.hero.imageUrl);
  }
  photoUrls.forEach((url, i) => {
    items.push({ key: `photo-${i}`, type: 'image', url });
  });
  return items;
}

/** They turn sideways under the name. The dots say how many there are. */
function HeroPictures({ items, poster, width, height }: { items: HeroItem[]; poster: string | null; width: number; height: number }) {
  const [activeIndex, setActiveIndex] = useState(0);
  // The name may push the photograph taller than planned, so each picture fills whatever the box became.
  const [tall, setTall] = useState(height);
  const size = { width, height: Math.max(tall, height) };
  return (
    <View style={StyleSheet.absoluteFill} onLayout={(event) => setTall(event.nativeEvent.layout.height)}>
      <FlatList
        data={items}
        extraData={size.width + size.height}
        keyExtractor={(item) => item.key}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        onMomentumScrollEnd={(e) => setActiveIndex(Math.round(e.nativeEvent.contentOffset.x / width))}
        renderItem={({ item }) => (
          <MemoryCover uri={item.url} mediaType={item.type === 'video' ? 'video' : null} posterUri={item.type === 'video' ? poster : null} style={size}>
            <CachedImage source={{ uri: item.url }} thumbnailWidth={Math.min(1400, width * 2)} style={size} resizeMode="cover" />
          </MemoryCover>
        )}
      />
      {items.length > 1 && (
        <View style={hero.dotsRow} pointerEvents="none">
          {items.map((item, i) => <View key={item.key} style={[hero.dot, i === activeIndex && hero.dotActive]} />)}
        </View>
      )}
    </View>
  );
}

const hero = StyleSheet.create({
  dotsRow: { position: 'absolute', zIndex: 1, bottom: 14, left: 0, right: 0, flexDirection: 'row', justifyContent: 'center', gap: 6 },
  dot: { width: dot.s6, height: dot.s6, borderRadius: dot.s6 / 2, backgroundColor: 'rgba(255,255,255,0.5)' },
  dotActive: { backgroundColor: brand.paper, width: 16 },
});

// ── What decides ──────────────────────────────────────────────────────────────

/** Map a place category to an Intelligence Gathering venue prompt set, if any. */
function categoryToVenue(category?: string | null): 'nightlife' | 'restaurant' | 'event' | 'transit' | 'hotel' | undefined {
  const c = (category ?? '').toLowerCase();
  if (/(night ?club|club|bar|pub|lounge|nightlife)/.test(c)) return 'nightlife';
  if (/(restaurant|cafe|coffee|food|eatery|dining|bistro)/.test(c)) return 'restaurant';
  if (/(event|festival|concert|venue|theatre|theater|stadium|arena)/.test(c)) return 'event';
  if (/(transit|station|airport|bus|train|metro|ferry|terminal)/.test(c)) return 'transit';
  if (/(hotel|hostel|lodging|resort|inn|motel)/.test(c)) return 'hotel';
  return undefined;
}

const priceTier = (level: number | null) => level != null ? '$'.repeat(Math.min(Math.max(level, 1), 4)) : null;

/** Open or closed, the price and the votes in large print, and under them what is only good to know. */
function PlaceInfoStrip({ living, isOpenNow, placeName, category }: {
  living: PlaceLivingResponse; /** Null where nobody has confirmed the place. */ isOpenNow: boolean | null; placeName?: string; category?: string | null;
}) {
  const { captureEnabled, liveLabelEnabled, safeReturnActive, conflictReask } = useIntelPrompts();
  // The rich decision-exposure lines own the crowd display when live labels are
  // on and there is a live crowd claim — so we hide the plain crowd line then to
  // avoid showing crowd twice.
  const richLiveClaims = liveLabelEnabled ? buildLiveClaims(living) : [];
  const richHasCrowd = richLiveClaims.some((c) => c.claimType === 'crowd.level');
  const venue = categoryToVenue(category);
  // §10 contradiction-resolution opportunity: when a served claim is in MATERIAL
  // conflict and a prompt may be shown here (flag on, no Safe Return, not
  // paused), offer a re-ask of that same claim family. null ⇒ nothing offered.
  const reask = conflictReask(richLiveClaims, venue ?? 'general');
  const openConflictReask = () => {
    if (!reask) return;
    router.push({
      pathname: '/intel/quick-signal' as any,
      params: {
        subjectId: living.placeId,
        subjectName: placeName ?? '',
        context: reask.context,
        reason: reask.reason,
      },
    });
  };

  const facts: Fact[] = [];
  // A flag stored with the place, with no hour to it: "right now" belongs to a live check only (lead ruling D-67).
  if (isOpenNow != null) facts.push({ value: isOpenNow ? 'Open' : 'Closed', label: 'as listed' });
  if (living.rating?.voteCount && living.rating.voteCount > 0) {
    const { score, voteCount } = living.rating, votes = voteCount === 1 ? 'vote' : 'votes';
    facts.push(score != null ? { value: score.toFixed(1), label: `${voteCount.toLocaleString()} ${votes}`, spoken: `Rated ${score.toFixed(1)}, ${voteCount} ${votes}` } : { value: voteCount.toLocaleString(), label: votes });
  }
  const price = priceTier(living.officialInfo.priceLevel);
  if (price) facts.push({ value: price, label: 'price level', spoken: `Price level ${price.length} of 4` });

  const notes: { icon: LucideIcon; text: string }[] = [];
  if (living.bestTime) notes.push({ icon: Clock, text: `Best: ${living.bestTime}` });
  // Suppressed when the rich live-intel lines show the crowd below.
  if (living.crowdLevel && !(liveLabelEnabled && richHasCrowd)) notes.push({ icon: Users, text: `${capitalize(living.crowdLevel)} crowd` });
  if (living.weather?.briefSummary) notes.push({ icon: Cloud, text: living.weather.briefSummary });

  const showShare = captureEnabled && !safeReturnActive;
  if (facts.length === 0 && notes.length === 0 && richLiveClaims.length === 0 && !showShare) return null;

  return (
    <>
      <Facts facts={facts} />
      {notes.length > 0 ? <View style={st.notes}>{notes.map(({ icon, text }) => <Note key={text} icon={icon} text={text} />)}</View> : null}

      {/* Live intelligence decision-exposure lines (intel_live_label_crowd). */}
      <DecisionExposureChips
        living={living}
        enabled={liveLabelEnabled}
        onResolveConflict={reask ? openConflictReask : undefined}
      />

      {/* §10: "Reports differ" re-ask — the contradiction-resolution opportunity,
          shown only when a prompt may be shown at all (useIntelPrompts). */}
      {reask || showShare ? (
        <View style={st.asks}>
          {reask ? (
            <PillButton testID="intel-conflict-reask-entry" icon={AlertTriangle} tone="ink" label="Reports differ. What’s it like now?" note="5 seconds, private"
              accessibilityLabel="Reports differ here. Share what it's like now" hint="5 seconds, private" onPress={openConflictReask} />
          ) : null}
          {/* Share a Quick Signal (intel_capture_quick_signal). */}
          {showShare ? (
            <PillButton testID="intel-share-signal" icon={Radio} label="Share a signal" note="5 seconds, private"
              accessibilityLabel="Share a live signal about this place" hint="5 seconds, private"
              onPress={() =>
                router.push({
                  pathname: '/intel/quick-signal' as any,
                  params: {
                    subjectId: living.placeId,
                    subjectName: placeName ?? '',
                    ...(venue ? { venue } : {}),
                  },
                })
              } />
          ) : null}
        </View>
      ) : null}
    </>
  );
}

function Note({ icon: Icon, text }: { icon: LucideIcon; text: string }) {
  return <View style={st.note}><Icon size={18} strokeWidth={2.2} color={brand.ink} /><Text style={st.noteText}>{text}</Text></View>;
}

// ── Directions ────────────────────────────────────────────────────────────────

function PlaceDirections({ directionsUrl }: { directionsUrl: NonNullable<PlaceLivingResponse['directionsUrl']> }) {
  const [mapsSheet, setMapsSheet] = useState(false);
  const [prefLoaded, setPrefLoaded] = useState(false);
  const [pref, setPref] = useState<MapsApp | null>(null);

  useEffect(() => {
    AsyncStorage.getItem(PREFERRED_MAPS_APP_KEY)
      .then((v) => {
        if (v === 'apple_maps' || v === 'google_maps' || v === 'waze') {
          setPref(v);
        }
      })
      .catch(() => {})
      .finally(() => setPrefLoaded(true));
  }, []);

  const openWithApp = useCallback((app: MapsApp) => {
    AsyncStorage.setItem(PREFERRED_MAPS_APP_KEY, app).catch(() => {});
    setPref(app);
    setMapsSheet(false);
    const url =
      app === 'apple_maps'  ? directionsUrl.appleMaps :
      app === 'google_maps' ? directionsUrl.googleMaps :
                              directionsUrl.waze;
    Linking.openURL(url).catch(() => {});
  }, [directionsUrl]);

  const handlePress = useCallback(() => {
    if (!prefLoaded || !pref) {
      setMapsSheet(true);
      return;
    }
    openWithApp(pref);
  }, [prefLoaded, pref, openWithApp]);

  return (
    <>
      <FootButton label="Get Directions" icon={Navigation} onPress={handlePress} />
      <PortavaSheet visible={mapsSheet} onClose={() => setMapsSheet(false)} accessibilityLabel="Open in Maps">
        <Text accessibilityRole="header" style={st.sheetTitle}>Open in Maps</Text>
        <View style={st.apps}>
          {Platform.OS === 'ios' && <DetailRow role="link" icon={MapPin} title="Apple Maps" onPress={() => openWithApp('apple_maps')} right={<Onward />} />}
          <DetailRow role="link" icon={MapIcon} title="Google Maps" onPress={() => openWithApp('google_maps')} right={<Onward />} />
          <DetailRow role="link" icon={Route} title="Waze" onPress={() => openWithApp('waze')} right={<Onward />} />
        </View>
      </PortavaSheet>
    </>
  );
}

const Onward = () => <ChevronRight size={20} strokeWidth={2.2} color={brand.secondary} style={{ marginTop: 2 }} />;

// ── The details ───────────────────────────────────────────────────────────────

/** What the place says about itself. The address is there at once, the rest opens under it. */
function PlaceOfficialInfoCard({ info }: { info: PlaceLivingResponse['officialInfo'] }) {
  const [expanded, setExpanded] = useState(false);

  const hasContent =
    info.address || info.phone || info.website || info.hours != null || info.priceLevel != null;
  if (!hasContent) return null;

  const price = priceTier(info.priceLevel), website = openablePlaceWebsite(info.website), Turn = expanded ? ChevronUp : ChevronDown;
  return (
    <Section>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }} {...webState({ expanded })} style={({ pressed }) => [st.official, pressed && st.pressed]} onPress={() => setExpanded((e) => !e)}>
        <Text style={st.officialTitle}>Official Info</Text>
        <Turn size={24} strokeWidth={2.3} color={brand.ink} />
      </Pressable>
      {info.address ? <DetailRow icon={MapPin} title={info.address} /> : null}
      {expanded && (
        <>
          {typeof info.hours === 'string' && info.hours ? (
            <DetailRow icon={Clock}><Text style={st.detail} testID="living-official-listed-hours">{listedHoursText(String(info.hours))}</Text></DetailRow>
          ) : null}
          {info.phone ? <DetailRow role="link" icon={Phone} title={info.phone} onPress={() => Linking.openURL(`tel:${info.phone}`).catch(() => {})} right={<Onward />} /> : null}
          {website ? <DetailRow role="link" icon={Globe} title="Website" onPress={() => Linking.openURL(website).catch(() => {})} right={<Onward />} /> : null}
          {price ? <Text style={st.small}>Price level {price}</Text> : null}
        </>
      )}
    </Section>
  );
}

// ── What it is like ───────────────────────────────────────────────────────────

function PlaceAiSummaryCard({ summary }: { summary: string }) {
  const [expanded, setExpanded] = useState(false), Turn = expanded ? ChevronUp : ChevronDown;
  return (
    <Section title="What it is like">
      <View style={st.summary}>
        <Words lines={expanded ? undefined : 4}>{summary}</Words>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded }} {...webState({ expanded })} onPress={() => setExpanded((e) => !e)} style={({ pressed }) => [st.more, pressed && st.pressed]}>
          <Text style={st.moreText}>{expanded ? 'Show less' : 'Read more'}</Text>
          <Turn size={18} strokeWidth={2.4} color={brand.ink} />
        </Pressable>
        <View style={st.source}>
          <Sparkles size={15} strokeWidth={2.2} color={brand.secondary} />
          <Text style={st.small}>AI-generated summary, based on Rumazi community and official data</Text>
        </View>
      </View>
    </Section>
  );
}

// ── The wall of moments ───────────────────────────────────────────────────────

type GridPost = LivingBucketPost | LivingTimelinePost;

function PostThumb({ post, large, width, height }: { post: GridPost; large: boolean; width: number; height: number }) {
  const [imgFailed, setImgFailed] = useState(false);
  const url = post.thumbnailUrl ?? post.mediaUrl ?? null, size = { width, height };

  return (
    <Pressable
      style={({ pressed }) => [size, mosaicTile, st.ink, pressed && st.pressed]}
      accessibilityRole="button" accessibilityLabel="Open place post" accessibilityValue={spokenValue(post.caption)}
      onPress={() => router.push(`/post/${encodeURIComponent(post.id)}`)}
    >
      <MemoryCover uri={post.mediaUrl} mediaType={'mediaType' in post ? post.mediaType : null} posterUri={post.thumbnailUrl} style={size}>{url && !imgFailed ? (
        <CachedImage
          source={{ uri: url }}
          style={size}
          resizeMode="cover"
          onError={() => setImgFailed(true)}
        />
      ) : (
        <View style={st.noPicture}><Camera size={large ? 30 : 22} strokeWidth={2.1} color={brand.onInk} /></View>
      )}</MemoryCover>
      {post.caption ? (
        <View style={[StyleSheet.absoluteFill, st.captionBox]} pointerEvents="none">
          <PhotoShade shade="foot" />
          <View style={large ? st.wordsLarge : st.words}><Text style={[st.caption, large && st.captionLarge]} numberOfLines={large ? 3 : 2}>{post.caption}</Text></View>
        </View>
      ) : null}
    </Pressable>
  );
}

function DedupGroupCard({ group }: { group: LivingDedupGroup }) {
  const [expanded, setExpanded] = useState(false), Turn = expanded ? ChevronUp : ChevronDown;

  return (
    <View>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }} {...webState({ expanded })} onPress={() => setExpanded((e) => !e)} style={({ pressed }) => [st.alike, pressed && st.pressed]}>
        <Users size={20} strokeWidth={2.2} color={brand.ink} />
        <Text style={st.alikeText}>
          Similar community photos
        </Text>
        <Turn size={20} strokeWidth={2.3} color={brand.ink} />
      </Pressable>
      {expanded && (
        <ScrollView keyboardShouldPersistTaps="handled"
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={st.alikeStrip}
        >
          {(group.samples ?? []).slice(0, 3).map((sample) => (
            <ContentMedia key={sample.mediaId} uri={sample.mediaUrl} thumbnailUri={sample.thumbnailUrl}
              mediaType={sample.mediaType} photos={(group.samples ?? []).map(item => item.mediaUrl)}
              style={st.alikePhoto} alt="Similar community photo" />
          ))}
        </ScrollView>
      )}
    </View>
  );
}

function PlacePostGrid({ posts, dedupGroups = [] }: { posts: GridPost[]; dedupGroups?: LivingDedupGroup[] }) {
  if (posts.length === 0 && dedupGroups.length === 0) return null;
  return (
    <View style={st.wall}>
      <Mosaic open items={posts} keyOf={(post) => post.id}>
        {(post, { large, width, height }) => <PostThumb post={post} large={large} width={width} height={height} />}
      </Mosaic>
      {dedupGroups.map((group) => (
        <DedupGroupCard key={group.groupId} group={group} />
      ))}
    </View>
  );
}

/** Nobody has been first yet: an invitation, not an apology. */
function BeFirst({ title, body, cta, onPress }: { title: string; body: string; cta: string; onPress: () => void }) {
  return (
    <View style={st.first}>
      <View style={st.firstMark}>
        <View style={StyleSheet.absoluteFill}><TicketShape width={72} height={50} tilted /></View>
        <View><Camera size={27} strokeWidth={2.2} color={brand.ink} /></View>
      </View>
      <Text accessibilityRole="header" style={st.firstTitle}>{title}</Text>
      <Text style={st.firstBody}>{body}</Text>
      <PillButton label={cta} tone="paper" onPress={onPress} />
    </View>
  );
}

function Unavailable({ words, retry, onRetry }: { words: string; retry: string; onRetry: () => void }) {
  return <View style={st.wall}><Words quiet>{words}</Words><PillButton label="Try again" accessibilityLabel={retry} onPress={onRetry} /></View>;
}

// ── Week-timeline module-level cache ─────────────────────────────────────────

// Community previews require a current server policy read on each visit. The
// server caches candidate IDs, then batch-revalidates their source; the client
// must not replay five-minute image/caption grants across visits or accounts.

// ── PlaceBucketTabs ───────────────────────────────────────────────────────────

type ContentTab =
  | { type: 'featured' }
  | { type: 'latest' }
  | { type: 'top_week' }
  | { type: 'bucket'; bucket: string };

const bucketLabel = (bucket: string) => BUCKET_LABELS[bucket] ?? capitalize(bucket.replace(/_/g, ' '));
const keyOfTab = (tab: ContentTab) => tab.type === 'bucket' ? `bucket-${tab.bucket}` : tab.type;

interface PlaceBucketTabsProps {
  living: PlaceLivingResponse;
  placeName: string;
  placeId: string;
}

function PlaceBucketTabs({ living, placeName, placeId }: PlaceBucketTabsProps) {
  const [activeTab, setActiveTab] = useState<ContentTab>({ type: 'featured' });
  const [weekPosts, setWeekPosts] = useState<LivingTimelinePost[] | null>(null);
  const [weekLoading, setWeekLoading] = useState(false);
  const [weekError, setWeekError] = useState(false);
  const [weekRetry, setWeekRetry] = useState(0);

  useEffect(() => {
    if (activeTab.type !== 'top_week') return;
    const controller = new AbortController();
    setWeekPosts(null); setWeekLoading(true); setWeekError(false);
    getPlaceTimeline(placeId, 'week', { signal: controller.signal, isCurrent: () => !controller.signal.aborted })
      .then((result) => {
        if (controller.signal.aborted) return;
        if (!result) { setWeekError(true); return; }
        setWeekPosts(result.posts);
      })
      .catch(() => { if (!controller.signal.aborted) setWeekError(true); })
      .finally(() => { if (!controller.signal.aborted) setWeekLoading(false); });
    return () => controller.abort();
  }, [activeTab.type, placeId, weekRetry]);

  const tabs: ContentTab[] = [
    { type: 'featured' },
    { type: 'latest' },
    { type: 'top_week' },
    ...living.buckets.map((b): ContentTab => ({ type: 'bucket', bucket: b.bucket })),
  ];

  const getTabLabel = (tab: ContentTab): string => {
    if (tab.type === 'featured') return 'Featured';
    if (tab.type === 'latest')   return 'Latest';
    if (tab.type === 'top_week') return 'Top This Week';
    return bucketLabel(tab.bucket);
  };

  // Resolve posts for the active tab
  const getActivePosts = (): GridPost[] => {
    if (activeTab.type === 'featured') {
      const photos = (living.bestOf?.photos ?? []).slice(0, 20);
      const videos = (living.bestOf?.videos ?? []).slice(0, 10);
      return [...videos, ...photos].filter((item) => item.postId || item.id).map((item) => ({
        id: String(item.postId ?? item.id),
        mediaUrl: item.mediaUrl,
        thumbnailUrl: item.thumbnailUrl ?? null, mediaType: item.mediaType ?? null,
        caption: item.caption ?? null,
        authorId: null,
        createdAt: null,
      }));
    }
    if (activeTab.type === 'latest') {
      return living.timeline.posts;
    }
    if (activeTab.type === 'top_week') {
      const posts = weekPosts ?? [];
      return [...posts].sort(
        (a, b) => (b.like_count ?? 0) - (a.like_count ?? 0),
      );
    }
    if (activeTab.type === 'bucket') {
      const bucket = living.buckets.find((b) => b.bucket === activeTab.bucket);
      return bucket?.posts ?? [];
    }
    return [];
  };

  const activeBucket =
    activeTab.type === 'bucket'
      ? living.buckets.find((b) => b.bucket === activeTab.bucket) ?? null
      : null;

  const activePosts = getActivePosts();
  const showWeekLoader = activeTab.type === 'top_week' && weekLoading;

  return (
    <>
      <Tabs tabs={tabs.map((tab) => ({ key: keyOfTab(tab), label: getTabLabel(tab) }))} value={keyOfTab(activeTab)}
        onChange={(key) => { const tab = tabs.find((t) => keyOfTab(t) === key); if (tab) setActiveTab(tab); }} />

      {showWeekLoader ? (
        <Loading />
      ) : activeTab.type === 'top_week' && weekError ? (
        <Unavailable words="This week's posts are temporarily unavailable." retry="Retry week posts" onRetry={() => setWeekRetry(value => value + 1)} />
      ) : (
        <>
          {living.dedupStatus === 'unavailable' ? <View style={st.wall}><Text style={st.small}>Similar photos are temporarily unavailable. Reopen this place to retry.</Text></View> : null}
          <PlacePostGrid posts={activePosts} dedupGroups={living.dedupGroups} />

          {/* Be-first card for thin buckets */}
          {activeBucket?.isThin && (
            <View style={st.wall}>
              <BeFirst title="Be the first" body={`No one has shared ${bucketLabel(activeBucket.bucket).toLowerCase()} shots of ${placeName} yet.`} cta={`Share your ${bucketLabel(activeBucket.bucket)}`}
                onPress={() =>
                  router.push({
                    pathname: '/create',
                    params: {
                      placeId: living.placeId,
                      placeName,
                      bucket: activeBucket.bucket,
                    },
                  } as any)
                } />
            </View>
          )}

          {activePosts.length === 0 && !activeBucket?.isThin && living.communityStatus !== 'unavailable' && (
            <View style={st.wall}><Words quiet>No posts yet.</Words></View>
          )}
        </>
      )}
    </>
  );
}

/** The wall as it will be, while its pictures are being asked for. */
function Loading() {
  return (
    <View style={st.wall} accessible accessibilityRole="progressbar" accessibilityLabel="Loading" accessibilityState={{ busy: true }}>
      <Mosaic items={['a', 'b', 'c']} keyOf={(key) => key}>{() => <View style={st.bone}><ActivityIndicator size="small" color={brand.secondary} /></View>}</Mosaic>
    </View>
  );
}

// ── Timeline ──────────────────────────────────────────────────────────────────

const TIMELINE_SLICES: { slice: TimelineSlice; label: string }[] = [
  { slice: 'today',       label: 'Today' },
  { slice: 'week',        label: 'This Week' },
  { slice: 'month',       label: 'This Month' },
  { slice: 'year',        label: 'Last Year' },
  { slice: 'dry_season',  label: 'Dry Season' },
  { slice: 'rainy_season', label: 'Rainy Season' },
];

interface PlaceTimelinePickerProps {
  placeId: string;
  initial: PlaceLivingResponse['timeline'];
  /** The posts of travelers could not be read, so none here does not say that nobody shared one. */
  unread: boolean;
}

function PlaceTimelinePicker({ placeId, initial, unread }: PlaceTimelinePickerProps) {
  const [activeSlice, setActiveSlice] = useState<TimelineSlice>('today');
  const [posts, setPosts] = useState<LivingTimelinePost[]>(initial.posts);
  const [crowdLevel, setCrowdLevel] = useState<string | null>(initial.crowdLevel);
  const [weatherBrief, setWeatherBrief] = useState<string | null>(initial.weatherBrief);
  const [loading, setLoading] = useState(false);

  const [readError, setReadError] = useState(false);
  const request = useRef<{ version: number; controller: AbortController | null }>({ version: 0, controller: null });
  useEffect(() => () => { request.current.version++; request.current.controller?.abort(); }, []);
  useEffect(() => {
    if (activeSlice === 'today') { setPosts(initial.posts); setCrowdLevel(initial.crowdLevel); setWeatherBrief(initial.weatherBrief); }
  }, [initial, activeSlice]);
  const selectSlice = useCallback(async (slice: TimelineSlice, retry = false) => {
    if (slice === activeSlice && !retry) return;
    request.current.controller?.abort();
    const controller = new AbortController(); const version = ++request.current.version;
    request.current.controller = controller;
    const isCurrent = () => !controller.signal.aborted && request.current.version === version;
    setActiveSlice(slice); setReadError(false); setPosts([]); setCrowdLevel(null); setWeatherBrief(null);
    if (slice === 'today') {
      setLoading(false); setPosts(initial.posts); setCrowdLevel(initial.crowdLevel); setWeatherBrief(initial.weatherBrief); return;
    }
    setLoading(true);
    try {
      const result = await getPlaceTimeline(placeId, slice, { signal: controller.signal, isCurrent });
      if (!isCurrent()) return;
      if (!result) { setReadError(true); return; }
      setPosts(result.posts); setCrowdLevel(result.crowdLevel); setWeatherBrief(result.weatherBrief);
    } catch { if (isCurrent()) setReadError(true); }
    finally { if (isCurrent()) setLoading(false); }
  }, [activeSlice, placeId, initial]);

  return (
    <Section title="Through the year" flush>
      <Tabs tabs={TIMELINE_SLICES.map(({ slice, label }) => ({ key: slice, label }))} value={activeSlice} onChange={(slice) => void selectSlice(slice)} />

      {/* Only on Today: what is true now is not true of last month. */}
      {activeSlice === 'today' && (crowdLevel || weatherBrief) ? (
        <View style={[st.notes, st.notesOver]}>
          {crowdLevel ? <Note icon={Users} text={`${capitalize(crowdLevel)} crowd now`} /> : null}
          {weatherBrief ? <Note icon={Cloud} text={weatherBrief} /> : null}
        </View>
      ) : null}

      {loading ? <Loading /> : readError ? (
        <Unavailable words="Posts for this period are temporarily unavailable." retry="Retry timeline posts" onRetry={() => void selectSlice(activeSlice, true)} />
      ) : posts.length > 0 ? (
        <PlacePostGrid posts={posts} />
      ) : <View style={st.wall}><Words quiet>{activeSlice !== 'today' ? 'No moments from this time.' : unread ? 'What was shared today could not be read.' : 'Nothing shared today yet.'}</Words></View>}
    </Section>
  );
}

// ── The shelves ───────────────────────────────────────────────────────────────

function PlaceBestOfShelf({ title, items }: { title: string; items: LivingBestOfItem[] }) {
  const [laid, setLaid] = useState(false);

  if (items.length === 0) return null;

  return (
    <View onLayout={() => setLaid(true)}>
      <Section title={title} flush>
        {laid && (
          <FlatList
            data={items}
            keyExtractor={(item, i) => String(item.postId ?? item.id ?? i)}
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={st.shelf}
            renderItem={({ item }) => {
              const url = item.thumbnailUrl ?? item.mediaUrl ?? null;
              return (
                <Pressable
                  style={({ pressed }) => [st.shelfCard, pressed && st.pressed]}
                  accessibilityRole="button"
                  accessibilityLabel="Open featured place post" accessibilityValue={spokenValue(item.title)}
                  disabled={!item.postId && !item.id}
                  onPress={() => router.push(`/post/${encodeURIComponent(String(item.postId ?? item.id))}` as never)}
                >
                  <MemoryCover uri={item.mediaUrl} mediaType={item.mediaType} posterUri={item.thumbnailUrl} style={SHELF}>{url ? (
                    <CachedImage source={{ uri: url }} thumbnailWidth={500} style={SHELF} resizeMode="cover" />
                  ) : (
                    <View style={st.noPicture}><Camera size={26} strokeWidth={2.1} color={brand.onInk} /></View>
                  )}</MemoryCover>
                  {item.title ? (
                    <View style={[StyleSheet.absoluteFill, st.captionBox]} pointerEvents="none"><PhotoShade shade="foot" /><View style={st.wordsLarge}><Text style={[st.caption, st.captionLarge]} numberOfLines={2}>{item.title}</Text></View></View>
                  ) : null}
                </Pressable>
              );
            }}
          />
        )}
      </Section>
    </View>
  );
}

const SHELF = { width: 168, height: 212 } as const;

function PlaceTopContributorChip({ contributor }: { contributor: NonNullable<PlaceLivingResponse['topContributor']> }) {
  const name = primaryIdentityText(withoutHandleAsName(contributor)), portrait = avatarImageUri(contributor.avatarUrl);

  return (
    <Section>
      <View style={st.person}>
        {portrait ? (
          <CachedImage source={{ uri: portrait }} style={st.portrait} resizeMode="cover" />
        ) : (
          <View style={[st.portrait, st.noPortrait]}><Text style={st.letter}>{name.replace(/^@/, '').charAt(0).toUpperCase()}</Text></View>
        )}
        <Text style={st.personText}>Top contributor · {name}</Text>
      </View>
    </Section>
  );
}

// ── LivingDestinationPage ─────────────────────────────────────────────────────

export interface LivingDestinationPageProps {
  place: CanonicalPlace;
  living: PlaceLivingResponse;
  placeDaysEnabled?: boolean;
  /** Opens the sheet to report what is wrong with this place. */
  onReport?: () => void;
}

export function LivingDestinationPage(props: LivingDestinationPageProps) {
  const scope = usePrivateSurfaceKey();
  return <LivingDestinationForViewer key={`${scope}:${props.place.id}`} {...props} />;
}

function LivingDestinationForViewer({ place, living, placeDaysEnabled = false, onReport }: LivingDestinationPageProps) {
  const { sparseMode } = living, pictures = heroItems(living), line = placeLine(place);
  const isOpenNow = place.status === 'unverified' ? null : living.officialInfo.isOpenNow;
  return (
    <PhotoPage
      name={place.name}
      pictures={pictures.length > 0 ? (width, height) => <HeroPictures items={pictures} poster={living.hero.imageUrl} width={width} height={height} /> : undefined}
      city={place.city} mark={MapPin}
      above={<PlaceStatusBadge status={place.status} onPhoto />}
      below={<PhotoWords line={line} city={pictures.length === 0 ? place.city : null} />}
      onBack={() => returnToPreviousScreen('/(tabs)/discovery')}
      foot={living.directionsUrl ? <PlaceDirections directionsUrl={living.directionsUrl} /> : undefined}
    >
      <PlaceInfoStrip living={living} isOpenNow={isOpenNow} placeName={place.name} category={place.category} />

      {living.aiSummary ? <PlaceAiSummaryCard summary={living.aiSummary} /> : null}

      <PlaceLivePanel placeId={place.id} neighborhood={place.neighborhood} />{/* TM-live WP-11: decision, live state, typical, pulse, session */}

      {placeDaysEnabled ? (
        <Section>
          <TicketCard testID="place-day-entry" icon={CalendarDays} title="Today at this place" note="See community posts from this local day."
            onPress={() => router.push({ pathname: '/place/[id]/day', params: { id: living.placeId } } as any)} />
        </Section>
      ) : null}

      {/* ── Sparse mode: Be-first CTA ── */}
      {sparseMode ? (
        <Section>
          <BeFirst title={`Be the first to share ${place.name}`} body="Help future travelers by sharing photos, tips, or a quick review." cta="Share a moment here"
            onPress={() =>
              router.push({
                pathname: '/create',
                params: { placeId: living.placeId, placeName: place.name },
              } as any)
            } />
        </Section>
      ) : (
        <>
          <Section title="Traveler moments" flush>
            {living.communityStatus === 'unavailable' ? <View style={st.wall}><Words quiet>Community posts are temporarily unavailable. Reopen this place to retry.</Words></View> : null}
            <PlaceBucketTabs living={living} placeName={place.name} placeId={living.placeId} />
          </Section>

          <PlaceTimelinePicker
            placeId={living.placeId}
            initial={living.timeline}
            unread={living.communityStatus === 'unavailable'}
          />

          {/* ── Best-of shelves ── */}
          {living.bestOf ? (
            <>
              <PlaceBestOfShelf title="Top Videos" items={living.bestOf.videos.slice(0, 15)} />
              <PlaceBestOfShelf title="Top Photos" items={living.bestOf.photos.slice(0, 15)} />
              <PlaceBestOfShelf title="Viewpoints" items={living.bestOf.viewpoints} />
              <PlaceBestOfShelf title="Nearby Food" items={living.bestOf.foodNearby} />
            </>
          ) : null}
        </>
      )}

      <PlaceOfficialInfoCard info={living.officialInfo} />

      {living.topContributor ? (
        <PlaceTopContributorChip contributor={living.topContributor} />
      ) : null}

      {onReport ? <Section><PillButton icon={Flag} label="Report a problem with this place" testID="living-report-btn" onPress={onReport} /></Section> : null}
    </PhotoPage>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const inColumn = { width: '100%', maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: EDGE } as const;

const st = StyleSheet.create({
  pressed: { opacity: 0.88, transform: [{ scale: 0.985 }] },
  ink: { backgroundColor: brand.ink },
  notes: { ...inColumn, flexDirection: 'row', flexWrap: 'wrap', columnGap: 18, rowGap: 6, marginTop: 14 },
  notesOver: { marginBottom: 14 },
  note: { flexDirection: 'row', alignItems: 'center', gap: 7, maxWidth: '100%' },
  noteText: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.ink, flexShrink: 1 },
  asks: { ...inColumn, gap: 8, marginTop: 16 },
  sheetTitle: { ...voice.section, color: brand.ink, marginBottom: 6 },
  apps: { paddingBottom: 12 },
  official: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 48 },
  officialTitle: { ...voice.section, color: brand.ink },
  detail: { fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  small: { fontSize: 14, lineHeight: 19, letterSpacing: -0.1, color: brand.secondary, flexShrink: 1 },
  summary: { gap: 8 },
  more: { flexDirection: 'row', alignItems: 'center', gap: 5, alignSelf: 'flex-start', minHeight: 44 },
  moreText: { ...voice.button, color: brand.ink },
  source: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  wall: { ...inColumn, gap: 12 },
  noPicture: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.ink },
  captionBox: { justifyContent: 'flex-end' },
  caption: { fontSize: 14, lineHeight: 18, fontWeight: '700', letterSpacing: -0.2, color: brand.paper },
  captionLarge: { fontSize: 17, lineHeight: 21, letterSpacing: -0.35 },
  words: { padding: 12 },
  wordsLarge: { padding: 16 },
  bone: { flex: 1, backgroundColor: brand.soft, alignItems: 'center', justifyContent: 'center' },
  alike: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52 },
  alikeText: { flex: 1, fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  alikeStrip: { flexDirection: 'row', gap: 6, paddingBottom: 6 },
  alikePhoto: { width: 104, height: 104, borderRadius: 18, overflow: 'hidden' },
  first: { backgroundColor: brand.ink, borderRadius: corner.card, padding: 24, gap: 10 },
  firstMark: { width: 72, height: 50, alignItems: 'center', justifyContent: 'center', marginBottom: 10 },
  firstTitle: { ...voice.section, color: brand.paper },
  firstBody: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.onInk, marginBottom: 8 },
  shelf: { flexGrow: 1, gap: 8, paddingHorizontal: EDGE },
  shelfCard: { ...SHELF, borderRadius: corner.tile, overflow: 'hidden', backgroundColor: brand.ink },
  person: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  portrait: { width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2 },
  noPortrait: { backgroundColor: brand.orange, alignItems: 'center', justifyContent: 'center' },
  letter: { fontSize: 21, lineHeight: 26, fontWeight: '900', color: brand.ink },
  personText: { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
});

// ── Utilities ─────────────────────────────────────────────────────────────────

function capitalize(s: string): string {
  if (!s) return s;
  return s.charAt(0).toUpperCase() + s.slice(1);
}
