import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { rankProtectedPortfolio } from '../lib/masterRanking/portfolio.js';

const source = new URL('../../../../docs/qualification/pulse-trips/portfolio-beam.json', import.meta.url);
const fixture = JSON.parse(readFileSync(source, 'utf8'));
const candidates = fixture.rows.map((row: object) => ({ ...fixture.common, ...row }));
const originalOrder = ['c020', 'c022', 'c009', 'c042', 'c029', 'c028', 'c011', 'c037'];
const cases = [
  { surface: 'discovery', utility: 57029, order: originalOrder },
  { surface: 'pulse', utility: 53399, order: ['c020', 'c022', 'c009', 'c029', 'c042', 'c028', 'c011', 'c037'] },
  { surface: 'trip_planning', utility: 56962, order: originalOrder },
];
for (const { surface, utility, order } of cases) {
  test(surface + ' repairs the retained 48-candidate beam miss', () => {
    const result = rankProtectedPortfolio(candidates, { ...fixture.context, surface });
    assert.equal(result.portfolio_objective.cardinality, 7);
    assert.equal(result.ranking_scope, 'protected_seed');
    assert.equal(result.ranking_optimal_for_portfolio, false);
    assert.deepEqual(result.menu.result.objective, { cardinality: 8, exploration: 1, utility_and_coverage_bp: utility });
    assert.deepEqual(result.menu.result.items.map(row => row.candidate_id), order);
  });
}
test('equal objectives keep the full portfolio and report its optimality', () => {
  const result = rankProtectedPortfolio(candidates.slice(0, 1), { ...fixture.context, surface: 'pulse' });
  assert.deepEqual(result.seed_objective, result.portfolio_objective);
  assert.equal(result.ranking_scope, 'portfolio');
  assert.equal(result.ranking_optimal_for_portfolio, true);
});
