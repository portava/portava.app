/**
 * Global Input Intelligence — the client gateway to the suggest endpoint.
 *
 * Thin fetch client for the canonical `POST /input-assistance/suggest` (spec
 * §41). Mirrors the app's established service conventions (apiBase +
 * refresh-first token from apiToken.ts, `{ ok }` result envelope, never throws).
 *
 * DEGRADE-GRACEFULLY CONTRACT (§38 failure fallback ladder): the backend is
 * built by a parallel effort and may land separately. If the endpoint is
 * missing (404 / 501) or the network fails, this returns `{ ok: false,
 * unavailable: true }` so the hook shows "no suggestions" instead of an error —
 * the input UI must never collapse because assistance is offline.
 *
 * This module imports the Supabase-backed token helper, so it must NOT be
 * imported by node:test files (those exclude RN). Hooks import it; tests do not.
 */
import { freshToken as freshApiToken } from '../../../services/apiToken.ts';
import type {
  InputSuggestion,
  SuggestRequest,
  SuggestResult,
} from '../types/inputSuggestion.ts';
import { inputPolicyVersion } from '../contexts/inputContexts.ts';
import { sharedPolicyStore } from './policyStore.ts';
import { buildSuggestBody } from './suggestBody.ts';
import { parseSuggestBody, isSchemaCompatible, type RawSuggestBody } from './suggestResponse.ts';
import { CLIENT_SCHEMA_VERSION } from '../contexts/clientCapabilities.ts';

import { withInputBudget, SUGGEST_TIMEOUT_MS } from './requestBudget.ts';
export { SUGGEST_TIMEOUT_MS } from './requestBudget.ts';

function apiBase(): string {
  return process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
}

async function freshToken(): Promise<string | null> {
  try {
    return await freshApiToken();
  } catch {
    return null;
  }
}

/** Endpoint statuses that mean "backend not deployed here" → degrade silently. */
function isUnavailableStatus(status: number): boolean {
  return status === 404 || status === 405 || status === 408 || status === 429 || status >= 500;
}

/**
 * Request suggestions for a field. Never throws.
 *
 * @param req     the §41 request body (context, fieldId, text, limit, sessionContext)
 * @param signal  AbortSignal so the caller can cancel a superseded keystroke (§33)
 */
export async function requestSuggestions(
  req: SuggestRequest,
  signal?: AbortSignal,
): Promise<SuggestResult> {
  const base = apiBase();
  if (!base) {
    return { ok: false, aborted: false, unavailable: true, error: tr('input.apiNotConfigured') };
  }

  const budget = withInputBudget(signal);
  try {
    const token = await budget.wait(freshToken);
    if (!token) return { ok: false, aborted: false, unavailable: true, error: tr('input.notSignedIn') };
    if (!budget.current(token)) return { ok: false, aborted: true, unavailable: false, error: tr('input.accountChanged') };
    const res = await budget.fetch(base, '/api/input-assistance/suggest', token, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(buildSuggestBody(req)),
    });

    if (!res.ok) {
      return {
        ok: false,
        aborted: false,
        unavailable: isUnavailableStatus(res.status),
        error: `HTTP ${res.status}`,
      };
    }

    // The envelope's coercions live in `suggestResponse.ts` — a pure module —
    // because this one imports the Supabase-backed token helper and therefore
    // cannot be reached by a node:test. Inline, they were unprovable.
    const parsed = parseSuggestBody((await budget.wait(() => res.json())) as RawSuggestBody);

    // §48 (census G341) — a serve whose RESPONSE SHAPE is newer than this build
    // is not an error and not an empty result: it is assistance this client
    // cannot safely read. `unavailable` is §38's own word for that, and it is
    // what makes the field fall back to its local zero-state instead of
    // rendering rows out of a shape it does not know.
    if (!isSchemaCompatible(parsed.schemaVersion, CLIENT_SCHEMA_VERSION)) {
      return {
        ok: false,
        aborted: false,
        unavailable: true,
        error: tr('input.unsupportedSuggestionSchemaBuildReads', { schemaVersion: parsed.schemaVersion ?? '', clientSchemaVersion: CLIENT_SCHEMA_VERSION }),
      };
    }

    // The authority's own statement of which policy table produced this serve.
    // Recording it is what lets the store notice, under a live session, that
    // the table it holds has been retired — §48's promise, which had no
    // mechanism behind it while there was no endpoint to refetch from.
    sharedPolicyStore.noteServedVersion(parsed.policyVersion ?? null);

    return {
      ok: true,
      requestId: parsed.requestId,
      // §48 SKEW DETECTION, which this line used to defeat. It read
      // `?? INPUT_POLICY_VERSION` — a constant baked in at BUILD time — so a
      // deployment that sent no version was reported as running whatever
      // version the client was compiled against. The one field designed to
      // notice skew always agreed with itself. It now falls back to what the
      // store actually HOLDS (`'unfetched'` when it holds nothing).
      policyVersion: parsed.policyVersion ?? inputPolicyVersion(),
      suggestions: parsed.suggestions,
      // §44/§57 serve latency (census G372). ABSENT, never 0, when the server
      // did not send it — see suggestResponse.ts.
      serverMs: parsed.serverMs,
      schemaVersion: parsed.schemaVersion ?? undefined,
      // census-discovery §80 — coverage, when the serve did not read everything.
      ...(parsed.refusal ? { refusal: parsed.refusal } : {}),
    };
  } catch (e) {
    // census-discovery §80: a request that ran out of budget is a HUNG gateway,
    // and a hung gateway is an unavailable one (§38) — so the field falls back.
    // Only the CALLER's own abort (a superseded keystroke) is `aborted`.
    if (budget.timedOut()) {
      return { ok: false, aborted: false, unavailable: true, error: tr('input.timedOutAfterMs', { suggestTimeoutMs: SUGGEST_TIMEOUT_MS }) };
    }
    const aborted = e instanceof Error && e.name === 'AbortError';
    // A network failure (backend unreachable) is treated as unavailable, not a
    // hard error — the field falls back to local/cached suggestions (§38).
    return { ok: false, aborted, unavailable: !aborted, error: tr('common.networkError') };
  } finally {
    budget.done();
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// census-discovery §80 (A08 reason 3) — the Map search sheet's field.
//
// The same endpoint, token and base as `requestSuggestions`; a different
// PROJECTION, because the `map.search` field is served as a search page (see
// `search/mapSearch.ts`). Never throws. The error strings are the ones
// `services/discovery.ts` `searchUnified` gave the sheet before, so the sheet's
// error line reads as it always did.
// ─────────────────────────────────────────────────────────────────────────────
export async function requestMapSearchPage(
  query: string,
  opts: MapSearchOpts = {},
  signal?: AbortSignal,
): Promise<MapSearchPageResult> {
  const base = apiBase();
  if (!base) return { ok: false, error: tr('input.apiNotConfigured') };
  const budget = withInputBudget(signal);
  try {
    const token = await budget.wait(freshToken);
    if (!token) return { ok: false, error: tr('input.notSignedIn') };
    if (!budget.current(token)) return { ok: false, error: tr('input.accountChanged') };
    const res = await budget.fetch(base, '/api/input-assistance/suggest', token, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(buildMapSearchBody(query, opts)),
    });
    if (!res.ok) {
      const body = (await budget.wait(() => res.json()).catch(() => ({}))) as Record<string, unknown>;
      return { ok: false, error: (body.message as string) ?? `HTTP ${res.status}` };
    }
    return { ok: true, ...parseMapSearchEnvelope(await budget.wait(() => res.json())) };
  } catch {
    return { ok: false, error: tr('input.networkErrorCheckConnection') };
  } finally {
    budget.done();
  }
}

import {
  buildMapSearchBody,
  parseMapSearchEnvelope,
  type MapSearchOpts,
  type MapSearchPageResult,
} from '../search/mapSearch.ts'; import { tr } from '../../../i18n/index.ts';
