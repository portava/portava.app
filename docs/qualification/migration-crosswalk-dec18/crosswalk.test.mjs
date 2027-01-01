import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checksumOf, listMigrationFiles, MIGRATIONS_DIR, planApply, serviceGrantConflicts } from '../../../scripts/src/apply-migrations.ts';
import { localDatabase } from './local-database.mjs';
import { readRollback, rollbackOf, WRITTEN_ORDERS } from './rollback-files.mjs';
import { judge, knownFailures, LIST } from './suite-results.mjs';
import { leftOut, overrides, overridesWith4383, REPAIR, WITHDRAWALS } from './trees.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');

test('local rehearsal accepts only an absolute passfile path and removes all connection overrides', () => {
  const url = 'postgresql://postgres@127.0.0.1:54331/crosswalk';
  for (const path of ['/tmp/example/.pgpass', './relative', '']) {
    const env = { LOCAL_DB_URL: url, PGPASSFILE: path, PGPASSWORD: 'example', PGSERVICEFILE: '/tmp/example/service', PGHOSTADDR: '203.0.113.9' };
    assert.equal(localDatabase(env).url, url);
    assert.deepEqual(env, path.startsWith('/') ? { LOCAL_DB_URL: url, PGPASSFILE: path } : { LOCAL_DB_URL: url });
  }
});

test('only a plain local address is accepted, and nothing in the environment can redirect it', () => {
  const good = 'postgresql://postgres@127.0.0.1:54331/crosswalk';
  const env = { LOCAL_DB_URL: good, PGHOSTADDR: '203.0.113.9', PGSERVICE: 'shared', PGOPTIONS: '-c x=y', PATH: '/bin' };
  assert.equal(localDatabase(env).url, good);
  assert.deepEqual(Object.keys(env).sort(), ['LOCAL_DB_URL', 'PATH']);
  for (const url of [undefined, '', 'host=db.example.com dbname=x', 'postgresql://postgres@db.example.com:5432/x',
    'postgresql://127.0.0.1:pw@db.example.com/x', 'postgresql://postgres@127.0.0.1:5432@db.example.com/x',
    'postgresql://postgres@127.0.0.1:5432,db.example.com:5432/x', `${good}?host=db.example.com`, `${good}?hostaddr=203.0.113.9`,
    `${good}?service=shared`, `${good}#x`, `${good}\npostgresql://postgres@db.example.com/x`, 'postgresql://postgres@localhost:5432/x',
    'postgresql://postgres:secret@127.0.0.1:5432/x', 'postgresql://postgres@127.0.0.1/x']) {
    assert.throws(() => localDatabase({ LOCAL_DB_URL: url }), /disposable local databases only/, String(url));
  }
});

test('every script that opens the replay database goes through that check', () => {
  for (const f of readdirSync(HERE).filter((f) => /\.mjs$/.test(f) && !/\.test\.mjs$/.test(f) && f !== 'local-database.mjs')) {
    const text = readFileSync(join(HERE, f), 'utf8');
    assert.ok(!/env\.LOCAL_DB_URL/.test(text), `${f} reads LOCAL_DB_URL itself`);
    if (/spawn(Sync)?\('psql'/.test(text)) assert.match(text, /localDatabase\(\)/, f);
  }
  for (const f of readdirSync(HERE).filter((f) => f.endsWith('.sh') && /psql|pg_basebackup|\.mjs/.test(readFileSync(join(HERE, f), 'utf8')))) {
    assert.match(readFileSync(join(HERE, f), 'utf8'), /\$\{!PG@\}/, f);
  }
});

test('every order leaves 4383 out, and the planner would refuse it beside the four limits if it came back', () => {
  assert.equal(overrides.length, overridesWith4383.length + 1);
  assert.ok(leftOut.includes(REPAIR));
  const tree = listMigrationFiles().map((filename) => ({ filename, sql: '' }));
  const ledger = WITHDRAWALS.map((filename) => ({ filename, checksum: 'backfill', applied_by: 'backfill' }));
  const plan = planApply(tree, ledger, [], overrides), control = planApply(tree, ledger, [], overridesWith4383);
  assert.deepEqual(control.pending.filter((f) => !plan.pending.includes(f)), [REPAIR]);
  assert.deepEqual(serviceGrantConflicts(plan.pending, ledger), []);
  assert.deepEqual(serviceGrantConflicts(control.pending, ledger), WITHDRAWALS);
});

test('a job with a listed failure is not a pass, and a partial job is never explained away', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'crosswalk-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [entry] = knownFailures(LIST);
  const [file, name] = entry.key.split('\t');
  writeFileSync(join(dir, 'expected-files.txt'), `${file}\nnever-ran.db.test.ts\n`);
  writeFileSync(join(dir, 'shard-0.jsonl'), JSON.stringify({ file, name, kind: 'test', status: 'fail', error: entry.error }) + '\n');
  const verdict = judge(dir, entry.tree, entry.order);
  assert.equal(verdict.known.length, 1);
  assert.ok(verdict.problems.some((p) => p.includes('never-ran.db.test.ts')));
  assert.ok(verdict.problems.includes('no test passed'));
});

test('a test whose name spans lines is matched with its entry in the list', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'crosswalk-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'expected-files.txt'), 'a.db.test.ts\n');
  writeFileSync(join(dir, 'list.csv'), 'suites,order,file,test,finding,error\nrelease,shared-ci,a.db.test.ts,rejects one two,N16,3 !== 0\n');
  writeFileSync(join(dir, 'shard-0.jsonl'), [{ name: 'rejects one\n  two', status: 'fail', error: '3 !== 0' }, { name: 'ok', status: 'pass' }].map((r) => `${JSON.stringify({ file: 'a.db.test.ts', kind: 'test', ...r })}\n`).join(''));
  writeFileSync(join(dir, 'shard-0.exit'), '1\n');
  const { problems, known } = judge(dir, 'release', 'shared-ci', join(dir, 'list.csv'));
  assert.deepEqual([problems, known.length], [[], 1]);
});

test('a result line cut in half is reported, and the runner that was cut short with it', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'crosswalk-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'expected-files.txt'), 'a.db.test.ts\n');
  writeFileSync(join(dir, 'shard-0.jsonl'), `${JSON.stringify({ file: 'a.db.test.ts', name: 'one', kind: 'test', status: 'pass' })}\n{"file":"a.db.test.ts","na`);
  writeFileSync(join(dir, 'shard-0.exit'), '137\n');
  const { problems } = judge(dir, 'release', 'release');
  assert.ok(problems.some((p) => p.includes('unreadable result line')));
  assert.ok(problems.includes('the runner for shard-0.jsonl was cut short: exit 137'));
});

const unfinished = (text, dir) => [
  ...(text.match(/@@(?:\w+@@)?|\bTODO\b|\bTBD\b/g) ?? []).map((m) => `placeholder ${m}`),
  ...[...text.matchAll(/\]\((?!https?:|#)([^)#\s]+)[^)]*\)/g)].filter(([, link]) => !existsSync(join(dir, link))).map(([, link]) => `broken link ${link}`),
];

test('the report has no unfilled placeholder and every local link works', () => {
  for (const f of ['README.md', 'evidence/README.md', 'findings.csv']) assert.deepEqual(unfinished(readFileSync(join(HERE, f), 'utf8'), join(HERE, dirname(f))), [], f);
  // The same check on a report that is not finished.
  assert.deepEqual(unfinished('A backup of @@SIZE@@ and @@. [One](README.md) [two](no-such-file.csv) [web](https://example.com/x) TBD', HERE),
    ['placeholder @@SIZE@@', 'placeholder @@', 'placeholder TBD', 'broken link no-such-file.csv']);
});

// The replay job checks out only part of the repository, so a link that works here can be broken there.
test('the replay job checks out every file the report links to', () => {
  const [, list] = readFileSync(join(HERE, '../../../.github/workflows/migration-crosswalk.yml'), 'utf8').match(/sparse-checkout: \|\n((?: {12}\S.*\n)+)/);
  const out = list.trim().split(/\s+/);
  // The report needs one file of that folder. The cases that are kept there for other tests stay out of this job.
  assert.deepEqual(out.filter((p) => /^docs\/qualification\/roam/.test(p)), ['docs/qualification/roam/apply-4428-4432.md']);
  const missing = (text, dir) => [...text.matchAll(/\]\((?!https?:|#)([^)#\s]+)[^)]*\)/g)].map(([, link]) => relative(ROOT, join(dir, link))).filter((f) => !out.some((p) => f === p || f.startsWith(`${p}/`)));
  for (const f of ['README.md', 'evidence/README.md']) assert.deepEqual(missing(readFileSync(join(HERE, f), 'utf8'), join(HERE, dirname(f))), [], f);
  assert.deepEqual(missing('[a](README.md) [b](../../../artifacts/api-server/package.json)', HERE), ['artifacts/api-server/package.json']);
});

// A change to what the replay itself reads must start it, or the next unrelated push gets the blame.
// The server code that compare.mjs reads for indirect-tables.csv is left out on purpose.
test('the replay workflow starts for every file the replay reads outside this directory', () => {
  const workflow = readFileSync(join(HERE, '../../../.github/workflows/migration-crosswalk.yml'), 'utf8');
  const paths = [...workflow.split('permissions:')[0].matchAll(/^ {6}- '([^']+)'$/gm)].map(([, p]) => p);
  const covered = (f) => paths.some((p) => (p.endsWith('/**') ? f.startsWith(p.slice(0, -2)) : f === p));
  for (const f of ['scripts/src/apply-migrations.ts', 'artifacts/api-server/src/migrations/ORDER_OVERRIDES.json', 'artifacts/api-server/baseline/any.sql',
    'artifacts/api-server/scripts/local-db/up.sh', 'artifacts/api-server/scripts/local-db/shim.sql', 'artifacts/api-server/src/scripts/lib/migrationSqlBlocks.ts',
    'artifacts/api-server/src/scripts/lib/postconditionAmendments.ts', 'db/rollback/any.sql', 'docs/qualification/migration-crosswalk-dec18/replay.mjs',
    '.github/workflows/migration-crosswalk.yml']) assert.ok(covered(f), `${f} does not start the replay`);
  assert.ok(!covered('artifacts/api-server/src/services/any.ts'));
  // No script may import something this list does not name.
  for (const f of readdirSync(HERE).filter((f) => f.endsWith('.mjs'))) for (const [, from] of readFileSync(join(HERE, f), 'utf8').matchAll(/from '((?:\.\.\/){3}[^']+)'/g)) assert.ok(covered(from.replace('../../../', '')), `${f} imports ${from}`);
});

// Keep approval and qualification independent of replay scheduling.
test('each plan is checked in a job of its own, and every other test before the replay', () => {
  const jobs = readFileSync(join(HERE, '../../../.github/workflows/migration-crosswalk.yml'), 'utf8').split('\njobs:\n')[1];
  const job = Object.fromEntries(jobs.split(/^ {2}(?=\w+:$)/m).slice(1).map((text) => [text.slice(0, text.indexOf(':')), text]));
  assert.deepEqual(Object.keys(job), ['replay', 'plan', 'qualification', 'suites']);
  const own = ['verify-release-plan', 'propose-plan'], local = 'verify-qualification-plan';
  assert.ok(job.replay.includes(`          shopt -s extglob\n          node --test "$CROSSWALK"/!(${[...own, local].join('|')}).test.mjs\n`));
  assert.ok(job.plan.includes(`        run: node --test ${own.map((f) => `"$CROSSWALK/${f}.test.mjs"`).join(' ')}\n`));
  // Qualification cannot replace approval.
  assert.ok(job.qualification.includes(`        run: node --test "$CROSSWALK/${local}.test.mjs"\n`));
  assert.ok(job.qualification.includes('        run: python3 -B docs/qualification/reliability-dec28/preflight.py\n'));
  assert.doesNotMatch(job.plan, /qualification-plan|preflight/);
  for (const f of [...own, local]) assert.ok(readdirSync(HERE).includes(`${f}.test.mjs`), f);
  // Its failure stays visible, and nothing waits for it or switches it off.
  assert.doesNotMatch(jobs, /continue-on-error|needs:/);
  assert.doesNotMatch(job.plan + job.qualification, /^ {4}if:|^ {8}if:/m);
});

test('the rollback rehearsal holds the run to the local list and then to the approved plan', () => {
  const end = readFileSync(join(HERE, 'rehearse-rollback.mjs'), 'utf8').split('// Compare after writing the report')[1];
  assert.match(end, /\n {2}verifyQualificationPlan\(run, report\);\n {2}verifyReleasePlan\(run, report\);\n/);
  assert.match(readFileSync(join(HERE, 'verify-release-plan.mjs'), 'utf8'), /export function verifyReleasePlan\(run, rollback, plan = approvedPlan\) \{\n {2}assert\.equal\(createHash\('sha256'\)\.update\(plan\)\.digest\('hex'\), approvedPin, 'Approved file list SHA-256'\);\n {2}verifyPlan\(run, rollback, plan, 160\);\n\}/);
});

// run-again-and-return.mjs rehearses these lists. A guide that changes its order has to change the rehearsal too.
test('the rehearsed orders are the ones their guides write down', () => {
  const [drain, trips] = WRITTEN_ORDERS.map((o) => readFileSync(join(ROOT, o.guide), 'utf8'));
  assert.match(drain, /undo 4411 and then 4403 .*If 4440 is installed, undo it next \(4474, 4473, 4471 and 4441 before it, the last once its notices are drained\).*\n(?:.*\n)*4\. When the preflight reports ready.*\n\s+run `db\/rollback\/2026-12-18-4395-/);
  assert.deepEqual(WRITTEN_ORDERS[0].steps, ['4411', '4403', '4474', '4473', '4471', '4441', '4440', '4395']);
  const [rollout, wayBack] = trips.split('\n## The steps\n')[1].split('The way back:');
  const back = wayBack.split('Each file is one transaction.')[0];
  const steps = [...back.matchAll(/^\d\. (?:The rollback files? of ([\d, and]+)\.|`(2026-[\w-]+\.sql)`)/gm)].flatMap(([, files, script]) => script ?? files.match(/\d{4}/g));
  assert.deepEqual(WRITTEN_ORDERS[1].steps, steps);
  // Going forward again is step 3 of the same page: a script, then every file that came off, then the script that needs them.
  const again = [.../^3\. [^]*?(?=^4\. )/m.exec(rollout)[0].matchAll(/`(2026-[\w-]+\.sql)`|\b(4\d{3})\b/g)].map(([, script, file]) => script ?? file);
  assert.deepEqual([...WRITTEN_ORDERS[1].forward, ...steps.filter((s) => /^\d{4}$/.test(s)).sort(), ...WRITTEN_ORDERS[1].afterwards], again);
  for (const s of WRITTEN_ORDERS.flatMap((o) => [...o.steps, ...o.forward, ...o.afterwards])) assert.ok(readRollback(/^\d{4}$/.test(s) ? rollbackOf(s) : s).includes('BEGIN;'), s);
});

test('the recorded rehearsal ran every step of the written orders', () => {
  const lines = readFileSync(join(HERE, 'evidence/written-orders.csv'), 'utf8').trimEnd().split('\n').slice(1);
  for (const o of WRITTEN_ORDERS) {
    const own = lines.filter((l) => l.startsWith(`${o.name},`)), before = [...o.steps, ...o.forward];
    const steps = [...before, 'the planner', ...o.afterwards].map((s) => (/^\d{4}$/.test(s) ? rollbackOf(s) : s));
    const [planner] = own.splice(before.length, 1), at = (script) => `${o.name},${o.guide},${steps.indexOf(script) + 1},${script}`;
    assert.deepEqual(own, steps.filter((s) => s !== 'the planner').map((script) => `${at(script)},ran`));
    assert.ok(planner.startsWith(`${at('the planner')},`), planner);
    assert.match(planner, /,the planner,"\d+ files applied again, same end[^"]*"$/);
  }
});

// Whoever has to undo a release reads this section. A file that it does not name is a file without a way back.
test('the report says for every file from 4395 on what stops its rollback, and in which order the files from 4467 on come off', () => {
  const section = readFileSync(join(HERE, 'README.md'), 'utf8').split('### What stops a rollback on a database in use\n')[1].split('\n### ')[0];
  const files = listMigrationFiles().filter((f) => f >= '4395').map((f) => f.slice(0, 4));
  const numbers = (text) => new Set([...text.matchAll(/\b(4\d{3}) to (4\d{3})\b/g)].flatMap(([, a, b]) => files.filter((f) => f >= a && f <= b)).concat(text.match(/\b4\d{3}\b/g) ?? []));
  // The order names every file and says nothing about a refusal. A reason stands in the table or in the sentence below it.
  const reasons = [...section.matchAll(/^\| (4[^|]*)\|/gm)].map(([, first]) => first).concat(section.match(/^4.* have no refusal of this kind\.$/m) ?? []).join('\n');
  assert.deepEqual(files.filter((f) => !numbers(reasons).has(f)), [], 'no reason is given for these');
  // The first day covers every script up to 4462. From 4467 on the sentence says which were read on which day.
  const read = numbers(section.match(/Read from each script on .*?\.(?= )/)?.[0] ?? '');
  assert.deepEqual(files.filter((f) => f >= '4467' && !read.has(f)), [], 'nobody says that these were read');
  assert.match(section, /4505, 4501, 4500, 4499, 4498, 4497, 4496, 4495, 4494, 4493, 4492, 4491, 4490, 4488, 4487, 4486, 4485, 4484, 4483, 4482, 4481, 4480, 4479, 4478, 4477, 4476, 4475, 4474, 4473, 4472, 4471, 4470, 4469, 4468, 4467, 4466, 4465, 4464, 4463 and then 4462/);
  // The two orders that the scripts themselves enforce: each older script asks for the newer one to be gone.
  for (const [older, newer] of [['4440', '4471'], ['4440', '4441'], ['4372', '4467'], ['4469', '4479'], ['4469', '4475']]) {
    assert.ok(readRollback(rollbackOf(older)).includes(`Roll back ${newer} before ${older}`), `${older} asks for ${newer}`);
    assert.ok(section.includes(`${newer} before ${older}`), `${newer} before ${older}`);
  }
});

test('every finding named by the list of known failures exists, and every entry says which error to expect', () => {
  const ids = new Set(readFileSync(join(HERE, 'findings.csv'), 'utf8').split('\n').slice(1).map((l) => l.split(',')[0]));
  for (const k of knownFailures(LIST)) for (const id of k.finding.match(/\b[A-Z]\d+\b/g) ?? []) assert.ok(ids.has(id) || /^D\d$/.test(id), `${id} for ${k.key}`);
  for (const k of knownFailures(LIST)) assert.ok(k.error?.length >= 10, `no error for ${k.key}`);
});

test('the target check pins every migration of this tree since the histories diverged', () => {
  const receipts = readFileSync(join(HERE, 'verify-target.sql'), 'utf8').split('), expected_trigger(')[0];
  const entries = [...receipts.matchAll(/,'([^']+\.sql)','([0-9a-f]{64})'\)/g)];
  assert.deepEqual(entries.map(([, file]) => file).sort(), listMigrationFiles().filter((f) => f >= '4044').sort());
  for (const [, file, sha256] of entries) assert.equal(sha256, checksumOf(readFileSync(join(MIGRATIONS_DIR, file), 'utf8')), file);
});

test('the read-only target check builds the catalog once for all expected objects', () => {
  const sql = readFileSync(join(HERE, 'verify-target.sql'), 'utf8');
  assert.match(sql, /facts\(kind, key, def\) AS MATERIALIZED \(/);
});
