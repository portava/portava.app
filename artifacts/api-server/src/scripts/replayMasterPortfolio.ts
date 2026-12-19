// Local differential runner. The input file contains only synthetic master cases.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rankProtectedPortfolio } from '../lib/masterRanking/portfolio.js';
import { compareEventMenu, type Snapshot } from '../lib/masterRanking/shadow.js';

interface Replay {
  name: string;
  candidates: Snapshot['candidates'];
  context: Omit<Snapshot['context'], 'surface'> & { surface: Snapshot['context']['surface'] | 'discovery' };
  budget: number;
  verified: string[];
}
const cases: Replay[] = JSON.parse(readFileSync(process.argv[2]!, 'utf8'));
const results = [];
for (const item of cases) {
  const { context, candidates, budget, verified } = item;
  const result = rankProtectedPortfolio(candidates, context, budget, new Set(verified));
  const { surface, viewer_id, now_s } = context;
  if ((surface === 'pulse' || surface === 'trip_planning') && item.name.endsWith('/48')) {
    const tripId = surface === 'trip_planning' ? 'fixture-trip' : null;
    const data = { context: { ...context, surface }, candidates, city: 'hcm', tripId,
      guards: Object.fromEntries(candidates.map(c => [c.candidate_id, 1])),
      retrieval: { examined: candidates.length, truncated_channels: [], pool_truncated: false, conflicts: 0 } };
    let reads = 0, observed = false;
    await compareEventMenu({
      catalog: 'discovery', nowSeconds: () => now_s,
      async read() { reads++; return data; },
      observe(comparison, diagnostic) {
        assert.deepEqual(comparison, { status: 'ranked', menu: result.menu });
        assert.ok(diagnostic && 'retrieval' in diagnostic && diagnostic.retrieval);
        assert.equal(diagnostic.served, false);
        assert.equal(diagnostic.retrieval.ranking_scope, result.ranking_scope);
        assert.equal(diagnostic.retrieval.ranking_optimal_for_portfolio, result.ranking_optimal_for_portfolio);
        observed = true;
      },
    }, { surface, viewerId: viewer_id, city: data.city, tripId, eventIds: [] }, 'fixture-digest');
    assert.equal(reads, 2);
    assert.ok(observed);
  }
  results.push({ name: item.name, ...result });
}
process.stdout.write(JSON.stringify(results) + '\n');
