import { EventMenuFlatList, EventMenuScrollView } from '../src/features/eventMenu/EventMenuScrollView.tsx';
import {VisibleRecommendation} from '../src/components/discovery/VisibleRecommendation.tsx';
import { tripSearchType, useTripSearchMinute } from '../src/hooks/useTripSearchMinute.ts';
import { RoamMediaMatches } from '../src/features/roam/RoamMediaMatches';
import { usePrivateSurfaceKey } from '../src/hooks/usePrivateSurfaceKey.ts'; import { useOnScreen } from '../src/hooks/useIsOnScreen.ts';
import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  View, Text, TextInput, Pressable, StyleSheet,
  ActivityIndicator, ScrollView,
} from 'react-native';
import { KeyboardSafeScrollView } from '../src/components/ui/KeyboardSafeView';
import { useLocalSearchParams, router } from 'expo-router';
import { Search, X, Clock, Zap, MapPin, AlertCircle, Sparkles, PlusCircle } from 'lucide-react-native';
import { ScreenHeader } from '../src/components/ScreenHeader';
import { SearchResultCard } from '../src/components/search/SearchResultCard';
import {
  searchUnified,
  getSearchHistory,
  saveSearchHistory,
  clearSearchHistory,
} from '../src/services/discovery';
import type { UnifiedSearchResult, SearchHistoryEntry } from '../src/services/discovery';
import { fetchCompassRecommendations } from '../src/services/compass';
import type { CompassRecommendation } from '../src/services/compass';
import { CompassTravelerRow } from '../src/components/compass/CompassTravelerRow';
import { useActiveLocation } from '../src/hooks/useActiveLocation';
import { parseSearchIntent, intentSummary } from '../src/lib/compassIntent';
import { SearchSuggestionsPanel } from '../src/components/search/SearchSuggestionsPanel'; import { SEARCH_PARTIAL_NOTICE } from '../src/services/discoveryCoverageNotice';
import { useGlobalSearchSuggestions } from '../src/hooks/useGlobalSearchSuggestions';
import { getSubmitQuery } from '../src/platform/input-assistance/search/globalSearch';
import { getAddToTripTarget, getOpenCompassTarget, getOpenOnMapTarget, getTripActionTarget, type TripActionTarget } from '../src/platform/input-assistance/search/smartActions'; import { TripInvitePickerSheet } from '../src/features/passport/TripInvitePickerSheet'; import { TripReorderPickerSheet } from '../src/platform/input-assistance/search/TripReorderPickerSheet'; import { useSession } from '../src/context/SessionContext'; // G135
import { emitActionCompleted } from '../src/platform/input-assistance/services/inputTelemetry';
import { resolveFieldPolicy } from '../src/platform/input-assistance/contexts/fieldRegistry';
import { SEARCH_FIELD_IDS } from '../src/platform/input-assistance/search/searchFields';
import type { InputSuggestion } from '../src/platform/input-assistance/types/inputSuggestion';
import { TripWishlistPicker, type AddToTripPayload } from '../src/components/discovery/TripWishlistPicker';
import { usePlainBottomInset } from '../src/hooks/useBottomInset';
import { resolveRoute, taxonomySearchTerm } from '../src/components/search/searchNav';
import { color, space, radius, type as t } from '../src/theme/tokens'; import { errorCopy } from '../src/lib/errorCopy.ts'; import { searchWords, shownSearch } from '../src/components/search/searchWords'; import { codeText, tr } from '../src/i18n/index.ts';

type TabKey = 'all' | 'travelers' | 'events' | 'trips' | 'places' | 'hashtags';

const TABS: { key: TabKey; label: string }[] = [
  { key: 'all', label: tr('common.all') },
  { key: 'travelers', label: tr('discovery.travelers') },
  { key: 'events', label: tr('discovery.events') },
  { key: 'trips', label: tr('discovery.trips') },
  { key: 'places', label: tr('discovery.places') },
  { key: 'hashtags', label: tr('discovery.hashtags') },
];

const VALID_TAB_KEYS = new Set<string>(TABS.map((tb) => tb.key));

const RECOVERY_CHIPS_BASE = [ // searched in English, shown by shownSearch()
  'beach events',
  'hiking spots',
  'food & restaurants',
  'weekend activities',
];

// ── Follow-up filter chips ─────────────────────────────────────────────────────
// params are forwarded to searchUnified as intentParams (server-side application).

interface FollowUpChip {
  key: string;
  label: string;
  /** Extra intent params sent to the backend when this chip is active. */
  params: Record<string, string>;
  /** If set, switch the active tab to this value instead of sending params. */
  switchTab?: TabKey;
}

const FOLLOW_UP_CHIPS: FollowUpChip[] = [
  { key: 'verified',  label: tr('discovery.onlyVerified'),      params: { intentSafety: 'true' } },
  { key: 'social',    label: tr('discovery.moreSocial'),         params: { intentSocial: 'group' } },
  { key: 'tonight',   label: tr('discovery.tonightOnly'),        params: { intentTime: 'tonight' } },
  { key: 'solo',      label: tr('discovery.goodForSolo'),       params: { intentSocial: 'solo' } },
  { key: 'cheaper',   label: tr('discovery.cheaperOptions'),     params: { intentBudget: 'budget' } },
  { key: 'buddies',   label: tr('discovery.showMeBuddies'),     params: {}, switchTab: 'travelers' },
];

// Build the merged intentParams for a given detectedIntent + active chips
function buildIntentParams(
  intent: ReturnType<typeof parseSearchIntent>,
  activeChips: Set<string>,
): Record<string, string> {
  const p: Record<string, string> = {};
  if (intent.category)     p.intentCategory    = intent.category;
  if (intent.social)       p.intentSocial      = intent.social;
  if (intent.safetyBoost)  p.intentSafety      = 'true';
  if (intent.locationHint) p.intentLocationHint = intent.locationHint;

  for (const chipKey of activeChips) {
    const chip = FOLLOW_UP_CHIPS.find((c) => c.key === chipKey);
    if (chip) Object.assign(p, chip.params);
  }
  return p;
}

export default function SearchScreen() {
  const scope = usePrivateSurfaceKey();
  const initialScope = useRef(scope);
  const params = useLocalSearchParams<{ q?: string; type?: string }>();
  // A deep link belongs to its initial audience. Never re-submit a private
  // search under the next account, including history and Compass signals.
  const initial = initialScope.current === scope;
  const previousScope = useRef(scope); const inFront = useOnScreen(); // router.setParams changes the page in front, so a covered one waits
  useEffect(() => {
    if (previousScope.current !== scope && params.q) { if (!inFront) return; router.setParams({ q: undefined, type: undefined }); }
    previousScope.current = scope;
  }, [scope, params.q, inFront]);
  return <SearchForViewer key={scope} params={initial ? params : {}} />;
}

function SearchForViewer({ params }: { params: { q?: string; type?: string } }) {
  const plainInset = usePlainBottomInset();
  const { locationState, requestLocation } = useActiveLocation();

  const [query, setQuery] = useState(params.q ?? ''); const [typed, setTyped] = useState(''); // `query` is what is searched; the field shows what was typed, or the label of a ready-made search
  const [activeTab, setActiveTab] = useState<TabKey>(
    VALID_TAB_KEYS.has(params.type ?? '') ? (params.type as TabKey) : 'all',
  );
  // suggest vs results mode: typing shows live grouped suggestions; a full
  // search runs only after an explicit submit (return key, "Search for" row,
  // tab tap, recent-search tap, or deep link ?q=). Typing again after a
  // submit returns to suggest mode.
  const [submitted, setSubmitted] = useState(!!params.q);

  const [results, setResults] = useState<UnifiedSearchResult[]>([]);
  const searchMinute = useTripSearchMinute(results.some(row=>tripSearchType(row.type)));
  const checkedMinute = useRef(searchMinute);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [searched, setSearched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // `refusal.coverage === 'partial'` on the last first-page response: some of
  // the fan-out's sources answered and at least one could not be read. The rows
  // that came back are real; what is missing behind these names is UNKNOWN, not
  // absent — so the empty state below may not speak for it.
  const [partialSources, setPartialSources] = useState<string[] | null>(null);
  const [timeLabel, setTimeLabel] = useState<string | null>(null);

  // ── Intent state ────────────────────────────────────────────────────────────
  const [detectedIntent, setDetectedIntent] = useState<ReturnType<typeof parseSearchIntent>>({});

  // ── Compass no-results fallback state ───────────────────────────────────────
  const [compassFallback, setCompassFallback] = useState<CompassRecommendation[]>([]);
  const [compassFallbackLoading, setCompassFallbackLoading] = useState(false);

  // ── Active follow-up chips — reset when query or tab changes ───────────────
  const [activeChips, setActiveChips] = useState<Set<string>>(new Set());

  const [recentSearches, setRecentSearches] = useState<SearchHistoryEntry[]>([]);
  const [historyLoaded, setHistoryLoaded] = useState(false);

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputRef = useRef<TextInput>(null);
  const activeQueryRef = useRef('');
  const activeTabRef = useRef<TabKey>('all');

  const locationGranted = locationState.permissionStatus === 'granted';

  const userCoords = useMemo(() => {
    if (locationGranted && locationState.coords) {
      return {
        lat: locationState.coords.lat,
        lng: locationState.coords.lng,
        city: (locationState as any).place?.city ?? undefined,
      };
    }
    return undefined;
  }, [locationGranted, locationState]);

  const tz = useMemo(() => {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return undefined; }
  }, []);

  // Live typeahead — active only in suggest mode with a viable query.
  // Routes through the P1 gateway (`global_search`) additively: gateway rows are
  // shown when available, else it degrades to the proven legacy typeahead.
  const suggestActive = !submitted && query.trim().length >= 2;
  const {
    groups: suggestGroups, actionSuggestions, loading: suggestLoading, recordPick,
    // `coverage: 'nothing'` — the suggest read was refused, not empty. Carried
    // to the panel so it does not print "no quick matches" on the server's
    // behalf when the server never reached the table.
    refused: suggestRefused, incomplete: suggestIncomplete, // §80 (DV-83): a partial typeahead is said, not passed off as whole
  } = useGlobalSearchSuggestions(query, {
    lat: userCoords?.lat,
    lng: userCoords?.lng,
    city: userCoords?.city,
    tz,
    surface: 'search',
    enabled: suggestActive,
  });

  useEffect(() => {
    let alive = true;
    getSearchHistory(10).then((history) => {
      if (!alive) return;
      setRecentSearches(history);
      setHistoryLoaded(true);
    });
    return () => { alive = false; };
  }, []);

  /**
   * runSearch — fires the search and handles state updates.
   * @param q        Trimmed search query
   * @param tab      Active tab
   * @param cursor   Pagination cursor (first page when null/undefined)
   * @param intentOverride  Override intentParams (e.g. when a chip is toggled)
   */
  const runSearch = useCallback(async (
    q: string,
    tab: TabKey,
    cursor?: string | null,
    intentOverride?: Record<string, string>,
  ) => {
    const trimmed = q.trim();
    const isFirstPage = !cursor;

    if (isFirstPage) {
      setLoading(true);
      setError(null);
      setPartialSources(null);
      setTimeLabel(null);
      setSearched(true);
      setCompassFallback([]);
      activeQueryRef.current = trimmed;
      activeTabRef.current = tab;
    } else {
      setLoadingMore(true);
    }

    try {
      // Compute intentParams from the current parsed intent + active chips
      // intentOverride is used when chips trigger a re-query so the caller
      // can pass the just-updated chip set before React re-render flushes it.
      const currentIntent = intentOverride !== undefined
        ? intentOverride
        : buildIntentParams(parseSearchIntent(trimmed), activeChips);

      const res = await searchUnified(trimmed, tab, cursor, {
        ...userCoords,
        tz,
        intentParams: Object.keys(currentIntent).length > 0 ? currentIntent : undefined,
      });

      if (trimmed !== activeQueryRef.current || tab !== activeTabRef.current) return;

      if (!res.ok) {
        if (isFirstPage) setError(errorCopy(res.error, tr('discovery.theSearchDidNotWork')));
        return;
      }

      // A REFUSAL IS NOT AN EMPTY RESULT SET, and this screen is the one the
      // refusal envelope was built for. `coverage: "nothing"` means the server
      // did not read the sources: it arrives as `ok: true` with `results: []`,
      // byte-identical to a query that genuinely matched nothing.
      //
      // Taken as empty it did TWO things, not one. The empty state SAID nothing
      // matched. The Compass fallback below then ACTED on that claim — a second
      // network call and a section of screen offering alternatives to a question
      // nobody answered.
      //
      // The honest destination already exists in this component: the `error`
      // branch, with its "Tap to retry" affordance, which is what a transport
      // failure gets. A refusal is a failure that succeeded in transport, so it
      // belongs there. `partial` is deliberately NOT routed here — the rows it
      // carries are real, and showing them beats refusing them.
      if (res.data.refusal?.coverage === 'nothing') {
        if (isFirstPage) {
          setError(tr('discovery.searchUnavailableRightNowNothingSearched'));
        }
        return;
      }

      const { results: newRows, nextCursor: newCursor, timeLabel: label } = res.data;

      if (isFirstPage) {
        setResults(newRows);
        // Kept whether or not rows came back. With rows it qualifies them; with
        // none it is the only thing standing between a failed source and the
        // empty state's claim that nothing matched.
        setPartialSources(
          res.data.refusal?.coverage === 'partial'
            ? (res.data.refusal.failedSources ?? [])
            : null,
        );
        setTimeLabel(label ?? null);

        if (newRows.length > 0) {
          const tempId = `local-${Date.now()}`;
          const newEntry: SearchHistoryEntry = {
            id: tempId,
            query: trimmed,
            search_type: tab,
            searched_at: new Date().toISOString(),
          };
          setRecentSearches((prev) => {
            const deduped = prev.filter(
              (r) => !(r.query === trimmed && r.search_type === tab),
            );
            return [newEntry, ...deduped].slice(0, 10);
          });
          saveSearchHistory(trimmed, tab).then((serverId) => {
            if (serverId) {
              setRecentSearches((prev) =>
                prev.map((r) => r.id === tempId ? { ...r, id: serverId } : r),
              );
            }
          }).catch(() => {});
        } else {
          // No results for any query — always fire Compass fallback regardless of active intent/chips
          const intent = parseSearchIntent(trimmed);
          setCompassFallbackLoading(true);
          fetchCompassRecommendations({
            surface: 'search',
            q: trimmed,
            city: intent.locationHint ?? undefined, // Compass decides whether it may use the device city.
            limit: 6,
          }).then((cr) => {
            if (trimmed !== activeQueryRef.current) return;
            setCompassFallback(cr.ok && cr.data ? cr.data.recommendations : []);
          }).catch(() => {}).finally(() => {
            setCompassFallbackLoading(false);
          });
        }
      } else {
        setResults((prev) => {
          const seen = new Set(prev.map((r) => `${r.type}:${r.id}`));
          return [...prev, ...newRows.filter((r) => !seen.has(`${r.type}:${r.id}`))];
        });
      }
      setNextCursor(newCursor);
    } catch {
      if (isFirstPage) setError(tr('discovery.somethingWentWrongTapRetry'));
    } finally {
      if (isFirstPage) setLoading(false);
      else setLoadingMore(false);
    }
  }, [userCoords, tz, activeChips]);

  // Debounce search trigger when query or tab changes
  useEffect(() => {
    if (checkedMinute.current === searchMinute) return;
    checkedMinute.current = searchMinute;
    if (!submitted || !results.some(row=>tripSearchType(row.type))) return;
    setResults(previous => previous.filter(row=>!tripSearchType(row.type)));
    void runSearch(query, activeTab, null, buildIntentParams(detectedIntent,activeChips));
  }, [searchMinute, submitted, results, runSearch, query, activeTab, detectedIntent, activeChips]);

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const trimmedLen = query.trim().length;

    if (trimmedLen < 2) {
      setResults([]);
      setNextCursor(null);
      setSearched(false);
      setLoading(false);
      setError(null);
      setTimeLabel(null);
      setDetectedIntent({});
      setCompassFallback([]);
      setActiveChips(new Set());
      return;
    }

    // Suggest mode: the typeahead hook owns fetching; still parse intent so
    // the "Compass understood" pill assists while the user types.
    if (!submitted) {
      setLoading(false);
      setSearched(false);
      setError(null);
      setDetectedIntent(parseSearchIntent(query));
      setActiveChips(new Set());
      return;
    }

    // Parse intent immediately (synchronous — shows pill without delay)
    const intent = parseSearchIntent(query);
    setDetectedIntent(intent);
    // Reset chips when query changes
    setActiveChips(new Set());

    setLoading(true);
    debounceRef.current = setTimeout(() => {
      router.setParams({ q: query.trim(), type: activeTab });
      runSearch(query, activeTab, null, buildIntentParams(intent, new Set()));
    }, 300);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, activeTab, submitted]);

  function handleTabChange(tab: TabKey) {
    setActiveTab(tab);
    setSubmitted(true); // tab tap while suggesting = run the full search scoped to it
    setResults([]);
    setNextCursor(null);
    setSearched(false);
    setError(null);
    setTimeLabel(null);
    setCompassFallback([]);
    setActiveChips(new Set());
  }

  function clearQuery() {
    setQuery('');
    setSubmitted(false);
    activeQueryRef.current = ''; // invalidate in-flight search responses
    setResults([]);
    setNextCursor(null);
    setSearched(false);
    setError(null);
    setTimeLabel(null);
    setDetectedIntent({});
    setCompassFallback([]);
    setActiveChips(new Set());
    inputRef.current?.focus();
  }

  function handleQueryChange(text: string) {
    setQuery(searchWords(text)); setTyped(text);
    setSubmitted(false);
    // Invalidate any in-flight full search: its response guard compares
    // against activeQueryRef, so blanking it prevents a superseded request
    // from committing stale results/history while we're back in suggest mode.
    activeQueryRef.current = '';
  }

  const submitSearch = useCallback((q: string, tab?: TabKey) => {
    const trimmed = q.trim();
    if (trimmed.length < 2) return;
    if (tab) setActiveTab(tab);
    setQuery(trimmed);
    setSubmitted(true);
  }, []);

  function handlePickRecent(entry: SearchHistoryEntry) {
    const tab = VALID_TAB_KEYS.has(entry.search_type) ? (entry.search_type as TabKey) : 'all';
    submitSearch(entry.query, tab);
  }

  // Tapping a suggestion navigates straight to the entity. The typed query
  // is saved to history (fire-and-forget) so it shows up under Recent.
  function handleSuggestionPick(result: UnifiedSearchResult) {
    const trimmed = query.trim();
    // §35 — an explicit accept feeds this user's own selection memory (Phase 8).
    // Fire-and-forget + fail-soft, and a no-op for a legacy-typeahead row, so it
    // can never block or change the navigation below.
    recordPick(result);
    if (trimmed.length >= 2) {
      saveSearchHistory(trimmed, 'all').then((serverId) => {
        if (!serverId) return;
        setRecentSearches((prev) => {
          const deduped = prev.filter((r) => !(r.query === trimmed && r.search_type === 'all'));
          const entry: SearchHistoryEntry = {
            id: serverId, query: trimmed, search_type: 'all',
            searched_at: new Date().toISOString(),
          };
          return [entry, ...deduped].slice(0, 10);
        });
      }).catch(() => {/* non-fatal */});
    }
    // Query-completion rows ("SEARCH FOR …", §13/§43 submit_search) carry the
    // search text to run; entity rows route via the shared resolveRoute (§43).
    const submitQuery = getSubmitQuery(result);
    if (submitQuery) {
      submitSearch(submitQuery);
      return;
    }
    const route = resolveRoute(result); const term = taxonomySearchTerm(result); // a language / interest / vibe row is a search for that word — run it here, not on a new search screen
    if (route && !term) {
      router.push(route as any);
    } else {
      submitSearch(term ?? trimmed);
    }
  }

  // §21 smart-action dispatch. An action chip PROPOSES; the write happens behind
  // the target flow's own authorization (§47). `add_to_trip` opens the existing
  // propose-only trip picker (user confirms which trip). Unknown/unhandled
  // actions are a no-op — the chip lane already filters to dispatchable actions,
  // so this never renders a dead chip and never throws.
  const [addToTripPayload, setAddToTripPayload] = useState<AddToTripPayload | null>(null); const [tripAction, setTripAction] = useState<TripActionTarget | null>(null); const { userId: viewerId } = useSession(); // §21 G135 Trip actions

  /**
   * §44 `action_completed` for the one dispatchable §21 action this screen owns.
   *
   * The field is `discovery.search` on `global_search` — the same registration
   * `useGlobalSearchSuggestions` serves this screen from, so the event joins the
   * rest of that field's funnel in the serve log rather than arriving under an
   * id nothing else uses. `requestId` is null and honestly so: this screen's
   * hook does not surface the serve id, so the completion cannot yet be joined
   * back to the impression that produced the action row (census G355's other
   * half). A null says that; an invented id would not.
   */
  function emitInputAssistActionCompleted(ok: boolean) {
    const policy = resolveFieldPolicy(SEARCH_FIELD_IDS.globalSearch, 'global_search');
    if (!policy) return;
    emitActionCompleted(
      {
        fieldId: policy.fieldId,
        context: policy.context,
        policy: policy.telemetryPolicy,
        requestId: null,
      },
      'add_to_trip',
      ok,
    );
  }

  function handleSuggestionAction(suggestion: InputSuggestion) {
    // §43 `open_compass` — the server's structured interpretation of what was
    // typed, handed to Compass as the user's OWN question. Until now this row
    // was produced by `semanticIntent.buildCompassStructuredRow` and discarded
    // by every client surface (census G305); `prefillMessage` is the handoff
    // the Compass screen already accepts from Layover's "Ask locals", reused
    // rather than a second mechanism invented beside it.
    const compass = getOpenCompassTarget(suggestion);
    if (compass) {
      router.push({ pathname: '/(tabs)/ai', params: { prefillMessage: compass.prompt } } as any);
      return;
    }
    // §21 "Open Map" (census G134, lead ruling PR-D2-6): the existing open_entity action, destined for the map.
    const onMap = getOpenOnMapTarget(suggestion); if (onMap) { router.push(onMap.route as any); return; } const tripAct = getTripActionTarget(suggestion); if (tripAct) { setTripAction(tripAct); return; } // §21 G135: propose-only — the person picks their own Trip
    const target = getAddToTripTarget(suggestion);
    if (target) {
      setAddToTripPayload({
        id: target.entityId,
        name: target.city,
        category: 'city',
        type: 'city',
        address: target.country,
        // A city destination has no exact point to save — the trip picker
        // stores name/identity only (privacy-safe, §21 propose-only).
        lat: null,
        lng: null,
      });
    }
  }

  function handleLoadMore() {
    if (loadingMore || loading || !nextCursor) return;
    const currentIntent = buildIntentParams(detectedIntent, activeChips);
    runSearch(query, activeTab, nextCursor, currentIntent);
  }

  function handleActionStateChange(source: UnifiedSearchResult, resultId: string, updates: Record<string, boolean>) {
    setResults((prev) =>
      prev.map((r) =>
        r.id === resultId && r.type === source.type && r.recommendationId === source.recommendationId
          ? { ...r, actionState: { ...(r.actionState ?? {}), ...updates } }
          : r,
      ),
    );
  }

  async function handleClearOneHistory(entryId: string) {
    setRecentSearches((prev) => prev.filter((r) => r.id !== entryId));
    await clearSearchHistory(entryId);
  }

  async function handleClearAllHistory() {
    setRecentSearches([]);
    await clearSearchHistory();
  }

  function handleChipToggle(chip: FollowUpChip) {
    // Tab-switch chip — no intent params, just change the tab
    if (chip.switchTab) {
      handleTabChange(chip.switchTab);
      return;
    }

    const nextChips = new Set(activeChips);
    if (nextChips.has(chip.key)) {
      nextChips.delete(chip.key);
    } else {
      nextChips.add(chip.key);
    }
    setActiveChips(nextChips);

    // Re-query the backend with the updated chip set (server-side filtering)
    if (query.trim().length >= 2) {
      const mergedIntent = buildIntentParams(detectedIntent, nextChips);
      runSearch(query, activeTab, null, mergedIntent);
    }
  }

  const showTabs   = query.trim().length >= 2;
  const showEmptyStart = !showTabs;
  const isEmpty    = searched && !loading && !error && results.length === 0;

  const needsLocationForNearby = timeLabel === 'Nearby (enable location)';

  const recoveryChips = useMemo(() => {
    const chips = [...RECOVERY_CHIPS_BASE];
    if (locationGranted) chips.unshift('travelers nearby');
    return chips;
  }, [locationGranted]);

  const compassUnderstood = useMemo(() => intentSummary(detectedIntent), [detectedIntent]);

  return (
    <KeyboardSafeScrollView style={{ backgroundColor: color.paper }}>
      <ScreenHeader title={tr('common.search')} back />

      {/* Search bar */}
      <View style={styles.searchBar}>
        <Search size={16} color={color.mute} />
        <TextInput
          ref={inputRef}
          style={styles.searchInput}
          value={searchWords(typed) === query ? typed : shownSearch(query)}
          onChangeText={handleQueryChange}
          onSubmitEditing={() => submitSearch(query)}
          accessibilityLabel={tr('discovery.searchTravelersTripsEventsPlaces')}
          placeholder={tr('discovery.searchTravelersTripsEventsPlaces2')}
          placeholderTextColor={color.faint}
          autoFocus
          returnKeyType="search"
          autoCapitalize="none"
          autoCorrect={false}
        />
        {query.length > 0 && (
          <Pressable accessibilityRole="button" accessibilityLabel={tr('discovery.clearSearchQuery')} onPress={clearQuery} hitSlop={8}>
            <X size={16} color={color.mute} />
          </Pressable>
        )}
      </View>

      {/* Filter tabs */}
      {showTabs && (
        <ScrollView keyboardShouldPersistTaps="handled"
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.tabScrollView}
          contentContainerStyle={styles.tabRow}
        >
          {TABS.map((tb) => (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: Boolean(activeTab === tb.key) }}
              key={tb.key}
              style={[styles.tab, activeTab === tb.key && styles.tabActive]}
              onPress={() => handleTabChange(tb.key)}
            >
              <Text style={[styles.tabText, activeTab === tb.key && styles.tabTextActive]}>
                {tb.label}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      )}

      {submitted && viewerId && (detectedIntent?.locationHint || userCoords?.city) && activeTab === 'all' && <RoamMediaMatches key={[viewerId, query,detectedIntent?.locationHint || userCoords?.city].join('|')} city={(detectedIntent?.locationHint || userCoords?.city)!} query={query.trim()} />}
      {/* "Compass understood" summary pill */}
      {showTabs && compassUnderstood && !loading && (
        <View style={styles.intentRow}>
          <View style={styles.intentPill}>
            <Sparkles size={10} color={color.signal} />
            <Text style={styles.intentText}>{tr('discovery.compassUnderstood', { compassUnderstood })}</Text>
          </View>
        </View>
      )}

      {/* Time/nearby label pill */}
      {showTabs && timeLabel && !needsLocationForNearby && !compassUnderstood && (
        <View style={styles.timeLabelRow}>
          <View style={styles.timeLabelPill}>
            <Text style={styles.timeLabelText}>{tr('discovery.showing', { timeLabel: codeText(timeLabel) })}</Text>
          </View>
        </View>
      )}

      {/* Location needed banner */}
      {showTabs && needsLocationForNearby && (
        <Pressable style={styles.locationBanner} onPress={requestLocation}>
          <AlertCircle size={14} color={color.warn} />
          <Text style={styles.locationBannerText}>
            {tr('discovery.enableLocationFindNearbyResults')}
          </Text>
          <Text style={styles.locationBannerAction}>{tr('discovery.enable')}</Text>
        </Pressable>
      )}

      {/* PARTIAL COVERAGE — part of the search could not be run, and the rest
          answered. `partialSources` was computed on every first page and then
          read in exactly ONE place: inside the `isEmpty` branch below. With
          rows on screen that branch never runs, so a short list from a
          half-read index was indistinguishable from a complete answer — the
          same fabrication the empty state makes, only quieter, because a list
          implies "this is what there is".

          MapSearchSheet already settled this: its NOTICE_PARTIAL is rendered
          from coverage alone, above the results, with no reference to how many
          rows came back (MapSearchSheet.tsx — NOTICE_PARTIAL / `allPartial`).
          This is that, with its wording, so the two search surfaces say the
          same sentence. Coverage decides, not row count.

          `coverage: "nothing"` does not come through here: it returns before
          `setPartialSources` and lands in the `error` branch, which says the
          stronger thing. The `!error` guard keeps the weaker sentence from
          softening it. */}
      {!suggestActive && !error && partialSources && (
        <View style={styles.partialBanner}>
          <AlertCircle size={14} color={color.warn} />
          <Text style={styles.partialBannerText}>
            {SEARCH_PARTIAL_NOTICE}
          </Text>
        </View>
      )}

      {/* Content area */}
      {suggestActive ? (
        <EventMenuScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1 }}>
          <SearchSuggestionsPanel
            query={query}
            groups={suggestGroups}
            loading={suggestLoading}
            recentSearches={recentSearches}
            onSubmit={submitSearch}
            onPickRecent={handlePickRecent}
            onPickResult={handleSuggestionPick}
            actionSuggestions={actionSuggestions}
            onPickAction={handleSuggestionAction}
            refused={suggestRefused} incomplete={suggestIncomplete}
          />
        </EventMenuScrollView>
      ) : loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={color.signal} />
        </View>
      ) : error ? (
        <Pressable style={styles.center} onPress={() => runSearch(query, activeTab)}>
          <Text style={styles.errorText}>{error}</Text>
          <Text style={styles.retryHint}>{tr('discovery.tapToRetry')}</Text>
        </Pressable>
      ) : isEmpty ? (
        /* No results — show Compass fallback + recovery chips */
        <ScrollView
          contentContainerStyle={[styles.center, { justifyContent: 'flex-start', paddingTop: space.xl }]}
          keyboardShouldPersistTaps="handled"
        >
          {partialSources ? (
            <>
              <Text style={styles.emptyTitle}>{tr('discovery.someSearchCouldNotRun')}</Text>
              <Text style={styles.emptySub}>
                {tr('discovery.partSearchFailedSoNotStatementAbout')}
              </Text>
            </>
          ) : (
            <>
              <Text style={styles.emptyTitle}>{tr('discovery.noResultsFound')}</Text>
              <Text style={styles.emptySub}>
                {timeLabel && !needsLocationForNearby
                  ? tr('discovery.nothingMatchedTryDifferentTermFilter', { query: shownSearch(query.trim()), timeLabel: codeText(timeLabel) })
                  : tr('discovery.nothingMatchedTryDifferentSearchTerm', { query: shownSearch(query.trim()) })}
              </Text>
            </>
          )}

          {/* Compass fallback section */}
          {(compassFallbackLoading || compassFallback.length > 0) && (
            <View style={styles.compassFallbackSection}>
              <View style={styles.compassFallbackHeader}>
                <Sparkles size={13} color={color.signal} />
                <Text style={styles.compassFallbackTitle}>{tr('discovery.compassSuggestions')}</Text>
              </View>
              {compassFallbackLoading ? (
                <ActivityIndicator size="small" color={color.signal} style={{ marginVertical: space.lg }} />
              ) : (
                compassFallback.map((rec) => (
                  <View key={rec.id} style={styles.compassFallbackCard}>
                    <View style={styles.compassFallbackTypeRow}>
                      <Text style={styles.compassFallbackType}>{codeText(rec.category || rec.type)}</Text>
                    </View>
                    <Text style={styles.compassFallbackCardTitle} numberOfLines={2}>
                      {rec.title ?? codeText(rec.type)}
                    </Text>
                    {rec.reason ? (
                      <Text style={styles.compassFallbackReason} numberOfLines={2}>{rec.reason}</Text>
                    ) : null}
                  </View>
                ))
              )}

              {/* Create Instead chips */}
              <Text style={styles.createInsteadLabel}>{tr('discovery.createInstead')}</Text>
              <View style={styles.chipsRow}>
                <Pressable
                  style={styles.chip}
                  accessibilityRole="button" onPress={() => router.push('/events/create')}
                >
                  <PlusCircle size={12} color={color.signal} />
                  <Text style={styles.chipText}>{tr('discovery.createEvent')}</Text>
                </Pressable>
                <Pressable
                  style={styles.chip}
                  accessibilityRole="button" onPress={() => router.push('/create')}
                >
                  <Sparkles size={12} color={color.signal} />
                  <Text style={styles.chipText}>{tr('discovery.postInPulse')}</Text>
                </Pressable>
                <Pressable
                  style={styles.chip}
                  onPress={() => handleTabChange('travelers')}
                >
                  <Zap size={12} color={color.signal} />
                  <Text style={styles.chipText}>{tr('discovery.findBuddies')}</Text>
                </Pressable>
                <Pressable
                  style={styles.chip}
                  onPress={() => {
                    // Strip location hint from current query and let user type a new city
                    const stripped = query.replace(/(^|\s)(?:in|en|em|à|au)\s+\p{Lu}[\p{L}’'-]+(?:\s+\p{Lu}[\p{L}’'-]+)*/gu, '$1').trim(); // "in" in the languages that write the city behind it
                    setQuery(stripped.length >= 2 ? stripped : query);
                    router.push('/(tabs)/discovery' as any);
                  }}
                >
                  <MapPin size={12} color={color.signal} />
                  <Text style={styles.chipText}>{tr('discovery.chooseAnotherCity')}</Text>
                </Pressable>
              </View>
            </View>
          )}

          {/* Recovery chips when no Compass fallback */}
          {compassFallback.length === 0 && !compassFallbackLoading && (
            <View style={[styles.chipsRow, { marginTop: space.lg }]}>
              {locationGranted && (
                <Pressable
                  style={[styles.chip, styles.chipPrimary]}
                  onPress={() => submitSearch('travelers nearby')}
                >
                  <MapPin size={12} color={color.onInk} />
                  <Text style={[styles.chipText, { color: color.onInk }]}>{tr('discovery.searchNearby')}</Text>
                </Pressable>
              )}
              {!locationGranted && (
                <Pressable
                  style={[styles.chip, styles.chipPrimary]}
                  onPress={requestLocation}
                >
                  <MapPin size={12} color={color.onInk} />
                  <Text style={[styles.chipText, { color: color.onInk }]}>{tr('discovery.enableLocation')}</Text>
                </Pressable>
              )}
              <Pressable
                style={styles.chip}
                onPress={() => router.push('/(tabs)/ai' as any)}
              >
                <Zap size={12} color={color.signal} />
                <Text style={styles.chipText}>{tr('discovery.askCompass')}</Text>
              </Pressable>
            </View>
          )}

          {compassFallback.length === 0 && !compassFallbackLoading && (
            <>
              <Text style={[styles.chipsLabel, { marginTop: space.xl }]}>{tr('discovery.trySearchingFor')}</Text>
              <View style={styles.chipsRow}>
                {recoveryChips.slice(0, 4).map((chip) => (
                  <Pressable
                    key={chip}
                    style={styles.chip}
                    onPress={() => submitSearch(chip)}
                  >
                    <Text style={styles.chipText}>{shownSearch(chip)}</Text>
                  </Pressable>
                ))}
              </View>
            </>
          )}
        </ScrollView>
      ) : showEmptyStart ? (
        /* Pre-search — recent history + quick suggestions */
        <ScrollView
          contentContainerStyle={{ paddingBottom: plainInset }}
          keyboardShouldPersistTaps="handled"
        >
          {historyLoaded && recentSearches.length > 0 && (
            <View style={styles.historySection}>
              <View style={styles.historyHeader}>
                <Text style={styles.historyTitle}>{tr('discovery.recent')}</Text>
                <Pressable accessibilityRole="button" accessibilityLabel={tr('discovery.clearAllRecentSearches')} onPress={handleClearAllHistory} hitSlop={8}>
                  <Text style={styles.clearAll}>{tr('common.clearAll')}</Text>
                </Pressable>
              </View>
              {recentSearches.map((item) => (
                <View key={item.id} style={styles.historyRow}>
                  <Pressable
                    style={styles.repeatSearch}
                    accessibilityRole="button"
                    accessibilityLabel={tr('discovery.searchAgainFor', { query: shownSearch(item.query) })}
                    onPress={() => handlePickRecent(item)}
                  >
                    <Clock size={14} color={color.mute} />
                    <Text style={styles.historyRowText} numberOfLines={1}>{shownSearch(item.query)}</Text>
                  </Pressable>
                  <Pressable
                    style={styles.removeSearch}
                    accessibilityRole="button"
                    accessibilityLabel={tr('discovery.removeFromRecentSearches', { query: shownSearch(item.query) })}
                    onPress={() => handleClearOneHistory(item.id)}
                  >
                    <X size={14} color={color.faint} />
                  </Pressable>
                </View>
              ))}
            </View>
          )}

          {historyLoaded && recentSearches.length === 0 && (
            <View style={[styles.center, { paddingVertical: space.xl, gap: space.sm }]}>
              <Search size={36} color={color.haze} />
              <Text style={{ ...t.small, color: color.mute, textAlign: 'center' }}>
                {tr('discovery.noSearchHistoryYetTrySearchingTraveler')}
              </Text>
            </View>
          )}

          {recentSearches.length > 0 && (
            <View style={styles.historySection}>
              <Text style={styles.historyTitle}>{tr('discovery.trySearchingFor')}</Text>
              <View style={[styles.chipsRow, { marginTop: space.sm }]}>
                {locationGranted && (
                  <Pressable style={[styles.chip, styles.chipPrimary]} onPress={() => submitSearch('travelers nearby')}>
                    <MapPin size={12} color={color.onInk} />
                    <Text style={[styles.chipText, { color: color.onInk }]}>{tr('discovery.travelersNearby')}</Text>
                  </Pressable>
                )}
                {recoveryChips.map((chip) => (
                  <Pressable key={chip} style={styles.chip} onPress={() => submitSearch(chip)}>
                    <Zap size={12} color={color.signal} />
                    <Text style={styles.chipText}>{shownSearch(chip)}</Text>
                  </Pressable>
                ))}
              </View>
            </View>
          )}

          {/* Compass traveler matches — below search suggestions */}
          <CompassTravelerRow city={userCoords?.city ?? null} limit={6} />
        </ScrollView>
      ) : (
        /* Results list */
        <EventMenuFlatList
          data={results}
          keyExtractor={(item) => `${item.type}:${item.id}`}
          renderItem={({ item }) => (
            <VisibleRecommendation item={item.id} token={item.recommendationId}><SearchResultCard key={item.recommendationId}
              result={item}
              onActionStateChange={(id, change) => handleActionStateChange(item, id, change)} onSearchTerm={submitSearch}
            /></VisibleRecommendation>
          )}
          contentContainerStyle={{ paddingBottom: plainInset }}
          keyboardShouldPersistTaps="handled"
          onEndReached={handleLoadMore}
          onEndReachedThreshold={0.4}
          ListFooterComponent={
            loadingMore ? (
              <View style={styles.loadingMore}>
                <ActivityIndicator size="small" color={color.signal} />
              </View>
            ) : results.length > 0 ? (
              /* Follow-up filter chips — re-query backend when toggled */
              <View style={styles.followUpSection}>
                <Text style={styles.followUpLabel}>{tr('discovery.refineResults')}</Text>
                <ScrollView keyboardShouldPersistTaps="handled"
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.followUpRow}
                >
                  {FOLLOW_UP_CHIPS.map((chip) => {
                    const isActive = activeChips.has(chip.key);
                    return (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ selected: Boolean(isActive) }}
                        key={chip.key}
                        style={[styles.chip, isActive && styles.chipActive]}
                        onPress={() => handleChipToggle(chip)}
                      >
                        <Text style={[styles.chipText, isActive && styles.chipTextActive]}>
                          {chip.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              </View>
            ) : null
          }
        />
      )}

      {/* §21 propose-only add-to-trip flow, opened by a smart-action chip. The
          picker itself performs the authorized write when the user picks a trip. */}
      <TripWishlistPicker
        place={addToTripPayload}
        visible={!!addToTripPayload}
        onClose={() => setAddToTripPayload(null)}
        // §44 `action_completed` (census G319). The row the user tapped only
        // OPENED this picker; §21 actions are propose-only, so the tap itself is
        // not a completion and SmartInput deliberately does not record one — "an
        // abandoned picker would look like a success". This screen is the one
        // place that learns the answer, which is why the census named it as the
        // owner of this event.
        //
        // Both arms, on purpose: `onClose` alone emits nothing, so an abandoned
        // picker stays uncounted, and a failed save reports ok:false rather than
        // being indistinguishable from never having tried.
        onSaved={() => emitInputAssistActionCompleted(true)}
        onSaveFailed={() => emitInputAssistActionCompleted(false)}
      />
      {/* §21 G135 Trip actions: each write is the existing authorised Trip endpoint's (owner-only invite; the edit screen's reorder). */}
      <TripInvitePickerSheet
        visible={tripAction?.action === 'invite_crew'}
        onClose={() => setTripAction(null)}
        subjectId={tripAction?.action === 'invite_crew' ? tripAction.userId : ''}
        subjectName={tripAction?.action === 'invite_crew' && tripAction.handle ? `@${tripAction.handle}` : null}
        viewerUserId={viewerId ?? null}
        source="search"
      />
      <TripReorderPickerSheet
        visible={tripAction?.action === 'reorder_plan'}
        onClose={() => setTripAction(null)}
        viewerUserId={viewerId ?? null}
        onPick={(tripId) => { setTripAction(null); router.push({ pathname: '/trip/edit', params: { id: tripId } } as any); }}
      />
    </KeyboardSafeScrollView>
  );
}

const styles = StyleSheet.create({
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginHorizontal: space.lg,
    marginBottom: space.sm,
    backgroundColor: color.paperRaised,
    borderWidth: 1.5,
    borderColor: color.haze,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    paddingVertical: 10,
  },
  searchInput: {
    flex: 1,
    ...t.body, lineHeight: undefined, minHeight: 22,
    color: color.ink,
    padding: 0,
  },
  tabScrollView: {
    marginBottom: space.sm,
    flexGrow: 0, flexShrink: 0,
  },
  tabRow: {
    paddingHorizontal: space.lg,
    gap: space.xs,
    flexDirection: 'row',
  },
  tab: {
    paddingHorizontal: space.md,
    paddingVertical: 6,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.haze,
    backgroundColor: color.paperRaised,
  },
  tabActive: {
    backgroundColor: color.ink,
    borderColor: color.ink,
  },
  tabText: {
    ...t.stamp,
    color: color.mute,
    fontSize: 12,
    fontWeight: '600' as const,
  },
  tabTextActive: {
    color: color.onInk,
  },
  intentRow: {
    paddingHorizontal: space.lg,
    marginBottom: space.sm,
  },
  intentPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    alignSelf: 'flex-start',
    backgroundColor: color.signal + '12',
    borderRadius: radius.pill,
    paddingHorizontal: space.md,
    paddingVertical: 4,
    borderWidth: 1,
    borderColor: color.signal + '25',
  },
  intentText: {
    ...t.small,
    color: color.signal,
    fontWeight: '600' as const,
    fontSize: 11,
  },
  timeLabelRow: {
    paddingHorizontal: space.lg,
    marginBottom: space.sm,
  },
  timeLabelPill: {
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(255,77,46,0.10)',
    borderRadius: radius.pill,
    paddingHorizontal: space.md,
    paddingVertical: 4,
  },
  timeLabelText: {
    ...t.small,
    color: color.signal,
    fontWeight: '600' as const,
  },
  locationBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginHorizontal: space.lg,
    marginBottom: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: 10,
    backgroundColor: 'rgba(200,133,26,0.10)',
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: 'rgba(200,133,26,0.30)',
  },
  locationBannerText: {
    flex: 1,
    ...t.small,
    color: color.warn,
  },
  locationBannerAction: {
    ...t.small,
    fontWeight: '700' as const,
    color: color.warn,
  },
  // Same chrome as the location banner: this is the same kind of statement —
  // something about this screen is not what it looks like — and it sits in the
  // same slot above the content.
  partialBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginHorizontal: space.lg,
    marginBottom: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: 10,
    backgroundColor: 'rgba(200,133,26,0.10)',
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: 'rgba(200,133,26,0.30)',
  },
  partialBannerText: {
    flex: 1,
    ...t.small,
    color: color.warn,
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.xl,
    gap: space.md,
  },
  errorText: {
    ...t.body,
    color: color.signal,
    textAlign: 'center',
  },
  retryHint: {
    ...t.small,
    color: color.mute,
    textAlign: 'center',
  },
  emptyTitle: {
    ...t.bodyStrong,
    color: color.ink,
    textAlign: 'center',
  },
  emptySub: {
    ...t.small,
    color: color.mute,
    textAlign: 'center',
    lineHeight: 18,
  },
  compassFallbackSection: {
    width: '100%',
    marginTop: space.xl,
    alignItems: 'flex-start',
  },
  compassFallbackHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    marginBottom: space.md,
  },
  compassFallbackTitle: {
    ...t.stamp,
    color: color.ink,
    fontSize: 12,
    fontWeight: '700' as const,
    letterSpacing: 0.3,
    textTransform: 'uppercase' as const,
  },
  compassFallbackCard: {
    width: '100%',
    backgroundColor: color.paperRaised,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    padding: space.md,
    gap: space.xs,
    marginBottom: space.sm,
  },
  compassFallbackTypeRow: {
    flexDirection: 'row',
  },
  compassFallbackType: {
    ...t.small,
    color: color.signal,
    fontSize: 9,
    fontWeight: '700' as const,
    textTransform: 'uppercase' as const,
    letterSpacing: 0.4,
    backgroundColor: color.signal + '15',
    borderRadius: radius.pill,
    paddingHorizontal: 6,
    paddingVertical: 2,
    overflow: 'hidden',
  },
  compassFallbackCardTitle: {
    ...t.bodyStrong,
    color: color.ink,
    fontSize: 13,
  },
  compassFallbackReason: {
    ...t.small,
    color: color.mute,
    fontSize: 11,
    fontStyle: 'italic',
  },
  createInsteadLabel: {
    ...t.stamp,
    color: color.mute,
    fontSize: 11,
    fontWeight: '700' as const,
    letterSpacing: 0.5,
    textTransform: 'uppercase' as const,
    marginTop: space.lg,
    marginBottom: space.sm,
  },
  loadingMore: {
    paddingVertical: space.xl,
    alignItems: 'center',
  },
  historySection: {
    paddingHorizontal: space.lg,
    paddingTop: space.lg,
    paddingBottom: space.sm,
  },
  historyHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: space.sm,
  },
  historyTitle: {
    ...t.stamp,
    color: color.mute,
    fontSize: 11,
    fontWeight: '700' as const,
    letterSpacing: 0.5,
    textTransform: 'uppercase' as const,
  },
  clearAll: {
    ...t.small,
    color: color.signal,
  },
  historyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.haze,
  },
  repeatSearch: {
    flex: 1,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
  },
  removeSearch: {
    width: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  historyRowText: {
    flex: 1,
    ...t.body,
    color: color.ink,
  },
  chipsLabel: {
    ...t.stamp,
    color: color.mute,
    fontSize: 11,
    fontWeight: '700' as const,
    letterSpacing: 0.5,
    textTransform: 'uppercase' as const,
    alignSelf: 'flex-start',
    paddingHorizontal: space.lg,
  },
  chipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.xs,
    paddingHorizontal: space.lg,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: space.md,
    paddingVertical: 7,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.haze,
    backgroundColor: color.paperRaised,
  },
  chipPrimary: {
    backgroundColor: color.signal,
    borderColor: color.signal,
  },
  chipActive: {
    backgroundColor: color.ink,
    borderColor: color.ink,
  },
  chipText: {
    ...t.small,
    color: color.ink,
    fontWeight: '500' as const, flexShrink: 1,
  },
  chipTextActive: {
    color: color.onInk,
  },
  followUpSection: {
    paddingTop: space.lg,
    paddingBottom: space.xl,
  },
  followUpLabel: {
    ...t.stamp,
    color: color.mute,
    fontSize: 11,
    fontWeight: '700' as const,
    letterSpacing: 0.5,
    textTransform: 'uppercase' as const,
    paddingHorizontal: space.lg,
    marginBottom: space.sm,
  },
  followUpRow: {
    paddingHorizontal: space.lg,
    gap: space.xs,
  },
});
