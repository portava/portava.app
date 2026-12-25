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
 * Each section loads independently: one failing section never takes down the
 * screen (spec §51). Empty sections hide; if everything is empty the page
 * says so honestly and offers Discover.
 */
import { EventMenuScrollView } from '../../src/features/eventMenu/EventMenuScrollView.tsx';
import { VisibleRecommendation } from '../../src/components/discovery/VisibleRecommendation.tsx';
import React, { useEffect, useState, useCallback, useRef } from 'react';
import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import {
  View, Text, Pressable, StyleSheet, ActivityIndicator, RefreshControl,
} from 'react-native';
import { CachedImage } from '../../src/components/CachedImage';
import { router, useLocalSearchParams } from 'expo-router';
import { MapPin, Gem, CalendarDays, Compass } from 'lucide-react-native'; import { ChevronLeft } from '../../src/components/icons/directional';
import { listGems, type HiddenGem } from '../../src/services/hiddenGems';
import { listEvents, type EventListItem } from '../../src/services/events';
import { getPulseData, type PulsePost } from '../../src/services/pulse';
import { color, space, radius, type as t, aspect, avatar } from '../../src/theme/tokens';
import { usePlainBottomInset } from '../../src/hooks/useBottomInset';
import { CityConfidenceBadge } from '../../src/components/compass/CityConfidenceBadge';
import { TripFsqPlacesSection } from '../../src/components/trip/TripFsqPlacesSection';
import { toFsqCityKey } from '../../src/utils/fsqCityKey';
import { parseDestinationParams, type DestinationTarget } from '../../src/components/search/searchRoute.ts'; import { countryName, formatDate, tr } from '../../src/i18n/index.ts';

type SectionState<T> = { status: 'loading' | 'ready' | 'error'; items: T[] };

function fmtEventDate(iso: string | null): string {
  if (!iso) return '';
  try {
    return formatDate(iso, { weekday: 'short', month: 'short', day: 'numeric' });
  } catch { return ''; }
}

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
  const plainInset = usePlainBottomInset();
  const requests = useRef({ gems: 0, events: 0, posts: 0, refresh: 0 });
  const isCountry = target.kind === 'country';
  const slug = target.slug;
  const cityName = target.name; const shownName = isCountry ? countryName(cityName) : cityName; // the page's name (a country's name on a country guide); requests keep it as it came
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

  const SectionError = ({ onRetry }: { onRetry: () => void }) => (
    <Pressable style={s.sectionError} onPress={onRetry} accessibilityRole="button">
      <Text style={s.sectionErrorText}>{tr('discovery.couldntLoadTapRetry')}</Text>
    </Pressable>
  );

  return (
    <View style={{ flex: 1, backgroundColor: color.paper }}>
      {/* Header */}
      <View style={s.header}>
        <Pressable onPress={() => router.back()} hitSlop={8} style={s.back} accessibilityLabel={tr('common.back')}>
          <ChevronLeft size={24} color={color.ink} />
        </Pressable>
        <Text style={s.title} numberOfLines={1}>{shownName}</Text>
        <View style={{ width: 32 }} />
      </View>

      <EventMenuScrollView
        testID="main-scroll"
        contentContainerStyle={{ paddingBottom: plainInset }}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor={color.signal} />
        }
      >
        {/* City hero strip */}
        <View style={s.hero}>
          <MapPin size={16} color={color.deep} />
          <Text style={s.heroText}>{tr('discovery.travelerGuideTo', { cityName: shownName })}</Text>
        </View>

        {/* Local data depth honesty signal */}
        {!isCountry ? <CityConfidenceBadge city={slug ? cityName : null} /> : null}

        {/* ── Hidden Gems ── */}
        {gems.status === 'error' ? (
          <View style={s.section}>
            <Text style={s.sectionTitle}>{tr('discovery.hiddenGems2')}</Text>
            <SectionError onRetry={loadGems} />
          </View>
        ) : gems.status === 'loading' ? (
          <View style={s.section}>
            <Text style={s.sectionTitle}>{tr('discovery.hiddenGems2')}</Text>
            <ActivityIndicator size="small" color={color.signal} style={{ marginVertical: space.md }} />
          </View>
        ) : gems.items.length > 0 ? (
          <View style={s.section}>
            <Text style={s.sectionTitle}>{tr('discovery.hiddenGems2')}</Text>
            <EventMenuScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.rail}>
              {gems.items.map((g) => (
                <VisibleRecommendation key={g.id} item={g.id} token={g.recommendationId}>
                <Pressable
                  style={s.gemCard}
                  onPress={() => router.push(`/gems/${g.id}` as any)}
                  accessibilityRole="button"
                  accessibilityLabel={tr('discovery.hiddenGem3', { name: g.name })}
                >
                  {g.imageUrl ? (
                    <CachedImage source={{ uri: g.imageUrl }} style={s.gemThumb} resizeMode="cover" fallbackLabel="" />
                  ) : (
                    <View style={s.gemIcon}><Gem size={16} color={color.deep} /></View>
                  )}
                  <Text style={s.gemName} numberOfLines={2}>{g.name}</Text>
                  {g.neighborhood ? <Text style={s.gemMeta} numberOfLines={1}>{g.neighborhood}</Text> : null}
                </Pressable>
                </VisibleRecommendation>
              ))}
            </EventMenuScrollView>
          </View>
        ) : null}

        {/* ── Upcoming events ── */}
        {events.status === 'error' ? (
          <View style={s.section}>
            <Text style={s.sectionTitle}>{tr('discovery.events')}</Text>
            <SectionError onRetry={loadEvents} />
          </View>
        ) : events.status === 'loading' ? (
          <View style={s.section}>
            <Text style={s.sectionTitle}>{tr('discovery.events')}</Text>
            <ActivityIndicator size="small" color={color.signal} style={{ marginVertical: space.md }} />
          </View>
        ) : events.items.length > 0 ? (
          <View style={s.section}>
            <Text style={s.sectionTitle}>{tr('discovery.events')}</Text>
            {events.items.slice(0, 6).map((ev) => (
              <Pressable
                key={ev.id}
                style={s.eventRow}
                onPress={() => router.push(`/event/${ev.id}` as any)}
                accessibilityRole="button"
                accessibilityLabel={tr('discovery.event2', { title: ev.title })}
              >
                {ev.coverUrl ? (
                  <CachedImage source={{ uri: ev.coverUrl }} style={s.eventThumb} fallbackLabel="" />
                ) : (
                  <View style={[s.eventThumb, s.eventThumbFallback]}>
                    <CalendarDays size={16} color={color.mute} />
                  </View>
                )}
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={s.eventTitle} numberOfLines={1}>{ev.title}</Text>
                  <Text style={s.eventMeta} numberOfLines={1}>
                    {[fmtEventDate(ev.startsAt), ev.locationName].filter(Boolean).join(' · ')}
                  </Text>
                </View>
              </Pressable>
            ))}
          </View>
        ) : null}

        {/* ── Recent traveler posts ── */}
        {posts.status === 'error' ? (
          <View style={s.section}>
            <Text style={s.sectionTitle}>{tr('discovery.fromTravelers')}</Text>
            <SectionError onRetry={loadPosts} />
          </View>
        ) : posts.status === 'loading' ? (
          <View style={s.section}>
            <Text style={s.sectionTitle}>{tr('discovery.fromTravelers')}</Text>
            <ActivityIndicator size="small" color={color.signal} style={{ marginVertical: space.md }} />
          </View>
        ) : posts.items.length > 0 ? (
          <View style={s.section}>
            <Text style={s.sectionTitle}>{tr('discovery.fromTravelers')}</Text>
            <View style={s.postGrid}>
              {posts.items.filter((p) => p.mediaUrls?.[0] || p.media?.[0]).slice(0, 6).map((p) => {
                const uri = p.media?.[0]?.thumbnail_url ?? p.media?.[0]?.url ?? p.mediaUrls?.[0];
                return (
                  <Pressable
                    key={p.id}
                    style={s.postTile}
                    onPress={() => router.push(`/post/${p.id}` as any)}
                    accessibilityRole="button"
                    accessibilityLabel={tr('discovery.travelerPost')}
                  >
                    {uri ? <CachedImage source={{ uri }} style={s.postImg} fallbackLabel="" /> : null}
                  </Pressable>
                );
              })}
            </View>
          </View>
        ) : null}

        {/* ── Foursquare places ── */}
        {fsqCityKey ? <TripFsqPlacesSection cityKey={fsqCityKey} /> : null}

        {/* ── Honest all-empty state ── */}
        {unscoped ? (
          <View style={s.empty}>
            <View style={s.emptyIcon}><MapPin size={30} color={color.deep} /></View>
            <Text style={s.emptyTitle}>{tr('discovery.isntMatchedCountryYet', { cityName: shownName })}</Text>
            <Text style={s.emptySub}>{tr('discovery.weCantTellWhichGemsEventsPosts', { cityName: shownName })}</Text>
          </View>
        ) : allEmpty ? (
          <View style={s.empty}>
            <View style={s.emptyIcon}><MapPin size={30} color={color.deep} /></View>
            <Text style={s.emptyTitle}>{tr('discovery.quietInForNow', { cityName: shownName })}</Text>
            <Text style={s.emptySub}>
              {tr('discovery.noGemsEventsTravelerPostsHereYet', { cityName: shownName })}
            </Text>
          </View>
        ) : null}

        {/* Explore more */}
        <Pressable
          style={s.discoverBtn}
          onPress={() => router.push('/(tabs)/discovery' as any)}
          accessibilityRole="button"
          accessibilityLabel={tr('discovery.exploreMoreInDiscover')}
        >
          <Compass size={16} color={color.onInk} />
          <Text style={s.discoverText}>{tr('discovery.exploreMoreInDiscover')}</Text>
        </Pressable>
      </EventMenuScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: space.lg, paddingTop: 56, paddingBottom: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.haze,
  },
  back: { padding: 4 },
  title: { ...t.bodyStrong, color: color.ink, flex: 1, textAlign: 'center', fontSize: 16 },

  hero: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    paddingHorizontal: space.lg, paddingVertical: space.md,
  },
  heroText: { ...t.small, color: color.mute },

  section: { paddingTop: space.md },
  sectionTitle: { ...t.heading, color: color.ink, fontSize: 17, paddingHorizontal: space.lg, marginBottom: space.sm },
  sectionError: {
    marginHorizontal: space.lg, paddingVertical: space.md, alignItems: 'center',
    borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, backgroundColor: color.paperRaised,
  },
  sectionErrorText: { ...t.small, color: color.mute },

  rail: { paddingHorizontal: space.lg, gap: space.sm },
  gemCard: {
    width: 132, padding: space.md, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised, gap: 6,
  },
  gemThumb: {
    width: '100%', height: 80, borderRadius: radius.sm, marginBottom: 2,
  },
  gemIcon: {
    width: avatar.s30, height: avatar.s30, borderRadius: avatar.s30 / 2, backgroundColor: color.paper,
    borderWidth: 1, borderColor: color.haze, alignItems: 'center', justifyContent: 'center',
  },
  gemName: { ...t.small, fontWeight: '700', color: color.ink, lineHeight: 17 },
  gemMeta: { ...t.small, color: color.mute, fontSize: 11 },

  eventRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    paddingHorizontal: space.lg, paddingVertical: 8,
  },
  eventThumb: { width: 48, height: 48, borderRadius: radius.sm, backgroundColor: color.haze },
  eventThumbFallback: { alignItems: 'center', justifyContent: 'center' },
  eventTitle: { ...t.body, fontWeight: '600', color: color.ink },
  eventMeta: { ...t.small, color: color.mute, marginTop: 1 },

  postGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingHorizontal: space.lg },
  postTile: {
    width: '31.5%', aspectRatio: aspect.square, borderRadius: radius.sm,
    overflow: 'hidden', backgroundColor: color.haze,
  },
  postImg: { width: '100%', height: '100%' },

  empty: { alignItems: 'center', paddingVertical: space.xxl, paddingHorizontal: space.xl, gap: space.sm },
  emptyIcon: {
    width: avatar.s64, height: avatar.s64, borderRadius: avatar.s64 / 2, backgroundColor: color.paperRaised,
    borderWidth: 1, borderColor: color.haze, alignItems: 'center', justifyContent: 'center',
  },
  emptyTitle: { ...t.bodyStrong, color: color.ink, fontSize: 16, textAlign: 'center' },
  emptySub: { ...t.body, color: color.mute, textAlign: 'center', lineHeight: 20 },

  discoverBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    marginHorizontal: space.lg, marginTop: space.lg, minHeight: 44,
    borderRadius: radius.pill, backgroundColor: color.signal,
  },
  discoverText: { ...t.bodyStrong, color: color.onInk, fontSize: 14, flexShrink: 1 },
});
