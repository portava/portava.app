/** Writes down that the owner said yes to groups of the deletion proposals.
 *
 * Run it only after the owner said yes, for the groups they named. It changes one file,
 * src/lib/deletion/approvals.ts: the group, the digest of its list as it stands now, and
 * the day of the yes. It asks no database, deletes nothing, and nothing runs it by itself.
 *
 *   node --import tsx/esm src/scripts/approveDeletionProposals.ts --list
 *   node --import tsx/esm src/scripts/approveDeletionProposals.ts --groups a,b --on 2026-12-24
 *   node --import tsx/esm src/scripts/approveDeletionProposals.ts --all --on 2026-12-24
 *   node --import tsx/esm src/scripts/approveDeletionProposals.ts --remove a */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { approvedProposals, GROUP_NAME, isDay, type Approval } from '../lib/deletion/approvals.js';
import { PROPOSAL_GROUPS, TABLE_PROPOSALS, type ProposalGroup, type TableProposal } from '../lib/deletion/proposals/index.js';
import { countWords, standings, standingWords, type GroupStanding } from '../lib/deletion/proposals/report.js';

const HELP = `This writes down which groups of the deletion proposals the owner said yes to.
Run it only after they did, and only if the list is still the one they saw: the files in
docs/qualification/deletion-table-rulings name the digest of every group.
Nothing is deleted by it, and no database is asked.

  --list                                 every group, its tables and its digest
  --groups money,trips --on 2026-12-24   the owner said yes to these groups on that day
  --all --on 2026-12-24                  the owner said yes to the whole list
  --remove money                         takes a yes back`;

/** What the command works on. A test gives it made-up proposals and a copy of the file. */
export interface Desk {
  /** Where the approvals are written. */
  file: string;
  groups: readonly ProposalGroup[];
  proposals: readonly TableProposal[];
  /** The latest day that it can be anywhere. */
  today: string;
}
/** Nothing was changed, and the words say why. */
class Refused extends Error { constructor(why: string) { super(`${why} Nothing was changed.`); } }

const BLOCK = /^export const APPROVALS: readonly Approval\[\] = \[([^\]]*)\];$/gm;
const LINE = /^ {2}\{ group: '([^']+)', digest: '([0-9a-f]{64})', on: '([^']+)' \},$/;
/** The approvals in the file. A line that cannot be read is refused, so that writing the
 * list again never loses one. */
export function readApprovals(source: string): Approval[] {
  const blocks = [...source.matchAll(BLOCK)];
  if (blocks.length !== 1) throw new Refused('The list of approvals was not found in its file.');
  return blocks[0]![1]!.split('\n').filter(line => line.trim()).map(line => {
    const [, group, digest, on] = LINE.exec(line) ?? [];
    if (!group || !digest || !on || !GROUP_NAME.test(group) || !isDay(on)) throw new Refused(`This line of the approvals cannot be read: ${line.trim()}`);
    return { group, digest, on };
  });
}
/** The same file with these approvals, and nothing else changed. */
export function writeApprovals(source: string, approvals: readonly Approval[]): string {
  const lines = approvals.map(({ group, digest, on }) => `\n  { group: '${group}', digest: '${digest}', on: '${on}' },`).join('');
  return source.replace(BLOCK, () => `export const APPROVALS: readonly Approval[] = [${lines}${lines ? '\n' : ''}];`);
}

const split = (text: string): string[] => [...new Set(text.split(',').map(id => id.trim()).filter(Boolean))];
const described = ({ group, tables }: GroupStanding) => `${group.id}: ${group.title}, ${countWords(tables)}`;
interface Change { after: Approval[]; said: string[] }

function takeBack(before: readonly Approval[], groups: readonly string[]): Change {
  const missing = groups.filter(id => !before.some(({ group }) => group === id));
  if (missing.length > 0 || groups.length === 0) throw new Refused(`Not approved, so there is nothing to take back: ${missing.join(', ')}.`);
  return { after: before.filter(({ group }) => !groups.includes(group)), said: before.filter(({ group }) => groups.includes(group)).map(({ group, on }) => `Taken back: ${group}, approved on ${on}. Nothing of it is carried out any more.`) };
}

/** Adds a yes for each group. A yes that still fits its list keeps its day. */
function approve(before: readonly Approval[], found: readonly GroupStanding[], wanted: readonly string[], on: string): Change {
  const full = found.filter(({ tables }) => tables.length > 0), unknown = wanted.filter(id => !full.some(({ group }) => group.id === id));
  if (unknown.length > 0) throw new Refused(`No proposal belongs to: ${unknown.join(', ')}. --list shows the groups.`);
  if (wanted.length === 0) throw new Refused('There is no group to approve.');
  const after = [...before], said: string[] = [];
  for (const each of full.filter(({ group }) => wanted.includes(group.id))) {
    const { group: { id: group }, digest, standing } = each, at = before.findIndex(approval => approval.group === group), old = before[at];
    if (standing === 'approved') { said.push(`Kept: ${group}, approved on ${old!.on} for the same list.`); continue; }
    if (old) after[at] = { group, digest, on }; else after.push({ group, digest, on });
    said.push(`Approved on ${on}: ${described(each)}.${old ? ` It replaces the yes of ${old.on}, which was for another list.` : ''}\n  digest ${digest}`);
  }
  return { after, said: [...said, ...before.filter(({ group }) => !wanted.includes(group)).map(({ group }) => `Kept: ${group}, as it was.`)] };
}

function command(args: readonly string[], { file, groups, proposals, today }: Desk): string {
  const { values: { list, all, groups: named, on, remove } } = parseArgs({ args: [...args], strict: true,
    options: { list: { type: 'boolean' }, all: { type: 'boolean' }, groups: { type: 'string' }, on: { type: 'string' }, remove: { type: 'string' } } });
  const source = readFileSync(file, 'utf8'), before = readApprovals(source), found = standings({ groups, proposals, approvals: before });
  if (args.length === 0) return `${HELP}\n\nToday ${found.filter(({ standing }) => standing === 'approved').length} of ${found.length} groups are approved.`;
  if ([list, all, named, remove].filter(given => given !== undefined).length !== 1) throw new Refused('Give one of --list, --groups, --all and --remove.');
  if ((list || remove !== undefined) && on !== undefined) throw new Refused('--on belongs to --groups or --all.');
  if (list) return found.length === 0 ? 'There are no proposals yet, so there is nothing to approve.' : found.map(each => `${described(each)}. ${standingWords(each)}.\n  digest ${each.digest}`).join('\n');

  const waiting = found.filter(({ tables }) => tables.some(({ fate }) => fate === 'ask')).map(({ group }) => group.id);
  const wanted = remove !== undefined ? [] : all ? found.filter(({ group, tables }) => tables.length > 0 && !waiting.includes(group.id)).map(({ group }) => group.id) : split(named!);
  let change: Change;
  if (remove !== undefined) change = takeBack(before, split(remove));
  else {
    if (on === undefined || !isDay(on)) throw new Refused(`Say with --on on which day the owner said yes, like 2026-12-24${on === undefined ? '' : `, and not "${on}"`}.`);
    if (on > today) throw new Refused(`${on} is still to come.`);
    change = approve(before, found, wanted, on);
    if (all && waiting.length > 0) change.said.push(`Left out, because they wait for an answer of the owner first: ${waiting.join(', ')}.`);
  }
  const { approved, problems } = approvedProposals(proposals, change.after);
  const useless = wanted.filter(id => !approved.some(({ group }) => group === id));
  if (useless.length > 0) throw new Refused(`This yes would not count. ${problems.join(' ')}`);
  const changed = writeApprovals(source, change.after), same = (text: string) => JSON.stringify(readApprovals(text)) === JSON.stringify(change.after);
  if (!same(changed)) throw new Refused('These approvals cannot be written in a way that is read back the same.');
  if (changed !== source) writeFileSync(file, changed);
  if (!same(readFileSync(file, 'utf8'))) throw new Error(`${file} does not hold what was written. Look at it before anything else.`);
  return [...change.said, ...problems.map(problem => `Look at this: ${problem}`), changed === source ? 'The file was right already.'
    : `Written to ${file}. The test about what the owner said yes to (src/test/deletionProposals.test.ts) has to say the same. Run check:deletion-coverage, then commit both.`].join('\n');
}
/** Runs one command, and says in words what it changed or why it changed nothing. */
export function run(args: readonly string[], desk: Desk): { ok: boolean; text: string } {
  try { return { ok: true, text: command(args, desk) }; }
  catch (error) {
    if (error instanceof Refused) return { ok: false, text: error.message };
    if (String((error as { code?: unknown }).code).startsWith('ERR_PARSE_ARGS')) return { ok: false, text: `${(error as Error).message}. Nothing was changed.` };
    throw error;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { ok, text } = run(process.argv.slice(2), { file: fileURLToPath(new URL('../lib/deletion/approvals.ts', import.meta.url)), groups: PROPOSAL_GROUPS, proposals: TABLE_PROPOSALS,
    today: new Date(Date.now() + 14 * 3_600_000).toISOString().slice(0, 10) });
  (ok ? console.log : console.error)(text);
  if (!ok) process.exitCode = 1;
}
