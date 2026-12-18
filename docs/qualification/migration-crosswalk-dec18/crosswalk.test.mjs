import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MIGRATIONS_DIR, parseOrderOverrides, readOrderOverrides } from '../../../scripts/src/apply-migrations.ts';
import { localDatabase } from './local-database.mjs';
import { judge, knownFailures, LIST } from './suite-results.mjs';
import { overrides, overridesWithG } from './trees.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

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
    if (/spawnSync\('psql'/.test(text)) assert.match(text, /localDatabase\(\)/, f);
  }
  for (const f of readdirSync(HERE).filter((f) => f.endsWith('.sh') && /psql|pg_basebackup|\.mjs/.test(readFileSync(join(HERE, f), 'utf8')))) {
    assert.match(readFileSync(join(HERE, f), 'utf8'), /\$\{!PG@\}/, f);
  }
});

test('proposal G works before and after the tree adopts it, and a file may not be left out twice', () => {
  const proposal = JSON.parse(readFileSync(join(HERE, 'proposals/g-leave-out-4383.json'), 'utf8'));
  const own = JSON.parse(readFileSync(join(MIGRATIONS_DIR, 'ORDER_OVERRIDES.json'), 'utf8'));
  const g = parseOrderOverrides(proposal)[0];
  const list = (o) => (Array.isArray(o) ? o : o.overrides);
  const without = list(own).filter((o) => o.skip !== g.skip);
  const wrap = (entries) => (Array.isArray(own) ? entries : { ...own, overrides: entries });
  const before = parseOrderOverrides(wrap(without)), after = parseOrderOverrides(wrap([...without, ...list(proposal)]));
  assert.equal(after.length, before.length + 1);
  // What trees.mjs gives the replay is the same either way.
  assert.deepEqual(overrides, before);
  assert.deepEqual(overridesWithG, after);
  assert.throws(() => parseOrderOverrides(wrap([...without, ...list(proposal), ...list(proposal)])), /one entry per file/);
  assert.ok(readOrderOverrides(MIGRATIONS_DIR).filter((o) => o.skip === g.skip).length <= 1);
});

test('a job with a listed failure is not a pass, and a partial job is never explained away', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'crosswalk-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [entry] = knownFailures(LIST);
  const [file, name] = entry.key.split('\t');
  writeFileSync(join(dir, 'expected-files.txt'), `${file}\nnever-ran.db.test.ts\n`);
  writeFileSync(join(dir, 'shard-0.jsonl'), JSON.stringify({ file, name, kind: 'test', status: 'fail', error: 'x' }) + '\n');
  const verdict = judge(dir, entry.tree, entry.order);
  assert.equal(verdict.known.length, 1);
  assert.ok(verdict.problems.some((p) => p.includes('never-ran.db.test.ts')));
  assert.ok(verdict.problems.includes('no test passed'));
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

test('every finding named by the list of known failures exists', () => {
  const ids = new Set(readFileSync(join(HERE, 'findings.csv'), 'utf8').split('\n').slice(1).map((l) => l.split(',')[0]));
  for (const k of knownFailures(LIST)) for (const id of k.finding.match(/\b[A-Z]\d+\b/g) ?? []) assert.ok(ids.has(id) || /^D\d$/.test(id), `${id} for ${k.key}`);
});
