/**
 * MediaSearchScreen — the §4 "Media Search" screen (spec §4 / §38 / §40;
 * census-media §19).
 *
 * The client of `GET /media/search`. It asks only through `mediaFilterStore`
 * (so a criteria-free state never becomes a request, and a trip scope with no
 * trip is not sent), and it renders all seven §38 result types — Media,
 * Places, Hidden Gems, Events, Trips, Experiences, People — each only when the
 * server returned it.
 *
 * Three honesty rules it keeps on the screen, not just in the payload:
 *   • a list the server could not READ (`undetermined`) is labelled "could not
 *     be checked", never shown as "no results";
 *   • what search cannot answer at all (`unsupported`, e.g. "find places that
 *     look like this") is stated under the results, not implied away;
 *   • "Where was this photo taken?" (a `mediaId` query) answers with the coarse
 *     place the disclosure choke point allows, and nothing finer.
 *
 * `initialScope: 'me'` makes this "Search my world" (§30): only the viewer's
 * own media, through the loader's owner path.
 *
 * The §38 example queries are askable as the server answers them: "Show my
 * Bangkok rooftop photos" is the term plus the separate city criterion under
 * `scope=me`; "Show festival media from my Vietnam Trip" is a Trip result
 * searched WITHIN (`scope=trip` + that trip's id, gated server-side).
 */
import React, { useCallback, useMemo, useReducer, useState } from 'react';
import { View, Text, TextInput, Pressable, ScrollView, StyleSheet } from 'react-native';
import { Search, MapPin, Calendar, Plane, Users } from 'lucide-react-native';
import { color, radius, space } from '../../../theme/tokens.ts';
import type { MediaProjection } from '../types/media.ts';
import type { SearchCanonicalResult } from '../types/mediaSearchResults.ts';
import { fetchMediaSearch, isMediaSearchEmpty, type MediaSearchResultsWithNear } from '../services/mediaProjection.ts';
import { useLensProjection } from '../hooks/useLensProjection.ts';
import {
  INITIAL_MEDIA_FILTERS,
  SEARCH_CATEGORIES,
  mediaFilterReducer,
  toSearchQueryString, searchNearCenter, toSearchNear, nearChipLabel, nearRefusalCopy, type MediaSearchFilters, type MediaSearchNearCenter,
  type MediaSearchScope,
} from '../state/mediaFilterStore.ts';
import { PerspectiveMosaic } from '../components/PerspectiveMosaic.tsx';
import { LensStateView } from '../components/LensStateView.tsx'; import { appLocale, isRTL, tr } from '../../../i18n/index.ts';

export interface MediaSearchScreenProps {
  /** 'me' ⇒ Search my world (§30). 'trip' requires `tripId`. */
  initialScope?: MediaSearchScope;
  tripId?: string | null;
  /** The viewer's coarse city, offered as a "Near <city>" filter — never applied silently. */
  nearCity?: string | null;
  /** §38 "Where was this photo taken?" — resolve this media id to its coarse place. */
  mediaId?: string | null;
  initialQuery?: string;
  /** Hide the scope toggle (My World embeds a fixed `me` scope). */
  fixedScope?: boolean;
  onOpenMedia?: (media: MediaProjection) => void;
  onOpenPlace?: (placeId: string) => void;
  onOpenGem?: (gemId: string) => void;
  onOpenExperience?: (result: SearchCanonicalResult | { id: string; kind: 'event' | 'trip' | null }) => void;
  onOpenPerson?: (person: { id: string; username: string | null }) => void;
}

const UNDETERMINED_LABEL: Record<string, string> = {
  hiddenGems: tr('discovery.hiddenGemsCouldNotCheckedJustNow'),
  experiences: tr('discovery.experiencesCouldNotCheckedJustNow'),
  events: tr('discovery.eventsCouldNotCheckedJustNow'),
  trips: tr('discovery.tripsCouldNotCheckedJustNow'),
};

export function MediaSearchScreen({
  initialScope = 'all',
  tripId = null,
  nearCity = null, viewerPoint = null, nearPlace = null,
  mediaId = null,
  initialQuery = '',
  fixedScope = false,
  onOpenMedia,
  onOpenPlace,
  onOpenGem,
  onOpenExperience,
  onOpenPerson,
}: MediaSearchScreenProps) {
  const [filters, dispatch] = useReducer(mediaFilterReducer, undefined, () =>
    mediaFilterReducer(
      mediaFilterReducer({ ...INITIAL_MEDIA_FILTERS, q: initialQuery, mediaId }, { type: 'set_scope', scope: initialScope, tripId }),
      { type: 'set_media', mediaId },
    ),
  );
  // The typed text is local until submitted, so a request is not fired per keystroke.
  const [draft, setDraft] = useState(initialQuery);
  // §38 "Show my Bangkok rooftop photos": the city is its own criterion, not a
  // word in the free text (the server matches the term as one phrase).
  const [cityDraft, setCityDraft] = useState('');
  // A trip the viewer chose to search WITHIN ("Show festival media from my
  // Vietnam Trip"): a route-given trip, or one picked from a Trip result.
  const [scopedTrip, setScopedTrip] = useState<{ id: string; title: string | null } | null>(
    tripId ? { id: tripId, title: null } : null,
  );
  const queryString = useMemo(() => toSearchQueryString(filters), [filters]); const near = useSearchNear(filters, nearPlace, viewerPoint); // §38 "near X" (census-media §29, MD288)

  const [page,setPage] = useState<{key:string;token:string}|null>(null);
  const scopeKey = JSON.stringify([queryString,near.key]);
  const cursor = page?.key === scopeKey ? page.token : null;
  const fetcher = useCallback(
    (o: { signal: AbortSignal }) => { const opts = { signal: o.signal, near: near.param }; return fetchMediaSearch(cursor ? [queryString,'cursor='+encodeURIComponent(cursor)].filter(Boolean).join('&') : queryString, opts); },
    [queryString, near.param, cursor],
  );
  const { state, reload } = useLensProjection<MediaSearchResultsWithNear>(fetcher, isMediaSearchEmpty, [queryString, near.key,cursor]);
  const results = state.data;

  const submit = useCallback(() => {
    setPage(null);
    dispatch({ type: 'set_query', q: draft });
    if (cityDraft.trim()) dispatch({ type: 'set_city', city: cityDraft });
  }, [draft, cityDraft]);
  const scopes: { key: MediaSearchScope; label: string }[] = [
    { key: 'all', label: tr('discovery.everywhere') },
    { key: 'me', label: tr('discovery.myWorld') },
    ...(scopedTrip ? [{ key: 'trip' as const, label: scopedTrip.title ? tr('discovery.in2', { title: scopedTrip.title }) : tr('discovery.thisTrip') }] : []),
  ];

  return (
    <View style={styles.wrap} testID="media-search-screen">
      <View style={styles.inputRow}>
        <Search size={18} color={color.onInkMute} strokeWidth={2} />
        <TextInput
          testID="media-search-input"
          style={styles.input}
          value={draft}
          onChangeText={setDraft}
          onSubmitEditing={submit}
          returnKeyType="search"
          placeholder={filters.scope === 'me' ? tr('discovery.searchMyWorld') : tr('discovery.placesMomentsKindsNight')}
          placeholderTextColor={color.faint}
          accessibilityLabel={filters.scope === 'me' ? tr('discovery.searchMyWorld') : tr('discovery.searchMedia')}
          autoCorrect={false}
        />
      </View>
      {cursor && <Pressable accessibilityRole="button" onPress={()=>setPage(null)}><Text style={styles.withinText}>{tr('discovery.refreshFromFirstPage')}</Text></Pressable>}
      <View style={[styles.inputRow, styles.cityRow]}>
        <TextInput
          testID="media-search-city"
          style={styles.cityInput}
          value={cityDraft}
          onChangeText={setCityDraft}
          onSubmitEditing={submit}
          returnKeyType="search"
          placeholder={tr('discovery.inACityOptional')}
          placeholderTextColor={color.faint}
          accessibilityLabel={tr('discovery.cityToSearchIn')}
          autoCorrect={false}
        />
        {filters.city ? (
          <Pressable
            onPress={() => {
              setCityDraft('');
              dispatch({ type: 'set_city', city: null });
            }}
            accessibilityRole="button"
            accessibilityLabel={tr('discovery.clearCity', { city: filters.city })}
            testID="media-search-city-clear"
          >
            <Text style={styles.clear}>{filters.city} ✕</Text>
          </Pressable>
        ) : null}
      </View>

      <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} style={styles.chipBar} contentContainerStyle={styles.chips}>
        {!fixedScope
          ? scopes.map((s) => (
              <Chip
                key={s.key}
                label={s.label}
                active={filters.scope === s.key}
                testID={`media-search-scope-${s.key}`}
                onPress={() => dispatch({ type: 'set_scope', scope: s.key, tripId: scopedTrip?.id ?? null })}
              />
            ))
          : null}
        {nearCity ? (
          <Chip
            label={tr('discovery.near', { nearCity })}
            active={filters.city === nearCity}
            testID="media-search-near-city"
            onPress={() => dispatch({ type: 'set_city', city: filters.city === nearCity ? null : nearCity })}
          />
        ) : null}{near.center ? <Chip label={nearChipLabel(near.center)} active={filters.near} testID="media-search-near" onPress={() => dispatch({ type: 'toggle_near' })} /> : null}
        <Chip
          label={tr('discovery.rightNow2')}
          active={filters.freshOnly}
          testID="media-search-fresh"
          onPress={() => dispatch({ type: 'toggle_fresh' })}
        />
        {SEARCH_CATEGORIES.map((c) => (
          <Chip
            key={c.key}
            label={c.label}
            active={filters.category === c.key}
            testID={`media-search-category-${c.key}`}
            onPress={() => dispatch({ type: 'toggle_category', category: c.key })}
          />
        ))}
      </ScrollView>

      {queryString == null && !near.param ? (
        <LensStateView
          status="empty"
          title={filters.scope === 'me' ? tr('discovery.searchYourOwnWorld') : tr('discovery.searchWorldWhatLooksLike')}
          message={tr('discovery.tryPlaceKindNightMomentRooftopFestival')}
        />
      ) : state.status === 'empty' && results?.near?.refusal === 'center_unpositioned' ? <NearRefused center={near.center} onDrop={() => dispatch({ type: 'toggle_near' })} /> : state.status !== 'ready' || !results ? (
        <LensStateView
          status={state.status === 'idle' ? 'loading' : state.status}
          title={state.status === 'error' ? tr('discovery.searchCouldNotRun') : tr('discovery.nothingMatched')}
          message={
            state.status === 'error'
              ? tr('discovery.weCouldNotReachSearchRightNow')
              : tr('discovery.nothingCanSeeMatchedThoseWordsTry')
          }
          onRetry={reload}
        />
      ) : (
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.results} showsVerticalScrollIndicator={false} testID="media-search-results">
          {mediaId && results.places[0] ? (
            <Text style={styles.answer} testID="media-search-taken-at">
              {results.places[0].city && results.places[0].label ? tr('discovery.takenAtWithCity', { label: results.places[0].label, city: results.places[0].city })
                : tr('discovery.takenAt', { label: results.places[0].label ?? results.places[0].city ?? tr('discovery.aPlaceCanSee') })}
            </Text>
          ) : null}

          {results.places.length > 0 ? (
            <Section title={tr('discovery.places')}>
              {results.places.map((p) => (
                <Row
                  key={p.placeId}
                  testID={`media-search-place-${p.placeId}`}
                  icon={<MapPin size={16} color={color.onInkMute} strokeWidth={2} />}
                  title={p.label ?? p.neighborhood ?? p.city ?? tr('discovery.aPlace')}
                  meta={p.freshPerspectiveCount > 0 ? tr('discovery.perspectivesFresh', { count: p.perspectiveCount, freshPerspectiveCount: p.freshPerspectiveCount }) : tr('discovery.perspectives2', { count: p.perspectiveCount })}
                  onPress={onOpenPlace ? () => onOpenPlace(p.placeId) : undefined}
                />
              ))}
            </Section>
          ) : null}

          {results.hiddenGems.length > 0 ? (
            <Section title={tr('discovery.hiddenGems')}>
              {results.hiddenGems.map((g) => (
                <Row
                  key={g.gemId}
                  testID={`media-search-gem-${g.gemId}`}
                  icon={<View style={styles.gemMark} />}
                  title={g.name ?? tr('discovery.hiddenGem2')}
                  meta={tr('discovery.protectedDiscovery')}
                  onPress={onOpenGem ? () => onOpenGem(g.gemId) : undefined}
                />
              ))}
            </Section>
          ) : null}

          {results.events.length > 0 ? (
            <Section title={tr('discovery.events')}>
              {results.events.map((e) => (
                <Row
                  key={e.id}
                  testID={`media-search-event-${e.id}`}
                  icon={<Calendar size={16} color={color.onInkMute} strokeWidth={2} />}
                  title={e.title ?? tr('discovery.event')}
                  meta={e.perspectiveCount > 0 ? tr('discovery.perspectives2', { count: e.perspectiveCount }) : tr('discovery.noPerspectivesYet')}
                  onPress={onOpenExperience ? () => onOpenExperience(e) : undefined}
                />
              ))}
            </Section>
          ) : null}

          {results.trips.length > 0 ? (
            <Section title={tr('discovery.trips')}>
              {results.trips.map((t) => (
                <View key={t.id}>
                  <Row
                    testID={`media-search-trip-${t.id}`}
                    icon={<Plane size={16} color={color.onInkMute} strokeWidth={2} />}
                    title={t.title ?? tr('discovery.trip')}
                    meta={t.perspectiveCount > 0 ? tr('discovery.perspectives2', { count: t.perspectiveCount }) : tr('discovery.noPerspectivesYet')}
                    onPress={onOpenExperience ? () => onOpenExperience(t) : undefined}
                  />
                  {!fixedScope ? (
                    <Pressable
                      style={styles.within}
                      testID={`media-search-within-trip-${t.id}`}
                      accessibilityRole="button"
                      accessibilityLabel={tr('discovery.searchWithin', { title: t.title ?? tr('discovery.thisTrip2') })}
                      onPress={() => {
                        setScopedTrip({ id: t.id, title: t.title });
                        dispatch({ type: 'set_scope', scope: 'trip', tripId: t.id });
                      }}
                    >
                      <Text style={styles.withinText}>{tr('discovery.searchWithinThisTrip')}</Text>
                    </Pressable>
                  ) : null}
                </View>
              ))}
            </Section>
          ) : null}

          {results.experiences.length > 0 ? (
            <Section title={tr('discovery.experiences')}>
              {results.experiences.map((x) => (
                <Row
                  key={x.id}
                  testID={`media-search-experience-${x.id}`}
                  icon={<Calendar size={16} color={color.onInkMute} strokeWidth={2} />}
                  title={x.title}
                  meta={tr('discovery.perspectives2', { count: x.perspectiveCount })}
                  onPress={onOpenExperience ? () => onOpenExperience({ id: x.id, kind: x.kind ?? null }) : undefined}
                />
              ))}
            </Section>
          ) : null}

          {results.people.length > 0 ? (
            <Section title={tr('discovery.people2')}>
              {results.people.map((p) => (
                <Row
                  key={p.id}
                  testID={`media-search-person-${p.id}`}
                  icon={<Users size={16} color={color.onInkMute} strokeWidth={2} />}
                  title={p.username ? `@${p.username}` : p.name ?? tr('discovery.contributor')}
                  meta={tr('discovery.perspectivesHere', { count: p.perspectiveCount })}
                  onPress={onOpenPerson ? () => onOpenPerson({ id: p.id, username: p.username }) : undefined}
                />
              ))}
            </Section>
          ) : null}

          {results.media.length > 0 ? (
            <Section title={tr('discovery.media')}>
              <PerspectiveMosaic media={results.media} onOpen={onOpenMedia} />
            </Section>
          ) : null}

          {results.nextCursor && <Pressable accessibilityRole="button" onPress={()=>setPage({key:scopeKey,token:results.nextCursor!})}>
            <Text style={styles.withinText}>{tr('discovery.nextMediaResults')}</Text>
          </Pressable>}
          {results.undetermined.map((u) => (
            <Text key={u} style={styles.undetermined} testID={`media-search-undetermined-${u}`}>
              {UNDETERMINED_LABEL[u] ?? tr('discovery.somethingCouldNotCheckedJustNow')}
            </Text>
          ))}
          {results.unsupported.length > 0 ? (
            <Text style={styles.unsupported} testID="media-search-unsupported">
              {tr('discovery.searchCantYet', { unsupported: results.unsupported.join(isRTL() ? '؛ ' : appLocale() === 'zh' ? '；' : '; ') })}
            </Text>
          ) : null}
        </ScrollView>
      )}
    </View>
  );
}

function Chip({ label, active, onPress, testID }: { label: string; active: boolean; onPress: () => void; testID?: string }) {
  return (
    <Pressable
      testID={testID}
      style={[styles.chip, active && styles.chipActive]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
    >
      <Text style={[styles.chipText, active && styles.chipTextActive]}>{label}</Text>
    </Pressable>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={styles.section}>
      <Text style={styles.heading}>{title}</Text>
      <View style={styles.sectionBody}>{children}</View>
    </View>
  );
}

function Row({
  icon,
  title,
  meta,
  onPress,
  testID,
}: {
  icon: React.ReactNode;
  title: string;
  meta: string;
  onPress?: () => void;
  testID?: string;
}) {
  return (
    <Pressable testID={testID} style={styles.row} onPress={onPress} accessibilityRole="button" accessibilityLabel={title}>
      {icon}
      <Text style={styles.rowTitle} numberOfLines={1}>
        {title}
      </Text>
      <Text style={styles.rowMeta} numberOfLines={1}>
        {meta}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1 },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginHorizontal: space.lg,
    marginTop: space.sm,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    backgroundColor: 'rgba(250,249,246,0.08)',
  },
  input: { flex: 1, color: color.onInk, fontSize: 15, paddingVertical: space.md },
  cityRow: { marginTop: space.xs },
  cityInput: { flex: 1, color: color.onInk, fontSize: 13, paddingVertical: space.sm },
  clear: { color: color.onInkMute, fontSize: 12, fontWeight: '700' },
  within: { marginHorizontal: space.lg, marginTop: 2, paddingHorizontal: space.md, paddingVertical: 4, alignSelf: 'flex-start' },
  withinText: { color: color.onInkMute, fontSize: 12, fontWeight: '700', textDecorationLine: 'underline' },
  chipBar: { flexGrow: 0, flexShrink: 0 }, chips: { gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.md },
  chip: {
    paddingHorizontal: space.md,
    paddingVertical: 7,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(250,249,246,0.08)',
  },
  chipActive: { backgroundColor: color.onInk },
  chipText: { color: color.onInkMute, fontSize: 13, fontWeight: '700' },
  chipTextActive: { color: color.ink },
  results: { gap: space.lg, paddingBottom: space.xxxl },
  answer: { color: color.onInk, fontSize: 18, fontWeight: '800', paddingHorizontal: space.lg },
  section: { gap: space.sm },
  sectionBody: { gap: space.xs },
  heading: {
    color: color.onInkMute,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1.2,
    textTransform: 'uppercase',
    paddingHorizontal: space.lg,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginHorizontal: space.lg,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
    borderRadius: radius.md,
    backgroundColor: 'rgba(250,249,246,0.05)',
  },
  rowTitle: { flex: 1, color: color.onInk, fontSize: 15, fontWeight: '700' },
  rowMeta: { color: color.onInkMute, fontSize: 12, fontWeight: '600' },
  gemMark: { width: 10, height: 10, transform: [{ rotate: '45deg' }], backgroundColor: '#10B981' },
  undetermined: { color: color.warn, fontSize: 12, lineHeight: 17, paddingHorizontal: space.lg },
  unsupported: { color: color.faint, fontSize: 11, lineHeight: 16, paddingHorizontal: space.lg },
});

// ── census-media §29 (MD288): §38 "near X" as a center and a bounded radius ────
// Appended at the TAIL so no line census-media cites above moves.
//
// ONE chip, offered and never applied silently, like the city chip beside it:
//   • "Near <place> · 1.5 km" when the search was opened from a canonical place;
//   • otherwise "Near me · 1.5 km", centred on the viewer's point — the same
//     one the World shell hands the Media Map, passed in by the route. Search
//     reads no location of its own and asks for no permission;
//   • no chip at all when there is neither.
// "Near <city>" is untouched: it is still the coarse city criterion.

// Declaration-merged into the props interface above.
export interface MediaSearchScreenProps {
  /** The viewer's point — the one the World shell hands the Media Map. Offered as "Near me". */
  viewerPoint?: { lat: number; lng: number } | null;
  /** The canonical place the search was opened from. "Near" is centred on it, not on the viewer. */
  nearPlace?: { id: string; label?: string | null } | null;
}

/** What "near" is centred on here, what is sent for it, and a stable key for reloads. */
function useSearchNear(
  filters: MediaSearchFilters,
  nearPlace: MediaSearchScreenProps['nearPlace'],
  viewerPoint: MediaSearchScreenProps['viewerPoint'],
): { center: MediaSearchNearCenter | null; param: ReturnType<typeof toSearchNear>; key: string } {
  const placeId = nearPlace?.id ?? null;
  const placeLabel = nearPlace?.label ?? null;
  const lat = viewerPoint?.lat ?? null;
  const lng = viewerPoint?.lng ?? null;
  const center = useMemo(
    () =>
      searchNearCenter({
        place: placeId ? { id: placeId, label: placeLabel } : null,
        viewerPoint: lat != null && lng != null ? { lat, lng } : null,
      }),
    [placeId, placeLabel, lat, lng],
  );
  const on = filters.near;
  const param = useMemo(() => toSearchNear({ near: on }, center), [on, center]);
  return { center, param, key: param ? JSON.stringify(param) : '' };
}

/**
 * The server answered `near.refusal: 'center_unpositioned'`: the canonical Map
 * would not place the center, so nothing was searched. Said as that, and never
 * as "Nothing matched", which would claim the area was searched and was empty.
 */
function NearRefused({ center, onDrop }: { center: MediaSearchNearCenter | null; onDrop: () => void }) {
  const copy = nearRefusalCopy(center);
  return (
    <View style={styles.wrap} testID="media-search-near-refused">
      <LensStateView status="empty" title={copy.title} message={copy.message} />
      <Pressable
        style={[styles.within, nearStyles.drop]}
        onPress={onDrop}
        accessibilityRole="button"
        testID="media-search-near-drop"
      >
        <Text style={styles.withinText}>{tr('discovery.searchWithoutNear')}</Text>
      </Pressable>
    </View>
  );
}

const nearStyles = StyleSheet.create({
  drop: { alignSelf: 'center', marginBottom: space.xxxl },
});
