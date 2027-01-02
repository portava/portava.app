// 4466 and 4505 have no approval. They may be tested, and they may not be in any chain that a runner applies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { approvedPlan } from './verify-release-plan.mjs';

const held = new URL('held/', import.meta.url), root = new URL('../../../', import.meta.url);
const sha = url => createHash('sha256').update(readFileSync(url)).digest('hex');
const rehearsed = readFileSync(new URL('jan01-local-4505.csv', held), 'utf8').trimEnd().split('\n').slice(1).map(line => line.split(','));
const files = ['4466_discovery_osm_catalog.sql', '4505_safe_return_cancel_deadline.sql'];

test('the held files and their rollbacks have the bytes that were rehearsed', () => {
  const reverse = new Map(readFileSync(new URL('jan01-rollback-4505.sha256', held), 'utf8').trimEnd().split('\n').map(line => line.split('  ').reverse()));
  for (const file of files) {
    const row = rehearsed.find(r => r[1] === file);
    assert.equal(sha(new URL(file, held)), row[2], file);
    assert.equal(sha(new URL(row[5], held)), reverse.get(row[5]), row[5]);
  }
  assert.deepEqual(readdirSync(held).filter(f => f.endsWith('.sql') && /^\d{4}_/.test(f)).sort(), files);
});

test('no chain holds a file that is not on the approved list', () => {
  const approved = new Set(approvedPlan.trimEnd().split('\n').slice(1).map(line => line.split(',')[1]));
  const chain = readdirSync(new URL('artifacts/api-server/src/migrations/', root)).filter(f => /^\d{4}_.*\.sql$/.test(f));
  assert.deepEqual(chain.filter(f => f >= '4407' && !approved.has(f)), []);
  for (const file of files) {
    assert.ok(!approved.has(file), file + ' has an approval now: see held/README.md');
    assert.ok(!existsSync(new URL('db/rollback/' + rehearsed.find(r => r[1] === file)[5], root)), 'the rollback lies beside its file');
  }
});
