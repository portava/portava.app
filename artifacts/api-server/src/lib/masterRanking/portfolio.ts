import { integer } from './contract.js';
import { rankScoredMenu, scoreMasterCandidates, type Scored } from './rank.js';

type Edge = { to: number; capacity: number; reverse: number };

/** Maximum feasible menu under one-per-place and two-per-known-creator caps.
 * Node and edge insertion order follows the retained witness construction. */
function flow(rows: Scored[], limit: number, reservedCreator: string | null) {
  if (!limit || !rows.length) return [];
  const source = 0, sink = 1;
  const graph: Edge[][] = [[], []];
  function node() { return graph.push([]) - 1; }
  function edge(from: number, to: number, capacity: number) {
    const forward = { to, capacity, reverse: graph[to]!.length };
    graph[to]!.push({ to: from, capacity: 0, reverse: graph[from]!.length });
    graph[from]!.push(forward);
    return forward;
  }
  const places = new Map<string, number>();
  for (const { candidate } of rows) {
    if (!places.has(candidate.place_id)) places.set(candidate.place_id, node());
  }
  for (const place of places.values()) edge(source, place, 1);
  const creators = new Map<string, number>();
  const capacities = new Map<number, number>();
  const picks = rows.map(({ candidate }) => {
    const item = node();
    const creator = candidate.creator_id;
    const bucket = creator === null ? node() : creators.get(creator) ?? node();
    if (creator !== null) creators.set(creator, bucket);
    const pick = edge(places.get(candidate.place_id)!, item, 1);
    edge(item, bucket, 1);
    capacities.set(bucket, creator === null || creator === reservedCreator ? 1 : 2);
    return pick;
  });
  for (const [bucket, capacity] of capacities) edge(bucket, sink, capacity);

  for (let count = 0; count < limit; count++) {
    const parent = new Int32Array(graph.length).fill(-1);
    const path: Edge[] = [];
    const queue = [source];
    parent[source] = source;
    for (let i = 0; i < queue.length && parent[sink] === -1; i++) {
      const current = queue[i]!;
      for (const link of graph[current]!) {
        if (!link.capacity || parent[link.to] !== -1) continue;
        parent[link.to] = current;
        path[link.to] = link;
        queue.push(link.to);
      }
    }
    if (parent[sink] === -1) break;
    for (let next = sink; next !== source; next = parent[next]!) {
      const link = path[next]!;
      link.capacity--;
      graph[next]![link.reverse]!.capacity++;
    }
  }
  return rows.filter((_, index) => picks[index]!.capacity === 0);
}

function protectedSeed(rows: Scored[], k: number) {
  let witness = flow(rows, k, null);
  const failed = new Map<string, Set<string | null>>();
  for (const explorer of rows) {
    if (!explorer.explorer) continue;
    const { place_id, creator_id } = explorer.candidate;
    if (failed.get(place_id)?.has(creator_id)) continue;
    const rest = flow(rows.filter(r => r.candidate.place_id !== place_id), witness.length - 1, creator_id);
    if (rest.length + 1 === witness.length) {
      witness = [explorer, ...rest];
      break;
    }
    const creators = failed.get(place_id) ?? new Set<string | null>();
    creators.add(creator_id);
    failed.set(place_id, creators);
  }
  const ids = new Set(witness);
  if (rows[0]) ids.add(rows[0]); // Keep the threshold for exploration stable in both ranks.
  return rows.filter(r => ids.has(r));
}

const id = (row: Scored) => row.candidate.candidate_id;
function tieOrder(a: Scored, b: Scored) {
  return a.tie < b.tie ? -1 : a.tie > b.tie ? 1 : Buffer.compare(Buffer.from(id(a)), Buffer.from(id(b)));
}

function fillPortfolio(rows: Scored[], seed: Scored[], budget: number,
  interests: Record<string, number>, verified: ReadonlySet<string>) {
  const protectedRows = new Set(seed);
  const rest = rows.filter(r => !protectedRows.has(r));
  if (rows.length <= budget) return [...seed, ...rest];
  if (seed.length === budget) return seed;

  const maxWeight = Math.max(0, ...Object.values(interests));
  const bonuses = new Map(Object.entries(interests).map(([category, weight]) =>
    [category, maxWeight ? Math.floor(2000 * weight / maxWeight) : 0]));
  function gain(row: Scored, covered: Set<string>, add: boolean) {
    let value = row.utility;
    function credit(key: string, bonus: number) {
      if (!covered.has(key)) value += bonus;
      if (add) covered.add(key);
    }
    const c = row.candidate;
    credit('place:' + c.place_id, 500);
    if (c.creator_id !== null && verified.has(c.candidate_id)) credit('creator:' + c.creator_id, 500);
    for (const category of c.categories) credit('category:' + category, bonuses.get(category) ?? 0);
    return value;
  }
  const covered = new Set<string>();
  for (const row of seed) gain(row, covered, true);
  const count = budget - seed.length;
  if (rows.length <= 18) {
    // Enumerate in set-tie order. Equal objectives retain the first combination.
    const ordered = [...rest].sort(tieOrder);
    const trial: Scored[] = [];
    let best: Scored[] = [], bestValue = -1;
    function visit(start: number) {
      if (trial.length === count) {
        const seen = new Set(covered);
        const value = trial.reduce((sum, row) => sum + gain(row, seen, true), 0);
        if (value > bestValue) { best = [...trial]; bestValue = value; }
        return;
      }
      for (let i = start; i <= ordered.length - (count - trial.length); i++) {
        trial.push(ordered[i]!);
        visit(i + 1);
        trial.pop();
      }
    }
    visit(0);
    const chosen = new Set(best);
    return [...seed, ...rest.filter(r => chosen.has(r))];
  }
  const chosen = [...seed];
  while (chosen.length < budget) {
    let best = 0, bestGain = -1;
    for (let i = 0; i < rest.length; i++) {
      const row = rest[i]!;
      const value = gain(row, covered, false);
      if (value > bestGain || (value === bestGain && tieOrder(row, rest[best]!) < 0)) {
        best = i;
        bestGain = value;
      }
    }
    const [row] = rest.splice(best, 1);
    gain(row!, covered, true);
    chosen.push(row!);
  }
  return chosen;
}

/** Server-side selection from one examined owner snapshot. Creator bonuses
 * require an explicit verification fact for the candidate. */
export function rankProtectedPortfolio(candidates: unknown, rawContext: unknown, budget = 256,
  verified: ReadonlySet<string> = new Set()) {
  const { context, rows, rejections } = scoreMasterCandidates(candidates, rawContext, true);
  integer(budget, context.k + 1, 256);
  const seed = protectedSeed(rows, context.k);
  const chosen = fillPortfolio(rows, seed, budget, context.session_interests, verified);
  const membership = new Set(chosen);
  const rankedRows = rows.filter(row => membership.has(row));
  const routes = Object.fromEntries(chosen.map(({ candidate: c }) => [c.place_id, context.routes[c.place_id]!]));
  const finalContext = { ...context, routes };
  const full = rankScoredMenu(rankedRows, finalContext);
  const protectedRank = rankScoredMenu(seed, finalContext);
  const a = protectedRank.objective, b = full.objective;
  const improvement = a.cardinality - b.cardinality || a.exploration - b.exploration ||
    a.utility_and_coverage_bp - b.utility_and_coverage_bp;
  const repaired = improvement > 0;
  return {
    menu: { rejections, result: repaired ? protectedRank : full },
    ranking_scope: repaired ? 'protected_seed' as const : 'portfolio' as const,
    ranking_optimal_for_portfolio: !repaired && full.optimal,
    selected_ids: chosen.map(id), seed_ids: seed.map(id),
    portfolio_objective: b, seed_objective: a,
  };
}
