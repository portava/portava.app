/** Carries out what the owner said yes to, one table after the other.
 *
 * lib/deletion/proposals says what is proposed for each table, lib/deletion/approvals.ts
 * which questions of the list have a yes. A table without one is never named here, and
 * while there is no yes at all the database is not asked anything.
 *
 * The rows are changed inside the database, by apply_account_table_ruling, because some of
 * these tables refuse a change from the service. It gets the name of a table and the
 * digest of its steps, never the steps, and does only the ones it was installed with. So
 * steps that changed after the yes stop the deletion before its claim. Where a table needs
 * another change of the database as well, `asks` names the function that says whether it is
 * installed, and no deletion starts until that one says yes too. Nor does one start while
 * an approved table with steps still says in `needs` what has to be built first.
 *
 * AccountDeletionService.ts calls this in three places, and `late` in eraseLateRecords:
 *
 *    import { approvedRulingsReady, carryOutApprovedRulings, rowsIn, rulingStopped } from './approvedRulings.js';
 *
 * 1. In executeAccountDeletion, as the last question inside the `try` that ends with
 *    account_deletion_checks_ready, so before the holds are read and before the claim:
 *
 *    if (!await approvedRulingsReady(sc)) return refused(RULES_UNAVAILABLE);
 *
 * 2. In executeAccountDeletionSteps, as the last line inside `if (receipt) {`, so after
 *    erase_account_media_events and before delete_sourceless_moment_contributions. Rows that
 *    are found through a post, a message, a memory or a story of theirs (`first`) can only be
 *    found while those are there, and here all of them still are. Not one step earlier:
 *    erase_account_media_events also writes the marker that tells the report that an attempt
 *    began to erase. A worker that stopped before it would be reported as one that erased
 *    nothing:
 *
 *    if (!await step(steps, "carry_out_first_rulings", async () => rowsIn(await carryOutApprovedRulings(sc, userId, { request: deletionRequestId!, token: executionToken! }, 'first')))) { warnings.push(rulingStopped(steps.at(-1)?.error, 'first')); return { ok: false, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts }; }
 *
 * 3. In executeAccountDeletionSteps, on its own line between release_kept_profile_shares
 *    and confirm_lasting_removals. The identity is still there, so what only loses the
 *    name when it goes can still be found by it, and an attempt that fails can be repeated.
 *    This does every approved table, also the ones of the first call, because rows may have
 *    come in between:
 *
 *    if (!await step(steps, "carry_out_approved_rulings", async () => rowsIn(await carryOutApprovedRulings(sc, userId, { request: deletionRequestId!, token: executionToken! }, 'last')))) { warnings.push(rulingStopped(steps.at(-1)?.error, 'last')); return { ok: false, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts }; }
 *
 * The number of rows goes on the step, and per table into the log. It must not go into
 * deletedCounts or tombstonedCounts: a receipt takes three names only (4370), and any
 * other would refuse the removal of the identity. */
import { logger } from '../../lib/logger.js';
import { APPROVALS, approvedProposals, type Approval } from '../../lib/deletion/approvals.js';
import { PROPOSAL_GROUPS, stepsDigest, TABLE_PROPOSALS, takesEveryRow, type ProposalGroup, type TableProposal } from '../../lib/deletion/proposals/index.js';

/** What is proposed, what the owner said yes to, and the words of the questions. */
export interface Rulings { proposals: readonly TableProposal[]; approvals: readonly Approval[]; groups?: readonly ProposalGroup[] }
let today: Rulings = { proposals: TABLE_PROPOSALS, approvals: APPROVALS };
/** What the owner said yes to, as the code has it. */
export const rulingsToday = (): Rulings => today;
/** Test seam: other rulings for a test of the deletion around them. Gives back how to undo it. */
export function _setRulingsForTest(instead: Rulings): () => void {
  const before = today;
  today = instead;
  return () => { today = before; };
}

/** `first`: right after the claim, only what is marked so. `last`: just before the identity goes, everything. `late`: STILL_WRITTEN again. */
export type Moment = 'first' | 'last' | 'late';

/** One call changes this many rows, so that it ends well within the time a request has. */
export const ROWS_AT_ONCE = 1_000;
/** More than half a million rows of one person in one table are left to the next attempt. */
export const MOST_CALLS = 500;

/** The changes of the database that a table can need besides its steps, and how each is asked
 * whether it is installed. They are written out, so that the check for schema that is not
 * applied yet sees every name. */
const CHANGES: Readonly<Record<string, (sc: any) => PromiseLike<{ data: unknown; error: any }>>> = {
  account_booking_records_ready: sc => sc.rpc('account_booking_records_ready'),
  account_table_doors_ready: sc => sc.rpc('account_table_doors_ready'),
};

/** Something about the approvals themselves is wrong. Nothing was asked or changed. */
export const APPROVALS_UNFIT = 'approved_rulings_unfit';
/** Followed by the table it happened at. */
export const RULING_STOPPED = 'approved_ruling_stopped';
const MORE_ROWS = 'more rows than one attempt takes';

/** The approved tables where something is done, in the order it has to be done, the other
 * questions that the approved tables have for the database, and every reason why nothing
 * may start. */
export function approvedWork({ proposals, approvals, groups = PROPOSAL_GROUPS }: Rulings = today): { work: TableProposal[]; asks: string[]; problems: string[] } {
  if (approvals.length === 0) return { work: [], asks: [], problems: [] };
  const { approved, problems: unfit } = approvedProposals(proposals, approvals), problems = [...unfit], work: TableProposal[] = [];
  const waiting = approved.filter(({ steps }) => steps.length > 0), asks = [...new Set(approved.flatMap(one => one.asks ?? []))];
  for (const one of approved) if (one.asks !== undefined && !Object.hasOwn(CHANGES, one.asks)) problems.push(`${one.table}: asks ${JSON.stringify(one.asks)}, and the server knows no change of that name`);
  for (const { table, fate, steps, needs } of waiting) {
    // For example the files that a column names: once a step has emptied it, nobody finds them any more.
    if (needs) problems.push(`${table}: its steps wait for something that is not built yet, see "needs" in its proposal`);
    // The yes was to a word on the list. Steps that do something else were never approved.
    if (!['remove', 'unname'].includes(fate)) problems.push(`${table}: "${fate}" changes nothing, and it has steps`);
    if (fate === 'unname' && steps.some(takesEveryRow)) problems.push(`${table}: the rows were to stay, and a step deletes every one of them`);
  }
  // A row that is held refuses to go, and without this that would only show once the content is gone.
  for (const { table, after = [] } of waiting) for (const holder of after) {
    const other = proposals.find(one => one.table === holder && one.table !== table && one.steps.length > 0);
    if (!other) problems.push(`${table}: has to go after ${holder}, and no steps are proposed for another table of that name`);
    else if (!waiting.some(one => one.table === holder)) problems.push(`${table}: can only go after ${holder}, and the question "${groups.find(({ id }) => id === other.group)?.title ?? other.group}" that ${holder} belongs to has no yes`);
  }
  // Otherwise the first call would do the later one of the two, and the earlier one would come too late.
  for (const one of waiting) for (const other of waiting) if (other.first && !one.first && goesBefore(one, other)) problems.push(`${one.table}: has to go before ${other.table}, which goes at the first moment, and is not marked "first" itself`);
  while (waiting.length > 0) {
    const next = waiting.findIndex(one => !waiting.some(other => goesBefore(other, one)));
    if (next < 0) { problems.push(`${circleIn(waiting).join(', ')}: each has to go before another of them`); break; }
    work.push(...waiting.splice(next, 1));
  }
  return { work, asks, problems };
}

/** What is found through another table goes before that table, while its rows are there. What
 * goes only when another table has nobody else in it goes after that table: a trip cannot go
 * while its conversation is there, and that one may have a ruling by which it goes itself.
 * What a key of another table holds goes after it as well (`after`). Where none of this is
 * said, the order of the list stays. */
const goesBefore = (one: TableProposal, other: TableProposal): boolean => one.table !== other.table && (one.steps.some(({ through }) => through?.table === other.table)
  || [...(other.after ?? []), ...other.steps.flatMap(({ alone = [] }) => alone.map(({ table }) => table))].includes(one.table));
/** The tables of one circle, when every table waits for another one. */
function circleIn(waiting: readonly TableProposal[]): string[] {
  const seen: TableProposal[] = []; let one = waiting[0]!;
  while (!seen.includes(one)) { seen.push(one); one = waiting.find(other => goesBefore(other, one))!; }
  return seen.slice(seen.indexOf(one)).map(({ table }) => table);
}

/** Whether a deletion may start. Without an approval there is nothing to ask. With one, the
 * database has to have exactly the approved steps of every approved table, and then every
 * other change that one of these tables needs. Only `true` is a yes. */
export async function approvedRulingsReady(sc: any, given: Rulings = today): Promise<boolean> {
  const { work, asks, problems } = approvedWork(given);
  if (problems.length > 0) { logger.error({ problems }, 'account deletion: the approvals do not fit the proposals'); return false; }
  const saysYes = async (asked: string, answer: PromiseLike<{ data: unknown; error: any }>): Promise<boolean> => {
    const { data, error } = await answer;
    if (error || data !== true) logger.warn({ asked, sqlstate: error?.code }, 'account deletion: the database does not have what was approved, or did not say');
    return !error && data === true;
  };
  try {
    const p_rulings = Object.fromEntries(work.map(proposal => [proposal.table, stepsDigest(proposal)]));
    if (work.length > 0 && !await saysYes('the approved steps', sc.rpc('account_table_rulings_ready', { p_rulings }))) return false;
    for (const name of asks) if (!await saysYes(name, CHANGES[name]!(sc))) return false;
    return true;
  } catch { return false; }
}

/** Changes the rows of the approved tables of this moment that name this person, and says how
 * many in each. It throws at the first table that is not finished, with its name. Every call
 * is committed by itself and looks for what still names the person, so the next attempt goes
 * on where this one stopped. */
export async function carryOutApprovedRulings(sc: any, userId: string, { request, token }: { request: string; token: string }, moment: Moment, given: Rulings = today): Promise<Record<string, number>> {
  const { work, problems } = approvedWork(given), touched: Record<string, number> = {};
  if (problems.length > 0) throw new Error(`${APPROVALS_UNFIT}:${problems.join('; ')}`);
  const now = moment === 'last' ? work : work.filter(({ first, table }) => (moment === 'first' ? first && !LEFT_TO_THE_POSTS.includes(table) : STILL_WRITTEN.includes(table)));
  try {
    for (const proposal of now) touched[proposal.table] = await carryOut(sc, userId, { request, token }, proposal);
  } finally { if (now.length > 0) logger.info({ moment, touched, tables: now.length }, 'account deletion: approved rulings'); }
  return touched;
}
async function carryOut(sc: any, userId: string, { request, token }: { request: string; token: string }, proposal: TableProposal): Promise<number> {
  const { table } = proposal, digest = stepsDigest(proposal), stopped = (why: unknown) => new Error(`${RULING_STOPPED}:${table}:${why}`);
  let rows = 0;
  for (let calls = 0; calls < MOST_CALLS; calls++) {
    let answer: any;
    try { answer = await sc.rpc('apply_account_table_ruling', { p_request: request, p_token: token, p_user: userId, p_table: table, p_digest: digest, p_limit: ROWS_AT_ONCE }); }
    catch (error: any) { throw stopped(error?.message ?? error); }
    if (answer?.error) throw stopped(answer.error.message ?? answer.error);
    const { touched, done } = answer?.data ?? {};
    if (!Number.isSafeInteger(touched) || touched < 0 || typeof done !== 'boolean') throw stopped('the answer could not be read');
    rows += touched;
    if (done) return rows;
    if (touched === 0) throw stopped('the database changed nothing and says that it is not done');
  }
  throw stopped(MORE_ROWS);
}
/** Where a request that stays open after the claim (lib/accountErasureGate.ts) can write the id
 * of the person after the last moment, and nothing but a ruling takes it away: a call for help
 * in a chat and the notice about it, a trip in an emergency, leaving a shared map. */
export const STILL_WRITTEN: readonly string[] = ['telegraph_outbox', 'notification_dispatch_pending', 'trip_events', 'trip_command_receipts', 'locate_friends_audit'];
/** The table that such an error names. */
export const stoppedAt = (error: any): string => { const [code, table] = String(error?.message).split(':'); return code === RULING_STOPPED && table ? table : 'what was approved for single tables'; };
export const rowsIn = (touched: Readonly<Record<string, number>>): number => Object.values(touched).reduce((sum, rows) => sum + rows, 0);

/** The words for an administrator. They name the table, and never quote the database: its
 * message can contain a part of a row. */
export function rulingStopped(error = '', moment: Moment = 'last'): string {
  const [code, table, ...why] = error.split(':'), before = 'This attempt stopped before it removed any post, message or file of theirs';
  const stays = moment === 'first' ? before : 'The sign-in identity stays, with everything that only goes together with it';
  if (code !== RULING_STOPPED || !table) return `What was approved for the remaining records does not fit what is proposed for them now, so none of it was carried out. ${stays}. It has to be corrected in the server first`;
  if (why.join(':') === MORE_ROWS) return `This attempt changed as many rows of ${table} as one attempt takes, and nothing went wrong. Continue: start the next attempt, which goes on with the rest`;
  return `What was approved for ${table} could not be carried out in full. ${stays}. Start another reviewed attempt, which goes on from there`;
}

/** Marked `first`, because its rows are found through the posts. Each post takes its own row
 * along, with the place it had put on the shared list, and that row is the only way to the
 * place (postPlaces.ts). Deleted at the first moment, the place would stay for good. */
const LEFT_TO_THE_POSTS: readonly string[] = ['external_place_references'];
