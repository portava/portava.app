/**
 * What the database does to `actor_id` in intel_observations, intel_evidence and
 * intel_confirmations, for fakes that hold rows in memory.
 *
 * Migration 3002 puts a BEFORE INSERT trigger on the three tables: the account id
 * that the server sends is replaced by a token that changes every 7 days. A
 * fixture that stores the account id describes a table that no longer exists, and
 * a reader that filters on the account id passes on it and finds nothing in
 * production. Migration 3310 adds the function that gives an account its tokens.
 *
 * The derivation is the one of 3002 (intel_contributor_token_for_pepper), with a
 * made-up pepper for each week.
 */
import { createHash } from "node:crypto";
import {
  CONSENTED_CONTRIBUTORS_RPC,
  CONTRIBUTOR_TOKEN_MARKER_RPC,
  CONTRIBUTOR_TOKENS_FOR_ACTOR_RPC,
} from "../../lib/intelConsent.js";

const WEEK_MS = 604_800_000;
export const thisWeek = (): number => Math.floor(Date.now() / WEEK_MS);
const pepperOf = (week: number): string => `fixture-pepper-${week}`;

/** The value the table holds for a row that `accountId` wrote in `week`. */
export function weeklyId(accountId: string, week: number = thisWeek()): string {
  const hex = createHash("sha256").update(`intel-contributor/v1|${week}|${accountId}|${pepperOf(week)}`).digest("hex");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join("-");
}

/**
 *   readable     3002 and 3310 are applied, as in production
 *   no_function  3002 is applied and 3310 is not: nobody can say which ids are whose
 *   failing      both are applied, and the function that gives the ids fails
 */
export type ContributorIdState = "readable" | "no_function" | "failing";

/** The `.rpc` of a fake client. Any other function is absent, as PostgREST says it. */
export function contributorIdRpc(state: ContributorIdState = "readable") {
  return async (fn: string, args: any): Promise<{ data: any; error: any }> => {
    if (fn === CONTRIBUTOR_TOKEN_MARKER_RPC) {
      return { data: args?.p_actor_id ? weeklyId(args.p_actor_id) : null, error: null };
    }
    if (state !== "no_function" && fn === CONSENTED_CONTRIBUTORS_RPC) return { data: [], error: null };
    if (state !== "no_function" && fn === CONTRIBUTOR_TOKENS_FOR_ACTOR_RPC) {
      if (state === "failing") return { data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } };
      const now = thisWeek();
      return { data: [now - 1, now].map((week) => weeklyId(args.p_actor_id, week)), error: null };
    }
    return { data: null, error: { code: "PGRST202", message: `Could not find the function public.${fn} in the schema cache` } };
  };
}
