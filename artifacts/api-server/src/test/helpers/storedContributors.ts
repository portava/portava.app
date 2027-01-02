/**
 * Contributor ids the way intel_observations holds them since migration 3002:
 * not the account, but an id that changes every week. Plus the two functions of
 * migration 3310 that can say something about them.
 *
 * The derivation is emulated (one id per account and week). What the tests rest
 * on is only what 3002 guarantees: two people never share an id, and one person
 * has a different one each week.
 */
import type { OracleRpc, Row } from "./postgrestOracle.js";

export const account = (n: number): string => `50000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const storedId = (accountId: string, weeksAgo: number): string =>
  `6${String(weeksAgo).padStart(7, "0")}-0000-4000-8000-${accountId.slice(-12)}`;

/** Weeks the database still holds a pepper for: its 180-day retention. */
const LIVE_WEEKS = Array.from({ length: 27 }, (_, w) => w);

export const consentRow = (accountId: string): Row => ({ user_id: accountId, enabled: true, withdrawn_at: null });

/** 3310's functions over `consent`, which is read at call time, so a withdrawal counts at once. */
export function contributorRpcs(consent: Row[]): Record<string, OracleRpc> {
  return {
    intel_consented_contributor_tokens: ({ p_tokens }) => {
      const consenting = new Set(consent
        .filter((c) => c.enabled === true && c.withdrawn_at === null)
        .flatMap((c) => [c.user_id, ...LIVE_WEEKS.map((w) => storedId(c.user_id, w))]));
      return { data: (p_tokens as string[]).filter((t) => consenting.has(t)), error: null };
    },
    intel_contributor_tokens_for_actor: ({ p_actor_id }) => ({
      data: LIVE_WEEKS.map((w) => storedId(String(p_actor_id), w)), error: null,
    }),
  };
}
