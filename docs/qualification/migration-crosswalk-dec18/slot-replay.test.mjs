import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { postconditionBlocks } from '../../../artifacts/api-server/src/scripts/lib/migrationSqlBlocks.ts';

test('4468 checks the reference table during installation and the surviving rules after commit', () => {
  const sql = readFileSync(new URL('../../../artifacts/api-server/src/migrations/4468_rab_exact_slots_only.sql', import.meta.url), 'utf8');
  assert.match(sql, /DO \$pre\$[\s\S]*?'rab_4468_known'::regclass[\s\S]*?PRECONDITION FAILED \(4468\)[\s\S]*?\$pre\$;/);
  const after = postconditionBlocks(sql).map(b => b.text).join('\n');
  assert.doesNotMatch(after, /rab_4468_known/);
  assert.match(after, /POSTCONDITION FAILED \(4468\)/);
  for (const name of ['rab_active_booking_no_overlap', 'rab_mixed_booking_no_overlap', 'rab_exact_booking_no_overlap',
    'rab_local_booking_no_overlap', 'rb_accepted_slot_overlap']) assert.ok(after.includes(name), name);
});
