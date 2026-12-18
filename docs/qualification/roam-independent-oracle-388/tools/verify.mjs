// Hash manifest for the frozen package.
//
//   node tools/verify.mjs            verify every file against SHA256SUMS and
//                                    confirm expected/ regenerates byte for byte
//   node tools/verify.mjs --write    (author only, before the freeze) write SHA256SUMS

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = new Set(['node_modules', 'SHA256SUMS', '.DS_Store']);

function list(dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    if (SKIP.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...list(p));
    else out.push(relative(root, p).split('\\').join('/'));
  }
  return out;
}
const sha = (rel) => createHash('sha256').update(readFileSync(join(root, rel))).digest('hex');
const lines = list(root).sort().map((rel) => `${sha(rel)}  ${rel}`);

if (process.argv.includes('--write')) {
  writeFileSync(join(root, 'SHA256SUMS'), lines.join('\n') + '\n');
  console.log(`wrote SHA256SUMS for ${lines.length} files`);
  process.exit(0);
}

const frozen = readFileSync(join(root, 'SHA256SUMS'), 'utf8').trim().split('\n');
const want = new Map(frozen.map((l) => [l.slice(66), l.slice(0, 64)]));
const have = new Map(lines.map((l) => [l.slice(66), l.slice(0, 64)]));
let bad = 0;
for (const [rel, h] of want) {
  if (!have.has(rel)) { console.error(`MISSING ${rel}`); bad++; } else if (have.get(rel) !== h) { console.error(`CHANGED ${rel}`); bad++; }
}
for (const rel of have.keys()) if (!want.has(rel)) { console.error(`NOT IN FREEZE ${rel}`); bad++; }
console.log(bad ? `hash check: ${bad} problem(s)` : `hash check: ${want.size} files match SHA256SUMS`);
console.log(`manifest sha256: ${createHash('sha256').update(readFileSync(join(root, 'SHA256SUMS'))).digest('hex')}`);
try {
  console.log(execFileSync(process.execPath, [join(root, 'tools/generate.mjs'), '--check'], { encoding: 'utf8' }).trim());
} catch (e) {
  console.error(String(e.stdout ?? e));
  bad++;
}
process.exit(bad ? 1 : 0);
