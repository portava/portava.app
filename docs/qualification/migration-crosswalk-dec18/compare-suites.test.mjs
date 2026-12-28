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
  'listed failure', 'listed failure on another order', 'listed failure that passes',
  'listed failure with another error', 'listed failure and a killed runner', 'listed failure and no exit recorded',
  'listed failure that needs a withheld privilege', 'lost test beside the grants',
  'listed todo', 'listed todo that is finished', 'listed todo with another reason']) {
  test(scenario, t => {
    const root = mkdtempSync(join(tmpdir(), 'crosswalk-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    writeFileSync(join(root, file), fixture);
    const run = args => spawnSync(process.execPath, args, { cwd: root, env: { ...process.env, NODE_TEST_CONTEXT: undefined }, encoding: 'utf8' });
    const sample = run(['--test', '--test-reporter=' + script('suite-reporter.mjs'), file]);
    assert.equal(sample.status, 0, sample.stderr);
    const records = sample.stdout.trim().split('\n').map(JSON.parse);
    assert.equal(records.length, 3);
    for (const tree of ['release', 'pr827']) for (const arm of [tree, 'shared-ci', 'pr827-first', 'shared-ci+cdef', ...(tree === 'release' ? ['shared-ci-4383'] : [])]) {
      const target = tree === 'release' && arm === 'shared-ci';
      if (target && scenario === 'missing arm') continue;
      const dir = join(root, 'suites', tree, arm);
      mkdirSync(dir, { recursive: true });
      if (!(target && scenario === 'missing inventory')) {
        writeFileSync(join(dir, 'expected-files.txt'), file + '\n' + (scenario === 'lost shard everywhere' ? 'lost.db.test.ts\n' : ''));
      }
      const rows = structuredClone(records);
      if ((target && scenario === 'lost duplicate on hybrid') ||
          (arm === 'release' && scenario === 'lost duplicate on control') ||
          (arm === 'shared-ci-4383' && scenario === 'lost test beside the grants')) rows.shift();
      if (target && ['skip', 'todo'].includes(scenario)) rows[0].status = scenario;
      if (target && scenario.startsWith('listed todo') && !scenario.endsWith('finished')) Object.assign(rows[0], { status: 'todo', reason: scenario.endsWith('another reason') ? 'flaky' : 'waits for the other team' });
      if (target && scenario === 'failed suite') rows.find(r => r.kind === 'suite').status = 'fail';
      // A failure with any cause but the four privileges is there with and without them.
      if (arm === 'shared-ci-4383' && scenario.startsWith('listed failure') && !/passes$|withheld privilege$/.test(scenario)) Object.assign(rows[0], { status: 'fail', error: 'the recorded reason, line 3' });
      if (target && (scenario === 'failed test' || (scenario.startsWith('listed failure') && !scenario.endsWith('passes')))) {
        Object.assign(rows[0], { status: 'fail', error: scenario.endsWith('another error') ? 'connection refused' : 'ERROR:  the recorded\nreason, line 3' });
      }
      writeFileSync(join(dir, 'shard-0.jsonl'), rows.map(row => JSON.stringify(row)).join('\n'));
      const exit = target && scenario.endsWith('killed runner') ? '137' : rows.some(r => r.status === 'fail') ? '1' : '0';
      if (!(target && scenario.endsWith('no exit recorded'))) writeFileSync(join(dir, 'shard-0.exit'), exit + '\n');
    }
    const known = join(root, 'known.csv');
    const order = scenario === 'listed failure on another order' ? 'pr827-first' : 'shared-ci';
    writeFileSync(known, 'suites,order,file,test,finding,error\n' + (scenario.startsWith('listed failure') ? [order, 'shared-ci-4383'].map((o) => `release,${o},${file},"${records[0].name}",N1,"the recorded reason, line 3"\n`).join('')
      : scenario.startsWith('listed todo') ? `release,shared-ci,${file},"${records[0].name}",todo,waits for the other team\n` : ''));
    const result = run([script('compare-suites.mjs'), '--in', root, '--known', known]);
    // A listed failure is explained, and still not a pass.
    assert.equal(result.status, { pass: 0, 'listed todo': 0, 'listed failure': 3 }[scenario] ?? 1, result.stdout + result.stderr);
    const report = JSON.parse(readFileSync(join(root, 'suites', 'comparison.json'), 'utf8'));
    assert.equal(report.findings.length === 0, ['pass', 'listed failure', 'listed todo'].includes(scenario));
    assert.deepEqual(report.stillTodo, scenario === 'listed todo' ? [`release/shared-ci: ${file} > ${records[0].name} (waits for the other team) :: its checks pass`] : []);
    assert.equal(report.knownFailures.filter((k) => k.startsWith('release/shared-ci:')).length, /^listed failure( and .*| that needs .*)?$/.test(scenario) ? 1 : 0);
    // Only a test that the four privileges turn green is a dependency on them.
    assert.equal(report.findings.some((f) => f.startsWith('release depends on a privilege')), ['failed test', 'listed failure that needs a withheld privilege'].includes(scenario));
  });
}

// One job on its own, as run-suites.sh judges it.
for (const [scenario, change, expected] of [
  ['every test passed', {}, 0],
  ['only a listed failure', { fail: 'the recorded reason', exit: '1' }, 3],
  ['a listed test fails with another error', { fail: 'connection refused', exit: '1' }, 1],
  ['a listed failure, and the runner was killed', { fail: 'the recorded reason', exit: '137' }, 1],
  ['a listed failure, and no exit was recorded', { fail: 'the recorded reason' }, 1],
  ['the runner failed and named no test', { exit: '1' }, 1],
  ['the runner ended 0 although a test failed', { fail: 'the recorded reason', exit: '0' }, 1],
  ['a required suite is missing', { exit: '0', required: 'src/test/db/other.db.test.ts' }, 1],
]) test(`one job: ${scenario}`, t => {
  const root = mkdtempSync(join(tmpdir(), 'crosswalk-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const rows = [{ file, name: 'a', status: 'pass' }, { file, name: 'b', status: change.fail ? 'fail' : 'pass', error: change.fail }];
  writeFileSync(join(root, 'expected-files.txt'), file + '\n');
  writeFileSync(join(root, 'shard-0.jsonl'), rows.map(r => JSON.stringify({ kind: 'test', ...r })).join('\n'));
  if (change.exit ?? (change.fail ? null : '0')) writeFileSync(join(root, 'shard-0.exit'), (change.exit ?? '0') + '\n');
  writeFileSync(join(root, 'run-tests.sh'), change.required ?? '');
  writeFileSync(join(root, 'known.csv'), 'suites,order,file,test,finding,error\n' + (change.fail ? `release,shared-ci,${file},b,N1,the recorded reason\n` : ''));
  const result = spawnSync(process.execPath, [script('check-suites.mjs'), '--dir', root, '--tree', 'release', '--order', 'shared-ci',
    '--required', join(root, 'run-tests.sh'), '--known', join(root, 'known.csv')], { encoding: 'utf8' });
  assert.equal(result.status, expected, result.stdout + result.stderr);
  assert.equal(result.stdout.includes('::error::'), expected === 1, result.stdout);
});

test('the reporter keeps a file exit even when the individual tests passed', () => {
  const root = mkdtempSync(join(tmpdir(), 'crosswalk-exit-'));
  try {
    writeFileSync(join(root, file), fixture + " process.on('exit', () => { process.exitCode = 7; });");
    const run = spawnSync(process.execPath, ['--test', '--test-reporter=' + script('suite-reporter.mjs'), file],
      { cwd: root, env: { ...process.env, NODE_TEST_CONTEXT: undefined }, encoding: 'utf8' });
    assert.notEqual(run.status, 0);
    const rows = run.stdout.trim().split('\n').map(JSON.parse);
    assert.equal(rows.filter(row => row.status === 'pass' && row.kind === 'test').length, 2);
    assert.equal(rows.find(row => row.status === 'fail')?.exitCode, 7);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an error after the last test fails the file, and the log says which error', t => {
  const root = mkdtempSync(join(tmpdir(), 'crosswalk-late-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const late = "import { after, describe, test } from 'node:test'; import { EventEmitter } from 'node:events'; const later = go => setTimeout(go, 200); test('one', () => {});";
  for (const [how, source, wanted] of [
    ['thrown after the last test', "test('two', () => { later(() => { throw new Error('late one'); }); });", 'late one'],
    ['a promise nobody waited for', "test('two', () => { later(() => { Promise.reject(new Error('late two')); }); });", 'late two'],
    ['a connection that breaks after the clean-up', "const link = new EventEmitter(); after(() => { later(() => link.emit('error', new Error('late three'))); });", 'late three'],
    ['thrown after the results were told', "process.once('beforeExit', () => later(() => { throw new Error('late four'); }));", 'late four'],
    ['a clean-up that fails', "describe('group', () => { test('two', () => {}); after(() => { throw new Error('late five'); }); });", 'late five'],
    ['a clean-up of the whole file that fails', "after(() => { throw new Error('late six'); });", 'late six'],
    ['thrown after a test had failed already', "test('two', () => { throw new Error('early'); }); process.once('beforeExit', () => later(() => { throw new Error('late seven'); }));", 'late seven'],
    ['an end by a signal', "process.once('beforeExit', () => later(() => { console.error('late eight'); process.kill(process.pid, 'SIGKILL'); }));", 'late eight'],
    ['a long error, whose message comes first', "process.once('beforeExit', () => later(() => { const e = new AggregateError(Array.from({ length: 9 }, (_, i) => new Error('inner ' + i)), 'late nine'); e.detail = 'x'.repeat(9000); throw e; }));", 'late nine'],
    ['a long error after much other output', "process.once('beforeExit', () => later(() => { for (let i = 0; i < 30; i++) console.error('noise ' + i); const e = new AggregateError(Array.from({ length: 9 }, (_, i) => new Error('inner ' + i)), 'late ten'); e.detail = 'x'.repeat(9000); throw e; }));", 'late ten'],
  ]) {
    writeFileSync(join(root, file), late + source);
    const run = spawnSync(process.execPath, ['--test', '--test-reporter=' + script('suite-reporter.mjs'), file],
      { cwd: root, env: { ...process.env, NODE_TEST_CONTEXT: undefined }, encoding: 'utf8' });
    assert.equal(run.status, 1, how);
    assert.ok(run.stdout.trim().split('\n').map(JSON.parse).some(row => row.status === 'fail'), `${how}: a failed row`);
    assert.match(run.stdout + run.stderr, new RegExp(wanted), `${how}: the reason is kept`);
  }
});

test('tests that a suite defines in another module count for the suite that ran', t => {
  const root = mkdtempSync(join(tmpdir(), 'crosswalk-module-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'lab.mjs'), fixture);
  writeFileSync(join(root, file), "import './lab.mjs';");
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=' + script('suite-reporter.mjs'), file],
    { cwd: root, env: { ...process.env, NODE_TEST_CONTEXT: undefined }, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(run.stdout.trim().split('\n').map(row => JSON.parse(row).file), [file, file, file]);
});

test('candidate requires all six approved runs, unchanged test names and no expected failures', t => {
  const root = mkdtempSync(join(tmpdir(), 'candidate-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const known = join(root, 'known.csv');
  writeFileSync(known, 'suites,order,file,test,finding,error\npr827,shared-ci,' + file + ',case,N6,overlap\n');
  const run = (...more) => spawnSync(process.execPath, [script('compare-suites.mjs'), '--in', root, '--known', known, ...more], {
    env: { ...process.env, CROSSWALK_CANDIDATE: 'yes' }, encoding: 'utf8',
  }).status;
  const result = (tree, arm, name, status) => {
    const dir = join(root, 'suites', tree, arm);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'expected-files.txt'), file + '\n');
    writeFileSync(join(dir, 'cases.jsonl'), [{ file, name: 'baseline', status: 'pass' },
      { file, name, status, error: 'overlap' }].map(row => JSON.stringify(row)).join('\n') + '\n');
    writeFileSync(join(dir, 'cases.exit'), status === 'fail' ? '1' : '0');
  };
  for (const tree of ['release', 'pr827']) for (const arm of [tree, 'shared-ci', 'pr827-first']) {
    if (tree !== 'pr827' || arm !== 'shared-ci') result(tree, arm, 'case', 'pass');
  }
  assert.equal(run(), 1);
  for (const status of ['fail', 'todo', 'skip', 'pass']) {
    result('pr827', 'shared-ci', 'case', status);
    assert.equal(run(), status === 'pass' ? 0 : 1);
  }
  // The other clean order is held to the same rules: it has to be there, and its tests have to have run.
  assert.equal(run('--control', 'merged'), 1);
  result('release', 'merged', 'case', 'pass');
  assert.equal(run('--control', 'merged'), 0);
  result('release', 'merged', 'lost on both', 'pass');
  assert.equal(run('--control', 'merged'), 1);
  assert.equal(run('--control', 'shared-ci'), 1);
  result('pr827', 'shared-ci', 'renamed', 'pass');
  assert.equal(run(), 1);
});

test('the workflow runs the control that it compares with, and candidate mode accepts every order it runs', () => {
  const flow = readFileSync(script('../../../.github/workflows/migration-crosswalk-suites.yml'), 'utf8');
  const control = /compare-suites\.mjs" --in out --control (\w+)/.exec(flow)?.[1];
  const modes = [...flow.matchAll(/'(\[\{"tree".*?\])'/g)].map(m => JSON.parse(m[1]));
  assert.equal(modes.length, 2);
  // The release order ends at 4406, so on a tree with later files its suites cannot pass.
  assert.equal(control, 'merged');
  for (const mode of modes) assert.equal(mode.filter(j => j.tree === 'release' && j.arm === control).length, 1);
  const accepted = /case "\$arm" in([\s\S]*?)esac/.exec(readFileSync(script('run-suites.sh'), 'utf8'))[1];
  for (const { arm } of modes[0]) assert.match(accepted, new RegExp(`(^|[\\s|])${arm}[|)]`));
});
