// propose-plan.mjs --out <crosswalk-out>      print a release plan for today's files, as a PROPOSAL
//
// The approved plan is dec21-plan.csv. This never writes it and never replaces it. The first column of every
// row says that nobody has approved the row, so a copied line says it too.
// Order: what the planner found pending on the finished shared-ci replay in <crosswalk-out>.
// Shape: the planner's own answer for the file as it is now. Digest: the file as it is now.
// Rollback columns: the recorded rehearsals in evidence/rollback.csv (PostgreSQL 16) and evidence/pg17/ (17).
// missing_claims comes only from a read of the live target. This has none, so it says "not read".
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyMigration } from '../../../scripts/src/apply-migrations.ts';

export const STATUS = 'proposal of 2026-12-27; approved by nobody';
export const HEADER = 'status,position,migration,sha256,shape,missing_claims,rollback_file,replay_rollback_result,receipt_retained,catalog_pg16,catalog_pg17,drops';
const migrations = new URL('../../../artifacts/api-server/src/migrations/', import.meta.url);
export const recordedRollback = (name) => new Map(readFileSync(new URL('evidence/' + name, import.meta.url), 'utf8').trimEnd().split('\n').slice(1).map((line) => {
  const fields = line.split(',');
  if (fields.length !== 7 || line.includes('"')) throw new Error(`${name}: a field holds a comma: ${line}`);
  const [, file, script, outcome, left, kept, drops] = fields;
  return [file, { script, outcome, left, kept, drops }];
}));

export function proposePlan(pending, pg16 = recordedRollback('rollback.csv'), pg17 = recordedRollback('pg17/rollback.csv')) {
  for (const steps of [pg16, pg17]) if (steps.size !== pending.length) throw new Error(`${steps.size} recorded rollback results for ${pending.length} pending files`);
  return [HEADER, ...pending.map((file, i) => {
    const sql = readFileSync(new URL(file, migrations));
    const cls = classifyMigration(sql.toString('utf8'), file);
    if (cls.kind === 'refuse') throw new Error(`the planner refuses ${file}: ${cls.reason}`);
    const [a, b] = [pg16.get(file), pg17.get(file)];
    if (!a || !b) throw new Error(`no recorded rollback result for ${file}`);
    for (const k of ['script', 'outcome', 'kept', 'drops']) if (a[k] !== b[k]) throw new Error(`${file}: the two versions differ in ${k}`);
    return [STATUS, i + 1, file, createHash('sha256').update(sql).digest('hex'), cls.kind + (cls.postconditions.trim() ? ' +postconditions' : ''),
      'not read', a.script, a.outcome, a.kept, a.left, b.left, a.drops].join(',');
  })].join('\n') + '\n';
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const run = JSON.parse(readFileSync(join(resolve(process.argv[process.argv.indexOf('--out') + 1]), 'shared-ci/result.json'), 'utf8'));
  const stage = run.stages.at(-1);
  if (!run.completed || run.arm !== 'shared-ci' || stage.stage !== '3-release' || stage.applied !== stage.pending.length) throw new Error('the shared-ci replay did not finish');
  process.stdout.write(proposePlan(stage.pending));
}
