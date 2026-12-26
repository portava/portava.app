/**
 * Contributor ids the way intel_observations holds them since migration 3002:
 * not the account, but an id that changes every week. Plus the functions of
 * migrations 3310 and 4424 that can say something about them.
 *
 * The derivation is emulated (one id per account and week). What the tests rest
 * on is only what 3002 guarantees: two people never share an id, and one person
 * has a different one each week. That `countCohorts` counts as the function of
 * 4424 does is checked against the function itself, in
 * src/test/db/intelPatternCohorts.db.test.ts.
 */
import type { OracleRpc, Row } from "./postgrestOracle.js";

export const account = (n: number): string => `50000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const storedId = (accountId: string, weeksAgo: number): string =>
  `6${String(weeksAgo).padStart(7, "0")}-0000-4000-8000-${accountId.slice(-12)}`;

/** Weeks the database still holds a pepper for: its 180-day retention. */
const LIVE_WEEKS = Array.from({ length: 27 }, (_, w) => w);

export const consentRow = (accountId: string): Row => ({ user_id: accountId, enabled: true, withdrawn_at: null });

/** What intel_pattern_cohorts (4424) is called with, one entry per report in each. */
export interface CohortArgs { p_group: number[]; p_contributor: string[]; p_value: number[]; p_at: string[] }

/** 4424's function. `personOf` names the consenting person behind a stored id, or nobody. */
export function countCohorts({ p_group, p_contributor, p_value, p_at }: CohortArgs, personOf: (id: string) => string | undefined): number[][] {
  const reports = p_group
    .map((group, i) => ({ group, person: personOf(p_contributor[i]!), value: p_value[i]!, at: Date.parse(p_at[i]!), day: p_at[i]!.slice(0, 10) }))
    .filter((r) => r.person !== undefined);
  return [...new Set(reports.map((r) => r.group))].sort((a, b) => a - b).flatMap((group) => {
    const own = reports.filter((r) => r.group === group);
    const last = new Map<string, { value: number; at: number }>();
    for (const r of own) {
      const kept = last.get(r.person!);
      if (!kept || r.at > kept.at || (r.at === kept.at && r.value < kept.value)) last.set(r.person!, r);
    }
    if (last.size < 15) return [];
    const votes = new Map<number, number>();
    for (const { value } of last.values()) votes.set(value, (votes.get(value) ?? 0) + 1);
    const [value, most] = [...votes].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]!;
    return [[group, last.size, new Set(own.map((r) => `${r.person}|${r.day}`)).size, own.length, new Set(own.map((r) => r.day)).size, value, most]];
  });
}

/** The functions over `consent`, which is read at call time, so a withdrawal counts at once. */
export function contributorRpcs(consent: Row[]): Record<string, OracleRpc> {
  const accountOf = () => new Map(consent
    .filter((c) => c.enabled === true && c.withdrawn_at === null)
    .flatMap((c) => [c.user_id, ...LIVE_WEEKS.map((w) => storedId(c.user_id, w))].map((id) => [id, c.user_id] as [string, string])));
  return {
    intel_consented_contributor_tokens: ({ p_tokens }) => {
      const consenting = accountOf();
      return { data: (p_tokens as string[]).filter((t) => consenting.has(t)), error: null };
    },
    intel_contributor_tokens_for_actor: ({ p_actor_id }) => ({
      data: LIVE_WEEKS.map((w) => storedId(String(p_actor_id), w)), error: null,
    }),
    intel_pattern_cohorts: (args) => {
      const people = accountOf();
      return { data: countCohorts(args as unknown as CohortArgs, (id) => people.get(id)), error: null };
    },
  };
}
