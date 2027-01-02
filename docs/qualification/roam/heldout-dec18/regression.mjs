// Regression only. Preserve the frozen runner's raw status and the five known
// oracle mismatches. Each hosted runner creates its own database and checkout.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const batches = [
  { suffix: '', count: 50, steps: 547, misses: ['H21','T01','T02','T05'],
    hash: '152147c5d988e44b77e3ea9ecb1ccd3d51a3b0190d16fb18fb65526f06e5b77f' },
  { suffix: '-b', count: 20, steps: 169, misses: ['B05'],
    hash: '348a94a0e00bc174257d17d4f4bb94bb5406aea98e4e3a0705fda6376915189e' },
];
function reference(batch) {
  const bytes = readFileSync(join(here, 'first-run' + batch.suffix + '.json'));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), batch.hash);
  return JSON.parse(bytes);
}
// The first UUID in H21's submission reply is allocated by PostgreSQL.
// Keep the action, stop, booker, status and every state difference intact.
function normalized(row) {
  const misses = structuredClone(row.misses);
  if (row.id === 'H21') {
    for (const miss of misses) if (miss.step === 11) {
      miss.why = miss.why.map(reason => reason.replace(
        /^(reply 200 \{"id":")[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(")/, '$1<generated>$2'));
    }
  }
  return misses;
}
// Only compare by value when the original fingerprint can be reproduced.
// The frozen scorer serializes rows from an unordered SQL query, so any journey
// where two parties share an outing can change its fingerprint and no value.
const baselineStates = JSON.parse(readFileSync(join(here, 'baseline-states.json'), 'utf8'));
// Journeys whose one allowed history can be serialized in more than one order.
function orderSensitive(batch) {
  const misses = new Set(batch.misses);
  return JSON.parse(readFileSync(join(here, 'expected' + batch.suffix + '.json'), 'utf8'))
    .filter(c => (c.branches.length === 1 || misses.has(c.id))
      && c.branches.some(steps => steps.some(step => Object.values(step.state.outings).some(o => Object.keys(o.parties).length > 1))))
    .map(c => c.id);
}
function checkHistory(baseline, row, states) {
  const prior = baselineStates[row.id];
  if (!prior || row.trace === baseline.trace) {
    assert.equal(row.trace, baseline.trace, row.id + ' changed state history');
    return;
  }
  validateStates(baseline, prior);
  validateStates(row, states);
  assert.deepEqual(states, prior, row.id + ' changed state values');
  console.log(row.id, 'state values match, object key order changed at steps', differences(prior, states).orderOnly);
}
function verify(batch, actual, histories = {}) {
  const prior = reference(batch);
  const cases = JSON.parse(readFileSync(join(here, 'expected' + batch.suffix + '.json'), 'utf8'));
  const alternatives = new Map(cases.map(c => [c.id, c.branches.length]));
  assert.equal(alternatives.size, batch.count);
  assert.deepEqual(actual.frozen, prior.frozen);
  assert.equal(actual.results.length, batch.count);
  const rows = new Map(actual.results.map(row => [row.id, row]));
  assert.equal(rows.size, batch.count, 'duplicate journey');
  assert.equal(actual.results.reduce((sum, row) => sum + row.steps, 0), batch.steps);
  const mismatches = [], historyFailures = [];
  for (const baseline of prior.results) {
    const row = rows.get(baseline.id);
    assert.ok(row && !('harness' in row), baseline.id + ' missing or failed to execute');
    assert.equal(row.steps, baseline.steps, row.id);
    assert.equal(row.clock, baseline.clock, row.id);
    assert.equal(row.title, baseline.title, row.id);
    assert.match(row.trace, /^[a-f0-9]{16}$/);
    assert.equal(row.match, baseline.match, row.id);
    assert.deepEqual(normalized(row), normalized(baseline), row.id);
    assert.ok(alternatives.has(row.id));
    assert.equal(row.overlap.length, baseline.overlap.length, row.id + ' concurrency steps');
    baseline.overlap.forEach((count, i) => {
      assert.ok(Number.isInteger(row.overlap[i]) && row.overlap[i] >= count, row.id + ' lost lock overlap');
    });
    if (!row.match) mismatches.push(row.id);
    if (!row.match || alternatives.get(row.id) === 1) {
      try { checkHistory(baseline, row, histories[row.id]); }
      catch (error) { historyFailures.push(error); }
    }
  }
  assert.deepEqual(mismatches.sort(), batch.misses);
  if (historyFailures.length) throw new AggregateError(historyFailures, 'State history changed for ' + historyFailures.map(error => error.message.split(' ')[0]).join(', '));
  return { count: rows.size, steps: batch.steps, mismatches };
}
// The scorer hashes the exact JSON representation. Retain just synthetic
// states for comparison, never the transport replies in the raw trace.
function validateStates(row, states) {
  assert.equal(states.length, row.steps, row.id);
  assert.equal(createHash('sha256').update(JSON.stringify(states)).digest('hex').slice(0, 16), row.trace, row.id);
}
function differences(left, right) {
  assert.equal(left.length, right.length);
  const orderOnly = [], changed = [];
  left.forEach((state, i) => {
    if (!isDeepStrictEqual(state, right[i])) changed.push(i + 1);
    else if (JSON.stringify(state) !== JSON.stringify(right[i])) orderOnly.push(i + 1);
  });
  return { orderOnly, changed };
}
if (process.argv[2] === '--self-test') {
  const a = { parties: { a: ['approved', 2], b: ['held', 1] } };
  const b = { parties: { b: ['held', 1], a: ['approved', 2] } };
  assert.deepEqual(differences([a, b, a], [b, b, { parties: { a: ['approved', 3], b: ['held', 1] } }]),
    { orderOnly: [1], changed: [3] });
  assert.throws(() => validateStates({ id: 'fixture', steps: 1, trace: '0000000000000000' }, [a]));

  for (const batch of batches) {
    verify(batch, reference(batch));
    for (const mutate of [
      data => data.results.pop(),
      data => data.results[0] = data.results[1],
      data => data.results[0].harness = 'failed',
      data => data.results[0].match = false,
      data => data.results.find(r => !r.match).misses[0].why.push('unexpected'),
      data => data.results.find(r => !r.match).trace = '0000000000000000',
      data => data.frozen['oracle.py'] = 'different',
      data => data.results.find(r => r.overlap[0] > 0).overlap[0] = 0,
      data => data.results.find(r => !r.overlap.length && r.match).trace = 'ffffffffffffffff',
    ]) {
      const data = reference(batch);
      mutate(data);
      assert.throws(() => verify(batch, data));
    }
  }
  // A missing history would turn a harmless change of row order into a failure.
  assert.deepEqual(Object.keys(baselineStates).sort(), batches.flatMap(orderSensitive).sort());
  const recorded = batches.flatMap(batch => reference(batch).results);
  for (const [id, states] of Object.entries(baselineStates)) {
    const baseline = recorded.find(row => row.id === id);
    validateStates(baseline, states);
    const withTrace = values => ({ ...baseline, trace: createHash('sha256').update(JSON.stringify(values)).digest('hex').slice(0, 16) });
    const reordered = states.map(state => Object.fromEntries(Object.entries(state).reverse()));
    checkHistory(baseline, withTrace(reordered), reordered);
    const altered = structuredClone(reordered);
    Object.values(altered[0].outings)[0].remaining++;
    assert.throws(() => checkHistory(baseline, withTrace(altered), altered), /changed state values/);
    assert.throws(() => checkHistory(baseline, withTrace(altered), reordered));
  }
  console.log('Both recorded batches validated and 18 mutated results rejected');
} else if (process.argv[2] === '--compare') {
  const [left, right] = process.argv.slice(3);
  assert.notEqual(resolve(left), resolve(right));
  const read = (dir, name) => readFileSync(join(dir, name), 'utf8').trim();
  for (const dir of [left, right]) {
    assert.match(read(dir, 'revision.txt'), /^[a-f0-9]{40}$/);
    assert.equal(read(dir, 'revision.txt'), process.env.GITHUB_SHA);
    assert.match(read(dir, 'cluster.txt'), /^[0-9]+$/);
  }
  assert.notEqual(read(left, 'cluster.txt'), read(right, 'cluster.txt'), 'same PostgreSQL cluster');
  const failures = [];
  for (const batch of batches) {
    const name = 'run' + batch.suffix + '.json';
    const [a, b] = [left, right].map(dir => {
      const data = JSON.parse(read(dir, name));
      assert.equal(data.platform, 'linux');
      assert.match(data.postgres, /^16\./);
      assert.match(data.node, /^v24\./);
      const histories = JSON.parse(read(dir, name + '.states'));
      for (const row of data.results) validateStates(row, histories[row.id]);
      try { verify(batch, data, histories); } catch (error) { failures.push(error); }
      return { ...data, histories };
    });
    const traces = new Map(a.results.map(row => [row.id, row.trace]));
    const changed = b.results.filter(row => traces.get(row.id) !== row.trace).map(row => row.id);
    for (const id of changed) console.log(name, id, differences(a.histories[id], b.histories[id]));
    console.log('Known mismatches in both runs:', batch.misses);
  }
  if (failures.length) throw new AggregateError(failures, 'Reported differences do not waive baseline failures');
} else {
  assert.equal(process.platform, 'linux');
  assert.equal(process.env.HELDOUT_PG, 'postgresql://postgres@127.0.0.1:54329');
  for (const key of ['HELDOUT_SETUP','HELDOUT_TEMPLATE','HELDOUT_DIR']) assert.ok(!process.env[key], key);
  const dir = resolve(process.argv[2]);
  const failures = [];
  for (const batch of batches) {
    const file = join(dir, 'run' + batch.suffix + '.json');
    assert.ok(!existsSync(file), 'Refusing stale results');
    const raw = mkdtempSync(join(tmpdir(), 'roam-regression-'));
    const child = spawnSync(process.execPath, ['--import','tsx/esm',join(here,'run.mjs')], {
      stdio: 'inherit', env: { ...process.env, HELDOUT_OUT: file, HELDOUT_TRACE: raw, HELDOUT_BATCH: batch.suffix ? 'b' : 'a' },
    });
    try {
      assert.ifError(child.error);
      const data = JSON.parse(readFileSync(file, 'utf8'));
      assert.equal(data.platform, 'linux');
      assert.match(data.postgres, /^16\./);
      assert.match(data.node, /^v24\./);
      const histories = {};
      for (const row of data.results) {
        assert.match(row.id, /^[A-Z][0-9]+$/);
        const trace = JSON.parse(readFileSync(join(raw, row.id + '.json'), 'utf8'));
        const states = trace.map(step => step.state);
        validateStates(row, states);
        histories[row.id] = states;
      }
      writeFileSync(file + '.states', JSON.stringify(histories));
      const summary = verify(batch, data, histories);
      // The original scorer exits 1 for any mismatch, even a documented oracle error.
      assert.equal(child.status, summary.mismatches.length ? 1 : 0);
      writeFileSync(file + '.summary', JSON.stringify({ ...summary, rawExit: child.status }) + '\n');
      console.log('Regression matched prior results. Unresolved oracle cases', summary.mismatches);
    } catch (error) { failures.push(error); }
    finally { rmSync(raw, { recursive: true, force: true }); }
  }
  if (failures.length) throw new AggregateError(failures, 'Roam regression changed or failed');
}
