/**
 * Destination page — /destination/[slug]
 *
 * Minimal REAL destination page (replaces the "coming soon" placeholder that
 * dead-ended the destination chip on every post card). Built entirely from
 * existing services — no new backend:
 *   - Hidden Gems for the city  (listGems)
 *   - Upcoming events           (listEvents)
 *   - Recent traveler posts     (getPulseData)
 *
 * It is the city wide open: its photograph, its name, what is on, the secrets
 * travelers handed over, where to stay, and what travelers saw there.
 *
 * Each section loads independently: one failing section never takes down the
 * screen (spec §51). Empty sections hide; if everything is empty the page
 * says so honestly and offers Discover.
 */
import { EventMenuScrollView } from '../../src/features/eventMenu/EventMenuScrollView.tsx';
import { VisibleRecommendation } from '../../src/components/discovery/VisibleRecommendation.tsx';
import React, { useEffect, useState, useCallback, useRef } from 'react';
import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { CachedImage } from '../../src/components/CachedImage';
import { router, useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { Compass, Gem, MapPin, RotateCw, WifiOff } from 'lucide-react-native';
import { listGems, type HiddenGem } from '../../src/services/hiddenGems';
import { listEvents, type EventListItem } from '../../src/services/events';
import { getPulseData, type PulsePost } from '../../src/services/pulse';
import { brand, corner, displayText, voice } from '../../src/theme/brand.ts';
import { useWordGrowth } from '../../src/theme/textRoom.ts';
import { eventDay } from '../../src/lib/eventDateTime';
import { PhotoShade } from '../../src/components/events/PhotoShade.tsx'; import { RowPhoto } from '../../src/components/events/EventRow.tsx';
import { Mosaic, mosaicTile } from '../../src/components/place/Mosaic.tsx'; import { EDGE, COLUMN, FootButton, PhotoPage, PillButton, Section, Words } from '../../src/components/place/PhotoPage.tsx';
import { ShimmerBox } from '../../src/components/ui/ShimmerBox.tsx'; import { TicketShape } from '../../src/components/ui/Ticket.tsx';
import { CityConfidenceBadge } from '../../src/components/compass/CityConfidenceBadge';
import { TripFsqPlacesSection } from '../../src/components/trip/TripFsqPlacesSection';
import { toFsqCityKey } from '../../src/utils/fsqCityKey';
import { parseDestinationParams, type DestinationTarget } from '../../src/components/search/searchRoute.ts'; import { spokenValue } from '../../src/lib/spokenValue.ts';

type SectionState<T> = { status: 'loading' | 'ready' | 'error'; items: T[] };


export default function Destination() {
  const scope = usePrivateSurfaceKey();
  const params = useLocalSearchParams<{ slug: string; country?: string; kind?: string; cc?: string }>();
  const target = parseDestinationParams(params);
  // Everything that names the guide is in the key: a different viewer, kind, slug,
  // country or code remounts the screen, so a late answer for the previous guide
  // can never land on this one (its request counters and state die with it).
  const key = JSON.stringify([scope, target.kind, target.slug, target.kind === 'country' ? target.countryCode : target.country]);
  return <DestinationForViewer key={key} target={target} />;
}

function DestinationForViewer({ target }: { target: DestinationTarget }) {
  const growth = useWordGrowth(), requests = useRef({ gems: 0, events: 0, posts: 0, refresh: 0 });
  const isCountry = target.kind === 'country';
  const slug = target.slug;
  const cityName = target.name; // the page's display name (a country's name on a country guide)
  const countryCode = target.kind === 'country' ? target.countryCode : null;
  // A country guide with no authoritative code cannot be scoped: it asks for
  // nothing (and says so) rather than fall back to the city path or the world.
  const unscoped = isCountry && !countryCode;
  const fsqCityKey = target.kind === 'city' ? toFsqCityKey(cityName, target.country) : null;

  const [gems, setGems] = useState<SectionState<HiddenGem>>({ status: 'loading', items: [] });
  const [events, setEvents] = useState<SectionState<EventListItem>>({ status: 'loading', items: [] });
  const [posts, setPosts] = useState<SectionState<PulsePost>>({ status: 'loading', items: [] });

  const loadGems = useCallback(async () => {
    const request = ++requests.current.gems;
    if (unscoped) { setGems({ status: 'ready', items: [] }); return; }
    setGems({ status: 'loading', items: [] });
    try {
      const items = await listGems(isCountry ? { countryCode: countryCode!, limit: 10 } : { city: cityName, limit: 10 });
      if (request !== requests.current.gems) return;
      setGems({ status: 'ready', items: items ?? [] });
    } catch {
      if (request !== requests.current.gems) return;
      setGems({ status: 'error', items: [] });
    }
  }, [cityName, isCountry, countryCode, unscoped]);

  const loadEvents = useCallback(async () => {
    const request = ++requests.current.events;
    if (unscoped) { setEvents({ status: 'ready', items: [] }); return; }
    setEvents({ status: 'loading', items: [] });
    try {
      const res = await listEvents(isCountry ? { countryCode: countryCode!, limit: 10 } : { city: cityName, limit: 10 });
      if (request !== requests.current.events) return;
      if (res.ok && res.data) setEvents({ status: 'ready', items: res.data.events ?? [] });
      else setEvents({ status: 'error', items: [] });
    } catch {
      if (request !== requests.current.events) return;
      setEvents({ status: 'error', items: [] });
    }
  }, [cityName, isCountry, countryCode, unscoped]);

  const loadPosts = useCallback(async () => {
    const request = ++requests.current.posts;
    if (unscoped) { setPosts({ status: 'ready', items: [] }); return; }
    setPosts({ status: 'loading', items: [] });
    try {
      const res = await getPulseData(isCountry
        ? { scope: 'destination', countryCode: countryCode!, limit: 12 }
        : { scope: 'destination', city: cityName, limit: 12 });
      if (request !== requests.current.posts) return;
      if (res.ok) setPosts({ status: 'ready', items: res.data.posts ?? [] });
      else setPosts({ status: 'error', items: [] });
    } catch {
      if (request !== requests.current.posts) return;
      setPosts({ status: 'error', items: [] });
    }
  }, [cityName, isCountry, countryCode, unscoped]);

  useEffect(() => { loadGems(); loadEvents(); loadPosts(); }, [loadGems, loadEvents, loadPosts]);

  const [refreshing, setRefreshing] = useState(false);
  const handleRefresh = useCallback(async () => {
    const request = ++requests.current.refresh;
    setRefreshing(true);
    await Promise.all([loadGems(), loadEvents(), loadPosts()]);
    if (request === requests.current.refresh) setRefreshing(false);
  }, [loadGems, loadEvents, loadPosts]);

  const anyLoading = gems.status === 'loading' || events.status === 'loading' || posts.status === 'loading';
  const allEmpty =
    !anyLoading &&
    gems.items.length === 0 && events.items.length === 0 && posts.items.length === 0 &&
    gems.status !== 'error' && events.status !== 'error' && posts.status !== 'error';

  // Said once where nothing at all could be read, not three times.
  const allFailed = gems.status === 'error' && events.status === 'error' && posts.status === 'error';

  // Called, not used as an element: a component made in here is a new one on every
  // update, and a touch at that moment is lost.
  const part = (title: string, section: SectionState<unknown>, onRetry: () => void, waiting: React.ReactNode, children: () => React.ReactNode, flush = false) =>
    allFailed || (section.status === 'ready' && section.items.length === 0) ? null : (
      <Section title={title} flush={flush && section.status === 'ready'}>
        {section.status === 'error' ? (
          <View style={s.failed}>
            <Words quiet>Couldn't load</Words>
            <PillButton icon={RotateCw} label="Try again" accessibilityLabel={`Try again, ${title}`} onPress={onRetry} />
          </View>
        ) : section.status === 'loading' ? (
          <View accessible accessibilityRole="progressbar" accessibilityLabel={`Loading ${title}`}>{waiting}</View>
        ) : children()}
      </Section>
    );
  const pictures = posts.items.filter((p) => p.mediaUrls?.[0] || p.media?.[0]).slice(0, 6);
  // What a traveler wrote without a picture is quoted under them.
  const quotes = posts.items.filter((p) => !p.mediaUrls?.[0] && !p.media?.[0] && p.content?.trim()).slice(0, 3);

  return (
    <PhotoPage
      name={cityName} city={isCountry ? null : cityName} scene="wing" share={0.62} most={3}
      below={<Text style={s.guide}>Traveler guide to {cityName}</Text>}
      onBack={() => returnToPreviousScreen('/(tabs)/discovery')}
      Scroller={EventMenuScrollView}
      scroll={{ testID: 'main-scroll', showsVerticalScrollIndicator: false, refreshControl: <RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor={brand.orange} /> }}
      foot={<FootButton icon={Compass} label="Explore more in Discover" onPress={() => router.push('/(tabs)/discovery' as any)} />}
    >
      {/* Local data depth honesty signal */}
      {!isCountry ? <CityConfidenceBadge city={slug ? cityName : null} /> : null}

      {/* ── What is on ── */}
      {part("What's on", events, loadEvents, <View style={s.waitRow}><ShimmerBox width={104} height={104} borderRadius={corner.ticket} /><View style={s.waitWords}><ShimmerBox width="86%" height={22} borderRadius={9} /><ShimmerBox width="56%" height={16} borderRadius={8} /></View></View>, () => (
        <View style={s.events}>
          {events.items.slice(0, 6).map((ev) => (
            <Pressable
              key={ev.id}
              style={({ pressed }) => [s.event, pressed && s.pressed]}
              onPress={() => router.push(`/event/${ev.id}` as any)}
              accessibilityRole="button"
              accessibilityLabel={`Event: ${ev.title}`} accessibilityValue={spokenValue([eventDay(ev.startsAt, ev.timezone), ev.locationName].filter(Boolean).join(', '))}
            >
              <View style={s.eventPhoto}><RowPhoto coverUrl={ev.coverUrl} category={ev.category} startsAt={ev.startsAt} timezone={ev.timezone} /></View>
              <View style={s.words}>
                <Text style={s.eventTitle} numberOfLines={3} maxFontSizeMultiplier={growth(ev.title, 21, 170)}>{ev.title}</Text>
                <Text style={s.eventMeta} numberOfLines={2}>
                  {[eventDay(ev.startsAt, ev.timezone), ev.locationName].filter(Boolean).join(' · ')}
                </Text>
              </View>
            </Pressable>
          ))}
        </View>
      ))}

      {/* ── Hidden Gems ── */}
      {part('Hidden Gems', gems, loadGems, <View style={s.waitRail}><ShimmerBox width={236} height={300} borderRadius={corner.card} /><ShimmerBox width={236} height={300} borderRadius={corner.card} /></View>, () => (
        <EventMenuScrollView horizontal showsHorizontalScrollIndicator={false} style={s.railBox} contentContainerStyle={s.rail}>
          {gems.items.map((g) => (
            <VisibleRecommendation key={g.id} item={g.id} token={g.recommendationId}>
              <Pressable
                style={({ pressed }) => [s.gem, pressed && s.pressed]}
                onPress={() => router.push(`/gems/${g.id}` as any)}
                accessibilityRole="button"
                accessibilityLabel={`Hidden gem: ${g.name}`} accessibilityValue={spokenValue(g.neighborhood)}
              >
                {g.imageUrl ? (
                  <><CachedImage source={{ uri: g.imageUrl }} thumbnailWidth={700} style={StyleSheet.absoluteFill} resizeMode="cover" fallbackLabel="" /><PhotoShade shade="foot" /></>
                ) : (
                  <View style={s.gemMark}><View style={StyleSheet.absoluteFill}><TicketShape width={78} height={56} tilted /></View><View><Gem size={30} strokeWidth={2.1} color={brand.ink} /></View></View>
                )}
                <Text style={s.gemName} numberOfLines={4}>{g.name}</Text>
                {g.neighborhood ? <Text style={s.gemMeta} numberOfLines={1}>{g.neighborhood}</Text> : null}
              </Pressable>
            </VisibleRecommendation>
          ))}
        </EventMenuScrollView>
      ), true)}

      {/* ── Foursquare places: where to stay first ── */}
      {fsqCityKey ? <View style={s.places}><TripFsqPlacesSection cityKey={fsqCityKey} /></View> : null}

      {/* ── Recent traveler posts ── */}
      {posts.status === 'ready' && pictures.length + quotes.length === 0 ? null : part('From Travelers', posts, loadPosts, <ShimmerBox width="100%" height={260} borderRadius={corner.ticket} />, () => (
        <View style={s.moments}>
        {pictures.length > 0 ? <Mosaic open items={pictures} keyOf={(p) => p.id}>
          {(p) => {
            const uri = p.media?.[0]?.thumbnail_url ?? p.media?.[0]?.url ?? p.mediaUrls?.[0];
            return (
              <Pressable
                style={({ pressed }) => [s.postTile, mosaicTile, pressed && s.pressed]}
                onPress={() => router.push(`/post/${p.id}` as any)}
                accessibilityRole="button"
                accessibilityLabel="Traveler post"
              >
                {uri ? <CachedImage source={{ uri }} thumbnailWidth={800} style={StyleSheet.absoluteFill} fallbackLabel="" /> : null}
              </Pressable>
            );
          }}
        </Mosaic> : null}
          {quotes.map((p) => (
            <Pressable key={p.id} style={({ pressed }) => [s.quote, pressed && s.pressed]} onPress={() => router.push(`/post/${p.id}` as any)} accessibilityRole="button">
              <Text style={s.quoteText} numberOfLines={4}>{p.content.trim()}</Text>
              {p.author?.name ? <Text style={s.eventMeta}>{p.author.name}</Text> : null}
            </Pressable>
          ))}
        </View>
      ))}

      {allFailed ? (
        <View style={s.empty}>
          <View style={s.emptyMark}><View style={StyleSheet.absoluteFill}><TicketShape width={96} height={68} tilted /></View><View><WifiOff size={34} strokeWidth={2.1} color={brand.ink} /></View></View>
          <Text style={s.emptyTitle}>Couldn't load what is happening in {cityName}</Text>
          <View style={s.failed}><PillButton tone="ink" icon={RotateCw} label="Try again" onPress={() => { void loadGems(); void loadEvents(); void loadPosts(); }} /></View>
        </View>
      ) : null}

      {/* ── Honest all-empty state ── */}
      {unscoped || allEmpty ? (
        <View style={s.empty}>
          <View style={s.emptyMark}><View style={StyleSheet.absoluteFill}><TicketShape width={96} height={68} tilted /></View><View><MapPin size={34} strokeWidth={2.1} color={brand.ink} /></View></View>
          <Text style={s.emptyTitle}>{unscoped ? `${cityName} isn't matched to a country yet` : `Quiet in ${cityName}, for now`}</Text>
          <Words>{unscoped
            ? `We can't tell which gems, events or posts belong to ${cityName}, so we're not guessing.`
            : `No gems, events, or traveler posts here yet. Be the first to put ${cityName} on the map.`}</Words>
        </View>
      ) : null}
    </PhotoPage>
  );
}

const s = StyleSheet.create({
  pressed: { opacity: 0.92, transform: [{ scale: 0.98 }] },
  guide: { fontSize: 18, lineHeight: 24, fontWeight: '700', letterSpacing: -0.4, color: brand.paper },
  failed: { alignItems: 'flex-start', gap: 14 },
  waitRow: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  waitWords: { flex: 1, gap: 10 },
  waitRail: { flexDirection: 'row', gap: 12, overflow: 'hidden' },

  events: { gap: 20 },
  event: { flexDirection: 'row', alignItems: 'stretch', gap: 16 },
  eventPhoto: { width: 112, minHeight: 112, flexDirection: 'row' },
  words: { flex: 1, minWidth: 0, justifyContent: 'center', gap: 5 },
  eventTitle: { ...voice.card, color: brand.ink },
  eventMeta: { fontSize: 16, lineHeight: 21, letterSpacing: -0.25, color: brand.secondary },

  // The first tile stands on the edge of the column, also where the window is wider than it.
  railBox: { flexGrow: 0 },
  rail: { gap: 12, paddingHorizontal: EDGE },
  gem: { width: 236, minHeight: 300, borderRadius: corner.card, overflow: 'hidden', justifyContent: 'flex-end', gap: 4, padding: 20, backgroundColor: brand.ink },
  gemMark: { position: 'absolute', top: 24, left: 20, width: 78, height: 56, alignItems: 'center', justifyContent: 'center' },
  gemName: { ...displayText(26), color: brand.paper },
  gemMeta: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.paper },

  places: { width: '100%', maxWidth: COLUMN, alignSelf: 'center', marginTop: 40 },
  postTile: { flex: 1, backgroundColor: brand.soft },
  moments: { gap: 10 },
  quote: { borderRadius: corner.card, padding: 22, gap: 10, backgroundColor: brand.soft },
  quoteText: { ...voice.card, fontSize: 22, lineHeight: 28, color: brand.ink },

  empty: { width: '100%', maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: EDGE, paddingTop: 40, paddingBottom: 24, gap: 12 },
  emptyMark: { width: 96, height: 68, alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  emptyTitle: { ...voice.section, color: brand.ink },
});
