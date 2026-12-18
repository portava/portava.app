// The one place that reads suite results and judges them, for a single job
// (check-suites.mjs) and for the comparison of all jobs (compare-suites.mjs).
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** What a script ends with. A failure that known-suite-failures.csv explains is still a failure. */
export const EXIT = { passed: 0, unexplained: 1, onlyKnownFailures: 3 };
export const exitCode = ({ problems, known }) => (problems.length ? EXIT.unexplained : known.length ? EXIT.onlyKnownFailures : EXIT.passed);

/** Every test, keyed "file<TAB>name"; null when the job left no results. */
export function readResults(dir) {
  if (!existsSync(dir)) return null;
  const all = new Map();
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort()) for (const line of readFileSync(join(dir, f), 'utf8').split('\n')) {
    if (!line) continue;
    const t = JSON.parse(line);
    // A describe block counts only for what its tests do not already say: skipped, or a failed hook.
    if (t.kind === 'suite' && (t.status === 'pass' || t.failure === 'subtestsFailed')) continue;
    let key = `${t.file}\t${t.name}`; while (all.has(key)) key += ' (again)';
    all.set(key, t);
  }
  return all;
}
const cells = (line) => [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map((m) => (m[1] ?? m[2] ?? '').replace(/""/g, '"'));
/** suites,order,file,test,finding */
export const knownFailures = (path) => readFileSync(path, 'utf8').split('\n').slice(1).filter(Boolean).map(cells).map(([tree, order, file, test, finding]) => ({ tree, order, key: `${file}\t${test}`, finding }));
export const LIST = join(dirname(fileURLToPath(import.meta.url)), 'known-suite-failures.csv');

/** One job: what it reported, what nobody has explained, and which listed failures it still has. */
export function judge(dir, tree, order, list = LIST) {
  const results = readResults(dir);
  if (!results) return { results: new Map(), expected: [], problems: ['missing results'], known: [], tally: {} };
  const manifest = join(dir, 'expected-files.txt');
  const expected = existsSync(manifest) ? readFileSync(manifest, 'utf8').split('\n').filter(Boolean) : [];
  const problems = [], known = [], tally = {};
  if (!expected.length || new Set(expected).size !== expected.length) problems.push('the list of suite files is missing, empty or repeats a file');
  const ran = new Set([...results.values()].filter((t) => t.kind !== 'suite').map((t) => t.file));
  for (const f of expected) if (!ran.has(f)) problems.push(`no result from ${f}`);
  const listed = knownFailures(list).filter((k) => k.tree === tree && k.order === order);
  for (const [key, t] of results) {
    tally[t.status] = (tally[t.status] ?? 0) + 1;
    if (!expected.includes(t.file) || !t.name) problems.push(`a result nobody expected: ${key.replace('\t', ' > ')}`);
    if (t.status === 'pass') continue;
    const entry = t.status === 'fail' && listed.find((k) => k.key === key);
    if (entry) known.push(`${key.replace('\t', ' > ')} (${entry.finding})`);
    else problems.push(`${t.status}: ${key.replace('\t', ' > ')}${t.error ? ` :: ${t.error.replace(/\s+/g, ' ').slice(0, 300)}` : ''}`);
  }
  for (const k of listed) if (results.get(k.key)?.status !== 'fail') problems.push(`listed as a known failure but ${results.has(k.key) ? results.get(k.key).status : 'absent'}: ${k.key.replace('\t', ' > ')}`);
  if (!tally.pass) problems.push('no test passed');
  return { results, expected, problems, known, tally };
}
