import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = name => fileURLToPath(new URL(name, import.meta.url));
const file = 'example.db.test.mjs';
const fixture = "import { test, describe } from 'node:test'; describe('group', () => { test('a', () => {}); test('a', () => {}); });";
for (const scenario of ['pass', 'missing inventory', 'lost shard everywhere', 'lost duplicate on control',
  'lost duplicate on hybrid', 'skip', 'todo', 'failed suite', 'missing arm', 'failed test',
  'listed failure', 'listed failure on another order', 'listed failure that passes']) {
  test(scenario, t => {
    const root = mkdtempSync(join(tmpdir(), 'crosswalk-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    writeFileSync(join(root, file), fixture);
    const run = args => spawnSync(process.execPath, args, { cwd: root, env: { ...process.env, NODE_TEST_CONTEXT: undefined }, encoding: 'utf8' });
    const sample = run(['--test', '--test-reporter=' + script('suite-reporter.mjs'), file]);
    assert.equal(sample.status, 0, sample.stderr);
    const records = sample.stdout.trim().split('\n').map(JSON.parse);
    assert.equal(records.length, 3);
    for (const tree of ['release', 'pr827']) for (const arm of [tree, 'shared-ci', 'pr827-first', 'shared-ci+acdef']) {
      const target = tree === 'release' && arm === 'shared-ci';
      if (target && scenario === 'missing arm') continue;
      const dir = join(root, 'suites', tree, arm);
      mkdirSync(dir, { recursive: true });
      if (!(target && scenario === 'missing inventory')) {
        writeFileSync(join(dir, 'expected-files.txt'), file + '\n' + (scenario === 'lost shard everywhere' ? 'lost.db.test.ts\n' : ''));
      }
      const rows = structuredClone(records);
      if ((target && scenario === 'lost duplicate on hybrid') ||
          (arm === 'release' && scenario === 'lost duplicate on control')) rows.shift();
      if (target && ['skip', 'todo'].includes(scenario)) rows[0].status = scenario;
      if (target && scenario === 'failed suite') rows.find(r => r.kind === 'suite').status = 'fail';
      if (target && ['failed test', 'listed failure', 'listed failure on another order'].includes(scenario)) rows[0].status = 'fail';
      writeFileSync(join(dir, 'shard-0.jsonl'), rows.map(row => JSON.stringify(row)).join('\n'));
    }
    const known = join(root, 'known.csv');
    const order = scenario === 'listed failure on another order' ? 'pr827-first' : 'shared-ci';
    writeFileSync(known, 'suites,order,file,test,finding\n' + (scenario.startsWith('listed failure') ? `release,${order},${file},"${records[0].name}",N1\n` : ''));
    const result = run([script('compare-suites.mjs'), '--in', root, '--known', known]);
    // A listed failure is explained, and still not a pass.
    assert.equal(result.status, { pass: 0, 'listed failure': 3 }[scenario] ?? 1, result.stdout + result.stderr);
    const report = JSON.parse(readFileSync(join(root, 'suites', 'comparison.json'), 'utf8'));
    assert.equal(report.findings.length === 0, ['pass', 'listed failure'].includes(scenario));
    assert.equal(report.knownFailures.length, scenario === 'listed failure' ? 1 : 0);
  });
}
