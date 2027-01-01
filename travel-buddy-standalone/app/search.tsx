import { EventMenuFlatList, EventMenuScrollView } from '../src/features/eventMenu/EventMenuScrollView.tsx';
import {VisibleRecommendation} from '../src/components/discovery/VisibleRecommendation.tsx';
import { tripSearchType, useTripSearchMinute } from '../src/hooks/useTripSearchMinute.ts';
import { RoamMediaMatches } from '../src/features/roam/RoamMediaMatches';
import { usePrivateSurfaceKey } from '../src/hooks/usePrivateSurfaceKey.ts'; import { useOnScreen } from '../src/hooks/useIsOnScreen.ts';
import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  View, Text, TextInput, Pressable, StyleSheet,
  ActivityIndicator, Platform, ScrollView, type TextStyle,
} from 'react-native';
import { KeyboardSafeScrollView } from '../src/components/ui/KeyboardSafeView';
import { useLocalSearchParams, router } from 'expo-router'; import { closeThenNavigate } from '../src/lib/deferredNavigate.ts';
import { Search, X, Zap, MapPin, AlertCircle, Sparkles, CalendarPlus, MessageSquarePlus, Users } from 'lucide-react-native';
import { SearchResultCard } from '../src/components/search/SearchResultCard';
import { placeResults, type Paged } from '../src/components/search/resultGroups.ts';
import { COLUMN, RecentSearches, SearchSkeleton, SearchTop, StartingPoints } from '../src/components/search/SearchParts.tsx';
import { RoundAction } from '../src/components/profile/PersonRow.tsx';
import { TicketShape } from '../src/components/ui/Ticket.tsx';
import { brand, displayText, voice } from '../src/theme/brand.ts';
import { avatar } from '../src/theme/tokens.ts';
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
import { errorCopy } from '../src/lib/errorCopy.ts'; import { webState } from '../src/lib/spokenOnWeb.ts'; import { primaryIdentityText, withoutHandleAsName } from '../src/lib/displayIdentity.ts';

type TabKey = 'all' | 'travelers' | 'events' | 'trips' | 'places' | 'hashtags';

const TABS: { key: TabKey; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'travelers', label: 'Travelers' },
  { key: 'events', label: 'Events' },
  { key: 'trips', label: 'Trips' },
  { key: 'places', label: 'Places' },
  { key: 'hashtags', label: 'Hashtags' },
];

function recentLabel(item: SearchHistoryEntry): string {
  const filter = TABS.find(t => t.key === item.search_type);
  return filter && filter.key !== 'all' ? `${item.query} · ${filter.label}` : item.query;
}
const VALID_TAB_KEYS = new Set<string>(TABS.map((tb) => tb.key));

const RECOVERY_CHIPS_BASE = [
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
  { key: 'verified',  label: 'Only verified',      params: { intentSafety: 'true' } },
  { key: 'social',    label: 'More social',         params: { intentSocial: 'group' } },
  { key: 'tonight',   label: 'Tonight only',        params: { intentTime: 'tonight' } },
  { key: 'solo',      label: 'Good for solo',       params: { intentSocial: 'solo' } },
  { key: 'cheaper',   label: 'Cheaper options',     params: { intentBudget: 'budget' } },
  { key: 'buddies',   label: 'Show me buddies',     params: {}, switchTab: 'travelers' },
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

  const [query, setQuery] = useState(params.q ?? '');
  const [activeTab, setActiveTab] = useState<TabKey>(
    VALID_TAB_KEYS.has(params.type ?? '') ? (params.type as TabKey) : 'all',
  );
  // suggest vs results mode: typing shows live grouped suggestions; a full
  // search runs only after an explicit submit (return key, "Search for" row,
  // tab tap, recent-search tap, or deep link ?q=). Typing again after a
  // submit returns to suggest mode.
  const [submitted, setSubmitted] = useState(!!params.q);

  const [results, setResults] = useState<(UnifiedSearchResult & Paged)[]>([]);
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
  const [history, setHistory] = useState<'reading' | 'read' | 'unread' | 'again'>('reading'); const [historyTry, setHistoryTry] = useState(0); const historyAsk = useRef(0), deleting = useRef(0); const [notDeleted, setNotDeleted] = useState(false);

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputRef = useRef<TextInput>(null);
  const [focused, setFocused] = useState(false);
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
    const ask = ++historyAsk.current;
    getSearchHistory(10).catch(() => null).then((past) => {
      if (ask !== historyAsk.current) return;
      if (past) setRecentSearches((here) => [...here.filter((r) => !past.some((p) => p.query === r.query && p.search_type === r.search_type)), ...past].slice(0, 10));
      setHistory(past ? 'read' : 'unread');
    });
    return () => { historyAsk.current++; };
  }, [historyTry]);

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
        if (isFirstPage) setError(errorCopy(res.error, 'The search did not work. Please try again.'));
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
          setError('Search is unavailable right now. Nothing was searched, so this is not a statement about what exists.');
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
          const page = (prev.at(-1)?.page ?? 0) + 1; // so that its rows come below these, and not between them
          return [...prev, ...newRows.filter((r) => !seen.has(`${r.type}:${r.id}`)).map((r) => ({ ...r, page }))];
        });
      }
      setNextCursor(newCursor);
    } catch {
      if (isFirstPage) setError('Something went wrong. Tap to retry.');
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
    setQuery(text);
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

  /** What was read before a deletion would bring it back, so it is read again after it. What could not be deleted is then there again. */
  async function forget(stays: (entry: SearchHistoryEntry) => boolean, deletion: () => Promise<boolean | void>) {
    historyAsk.current++; deleting.current++; setNotDeleted(false);
    setRecentSearches((prev) => prev.filter(stays));
    if ((await deletion().catch(() => false)) === false) setNotDeleted(true);
    if (--deleting.current === 0) setHistoryTry((n) => n + 1);
  }
  const handleClearOneHistory = (entryId: string) => forget((r) => r.id !== entryId, () => clearSearchHistory(entryId));
  const handleClearAllHistory = () => forget(() => false, () => clearSearchHistory());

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
  const unreadNote = viewerId && (history === 'unread' || history === 'again') ? ( // without a login there is none to read
    <View style={styles.historyUnread}>
      <Text style={styles.historyWords}>Your earlier searches could not be loaded.</Text>
      <RoundAction label="Try again" spoken="Try again to load your earlier searches" busy={history === 'again'} onPress={() => { setHistory('again'); setHistoryTry((n) => n + 1); }} />
    </View>
  ) : null;

  const needsLocationForNearby = timeLabel === 'Nearby (enable location)';

  const recoveryChips = useMemo(() => {
    const chips = [...RECOVERY_CHIPS_BASE];
    if (locationGranted) chips.unshift('travelers nearby');
    return chips;
  }, [locationGranted]);

  const compassUnderstood = useMemo(() => intentSummary(detectedIntent), [detectedIntent]);

  /** The first answer large, the rest by kind. A search of one kind stays in the order of the server. */
  const placed = useMemo(() => placeResults(results, activeTab === 'all'), [results, activeTab]);
  const mediaCity = detectedIntent?.locationHint || userCoords?.city;
  const mediaMatches = submitted && viewerId && mediaCity && activeTab === 'all'
    ? <RoamMediaMatches key={[viewerId, query, mediaCity].join('|')} city={mediaCity} query={query.trim()} /> : null;

  return (
    <KeyboardSafeScrollView style={{ backgroundColor: brand.paper, width: '100%', maxWidth: COLUMN, alignSelf: 'center' }}>
      <SearchTop start={showEmptyStart} city={userCoords?.city}>
        <View style={[styles.field, !showEmptyStart && styles.fieldTyping, focused && FOCUS_ON_WEB && styles.fieldFocused]}>
          <Search size={22} color={brand.ink} strokeWidth={2.3} />
          <TextInput
            ref={inputRef}
            style={styles.searchInput}
            value={query}
            onChangeText={handleQueryChange}
            onSubmitEditing={() => submitSearch(query)}
            accessibilityLabel="Search travelers, trips, events and places"
            placeholder="Search travelers, trips, events, places…"
            placeholderTextColor={brand.secondary}
            autoFocus
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            returnKeyType="search"
            autoCapitalize="none"
            autoCorrect={false}
          />
          {query.length > 0 && (
            <Pressable accessibilityRole="button" accessibilityLabel="Clear search query" onPress={clearQuery} style={({ pressed }) => [styles.clear, pressed && styles.pressed]}>
              <X size={20} color={brand.ink} strokeWidth={2.4} />
            </Pressable>
          )}
        </View>
      </SearchTop>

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
              accessibilityState={{ selected: Boolean(activeTab === tb.key) }} {...webState({ selected: activeTab === tb.key })}
              key={tb.key}
              style={({ pressed }) => [styles.pill, activeTab === tb.key && styles.pillOn, pressed && styles.pressed]}
              onPress={() => handleTabChange(tb.key)}
            >
              <Text style={[styles.pillText, activeTab === tb.key && styles.pillTextOn]}>
                {tb.label}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      )}

      {/* "Compass understood" summary */}
      {showTabs && compassUnderstood && !loading && (
        <View style={styles.note}>
          <Sparkles size={18} color={brand.ink} strokeWidth={2.2} />
          <Text style={styles.noteText}>Compass understood: {compassUnderstood}</Text>
        </View>
      )}

      {/* Time/nearby label */}
      {showTabs && timeLabel && !needsLocationForNearby && !compassUnderstood && (
        <View style={styles.note}>
          <Text style={styles.noteText}>Showing · {timeLabel}</Text>
        </View>
      )}

      {/* Location needed banner */}
      {showTabs && needsLocationForNearby && (
        <Pressable accessibilityRole="button" style={({ pressed }) => [styles.banner, pressed && styles.pressed]} onPress={requestLocation}>
          <MapPin size={22} color={brand.ink} strokeWidth={2.2} />
          <Text style={styles.bannerText}>
            Enable location to find nearby results
          </Text>
          <View style={styles.bannerAction}><Text style={styles.bannerActionText}>Enable</Text></View>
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
        <View style={styles.banner}>
          <AlertCircle size={22} color={brand.ink} strokeWidth={2.2} />
          <Text style={styles.bannerText}>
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
        <SearchSkeleton />
      ) : error ? (
        <>
          {mediaMatches}
          <Pressable accessibilityRole="button" style={styles.failed} onPress={() => runSearch(query, activeTab)}>
            <View style={styles.failedMark}>
              <View style={StyleSheet.absoluteFill}><TicketShape width={78} height={56} fill={brand.ink} tilted /></View>
              <View><AlertCircle size={28} color={brand.accent} strokeWidth={2.1} /></View>
            </View>
            <Text style={styles.failedText}>{error}</Text>
            <View style={styles.retry}><Text style={styles.retryText}>Tap to retry</Text></View>
          </Pressable>
        </>
      ) : isEmpty ? (
        /* No results — show Compass fallback + recovery chips */
        <ScrollView
          contentContainerStyle={{ paddingBottom: plainInset + 24 }}
          keyboardShouldPersistTaps="handled"
        >
          {mediaMatches}
          <View style={styles.nothing}>
            {partialSources ? (
              <>
                <Text style={styles.nothingTitle} accessibilityRole="header">Some of this search could not run.</Text>
                <Text style={styles.nothingText}>
                  {`Part of the search failed, so this is not a statement about what exists. Try again in a moment.`}
                </Text>
              </>
            ) : (
              <>
                <Text style={styles.nothingTitle} accessibilityRole="header">No results found.</Text>
                <Text style={styles.nothingText}>
                  {timeLabel && !needsLocationForNearby
                    ? `Nothing matched "${query.trim()}" · ${timeLabel}. Try a different term or filter.`
                    : `Nothing matched "${query.trim()}". Try a different search term or filter.`}
                </Text>
              </>
            )}

            {/* Recovery buttons when no Compass fallback */}
            {compassFallback.length === 0 && !compassFallbackLoading && (
              <View style={styles.actions}>
                {locationGranted
                  ? <RoundAction tone="orange" label="Search nearby" onPress={() => submitSearch('travelers nearby')} icon={<MapPin size={19} color={brand.ink} strokeWidth={2.3} />} />
                  : <RoundAction tone="orange" label="Enable location" onPress={requestLocation} icon={<MapPin size={19} color={brand.ink} strokeWidth={2.3} />} />}
                <RoundAction label="Ask Compass" onPress={() => router.push('/(tabs)/ai' as any)} icon={<Zap size={19} color={brand.ink} strokeWidth={2.3} />} />
              </View>
            )}
          </View>

          {/* Compass fallback section */}
          {(compassFallbackLoading || compassFallback.length > 0) && (
            <View style={styles.instead}>
              <Text style={styles.heading} accessibilityRole="header">Compass Suggestions</Text>
              {compassFallbackLoading ? (
                <ActivityIndicator size="small" color={brand.ink} style={styles.insteadLoading} />
              ) : (
                compassFallback.map((rec) => (
                  <View key={rec.id} style={styles.suggested}>
                    <Text style={styles.suggestedKind}>{rec.category || rec.type}</Text>
                    <Text style={styles.suggestedTitle} numberOfLines={2}>
                      {rec.type === 'traveler' ? primaryIdentityText(withoutHandleAsName({ name: rec.title, handle: rec.data?.username as string | undefined })) : rec.title ?? rec.type}
                    </Text>
                    {rec.reason ? (
                      <Text style={styles.suggestedReason} numberOfLines={2}>{rec.reason}</Text>
                    ) : null}
                  </View>
                ))
              )}

              {/* Create Instead */}
              <Text style={[styles.heading, styles.headingLater]} accessibilityRole="header">Create Instead</Text>
              <View style={styles.actions}>
                <RoundAction label="Create Event" onPress={() => router.push('/events/create')} icon={<CalendarPlus size={19} color={brand.ink} strokeWidth={2.3} />} />
                <RoundAction label="Post in Pulse" onPress={() => router.push('/create')} icon={<MessageSquarePlus size={19} color={brand.ink} strokeWidth={2.3} />} />
                <RoundAction label="Find Buddies" onPress={() => handleTabChange('travelers')} icon={<Users size={19} color={brand.ink} strokeWidth={2.3} />} />
                <RoundAction label="Choose Another City" icon={<MapPin size={19} color={brand.ink} strokeWidth={2.3} />}
                  onPress={() => {
                    // Strip location hint from current query and let user type a new city
                    const stripped = query.replace(/\bin\s+[A-Z][a-z]+(\s+[A-Z][a-z]+)*/g, '').trim();
                    setQuery(stripped.length >= 2 ? stripped : query);
                    router.push('/(tabs)/discovery' as any);
                  }} />
              </View>
            </View>
          )}

          {compassFallback.length === 0 && !compassFallbackLoading && (
            <StartingPoints terms={recoveryChips.slice(0, 4)} onPick={submitSearch} />
          )}
        </ScrollView>
      ) : showEmptyStart ? (
        /* Pre-search — recent history + starting points */
        <ScrollView
          contentContainerStyle={{ paddingBottom: plainInset + 24 }}
          keyboardShouldPersistTaps="handled"
        >
          {history !== 'reading' && recentSearches.length > 0 && (
            <><RecentSearches items={recentSearches} labelOf={recentLabel} onPick={handlePickRecent} onRemove={handleClearOneHistory} onClear={handleClearAllHistory} />{notDeleted ? <Text accessibilityRole="alert" accessibilityLiveRegion="assertive" style={[styles.historyWords, styles.notDeleted]}>Not deleted. Please try again.</Text> : null}{unreadNote /* else these few look like all there ever were */}</>
          )}

          <StartingPoints terms={recoveryChips} onPick={submitSearch} />

          {history !== 'reading' && recentSearches.length === 0 && (unreadNote ?? (
            <Text style={styles.noHistory}>
              No search history yet. Try searching for a traveler, trip, or place.
            </Text>
          ))}

          {/* Compass traveler matches — below search suggestions */}
          <View style={styles.people}><CompassTravelerRow city={userCoords?.city ?? null} limit={6} /></View>
        </ScrollView>
      ) : (
        /* Results list */
        <EventMenuFlatList
          data={placed}
          keyExtractor={(item) => `${item.result.type}:${item.result.id}`}
          renderItem={({ item: { result: item, heading, large } }) => (
            <View>
              {heading ? <Text style={[styles.heading, styles.groupHeading]} accessibilityRole="header">{heading}</Text> : null}
              <VisibleRecommendation item={item.id} token={item.recommendationId}><SearchResultCard key={item.recommendationId}
                result={item} large={large}
                onActionStateChange={(id, change) => handleActionStateChange(item, id, change)} onSearchTerm={submitSearch}
              /></VisibleRecommendation>
              {large ? mediaMatches : null}
            </View>
          )}
          contentContainerStyle={{ paddingBottom: plainInset }}
          keyboardShouldPersistTaps="handled"
          onEndReached={handleLoadMore}
          onEndReachedThreshold={0.4}
          ListFooterComponent={
            loadingMore ? (
              <View style={styles.loadingMore}>
                <ActivityIndicator size="small" color={brand.ink} />
              </View>
            ) : results.length > 0 ? (
              /* Follow-up filter chips — re-query backend when toggled */
              <View style={styles.refine}>
                <Text style={styles.heading} accessibilityRole="header">Refine results</Text>
                <View style={styles.actions}>
                  {FOLLOW_UP_CHIPS.map((chip) => {
                    const isActive = activeChips.has(chip.key);
                    return (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ selected: Boolean(isActive) }} {...webState({ selected: isActive })}
                        key={chip.key}
                        style={({ pressed }) => [styles.pill, isActive && styles.pillOn, pressed && styles.pressed]}
                        onPress={() => handleChipToggle(chip)}
                      >
                        <Text style={[styles.pillText, isActive && styles.pillTextOn]}>
                          {chip.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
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
        onPick={(tripId) => closeThenNavigate(() => setTripAction(null), { pathname: '/trip/edit', params: { id: tripId } } as any)}
      />
    </KeyboardSafeScrollView>
  );
}

/** A browser draws a square around the field inside the round one. The round one says it instead. */
const FOCUS_ON_WEB = Platform.OS === 'web';
const NO_SQUARE = (FOCUS_ON_WEB ? { outlineStyle: 'none' } : null) as TextStyle | null;

const words = { fontSize: 17, lineHeight: 23, letterSpacing: -0.3 } as const;

const styles = StyleSheet.create({
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },

  field: { minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 18, paddingRight: 6, borderRadius: 30, borderWidth: 2, borderColor: 'transparent', backgroundColor: brand.paper },
  fieldFocused: { borderColor: brand.ink },
  fieldTyping: { minHeight: 52, borderRadius: 26, backgroundColor: brand.soft },
  searchInput: { flex: 1, minWidth: 0, minHeight: 44, padding: 0, fontSize: 16, fontWeight: '600', letterSpacing: -0.4, color: brand.ink, ...NO_SQUARE },
  clear: { width: avatar.s44, height: avatar.s44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },

  tabScrollView: { flexGrow: 0, flexShrink: 0 },
  tabRow: { paddingHorizontal: 16, paddingTop: 2, paddingBottom: 10, gap: 8 },
  pill: { minHeight: 46, justifyContent: 'center', paddingHorizontal: 19, paddingVertical: 10, borderRadius: 23, backgroundColor: brand.soft },
  pillOn: { backgroundColor: brand.ink },
  pillText: { ...voice.button, fontSize: 15, color: brand.ink },
  pillTextOn: { color: brand.paper },

  note: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 20, paddingTop: 2, paddingBottom: 10 },
  noteText: { flex: 1, fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  banner: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, marginHorizontal: 16, marginBottom: 12, padding: 14, paddingLeft: 18, minHeight: 68, borderRadius: 24, backgroundColor: brand.soft },
  bannerText: { flex: 1, minWidth: 140, fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.3, color: brand.ink },
  bannerAction: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 18, borderRadius: 22, backgroundColor: brand.ink },
  bannerActionText: { ...voice.button, fontSize: 15, color: brand.paper },

  failed: { flex: 1, justifyContent: 'center', alignItems: 'flex-start', gap: 22, paddingHorizontal: 24, paddingBottom: 64 },
  failedMark: { width: 78, height: 56, alignItems: 'center', justifyContent: 'center' },
  failedText: { ...voice.section, fontSize: 25, lineHeight: 30, color: brand.ink },
  retry: { minHeight: 56, justifyContent: 'center', paddingHorizontal: 28, borderRadius: 28, backgroundColor: brand.ink },
  retryText: { ...voice.button, color: brand.paper },

  heading: { ...voice.section, color: brand.ink },
  headingLater: { paddingTop: 26 },
  groupHeading: { paddingHorizontal: 20, paddingTop: 26, paddingBottom: 7 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingTop: 16 },
  refine: { paddingHorizontal: 20, paddingTop: 34, paddingBottom: 24 },
  loadingMore: { paddingVertical: 28, alignItems: 'center' },

  nothing: { paddingHorizontal: 20, paddingTop: 22, paddingBottom: 14, gap: 8 },
  nothingTitle: { ...displayText(44), color: brand.ink },
  nothingText: { ...words, color: brand.secondary },
  instead: { paddingHorizontal: 20, paddingTop: 18 },
  insteadLoading: { alignSelf: 'flex-start', marginVertical: 20 },
  suggested: { paddingTop: 16, gap: 1 },
  suggestedKind: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary },
  suggestedTitle: { ...voice.card, color: brand.ink },
  suggestedReason: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.ink },

  noHistory: { ...words, color: brand.secondary, paddingHorizontal: 20, paddingTop: 18 },
  historyUnread: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14, rowGap: 10, paddingHorizontal: 20, paddingTop: 18 },
  notDeleted: { paddingHorizontal: 20, paddingTop: 14, color: brand.strong },
  historyWords: { ...words, flexGrow: 1, flexShrink: 1, flexBasis: 200, color: brand.secondary },
  people: { paddingTop: 22 },
});
