/** What the owner said yes to, group by group.
 *
 * One line is the owner's yes to one question of the list in proposals/, exactly as it
 * stood when they answered. Nobody else can give it: a review, a green check or a good
 * reason is not a yes, and neither is silence. Add a line only after the owner said yes to
 * that group, and let src/scripts/approveDeletionProposals.ts write it. It takes the digest
 * of the list as it is then, so make sure that this is still the list the owner saw.
 *
 * An empty list means that nothing is approved, and then no table is touched under these
 * proposals. The owner said yes to 14 of the 15 groups on 24 December 2026.
 * One step of "reports" was corrected that day, and they said yes to that group again.
 * On 25 December they decided that a suggested meeting place goes, which is in "bookings".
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

export const APPROVALS: readonly Approval[] = [
  { group: 'own', digest: 'df233286199d8249bb223aac1800838fb13f9c027f18f7f9f3cd1d4742c47490', on: '2026-12-24' },
  { group: 'usage', digest: '7be1522a028dc4ca687f0d2f27a8c795f552f6ac43b14fd18c5f53e14a6bd983', on: '2026-12-24' },
  { group: 'whereabouts', digest: 'cf5bb06b5c5a0363ccf894248abdf780389110882213674231e761bc9a4c7bd9', on: '2026-12-24' },
  { group: 'trips', digest: 'b82bcdbc24e61818f0842e66623e61f135cbf40d0ab8ae6399c9fa6f7cc93591', on: '2026-12-24' },
  { group: 'gatherings', digest: 'c479f2bbe0c8677a048d9df3d5103ccc632d1f1523d93297427998d158e57b5b', on: '2026-12-24' },
  { group: 'chats', digest: '90e7945c41e079158fdd22334cdafa42661c3fb23608f1170aec99b191a806fa', on: '2026-12-24' },
  { group: 'knowledge', digest: '7efcbbff982389dcdf047e5c9b5f20fe94e50345473d49f02c94d1bbbf67f6fd', on: '2026-12-24' },
  { group: 'reviews', digest: 'e58be5fe7a3af39020fa5ad54b6b4b229c82da9fd8411eb4fe791de991df5b8c', on: '2026-12-24' },
  { group: 'trust', digest: '44f6423ef1fff9d29467a30df58850d70d1383fe9c5b6529df34ac56bebece37', on: '2026-12-24' },
  { group: 'safety', digest: '3079881b531cfbf8131fc17d6fee489dafdc36bb1ab0fdc25d60337c1b0d2359', on: '2026-12-24' },
  { group: 'bookings', digest: '9d64386a905949ef50ba0511ac72765b07b74f1f7e135b4b8e7855c872255805', on: '2026-12-25' },
  { group: 'offers', digest: '8fdcc5c3674f33c86d2f6f57257156704b7a95d7536d0c0a1a61699834e6e83c', on: '2026-12-24' },
  { group: 'staff', digest: 'f5cbdd141edfd5ae83074514eeb8da970e6b07ed56ebc662eb4b30f6a7230f0f', on: '2026-12-24' },
  { group: 'reports', digest: '8a4d17153fd3484e0160ca0662edb587a99cd3d2ba547ccadde34b71f51eb972', on: '2026-12-24' },
];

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
