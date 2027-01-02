/** The proposals in words: some lines for check:deletion-coverage, and the files with the
 * names of the tables for the owner. Both say for every group whether it is approved. */
import { APPROVALS, approvedProposals, type Approval } from '../approvals.js';
import { FATES, groupDigest, type Fate, type ProposalGroup, type RulingStep, type TableProposal } from './types.js';

export interface Proposed { groups: readonly ProposalGroup[]; proposals: readonly TableProposal[]; approvals?: readonly Approval[] }
/** outdated: the owner said yes to another list than the one of today.
 * waiting: the group asks the owner something, so there is nothing to say yes to. */
export type Standing = 'approved' | 'outdated' | 'waiting' | 'open';
export interface GroupStanding { group: ProposalGroup; tables: TableProposal[]; digest: string; standing: Standing; on: string | null }

/** Every group with its tables, and where it stands today. */
export function standings({ groups, proposals, approvals = APPROVALS }: Proposed): GroupStanding[] {
  const counted = new Set(approvedProposals(proposals, approvals).approved.map(({ group }) => group));
  return groups.map(group => {
    const tables = proposals.filter(proposal => proposal.group === group.id), line = approvals.find(approval => approval.group === group.id);
    const standing = counted.has(group.id) ? 'approved' : line ? 'outdated' : tables.some(({ fate }) => fate === 'ask') ? 'waiting' : 'open';
    return { group, tables, digest: groupDigest(group.id, proposals), standing, on: line?.on ?? null };
  });
}
export function standingWords({ standing, on }: Pick<GroupStanding, 'standing' | 'on'>): string {
  if (standing === 'approved') return `Approved on ${on}`;
  if (standing === 'outdated') return `The yes of ${on} does not count`;
  return standing === 'waiting' ? 'Waits for an answer of the owner first' : 'Not approved';
}

/** What a fate means for one table, and for several. */
const FATE_WORDS: Readonly<Record<Fate, readonly [one: string, several: string]>> = {
  goes: ['goes already', 'go already'],
  remove: ['would go', 'would go'],
  unname: ['would stay without the person', 'would stay without the person'],
  keep: ['would stay as it is', 'would stay as they are'],
  ask: ['waits for the owner', 'wait for the owner'],
};
const tablesIn = (count: number) => `${count} ${count === 1 ? 'table' : 'tables'}`;
/** Such as `7 tables: 4 go already, 3 would go`. */
export function countWords(tables: readonly TableProposal[]): string {
  const each = FATES.map(fate => ({ fate, count: tables.filter(table => table.fate === fate).length })).filter(({ count }) => count > 0);
  return [tablesIn(tables.length), each.map(({ fate, count }) => `${count} ${FATE_WORDS[fate][count === 1 ? 0 : 1]}`).join(', ')].filter(Boolean).join(': ');
}

const code = (name: string) => `\`${name}\``;
const several = (names: readonly string[], between = ', ') => names.map(code).join(between);
/** Which rows a step means, said about the column or about `it`. */
function meant(subject: string, { prefix, through, inside }: RulingStep): string {
  if (!through) return inside ? `${subject} has the person somewhere inside` : `${subject} is ${prefix ? `${code(prefix)} and ` : ''}the person`;
  const row = `a row of ${code(through.table)}${through.key === 'id' ? '' : ` by its ${code(through.key)}`} whose ${code(through.by)} is the person`;
  return `${subject} ${inside ? 'names somewhere inside' : 'leads to'} ${row}`;
}
/** One step, in words that somebody can check against the table. */
export function stepWords(step: RulingStep): string {
  const { act, empty = [], only, alone = [] } = step, column = code(step.column), where = step.through || step.prefix || step.inside ? ` where ${meant('it', step)}` : '';
  const done = {
    delete: `the rows go where ${meant(column, step)}`,
    clear: `${column} is emptied${where}`,
    'take out': `${step.through ? 'what leads to the person' : 'the person'} is taken out of ${column}${where}`,
    replace: `a number that leads to nobody takes the place of the person in ${column}${where}${step.addresses ? ', but not in the address of a stored file' : ''}${step.number ? `, the same one as in the other tables with ${code(step.number)}` : ''}`,
  }[act];
  // The number of a row is never the person, so with `id`, or with the key itself, any row counts, whoever it is about.
  const nobodyElse = alone.map(({ table, key, by, of = 'id' }) => (by === 'id' || by === key ? `${code(table)} has no row whose ${code(key)} is its ${code(of)}` : `no row of ${code(table)} whose ${code(key)} is its ${code(of)} names somebody else in ${code(by)}`));
  const limits = [...(only ? [`${code(only.column)} is ${several(only.in, ' or ')}`] : []), ...nobodyElse].join(', and ');
  return `${done}${empty.length ? `, and ${several(empty)} ${empty.length === 1 ? 'is' : 'are'} emptied there` : ''}${limits ? `, only where ${limits}` : ''}`;
}

const lacking = (proposals: readonly TableProposal[], undecided: readonly string[]) => { const named = new Set(proposals.map(({ table }) => table)); return undecided.filter(table => !named.has(table)); };
/** The part of the check that stands under the undecided tables. */
export function proposalText(proposed: Proposed, undecided: readonly string[]): string {
  const { proposals } = proposed, without = lacking(proposals, undecided).length, outside = proposals.filter(({ table }) => !undecided.includes(table)).length;
  if (proposals.length === 0) return `   PROPOSALS for these tables: none yet, so all ${undecided.length} are without one. That starts to fail this check with the first proposal.`;
  const found = standings(proposed), yes = found.filter(({ standing }) => standing === 'approved'), early = proposals.filter(({ needs }) => needs).length;
  return [
    `   PROPOSALS for these tables. They decide nothing: a group counts only after the owner said yes to it.`,
    `   ${undecided.length - without} of the ${undecided.length} undecided tables have a proposal, ${without} ${without === 1 ? 'has' : 'have'} none. ${outside} more ${outside === 1 ? 'proposal is about another table' : 'proposals are about other tables'}.`,
    `   ${yes.length} of ${found.length} groups approved, with ${tablesIn(yes.flatMap(({ tables }) => tables).length)}.`,
    ...(early > 0 ? [`   ${tablesIn(early)} ${early === 1 ? 'needs' : 'need'} something to be built first. A yes alone is not enough there.`] : []),
    ...found.map(each => `     ${each.group.title} (${each.group.id}): ${countWords(each.tables)}. ${standingWords(each)}.`),
    `   Every table and reason: docs/qualification/deletion-table-rulings/proposals.md`,
  ].join('\n');
}

const line = (text: string) => text.replace(/\s+/g, ' ').trim();
const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
/** What is done to one table, one line for each thing. */
function deeds({ fate, steps, first, after = [], needs, asks }: TableProposal): string[] {
  if (steps.length === 0) return !needs && (fate === 'remove' || fate === 'unname') ? ['No step is needed: the database or the deletion does it already.'] : [];
  return [...steps.map(step => sentence(stepWords(step))),
    ...(first ? ['Also right after the start of the deletion, before any content goes.'] : []),
    ...(after.length > 0 ? [`After ${several(after, ' and ')}.`] : []),
    ...(asks ? [`Only once the database says that the change it needs is installed: ${code(`${asks}()`)}.`] : [])];
}
/** The files for the owner, by their path below docs/qualification/deletion-table-rulings: one with all groups, and one for
 * each group with its tables. Short lines instead of wide tables, because they are read on a phone. */
export function proposalFiles(proposed: Proposed, undecided: readonly string[]): Record<string, string> {
  const found = standings(proposed), without = lacking(proposed.proposals, undecided), old = new Set(undecided);
  const whence = 'Written by `node --import tsx/esm src/scripts/checkDeletionCoverage.ts --proposals <folder>` from `src/lib/deletion/proposals/`. Change it there, not here.';
  const about = (each: GroupStanding) => [`**Suggestion:** ${line(each.group.suggestion)}`, '', `**Why:** ${line(each.group.why)}`, '', `${countWords(each.tables)}. **${standingWords(each)}.**`];
  const item = (label: string, text: string | undefined) => (text ? [`- **${label}:** ${line(text)}`] : []);
  const table = (one: TableProposal) => {
    const done = deeds(one);
    return ['', `## ${code(one.table)}`, '', `${sentence(FATE_WORDS[one.fate][0])}${old.has(one.table) ? ` One of the ${undecided.length} undecided tables.` : ''}`, '',
      ...item('Holds', one.holds), ...item('Why', one.why), ...(done.length === 1 ? item('What is done', done[0]) : done.length > 1 ? ['- **What is done:**', ...done.map((text, at) => `  ${at + 1}. ${line(text)}`)] : []),
      ...item('Needed first', one.needs), ...item('Who else notices', one.others), ...item('A lawyer has to confirm', one.lawyer), ...item('Not certain', one.doubt), ...item('Shown by', one.evidence)];
  };
  const files: Record<string, string> = { 'proposals.md': [
    '# What is proposed when somebody deletes the account', '',
    `${proposed.proposals.length} tables in ${found.length} groups. A proposal decides nothing: a group counts only after the owner said yes to it, and until then no table is touched under these proposals.`, '',
    'The numbers in the reasons, such as MON-1 or R3, stand in [earlier-decisions.md](earlier-decisions.md). Paths that begin with `src/` are below `artifacts/api-server/`.', '', whence,
    ...found.flatMap((each, at) => ['', `## ${at + 1}. ${line(each.group.title)}`, '', ...about(each), '', `[Every table of this group](proposals/${each.group.id}.md). Digest ${code(each.digest.slice(0, 12))}.`]),
    ...(without.length > 0 ? ['', '## Without a proposal', '', `These undecided tables have none yet: ${several(without)}.`] : []), ''].join('\n') };
  for (const each of found) files[`proposals/${each.group.id}.md`] = [`# ${line(each.group.title)}`, '', ...about(each), '', `[All groups](../proposals.md). Digest ${code(each.digest)}.`, '', whence, ...each.tables.flatMap(table), ''].join('\n');
  return files;
}
