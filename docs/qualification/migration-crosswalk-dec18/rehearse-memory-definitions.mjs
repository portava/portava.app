// Only invoked inside the disposable shared-ci replay, after PR 827 and before the release batch.
// Exact whole-definition checks include headers, search paths and privilege mode.
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const locks = [
  ['public.erase_memory_for_user(uuid)',
    '2e5c11a74eebcc8159c18385b2eed4e97a12ab6e38f0273d8720d9249af9ba1a',
    '2bc20344d9f445e8127796b74e94879a8581ac7a441802613d11217e41bd6c48'],
  ['public.memory_kernel_execute(jsonb)',
    'bb9e36830c9bb6dac47ba6275a648b4aa670dceeecbca4027962f2fb206db4e9',
    '680225f066f5f2aaa8af4f5b3649684945f89b6e7c4818ae8cdbd4bcae561356'],
  ['public.memory_item_source_ready()',
    '4d5801e5e7dcc31173b1ba287909aff3b4214542bc7f5264cf4d29fc9f1d7c45',
    '86ab0141759b04a85a409823d9a5f2d5f559104039537fc27b3ea954860340ed'],
  ['public.postcard_canonical_lifecycle_ready()',
    '6cf804d2eb5636059c56529cdc5135d0c416cb7d464a023f7e198132b2bf29b0',
    '52d51b0e125095eda81b2248313b41ae578fb248f7e9eee8237366ee8379c24c'],
];
const spaces = new Set([58, 64, 75, 111, 136, 145, 154, 156, 205, 268, 280, 293, 323, 349, 369, 398, 411, 427, 450, 457, 481, 487, 494, 506, 511, 535, 548, 584, 586, 590, 624, 627, 637, 642, 646]);
const digest = text => createHash('sha256').update(text).digest('hex');

function observed(def, index) {
  if (index === 0) {
    const lines = def.split('\n');
    const kept = lines.filter(line => !line.trimStart().startsWith('--'));
    assert.equal(lines.length - kept.length, 14);
    return kept.join('\n');
  }
  if (index === 1) {
    const start = def.indexOf('AS $function$') + 'AS $function$'.length;
    assert.ok(start > 'AS $function$'.length);
    return def.slice(0, start) + def.slice(start).split('\n').map((line, i) => {
      if (!spaces.has(i + 1)) return line;
      assert.equal(line, '');
      return ' ';
    }).join('\n');
  }
  // The readiness functions pin the full definitions of their respective dependencies.
  return index === 2
    ? def.replace('384a8491a151c6259fd6352794d3decf', '82958c7354772ab5e64d4a442c625ebf')
    : def.replace('840319a1e8bb751c68a07ac1e23c8f82', 'bf58f67a5991b0bbfe3e361bc3ebc1b4');
}

const names = locks.map(([name]) => "'" + name + "'::regprocedure").join(', ');
const receipt = `SELECT jsonb_agg(jsonb_build_array(p.oid, p.proowner, p.proacl,
  encode(sha256(convert_to(pg_get_functiondef(p.oid), 'UTF8')), 'hex')) ORDER BY p.oid)
  FROM pg_proc p WHERE p.oid IN (${names});`;
const ready = 'SELECT public.memory_item_source_ready() IS TRUE AND public.postcard_canonical_lifecycle_ready() IS TRUE;';

export function rehearseMemoryDefinitions(psql) {
  const originals = locks.map(([name, hash]) => {
    const def = JSON.parse(psql(`SELECT to_json(pg_get_functiondef('${name}'::regprocedure));`));
    assert.equal(digest(def), hash, 'unexpected replay definition for ' + name);
    return def;
  });
  const copies = originals.map(observed);
  copies.forEach((def, i) => assert.equal(digest(def), locks[i][2], locks[i][0]));
  const before = psql(receipt).trim();
  assert.equal(JSON.parse(before).length, 4);
  const rows = psql([
    'BEGIN;', "SET LOCAL crosswalk.file = 'dec21-disposable-only';", "SET LOCAL lock_timeout = '2s';", ready,
    ...copies.map(def => def + ';'), receipt, ready,
    ...originals.map(def => def + ';'), receipt, ready, 'ROLLBACK;',
  ].join('\n')).trim().split('\n');
  const observedReceipt = JSON.parse(rows[1]);
  assert.deepEqual(observedReceipt.map(r => r[3]).sort(), locks.map(r => r[2]).sort());
  assert.deepEqual(observedReceipt.map(r => r.slice(0, 3)), JSON.parse(before).map(r => r.slice(0, 3)));
  assert.deepEqual(rows, ['t', rows[1], 't', before, 't']);
  assert.equal(psql(receipt).trim(), before);
  console.log('Verified four Dec 21 CI definitions, readiness, exact restoration, owners, ACLs and rollback');
}
