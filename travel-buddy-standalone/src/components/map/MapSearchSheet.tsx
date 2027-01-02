/**
 * MapSearchSheet — §27 Search.
 *
 * Spec §27 lists nine searchable things — Places, Events, Trips, Users,
 * Buddies, Hidden Gems, Areas, Hashtags, Saved items — and one behavioural
 * rule: "Geographic results should center or frame the relevant map object."
 *
 * That rule is the reason this is a map surface rather than a link list. Every
 * result renders, but only some can move the camera, and the difference is
 * shown rather than hidden: a result the map cannot place is marked, so tapping
 * it navigating instead of flying is expected rather than a bug.
 *
 * The sheet owns no decisions. Grouping and ordering come from
 * `mapSearchModel.groupResults` (group order is §27's own list, deliberately
 * NOT relevance-ranked, so the sections do not reshuffle on every keystroke),
 * translation comes from `searchAdapter`, and framing comes from `frameFor`.
 *
 * Dark-mode-first (§4) via the shared map-chrome palette.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  Pressable,
  TextInput,
  ScrollView,
  ActivityIndicator,
  StyleSheet,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Bookmark, CalendarDays, CircleAlert, Hash, Landmark, MapPin, Plane, Search as SearchIcon, Shapes, Sparkles, User, Users, X as XIcon, type LucideIcon } from 'lucide-react-native';
import { mapChrome } from '../../theme/mapChrome.ts';
import { avatar, space, radius } from '../../theme/tokens.ts';
import { displayWidth } from '../../theme/brand.ts';
import { TiltHeading } from '../ui/TiltHeading.tsx';
import { mapInk, mapLook } from './mapLook.ts'; import { MapSheetLabel, MapSheetMessage, mapSheet } from './MapSheetParts.tsx';
import { postSearchSignal } from '../../services/discovery.ts';
import { requestMapSearchPage } from '../../platform/input-assistance/services/inputAssistance.ts';
import { createInputRequestScheduler, type InputRequest } from '../../platform/input-assistance/services/inputRequestScheduler.ts';
import { useInputAccountEpoch } from '../../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { currentDiscoveryScope } from '../../services/discoveryViewerScope.ts';
import { SEARCH_PARTIAL_NOTICE } from '../../services/discoveryCoverageNotice.ts';
import { toMapSearchResults } from '../../features/map/search/searchAdapter.ts'; import { errorCopy } from '../../lib/errorCopy.ts';
import {
  frameFor,
  groupResults,
  isGeographic,
  type MapCameraFrame,
  type MapSearchResult,
} from '../../features/map/search/mapSearchModel.ts'; import { spokenValue } from '../../lib/spokenValue.ts';

/** How long after the last keystroke a query is issued. */
const DEBOUNCE_MS = 300;
/** Shorter than this and the result set is noise, not a search. */
const MIN_QUERY_LENGTH = 2;

/**
 * A REFUSAL IS NOT AN EMPTY RESULT, and this sheet is where that distinction
 * either reaches a person or dies.
 *
 * `GET /discovery/search` answers an internal failure with HTTP **200** and a
 * `refusal` key naming what broke (`routes/discoverySearch.ts` sends
 * `transient_db`/`search_failed` and `transient_db`/`visibility_state_unreadable`
 * that way). `searchUnified` parses it and returns it on the SUCCESS arm —
 * correctly, because the request did succeed; the ANSWER is "we did not look".
 *
 * So `res.ok` is TRUE for a refused search, and branching on `res.ok` alone put
 * `results: []` through the empty state and told the person
 * *"Nothing matched …"* — a settled answer to a retryable failure, and the one
 * thing the owner ruling recorded at the top of `services/discovery.ts`
 * explicitly forbids ("A distinguishable response body alone is insufficient if
 * consumers still treat it as successful empty data").
 *
 * Three cases, kept apart because they have different right answers:
 *
 *   coverage "nothing"  nothing was searched. Suppress the empty state — there
 *                       is no "no results" fact to report — and say so.
 *   coverage "partial"  some of it WAS searched and those hits are real. Keep
 *                       them; discarding them is the opposite defect. Say the
 *                       answer is incomplete.
 *   saved lane only     §27's ninth heading is fetched separately and is
 *                       viewer-scoped. "We could not read your saves" and "none
 *                       of your saves matched" are different facts; the sheet
 *                       used to show only the second. The other eight headings
 *                       still answer — that part is the owner decision recorded
 *                       in `run` below and is not reversed here.
 */
interface SearchNotice {
  text: string;
  /** True when NOTHING was served, so "Nothing matched" would be a fabrication. */
  nothingServed: boolean;
}

const NOTICE_ALL_REFUSED =
  'Search couldn’t be run just now. This is not an empty result. Try again in a moment.';
const NOTICE_PARTIAL = SEARCH_PARTIAL_NOTICE; // census-discovery §80: the ratified wording's one home
const NOTICE_SAVED_REFUSED =
  'Your saved items couldn’t be read, so they are missing from these results.';
/**
 * The saved shelf answered, but not from everything it is made of.
 *
 * Saves land in TWO tables — the wishlist and the Discovery bookmark — written
 * by two paths that never write each other's, so one can fail while the other
 * answers. The server used to serve the survivor's rows with no `refusal` at
 * all, and this sheet showed them under "Saved items" as if that were the whole
 * shelf. A person looking at their OWN saves and not finding one they made is
 * not looking at a search result; they are looking at a wrong answer they have
 * no way to identify. Distinct from NOTICE_SAVED_REFUSED because the facts are
 * different: there, none of the shelf was read; here, some of it was, and what
 * is on screen is real.
 */
const NOTICE_SAVED_PARTIAL =
  'Some of your saved items couldn’t be loaded, so this list may be missing a few.';

/** The sign of each kind of result. */
const RESULT_SIGN: Record<MapSearchResult['type'], LucideIcon> = {
  place: Landmark, event: CalendarDays, trip: Plane, user: User, buddy: Users, hidden_gem: Sparkles, area: Shapes, hashtag: Hash, saved: Bookmark,
};

/** Join the lane notices into one line, dropping the absent ones. */
function noticeFor(
  allRefusedEverything: boolean,
  allPartial: boolean,
  savedFailed: boolean,
  savedPartial: boolean,
): SearchNotice | null {
  const parts = [
    allRefusedEverything ? NOTICE_ALL_REFUSED : allPartial ? NOTICE_PARTIAL : null,
    // `savedFailed` wins when both are somehow set: "none of it was read" is the
    // stronger and more urgent statement, and stacking both would say two
    // different things about one shelf in one line.
    savedFailed ? NOTICE_SAVED_REFUSED : savedPartial ? NOTICE_SAVED_PARTIAL : null,
  ].filter((p): p is string => p !== null);
  if (parts.length === 0) return null;
  return { text: parts.join(' '), nothingServed: allRefusedEverything };
}

export interface MapSearchSheetProps {
  visible: boolean;
  onClose: () => void;
  /** Where to search around. Absent is fine — the server ranks without it. */
  lat?: number | null;
  lng?: number | null;
  city?: string | null;
  /**
   * A result was chosen. `frame` is `{ kind: 'none' }` when the result has no
   * geometry — the caller must NOT move the camera in that case.
   */
  onSelect: (result: MapSearchResult, frame: MapCameraFrame) => void;
}

export function MapSearchSheet({
  visible,
  onClose,
  lat,
  lng,
  city,
  onSelect,
}: MapSearchSheetProps) {
  const insets = useSafeAreaInsets(), { width, fontScale } = useWindowDimensions();
  const accountEpoch = useInputAccountEpoch();
  const renderedEpoch = useRef(accountEpoch);
  const scopeCurrent = renderedEpoch.current === accountEpoch;
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<MapSearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Set when the server REFUSED rather than failed. See `SearchNotice`. */
  const [notice, setNotice] = useState<SearchNotice | null>(null); const [tooShort, setTooShort] = useState(false); // §80: nothing searchable yet

  const schedulerRef = useRef(createInputRequestScheduler());

  const run = useCallback(
    async (q: string, request: InputRequest) => {
      if (q.trim().length < MIN_QUERY_LENGTH) {
        setResults([]);
        setError(null);
        setNotice(null);
        setLoading(false);
        return;
      }
      setLoading(true);
      const opts = {
        lat: lat ?? undefined,
        lng: lng ?? undefined,
        city: city ?? undefined,
      };
      // ONE REQUEST, TO THE SHARED PLATFORM (census-discovery §80, A08 reason 3,
      // register D-W10-S1-5). This sheet used to be its own engine: two
      // `GET /discovery/search` requests per keystroke, `type=all` and §27's
      // ninth heading `type=saved` (viewer-scoped, and deliberately absent from
      // the `all` fan-out that also feeds the app's one global search). It is
      // now the `map.search` field of the input gateway's `global_search`
      // context, which serves it as a SEARCH PAGE: the same two lanes, read by
      // the same platform searchers behind the same eligibility reads and the
      // same §24 protected-zone pass, and each lane's coverage on the envelope
      // — `refusal` for the fan-out, `savedRefusal` for the saved heading. The
      // notices below are unchanged because the facts they read are unchanged.
      const res = await requestMapSearchPage(q, opts, request.signal).catch(() => null);
      // A stale response must not replace a newer one.
      if (!request.isCurrent()) return;
      setLoading(false);
      if (!res || !res.ok) {
        setError(res && !res.ok ? res.error : 'Search failed');
        setResults([]);
        setNotice(null);
        return;
      }
      setError(null); const tooShortNow = !!res.tooShort || res.refusal?.class === 'validation'; setTooShort(tooShortNow); if (tooShortNow) { setNotice(null); setResults([]); return; } // §80: a validation refusal is not-enough-to-search, not an outage
      // The person searched, whatever the server could read — the same Compass
      // intent signal `searchUnified` sent, once per answered query now that the
      // query is one request rather than two.
      postSearchSignal(q, { city: city ?? null });

      // A 200 CAN STILL BE A REFUSAL — see the SearchNotice block above. These
      // two booleans are the whole difference between "nothing matched" and
      // "nothing was searched", and they must be read off the page's coverage
      // because a refused page is still a successful request.
      const allRefusal = res.refusal;
      const allRefusedEverything = allRefusal?.coverage === 'nothing';
      const allPartial = allRefusal?.coverage === 'partial';

      // The saved lane failing is NOT a search failure — the rest of §27 is
      // still a usable answer, and an error banner over eight good headings
      // because the ninth was unreachable would be the worse outcome. What it
      // IS, since 2026-09-14, is a fact the person has to be told: without the
      // notice below, an unreadable save set and an empty one are the same
      // screen. Its own refusal says which.
      const savedFailed = res.savedRefusal?.coverage === 'nothing';
      // The saved shelf can also be INCOMPLETE: one of its two source tables
      // unreadable while the other answers. Its rows are real and are kept, and
      // the person is told the list may be short.
      const savedPartial = !savedFailed && res.savedRefusal?.coverage === 'partial';

      setNotice(noticeFor(allRefusedEverything, allPartial, savedFailed, savedPartial));
      // A `coverage: "nothing"` lane carries no served results, so there is
      // nothing to keep from it — the fan-out's refusal empties the page, the
      // saved lane's drops only its own heading; `partial` rows are kept.
      setResults(
        allRefusedEverything
          ? []
          : toMapSearchResults(savedFailed ? res.results.filter((r) => r.type !== 'saved') : res.results),
      );
    },
    [lat, lng, city],
  );

  const scheduleSearch = useCallback((delayMs: number) => {
    const scheduler = schedulerRef.current;
    scheduler.cancel();
    renderedEpoch.current = accountEpoch;
    setResults([]);
    setError(null);
    setNotice(null);
    setTooShort(false);
    const searchable = visible && query.trim().length >= MIN_QUERY_LENGTH;
    setLoading(searchable);
    if (searchable) scheduler.schedule((request) => void run(query, request), delayMs);
  }, [query, visible, run, accountEpoch]);

  useEffect(() => {
    scheduleSearch(DEBOUNCE_MS);
    return schedulerRef.current.cancel;
  }, [scheduleSearch]);

  // Reset on close so reopening is not haunted by the last search.
  useEffect(() => {
    if (!visible) {
      setQuery('');
      setResults([]);
      setError(null);
      setNotice(null);
    }
  }, [visible]);

  const groups = useMemo(
    // preferGeographic sinks results the map cannot place, so a search from a
    // MAP surface leads with what it can actually show. Group ORDER stays §27's
    // fixed list — only the order within a group moves.
    () => groupResults(scopeCurrent ? results : [], { preferGeographic: true }),
    [results, scopeCurrent],
  );

  if (!visible) return null;

  // The city's name on one line, whatever its length and the size of the text.
  const startSize = Math.round(Math.min(56, Math.max(28, (Math.min(width, 560) - 60) / Math.max(5, displayWidth(city || 'map')))) / Math.max(1, fontScale / 1.1));

  return (
    <View style={[styles.sheet, { paddingTop: insets.top + space.sm }]}>
      <View style={styles.searchRow}>
        <SearchIcon size={20} color={mapInk.words} strokeWidth={2.4} />
        <TextInput
          style={styles.input}
          value={query}
          onChangeText={setQuery}
          placeholder="Places, events, people, areas, #tags"
          placeholderTextColor={mapInk.quiet}
          autoFocus
          returnKeyType="search"
          onSubmitEditing={() => scheduleSearch(0)}
          accessibilityLabel="Search the map"
        />
        {loading ? <ActivityIndicator size="small" color={mapInk.words} /> : null}
        <Pressable
          style={({ pressed }) => [styles.close, pressed && mapLook.pressed]}
          onPress={onClose}
          hitSlop={{ top: 8, bottom: 8, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel="Close search"
        >
          <XIcon size={20} color={mapInk.words} strokeWidth={2.4} />
        </Pressable>
      </View>

      <ScrollView style={styles.list} contentContainerStyle={{ paddingBottom: insets.bottom + 24 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        {/* Nothing asked yet: where it looks, and for what. */}
        {!query.trim() && !loading && !groups.length && !error && !notice ? (
          <View style={styles.start}>
            <TiltHeading lead={city ? 'Find it in' : 'Find it on the'} accent={city || 'map'} size={startSize} color={mapInk.words} />
            <Text style={mapSheet.text}>Places, events, people, areas and #tags.</Text>
          </View>
        ) : null}
        {scopeCurrent && error ? <MapSheetMessage style={styles.message} failed icon={CircleAlert} title={errorCopy(error, 'The search did not work. Please try again.')} /> : null}

        {scopeCurrent && !error && notice ? (
          <Text style={styles.note} accessibilityLabel={notice.text}>
            {notice.text}
          </Text>
        ) : null}

        {/* `notice.nothingServed` is the guard that matters: with it absent,
            a refused search falls through to "Nothing matched", which claims a
            result set the server never produced. */}
        {scopeCurrent && !error &&
        !loading &&
        !notice?.nothingServed && !tooShort &&
        query.trim().length >= MIN_QUERY_LENGTH &&
        groups.length === 0 ? (
          <MapSheetMessage style={styles.message} icon={SearchIcon} title={`Nothing matched “${query.trim()}”.`} />
        ) : null}

        {groups.map((group) => (
          <View key={group.type} style={styles.group}>
            <MapSheetLabel style={styles.groupLabel}>{group.label}</MapSheetLabel>
            {group.results.map((r) => {
              const geographic = isGeographic(r), Sign = RESULT_SIGN[r.type] ?? MapPin;
              return (
                <Pressable
                  key={`${r.type}:${r.id}`}
                  style={({ pressed }) => [styles.row, pressed && mapLook.pressed]}
                  onPress={() => { if (currentDiscoveryScope().epoch === accountEpoch) onSelect(r, frameFor(r)); }}
                  accessibilityRole="button"
                  accessibilityLabel={
                    geographic ? `${r.title}, show on map` : `${r.title}, open details`
                  } accessibilityValue={spokenValue(r.subtitle)}
                >
                  <View style={styles.sign}><Sign size={20} color={mapInk.words} strokeWidth={2.2} /></View>
                  <View style={styles.rowText}>
                    <Text style={styles.rowTitle} numberOfLines={2}>
                      {r.title}
                    </Text>
                    {r.subtitle ? (
                      <Text style={styles.rowSubtitle} numberOfLines={1}>
                        {r.subtitle}
                      </Text>
                    ) : null}
                  </View>
                  {/* The pin is the honest signal that this one can move the
                      camera. Its absence is not a missing icon — it means the
                      result has no geometry and tapping will navigate instead. */}
                  {geographic ? (
                    <MapPin size={19} color={mapInk.accent} strokeWidth={2.3} />
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: mapChrome.surface,
    paddingHorizontal: 12,
    zIndex: 40,
  },
  // Where the field of the map stands, and as large as that.
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 52,
    paddingLeft: 17,
    paddingRight: 6,
    borderRadius: radius.pill,
    backgroundColor: mapChrome.surfaceInset,
  },
  input: {
    flex: 1,
    minWidth: 0,
    minHeight: 50,
    color: mapInk.words,
    fontSize: 17,
    fontWeight: '600',
    letterSpacing: -0.35,
  },
  close: { width: avatar.s40, height: avatar.s40, borderRadius: avatar.s40 / 2, backgroundColor: '#323B45', alignItems: 'center', justifyContent: 'center' },
  list: { marginTop: 6 },
  start: { paddingHorizontal: 8, paddingTop: 34, gap: 10 },
  message: { paddingHorizontal: 8, paddingTop: 30 },
  group: { marginBottom: 6 },
  groupLabel: { paddingHorizontal: 8, paddingBottom: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 13, minHeight: 64, paddingHorizontal: 8, paddingVertical: 8 },
  sign: { width: avatar.s46, height: avatar.s46, borderRadius: 16, backgroundColor: mapChrome.surfaceInset, alignItems: 'center', justifyContent: 'center' },
  rowText: { flex: 1 },
  rowTitle: { fontSize: 17, lineHeight: 21, fontWeight: '700', letterSpacing: -0.4, color: mapInk.words },
  rowSubtitle: { fontSize: 14, lineHeight: 19, letterSpacing: -0.1, color: mapInk.quiet },
  note: { ...mapSheet.text, fontWeight: '600', color: mapInk.words, marginTop: 14, paddingHorizontal: 16, paddingVertical: 12, borderRadius: 18, backgroundColor: mapChrome.surfaceRaised, overflow: 'hidden' },
});

export default MapSearchSheet;
