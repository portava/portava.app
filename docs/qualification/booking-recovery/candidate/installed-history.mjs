// The local template ends at 4434. Reproduce installation order, including
// late arrivals with lower file numbers, before trying the two held proposals.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { approvedPlan, through4484, through4496 } from '../../migration-crosswalk-dec18/verify-release-plan.mjs';

const digest = text => createHash('sha256').update(text).digest('hex');
const migration = name => readFileSync(new URL('../../../../artifacts/api-server/src/migrations/' + name, import.meta.url), 'utf8');

export function installedHistory(current = approvedPlan, read = migration) {
  let seen = new Map();
  function batch(plan, count, pin) {
    assert.equal(digest(plan), pin, 'Review the ordered booking history when the release plan changes');
    const rows = plan.trimEnd().split('\n').slice(1);
    assert.equal(rows.length, count);
    const added = [];
    const retained = [];
    const next = new Map();
    for (const [index, row] of rows.entries()) {
      const [position, filename, hash] = row.split(',');
      assert.equal(Number(position), index + 1);
      assert.ok(!next.has(filename), filename);
      next.set(filename, hash);
      if (seen.has(filename)) {
        assert.equal(seen.get(filename), hash, filename);
        retained.push(filename);
        continue;
      }
      const sql = read(filename);
      assert.equal(digest(sql), hash, filename);
      if (filename >= '4435') added.push({ filename, sql });
    }
    assert.deepEqual(retained, [...seen.keys()], 'An earlier receipt was removed or reordered');
    seen = next;
    return added;
  }
  const earlier = batch(through4484, 136, '6adf9ff97d7f20167c124ee5fd1be66ebc0fbab4dff5c5a42ee3b8c991bba555');
  const december29 = batch(through4496, 151, '6a6ca3966ef599cffe68c7371832f623dd70b194c13fa4993593105ece0f244c');
  const december31 = batch(current, 160, '4734ba059a3999302042abaa3fc3d1db4cc5e30ebea7b4409ac3dffc9f8d6034');
  assert.deepEqual([earlier.length, december29.length, december31.length], [26, 15, 9]);
  return { earlier, december29, december31 };
}
