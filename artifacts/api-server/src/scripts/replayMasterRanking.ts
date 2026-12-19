// Reads the shared JSON corpus on disk. No HTTP, database, or serving telemetry.
import { readFileSync } from 'node:fs';
import { rankMasterMenu, scoreMasterCandidates } from '../lib/masterRanking/rank.js';
import { RankingError } from '../lib/masterRanking/contract.js';

const cases: { name: string; candidates: unknown; context: unknown }[] =
  JSON.parse(readFileSync(process.argv[2]!, 'utf8'));
const results = cases.map(({ name, candidates, context }) => {
  try {
    const { rows, rejected } = scoreMasterCandidates(candidates, context);
    const scored = rows.map(({ candidate, features, utility, timing, tie, explorer }) => ({
      id: candidate.candidate_id, features, utility, timing, tie, explorer,
    }));
    return { name, ...rankMasterMenu(candidates, context), scored, rejected: Object.fromEntries(rejected) };
  } catch (error) {
    if (!(error instanceof RankingError)) throw error;
    return { name, error: error.code };
  }
});
process.stdout.write(JSON.stringify(results) + '\n');
