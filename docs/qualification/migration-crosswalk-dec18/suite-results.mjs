// The one place that reads suite results and judges them, for a single job
// (check-suites.mjs) and for the comparison of all jobs (compare-suites.mjs).
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** What a script ends with. A failure that known-suite-failures.csv explains is still a failure. */
export const EXIT = { passed: 0, unexplained: 1, onlyKnownFailures: 3 };
export const exitCode = ({ problems, known }) => (problems.length ? EXIT.unexplained : known.length ? EXIT.onlyKnownFailures : EXIT.passed);

// A runner that is killed leaves half a line. Say so, and go on judging the rest.
const parsed = (file, line) => { try { return JSON.parse(line); } catch { return { file, name: 'unreadable result line', status: 'unreadable', error: line.slice(0, 200) }; } };
/** Every test, keyed "file<TAB>name"; null when the job left no results. */
export function readResults(dir) {
  if (!existsSync(dir)) return null;
  const all = new Map();
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort()) for (const line of readFileSync(join(dir, f), 'utf8').split('\n')) {
    if (!line) continue;
    const t = parsed(f, line);
    // A describe block counts only for what its tests do not already say: skipped, or a failed hook.
    if (t.kind === 'suite' && (t.status === 'pass' || t.failure === 'subtestsFailed')) continue;
    // A name can span lines. The list holds one entry per line, so compare names on one line.
    let key = `${t.file}\t${oneLine(t.name)}`; while (all.has(key)) key += ' (again)';
    all.set(key, t);
  }
  return all;
}
const cells = (line) => [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map((m) => (m[1] ?? m[2] ?? '').replace(/""/g, '"'));
/** suites,order,file,test,finding,error. The error is a piece of the recorded message, so most other causes in the same test are not taken for this one. Two causes that raise the same text cannot be told apart: the two discoveryRequestEventClock tests ask the same of several roles, so the behaviour check on what clients may use covers the other roles. */
export const knownFailures = (path) => readFileSync(path, 'utf8').split('\n').slice(1).filter(Boolean).map(cells).map(([tree, order, file, test, finding, error]) => ({ tree, order, key: `${file}\t${test}`, finding, error }));
/** What a listed test has to report: "todo" in the finding column names a test its authors have not finished. */
const statusOf = (entry) => (entry.finding === 'todo' ? 'todo' : 'fail');
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
export const LIST = join(dirname(fileURLToPath(import.meta.url)), 'known-suite-failures.csv');

/** One job: what it reported, what nobody has explained, and which listed failures it still has. */
export function judge(dir, tree, order, list = LIST) {
  const results = readResults(dir);
  if (!results) return { results: new Map(), expected: [], problems: ['missing results'], known: [], unfinished: [], tally: {} };
  const manifest = join(dir, 'expected-files.txt');
  const expected = existsSync(manifest) ? readFileSync(manifest, 'utf8').split('\n').filter(Boolean) : [];
  const problems = [], known = [], unfinished = [], tally = {};
  if (!expected.length || new Set(expected).size !== expected.length) problems.push('the list of suite files is missing, empty or repeats a file');
  const ran = new Set([...results.values()].filter((t) => t.kind !== 'suite').map((t) => t.file));
  for (const f of expected) if (!ran.has(f)) problems.push(`no result from ${f}`);
  // Candidate runs permit no expected failures or TODOs.
  const listed = list === null ? [] : knownFailures(list).filter((k) => k.tree === tree && k.order === order);
  for (const [key, t] of results) {
    tally[t.status] = (tally[t.status] ?? 0) + 1;
    if (!expected.includes(t.file) || !t.name) problems.push(`a result nobody expected: ${key.replace('\t', ' > ')}`);
    if (t.status === 'pass') continue;
    const entry = listed.find((k) => k.key === key && statusOf(k) === t.status), error = oneLine(t.error);
    // A test its authors marked todo is no pass and no error, as long as it is listed by name with their reason.
    if (t.status === 'todo' && entry?.error && oneLine(t.reason).includes(entry.error)) {
      unfinished.push(`${key.replace('\t', ' > ')} (${oneLine(t.reason)}) :: ${t.failure ? `its checks fail: ${error.slice(0, 300)}` : 'its checks pass'}`);
      continue;
    }
    if (entry && !entry.error) problems.push(`listed without the error to expect: ${key.replace('\t', ' > ')}`);
    else if (entry && error.includes(entry.error)) known.push(`${key.replace('\t', ' > ')} (${entry.finding}) :: ${error.slice(0, 300)}`);
    else problems.push(`${entry ? `fails for another reason than the one listed, "${entry.error}"` : t.status}: ${key.replace('\t', ' > ')}${error ? ` :: ${error.slice(0, 300)}` : ''}`);
  }
  for (const k of listed) if (results.get(k.key)?.status !== statusOf(k)) problems.push(`listed as ${statusOf(k) === 'todo' ? 'todo' : 'a known failure'} but ${results.has(k.key) ? results.get(k.key).status : 'absent'}: ${k.key.replace('\t', ' > ')}`);
  if (!tally.pass) problems.push('no test passed');
  // A test runner ends 0 or 1. Anything else, or no record at all, means it was cut short,
  // and then a listed failure must not make the rest look complete.
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.jsonl'))) {
    const path = join(dir, f.replace('.jsonl', '.exit'));
    const exit = existsSync(path) ? readFileSync(path, 'utf8').trim() : 'never written';
    const failed = readFileSync(join(dir, f), 'utf8').split('\n').some((l) => l && parsed(f, l).status === 'fail');
    if (!['0', '1'].includes(exit)) problems.push(`the runner for ${f} was cut short: exit ${exit}`);
    else if (exit === '1' && !failed) problems.push(`the runner for ${f} ended with exit 1 and named no failed test`);
    else if (exit === '0' && failed) problems.push(`the runner for ${f} ended with exit 0 although a test failed`);
  }
  return { results, expected, problems, known, unfinished, tally };
}
