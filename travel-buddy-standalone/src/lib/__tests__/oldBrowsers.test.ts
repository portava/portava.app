/**
 * The page for browsers is one script. A Safari before 16.4 does not know `(?<=…)` and `(?<!…)` in a pattern and refuses the
 * whole script for it, so the page stays white. intentWords.ts and typedList.ts show how to do without.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const APP = join(dirname(fileURLToPath(import.meta.url)), '../../..');

test('no pattern of the app looks behind itself', () => {
  const found: string[] = [];
  for (const folder of ['src', 'app']) for (const file of readdirSync(join(APP, folder), { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(file) || /\.test\.|__tests__|testing/.test(file)) continue;
    readFileSync(join(APP, folder, file), 'utf8').split('\n').forEach((line, at) => { if (/\(\?<[!=]/.test(line)) found.push(`${folder}/${file}:${at + 1}`); });
  }
  assert.deepEqual(found, []);
});
