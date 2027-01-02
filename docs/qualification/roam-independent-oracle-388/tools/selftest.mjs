// Self-test of the package. It runs the reference model only; it never touches
// the product. It proves four things before the freeze:
//   1. expected/ is exactly what the model and scenarios produce (no hand edits);
//   2. the harness passes when the "product" is the model itself, whichever
//      legal serial order or crash outcome it takes;
//   3. each deliberately wrong rule is caught by at least one scored journey;
//   4. the live fast-check property passes on the model and finds and shrinks
//      a defect.

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { executeAll } from './execute.mjs';
import { createAdapter } from './model-adapter.mjs';
import { runJourney } from '../model/runner.mjs';
import { runProperty, seeds } from '../property/model-based.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const verify = existsSync(join(root, 'SHA256SUMS'));
let failures = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}`); if (!cond) failures++; };

// 1
try {
  execFileSync(process.execPath, [join(root, 'tools/generate.mjs'), '--check'], { stdio: 'pipe' });
  ok(true, 'expected/ is byte-identical to a fresh generation');
} catch (e) {
  ok(false, `expected/ differs from a fresh generation: ${e.stdout}`);
}
try {
  runJourney({ id: 'X', title: 'x', fixture: { occurrences: [{ id: 'O1', hosts: ['host'], capacity: 2, start: 100, end: 200, request_until: 90, decision_until: 95, meet_until: 120 }] },
    steps: [{ at: 1, cmd: { op: 'request', actor: 'A', occ: 'O1', party: 1, checkpoint: 1, key: 'k' }, assert: { 'obs.occurrences.O1.occupied': 1 } }] });
  ok(false, 'a wrong author expectation was not detected');
} catch {
  ok(true, 'a wrong author expectation stops the build');
}

// 2
for (const seeded of [false, true]) {
  for (const order of ['first', 'last']) for (const crash of ['committed', 'not_committed']) {
    const r = await executeAll(() => createAdapter({ order, crash }), { seeded, verify });
    const scored = r.results.filter((x) => x.scoring === 'scored');
    const pass = scored.filter((x) => x.verdict === 'pass').length;
    ok(pass === scored.length, `${seeded ? 'seeded' : 'authored'} journeys, model as product (order ${order}, crash ${crash}): ${pass}/${scored.length} pass`);
    for (const x of scored.filter((y) => y.verdict !== 'pass')) console.log(`      ${x.journey} ${x.verdict} step ${x.first_mismatch_step}: ${JSON.stringify(x.steps.find((s) => s.verdict === 'mismatch' || s.verdict === 'harness_error')?.mismatches?.filter((m) => !m.unscored).slice(0, 2) ?? x.setup_error)}`);
  }
}

// 3
const mutants = [
  ['pending_holds_seats', {}], ['waitlist_holds_seats', {}], ['inclusive_deadline', {}], ['partial_admit', {}], ['no_idempotency', {}],
  ['waitlist_lifo', {}], ['no_stale_check', {}], ['new_request_overwrites', {}], ['calendar_confirms_pending', {}], ['checked_in_reconfirm', {}],
  ['supersede_never', {}], ['double_send', {}],
  ['early_reserve_0', { params: { EARLY_RESERVE: 0 } }], ['long_offer_lifetime', { params: { LASTCALL_OFFER_TTL: 9 } }],
  ['no_walkup_buffer', { params: { LASTCALL_WALKUP_BUFFER: 0 } }],
];
console.log('\ndeliberately wrong rule            authored journeys that catch it');
for (const [name, extra] of mutants) {
  const opt = extra.params ? extra : { mutant: name };
  const r = await executeAll(() => createAdapter({ order: 'first', crash: 'committed', ...opt }), { verify });
  const killed = r.results.filter((x) => x.scoring === 'scored' && x.verdict !== 'pass').map((x) => x.journey);
  ok(killed.length > 0, `${name.padEnd(32)} ${killed.join(' ') || 'NOT CAUGHT'}`);
}

// 4
const good = await runProperty(() => createAdapter({}), { seed: seeds.seeds[0], numRuns: 150 });
ok(!good.failed, `live property passes on the model (seed ${good.seed}, ${good.runs} runs)`);
const bad = await runProperty(() => createAdapter({ mutant: 'waitlist_lifo' }), { seed: seeds.seeds[0], numRuns: 400 });
ok(bad.failed, 'live property finds a planted defect and shrinks it');
if (bad.failed) console.log(bad.message.split('\n').slice(0, 3).map((l) => `      ${l}`).join('\n'));

console.log(failures ? `\nSELF-TEST FAILED: ${failures}` : '\nself-test passed');
process.exit(failures ? 1 : 0);
