/** The proposals for the undecided tables, and the owner's yes to them.
 *
 * What has to be true: nothing counts as approved unless the owner said yes to exactly
 * this list, the yes is written down without losing another one, and the check says out
 * loud what is proposed, what is approved and what is wrong. All proposals here are made
 * up. The real approvals are only read. */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { APPROVALS, approvedProposals, isDay, type Approval } from '../lib/deletion/approvals.js';
import { FATES, groupDigest, PROPOSAL_GROUPS, TABLE_PROPOSALS, type ProposalGroup, type RulingStep, type TableProposal } from '../lib/deletion/proposals/index.js';
import { countWords, proposalFiles, proposalText, standings, stepWords, type Proposed } from '../lib/deletion/proposals/report.js';
import { evidenceProblems, type KnownFate, type Outcome } from '../lib/deletion/tableFates.js';
import type { LeftoverId } from '../lib/deletion/leftoverIds.js';
import { DENOMINATOR_CORRECTION_BACKLOG, UNCLASSIFIED_BACKLOG } from '../lib/deletionDispositions.js';
import { proposalProblems, UNDECIDED_TABLES } from '../scripts/checkDeletionCoverage.js';
import { readApprovals, run, writeApprovals, type Desk } from '../scripts/approveDeletionProposals.js';
import { approvedPolicy } from '../services/accountDeletion/approvedPolicy.js';
import { buildDeletionPlan } from '../services/accountDeletion/DeletionPlanner.js';
import { UNSET_POLICY, type DeletionPolicy } from '../services/accountDeletion/policy.js';

const API = fileURLToPath(new URL('../../', import.meta.url)), REAL = join(API, 'src/lib/deletion/approvals.ts');
const asFound = readFileSync(REAL, 'utf8'), DAY = '2026-12-24';

const words = { holds: 'Made-up things', why: 'Because this is a test', evidence: 'src/routes/made/up.ts:1' };
const GROUPS: readonly ProposalGroup[] = [
  { id: 'trip-notes', title: 'Notes on trips', suggestion: 'They stay for the others.', why: 'The others still need them.' },
  { id: 'money', title: 'Money', suggestion: 'It stays.', why: 'The books need it.' },
];
const PROPOSALS: readonly TableProposal[] = [
  { table: 'zz_notes', group: 'trip-notes', fate: 'unname', steps: [{ act: 'clear', column: 'author_id', empty: ['photo'] }], ...words },
  { table: 'zz_likes', group: 'trip-notes', fate: 'remove', steps: [{ act: 'delete', column: 'user_id' }], ...words },
  { table: 'zz_seen', group: 'trip-notes', fate: 'goes', steps: [], ...words },
  { table: 'zz_bills', group: 'money', fate: 'keep', steps: [], ...words, others: 'Whoever was paid', lawyer: 'How long bills are kept' },
];
const ASKING: ProposalGroup = { id: 'bans', title: 'Bans', suggestion: 'Please decide.', why: 'Nobody can propose this.' };
const ASKED: TableProposal = { table: 'zz_bans', group: 'bans', fate: 'ask', steps: [], ...words };
const yes = (group: string, proposals = PROPOSALS, on = DAY): Approval => ({ group, digest: groupDigest(group, proposals), on });
const changed = (table: string, change: Partial<TableProposal>) => PROPOSALS.map(proposal => (proposal.table === table ? { ...proposal, ...change } : proposal));
const namesOf = (proposals: readonly TableProposal[]) => proposals.map(({ table }) => table);

after(() => { assert.equal(readFileSync(REAL, 'utf8'), asFound, 'no test wrote to the real approvals'); });

describe('what counts as approved', () => {
  it('the owner said yes to 14 groups on 24 December 2026, to one of them with another step the day after, and has not answered about the last one', () => {
    // Whoever writes down another yes, or takes one back, changes this line with it.
    assert.deepEqual(APPROVALS.filter(({ on }) => on !== '2026-12-24').map(({ group, on }) => [group, on]), [['bookings', '2026-12-25']]); // a suggested meeting place goes
    assert.deepEqual(APPROVALS.map(({ group }) => group).sort(), PROPOSAL_GROUPS.map(({ id }) => id).filter(id => id !== 'returning').sort());
    assert.deepEqual(readApprovals(asFound), APPROVALS, 'and the script reads the same from the file');
    const { approved, problems } = approvedProposals(TABLE_PROPOSALS);
    assert.deepEqual(problems, [], 'the list is still the one that the owner saw');
    assert.deepEqual(TABLE_PROPOSALS.filter(each => !approved.includes(each)).map(({ table }) => table), ['rent_buddy_user_limits']);
  });

  it('counts the tables of an approved group and of no other', () => {
    const { approved, problems } = approvedProposals(PROPOSALS, [yes('trip-notes')]);
    assert.deepEqual(namesOf(approved), ['zz_notes', 'zz_likes', 'zz_seen']); assert.deepEqual(problems, []);
    assert.deepEqual(approvedProposals(PROPOSALS, []), { approved: [], problems: [] }, 'without a yes there is nothing');
    assert.deepEqual(namesOf(approvedProposals(PROPOSALS, [yes('money'), yes('trip-notes')]).approved), namesOf(PROPOSALS), 'in the order of the list, not of the answers');
  });

  it('ends a yes when the list it was for changes, and only then', () => {
    const line = [yes('trip-notes'), yes('money')], added: TableProposal = { table: 'zz_new', group: 'trip-notes', fate: 'keep', steps: [], ...words };
    const other: Array<[string, readonly TableProposal[]]> = [
      ['another fate', changed('zz_seen', { fate: 'keep' })],
      ['another column', changed('zz_likes', { steps: [{ act: 'delete', column: 'owner_id' }] })],
      ['one more thing emptied', changed('zz_notes', { steps: [{ act: 'clear', column: 'author_id', empty: ['photo', 'text'] }] })],
      ['a condition less', changed('zz_likes', { steps: [{ act: 'delete', column: 'user_id', alone: [{ table: 'zz_notes', key: 'id', by: 'author_id' }] }] })],
      ['another moment', changed('zz_likes', { first: true })],
      ['a table that joined', [...PROPOSALS, added]],
      ['a table that left', PROPOSALS.filter(({ table }) => table !== 'zz_seen')],
      ['a table that moved to the other group', changed('zz_seen', { group: 'money' })],
    ];
    for (const [what, proposals] of other) {
      const { approved, problems } = approvedProposals(proposals, line);
      assert.equal(approved.some(({ group }) => group === 'trip-notes'), false, what); assert.match(problems[0]!, /^trip-notes was approved on 2026-12-24 for another list/, what);
    }
    const better = changed('zz_notes', { why: 'Said better', holds: 'Said better', evidence: 'src/routes/other.ts:2', others: 'The group' });
    assert.deepEqual(namesOf(approvedProposals([...better].reverse(), line).approved).sort(), namesOf(PROPOSALS).sort(), 'better words and another order change nothing about it');
  });

  it('counts a line for nothing that is unknown, doubled, without a day, or asks something', () => {
    const cases: Array<[string, readonly TableProposal[], Approval[], RegExp]> = [
      ['unknown', PROPOSALS, [{ ...yes('money'), group: 'gone' }], /^gone is approved, and no proposal belongs to it/],
      ['twice', PROPOSALS, [yes('trip-notes'), yes('trip-notes')], /^trip-notes is approved more than once/],
      ['twice, one of them wrong', PROPOSALS, [yes('trip-notes'), { ...yes('trip-notes'), digest: 'x' }], /^trip-notes is approved more than once/],
      ['a question', [...PROPOSALS, ASKED], [yes('bans', [...PROPOSALS, ASKED])], /^bans cannot be approved: .* waits for an answer/],
      ['a question among others', [...PROPOSALS, { ...ASKED, group: 'trip-notes' }], [yes('trip-notes', [...PROPOSALS, { ...ASKED, group: 'trip-notes' }])], /^trip-notes cannot be approved/],
      ['a table that two groups claim', [...PROPOSALS, { ...PROPOSALS[0]!, group: 'elsewhere' }], [yes('trip-notes')], /^trip-notes cannot be approved: zz_notes is proposed more than once/],
      ...['', '24.12.2026', '2026-2-4', '2026-02-30', '2026-13-01', '2026-12-24T00:00:00Z', 'soon'].map((on): [string, readonly TableProposal[], Approval[], RegExp] => [`the day "${on}"`, PROPOSALS, [yes('trip-notes', PROPOSALS, on)], /^trip-notes is approved on ".*", which is no day/]),
    ];
    for (const [what, proposals, approvals, problem] of cases) {
      const { approved, problems } = approvedProposals(proposals, [...approvals, yes('money', proposals)]);
      assert.deepEqual(namesOf(approved), ['zz_bills'], `${what}: the other group keeps its yes`); assert.equal(problems.length, 1, what); assert.match(problems[0]!, problem, what);
    }
    assert.equal(isDay(DAY), true); assert.equal(isDay('2028-02-29'), true);
  });
});

describe('writing down a yes', () => {
  const folders: string[] = [];
  after(() => { for (const folder of folders) rmSync(folder, { recursive: true }); });
  /** A copy of the file with nothing approved, and proposals that are made up. */
  function desk(change: Partial<Desk> = {}): Desk & { text: () => string; start: string } {
    const folder = mkdtempSync(join(realpathSync(tmpdir()), 'approvals-')), file = join(folder, 'approvals.ts'), start = writeApprovals(asFound, []); folders.push(folder);
    writeFileSync(file, start); writeFileSync(join(folder, 'package.json'), '{"type":"module"}'); symlinkSync(join(API, 'src/lib/deletion/proposals'), join(folder, 'proposals'));
    return { file, groups: GROUPS, proposals: PROPOSALS, today: DAY, start, text: () => readFileSync(file, 'utf8'), ...change };
  }
  const line = ({ group, digest, on }: Approval) => `  { group: '${group}', digest: '${digest}', on: '${on}' },\n`;
  const holding = (start: string, ...approvals: Approval[]) => start.replace('Approval[] = [];', `Approval[] = [\n${approvals.map(line).join('')}];`);

  it('writes one line for a group, and the file then approves its tables and nothing else', async () => {
    const at = desk(), { ok, text } = run(['--groups', 'trip-notes', '--on', DAY], at);
    assert.equal(ok, true, text);
    assert.equal(at.text(), holding(at.start, yes('trip-notes')), 'one line more, and every other byte as it was');
    const written = await import(pathToFileURL(at.file).href) as { approvedProposals: typeof approvedProposals };
    assert.deepEqual(namesOf(written.approvedProposals(PROPOSALS).approved), ['zz_notes', 'zz_likes', 'zz_seen'], 'the file itself says so, read as the server reads it');
    assert.match(text, /^Approved on 2026-12-24: trip-notes: Notes on trips, 3 tables: 1 goes already, 1 would go, 1 would stay without the person\.$/m);
    assert.ok(text.includes(groupDigest('trip-notes', PROPOSALS)), 'and names the digest, to compare it with the list the owner saw');
  });

  it('keeps what is there, takes one back, and ends where it began', () => {
    const at = desk(); run(['--groups', 'money', '--on', '2026-12-20'], at);
    const { text } = run(['--groups', 'trip-notes, money', '--on', DAY], at);
    assert.equal(at.text(), holding(at.start, yes('money', PROPOSALS, '2026-12-20'), yes('trip-notes')), 'the first yes keeps its day'); assert.match(text, /^Kept: money, approved on 2026-12-20/m);
    assert.match(run(['--remove', 'money'], at).text, /^Taken back: money, approved on 2026-12-20\./);
    assert.equal(at.text(), holding(at.start, yes('trip-notes')), 'the other one stays');
    assert.equal(run(['--remove', 'trip-notes'], at).ok, true); assert.equal(at.text(), at.start);
  });

  it('approves the whole list except what asks something, and says so', () => {
    const proposals = [...PROPOSALS, ASKED], at = desk({ groups: [...GROUPS, ASKING], proposals }), { text } = run(['--all', '--on', DAY], at);
    assert.equal(at.text(), holding(at.start, yes('trip-notes', proposals), yes('money', proposals))); assert.match(text, /^Left out, .*: bans\.$/m);
    const again = at.text(); assert.match(run(['--all', '--on', DAY], at).text, /^The file was right already\.$/m); assert.equal(at.text(), again);
  });

  it('replaces a yes that was for another list, and only the one that is named', () => {
    const at = desk(); run(['--all', '--on', '2026-12-20'], at);
    const later = changed('zz_seen', { fate: 'keep' }).map(proposal => (proposal.table === 'zz_bills' ? { ...proposal, fate: 'goes' as const } : proposal)), then = { ...at, proposals: later };
    const { ok, text } = run(['--groups', 'trip-notes', '--on', DAY], then);
    assert.equal(ok, true, text); assert.equal(at.text(), holding(at.start, yes('trip-notes', later), yes('money', PROPOSALS, '2026-12-20')));
    assert.match(text, /It replaces the yes of 2026-12-20, which was for another list\./); assert.match(text, /^Look at this: money was approved on 2026-12-20 for another list/m, 'the other one is not touched, and named');
  });

  it('changes nothing for a command it refuses', () => {
    const proposals = [...PROPOSALS, ASKED], full = { groups: [...GROUPS, ASKING], proposals };
    const refused: Array<[string[], RegExp, Partial<Desk>?]> = [
      [['--groups', 'gone', '--on', DAY], /No proposal belongs to: gone/], [['--groups', 'money,gone', '--on', DAY], /No proposal belongs to: gone/], [['--groups', ',', '--on', DAY], /no group to approve/],
      [['--groups', 'money'], /on which day/], [['--groups', 'money', '--on', '2026-02-30'], /not "2026-02-30"/], [['--all', '--on', '2026-12-25'], /still to come/],
      [['--groups', 'bans', '--on', DAY], /would not count\. bans cannot be approved/], [['--all', '--on', DAY], /no group to approve/, { groups: [ASKING], proposals: [ASKED] }], [['--all', '--on', DAY], /no group to approve/, { groups: [], proposals: [] }],
      [['--all', '--on', DAY], /would not count\. .*zz_notes is proposed more than once/, { proposals: [...PROPOSALS, { ...PROPOSALS[0]!, group: 'money' }] }],
      [['--all', '--on', DAY], /cannot be read/, { groups: [{ ...GROUPS[1]!, id: "it's" }], proposals: [{ ...PROPOSALS[3]!, group: "it's" }] }],
      [['--all', '--groups', 'money', '--on', DAY], /Give one of/], [['--on', DAY], /Give one of/], [['--list', '--on', DAY], /--on belongs to/], [['--remove', 'trip-notes', '--on', DAY], /--on belongs to/],
      [['--remove', 'trip-notes'], /nothing to take back: trip-notes/], [['--remove', ''], /nothing to take back/], [['--yes'], /Unknown option/], [['money'], /positional/],
    ];
    for (const [args, reason, change = full] of refused) {
      const at = desk(change), { ok, text } = run(args, at);
      assert.equal(ok, false, args.join(' ')); assert.match(text, reason, args.join(' ')); assert.match(text, /Nothing was changed\.$/); assert.equal(at.text(), at.start, args.join(' '));
    }
  });

  it('refuses a file it cannot read in full, so that no yes is lost', () => {
    const own = line(yes('money'));
    for (const [what, lines] of [['written by hand', `  { on: '${DAY}', group: 'money', digest: '${yes('money').digest}' },\n`], ['a note between the lines', `${own}  // and one more\n`], ['a day that is none', own.replace(DAY, '2026-99-01')], ['a cut digest', own.replace(yes('money').digest, 'abc')]] as const) {
      const at = desk(), before = at.start.replace('Approval[] = [];', `Approval[] = [\n${lines}];`); writeFileSync(at.file, before);
      const { ok, text } = run(['--groups', 'trip-notes', '--on', DAY], at); assert.equal(ok, false, what); assert.match(text, /cannot be read: .* Nothing was changed\.$/, what); assert.equal(at.text(), before, what);
    }
    for (const broken of ['', `${asFound}\nexport const APPROVALS: readonly Approval[] = [];\n`]) { const at = desk(); writeFileSync(at.file, broken); assert.match(run(['--all', '--on', DAY], at).text, /was not found/); assert.equal(at.text(), broken); }
  });

  it('lists every group with its digest, explains itself, and writes nothing then', () => {
    const at = desk({ groups: [...GROUPS, ASKING], proposals: [...PROPOSALS, ASKED] }); run(['--groups', 'money', '--on', DAY], at); const before = at.text();
    assert.deepEqual(run(['--list'], at).text.split('\n'), [
      'trip-notes: Notes on trips, 3 tables: 1 goes already, 1 would go, 1 would stay without the person. Not approved.', `  digest ${groupDigest('trip-notes', PROPOSALS)}`,
      'money: Money, 1 table: 1 would stay as it is. Approved on 2026-12-24.', `  digest ${groupDigest('money', PROPOSALS)}`,
      'bans: Bans, 1 table: 1 waits for the owner. Waits for an answer of the owner first.', `  digest ${groupDigest('bans', [ASKED])}`]);
    const { ok, text } = run([], at); assert.equal(ok, true); assert.match(text, /^Run it only after they did/m); assert.match(text, /Today 1 of 3 groups are approved\.$/); assert.equal(at.text(), before);
  });

  it('is run by nobody but a person, and cannot reach a database', () => {
    const root = join(API, '../..'), folder = join(root, '.github/workflows'), scripts = join(API, 'scripts');
    const places = [join(API, 'package.json'), join(root, 'package.json'), ...readdirSync(folder).map(file => join(folder, file)), ...readdirSync(scripts).filter(file => /\.(?:sh|mjs|ts|mts)$/.test(file)).map(file => join(scripts, file))];
    assert.ok(places.length > 20); for (const place of places) assert.equal(readFileSync(place, 'utf8').includes('approveDeletionProposals'), false, place);
    for (const file of ['src/scripts/approveDeletionProposals.ts', 'src/lib/deletion/approvals.ts', 'src/lib/deletion/proposals/report.ts', 'src/lib/deletion/proposals/types.ts']) {
      const from = [...readFileSync(join(API, file), 'utf8').matchAll(/^import [^;]*? from '([^']+)';$/gm)].map(found => found[1]!); assert.ok(from.length > 0, file);
      for (const name of from) assert.match(name, /^(?:node:(?:fs|url|util|crypto)|(?:\.\.?\/)(?:lib\/deletion\/|proposals\/)?(?:approvals|types|index|report|proposals\/index|proposals\/report)\.js)$/, `${file} imports ${name}`);
    }
  });
});

describe('what the check finds wrong with the proposals', () => {
  const COLUMNS = new Map(['zz_notes.id', 'zz_notes.author_id', 'zz_notes.photo', 'zz_notes.state', 'zz_likes.user_id', 'zz_seen.user_id', 'zz_bills.payer_id', 'zz_bans.user_id', 'zz_new.owner_id'].map(key => [key, false]));
  const TABLES = ['zz_notes', 'zz_likes', 'zz_seen', 'zz_bills'], base: Proposed = { groups: GROUPS, proposals: PROPOSALS, approvals: [] };
  const found = (change: Partial<Proposed>, undecided = TABLES) => proposalProblems(COLUMNS, { ...base, ...change }, undecided).map(({ kind, table }) => `${kind}: ${table}`);
  const steps = (...list: RulingStep[]) => found({ proposals: changed('zz_notes', { steps: list }) });

  it('nothing, when all is well', () => {
    assert.deepEqual(found({}), []); assert.deepEqual(found({ approvals: [yes('money')] }), []);
    assert.deepEqual(found({ groups: [...GROUPS, ASKING], proposals: [...PROPOSALS, ASKED] }), [], 'a question in a group of its own');
    assert.deepEqual(found({ proposals: changed('zz_likes', { steps: [{ act: 'delete', column: 'user_id' }, { act: 'delete', column: 'user_id', prefix: 'user:' }] }) }), []);
    assert.deepEqual(steps({ act: 'clear', column: 'author_id', only: { column: 'state', in: ['closed'] } }, { act: 'take out', column: 'id', through: { table: 'zz_likes', key: 'user_id', by: 'user_id' } }), []);
    assert.deepEqual(steps({ act: 'clear', column: 'author_id', alone: [{ table: 'zz_likes', key: 'user_id', by: 'user_id' }, { table: 'zz_seen', key: 'user_id', by: 'user_id', of: 'state' }] }), []);
  });

  it('an undecided table without a proposal, from the first proposal on', () => {
    assert.deepEqual(found({}, [...TABLES, 'zz_forgotten']), ['UNDECIDED WITHOUT A PROPOSAL: zz_forgotten']);
    assert.deepEqual(found({ groups: [], proposals: [] }), [], 'and not while the list is still empty');
  });

  it('a table or a group that does not fit the lists', () => {
    assert.deepEqual(found({ proposals: [...PROPOSALS, PROPOSALS[3]!] }), ['PROPOSED TWICE: zz_bills']);
    assert.deepEqual(found({ proposals: changed('zz_seen', { group: 'gone' }) }), ['UNKNOWN GROUP: zz_seen']);
    assert.deepEqual(found({ groups: [...GROUPS, ASKING] }), ['EMPTY GROUP: bans']);
    assert.deepEqual(found({ groups: [...GROUPS, GROUPS[1]!] }), ['GROUP TWICE: money']);
    assert.deepEqual(found({ groups: [...GROUPS, { ...ASKING, id: 'All bans' }], proposals: [...PROPOSALS, { ...ASKED, group: 'All bans' }] }), ['UNREADABLE GROUP: All bans']);
    assert.deepEqual(found({ proposals: [...PROPOSALS, { ...ASKED, group: 'money' }] }), ['MIXED GROUP: money']);
    const stranger: TableProposal = { table: 'zz_stranger', group: 'money', fate: 'keep', steps: [], ...words };
    assert.deepEqual(found({ proposals: [...PROPOSALS, stranger] }), ['UNKNOWN TABLE: zz_stranger']);
    assert.deepEqual(found({ proposals: [...PROPOSALS, stranger] }, [...TABLES, 'zz_stranger']), [], 'the backlog names some tables that no migration makes');
    assert.deepEqual(found({ proposals: [...PROPOSALS, { ...stranger, table: 'zz_new' }] }), [], 'and a newer table may have one, too');
  });

  it('a step on something that is not there', () => {
    assert.deepEqual(steps({ act: 'clear', column: 'writer' }), ['UNKNOWN COLUMN: zz_notes.writer']);
    assert.deepEqual(steps({ act: 'clear', column: 'author_id', empty: ['photo', 'sound'] }), ['UNKNOWN COLUMN: zz_notes.sound']);
    assert.deepEqual(steps({ act: 'clear', column: 'author_id', only: { column: 'phase', in: ['closed'] } }), ['UNKNOWN COLUMN: zz_notes.phase']);
    assert.deepEqual(steps({ act: 'clear', column: 'author_id', through: { table: 'zz_likes', key: 'id', by: 'owner' } }), ['UNKNOWN COLUMN: zz_likes.id', 'UNKNOWN COLUMN: zz_likes.owner']);
    assert.deepEqual(steps({ act: 'clear', column: 'author_id', alone: [{ table: 'zz_likes', key: 'note_id', by: 'user_id' }] }), ['UNKNOWN COLUMN: zz_likes.note_id']);
    assert.deepEqual(steps({ act: 'clear', column: 'author_id', alone: [{ table: 'zz_likes', key: 'user_id', by: 'user_id' }, { table: 'zz_members', key: 'note_id', by: 'user_id', of: 'number' }] }),
      ['UNKNOWN COLUMN: zz_notes.number', 'UNKNOWN COLUMN: zz_members.note_id', 'UNKNOWN COLUMN: zz_members.user_id'], 'also the second one, and its own column');
    assert.deepEqual(found({ proposals: changed('zz_likes', { steps: [{ act: 'delete', column: 'user_id', alone: [{ table: 'zz_notes', key: 'id', by: 'author_id' }] }] }) }), ['UNKNOWN COLUMN: zz_likes.id'], 'the id it means when it says nothing');
    for (const more of [{ act: 'burn' as never }, { empty: [] }, { only: { column: 'state', in: [] } }, { prefix: '' }, { alone: [] }]) assert.deepEqual(steps({ act: 'clear', column: 'author_id', ...more }), ['UNREADABLE STEP: zz_notes'], JSON.stringify(more));
  });

  it('a proposal that does not do what its words say', () => {
    assert.deepEqual(steps(), ['NO STEPS: zz_notes']); assert.deepEqual(found({ proposals: changed('zz_likes', { steps: [] }) }), ['NO STEPS: zz_likes']);
    assert.deepEqual(found({ proposals: changed('zz_notes', { steps: [], evidence: 'The database does it: the key lets go of the name.' }) }), []);
    assert.deepEqual(found({ proposals: changed('zz_notes', { steps: [], needs: 'A key that lets go of the name.' }) }), [], 'or it says what is missing');
    assert.deepEqual(steps({ act: 'clear', column: 'author_id' }, { act: 'delete', column: 'author_id' }), ['NOT WHAT IT SAYS: zz_notes'], 'it says that the rows stay');
    assert.deepEqual(steps({ act: 'delete', column: 'author_id', alone: [{ table: 'zz_likes', key: 'user_id', by: 'user_id' }] }), [], 'the ones that concern nobody else may go');
    assert.deepEqual(steps({ act: 'delete', column: 'author_id', only: { column: 'state', in: ['draft'] } }), [], 'and so may the ones in a certain state');
    assert.deepEqual(found({ proposals: changed('zz_likes', { steps: [{ act: 'clear', column: 'user_id' }] }) }), ['NOT WHAT IT SAYS: zz_likes'], 'it says that the rows go');
    assert.deepEqual(found({ proposals: changed('zz_likes', { steps: [{ act: 'clear', column: 'user_id' }], evidence: 'The database does it. The step is about the likes of others.' }) }), [], 'or the rows go by themselves, and the step is about traces of the person in the rows of others');
    for (const fate of ['goes', 'keep'] as const) assert.deepEqual(found({ proposals: changed('zz_likes', { fate }) }), ['NOT WHAT IT SAYS: zz_likes'], fate);
    assert.deepEqual(found({ proposals: changed('zz_seen', { fate: 'later' as never }) }), ['UNREADABLE FATE: zz_seen']);
  });

  it('two tables that need each other, in groups that can get a yes without each other', () => {
    const bills: TableProposal = { ...PROPOSALS[3]!, fate: 'unname', steps: [{ act: 'replace', column: 'payer_id', number: 'payer' }] };
    const notes = (group: string, number: string): TableProposal => ({ ...PROPOSALS[0]!, group, steps: [{ act: 'replace', column: 'author_id', number }] });
    const list = (...these: TableProposal[]) => found({ proposals: [...these, PROPOSALS[1]!, PROPOSALS[2]!] });
    assert.deepEqual(list(notes('trip-notes', 'payer'), bills), ['ACROSS GROUPS: zz_notes', 'ACROSS GROUPS: zz_bills'], 'half of the numbers would be other ones');
    assert.deepEqual(list(notes('trip-notes', 'author'), bills), []); assert.deepEqual(list(notes('money', 'payer'), bills), []);
    assert.deepEqual(found({ proposals: changed('zz_likes', { after: ['zz_notes'] }) }), []);
    assert.deepEqual(found({ proposals: PROPOSALS.map(one => (one.table === 'zz_likes' ? { ...one, after: ['zz_notes'] } : one.table === 'zz_notes' ? { ...one, group: 'money' } : one)) }), ['ACROSS GROUPS: zz_likes'], 'its rows would refuse to let the others go');
    assert.deepEqual(found({ proposals: changed('zz_likes', { after: ['zz_seen', 'zz_nobody'] }) }), ['WAITS FOR NOTHING: zz_likes', 'WAITS FOR NOTHING: zz_likes'], 'one without steps, and one that is not there');
  });

  it('words that are missing', () => {
    for (const field of ['holds', 'why', 'evidence', 'others', 'lawyer', 'needs', 'doubt'] as const) assert.deepEqual(found({ proposals: changed('zz_bills', { [field]: '  ' }) }), ['EMPTY WORDS: zz_bills'], field);
    for (const field of ['title', 'suggestion', 'why'] as const) assert.deepEqual(found({ groups: [GROUPS[0]!, { ...GROUPS[1]!, [field]: '' }] }), ['EMPTY WORDS: money'], field);
  });

  it('an approval that does not count', () => {
    const [problem, ...more] = proposalProblems(COLUMNS, { ...base, approvals: [yes('trip-notes'), { ...yes('money'), digest: 'x' }] }, TABLES);
    assert.deepEqual([problem!.kind, more.length], ['APPROVAL THAT DOES NOT COUNT', 0]); assert.match(problem!.detail, /carries out nothing: money was approved on 2026-12-24 for another list/);
    assert.deepEqual(found({ groups: [], proposals: [], approvals: [yes('money')] }), ['APPROVAL THAT DOES NOT COUNT: approvals.ts'], 'also while the list is empty');
  });
});

describe('whether the proposals fit the measurement and the older list of ids', () => {
  const fate = (table: string, column: string, outcome: Outcome, to?: string): KnownFate => ({ table, column, link: to ? 'attached' : 'own', ...(to && { to }), outcome });
  const FATES_FOUND = [fate('zz_notes', 'author_id', 'unnamed'), fate('zz_likes', 'user_id', 'left'), fate('zz_seen', 'user_id', 'gone'), fate('zz_seen', 'note_id', 'untouched', 'zz_notes'), fate('zz_bills', 'payer_id', 'left')];
  const older = (ruling: LeftoverId['ruling'], table: string, ...columns: string[]): LeftoverId => ({ table, columns, ruling, holds: 'made up' });
  const found = (proposals = PROPOSALS, fates = FATES_FOUND, leftovers: LeftoverId[] = []) => evidenceProblems(proposals, fates, leftovers).map(({ kind, table }) => `${kind}: ${table}`);

  it('nothing, when they do', () => {
    assert.deepEqual(found(), []);
    assert.deepEqual(found(PROPOSALS, FATES_FOUND, [older('clear', 'zz_likes', 'user_id'), older('remove name', 'zz_notes', 'author_id'), older('keep', 'zz_bills', 'payer_id'), older('gone', 'zz_nobody', 'x'), older('no person', 'zz_nobody', 'y')]), []);
  });

  it('a table that is said to go, and stays', () => {
    assert.deepEqual(found(PROPOSALS, [fate('zz_seen', 'user_id', 'gone'), fate('zz_seen', 'seen_by', 'unnamed')]), ['NOT WHAT WAS MEASURED: zz_seen']);
    assert.deepEqual(found(PROPOSALS, [fate('zz_seen', 'note_id', 'untouched', 'zz_notes')]), ['NOT WHAT WAS MEASURED: zz_seen'], 'nothing in it names the person, and it stays with what it hangs on');
    assert.deepEqual(found(PROPOSALS, [fate('zz_seen', 'note_id', 'gone', 'zz_notes')]), []);
  });

  it('a column that still names the person, and no step is about it', () => {
    const more = [...FATES_FOUND, fate('zz_likes', 'sent_to', 'left')];
    assert.deepEqual(found(PROPOSALS, more), ['STILL NAMES THEM: zz_likes.sent_to']);
    assert.deepEqual(found(PROPOSALS, more, [older('no person', 'zz_likes', 'sent_to')]), [], 'a place, a trip or a file is no person');
    assert.deepEqual(found(PROPOSALS, [fate('zz_bills', 'payer_id', 'left')]), [], 'a record that is kept may name them');
    assert.deepEqual(found(changed('zz_likes', { needs: 'A job for this one' }), more), [], 'and so may one that says itself what is missing');
  });

  it('an older line that says something else about the same column', () => {
    const line = (...lines: LeftoverId[]) => found(PROPOSALS, FATES_FOUND, lines);
    assert.deepEqual(line(older('keep', 'zz_likes', 'user_id')), ['TWO PROPOSALS DISAGREE: zz_likes.user_id']);
    assert.deepEqual(line(older('clear', 'zz_bills', 'payer_id')), ['TWO PROPOSALS DISAGREE: zz_bills.payer_id']);
    assert.deepEqual(line(older('clear', 'zz_likes', 'user_id', 'phone')), [], 'the row goes, and the phone in it as well');
    assert.deepEqual(line(older('remove name', 'zz_likes', 'user_id', 'sent_to')), ['TWO PROPOSALS DISAGREE: zz_likes.sent_to'], 'every column counts');
    assert.deepEqual(found(changed('zz_likes', { steps: [{ act: 'delete', column: 'user_id', only: { column: 'state', in: ['draft'] } }] }), FATES_FOUND, [older('clear', 'zz_likes', 'phone')]), ['TWO PROPOSALS DISAGREE: zz_likes.phone'], 'some of the rows are not all of them');
    assert.deepEqual(line(older('clear', 'zz_unheard_of', 'user_id')), ['LEFTOVER WITHOUT A PROPOSAL: zz_unheard_of']);
    assert.deepEqual(found(changed('zz_notes', { steps: [], needs: 'A job' }), [], [older('clear', 'zz_notes', 'author_id')]), [], 'it says what is missing');
    assert.deepEqual(found(changed('zz_notes', { steps: [] }), [], [older('clear', 'zz_notes', 'author_id')]), ['TWO PROPOSALS DISAGREE: zz_notes.author_id']);
  });
});

describe('what the check and the file for the owner say', () => {
  const groups = [...GROUPS, ASKING], proposals = [...PROPOSALS, ASKED], undecided = ['zz_notes', 'zz_likes', 'zz_seen', 'zz_bills', 'zz_forgotten'];

  it('every group, how many tables, what would happen, and whether it is approved', () => {
    assert.deepEqual(proposalText({ groups, proposals, approvals: [yes('money'), { ...yes('trip-notes'), digest: 'x' }] }, undecided).split('\n'), [
      '   PROPOSALS for these tables. They decide nothing: a group counts only after the owner said yes to it.',
      '   4 of the 5 undecided tables have a proposal, 1 has none. 1 more proposal is about another table.',
      '   1 of 3 groups approved, with 1 table.',
      '     Notes on trips (trip-notes): 3 tables: 1 goes already, 1 would go, 1 would stay without the person. The yes of 2026-12-24 does not count.',
      '     Money (money): 1 table: 1 would stay as it is. Approved on 2026-12-24.',
      '     Bans (bans): 1 table: 1 waits for the owner. Waits for an answer of the owner first.',
      '   Every table and reason: docs/qualification/deletion-table-rulings/proposals.md']);
    assert.match(proposalText({ groups: [], proposals: [], approvals: [] }, undecided), /none yet, so all 5 are without one\. That starts to fail this check with the first proposal\.$/);
    assert.match(proposalText({ groups, proposals: changed('zz_seen', { needs: 'A job' }), approvals: [] }, undecided), /^ {3}0 of 3 groups approved, with 0 tables\.\n {3}1 table needs something to be built first\. A yes alone is not enough there\.$/m);
    assert.deepEqual(standings({ groups, proposals, approvals: [] }).map(({ standing, on }) => [standing, on]), [['open', null], ['open', null], ['waiting', null]]);
    assert.equal(countWords(FATES.flatMap(fate => [{ ...ASKED, fate }, { ...ASKED, fate }])), '10 tables: 2 go already, 2 would go, 2 would stay without the person, 2 would stay as they are, 2 wait for the owner');
  });

  it('each step in words that can be checked against the table', () => {
    const said: Array<[RulingStep, string]> = [
      [{ act: 'delete', column: 'user_id' }, 'the rows go where `user_id` is the person'],
      [{ act: 'delete', column: 'node', prefix: 'user:' }, 'the rows go where `node` is `user:` and the person'],
      [{ act: 'delete', column: 'report_id', through: { table: 'reports', key: 'id', by: 'reporter_id' } }, 'the rows go where `report_id` leads to a row of `reports` whose `reporter_id` is the person'],
      [{ act: 'clear', column: 'actor_id', empty: ['note', 'photo'] }, '`actor_id` is emptied, and `note`, `photo` are emptied there'],
      [{ act: 'clear', column: 'plan', through: { table: 'plans', key: 'code', by: 'owner' }, empty: ['note'] }, '`plan` is emptied where it leads to a row of `plans` by its `code` whose `owner` is the person, and `note` is emptied there'],
      [{ act: 'take out', column: 'seen_ids' }, 'the person is taken out of `seen_ids`'],
      [{ act: 'take out', column: 'told', through: { table: 'pages', key: 'id', by: 'owner' } }, 'what leads to the person is taken out of `told` where it leads to a row of `pages` whose `owner` is the person'],
      [{ act: 'delete', column: 'page', inside: true }, 'the rows go where `page` has the person somewhere inside'],
      [{ act: 'delete', column: 'page', inside: true, through: { table: 'posts', key: 'id', by: 'author_id' } }, 'the rows go where `page` names somewhere inside a row of `posts` whose `author_id` is the person'],
      [{ act: 'replace', column: 'copy', inside: true, addresses: 'stay' }, 'a number that leads to nobody takes the place of the person in `copy` where it has the person somewhere inside, but not in the address of a stored file'],
      [{ act: 'replace', column: 'details', inside: true, number: 'coordinator' }, 'a number that leads to nobody takes the place of the person in `details` where it has the person somewhere inside, the same one as in the other tables with `coordinator`'],
      [{ act: 'delete', column: 'owner_id', alone: [{ table: 'chats', key: 'trip_id', by: 'id' }] }, 'the rows go where `owner_id` is the person, only where `chats` has no row whose `trip_id` is its `id`'],
      [{ act: 'replace', column: 'actor', only: { column: 'state', in: ['closed', 'void'] } }, 'a number that leads to nobody takes the place of the person in `actor`, only where `state` is `closed` or `void`'],
      [{ act: 'delete', column: 'owner_id', alone: [{ table: 'members', key: 'trip_id', by: 'user_id' }] }, 'the rows go where `owner_id` is the person, only where no row of `members` whose `trip_id` is its `id` names somebody else in `user_id`'],
      [{ act: 'delete', column: 'owner_id', only: { column: 'state', in: ['draft'] }, alone: [{ table: 'members', key: 'trip_id', by: 'user_id' }, { table: 'notes', key: 'chat', by: 'author', of: 'thread' }] },
        'the rows go where `owner_id` is the person, only where `state` is `draft`, and no row of `members` whose `trip_id` is its `id` names somebody else in `user_id`, and no row of `notes` whose `chat` is its `thread` names somebody else in `author`'],
    ];
    for (const [step, words] of said) assert.equal(stepWords(step), words);
  });

  it('every table once in the files for the owner, each in the file of its group', () => {
    const odd = proposals.map(proposal => (proposal.table === 'zz_seen' ? { ...proposal, holds: 'One\n# and two' } : proposal));
    const files = proposalFiles({ groups, proposals: odd, approvals: [yes('money', odd)] }, undecided), text = files['proposals.md']!;
    assert.deepEqual(Object.keys(files), ['proposals.md', 'proposals/trip-notes.md', 'proposals/money.md', 'proposals/bans.md']);
    const tables = (name: string) => [...files[name]!.matchAll(/^## `(\w+)`$/gm)].map(found => found[1]);
    for (const { id } of groups) assert.deepEqual(tables(`proposals/${id}.md`), namesOf(odd.filter(({ group }) => group === id)), id); assert.deepEqual(tables('proposals.md'), []);
    assert.ok(files['proposals/trip-notes.md']!.includes('- **Holds:** One # and two\n'), 'a break inside the words cannot begin a new heading');
    for (const [at, { id, title, suggestion, why }] of groups.entries()) {
      const { digest } = standings({ groups, proposals: odd, approvals: [] })[at]!; assert.equal(digest, groupDigest(id, odd));
      assert.ok(text.includes(`\n## ${at + 1}. ${title}\n\n**Suggestion:** ${suggestion}\n\n**Why:** ${why}\n`)); assert.ok(text.includes(`(proposals/${id}.md). Digest \`${digest.slice(0, 12)}\``)); assert.ok(files[`proposals/${id}.md`]!.includes(`Digest \`${digest}\``));
    }
    assert.match(text, /1 table: 1 would stay as it is\. \*\*Approved on 2026-12-24\.\*\*/); assert.match(text, /3 tables: .*\. \*\*Not approved\.\*\*/); assert.match(text, /These undecided tables have none yet: `zz_forgotten`\.\n$/);
    assert.equal(proposalFiles({ groups, proposals, approvals: [] }, [])['proposals.md']!.includes('Without a proposal'), false);
  });

  it('what is done to a table, what it waits for, and what is open', () => {
    const file = (change: Partial<TableProposal>, table = 'zz_likes') => proposalFiles({ groups, proposals: changed(table, change), approvals: [] }, undecided)['proposals/trip-notes.md']!.split(`## \`${table}\``)[1]!.split('\n## ')[0]!;
    assert.equal(file({}), '\n\nWould go. One of the 5 undecided tables.\n\n- **Holds:** Made-up things\n- **Why:** Because this is a test\n- **What is done:** The rows go where `user_id` is the person.\n- **Shown by:** src/routes/made/up.ts:1\n');
    assert.match(file({ steps: [], evidence: 'The database does it.' }), /- \*\*What is done:\*\* No step is needed: the database or the deletion does it already\.\n/);
    const all = file({ steps: [{ act: 'delete', column: 'user_id' }, { act: 'clear', column: 'sent_to' }], first: true, after: ['zz_notes', 'zz_new'], asks: 'made_up_ready', needs: 'A job', doubt: 'How long', others: 'The group', lawyer: 'The period' });
    assert.match(all, /\*\*What is done:\*\*\n {2}1\. The rows go where `user_id` is the person\.\n {2}2\. `sent_to` is emptied\.\n {2}3\. Also right after the start of the deletion, before any content goes\.\n {2}4\. After `zz_notes` and `zz_new`\.\n {2}5\. Only once the database says that the change it needs is installed: `made_up_ready\(\)`\.\n/);
    assert.match(all, /- \*\*Needed first:\*\* A job\n- \*\*Who else notices:\*\* The group\n- \*\*A lawyer has to confirm:\*\* The period\n- \*\*Not certain:\*\* How long\n- \*\*Shown by:\*\*/);
    assert.doesNotMatch(file({ steps: [], needs: 'A job' }), /What is done/, 'what is missing is not done already');
  });

  it('the files in the repository are the ones of today', () => {
    const folder = join(API, '../../docs/qualification/deletion-table-rulings'), files = proposalFiles({ groups: PROPOSAL_GROUPS, proposals: TABLE_PROPOSALS }, UNDECIDED_TABLES);
    for (const [name, text] of Object.entries(files)) assert.ok(readFileSync(join(folder, name), 'utf8') === text, `${name} is out of date. Run checkDeletionCoverage.ts --proposals with that folder.`);
    assert.deepEqual(readdirSync(join(folder, 'proposals')).sort(), Object.keys(files).filter(name => name.includes('/')).map(name => name.slice('proposals/'.length)).sort(), 'and no file is left of a group that is gone');
  });

  it('pictures that go say what they wait for, until the deletion clears the folders after the steps', () => {
    // The clean-up of the folders keeps a picture that a row still names. So it finds one of these
    // only when it comes after the step that empties the column, or takes the row.
    const service = readFileSync(join(API, 'src/services/accountDeletion/AccountDeletionService.ts'), 'utf8');
    const steps = service.search(/carryOutApprovedRulings\([^;]*'last'\)/), folders = service.search(/await eraseUnnamedFiles\(/), both = steps > 0 && folders > steps;
    for (const name of ['trips', 'events', 'circles', 'discovery_places', 'telegraph_forward_media_jobs']) {
      const { needs } = TABLE_PROPOSALS.find(({ table }) => table === name)!;
      assert.equal(Boolean(needs), !both, `${name}: ${both ? 'the deletion does both now, so take `needs` out' : 'nothing removes its files after the step yet, so it has to say what it needs'}`);
    }
  });
});

describe('the policy that the planner reads', () => {
  // Real tables of the backlog with made-up proposals. The graph sees money in one and safety in two.
  const groups: readonly ProposalGroup[] = [{ id: 'safety', title: 'Safety', suggestion: 'Some of it stays.', why: 'Others rely on it.' }, GROUPS[0]!];
  const real = (table: string, group: string, fate: TableProposal['fate'], ...steps: RulingStep[]): TableProposal => ({ table, group, fate, steps, ...words, why: `Why ${table}` });
  const proposals = [real('blocks', 'safety', 'goes'), real('reports', 'safety', 'unname', { act: 'clear', column: 'reporter_id' }), real('rent_buddy_payouts', 'safety', 'keep'), real('user_mutes', 'safety', 'remove', { act: 'delete', column: 'muter_id' }), real('trip_notes', 'trip-notes', 'unname', { act: 'clear', column: 'author_id' })];
  const plan = (policy: DeletionPolicy) => JSON.parse(JSON.stringify(buildDeletionPlan({ userId: '11111111-2222-4333-8444-555555555555', policy }))) as ReturnType<typeof buildDeletionPlan>;

  it('is the unset one without a yes, or with one that no longer fits', () => {
    assert.equal(approvedPolicy(proposals, groups, []), UNSET_POLICY);
    assert.deepEqual(plan(approvedPolicy(proposals, groups, [])), plan(UNSET_POLICY));
    const later = proposals.map(proposal => (proposal.table === 'blocks' ? { ...proposal, fate: 'keep' as const } : proposal));
    assert.equal(approvedPolicy(later, groups, [yes('safety', proposals)]), UNSET_POLICY);
    assert.equal(approvedPolicy([...proposals, ASKED], [...groups, ASKING], [yes('bans', [...proposals, ASKED])]), UNSET_POLICY, 'a question is no fate');
  });

  it('settles the tables of an approved group in the real plan, and changes nothing else in it', () => {
    const policy = approvedPolicy(proposals, groups, [yes('safety', proposals)]), old = plan(UNSET_POLICY), now = plan(policy);
    const settled: Record<string, string> = { blocks: 'DELETE', reports: 'ANONYMIZE', rent_buddy_payouts: 'RETAIN', user_mutes: 'DELETE' }, own = ({ table }: { table: string }) => table in settled, other = (each: { table: string }) => !own(each);
    assert.deepEqual(Object.fromEntries(now.actions.filter(own).map(({ table, fate }) => [table, fate])), settled);
    for (const { table, resolution } of now.actions.filter(own)) assert.deepEqual(resolution, { source: 'policy', authority: 'owner, 2026-12-24, Safety' }, table);
    assert.deepEqual(policy.entries.map(({ table, reason }) => [table, reason]), proposals.slice(0, 4).map(({ table, why }) => [table, why]));
    assert.equal(old.unresolved.filter(own).length, 4, 'they were open before');
    assert.deepEqual(now.unresolved, old.unresolved.filter(other)); assert.ok(now.unresolved.some(({ table }) => table === 'trip_notes'), 'the group without a yes stays open');
    assert.deepEqual(now.actions.filter(other), old.actions.filter(other)); assert.deepEqual(now.actions.map(({ table }) => table), old.actions.map(({ table }) => table));
    assert.deepEqual([now.policyProblems, now.boundaryViolations, now.unmetStorageHooks, now.cycles], [[], old.boundaryViolations, old.unmetStorageHooks, old.cycles]);
    assert.match(now.policyVersion, /^approved-2026-12-24-[0-9a-f]{12}$/);
    const unseen = plan({ ...policy, entries: policy.entries.map(entry => ({ ...entry, overridesRetentionSignal: false })) });
    assert.deepEqual(unseen.boundaryViolations.filter(own).map(({ table }) => table).sort(), ['blocks', 'reports'], 'without the word of the owner these two would stop the plan');
  });

  it('names each answer by its own day, and tells one list from another', () => {
    const both = approvedPolicy(proposals, groups, [yes('trip-notes', proposals, '2026-12-20'), yes('safety', proposals)]);
    assert.deepEqual(both.entries.map(({ table, authority }) => [table, authority]).slice(-2), [['user_mutes', 'owner, 2026-12-24, Safety'], ['trip_notes', 'owner, 2026-12-20, Notes on trips']]);
    const versions = [both, approvedPolicy(proposals, groups, [yes('safety', proposals), yes('trip-notes', proposals, '2026-12-20')]), approvedPolicy(proposals, groups, [yes('safety', proposals)])].map(({ version }) => version);
    assert.equal(versions[0], versions[1], 'the order of the lines says nothing'); assert.notEqual(versions[0], versions[2]);
  });

  it('lets the planner say that it does not know a newer table', () => {
    const newer = [...proposals, real('zz_newer', 'safety', 'keep')];
    assert.deepEqual(plan(approvedPolicy(newer, groups, [yes('safety', newer)])).policyProblems, [{ table: 'zz_newer', problem: 'policy names a table that is not in the deletion graph' }]);
  });
});

/** The commands themselves, on a copy of the code that has a full list of made-up proposals. */
describe('the check and the script as they are run', () => {
  let folder: string, copy: (file: string) => string;
  const node = (file: string, ...args: string[]) => { const { status, stdout, stderr } = spawnSync(process.execPath, ['--import', 'tsx/esm', copy(file), ...args], { cwd: API, encoding: 'utf8', timeout: 120_000 }); return { status, out: `${stdout}${stderr}`, stdout }; };
  const CHECK = 'src/scripts/checkDeletionCoverage.ts', APPROVE = 'src/scripts/approveDeletionProposals.ts', EVIDENCE = 'src/lib/deletion/tableFates.ts';
  const made = UNDECIDED_TABLES.map((table): TableProposal => ({ table, group: table.startsWith('trip_') ? 'trip-notes' : 'money', fate: 'goes', steps: [], ...words }))
    .map(proposal => (proposal.table === 'trip_notes' ? { ...proposal, fate: 'unname' as const, steps: [{ act: 'clear' as const, column: 'author_id' }] } : proposal));
  const put = (proposals: readonly TableProposal[]) => writeFileSync(copy('src/lib/deletion/proposals/index.ts'), `import type { ProposalGroup, TableProposal } from './types.js';\nexport * from './types.js';\nexport const PROPOSAL_GROUPS: readonly ProposalGroup[] = ${JSON.stringify(GROUPS)};\nexport const TABLE_PROPOSALS: readonly TableProposal[] = ${JSON.stringify(proposals)};\n`);
  /** What scripts/run-security-checks.sh and guardRegistry.ts look for in the output. */
  function assertStillReadable(out: string, passed: boolean) {
    const lines = out.split('\n'), count = (pattern: RegExp) => lines.filter(line => pattern.test(line)).length;
    assert.equal(count(/^\s*[0-9]+ UNCLASSIFIED — survive deletion/), 1); assert.equal(count(/DENOMINATOR\s+[1-9][0-9]* table\(s\) that must have a stated deletion fate/), 1); assert.equal(count(/DENOMINATOR/), 1);
    assert.equal(count(/^✓ every user-linked table in the baseline has a stated deletion fate, and so has every column of the migrations that names a person without a key\.$/), passed ? 1 : 0);
  }
  before(() => {
    folder = mkdtempSync(join(realpathSync(tmpdir()), 'deletion-check-')); copy = file => join(folder, file);
    for (const each of ['src/lib', 'src/scripts']) mkdirSync(copy(each), { recursive: true });
    for (const file of ['package.json', 'src/lib/deletionDispositions.ts', CHECK, APPROVE, 'src/scripts/parseBaselineSchema.ts']) copyFileSync(join(API, file), copy(file));
    for (const each of ['src/lib/deletion', 'src/scripts/lib']) cpSync(join(API, each), copy(each), { recursive: true });
    for (const each of ['baseline', 'src/migrations']) symlinkSync(join(API, each), copy(each));
    writeFileSync(copy('src/lib/deletion/approvals.ts'), writeApprovals(asFound, []));
    // The made-up list says that everything goes, which the measurement knows better. One test asks it.
    writeFileSync(copy(EVIDENCE), 'export const readFates = () => [], evidenceProblems = () => [];\n');
  });
  after(() => { rmSync(folder, { recursive: true }); });

  it('shows both lists, then the yes, and fails once the yes no longer fits', () => {
    put(made); assert.deepEqual(UNDECIDED_TABLES, [...UNCLASSIFIED_BACKLOG, ...DENOMINATOR_CORRECTION_BACKLOG]);
    const open = node(CHECK); assert.equal(open.status, 0, open.out); assertStillReadable(open.out, true);
    const all = made.length, trips = made.filter(({ group }) => group === 'trip-notes').length;
    assert.match(open.out, /^ {3}= 312 tables whose rows survive account deletion with nobody having ruled on them$/m, 'the undecided tables, as before');
    assert.ok(open.out.includes(`   ${all} of the ${all} undecided tables have a proposal, 0 have none.`)); assert.match(open.out, /^ {3}0 of 2 groups approved, with 0 tables\.$/m);
    assert.ok(open.out.includes(`     Notes on trips (trip-notes): ${trips} tables: ${trips - 1} go already, 1 would stay without the person. Not approved.`));
    assert.ok(open.out.indexOf('= 312 tables') < open.out.indexOf('PROPOSALS for these tables'), 'the proposals stand under the undecided tables');

    const said = node(APPROVE, '--groups', 'trip-notes', '--on', DAY); assert.equal(said.status, 0, said.out);
    const approved = node(CHECK); assert.equal(approved.status, 0, approved.out); assertStillReadable(approved.out, true);
    assert.ok(approved.out.includes(`1 of 2 groups approved, with ${trips} tables.`)); assert.match(approved.out, /^ {3}= 312 tables/m, 'and a yes takes nothing off the two dated lists');

    put(made.map(proposal => (proposal.table === 'trip_notes' ? { ...proposal, fate: 'goes', steps: [] } : proposal)));
    const ended = node(CHECK); assert.equal(ended.status, 1, ended.out); assertStillReadable(ended.out, false);
    assert.match(ended.out, /• APPROVAL THAT DOES NOT COUNT: "approvals\.ts" .*trip-notes was approved on 2026-12-24 for another list/); assert.match(ended.out, /FAILED — 1 problem\(s\)/);
  });

  it('ends with an error for a yes that cannot be written, and without one for a question', () => {
    put(made); const file = copy('src/lib/deletion/approvals.ts'), start = readFileSync(file, 'utf8');
    for (const [args, status, words] of [[[], 0, /Run it only after they did/], [['--list'], 0, /money: Money, /], [['--groups', 'gone', '--on', DAY], 1, /No proposal belongs to: gone/], [['--groups', 'money', '--on', '2999-01-01'], 1, /still to come/]] as const) {
      const done = node(APPROVE, ...args); assert.equal(done.status, status, done.out); assert.match(done.out, words); assert.equal(readFileSync(file, 'utf8'), start, args.join(' '));
    }
  });

  it('fails for a forgotten table and a column that is not there, over the real schema', () => {
    put(made.filter(({ table }) => table !== 'blocks').map(proposal => (proposal.table === 'trip_notes' ? { ...proposal, steps: [{ act: 'clear', column: 'no_such_column' }] } : proposal)));
    writeFileSync(copy('src/lib/deletion/approvals.ts'), writeApprovals(asFound, []));
    const { status, out } = node(CHECK); assert.equal(status, 1, out); assert.match(out, /FAILED — 2 problem\(s\)/);
    assert.match(out, /• UNDECIDED WITHOUT A PROPOSAL: "blocks"/); assert.match(out, /• UNKNOWN COLUMN: "trip_notes\.no_such_column"/);
  });

  it('fails for a proposal that says something else than the measurement or the older list of ids', () => {
    put(made); const stand = readFileSync(copy(EVIDENCE), 'utf8'); copyFileSync(join(API, EVIDENCE), copy(EVIDENCE));
    try {
      const { status, out } = node(CHECK); assert.equal(status, 1, out);
      assert.match(out, /• NOT WHAT WAS MEASURED: "trips" is said to go by itself, and the measurement says: owner_id unnamed\./); assert.doesNotMatch(out, /NOT WHAT WAS MEASURED: "blocks"/);
      assert.match(out, /• TWO PROPOSALS DISAGREE: "friend_requests\.requester_id"/); assert.match(out, /• LEFTOVER WITHOUT A PROPOSAL: "canonical_events"/);
    } finally { writeFileSync(copy(EVIDENCE), stand); }
  });

  it('writes the files for the owner into the folder that it is given, and only there', () => {
    put(made); mkdirSync(copy('files'));
    const written = node(CHECK, '--proposals', copy('files')); assert.equal(written.status, 0, written.out); assert.equal(written.stdout, 'proposals.md\nproposals/trip-notes.md\nproposals/money.md\n');
    assert.equal(readFileSync(copy('files/proposals/money.md'), 'utf8').match(/^## `/gm)!.length + readFileSync(copy('files/proposals/trip-notes.md'), 'utf8').match(/^## `/gm)!.length, UNDECIDED_TABLES.length);
    for (const args of [['--proposals'], ['--proposals', copy('not-there')]]) { const refused = node(CHECK, ...args); assert.equal(refused.status, 1, args.join(' ')); assert.match(refused.out, /needs the folder/); }
    assert.throws(() => readdirSync(copy('not-there')));
  });

  it('adds the proposals to the JSON without changing the rest', () => {
    put(made);
    interface Printed { tables: Array<{ table: string; governed: boolean }>; proposals: { undecided: string[]; tables: TableProposal[]; groups: Array<{ group: ProposalGroup; tables: number; digest: string; standing: string }> } }
    const { proposals, ...rest } = JSON.parse(node(CHECK, '--json').stdout) as Printed;
    assert.deepEqual(Object.keys(rest), ['counts', 'floors', 'tables']); assert.ok(rest.tables.length >= UNDECIDED_TABLES.length); assert.deepEqual(rest.tables.filter(({ table, governed }) => UNDECIDED_TABLES.includes(table) && !governed), []);
    assert.deepEqual(proposals.undecided, UNDECIDED_TABLES); assert.deepEqual(proposals.tables, JSON.parse(JSON.stringify(made)));
    assert.deepEqual(proposals.groups.map(({ group, tables, digest, standing }) => [group.id, tables, digest, standing]), GROUPS.map(({ id }) => [id, made.filter(({ group }) => group === id).length, groupDigest(id, made), 'open']));
  });
});
