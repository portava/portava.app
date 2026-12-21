// On the disposable mixed replay only. Every change rolls back, including
// when an assertion fails and psql disconnects with the transaction open.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { localDatabase } from './local-database.mjs';
import { readTrees } from './trees.mjs';
import { planPostconditionAmendments } from '../../../artifacts/api-server/src/scripts/lib/migrationSqlBlocks.ts';
import { POSTCONDITION_AMENDMENTS } from '../../../artifacts/api-server/src/scripts/lib/postconditionAmendments.ts';

const { url, database } = localDatabase();
assert.equal(database, 'crosswalk');
const trees = readTrees(join(process.argv[2], 'artifacts/api-server/src/migrations'));
const run = sql => spawnSync('psql', ['-XqAt', '-v', 'ON_ERROR_STOP=1', url, '-f', '-'],
  { input: 'BEGIN;\n' + sql + '\nROLLBACK;\n', encoding: 'utf8' });
const records = run("SELECT filename FROM public.schema_migration_ledger WHERE filename < '4044' OR (notes LIKE 'disposable crosswalk replay %' AND checksum <> 'backfill');");
assert.equal(records.status, 0, records.stderr);
const applied = new Set(records.stdout.trim().split('\n'));
const files = trees.merged.filter(name => /^(2973|3363|3365|3376|3468|3503|3922)_/.test(name));
const plan = (ledger, sqlOf = trees.read) => planPostconditionAmendments({
  files, applied: ledger, amendments: POSTCONDITION_AMENDMENTS, sqlOf,
});
const current = plan(applied);
assert.deepEqual(current.refused, []);
assert.equal(current.reasserted.length, 8);
const original = plan(new Set());
assert.equal(original.reasserted.length, 0);
for (const successor of ['4047', '4054', '4057', '4059', '4072', '4079', '4394', '4399']) {
  const file = trees.merged.find(f => f.startsWith(successor + '_'));
  assert.ok(file && applied.has(file));
  const changed = plan(applied, f => trees.read(f) + (f === file ? '\n-- changed' : ''));
  const dependent = ['4059', '4079'].includes(successor) ? 2 : 1;
  assert.equal(changed.reasserted.length, 8 - dependent, file);
  const missing = plan(new Set([...applied].filter(f => f !== file)));
  // The booking and payout sequences have independent owners. Removing
  // either receipt still leaves the other sequence protected.
  const without = ['4072', '4079', '4394'].includes(successor) ? 8 : successor === '4399' ? 6 : 8 - dependent;
  assert.equal(missing.reasserted.length, without, file);
  if (successor === '4394') assert.ok(missing.blocks.every(b => !b.text.includes('rab_payout_switch_id_seq')));
  if (successor === '4072') assert.ok(missing.blocks.every(b => !b.text.includes('discovery_booking_referral_taps_id_seq')));
  if (successor === '4079') assert.ok(missing.blocks.every(b => !b.text.includes('rent_buddy_commission_proofs_seq_seq')));
}
const descriptions = trees.own827.find(f => f.startsWith('4047_'));
const mediaPlan = (sqlOf = trees.read) => planPostconditionAmendments({
  files: [descriptions], applied, amendments: POSTCONDITION_AMENDMENTS, sqlOf,
});
assert.equal(mediaPlan().reasserted.length, 1);
assert.equal(mediaPlan(f => trees.read(f) + (f === descriptions ? '\n-- drift' : '')).reasserted.length, 0);
const media = mediaPlan().blocks.find(b => b.text.includes('unexpected media access'));
assert.ok(media);
const replacements = current.blocks.filter(b => b.file.endsWith(' (re-assertion)') || !trees.read(b.file).includes(b.text));
assert.equal(replacements.length, 8);
replacements.push(media);
const checks = replacements.map(b => b.text).join('\n');
const verify = () => { const r = run(checks); assert.equal(r.status, 0, r.stderr); };
verify();
// Exercise each assertion in isolation so a different guard cannot mask
// a regression. For example, 2973 also checks access to the 4054 purge.
for (const [prefix, change, message] of [
  ['3363', "GRANT SELECT(caption) ON public.post_media TO anon;", 'withheld column'],
  ['3363', "GRANT SELECT(alt_text) ON public.post_media TO authenticated;", 'withheld column'],
  ['4047', "GRANT SELECT(alt_text) ON public.post_media TO authenticated;", 'unexpected media access'],
  ['4047', "REVOKE UPDATE ON public.post_media FROM service_role;", 'unexpected media access'],
  ['3365', "GRANT UPDATE(caption) ON public.post_media TO authenticated;", 'server-owned post_media'],
  ['3365', "GRANT INSERT(width) ON public.post_media TO authenticated;", 'server-owned post_media'],
  ['3365', "GRANT UPDATE(storage_path) ON public.post_media TO authenticated;", 'server-owned post_media'],
  ['3376', "REVOKE SELECT ON public.recommendations_visible FROM service_role;", 'read recommendations_visible'],
  ['2973', "GRANT EXECUTE ON FUNCTION public.post_verified_booking_commission(uuid) TO service_role;", 'private helper'],
  ['2973', "GRANT EXECUTE ON FUNCTION public.reconcile_verified_booking_commission(uuid) TO service_role;", 'private helper'],
  ['2973', "GRANT EXECUTE ON FUNCTION public.purge_discovery_requests_by_creation_time(integer) TO service_role;", 'private helper'],
  ['3468', "INSERT INTO public.feature_flags(flag,enabled) VALUES ('tag_permission_consent_copy_enabled',false);", 'retired consent copy'],
  ['3468', "DELETE FROM public.feature_flags WHERE flag='tag_permission_approval_required_enabled';", 'expected approval flag'],
  ['3468', "UPDATE public.feature_flags SET enabled=true WHERE flag='tag_permission_approval_required_enabled';", 'tagging flag is ON'],
  ['3922', "INSERT INTO public.feature_flags(flag,enabled) VALUES ('ranking_debug_samples_purge_enabled',false);", 'purge_enabled was reinstated'],
  ['3922', "UPDATE public.feature_flags SET enabled=true WHERE flag='ranking_debug_incident_capture_enabled';", 'incident-scoped capture'],
  ['3922', "REVOKE EXECUTE ON FUNCTION public.purge_ranking_incident_samples() FROM service_role;", 'service-only purge'],
  ['3503', "GRANT SELECT ON SEQUENCE public.discovery_booking_referral_taps_id_seq TO service_role;", 'private booking sequence'],
  ['3503', "GRANT USAGE ON SEQUENCE public.rent_buddy_commission_proofs_seq_seq TO service_role;", 'private booking sequence'],
  ['3503', "GRANT USAGE ON SEQUENCE public.rab_payout_switch_id_seq TO service_role;", 'private booking sequence'],
  ['3503', "GRANT UPDATE ON SEQUENCE public.discovery_booking_referral_taps_id_seq TO authenticated;", 'sequence(s) in public'],
]) {
  const check = replacements.find(b => b.file.startsWith(prefix + '_')).text;
  const failure = run(change + '\n' + check);
  assert.equal(failure.status, 3, change);
  assert.ok(failure.stderr.includes(message), failure.stderr);
  assert.equal(run(check).status, 0, prefix);
}
verify();
console.log('Mixed history: 21 drift controls rejected and all restored assertions passed.');

// 4390 changes two of 4350's three delivery functions and introduces one.
// Test the final bodies and the execute boundary independently of other checks.
const delivery = planPostconditionAmendments({
  files: ['4350_roam_inbox_receipts.sql'], applied, amendments: POSTCONDITION_AMENDMENTS, sqlOf: trees.read,
});
assert.deepEqual(delivery.refused, []);
assert.equal(delivery.reasserted.length, 1);
const guard = delivery.blocks[0].text;
const signatures = [
  'public.roam_inbox_delivery(text,uuid,uuid)',
  'public.roam_unscoped_delivery_step(text,uuid,uuid,text)',
  'public.roam_delivery_step(text,uuid,uuid,text)',
  'public.roam_issue_last_call(uuid)',
];
assert.equal(run(guard).status, 0);
for (const signature of signatures) {
  const service = signature.includes('unscoped') ? 'GRANT EXECUTE ON FUNCTION ' + signature + ' TO service_role;'
    : 'REVOKE EXECUTE ON FUNCTION ' + signature + ' FROM service_role;';
  for (const change of [
    'ALTER FUNCTION ' + signature + ' SET statement_timeout TO 2000;',
    'GRANT EXECUTE ON FUNCTION ' + signature + ' TO authenticated;',
    service,
  ]) {
    const failure = run(change + '\n' + guard);
    assert.equal(failure.status, 3, change);
    assert.ok(failure.stderr.includes('Unexpected Roam delivery definition or grant for ' + signature), failure.stderr);
    assert.equal(run(guard).status, 0, signature);
  }
}
console.log('Roam: 12 definition and grant changes rejected and all restored assertions passed.');
