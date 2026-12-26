/** The hourly job of the five countries (lib/fiveMarketsJob.ts), without a database. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { restoreLinesIn } from '../scripts/replayAfterRestore.js';
import { fiveMarketsJobDetail, getFiveMarketsJobStatus, runFiveMarketsJob } from '../lib/fiveMarketsJob.js';

const flag = (enabled: boolean) => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { enabled }, error: null }) }) }) });
function database(answers: Record<string, { data?: unknown; error?: { code: string } }>, enabled = false) { const asked: string[] = []; return { asked, sc: { from: (name: string) => { asked.push(name); assert.equal(name, 'feature_flags', 'nothing else is read while it is off'); return flag(enabled); }, rpc: async (name: string) => { asked.push(name); return { data: null, error: null, ...(answers[name] ?? { error: { code: 'PGRST202' } }) }; } } }; }
const HOUR = 3_600_000; let clock = Date.parse('2027-01-01T00:00:00Z'); const next = (hours = 1) => (clock += hours * HOUR);
describe('the hourly job', () => {
  it('finds nothing and fails nothing on a database without the proposals, and takes nothing out while that is off', async () => {
    const { sc, asked } = database({}), done = await runFiveMarketsJob(sc, next(48)); assert.equal(done.consecutiveFailures, 0); assert.deepEqual(done.last, { ended: 0, late: { childSafety: 0, objections: 0, matches: 0, bans: 0 }, retention: { ran: false, why: 'off', planned: 0, results: {}, failed: 0, unreadable: [] } });
    assert.deepEqual(asked, ['child_safety_overdue', 'safety_forget', 'safety_review_numbers', 'feature_flags', 'restore_list']); assert.equal(fiveMarketsJobDetail(), 'nothing is late');
    const soon = database({}); await runFiveMarketsJob(soon.sc, next()); assert.ok(!soon.asked.includes('feature_flags'), 'once a day'); const day = database({}); await runFiveMarketsJob(day.sc, next(24)); assert.ok(day.asked.includes('feature_flags'));
  });
  it('writes down what ended for a database that is restored later, from the last look on, and tries again what it could not read', async () => {
    const since: string[] = [], db = (answer: { data?: unknown; error?: { code: string } }) => { const { sc } = database({}); return { ...sc, rpc: async (name: string, args?: any) => { if (name !== 'restore_list') return sc.rpc(name); since.push(args.p_since); return { data: null, error: null, ...answer }; } }; };
    const first = next(); await runFiveMarketsJob(db({ data: [] }), first); await runFiveMarketsJob(db({ error: { code: '57014' } }), next()); await runFiveMarketsJob(db({ data: [{ table: 'reports', id: 'x', action: 'delete', at: 'y' }] }), next()); assert.equal(since[1], new Date(first - 5 * 60_000).toISOString()); assert.equal(since[2], since[1], 'nothing is left out after a failure'); const broken = await runFiveMarketsJob(db({ error: { code: '57014' } }), next()); assert.equal(broken.consecutiveFailures, 1, 'and somebody hears of it');
  });
  it('the lines are found again in a log, and what is not complete is counted and left out', () => {
    const line = { table: 'safety_cases', id: 'SC-1', action: 'overturned', at: '2027-01-01T00:00:00Z' }, log = ['{"level":30,"msg":"something else"}', JSON.stringify({ level: 30, restoreLine: line, msg: 'keep' }), `2027-01-01 host ${JSON.stringify({ restoreLine: line })}`, JSON.stringify({ restoreLine: { ...line, id: '' } }), '{"restoreLine": {"table":'].join('\n');
    assert.deepEqual(restoreLinesIn(log), { lines: [line, line], broken: 2 });
  });
  it('says what is late, and tries every part also when one fails', async () => {
    const all = database({ child_safety_overdue: { data: 2 }, safety_forget: { data: 3 }, safety_review_numbers: { data: { reviews_overdue: 4, matches_overdue: 5, bans_overdue: 6 } } }), done = await runFiveMarketsJob(all.sc, next()); assert.deepEqual([done.last!.ended, done.last!.late, done.consecutiveFailures], [3, { childSafety: 2, objections: 4, matches: 5, bans: 6 }, 0]); assert.equal(fiveMarketsJobDetail(), 'late: 2 child safety duties, 4 objections, 5 matches, 6 bans to look at again');
    const broken = database({ child_safety_overdue: { error: { code: '57014' } }, safety_forget: { data: 1 }, safety_review_numbers: { data: { reviews_overdue: 1 } } }), failed = await runFiveMarketsJob(broken.sc, next()); assert.equal(failed.consecutiveFailures, 1); assert.deepEqual([failed.last!.ended, failed.last!.late.objections], [1, 1]); await runFiveMarketsJob(null, next()); assert.equal(getFiveMarketsJobStatus().consecutiveFailures, 2); await runFiveMarketsJob(all.sc, next()); assert.equal(getFiveMarketsJobStatus().consecutiveFailures, 0);
  });
});
