// Render ONLY the approved rollback rehearsal. This is not a migration runner.
// Run from the pinned checkout. SQL is captured locally, never sent by this module.
import { readFileSync as read, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import * as model from '../../../scripts/src/beta-db-core.ts';
import { resolveOrder } from '../../../artifacts/api-server/scripts/local-db/resolve-order.mjs';
const api = 'artifacts/api-server/';
const dir = api + 'src/migrations/';
const body = file => read(dir + file, 'utf8');
const overrides = JSON.parse(body('ORDER_OVERRIDES.json'));
const baseline = model.loadBaselineModel();
assert.deepEqual(model.baselineShapeProblems(baseline), []);
const statements = baseline.statements.filter(s => s.decision.action === 'execute').map(s => s.code);
const order = resolveOrder(readdirSync(dir).filter(f => f.endsWith('.sql')).sort(), overrides.overrides);
const files = order.filter(f => f >= '2093' && f < '4400');
assert.equal(files.at(-1), '4399_client_database_access.sql');
assert.ok(files.every(f => !f.startsWith('4383_')));
const sql = [
  model.buildCreateExtensionsSql(),
  model.buildRunFunctionSql().replace(/^BEGIN;/, '').replace(/COMMIT;$/, ''),
  ...model.planBatches(statements).map(b => model.buildBatchQuery(b).sql.replace('statement_timeout = 0', "statement_timeout = '80s'")),
  model.DROP_SCRATCH_SQL, 'SET LOCAL check_function_bodies=on; SET LOCAL row_security=on; SET LOCAL search_path=public,extensions;'
];
function add(name, text) {
  const { statements, unterminated } = model.splitTopLevelStatements(text);
  assert.ok(!unterminated, 'Unterminated SQL in ' + name);
  sql.push('-- ' + name);
  for (const { masked, code } of statements) {
    const s = masked.trim().replace(/\s+/g, ' ').toLowerCase();
    if (name.startsWith('2182_') && s === 'rollback') {
      sql.push('ROLLBACK TO SAVEPOINT anonymous_read;');
      continue;
    }
    if (name.startsWith('2182_') && s === 'set local role anon') sql.push('SAVEPOINT anonymous_read;');
    if (/^(begin( transaction)?|commit|end|start transaction)$/.test(s)) continue;
    assert.doesNotMatch(s, /^(abort|commit|prepare transaction|start|begin|rollback|end|alter (role|database|system)|create (database|role)|copy|call|set session|set role|vacuum|refresh|select net\.)\b/, name);
    sql.push(code + ';');
  }
}
add('reference rows',read(api+'scripts/local-db/baseline-reference-data.sql','utf8').replace(/^\\ir .*\/([a-z\d_]+\.sql)$/gm,(_,f)=>body(f)));
add('stamps',[body('0081_stamp_system_v2.sql').match(/^INSERT INTO stamp_definitions$\s*[^]*?^ON CONFLICT \(slug\) DO NOTHING;/m)[0],body('0082_stamp_definitions_v2.sql'),body('0145_event_first_stamp_definitions.sql'),body('0179_stamp_criteria_engine.sql').match(/^UPDATE stamp_definitions SET criteria[^]*/m)[0],body('0189_globe_trotter_stamp_definitions.sql')].join('\n'));
sql.push("INSERT INTO storage.buckets(id,name,public) VALUES ('post-media','post-media',false);");
for (const file of files) add(file, body(file));
process.stdout.write(sql.join('\n') + '\n');
