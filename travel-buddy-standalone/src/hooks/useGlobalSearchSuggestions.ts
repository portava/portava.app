/**
 * useGlobalSearchSuggestions — Phase 3 (Global Search) gateway wiring.
 *
 * Routes the global search bar's live typeahead through the P1 gateway
 * (`global_search` InputContext via `useInputAssistance`) ADDITIVELY, without
 * regressing the hard-won legacy path (`useSearchSuggestions`: 250ms debounce,
 * abort-on-newer-keystroke, sequence guard, 60s SWR cache, keep-previous-groups).
 *
 * Contract (identical return shape to `useSearchSuggestions`, so the search
 * screen swaps one hook for another):
 *   - The legacy hook is the FALLBACK, and it runs exactly while it is needed:
 *     while the gateway reports itself `unavailable` (E-9, census-discovery
 *     §80 — the proving window is retired). See A08 below.
 *   - The gateway hook and, when the legacy hook is running, the legacy hook
 *     both produce grouped rows; the gateway's are shown whenever it actually
 *     has rows (mapped to the same `SuggestGroup` shape the panel renders).
 *   - DEGRADE GRACEFULLY (§38): if `/input-assistance/suggest` is absent
 *     (404/offline → `unavailable`) or returns nothing, we keep the legacy
 *     groups. We NEVER show an empty gateway list over a live legacy list — the
 *     switch to the gateway only happens when it has rows, and both hooks keep
 *     their previous groups visible while a newer request is in flight.
 *
 * A08 — ONE SEARCH SYSTEM, NOT TWO
 * ================================
 * census-discovery A08 measured what this file used to do: *"the client runs
 * it on every keystroke in parallel with the gateway … Two requests per
 * keystroke, one canonical path"*, and named the remedy — *"stop invoking the
 * legacy hook when the gateway is `available`"*.
 *
 * The legacy typeahead is now gated on `legacyEnabled` rather than left
 * permanently on. It runs ONLY while the gateway reports `unavailable` (§38's
 * own signal: 404 or offline), and the proven typeahead is then back on the
 * very next keystroke. Until census-discovery §80 it also ran through a
 * PROVING window — until the gateway had produced a suggestion on the mount —
 * which kept two requests per keystroke alive on every first keystroke and on
 * every mount whose queries never matched (§53.4 reason 2). E-9 retired it
 * (register D-W10-S1-4): a gateway that has not answered yet has not failed.
 *
 * Why retiring the duplicate request is not retiring a second opinion: A08
 * measured that `/discovery/suggest` *"is not a parallel matcher — it calls the
 * same `dispatchSearch` (`routes/discoverySearch.ts:2491`)"* the gateway calls
 * (`lib/inputAssistance/gateway.ts:27,384`). The two paths return the same
 * matcher's answer; only the trip is duplicated.
 *
 * Note the ONE behaviour that changes beyond request count: while the legacy
 * hook is off it holds no groups, so `preferGateway` must not fall back to an
 * empty legacy list. It is therefore true unconditionally when the legacy hook
 * is not running — the gateway is then the only source, and its loading state,
 * not a blank list, is what the panel shows.
 *
 * This hook is the reversible seam: to disable the gateway wiring, the search
 * screen imports `useSearchSuggestions` again — nothing else changes.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchSuggestions, type UseSearchSuggestionsOpts } from './useSearchSuggestions.ts';
import type { SuggestGroup } from '../services/discovery.ts';
import { useInputAssistance } from '../platform/input-assistance/hooks/useInputAssistance.ts';
import { mapSuggestionsToGroups, findSuggestionForRow } from '../platform/input-assistance/search/globalSearch.ts';
import { emitInputEvent } from '../platform/input-assistance/services/inputTelemetry.ts';
import { recordSuggestionSelection } from '../platform/input-assistance/services/selectionRecorder.ts';
import { extractActionSuggestions } from '../platform/input-assistance/search/smartActions.ts';
import { GLOBAL_SEARCH_CAPABILITIES } from '../platform/input-assistance/contexts/clientCapabilities.ts';
import { registerSearchFields, SEARCH_FIELD_IDS } from '../platform/input-assistance/search/searchFields.ts'; import { refreshPolicyOnUse } from '../platform/input-assistance/services/policyRefreshOnUse.ts';
import type { InputSessionContext, InputSuggestion } from '../platform/input-assistance/types/inputSuggestion.ts';

// Register the global-search field's policy once at module load (idempotent).
registerSearchFields();

export interface UseGlobalSearchSuggestionsOpts extends UseSearchSuggestionsOpts {
  /** IANA timezone for temporal intent parsing ("tonight" etc., §18) — forwarded to the gateway. */
  tz?: string;
  /** Current app surface, for context-aware ranking/zero-state (§14). */
  surface?: string;
}

export interface GlobalSearchSuggestionsResult {
  groups: SuggestGroup[];
  /** §21 smart-action chips (e.g. "Add Bangkok to your trip") the panel renders
   *  via ActionSuggestionRow and dispatches — distinct from search/entity rows.
   *  Only ever populated from the gateway; empty on the legacy fallback path. */
  actionSuggestions: InputSuggestion[];
  loading: boolean;
  /** Which source produced the shown groups — 'gateway' when P1 rows are live,
   *  'legacy' when the proven typeahead is (the default + fallback). */
  source: 'gateway' | 'legacy';
  /**
   * The SHOWN source answered with a REFUSAL, not a result: it did not read its
   * sources, and `groups` therefore holds whatever was on screen before rather
   * than an answer. A panel that renders "no matches" must consult this first,
   * or it states on the server's behalf that there is nothing to find.
   *
   * Always `false` on the gateway path: the gateway reports its own outage
   * through `unavailable`, which is what makes this hook fall back at all, so a
   * legacy refusal is never what the gateway is showing.
   */
  refused: boolean;
  /**
   * census-discovery §80 (DV-83, D-W10-S1-2) — the SHOWN source answered with a
   * `coverage: "partial"` refusal: its groups are real, and some sources were not
   * read, so the list may be missing things. The panel says so; it never renders
   * such an answer as a complete one.
   */
  incomplete: boolean;
  /**
   * §35 — record an EXPLICIT pick of a shown row as selection memory. Call it
   * from the screen's suggestion-pick handler. Fire-and-forget, fail-soft, and a
   * no-op for a legacy-typeahead row or a non-recordable one, so a caller may
   * invoke it unconditionally and must never gate navigation on it.
   */
  recordPick: (row: { id?: string | null } | null | undefined) => void;
}

export function useGlobalSearchSuggestions(
  query: string,
  opts: UseGlobalSearchSuggestionsOpts = {},
): GlobalSearchSuggestionsResult {
  const { lat, lng, city, tz, surface = 'search', enabled = true } = opts;

  // Bounded session context forwarded to the gateway (§16/§41). Coarse coords +
  // timezone + surface only — never persistent preferences.
  const sessionContext = useMemo<InputSessionContext>(() => {
    const s: InputSessionContext = { surface };
    if (lat != null) s.lat = lat;
    if (lng != null) s.lng = lng;
    if (tz) s.tz = tz;
    return s;
  }, [lat, lng, tz, surface]);

  const gateway = useInputAssistance({
    fieldId: SEARCH_FIELD_IDS.globalSearch,
    context: 'global_search',
    text: query,
    sessionContext,
    // §48 capability handshake (census G343). This surface does NOT render the
    // shared overlay: it maps rows through `globalSearch.ts` and
    // `smartActions.ts`, which between them resolve `open_entity`,
    // `submit_search` and `add_to_trip` and DROP everything else on arrival —
    // `share_entity`, `drop_pin`, `open_compass`. The census's words for that
    // were "graceful degradation, not negotiation — the server keeps spending
    // work on rows it will never see used". Declaring the three makes it a
    // negotiation: the serve stops building them. The declaration is derived
    // from `DISPATCHABLE_ACTION_TYPES` itself, so it cannot drift away from
    // what this screen really dispatches.
    capabilities: GLOBAL_SEARCH_CAPABILITIES,
    enabled,
  });

  // A08 / E-9 (census-discovery §80, register D-W10-S1-4) — the PROVING WINDOW
  // is retired. Until §80 a latch here kept the legacy typeahead running until
  // the gateway had produced a row on the mount, so a first keystroke — and a
  // mount whose queries never matched — cost two requests (§53.4 reason 2). A
  // gateway that has not answered YET has not failed; §38's failure signal is
  // `unavailable` (404/405/501, offline, no token, an unreadable schema), and
  // only that turns the legacy typeahead on. It turns off again on the next
  // successful serve, because `unavailable` clears there.

  // The fallback runs exactly while it is the fallback for something.
  const legacyEnabled = enabled && (gateway.unavailable || !gateway.policyAuthoritative); usePolicyRefreshOnUse(enabled && !gateway.policyAuthoritative && query.trim().length > 0, query.trim()); // §80 round 3 (D-W10-S1-4): no authoritative policy = the gateway cannot serve, so the fallback runs and the table is asked for again
  const shownRef = useRef<'gateway' | 'legacy'>('gateway'); const handoff = enabled && !gateway.unavailable && gateway.policyAuthoritative && shownRef.current === 'legacy' && gateway.answeredText !== query.trim(); // §80 round 4 (D-W10-S1-4): the screen showed legacy rows and the gateway has not yet ANSWERED this query, so the legacy rows, and the hook that keeps them current, stay until it has
  // Proven path — the fallback. `enabled: false` stops its fetching entirely
  // (useSearchSuggestions.ts:49), which is the whole of the A08 consolidation.
  const legacy = useSearchSuggestions(query, { lat, lng, city, enabled: legacyEnabled || handoff });

  const gatewayGroups = useMemo(
    () => mapSuggestionsToGroups(gateway.suggestions, query),
    [gateway.suggestions, query],
  );

  // §21 smart-action chips lifted out of the same gateway rows (add_to_trip).
  const gatewayActions = useMemo(
    () => (gateway.unavailable ? [] : extractActionSuggestions(gateway.suggestions)),
    [gateway.suggestions, gateway.unavailable],
  );

  const gatewayHasRows = gatewayGroups.some((g) => g.items.length > 0);
  // Prefer the gateway when it is enabled, available, and either
  //   - it actually has content — grouped rows OR a smart-action chip (an "add
  //     to trip" parse can yield an action with no search rows; it must still
  //     surface) — so it never replaces a live legacy list with an empty one (nor, since round 4, before it has ANSWERED the current query: `handoff`); or
  //   - the legacy hook is not running (A08), in which case the gateway is the
  //     only source and falling back would mean falling back to nothing.
  const preferGateway =
    enabled && !gateway.unavailable && gateway.policyAuthoritative && !handoff && (!legacyEnabled || gatewayHasRows || gatewayActions.length > 0);

  // §35 — the write half of Phase 8 personalization for this surface. Before
  // this existed, `global_search` selection memory had exactly one writer in the
  // whole app (SmartInput, mounted only on the Wall header pill), so the search
  // SCREEN read a memory it could never contribute to. Only fires for rows this
  // hook actually served from the gateway; a legacy row maps to no suggestion
  // and is silently skipped.
  const recordPick = useCallback(
    (row: { id?: string | null } | null | undefined) => {
      if (!preferGateway) return;
      const suggestion = findSuggestionForRow(gateway.suggestions, row);
      if (!suggestion) return;
      if (gateway.policy) emitInputEvent('suggestion_selected', gateway.policy.fieldId, gateway.policy.context,
        { suggestionType: suggestion.type, source: suggestion.source }, gateway.policy.telemetryPolicy, gateway.requestId);
      recordSuggestionSelection(suggestion, { policy: gateway.policy, query });
    },
    [preferGateway, gateway.suggestions, gateway.policy, gateway.requestId, query],
  );
  const shown = preferGateway ? 'gateway' : 'legacy'; useEffect(() => { if (enabled) shownRef.current = shown; }, [enabled, shown]); // round 4: what the screen last showed, read by the next render's handoff
  return {
    groups: preferGateway ? gatewayGroups : legacy.groups,
    actionSuggestions: preferGateway ? gatewayActions : [],
    loading: preferGateway ? gateway.loading : legacy.loading,
    source: preferGateway ? 'gateway' : 'legacy',
    refused: preferGateway ? gateway.refusal?.coverage === 'nothing' || !!gateway.failed : legacy.refused, incomplete: preferGateway ? gateway.refusal?.coverage === 'partial' : legacy.incomplete,
    recordPick,
  };
}

/**
 * census-discovery §80 round 3 (register D-W10-S1-4, "The missing policy").
 *
 * While the search field is being USED without an authoritative policy, ask the
 * authority for the table again — on each keystroke, which
 * `policyRefreshOnUse.ts` throttles to one attempt per
 * `POLICY_RETRY_MIN_GAP_MS` with one in flight — and re-render when a table lands so the mounted
 * screen moves back to the gateway without waiting for another keystroke. The
 * gateway hook keys its resolved policy on `policyEpoch()`, so that re-render is
 * all it needs to read the new table.
 */
function usePolicyRefreshOnUse(wanted: boolean, typed: string): void {
  const [, setLanded] = useState(0);
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    void refreshPolicyOnUse().then((outcome) => {
      if (live && outcome === 'installed') setLanded((n) => n + 1);
    });
    return () => { live = false; };
  }, [wanted, typed]);
}
