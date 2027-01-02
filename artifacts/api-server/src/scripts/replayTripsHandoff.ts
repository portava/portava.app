import { readFileSync } from 'node:fs';
import { issueTripsProposals, checkSelectedTrip, type TripsJob } from '../lib/masterRanking/tripsHandoff.js';
import { rankProtectedPortfolio } from '../lib/masterRanking/portfolio.js';
import type { Snapshot } from '../lib/masterRanking/shadow.js';

interface Fixture {
  name: string;
  issued: Snapshot;
  current: Omit<TripsJob, 'proposal' | 'review'>;
}
const cases: Fixture[] = JSON.parse(readFileSync(process.argv[2]!, 'utf8'));
const outcomes = [];
for (const item of cases) {
  const { issued, current } = item;
  const ranked = rankProtectedPortfolio(issued.candidates, issued.context);
  const [proposal] = issueTripsProposals(issued, ranked.menu.result);
  if (!proposal) throw new Error('Missing fixture proposal');
  const job = { ...current, proposal, review: 'trusted-fixture' };
  const result = await checkSelectedTrip({ item: proposal.candidate_id, viewer: proposal.viewer_id,
    device: 'fixture', response: 'fixture' }, async () => job, () => current.context.now_s);
  outcomes.push({ name: item.name, proposal, result });
}
process.stdout.write(JSON.stringify(outcomes));
