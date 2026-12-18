// Reads what suite-reporter.mjs wrote, and the list of failures already explained.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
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
