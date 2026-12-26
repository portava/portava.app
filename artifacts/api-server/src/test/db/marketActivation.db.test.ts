/** The lock of the five countries (market_activation.sql). Every proof in here is synthetic and lives in a copy that is dropped. */
import { after, before, describe, it as test } from 'node:test';
import assert from 'node:assert/strict';
import { requirementLines, FEATURE_FLAG, FEATURES, type Feature } from '../../lib/markets/requirements.js';
import { marketFeatureState } from '../../services/markets/activation.js';
import { marketWorld, proposalFile } from '../helpers/marketWorld.js';
import { HAVE_DB } from './localDb.js';
import { refused } from './tableRulingsWorld.js';

const it = (name: string, run: () => Promise<void>) => test(name, { timeout: 60_000 }, run);
describe('PROPOSED: nothing is switched on without proofs for all five countries and a command', { skip: !HAVE_DB }, () => {
  const w = marketWorld(['market_activation']), { owner, one, all, catalog, send } = w;
  before(() => w.open([])); after(() => w.close());
  const SWITCHES = FEATURES.filter(feature => FEATURE_FLAG[feature] !== null);
  const on = async (feature: Feature) => (await one('SELECT enabled FROM public.feature_flags WHERE flag=$1', [FEATURE_FLAG[feature]]))!.enabled as boolean;

  it('has the same list as the server, and every switch is off', async () => {
    assert.deepEqual((await all("SELECT requirement_id||'|'||feature||'|'||market||'|'||confirmed_by AS line FROM public.market_requirements ORDER BY 1")).map(row => row.line).sort(), requirementLines());
    for (const feature of SWITCHES) assert.equal(await on(feature), false, feature);
    assert.deepEqual(await one('SELECT (SELECT count(*)::int FROM public.market_evidence) AS proofs, (SELECT count(*)::int FROM public.market_activation_commands) AS commands'), { proofs: 0, commands: 0 });
  });
  it('refuses to turn any of the six switches on, for the owner of the database as well, and in every way a row can change', async () => {
    for (const feature of SWITCHES) {
      await refused(() => w.flag(feature, true), new RegExp(`market_feature_not_ready: ${feature}`));
      await refused(() => owner.query('INSERT INTO public.feature_flags(flag,enabled) VALUES($1,true) ON CONFLICT(flag) DO UPDATE SET enabled=true', [FEATURE_FLAG[feature]]), /market_feature_not_ready/);
      await refused(() => send('UPDATE public.feature_flags SET enabled=true WHERE flag=$1 RETURNING flag', [FEATURE_FLAG[feature]]), /market_feature_not_ready/);
      await owner.query('DELETE FROM public.feature_flags WHERE flag=$1', [FEATURE_FLAG[feature]]); await refused(() => owner.query('INSERT INTO public.feature_flags(flag,enabled) VALUES($1,true)', [FEATURE_FLAG[feature]]), /market_feature_not_ready/); await owner.query('INSERT INTO public.feature_flags(flag,enabled) VALUES($1,false)', [FEATURE_FLAG[feature]]);
      assert.equal(await on(feature), false, feature);
    }
    await owner.query("INSERT INTO public.feature_flags(flag,enabled) VALUES('synthetic_other',true)"); // every other switch works as before
    await refused(() => owner.query("UPDATE public.feature_flags SET flag='ban_return_enabled_x', enabled=true WHERE flag='ban_return_enabled'").then(() => owner.query("UPDATE public.feature_flags SET flag='ban_return_enabled' WHERE flag='ban_return_enabled_x'")), /market_feature_not_ready/);
    await owner.query("UPDATE public.feature_flags SET enabled=false, flag='ban_return_enabled' WHERE flag='ban_return_enabled_x'");
  });
  it('lets the server read the list, and write neither a proof nor a command', async () => {
    assert.equal(await send("SELECT public.market_feature_ready('payments')"), false);
    for (const sql of ["INSERT INTO public.market_evidence(requirement_id,market,decision,document_title,document_sha256,issued_by,valid_from,valid_until) VALUES('service_tax','TH','confirmed','made up',repeat('a',64),'nobody',current_date,current_date+1)",
      "INSERT INTO public.market_activation_commands(feature,command,words) VALUES('payments','activate','made up by a program')", "DELETE FROM public.market_requirements", "UPDATE public.market_requirements SET market='US'"]) await refused(() => send(sql), /permission denied/);
    for (const role of ['anon', 'authenticated']) for (const sql of ['SELECT count(*) FROM public.market_evidence', "SELECT public.market_feature_ready('payments')", "SELECT count(*) FROM public.market_feature_missing('payments')"]) await refused(() => send(sql, [], role), /permission denied/);
  });
  it('one country with one line open is enough to stay off, and so are a proof without a command and a command without a proof', async () => {
    await w.command('payments'); await refused(() => w.flag('payments', true), /market_feature_not_ready/);
    await w.confirm('payments', { id: 'th_guides_nationals_only', market: 'TH' });
    assert.deepEqual(await all("SELECT * FROM public.market_feature_missing('payments')"), [{ requirement_id: 'th_guides_nationals_only', market: 'TH', confirmed_by: 'legal', why: 'none' }]);
    await refused(() => w.flag('payments', true), /market_feature_not_ready/);
    await w.confirm('payments'); await w.flag('payments', true); assert.equal(await on('payments'), true);
    await w.confirm('retention'); await refused(() => w.flag('retention', true), /market_feature_not_ready/); // confirmed, and nobody has said so
    assert.equal(await marketFeatureState(w.it.bridge.client, 'payments'), 'on');
  });
  it('stops at once when a proof is withdrawn or runs out, or the owner says stop, although the switch still stands', async () => {
    const state = () => marketFeatureState(w.it.bridge.client, 'payments');
    const line = (decision: string, from: string, until: string) => owner.query(`INSERT INTO public.market_evidence(requirement_id,market,decision,document_title,document_sha256,issued_by,valid_from,valid_until) VALUES('service_tax','JP','${decision}','SYNTHETIC test document',repeat('0',64),'SYNTHETIC',${from},${until})`);
    for (const [decision, from, until, why] of [['withdrawn', 'current_date', 'current_date+9', 'withdrawn'], ['confirmed', 'current_date-20', 'current_date-3', 'expired'], ['confirmed', 'current_date+3', 'current_date+9', 'not_yet']] as const) {
      await line(decision, from, until); assert.equal((await one("SELECT why FROM public.market_feature_missing('payments')"))!.why, why); assert.equal(await state(), 'not_ready', why);
      await line('confirmed', 'current_date-1', 'current_date+9'); assert.equal(await state(), 'on', why);
    }
    await w.command('payments', 'stop'); assert.equal(await state(), 'not_ready'); await w.flag('payments', false); assert.equal(await state(), 'off');
    await refused(() => w.flag('payments', true), /market_feature_not_ready/);
  });
  it('says no when the database does not answer, or does not know the question', async () => {
    const answer = (reply: unknown) => ({ rpc: async () => reply, from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { enabled: true }, error: null }) }) }) }) });
    for (const reply of [{ data: null, error: { code: '42883' } }, { data: 'true', error: null }, { data: 1, error: null }, { data: null, error: null }]) assert.notEqual(await marketFeatureState(answer(reply), 'account_deletion'), 'on', JSON.stringify(reply));
    assert.equal(await send("SELECT public.market_feature_ready('something_else')"), false);
  });
  it('keeps what was written, and takes no proof without an end, for years, or without a document', async () => {
    for (const sql of ['UPDATE public.market_evidence SET valid_until=valid_until+1', 'DELETE FROM public.market_evidence', 'TRUNCATE public.market_evidence', "UPDATE public.market_activation_commands SET command='activate'", 'DELETE FROM public.market_activation_commands', 'TRUNCATE public.market_activation_commands']) await refused(() => owner.query(sql), /market_proof_only_grows/);
    const bad = (change: Record<string, string>) => { const row: Record<string, string> = { document_title: "'SYNTHETIC test document'", document_sha256: "repeat('0',64)", issued_by: "'SYNTHETIC'", valid_from: 'current_date', valid_until: 'current_date+10', ...change }; return owner.query(`INSERT INTO public.market_evidence(requirement_id,market,decision,${Object.keys(row).join(',')}) VALUES('service_tax','JP','confirmed',${Object.values(row).join(',')})`); };
    for (const change of ([{ valid_until: 'current_date+732' }, { valid_until: 'current_date' }, { valid_until: 'NULL' }, { document_sha256: "'none'" }, { document_title: "''" }, { issued_by: "' '" }] as Record<string, string>[])) await refused(() => bad(change), /violates|null value/);
  });
  it('applies twice without a change, and leaves nothing when it is taken back', async () => {
    const was = await catalog(); await owner.query(proposalFile('market_activation')); assert.deepEqual(await catalog(), was);
    await w.command('retention'); await w.flag('retention', true); await refused(() => owner.query(proposalFile('market_activation.rollback')), /turn the switches off first/); await owner.query('ROLLBACK');
    await w.flag('retention', false); await owner.query(proposalFile('market_activation.rollback')); assert.deepEqual(await catalog(), w.it.pristine);
  });
});
