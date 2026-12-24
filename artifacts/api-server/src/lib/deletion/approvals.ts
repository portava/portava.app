/** What the owner said yes to, group by group.
 *
 * One line is the owner's yes to one question of the list in proposals/, exactly as it
 * stood when they answered. Nobody else can give it: a review, a green check or a good
 * reason is not a yes, and neither is silence. Add a line only after the owner said yes to
 * that group, and let src/scripts/approveDeletionProposals.ts write it. It takes the digest
 * of the list as it is then, so make sure that this is still the list the owner saw.
 *
 * An empty list means that nothing is approved, and then no table is touched under these
 * proposals. That is how it stands on 24 December 2026.
 *
 * The digest names the tables of a group and what happens to each. When a table joins or
 * leaves the group, or something else is to happen to one, the yes no longer covers it:
 * nothing of that group is carried out, and check:deletion-coverage fails until the owner
 * was asked again or the line is taken back. Better words alone do not end a yes. */
import { groupDigest, type TableProposal } from './proposals/types.js';

/** The group, the digest of its proposals (groupDigest), and the day of the yes. */
export interface Approval { group: string; digest: string; on: string }
/** What a group may be called, so that its line can be written and read again. */
export const GROUP_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const APPROVALS: readonly Approval[] = [];

/** A day of the calendar, written like 2026-12-24. */
export function isDay(text: string): boolean {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T00:00:00Z`) : null;
  return day !== null && !Number.isNaN(day.getTime()) && day.toISOString().startsWith(text);
}

/** The proposals with a yes that still fits them, in the order of the list, and why any
 * other line counts for nothing. A group is approved as a whole or not at all.
 *
 * `ask` proposes nothing, so there is nothing to say yes to: a group with such a table is
 * never approved. The check refuses a group that mixes it with others, because one open
 * table would hold all of them back. */
export function approvedProposals(proposals: readonly TableProposal[], approvals: readonly Approval[] = APPROVALS): { approved: TableProposal[]; problems: string[] } {
  const counted = new Set<string>(), problems = new Set<string>();
  const times = (list: readonly string[], one: string) => list.filter(each => each === one).length;
  const groups = approvals.map(({ group }) => group), named = proposals.map(({ table }) => table);
  for (const { group, digest, on } of approvals) {
    const tables = proposals.filter(proposal => proposal.group === group), twice = tables.find(({ table }) => times(named, table) > 1);
    const reason = times(groups, group) > 1 ? 'is approved more than once. Keep the line that is right'
      : tables.length === 0 ? 'is approved, and no proposal belongs to it'
      : !isDay(on) ? `is approved on "${on}", which is no day like 2026-12-24`
      : tables.some(({ fate }) => fate === 'ask') ? 'cannot be approved: it has a table that waits for an answer of the owner first'
      : twice ? `cannot be approved: ${twice.table} is proposed more than once`
      : digest !== groupDigest(group, proposals) ? `was approved on ${on} for another list than the one of today. Ask the owner again, or take the line back`
      : null;
    if (reason) problems.add(`${group} ${reason}.`); else counted.add(group);
  }
  return { approved: proposals.filter(({ group }) => counted.has(group)), problems: [...problems] };
}
