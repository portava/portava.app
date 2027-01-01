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
import { ArrowUpRight, Calendar, MapPin, Plane, Search, Users, X } from 'lucide-react-native';
import { color } from '../../../theme/tokens.ts';
import { displayText, voice } from '../../../theme/brand.ts';
import { COLUMN, EDGE, FOOT, PartHead, WorldAction, WorldChip, kit } from '../components/worldKit.tsx';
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
import { LensStateView } from '../components/LensStateView.tsx'; import { spokenValue } from '../../../lib/spokenValue.ts';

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

/** What to try first. A tap asks for it. */
const EXAMPLES = ['rooftop', 'festival', 'beach at sunset'];

const UNDETERMINED_LABEL: Record<string, string> = {
  hiddenGems: 'Hidden gems could not be checked just now.',
  experiences: 'Experiences could not be checked just now.',
  events: 'Events could not be checked just now.',
  trips: 'Trips could not be checked just now.',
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
    { key: 'all', label: 'Everywhere' },
    { key: 'me', label: 'My world' },
    ...(scopedTrip ? [{ key: 'trip' as const, label: scopedTrip.title ? `In ${scopedTrip.title}` : 'This trip' }] : []),
  ];

  return (
    <View style={[styles.wrap, styles.page]} testID="media-search-screen">
      <View style={styles.inputRow}>
        <Search size={24} color={color.onInk} strokeWidth={2.4} />
        <TextInput
          testID="media-search-input"
          style={styles.input}
          value={draft}
          onChangeText={setDraft}
          onSubmitEditing={submit}
          returnKeyType="search"
          placeholder={filters.scope === 'me' ? 'Search my world' : 'Places, moments, nights'}
          placeholderTextColor={color.faint}
          accessibilityLabel={filters.scope === 'me' ? 'Search my world' : 'Search media'}
          autoCorrect={false}
        />
      </View>
      <View style={[styles.inputRow, styles.cityRow]}>
        <MapPin size={18} color={color.onInkMute} strokeWidth={2.3} />
        <TextInput
          testID="media-search-city"
          style={styles.cityInput}
          value={cityDraft}
          onChangeText={setCityDraft}
          onSubmitEditing={submit}
          returnKeyType="search"
          placeholder="In a city (optional)"
          placeholderTextColor={color.faint}
          accessibilityLabel="City to search in"
          autoCorrect={false}
        />
        {filters.city ? (
          <Pressable
            onPress={() => {
              setCityDraft('');
              dispatch({ type: 'set_city', city: null });
            }}
            accessibilityRole="button"
            accessibilityLabel={`Clear city ${filters.city}`}
            testID="media-search-city-clear"
            style={styles.clearCity}
          >
            <Text style={styles.clear}>{filters.city}</Text>
            <X size={16} color={color.onInk} strokeWidth={2.6} />
          </Pressable>
        ) : null}
      </View>

      <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} style={styles.chipBar} contentContainerStyle={kit.chips}>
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
            label={`Near ${nearCity}`}
            active={filters.city === nearCity}
            testID="media-search-near-city"
            onPress={() => dispatch({ type: 'set_city', city: filters.city === nearCity ? null : nearCity })}
          />
        ) : null}{near.center ? <Chip label={nearChipLabel(near.center)} active={filters.near} testID="media-search-near" onPress={() => dispatch({ type: 'toggle_near' })} /> : null}
        <Chip
          label="Right now"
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
      {cursor && <View style={styles.again}><WorldAction title="Refresh from first page" onPress={()=>setPage(null)} /></View>}

      {queryString == null && !near.param ? (
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.idle} showsVerticalScrollIndicator={false}>
          <PartHead title={filters.scope === 'me' ? 'Search your own world' : 'Search the world by what it looks like'} line="Try a place, a kind of night, or a moment." />
          {EXAMPLES.map((words) => (
            <Pressable key={words} style={({ pressed }) => [styles.example, pressed && kit.pressed]} accessibilityRole="button" accessibilityLabel={`Search for ${words}`}
              onPress={() => { setDraft(words); setPage(null); dispatch({ type: 'set_query', q: words }); }}>
              <Text style={styles.exampleText}>{words}</Text>
              <ArrowUpRight size={28} color={color.onInkMute} strokeWidth={2.4} />
            </Pressable>
          ))}
        </ScrollView>
      ) : state.status === 'empty' && results?.near?.refusal === 'center_unpositioned' ? <NearRefused center={near.center} onDrop={() => dispatch({ type: 'toggle_near' })} /> : state.status !== 'ready' || !results ? (
        <LensStateView
          status={state.status === 'idle' ? 'loading' : state.status}
          title={state.status === 'error' ? 'Search could not run' : 'Nothing matched'}
          message={
            state.status === 'error'
              ? 'We could not reach search right now. That is not the same as there being nothing to find.'
              : 'Nothing you can see matched those words. Try fewer words, or another place.'
          }
          onRetry={reload}
          shape="rows"
        />
      ) : (
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.results} showsVerticalScrollIndicator={false} testID="media-search-results">
          {mediaId && results.places[0] ? (
            <Text style={styles.answer} testID="media-search-taken-at">
              Taken at {results.places[0].label ?? results.places[0].city ?? 'a place you can see'}
              {results.places[0].city && results.places[0].label ? ` · ${results.places[0].city}` : ''}
            </Text>
          ) : null}

          {results.places.length > 0 ? (
            <Section title="Places">
              {results.places.map((p) => (
                <Row
                  key={p.placeId}
                  testID={`media-search-place-${p.placeId}`}
                  icon={<MapPin size={24} color={color.onInk} strokeWidth={2.1} />}
                  title={p.label ?? p.neighborhood ?? p.city ?? 'A place'}
                  meta={`${p.perspectiveCount} ${p.perspectiveCount === 1 ? 'perspective' : 'perspectives'}${p.freshPerspectiveCount > 0 ? ` · ${p.freshPerspectiveCount} fresh` : ''}`}
                  onPress={onOpenPlace ? () => onOpenPlace(p.placeId) : undefined}
                />
              ))}
            </Section>
          ) : null}

          {results.hiddenGems.length > 0 ? (
            <Section title="Hidden gems">
              {results.hiddenGems.map((g) => (
                <Row
                  key={g.gemId}
                  testID={`media-search-gem-${g.gemId}`}
                  icon={<View style={styles.gemMark} />}
                  title={g.name ?? 'Hidden gem'}
                  meta="Protected discovery"
                  onPress={onOpenGem ? () => onOpenGem(g.gemId) : undefined}
                />
              ))}
            </Section>
          ) : null}

          {results.events.length > 0 ? (
            <Section title="Events">
              {results.events.map((e) => (
                <Row
                  key={e.id}
                  testID={`media-search-event-${e.id}`}
                  icon={<Calendar size={24} color={color.onInk} strokeWidth={2.1} />}
                  title={e.title ?? 'Event'}
                  meta={e.perspectiveCount > 0 ? `${e.perspectiveCount} perspectives` : 'No perspectives yet'}
                  onPress={onOpenExperience ? () => onOpenExperience(e) : undefined}
                />
              ))}
            </Section>
          ) : null}

          {results.trips.length > 0 ? (
            <Section title="Trips">
              {results.trips.map((t) => (
                <View key={t.id}>
                  <Row
                    testID={`media-search-trip-${t.id}`}
                    icon={<Plane size={24} color={color.onInk} strokeWidth={2.1} />}
                    title={t.title ?? 'Trip'}
                    meta={t.perspectiveCount > 0 ? `${t.perspectiveCount} perspectives` : 'No perspectives yet'}
                    onPress={onOpenExperience ? () => onOpenExperience(t) : undefined}
                  />
                  {!fixedScope ? (
                    <Pressable
                      style={styles.within}
                      testID={`media-search-within-trip-${t.id}`}
                      accessibilityRole="button"
                      accessibilityLabel={`Search within ${t.title ?? 'this trip'}`}
                      onPress={() => {
                        setScopedTrip({ id: t.id, title: t.title });
                        dispatch({ type: 'set_scope', scope: 'trip', tripId: t.id });
                      }}
                    >
                      <Text style={styles.withinText}>Search within this trip</Text>
                    </Pressable>
                  ) : null}
                </View>
              ))}
            </Section>
          ) : null}

          {results.experiences.length > 0 ? (
            <Section title="Experiences">
              {results.experiences.map((x) => (
                <Row
                  key={x.id}
                  testID={`media-search-experience-${x.id}`}
                  icon={<Calendar size={24} color={color.onInk} strokeWidth={2.1} />}
                  title={x.title}
                  meta={`${x.perspectiveCount} perspectives`}
                  onPress={onOpenExperience ? () => onOpenExperience({ id: x.id, kind: x.kind ?? null }) : undefined}
                />
              ))}
            </Section>
          ) : null}

          {results.people.length > 0 ? (
            <Section title="People">
              {results.people.map((p) => (
                <Row
                  key={p.id}
                  testID={`media-search-person-${p.id}`}
                  icon={<Users size={24} color={color.onInk} strokeWidth={2.1} />}
                  title={p.username ? `@${p.username}` : p.name ?? 'Contributor'}
                  meta={`${p.perspectiveCount} ${p.perspectiveCount === 1 ? 'perspective' : 'perspectives'} here`}
                  onPress={onOpenPerson ? () => onOpenPerson({ id: p.id, username: p.username }) : undefined}
                />
              ))}
            </Section>
          ) : null}

          {results.media.length > 0 ? (
            <Section title="Media">
              <PerspectiveMosaic media={results.media} onOpen={onOpenMedia} />
            </Section>
          ) : null}

          {results.nextCursor && <View style={styles.next}><WorldAction title="Next media results" onPress={()=>setPage({key:scopeKey,token:results.nextCursor!})} /></View>}
          {results.undetermined.map((u) => (
            <Text key={u} style={styles.undetermined} testID={`media-search-undetermined-${u}`}>
              {UNDETERMINED_LABEL[u] ?? `${u} could not be checked just now.`}
            </Text>
          ))}
          {results.unsupported.length > 0 ? (
            <Text style={styles.unsupported} testID="media-search-unsupported">
              Search can't yet: {results.unsupported.join('; ')}.
            </Text>
          ) : null}
        </ScrollView>
      )}
    </View>
  );
}

const Chip = ({ label, active, onPress, testID }: { label: string; active: boolean; onPress: () => void; testID?: string }) => (
  <WorldChip title={label} selected={active} onPress={onPress} testID={testID} />
);

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View>
      <PartHead title={title} style={styles.heading} />
      <View>{children}</View>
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
    <Pressable testID={testID} style={({ pressed }) => [styles.row, pressed && kit.pressed]} onPress={onPress} accessibilityRole="button" accessibilityLabel={title} accessibilityValue={spokenValue(meta)}>
      <View style={styles.rowIcon}>{icon}</View>
      <View style={styles.rowWords}>
        <Text style={styles.rowTitle} numberOfLines={2}>
          {title}
        </Text>
        <Text style={styles.rowMeta}>
          {meta}
        </Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1 },
  page: { width: '100%', maxWidth: COLUMN, alignSelf: 'center' },
  inputRow: { marginHorizontal: 12, minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 13, paddingLeft: 20, paddingRight: 14, borderRadius: 32, backgroundColor: 'rgba(250,249,246,0.10)' },
  input: { flex: 1, minWidth: 0, color: color.onInk, fontSize: 21, fontWeight: '700', letterSpacing: -0.6, paddingVertical: 16 },
  cityRow: { minHeight: 48, borderRadius: 24, marginTop: 6, gap: 10 },
  cityInput: { flex: 1, minWidth: 0, color: color.onInk, fontSize: 17, fontWeight: '600', letterSpacing: -0.3, paddingVertical: 11 },
  clearCity: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8 },
  clear: { color: color.onInk, fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.3 },
  within: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start', marginLeft: EDGE + 40, marginTop: -6 },
  withinText: { color: color.onInk, fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.3, textDecorationLine: 'underline' },
  chipBar: { flexGrow: 0, flexShrink: 0, marginTop: 12, marginBottom: 14 },
  again: { alignItems: 'flex-start', paddingHorizontal: EDGE, paddingBottom: 12 },
  idle: { paddingTop: 18, paddingBottom: FOOT },
  example: { ...kit.inset, minHeight: 68, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  exampleText: { ...displayText(44), color: color.onInk, flexShrink: 1 },
  results: { gap: 36, paddingTop: 12, paddingBottom: FOOT },
  answer: { ...kit.inset, ...voice.section, color: color.onInk },
  heading: { marginBottom: 6 },
  row: { ...kit.inset, minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 16, paddingVertical: 7 },
  rowIcon: { width: 24, alignItems: 'center' },
  rowWords: { flex: 1, gap: 1 },
  rowTitle: { ...voice.card, color: color.onInk },
  rowMeta: { color: color.onInkMute, fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2 },
  gemMark: { width: 16, height: 16, transform: [{ rotate: '45deg' }], backgroundColor: '#10B981' },
  next: { alignItems: 'center' },
  undetermined: { ...kit.inset, color: color.warn, fontSize: 15, lineHeight: 21, fontWeight: '600' },
  unsupported: { ...kit.inset, color: color.faint, fontSize: 15, lineHeight: 21 },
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
        style={({ pressed }) => [nearStyles.drop, pressed && kit.pressed]}
        onPress={onDrop}
        accessibilityRole="button"
        testID="media-search-near-drop"
      >
        <Text style={kit.actionText}>Search without “near”</Text>
      </Pressable>
    </View>
  );
}

const nearStyles = StyleSheet.create({
  drop: { ...kit.action, alignSelf: 'center', marginBottom: 48 },
});
