/** The policy the planner waits for, made of what the owner approved.
 *
 * policy.ts says that the owner's answer is a policy and not another rewrite of the
 * deletion. The answers are in lib/deletion/approvals.ts, group by group, so this only
 * hands them on: a table with a yes gets its fate and says whose word that is, and a table
 * without one is not named, so the planner goes on calling it unresolved. Without any yes
 * the result is UNSET_POLICY itself.
 *
 * It stands here and not beside the approvals because policy.ts reads lib/deletion, and
 * nothing there reads a service. */
import { createHash } from 'node:crypto';
import { APPROVALS, approvedProposals, type Approval } from '../../lib/deletion/approvals.js';
import { PROPOSAL_GROUPS, TABLE_PROPOSALS, type Fate, type ProposalGroup, type TableProposal } from '../../lib/deletion/proposals/index.js';
import { UNSET_POLICY, type DeletionPolicy, type PolicyFate } from './policy.js';

/** `ask` has none: it proposes nothing, and approvedProposals never lets it through. */
const POLICY_FATE: Readonly<Record<Exclude<Fate, 'ask'>, PolicyFate>> = { goes: 'DELETE', remove: 'DELETE', unname: 'ANONYMIZE', keep: 'RETAIN' };

export function approvedPolicy(proposals: readonly TableProposal[] = TABLE_PROPOSALS, groups: readonly ProposalGroup[] = PROPOSAL_GROUPS, approvals: readonly Approval[] = APPROVALS): DeletionPolicy {
  const { approved } = approvedProposals(proposals, approvals);
  if (approved.length === 0) return UNSET_POLICY;
  const lines = approvals.filter(({ group }) => approved.some(proposal => proposal.group === group)).sort((a, b) => (a.group < b.group ? -1 : 1));
  const entries = approved.flatMap(({ table, group, fate, why }) => (fate === 'ask' ? [] : [{
    table, fate: POLICY_FATE[fate], reason: why,
    authority: `owner, ${lines.find(line => line.group === group)!.on}, ${groups.find(({ id }) => id === group)?.title ?? group}`,
    // The owner saw this table in the list, with what happens to it, and said yes.
    overridesRetentionSignal: true,
  }]));
  const digest = createHash('sha256').update(JSON.stringify(lines.map(({ group, digest: list }) => [group, list]))).digest('hex');
  return { version: `approved-${lines.map(({ on }) => on).sort().at(-1)}-${digest.slice(0, 12)}`, entries };
}
