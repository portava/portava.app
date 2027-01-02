import { installMediaDeliveryFixture } from "../helpers/mediaDeliveryFixture.js"; import '../helpers/withoutRulings.js';
/** Account recovery and permanent deletion contend on one existing receipt. */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { Client, type QueryResult } from 'pg';
import express from 'express';
import { createServer, type Server } from 'node:http';
import adminRouter from '../../routes/admin.js';
import profileRouter from '../../routes/profile.js';
import mediaFileRouter from '../../routes/mediaFile.js';
import {recordMediaAssetDetailed} from '../../lib/mediaAssets.js';
import {eraseAccountMedia} from '../../services/accountDeletion/accountMediaDeletion.js';
import {_clearMediaAccessCache} from '../../lib/mediaAccess.js';
import { _setTestClient } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { executeAccountDeletion, reconcileAccountDeletion } from '../../services/accountDeletion/AccountDeletionService.js';
import { openPressedLayoverDb, PRESSED_SKIP_REASON } from './pressedLayoverDb.js'; import { OBJECT_MISSING, storedKey } from '../helpers/storageAddress.js';

import { enableSyntheticDeletion } from "../helpers/permanentDeletionRollout.js";
describe('account recovery authority', { skip: PRESSED_SKIP_REASON }, () => {
  enableSyntheticDeletion();
  let db: Awaited<ReturnType<typeof openPressedLayoverDb>>, admin: string, adminToken: string, server: Server, base: string;
  const sessions: Client[] = [];
  before(async () => {
    db = await openPressedLayoverDb(); const staff = await db.seedUser('recovery-admin'); admin = staff.id; adminToken = staff.token;
    await db.exec(`UPDATE profiles SET role='admin' WHERE id='${admin}'`); _setTestClient(db.client, true);
    const app = express(); app.use((req, _res, next) => { req.log = logger; next(); }); app.use(express.json()); app.use(adminRouter); app.use(profileRouter); app.use(mediaFileRouter); app.use('/api', mediaFileRouter); // the second as the server mounts it: what stays open during a deletion is named by its full address
    server = createServer(app); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  after(async () => { if (server) await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve())); _setTestClient(null, false); await Promise.all(sessions.map(s => s.end())); await db?.close(); });
  async function http(method: string, path: string, token: string, payload?: unknown) {
    const r = await fetch(base + path, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(payload ? { body: JSON.stringify(payload) } : {}) });
    const body = z.object({ scheduledAt: z.string().nullable().optional(), recoveryGeneration: z.string().uuid().optional(), recovered: z.boolean().optional(), accountStatus: z.string().optional(), requests: z.array(z.object({ user_id: z.string().nullable(), recovery_verified: z.boolean(), deletion_request_id: z.string().uuid(), can_reconcile: z.boolean() }).passthrough()).optional() }).passthrough().parse(await r.json());
    return { status: r.status, body };
  }
  const rpc = async (name: string, args: Record<string, unknown>) => { const r = await db.client.rpc(name, args); assert.equal(r.error, null, JSON.stringify(r)); return r.data as any; };
  /** They asked an hour ago: a deletion does not start in the first minute (accountClosing.ts). Recovery puts back a setting that carries the same time. */
  async function askedAnHourAgo(user: string) {
    const asked = await rpc('request_recoverable_account_deletion', { p_user: user }); assert.equal(asked.ok, true, JSON.stringify(asked));
    await db.exec(`UPDATE user_deletion_requests SET requested_at=requested_at-interval '1 hour' WHERE user_id='${user}'; UPDATE profile_privacy_settings SET updated_at=updated_at-interval '1 hour' WHERE user_id='${user}'`);
    return rpc('request_recoverable_account_deletion', { p_user: user }); // the same request, as it is now
  }
  async function source() {
    const user = (await db.seedUser('recoverable-owner')).id, request = await askedAnHourAgo(user);
    return { user, generation: String(request.generation), request };
  }
  const restore = (s: { user: string; generation: string }, actor = s.user) => rpc('recover_deleted_account', { p_actor: actor, p_user: s.user, p_generation: s.generation, p_reason: 'Synthetic recovery proof' });
  const claim = (s: { user: string; generation: string }, actor: string | null = admin) => rpc('claim_account_permanent_deletion', { p_actor: actor, p_user: s.user, p_generation: s.generation, p_token: randomUUID(), p_reason: 'Synthetic permanent deletion proof', p_protocol: 1 });
  const state = (user: string) => db.query(`SELECT status,requested_at,recovery_generation,execution_started_at,execution_token FROM user_deletion_requests WHERE user_id='${user}'`);

  it('keeps a reviewed account recoverable during a pause even on a ready database', async () => {
    const s = await source();
    const prior = await state(s.user);
    assert.equal(await rpc('account_deletion_terminal_ready', { p_protocol: 4 }), true);
    assert.equal(await rpc('account_deletion_rules_ready', {}), true);
    assert.equal(await rpc('account_deletion_checks_ready', {}), true);
    delete process.env.ACCOUNT_DELETION_ENABLED;
    try {
      const response = await http('POST', `/admin/deletion-requests/${s.user}/execute`, adminToken,
        { generation: s.generation, reason: 'Synthetic rollout pause' });
      assert.equal(response.status, 409);
      assert.match(String(response.body.message), /Permanent account deletion is paused/);
      assert.deepEqual(await state(s.user), prior);
      assert.equal((await restore(s)).ok, true);
    } finally { process.env.ACCOUNT_DELETION_ENABLED = 'true'; }
  });

  it('starts no deletion while a trigger of 4411 is off, and goes on once it is back', async () => {
    const s = await source(), prior = await state(s.user), execute = () => http('POST', `/admin/deletion-requests/${s.user}/execute`, adminToken, { generation: s.generation, reason: 'Synthetic trigger check' });
    for (const name of ['refuse_claim_while_operator_needed', 'refuse_identity_deletion_while_operator_needed']) {
      await db.exec(`ALTER TABLE user_deletion_requests DISABLE TRIGGER ${name}`);
      try {
        assert.equal(await rpc('account_trail_payment_needs_operator', { p_user: s.user }), null, name); const response = await execute();
        assert.equal(response.status, 409, name); assert.match(String(response.body.message), /Records that could block this deletion could not be read\..*This attempt erased nothing/);
        assert.deepEqual(await state(s.user), prior, name);
      } finally { await db.exec(`ALTER TABLE user_deletion_requests ENABLE TRIGGER ${name}`); }
    }
    assert.equal(await rpc('account_trail_payment_needs_operator', { p_user: s.user }), false); assert.equal((await claim(s)).ok, true);
  });

  async function withMediaDelivery(run:(signed:string[])=>Promise<void>){
    const from=db.client.storage.from,getBucket=db.client.storage.getBucket,signed:string[]=[];_clearMediaAccessCache();db.client.storage.getBucket=(async(id:string)=>({data:{id,public:false},error:null})) as any;
    const previousUrl=process.env.SUPABASE_URL;process.env.SUPABASE_URL='https://synthetic-recovery-storage.example.test';
    const restoreDelivery=installMediaDeliveryFixture(read=>signed.push(`${read.bucket}/${read.path}`));
    db.client.storage.from=((bucket:string)=>({...from.call(db.client.storage,bucket),
      createSignedUrl:async()=>{throw new Error('Provider signing must be retired');},
      info:async()=>({data:null,error:OBJECT_MISSING}),
      remove:async()=>({data:[],error:null}),
    })) as typeof from;
    try{await run(signed);}finally{restoreDelivery();if(previousUrl===undefined)delete process.env.SUPABASE_URL;else process.env.SUPABASE_URL=previousUrl;db.client.storage.from=from;db.client.storage.getBucket=getBucket;_clearMediaAccessCache();}
  }
  const mediaStatus=async(token:string,bucket:string,path:string)=>(await fetch(`${base}/media/file/${bucket}/${path}?viewer=${db.tokens[token]}`,{headers:{authorization:`Bearer ${token}`},redirect:'manual'})).status;
  it('account deletion stops new byte delivery before and after canonical media erasure, including a warm avatar cache',async()=>{
    const owner=await db.seedUser('media-erasure-viewer'),path=`${owner.id}/previous.jpg`,avatar=`avatars/${owner.id}/avatar.jpg`;
    await db.setFlag('media_canonical_enabled',true);await db.setFlag('media_canonical_schema_fallback_enabled',false);
    const asset=await recordMediaAssetDetailed(db.client,{ownerUserId:owner.id,storageBucket:'post-media',storagePath:path,publicUrl:`post-media/${path}`,mediaType:'image',mimeType:'image/jpeg',sizeBytes:100,sourceType:'user'});assert.ok(asset.assetId);
    await withMediaDelivery(async signed=>{
      assert.equal(await mediaStatus(owner.token,'post-media',path),200);assert.equal(await mediaStatus(owner.token,'profile-media',avatar),200);
      const request=await rpc('request_recoverable_account_deletion',{p_user:owner.id});
      const afterRequest=await mediaStatus(owner.token,'post-media',path),avatarAfterRequest=await mediaStatus(owner.token,'profile-media',avatar);
      const c=await claim({user:owner.id,generation:request.generation});assert.equal(c.ok,true);
      const erased=await eraseAccountMedia(db.client,owner.id);assert.equal(erased,1);
      assert.deepEqual(await db.query(`SELECT id FROM media_assets WHERE id='${asset.assetId}'`),[]);
      assert.deepEqual(await db.query(`SELECT id FROM media_asset_lifecycle_events WHERE media_asset_id='${asset.assetId}'`),[]);
      const issued=signed.length,afterErasure=await mediaStatus(owner.token,'post-media',path);
      const batch=await fetch(`${base}/api/media/sign`,{method:'POST',headers:{authorization:`Bearer ${owner.token}`,'content-type':'application/json'},body:JSON.stringify({urls:[`post-media/${path}`,`profile-media/${avatar}`]})});
      const result=await batch.json() as {signed:Record<string,string|null>};
      assert.deepEqual([afterRequest,avatarAfterRequest,afterErasure],[403,403,403]);
      assert.equal(batch.status,200);assert.deepEqual(result.signed,{[`post-media/${path}`]:null,[`profile-media/${avatar}`]:null});assert.equal(signed.length,issued);
      assert.equal((await restore({user:owner.id,generation:request.generation},admin)).error,'permanent_deletion_started');
    });
  });
  it('legacy active profiles with started permanent deletion cannot read media',async()=>{
    const owner=await db.seedUser('legacy-media-erasure'),path=`${owner.id}/previous.jpg`;
    await db.exec(`INSERT INTO user_deletion_requests(user_id,status,execution_started_at) VALUES('${owner.id}','failed',clock_timestamp())`);
    await withMediaDelivery(async signed=>{assert.equal(await mediaStatus(owner.token,'post-media',path),403);assert.equal(signed.length,0);});
  });
  it('explicit owner recovery restores media eligibility without bypassing the recovery command',async()=>{
    const owner=await db.seedUser('media-owner-recovery'),path=`${owner.id}/preview.jpg`;
    await withMediaDelivery(async()=>{
      assert.equal(await mediaStatus(owner.token,'post-media',path),200);
      const request=await rpc('request_recoverable_account_deletion',{p_user:owner.id});
      assert.equal(await mediaStatus(owner.token,'post-media',path),403);
      assert.equal((await http('GET','/me/account-status',owner.token)).status,200);
      assert.equal((await restore({user:owner.id,generation:request.generation})).ok,true);
      assert.equal(await mediaStatus(owner.token,'post-media',path),200);
    });
  });

  it('missing account snapshot schema denies fresh byte delivery even with warm avatar authority',async()=>{
    const owner=await db.seedUser('missing-media-account-snapshot'),path=`avatars/${owner.id}/avatar.jpg`;
    await withMediaDelivery(async signed=>{
      assert.equal(await mediaStatus(owner.token,'profile-media',path),200);
      await db.exec('ALTER FUNCTION account_recovery_status(uuid) RENAME TO test_unavailable_account_recovery_status');
      try {const issued=signed.length;assert.equal(await mediaStatus(owner.token,'profile-media',path),403);assert.equal(signed.length,issued);}
      finally {await db.exec('ALTER FUNCTION test_unavailable_account_recovery_status(uuid) RENAME TO account_recovery_status');}
      assert.equal(await mediaStatus(owner.token,'profile-media',path),200);
    });
  });
  it('media account snapshot refuses missing profiles and current restrictions, including legacy deactivation rows',async()=>{
    const owner=await db.seedUser('media-account-snapshot');
    assert.equal(await rpc('account_recovery_status',{p_user:randomUUID()}),null);
    const read=()=>rpc('account_recovery_status',{p_user:owner.id});
    assert.equal((await read()).mediaAccessAllowed,true);
    for(const restriction of ['banned','suspended','deactivated']){
      await db.exec(`INSERT INTO user_account_states(user_id,state,reason) VALUES('${owner.id}','${restriction}','Synthetic media account restriction')`);
      assert.equal((await read()).mediaAccessAllowed,false);
      await db.exec(`UPDATE user_account_states SET expires_at=clock_timestamp()-interval '1 second' WHERE user_id='${owner.id}' AND state='${restriction}'`);
      assert.equal((await read()).mediaAccessAllowed,true);
    }
  });
  it('deletion hides the profile without a purge deadline; retries preserve the recovery clock and generation', async () => {
    const s = await source(), before = await state(s.user);
    assert.equal(s.request.scheduledAt, null);
    assert.deepEqual(await db.query(`SELECT account_status FROM profiles WHERE id='${s.user}'`), [{ account_status: 'deactivated' }]);
    assert.deepEqual(await rpc('request_recoverable_account_deletion', { p_user: s.user }), s.request);
    assert.deepEqual(await state(s.user), before);
    const dates = await db.query<{ days: number }>(`SELECT extract(epoch FROM ('${s.request.selfRecoverableUntil}'::timestamptz-requested_at))/86400 AS days FROM user_deletion_requests WHERE user_id='${s.user}'`);
    assert.equal(Number(dates[0].days), 90);
  });
  it('owner recovery is atomic and idempotent; a new deletion generation rejects stale recovery', async () => {
    const s = await source(); assert.equal((await restore(s)).ok, true);
    assert.equal((await restore(s)).alreadyRecovered, true);
    assert.deepEqual(await db.query(`SELECT account_status FROM profiles WHERE id='${s.user}'`), [{ account_status: 'active' }]);
    assert.equal((await db.query(`SELECT id FROM moderation_actions WHERE target_user_id='${s.user}' AND action_type='deleted_profile_recovered'`)).length, 1);
    const next = await rpc('request_recoverable_account_deletion', { p_user: s.user }); assert.notEqual(next.generation, s.generation);
    assert.equal((await restore(s)).error, 'deletion_changed');
  });
  it('owner recovery expires at 90 days; admin recovery remains available indefinitely', async () => {
    const s = await source(); await db.exec(`UPDATE user_deletion_requests SET requested_at=clock_timestamp()-interval '90 days' WHERE user_id='${s.user}'`);
    assert.equal((await restore(s)).error, 'self_recovery_expired');
    await db.exec(`UPDATE user_deletion_requests SET requested_at=clock_timestamp()-interval '10 years' WHERE user_id='${s.user}'`);
    assert.equal((await restore(s, admin)).ok, true);
  });
  it('an admin restores the profile without lifting a ban or widening privacy', async () => {
    const user = (await db.seedUser('private-recovery')).id;
    await db.exec(`INSERT INTO profile_privacy_settings(user_id,allow_profile_discovery) VALUES('${user}',false) ON CONFLICT(user_id) DO UPDATE SET allow_profile_discovery=false;
      INSERT INTO user_account_states(user_id,state,reason) VALUES('${user}','banned','independent sanction')`);
    const r = await rpc('request_recoverable_account_deletion', { p_user: user }); const s = { user, generation: r.generation };
    assert.equal((await restore(s)).error, 'recovery_forbidden'); assert.equal((await restore(s, admin)).ok, true);
    assert.deepEqual(await db.query(`SELECT state,expires_at FROM user_account_states WHERE user_id='${user}'`), [{ state: 'banned', expires_at: null }]);
    assert.deepEqual(await db.query(`SELECT allow_profile_discovery FROM profile_privacy_settings WHERE user_id='${user}'`), [{ allow_profile_discovery: false }]);
  });
  it('audit failure rolls restoration and permanent authorization back with their profile/request state', async () => {
    const s = await source(), initial = await state(s.user);
    await db.exec(`CREATE FUNCTION public.test_recovery_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic recovery audit failure'; END $$;
      CREATE TRIGGER test_recovery_audit_failure BEFORE INSERT ON moderation_actions FOR EACH ROW EXECUTE FUNCTION public.test_recovery_audit_failure()`);
    try {
      for (const sql of [`SELECT public.recover_deleted_account('${admin}','${s.user}','${s.generation}','test')`, `SELECT public.claim_account_permanent_deletion('${admin}','${s.user}','${s.generation}','${randomUUID()}','test',1)`]) await assert.rejects(db.exec(sql), /synthetic recovery audit failure/);
      assert.deepEqual(await state(s.user), initial);
      assert.deepEqual(await db.query(`SELECT account_status FROM profiles WHERE id='${s.user}'`), [{ account_status: 'deactivated' }]);
    } finally { await db.exec('DROP TRIGGER test_recovery_audit_failure ON moderation_actions; DROP FUNCTION public.test_recovery_audit_failure()'); }
  });
  it('only an explicit admin claim can start permanent deletion; partial failure never reopens recovery', async () => {
    const s = await source(); assert.equal((await claim(s, null)).error, 'admin_permanent_deletion_required'); assert.equal((await claim(s, s.user)).error, 'admin_permanent_deletion_required');
    const c = await claim(s); assert.equal(c.ok, true); assert.equal((await claim(s)).error, 'deletion_not_claimable');
    assert.equal((await restore(s, admin)).error, 'permanent_deletion_started');
    assert.equal(await rpc('finish_account_deletion_attempt', { p_request: c.requestId, p_token: randomUUID(), p_success: false }), false);
    assert.equal(await rpc('finish_account_deletion_attempt', { p_request: c.requestId, p_token: c.token, p_success: false }), true);
    assert.equal((await restore(s, admin)).error, 'permanent_deletion_started');
    assert.equal((await claim(s)).ok, true);
  });
  it('legacy pending requests are not assumed intact; client roles cannot call the service commands', async () => {
    const user = (await db.seedUser('legacy-recovery')).id;
    await db.exec(`INSERT INTO user_deletion_requests(user_id,status,scheduled_at) VALUES('${user}','pending',NULL)`);
    const r = (await db.query<{ recovery_generation: string }>(`SELECT recovery_generation FROM user_deletion_requests WHERE user_id='${user}'`))[0];
    assert.equal((await restore({ user, generation: r.recovery_generation }, admin)).error, 'legacy_recovery_unverified');
    for (const fn of [
      'erase_account_post(uuid,uuid,uuid,uuid,uuid,uuid,text,text)',
      'erase_account_post_comments(uuid,boolean,uuid,uuid,uuid,uuid,text,text)',
      'lock_account_media_claim(uuid,uuid,uuid,uuid,uuid,text,text)',
      'erase_media_events_for_actor(uuid,integer,uuid,uuid,uuid,uuid,text,text)',
      'remove_account_media_asset(uuid,jsonb,uuid,uuid,uuid,uuid,text,text)',
      'account_deletion_terminal_ready(integer)','account_deletion_totals(jsonb,jsonb)',
      'finish_account_deletion_attempt(uuid,uuid,boolean,uuid,uuid,jsonb,jsonb,text,text)',
      'reactivate_deactivated_account_admin(uuid,uuid,uuid,text)','account_recovery_status(uuid)','set_account_self_deactivation(uuid)','reactivate_self_deactivated_account(uuid)','lock_recoverable_account_identity(uuid)','request_recoverable_account_deletion(uuid)','recover_deleted_account(uuid,uuid,uuid,text)','claim_account_permanent_deletion(uuid,uuid,uuid,uuid,text)','claim_account_permanent_deletion(uuid,uuid,uuid,uuid,text,integer)','finish_account_deletion_attempt(uuid,uuid,boolean)']) {
      const rows = await db.query<{ allowed: boolean }>(`SELECT has_function_privilege(role,'public.${fn}','EXECUTE') AS allowed FROM (VALUES('anon'),('authenticated')) r(role)`); assert.ok(rows.every(r => !r.allowed));
    }
  });
  it('mounted owner/admin routes enforce the same recovery window and refuse the old reactivation bypass', async () => {
    const owner = await db.seedUser('mounted-recovery');
    const held = await http('POST', '/me/delete-request', owner.token); assert.equal(held.status, 200, JSON.stringify(held)); assert.equal(held.body.scheduledAt, null);
    const current = await http('GET', '/me/delete-request', owner.token); assert.equal(current.status, 200); assert.equal(current.body.recoveryGeneration, held.body.recoveryGeneration);
    await db.exec(`UPDATE user_deletion_requests SET requested_at=clock_timestamp()-interval '91 days' WHERE user_id='${owner.id}'`);
    assert.equal((await http('DELETE', '/me/delete-request', owner.token)).status, 409);
    assert.equal((await http('POST', '/me/reactivate', owner.token)).status, 409);
    await assert.rejects(db.exec(`UPDATE profiles SET account_status='active' WHERE id='${owner.id}'`), /profile_requires_authorized_recovery/);
    const forbidden = await http('POST', `/admin/deletion-requests/${owner.id}/recover`, owner.token, { generation: held.body.recoveryGeneration, reason: 'Unauthorized restore' }); assert.equal(forbidden.status, 403);
    const queue = await http('GET', '/admin/deletion-requests', adminToken); assert.equal(queue.status, 200); assert.ok(queue.body.requests?.some((r) => r.user_id === owner.id && r.recovery_verified));
    const restored = await http('POST', `/admin/deletion-requests/${owner.id}/recover`, adminToken, { generation: held.body.recoveryGeneration, reason: 'Admin approved profile recovery' }); assert.equal(restored.status, 200, JSON.stringify(restored)); assert.equal(restored.body.recovered, true);
    assert.equal(restored.body.userId, owner.id); assert.equal(restored.body.generation, held.body.recoveryGeneration);
    const next = await http('POST', '/me/delete-request', owner.token); assert.equal(next.status, 200);
    const self = await http('DELETE', '/me/delete-request', owner.token); assert.equal(self.status, 200, JSON.stringify(self)); assert.equal(self.body.accountStatus, 'active');
  });
  it('personal deactivation has a separate one-year window, no duplicate clock reset, and preserves privacy', async () => {
    const owner = await db.seedUser('self-deactivation');
    await db.exec(`INSERT INTO profile_privacy_settings(user_id,allow_profile_discovery) VALUES('${owner.id}',false) ON CONFLICT(user_id) DO UPDATE SET allow_profile_discovery=false`);
    const first = await http('POST', '/me/deactivate', owner.token); assert.equal(first.status, 200, JSON.stringify(first));
    const before = await db.query(`SELECT created_at,set_by FROM user_account_states WHERE user_id='${owner.id}' AND state='deactivated'`);
    assert.equal((await http('POST', '/me/deactivate', owner.token)).status, 200); assert.deepEqual(await db.query(`SELECT created_at,set_by FROM user_account_states WHERE user_id='${owner.id}' AND state='deactivated'`), before);
    await db.exec(`UPDATE user_account_states SET created_at=clock_timestamp()-interval '11 months' WHERE user_id='${owner.id}' AND state='deactivated'`);
    assert.equal((await http('POST', '/me/reactivate', owner.token)).status, 200);
    assert.deepEqual(await db.query(`SELECT allow_profile_discovery FROM profile_privacy_settings WHERE user_id='${owner.id}'`), [{ allow_profile_discovery: false }]);
    assert.equal((await http('POST', '/me/deactivate', owner.token)).status, 200);
    await db.exec(`UPDATE user_account_states SET created_at=clock_timestamp()-interval '1 year' WHERE user_id='${owner.id}' AND state='deactivated'`);
    assert.equal((await http('POST', '/me/reactivate', owner.token)).status, 409);
    assert.equal((await http('POST', '/me/deactivate', owner.token)).status, 200);
    assert.equal((await http('POST', '/me/reactivate', owner.token)).status, 409, 'repeated deactivation cannot reset the expired clock');
    await assert.rejects(db.exec(`UPDATE profiles SET account_status='active' WHERE id='${owner.id}'`), /profile_requires_authorized_reactivation/);
    assert.deepEqual(await db.query(`SELECT account_status FROM profiles WHERE id='${owner.id}'`), [{ account_status: 'deactivated' }]);
  });
  it('a deletion cannot be changed into personal deactivation to bypass the 90-day window', async () => {
    const owner = await db.seedUser('deletion-not-deactivation'); assert.equal((await http('POST', '/me/delete-request', owner.token)).status, 200);
    await db.exec(`UPDATE user_deletion_requests SET requested_at=clock_timestamp()-interval '91 days' WHERE user_id='${owner.id}'`);
    assert.equal((await http('POST', '/me/deactivate', owner.token)).status, 409); assert.equal((await http('POST', '/me/reactivate', owner.token)).status, 409);
    assert.deepEqual(await db.query(`SELECT id FROM user_account_states WHERE user_id='${owner.id}' AND state='deactivated'`), []);
  });
  it('the signed-in gate receives distinct server deadlines, including leap-year anniversaries', async () => {
    const owner = await db.seedUser('gate-deadlines');
    assert.equal((await http('GET', '/me/account-status', owner.token)).body.accountStatus, 'active');
    await http('POST', '/me/deactivate', owner.token);
    const personal = await http('GET', '/me/account-status', owner.token); assert.equal(personal.status, 200, JSON.stringify(personal));
    assert.equal(personal.body.accountStatus, 'deactivated'); assert.equal(personal.body.selfRecoverableUntil, null); assert.equal(typeof personal.body.reactivateUntil, 'string');
    await db.exec(`UPDATE user_account_states SET created_at='2024-02-29T12:00:00Z' WHERE user_id='${owner.id}' AND state='deactivated'`);
    const leap = await http('GET', '/me/account-status', owner.token); assert.equal(Date.parse(String(leap.body.reactivateUntil)), Date.parse('2025-02-28T12:00:00Z'));
    const deleted = await http('POST', '/me/delete-request', owner.token); assert.equal(deleted.status, 200);
    const held = await http('GET', '/me/account-status', owner.token); assert.equal(held.body.accountStatus, 'pending_deletion'); assert.equal(held.body.reactivateUntil, null); assert.equal(typeof held.body.selfRecoverableUntil, 'string'); assert.equal(held.body.deletionScheduledAt, null);
    await claim({ user: owner.id, generation: String(deleted.body.recoveryGeneration) });
    const erasing = await http('GET', '/me/account-status', owner.token); assert.equal(erasing.body.accountStatus, 'pending_deletion'); assert.equal(erasing.body.selfRecoverableUntil, null);
  });
  it('self-reactivation preserves independent restrictions and restores the original discovery preference', async () => {
    const owner = await db.seedUser('reactivation-restrictions');
    await rpc('set_account_self_deactivation', { p_user: owner.id });
    await db.exec(`INSERT INTO user_account_states(user_id,state,reason) VALUES('${owner.id}','suspended','independent restriction')`);
    assert.equal((await rpc('reactivate_self_deactivated_account', { p_user: owner.id })).error, 'recovery_forbidden');
    assert.deepEqual(await db.query(`SELECT account_status FROM profiles WHERE id='${owner.id}'`), [{ account_status: 'deactivated' }]);
    await db.exec(`UPDATE user_account_states SET expires_at=clock_timestamp()-interval '1 second' WHERE user_id='${owner.id}' AND state='suspended'`);
    assert.equal((await rpc('reactivate_self_deactivated_account', { p_user: owner.id })).ok, true);
    assert.deepEqual(await db.query(`SELECT allow_profile_discovery FROM profile_privacy_settings WHERE user_id='${owner.id}'`), [{ allow_profile_discovery: true }]);
    assert.equal((await db.query(`SELECT id FROM user_account_states WHERE user_id='${owner.id}' AND state='suspended'`)).length, 1);
  });
  it('authenticated clients cannot rewrite recovery clocks, cancel requests directly or clear personal deactivation', async () => {
    const owner = await db.seedUser('client-recovery-boundary'); await rpc('set_account_self_deactivation', { p_user: owner.id });
    const deletion = await rpc('request_recoverable_account_deletion', { p_user: owner.id });
    for (const statement of [
      `UPDATE user_deletion_requests SET requested_at=clock_timestamp(),status='cancelled' WHERE user_id='${owner.id}'`,
      `UPDATE user_account_states SET created_at=clock_timestamp() WHERE user_id='${owner.id}'`,
      `DELETE FROM user_account_states WHERE user_id='${owner.id}'`,
    ]) await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub','${owner.id}',true); DO $probe$ DECLARE affected bigint; BEGIN ${statement}; GET DIAGNOSTICS affected=ROW_COUNT; IF affected<>0 THEN RAISE EXCEPTION 'client changed recovery authority'; END IF; EXCEPTION WHEN insufficient_privilege THEN NULL; END $probe$; COMMIT;`);
    assert.equal((await state(owner.id))[0].status, 'pending'); assert.equal((await restore({ user: owner.id, generation: deletion.generation })).ok, true);
    assert.deepEqual(await db.query(`SELECT account_status FROM profiles WHERE id='${owner.id}'`), [{ account_status: 'deactivated' }]);
  });
  it('the actual deletion service refuses automated erasure before any database or Storage access', async () => {
    const s = await source(); let access = 0;
    const forbiddenClient = new Proxy({}, { get() { access++; throw new Error('automated deletion accessed a data store'); } });
    const result = await executeAccountDeletion(forbiddenClient, s.user, { actorId: null, reason: 'Scheduled deletion' });
    assert.equal(result.ok, false); assert.equal(access, 0); assert.equal((await state(s.user))[0].status, 'pending');
    assert.equal((await restore(s, admin)).ok, true);
  });
  it('admins recover admin-deactivated profiles after any duration without lifting sanctions', async () => {
    const owner = await db.seedUser('admin-deactivated'); const stateId = randomUUID();
    await db.exec(`UPDATE profiles SET account_status='deactivated' WHERE id='${owner.id}';
      INSERT INTO user_account_states(id,user_id,state,set_by,created_at) VALUES('${stateId}','${owner.id}','deactivated','${admin}',clock_timestamp()-interval '5 years');
      INSERT INTO profile_privacy_settings(user_id,allow_profile_discovery) VALUES('${owner.id}',false) ON CONFLICT(user_id) DO UPDATE SET allow_profile_discovery=false`);
    await assert.rejects(db.exec(`UPDATE profiles SET account_status='active' WHERE id='${owner.id}'`), /profile_requires_authorized_reactivation/);
    assert.equal((await http('POST', '/me/reactivate', owner.token)).status, 409);
    assert.equal((await http('GET', '/me/account-status', owner.token)).body.reactivateUntil, null);
    const body = { deactivationId: stateId, reason: 'Admin approved deactivation recovery' };
    assert.equal((await http('POST', `/admin/users/${owner.id}/reactivate-profile`, owner.token, body)).status, 403);
    await db.exec(`INSERT INTO user_account_states(user_id,state,reason) VALUES('${owner.id}','banned','independent restriction')`);
    const response = await http('POST', `/admin/users/${owner.id}/reactivate-profile`, adminToken, body); assert.equal(response.status, 200, JSON.stringify(response));
    assert.equal((await http('POST', `/admin/users/${owner.id}/reactivate-profile`, adminToken, body)).status, 200);
    assert.deepEqual(await db.query(`SELECT account_status FROM profiles WHERE id='${owner.id}'`), [{ account_status: 'active' }]);
    assert.deepEqual(await db.query(`SELECT state,expires_at FROM user_account_states WHERE user_id='${owner.id}'`), [{ state: 'banned', expires_at: null }]);
    assert.deepEqual(await db.query(`SELECT allow_profile_discovery FROM profile_privacy_settings WHERE user_id='${owner.id}'`), [{ allow_profile_discovery: false }]);
    assert.equal((await db.query(`SELECT id FROM moderation_actions WHERE target_user_id='${owner.id}' AND action_type='deactivated_profile_reactivated'`)).length, 1);
  });
  it('admin reactivation handles expired personal deactivation but refuses stale state and deletion requests', async () => {
    const owner = await db.seedUser('admin-expired-personal'); await rpc('set_account_self_deactivation', { p_user: owner.id });
    const [{ id: stateId }] = await db.query<{ id: string }>(`SELECT id FROM user_account_states WHERE user_id='${owner.id}' AND state='deactivated'`);
    await db.exec(`UPDATE user_account_states SET created_at=clock_timestamp()-interval '2 years' WHERE id='${stateId}'`);
    const body = { deactivationId: stateId, reason: 'Owner requested admin assistance' };
    assert.equal((await http('POST', `/admin/users/${owner.id}/reactivate-profile`, adminToken, body)).status, 200);
    await rpc('set_account_self_deactivation', { p_user: owner.id });
    assert.equal((await http('POST', `/admin/users/${owner.id}/reactivate-profile`, adminToken, body)).status, 409);
    const [{ id: current }] = await db.query<{ id: string }>(`SELECT id FROM user_account_states WHERE user_id='${owner.id}' AND state='deactivated'`);
    await rpc('request_recoverable_account_deletion', { p_user: owner.id });
    assert.equal((await http('POST', `/admin/users/${owner.id}/reactivate-profile`, adminToken, { ...body, deactivationId: current })).status, 409);
  });
  it('admin deactivation recovery and its audit roll back together', async () => {
    const owner = await db.seedUser('admin-deactivation-audit'); await rpc('set_account_self_deactivation', { p_user: owner.id });
    const [{ id }] = await db.query<{ id: string }>(`SELECT id FROM user_account_states WHERE user_id='${owner.id}' AND state='deactivated'`);
    await db.exec(`CREATE FUNCTION public.test_admin_reactivation_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic audit failure'; END $$; CREATE TRIGGER test_admin_reactivation_audit_failure BEFORE INSERT ON moderation_actions FOR EACH ROW EXECUTE FUNCTION public.test_admin_reactivation_audit_failure()`);
    try {
      await assert.rejects(db.exec(`SELECT public.reactivate_deactivated_account_admin('${admin}','${owner.id}','${id}','Review complete')`), /synthetic audit failure/);
      assert.deepEqual(await db.query(`SELECT account_status FROM profiles WHERE id='${owner.id}'`), [{ account_status: 'deactivated' }]);
      assert.equal((await db.query(`SELECT id FROM user_account_states WHERE id='${id}'`)).length, 1);
    } finally { await db.exec('DROP TRIGGER test_admin_reactivation_audit_failure ON moderation_actions; DROP FUNCTION public.test_admin_reactivation_audit_failure()'); }
  });
  function executionClient(user: string, authFailure?: string) {
    return new Proxy(db.client, { get(target, property) {
      if (property === 'storage') return { getBucket: async (id: string) => ({ data: { id, public: false }, error: null }), from: () => ({ list: async () => ({ data: [], error: null }), remove: async () => { throw new Error('Empty account must not erase an unseeded Storage object'); } }) };
      if (property === 'auth') return { admin: { deleteUser: async (id: string) => { assert.equal(id, user); if (authFailure) return { data: null, error: { message: authFailure } }; await db.exec(`DELETE FROM auth.users WHERE id='${user}'`); return { data: {}, error: null }; } } };
      const value = Reflect.get(target, property); return typeof value === 'function' ? value.bind(target) : value;
    } });
  }

  it('records an erased event batch under the current claim even when its acknowledgement is lost', async () => {
    const user = (await db.seedUser('lost-event-owner')).id;
    const other = (await db.seedUser('independent-event-owner')).id;
    const add = (id: string, count: number) => db.exec(`INSERT INTO media_events(event_type,payload)
      SELECT 'impression',jsonb_build_object('viewer_id','${id}'::text) FROM generate_series(1,${count})`);
    await add(user, 501); await add(other, 1);
    const request = await askedAnHourAgo(user);
    const opts = { actorId: admin, generation: String(request.generation), reason: 'Synthetic batch interruption' };
    const receipt = async () => (await db.query<{deletion_request_id:string; status:string; deleted_counts:Record<string,number>}>(`SELECT deletion_request_id,status,deleted_counts FROM user_deletion_requests WHERE recovery_generation='${opts.generation}'`))[0]!;
    const remaining = async (id: string) => Number((await db.query(`SELECT count(*) AS n FROM media_events WHERE payload->>'viewer_id'='${id}'`))[0]!.n);
    let committed = 0;
    const client = new Proxy(executionClient(user), { get(target, key) {
      if (key === 'rpc') return async (name: string, args: Record<string, unknown>) => {
        const response = await db.client.rpc(name, args);
        if (name === 'erase_media_events_for_actor' && !response.error) {
          committed = Number((response.data as any).deleted);
          throw new Error('Synthetic transport ended after commit');
        }
        return response;
      };
      return Reflect.get(target, key);
    } });
    const first = await executeAccountDeletion(client, user, opts);
    const partial = await receipt();
    assert.equal(committed, 500);
    assert.equal(first.ok, false);
    assert.equal(first.deletedCounts.media_events, undefined, 'the client did not see the reply');
    assert.equal(partial.status, 'failed');
    assert.equal(await remaining(user), 1);
    assert.equal(partial.deleted_counts.media_events, 500, 'the database saw the commit');
    const retry = await executeAccountDeletion(executionClient(user), user, opts);
    assert.equal(retry.ok, true, JSON.stringify(retry.steps.filter(step => !step.ok)));
    assert.equal(retry.deletedCounts.media_events, 1);
    const final = await receipt();
    assert.equal(final.deletion_request_id, partial.deletion_request_id);
    assert.equal(final.status, 'completed');
    assert.equal(final.deleted_counts.media_events, 501);
    assert.equal(await remaining(user), 0);
    assert.equal(await remaining(other), 1);
  });


  for (const removed of [true, false]) {
    it(`receipt binding after lost Auth response with account ${removed ? 'absent' : 'present'}`, async () => {
      const s = await source(), underlying = executionClient(s.user);
      const marker = 'Synthetic private provider diagnostic';
      const command = { generation: s.generation, reason: 'Synthetic terminal review' };
      const read = async () => (await db.query(`SELECT deletion_request_id, status, deleted_counts,
        tombstoned_counts, policy_version, worker_version FROM user_deletion_requests
        WHERE recovery_generation='${s.generation}'`))[0]!;
      const id = (await read()).deletion_request_id;
      let dispatches = 0;
      const auth = new Proxy(db.client.auth, { get(target, property) {
        if (property === 'admin') return { deleteUser: async (userId: string) => {
          dispatches++;
          if (removed) await underlying.auth.admin.deleteUser(userId);
          throw new Error(marker);
        } };
        const value = Reflect.get(target, property);
        return typeof value === 'function' ? value.bind(target) : value;
      } });
      _setTestClient(new Proxy(underlying, { get: (target, key) => key === 'auth' ? auth : Reflect.get(target, key) }), true);
      try {
        const response = await http('POST', `/admin/deletion-requests/${s.user}/execute`, adminToken, command);
        const receipt = await read();
        assert.equal(dispatches, 1);
        assert.equal(receipt.deletion_request_id, id);
        assert.equal(receipt.status, removed ? 'completed' : 'executing');
        assert.ok(receipt.policy_version && receipt.worker_version && receipt.deleted_counts && receipt.tombstoned_counts);
        assert.equal(JSON.stringify(response.body).includes(marker), false);
        if (removed) {
          assert.equal(response.status, 200);
          const result = z.object({
            ok: z.literal(true), userId: z.literal(s.user), deletionRequestId: z.literal(String(id)),
            generation: z.literal(s.generation), stepCount: z.number().int(), executedAt: z.string().datetime(),
            steps: z.array(z.object({step:z.string(), ok:z.boolean(), count:z.number().int().nonnegative().optional()}).strict()),
            warnings: z.array(z.string()),
          }).parse(response.body);
          assert.equal(result.stepCount, result.steps.length);
          assert.deepEqual(result.steps.slice(-3).map(x => [x.step,x.ok]),
            [['prepare_auth_deletion',true],['auth_delete_user',false],['mark_request_completed',true]]);
        } else {
          assert.equal(response.status, 500);
          assert.notEqual(response.body.ok, true);
        }
        const reconcile = await http('POST', `/admin/deletion-requests/${id}/reconcile`, adminToken, command);
        assert.equal(reconcile.status, removed ? 200 : 409);
        if (removed) assert.deepEqual(reconcile.body, {
          ok: true, completed: true, alreadyCompleted: true, marks: [], deletionRequestId: id, generation: s.generation,
        });
        assert.deepEqual(await read(), receipt);
        assert.equal(dispatches, 1);
      } finally { _setTestClient(db.client, true); }
    });
  }
it('persists each post disposition before the worker can send its final receipt', async () => {
    const s = await source(), original = executionClient(s.user);
    const solo = randomUUID(), shared = randomUUID(), reported = randomUUID();
    await db.exec(`INSERT INTO posts(id,author_id,content,visibility,status) VALUES
      ('${solo}','${s.user}','First private post','private','active'),
      ('${shared}','${s.user}','Private thread','private','active'),
      ('${reported}','${s.user}','Reported private post','private','active');
      INSERT INTO posts_comments(post_id,user_id,body) VALUES('${shared}','${admin}','Retained reply');
      INSERT INTO moderation_reports(reporter_id,subject_type,subject_id,category)
      VALUES('${admin}','post','${reported}','other')`);
    let dispatches = 0, finish = 0;
    const client = new Proxy(original, { get(target, property) {
      if (property === 'auth') return {admin: {deleteUser: async () => {dispatches++; throw new Error('Unexpected dispatch');}}};
      if (property === 'rpc') return async (name: string, args: Record<string,unknown>) => {
        if (name === 'erase_memory_for_user') throw new Error('Interrupted before the final receipt');
        if (name === 'finish_account_deletion_attempt') { finish++; throw new Error('Final receipt never sent'); }
        return db.client.rpc(name,args);
      };
      return Reflect.get(target,property);
    }});
    const opts = {actorId:admin,generation:s.generation,reason:'Synthetic interrupted worker'};
    const attempt = await executeAccountDeletion(client,s.user,opts);
    assert.equal(attempt.ok,false);
    assert.equal(dispatches,0);
    assert.equal(finish,1);
    assert.deepEqual(attempt.steps.filter(x=>!x.ok).map(x=>x.step),['erase_derived_memory','finalize_execution_claim']);
    assert.deepEqual(await db.query(`SELECT id FROM posts WHERE id='${solo}'`),[]);
    assert.deepEqual(await db.query(`SELECT content,author_id,tombstoned_at IS NOT NULL AS done FROM posts
      WHERE id IN ('${shared}','${reported}')`), Array(2).fill({content:'Post removed.',author_id:null,done:true}));
    assert.deepEqual(await db.query(`SELECT body FROM posts_comments WHERE post_id='${shared}'`),[{body:'Retained reply'}]);
    assert.deepEqual(await db.query(`SELECT category FROM moderation_reports WHERE subject_id='${reported}'`),[{category:'other'}]);
    assert.deepEqual(await db.query(`SELECT status,deleted_counts,tombstoned_counts FROM user_deletion_requests
      WHERE recovery_generation='${s.generation}'`),[{status:'executing',deleted_counts:{media_events:0,posts:1},tombstoned_counts:{posts:2}}]);
    assert.equal((await claim(s)).ok,false);
    assert.equal((await restore(s)).ok,false);
  });

  it('withholds Auth on a failed post write, continues the other posts and retries only surviving rows', async () => {
    const s = await source(), original = executionClient(s.user);
    const blocked = randomUUID(), solo = randomUUID();
    await db.exec(`INSERT INTO posts(id,author_id,content,visibility,status) VALUES
      ('${blocked}','${s.user}','Held','private','active'),('${solo}','${s.user}','Independent','private','active');
      CREATE FUNCTION public.test_hold_single_post() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'Synthetic held write'; END; $$;
      CREATE TRIGGER test_hold_single_post BEFORE DELETE ON posts FOR EACH ROW
      WHEN (OLD.id='${blocked}') EXECUTE FUNCTION public.test_hold_single_post()`);
    let dispatches = 0;
    const client = new Proxy(original, { get(target, property) {
      if (property === 'auth') return {admin:{deleteUser:async () => {dispatches++; throw new Error('Unexpected Auth dispatch');}}};
      return Reflect.get(target,property);
    }});
    const opts = {actorId:admin,generation:s.generation,reason:'Synthetic post failure'};
    const receipt = () => db.query(`SELECT status,deleted_counts,tombstoned_counts FROM user_deletion_requests
      WHERE recovery_generation='${s.generation}'`);
    try {
      const result = await executeAccountDeletion(client,s.user,opts);
      assert.equal(result.ok,false);
      assert.equal(result.steps.find(x=>x.step==='tombstone_or_delete_posts')?.ok,false);
      assert.equal(dispatches,0);
      assert.deepEqual(await db.query(`SELECT id FROM posts WHERE author_id='${s.user}'`),[{id:blocked}]);
      assert.deepEqual(await receipt(),[{status:'failed',deleted_counts:{media_events:0,posts:1},tombstoned_counts:{posts:0}}]);
    } finally { await db.exec('DROP TRIGGER test_hold_single_post ON posts; DROP FUNCTION public.test_hold_single_post()'); }
    const retry = await executeAccountDeletion(original,s.user,opts);
    assert.equal(retry.ok,true,JSON.stringify(retry.steps.filter(x=>!x.ok)));
    assert.equal(retry.deletedCounts.posts,1);
    assert.deepEqual(await receipt(),[{status:'completed',deleted_counts:{media_events:0,posts:2},tombstoned_counts:{posts:0}}]);
  });
it('clears the departing author’s comments while preserving another person’s reply and its parent', async () => {
    const s = await source(), other = (await db.seedUser('comment-thread-owner')).id;
    const post = randomUUID(), parent = randomUUID(), leaf = randomUUID(), child = randomUUID();
    await db.exec(`INSERT INTO posts(id,author_id,content,visibility,status) VALUES
      ('${post}','${other}','Independent thread','private','active');
      INSERT INTO posts_comments(id,post_id,user_id,body,original_language) VALUES
      ('${parent}','${post}','${s.user}','Old text','en'),('${leaf}','${post}','${s.user}','No replies','en');
      INSERT INTO posts_comments(id,post_id,user_id,body,parent_comment_id)
      VALUES('${child}','${post}','${other}','Keep this reply','${parent}')`);
    const attempt = await executeAccountDeletion(executionClient(s.user),s.user,{
      actorId:admin,generation:s.generation,reason:'Synthetic comment preservation',
    });
    assert.equal(attempt.ok,true,JSON.stringify(attempt.steps.filter(x=>!x.ok)));
    assert.deepEqual(await db.query(`SELECT id,user_id,parent_comment_id,body,original_language FROM posts_comments
      WHERE post_id='${post}' AND deleted_at IS NULL ORDER BY parent_comment_id NULLS FIRST`),[
      {id:parent,user_id:null,parent_comment_id:null,body:'Comment removed.',original_language:null},
      {id:child,user_id:other,parent_comment_id:parent,body:'Keep this reply',original_language:null},
    ]);
    assert.deepEqual(await db.query(`SELECT id FROM posts_comments WHERE id='${leaf}'`),[]);
  });
for (const reply of ['lost','wrong post','unknown disposition']) {
    it(`does not count a ${reply} post response locally or count its commit twice`, async () => {
      const s = await source(), original = executionClient(s.user), post = randomUUID();
      await db.exec(`INSERT INTO posts(id,author_id,content,visibility,status)
        VALUES('${post}','${s.user}','Interrupted acknowledgement','private','active')`);
      const opts = {actorId:admin,generation:s.generation,reason:'Synthetic acknowledgement interruption'};
      let writes = 0;
      const client = new Proxy(original, {get(target,key) {
        if (key === 'rpc') return async (name:string, args:Record<string,unknown>) => {
          const result = await db.client.rpc(name,args);
          if (name !== 'erase_account_post' || result.error) return result;
          writes++;
          if (reply === 'lost') throw new Error('Synthetic missing reply');
          return {error:null,data:reply === 'wrong post' ? {postId:randomUUID(),disposition:'deleted'} : {postId:post,disposition:'queued'}};
        };
        return Reflect.get(target,key);
      }});
      const counts = () => db.query(`SELECT status,deleted_counts,tombstoned_counts FROM user_deletion_requests
        WHERE recovery_generation='${s.generation}'`);
      const result = await executeAccountDeletion(client,s.user,opts);
      assert.equal(writes,1);
      assert.equal(result.ok,false);
      assert.equal(result.deletedCounts.posts,0);
      assert.equal(result.steps.some(x=>x.step==='prepare_auth_deletion'),false);
      assert.deepEqual(await counts(),[{status:'failed',deleted_counts:{media_events:0,posts:1},tombstoned_counts:{posts:0}}]);
      const retry = await executeAccountDeletion(original,s.user,opts);
      assert.equal(retry.ok,true);
      assert.equal(retry.deletionRequestId,result.deletionRequestId);
      assert.equal(retry.deletedCounts.posts,0);
      assert.deepEqual(await counts(),[{status:'completed',deleted_counts:{media_events:0,posts:1},tombstoned_counts:{posts:0}}]);
    });
  }

  it('locks post ownership, rolls the write back with its receipt and rejects stale or post-dispatch work', async () => {
    const s = await source(), c = await claim(s), post = randomUUID(), foreign = randomUUID();
    await db.exec(`INSERT INTO posts(id,author_id,content,visibility,status) VALUES
      ('${post}','${s.user}','Bound post','private','active'),('${foreign}','${admin}','Keep','private','active')`);
    const common = {p_request:c.requestId,p_token:c.token,p_generation:s.generation,p_policy:'fixture',p_worker:'fixture'};
    const postArgs = {...common,p_admin:admin,p_actor:s.user,p_post_id:post};
    const remove = (extra={}) => db.client.rpc('erase_account_post',{...postArgs,...extra});
    const comments = (extra={}) => db.client.rpc('erase_account_post_comments',{
      ...common,p_admin:admin,p_actor:s.user,p_content_only:false,...extra,
    });
    const prepare = () => rpc('prepare_account_auth_deletion',{...common,p_actor:admin,p_deleted:{},p_tombstoned:{}});
    const read = () => db.query(`SELECT author_id,content FROM posts WHERE id='${post}'`);
    for (const patch of [{p_actor:admin},{p_admin:s.user},{p_generation:randomUUID()},{p_request:randomUUID()},
      {p_token:randomUUID()},{p_worker:''},{p_policy:' '}]) {
      assert.ok((await remove(patch)).error);
      assert.ok((await comments(patch)).error);
    }
    assert.ok((await comments({p_content_only:true})).error);
    assert.ok((await remove({p_post_id:foreign})).error);
    assert.equal(await prepare(),false);
    const seed = (count:number) => db.exec(`UPDATE user_deletion_requests SET deleted_counts=jsonb_build_object('posts',${count})
      WHERE deletion_request_id='${c.requestId}'`);
    await seed(Number.MAX_SAFE_INTEGER);
    assert.match((await remove()).error?.message ?? '', /overflow/);
    assert.deepEqual(await read(),[{author_id:s.user,content:'Bound post'}]);
    await seed(0);
    const removed = await remove();
    assert.equal(removed.error,null);
    assert.deepEqual(removed.data,{postId:post,disposition:'deleted'});
    assert.ok((await remove()).error);
    await db.exec(`INSERT INTO posts_comments(post_id,user_id,body) VALUES('${foreign}','${s.user}','Late comment')`);
    assert.equal(await prepare(),false);
    assert.equal((await comments()).data,true);
    assert.equal(await prepare(),true);
    assert.ok((await comments()).error);
    assert.ok((await remove()).error);
    assert.deepEqual(await db.query(`SELECT content FROM posts WHERE id='${foreign}'`),[{content:'Keep'}]);
  });

  it('two workers racing a new reply keep the thread and record one tombstone', {timeout:25000}, async () => {
    const s = await source(), c = await claim(s), post = randomUUID();
    await db.exec(`INSERT INTO posts(id,author_id,content,visibility,status)
      VALUES('${post}','${s.user}','Before the reply','private','active')`);
    const clients = [0,1,2].map(()=>new Client({connectionString:db.databaseUrl!}));
    sessions.push(...clients);
    await Promise.all(clients.map(dbClient=>dbClient.connect()));
    const reply=clients[0]!, a=clients[1]!, b=clients[2]!;
    await reply.query('BEGIN');
    const remove = (worker:Client) => worker.query(
      "SELECT public.erase_account_post($1,$2,$3,$4,$5,$6,'policy','worker') AS result",
      [s.user,post,admin,c.requestId,c.token,s.generation]);
    const pids = await Promise.all([a,b].map(async w=>(await w.query('SELECT pg_backend_pid() pid')).rows[0].pid));
    let outcomes;
    try {
      await reply.query("INSERT INTO posts_comments(post_id,user_id,body) VALUES($1,$2,'Racing reply')",[post,admin]);
      outcomes = Promise.allSettled([remove(a),remove(b)]);
      const deadline=Date.now()+5000;
      let waiting=0;
      while (Date.now()<deadline && waiting!==2) {
        waiting=(await reply.query('SELECT count(*)::int AS n FROM unnest($1::int[]) p WHERE cardinality(pg_blocking_pids(p))>0',[pids])).rows[0].n;
        if (waiting!==2) await new Promise(resolve=>setTimeout(resolve,10));
      }
      assert.equal(waiting,2);
      await reply.query('COMMIT');
    } finally { await reply.query('ROLLBACK'); }
    const results=await outcomes;
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
    const failure=results.find(r=>r.status==='rejected');
    assert.match(String(failure?.reason),/no longer belongs/);
    assert.deepEqual(await db.query(`SELECT author_id,content,body FROM posts p JOIN posts_comments c ON p.id=c.post_id
      WHERE p.id='${post}'`),[{author_id:null,content:'Post removed.',body:'Racing reply'}]);
    assert.deepEqual(await db.query(`SELECT deleted_counts,tombstoned_counts FROM user_deletion_requests WHERE deletion_request_id='${c.requestId}'`),
      [{deleted_counts:{posts:0},tombstoned_counts:{posts:1}}]);
  });

  it('refuses a partial post migration before claiming or dispatching work', async () => {
    const s = await source(), before = await state(s.user);
    for (const signature of ['erase_account_post(uuid,uuid,uuid,uuid,uuid,uuid,text,text)',
      'erase_account_post_comments(uuid,boolean,uuid,uuid,uuid,uuid,text,text)','tombstone_post(uuid)']) {
      const [name,types]=signature.split('(');
      await db.exec(`ALTER FUNCTION public.${signature} RENAME TO test_missing_post_owner`);
      try {
        const result = await executeAccountDeletion(executionClient(s.user),s.user,{
          actorId:admin,generation:s.generation,reason:'Synthetic partial post rollout',
        });
        assert.deepEqual(result.steps.map(x=>[x.step,x.ok]),[['authorize_permanent_deletion',false]]);
        assert.deepEqual(await state(s.user),before);
      } finally { await db.exec(`ALTER FUNCTION public.test_missing_post_owner(${types} RENAME TO ${name}`); }
    }
  });

it('preserves content-only cleanup without claiming a permanent deletion or losing reply chains', async () => {
    const user = (await db.seedUser('content-only-comment-owner')).id;
    const post = randomUUID(), parent = randomUUID(), middle = randomUUID(), child = randomUUID();
    await db.exec(`INSERT INTO posts(id,author_id,content,visibility,status)
      VALUES('${post}','${admin}','Unchanged thread','private','active');
      INSERT INTO posts_comments(id,post_id,user_id,body,parent_comment_id) VALUES
        ('${parent}','${post}','${user}','Old parent',NULL),
        ('${middle}','${post}','${user}','Old reply','${parent}'),
        ('${child}','${post}','${admin}','Keep the descendant','${middle}')`);
    const clean = () => rpc('erase_account_post_comments',{
      p_actor:user,p_content_only:true,p_admin:null,p_request:null,p_token:null,p_generation:null,p_policy:null,p_worker:null,
    });
    assert.equal(await clean(),true);
    assert.equal(await clean(),true);
    assert.deepEqual(await db.query(`SELECT body,user_id,parent_comment_id FROM posts_comments
      WHERE post_id='${post}' ORDER BY CASE id WHEN '${parent}' THEN 1 WHEN '${middle}' THEN 2 ELSE 3 END`),[
      {body:'Comment removed.',user_id:null,parent_comment_id:null},
      {body:'Comment removed.',user_id:null,parent_comment_id:parent},
      {body:'Keep the descendant',user_id:admin,parent_comment_id:middle},
    ]);
    assert.deepEqual(await state(user),[]);
    assert.deepEqual(await db.query(`SELECT id FROM auth.users WHERE id='${user}'`),[{id:user}]);
  });

  it('requires a true comment receipt before finalization and never sends Auth on ambiguous cleanup', async () => {
    const s = await source(), original = executionClient(s.user);
    const opts = {actorId:admin,generation:s.generation,reason:'Synthetic comment acknowledgement loss'};
    const client = new Proxy(original, {get(target,key) {
      if (key === 'rpc') return async (name:string,args:Record<string,unknown>) => {
        const result=await db.client.rpc(name,args);
        return name==='erase_account_post_comments' && !result.error ? {data:null,error:null} : result;
      };
      return Reflect.get(target,key);
    }});
    const result=await executeAccountDeletion(client,s.user,opts);
    assert.equal(result.ok,false);
    assert.equal(result.steps.find(x=>x.step==='delete_posts_comments')?.ok,false);
    assert.equal(result.steps.some(x=>x.step==='prepare_auth_deletion'),false);
    assert.deepEqual(await db.query(`SELECT id FROM auth.users WHERE id='${s.user}'`),[{id:s.user}]);
    const retry = await executeAccountDeletion(original,s.user,opts);
    assert.equal(retry.deletionRequestId,result.deletionRequestId);
    assert.equal(retry.ok,true);
  });
  it('preserves prior post counts through an explicit retry after a confirmed pre-Auth failure', async () => {
    const s = await source(), original = executionClient(s.user);
    const opts = { actorId: admin, generation: s.generation, reason: 'Synthetic reviewed retry' };
    const post = randomUUID();
    await db.exec(`INSERT INTO posts(id,author_id,content,visibility,status) VALUES('${post}','${s.user}','Synthetic partial cleanup','private','active')`);
    let authCalls = 0;
    const client = new Proxy(original, { get(target, property) {
      if (property === 'auth') return { admin: { deleteUser: async (id: string) => {
        authCalls++;
        return original.auth.admin.deleteUser(id);
      } } };
      if (property === 'rpc') return (name: string, args: Record<string, unknown>) => name === 'erase_memory_for_user'
        ? {data: null, error: { message: 'Synthetic interruption after post cleanup' }} : db.client.rpc(name, args);
      return Reflect.get(target, property);
    } });
    const receipt = async () => (await db.query(`SELECT deletion_request_id,status,deleted_counts,tombstoned_counts,
      worker_version,policy_version,retry_count FROM user_deletion_requests WHERE recovery_generation='${s.generation}'`))[0]!;
    const first = await executeAccountDeletion(client, s.user, opts);
    assert.equal(first.ok, false);
    assert.equal(authCalls, 0);
    assert.equal(first.deletedCounts.posts, 1);
    assert.deepEqual(await db.query(`SELECT id FROM posts WHERE id='${post}'`), []);
    const held = await receipt();
    assert.equal(held.status, 'failed');
    assert.equal(held.retry_count, 1);
    assert.equal((await restore(s, admin)).ok, false);
    const retry = await executeAccountDeletion(original, s.user, opts);
    const final = await receipt();
    assert.equal(retry.ok, true);
    assert.equal(final.status, 'completed');
    assert.equal(final.deletion_request_id, held.deletion_request_id);
    assert.equal(retry.deletionRequestId, first.deletionRequestId);
    assert.deepEqual({ interrupted: held.deleted_counts, completed: final.deleted_counts },
      { interrupted: first.deletedCounts, completed: first.deletedCounts });
    assert.deepEqual(final.tombstoned_counts, first.tombstonedCounts);
    assert.equal(final.worker_version, held.worker_version);
    assert.equal(final.policy_version, held.policy_version);
  });
  // The real service, canonical rows, purge receipts and 4370 writer. Only
  // Storage and Auth transport are synthetic. Deltas are observed in transit,
  // never supplied by the test.
  for (const plan of [
    { name: 'after a lost removal acknowledgement', total: 2, acknowledged: 1, interrupt: false, loseReply: true },
    { name: 'after a second-page read failure', total: 26, acknowledged: 25, interrupt: true },
    { name: 'across the bounded 100-source pass', total: 101, acknowledged: 100, interrupt: false },
  ]) it(`keeps every verified media removal on the original receipt ${plan.name}`, { timeout: 120_000 }, async () => {
    const user = (await db.seedUser('media-count-owner')).id, bystander = (await db.seedUser('media-count-bystander')).id;
    const seed = (owner: string, total: number) => db.exec(`INSERT INTO media_assets(owner_user_id,uploader_user_id,storage_bucket,storage_path,media_type,mime_type,size_bytes,width,height,moderation_status,processing_status)
      SELECT '${owner}','${owner}','post-media','${owner}/count-'||n||'.jpg','image','image/jpeg',100,10,10,'approved','ready' FROM generate_series(1,${total}) n`);
    await seed(user, plan.total); await seed(bystander, 1);
    const objects = new Set((await db.query<{ storage_path: string }>(`SELECT storage_path FROM media_assets WHERE owner_user_id IN ('${user}','${bystander}')`)).map(row => row.storage_path));
    const request = await askedAnHourAgo(user);
    const s = { user, generation: String(request.generation) }, underlying = executionClient(user);
    const opts = { actorId: admin, generation: s.generation, reason: 'Synthetic reviewed media retry' };
    const left = async (owner: string) => Number((await db.query(`SELECT count(*) AS n FROM media_assets WHERE owner_user_id='${owner}'`))[0]!.n);
    const receipt = async () => (await db.query<{ deletion_request_id: string; status: string; retry_count: number; deleted_counts: Record<string, number> }>(`SELECT deletion_request_id,status,retry_count,deleted_counts FROM user_deletion_requests WHERE recovery_generation='${s.generation}'`))[0]!;
    const sent: { name: string; args: Record<string, any> }[] = [], removals: string[] = [];
    const beforeFinalWrite: number[] = [];
    let interrupt = plan.interrupt, authCalls = 0, lostReply = false;
    const refused: boolean[] = [];
    const failLaterPage = (builder: any): any => new Proxy(builder, { get(target, key) {
      if (key === 'gt') return () => Promise.resolve({ data: null, error: { message: 'Synthetic later page outage' } });
      const value = Reflect.get(target, key);
      return typeof value !== 'function' ? value : (...args: unknown[]) => { const next = value.apply(target, args); return key === 'then' ? next : failLaterPage(next); };
    } });
    const client = new Proxy(underlying, { get(target, property) {
      if (property === 'auth') return { admin: { deleteUser: async (id: string) => { authCalls++; return underlying.auth.admin.deleteUser(id); } } };
      if (property === 'from') return (table: string) => interrupt && table === 'media_assets' ? failLaterPage(db.client.from(table)) : db.client.from(table);
      if (property === 'rpc') return async (name: string, args: Record<string, any>) => {
        if (plan.loseReply && name === 'remove_account_media_asset' && !lostReply) {
          const expected = args.p_expected;
          for (const patch of [
            { p_token: randomUUID() }, { p_actor: bystander }, { p_generation: randomUUID() },
            { p_expected: { ...expected, version: expected.version + 1 } },
            { p_expected: { ...expected, storage_path: 'unrelated/path' } },
          ]) refused.push(Boolean((await db.client.rpc(name, { ...args, ...patch })).error));
          const commit = await db.client.rpc(name, args);
          if (commit.error) return commit;
          lostReply = true;
          refused.push(Boolean((await db.client.rpc(name, args)).error));
          throw new Error('Synthetic reply lost after the asset and count committed');
        }
        if (name === 'prepare_account_auth_deletion' || name === 'finish_account_deletion_attempt' && args.p_success === false) {
          beforeFinalWrite.push((await receipt()).deleted_counts.media_assets ?? 0);
          sent.push({ name, args: structuredClone(args) });
        }
        return db.client.rpc(name, args);
      };
      if (property === 'storage') return { getBucket: async (id: string) => ({ data: { id, public: false }, error: null }), from: (bucket: string) => ({
        list: async () => ({ data: [], error: null }),
        info: async (given: string) => { const path = storedKey(given); return objects.has(path) ? { data: { id: randomUUID(), version: 'synthetic', bucketId: bucket, name: path, size: 100 }, error: null }
          : { data: null, error: OBJECT_MISSING }; },
        remove: async (paths: string[]) => { for (const path of paths) { removals.push(path); objects.delete(path); } return { data: [], error: null }; },
      }) };
      return Reflect.get(target, property);
    } });

    const first = await executeAccountDeletion(client, user, opts), held = await receipt();
    assert.equal(first.ok, false);
    assert.equal(authCalls, 0);
    assert.equal(await left(user), plan.total - plan.acknowledged);
    assert.equal(held.status, 'failed');
    assert.equal(first.deletionRequestId, held.deletion_request_id);
    assert.deepEqual(sent.map(call => [call.name, call.args.p_request, call.args.p_generation, call.args.p_deleted.media_assets, call.args.p_deleted.media_events]),
      [['finish_account_deletion_attempt', held.deletion_request_id, s.generation, undefined, undefined]]);
    assert.equal(lostReply, Boolean(plan.loseReply));
    if (plan.loseReply) assert.deepEqual(refused, [true, true, true, true, true, true]);
    assert.equal(first.deletedCounts.media_assets, plan.loseReply ? undefined : plan.acknowledged);
    assert.equal(held.deleted_counts.media_assets, plan.acknowledged);
    assert.deepEqual(beforeFinalWrite, [plan.acknowledged], 'removals must already be durable before the worker finalizes');
    // Repeating the acknowledged delivery cannot add the same delta again.
    assert.equal(await rpc(sent[0]!.name, sent[0]!.args), false);
    assert.deepEqual(await receipt(), held);

    interrupt = false;
    const retry = await executeAccountDeletion(client, user, opts), final = await receipt();
    assert.equal(retry.ok, true, JSON.stringify(retry.steps.filter(step => !step.ok)));
    assert.equal(retry.deletionRequestId, first.deletionRequestId);
    assert.equal(authCalls, 1);
    assert.deepEqual(sent.slice(1).map(call => [call.name, call.args.p_request, call.args.p_generation, call.args.p_deleted.media_assets, call.args.p_deleted.media_events]),
      [['prepare_account_auth_deletion', held.deletion_request_id, s.generation, undefined, undefined]]);
    assert.equal(retry.deletedCounts.media_assets, plan.total - plan.acknowledged);
    assert.deepEqual(beforeFinalWrite, [plan.acknowledged, plan.total]);
    assert.notEqual(sent[1]!.args.p_token, sent[0]!.args.p_token);
    assert.equal(final.status, 'completed');
    assert.equal(final.deletion_request_id, held.deletion_request_id);
    assert.equal(final.deleted_counts.media_assets, plan.total);
    for (const call of sent) assert.equal(await rpc(call.name, call.args), false);
    assert.deepEqual(await receipt(), final);
    assert.equal(removals.length, plan.total);
    assert.equal(new Set(removals).size, plan.total, 'no object is dispatched for removal twice');
    assert.equal(await left(user), 0); assert.equal(await left(bystander), 1);
  });
  it('applies each acknowledged cleanup delta once, only to its original attempt', async () => {
    const s = await source(), c = await claim(s);
    const common = { p_request:c.requestId, p_actor:admin, p_generation:s.generation,
      p_policy:'synthetic-policy', p_worker:'synthetic-worker' };
    const partial = { ...common, p_token:c.token, p_success:false,
      p_deleted:{media_events:2,media_assets:4,posts:1}, p_tombstoned:{posts:3} };
    const finish = (patch = {}) => rpc('finish_account_deletion_attempt', { ...partial, ...patch });
    for (const patch of [{p_generation:randomUUID()}, {p_actor:randomUUID()}, {p_token:randomUUID()}, {p_success:true}]) {
      assert.equal(await finish(patch), false);
    }
    for (const invalid of [{posts:-1}, {posts:1.5}, {posts:'1'}, {subject:1}, {posts:9007199254740992}]) {
      const result = await db.client.rpc('finish_account_deletion_attempt', {...partial,p_deleted:invalid});
      assert.ok(result.error);
    }
    const read = async () => db.query(`SELECT status,retry_count,deleted_counts,tombstoned_counts
      FROM user_deletion_requests WHERE recovery_generation='${s.generation}'`);
    assert.deepEqual(await read(), [{status:'executing',retry_count:0,deleted_counts:{},tombstoned_counts:{}}]);
    assert.equal(await finish(), true);
    assert.equal(await finish(), false);
    assert.deepEqual(await read(), [{status:'failed',retry_count:1,deleted_counts:partial.p_deleted,tombstoned_counts:partial.p_tombstoned}]);
    const next = await claim(s);
    assert.equal(next.requestId, c.requestId);
    assert.notEqual(next.token, c.token);
    assert.equal(await finish(), false);
    const nextCounts = { ...common, p_token:next.token, p_deleted:{media_events:0,posts:2},p_tombstoned:{posts:1} };
    assert.equal(await rpc('prepare_account_auth_deletion',{...nextCounts,p_token:c.token}), false);
    assert.equal(await rpc('prepare_account_auth_deletion',nextCounts), true);
    assert.equal(await rpc('prepare_account_auth_deletion',nextCounts), false);
    assert.equal(await finish({p_token:next.token}), false);
    assert.deepEqual(await read(), [{status:'executing',retry_count:1,
      deleted_counts:{media_events:2,media_assets:4,posts:3},tombstoned_counts:{posts:4}}]);
  });

  it('commits a bounded media event batch only under the current claim and rolls back on a receipt error', async () => {
    assert.equal(await rpc('account_deletion_terminal_ready', { p_protocol: 4 }), true);
    assert.equal(await rpc('account_deletion_terminal_ready', { p_protocol: 3 }), false);
    assert.equal(await rpc('account_deletion_terminal_ready', { p_protocol: 2 }), false);
    const user = (await db.seedUser('receipt-fence-owner')).id;
    await db.exec(`INSERT INTO media_events(event_type,payload) VALUES ('impression',jsonb_build_object('viewer_id','${user}'::text))`);
    const request = await rpc('request_recoverable_account_deletion', { p_user: user });
    const s = { user, generation: String(request.generation) }, c = await claim(s);
    const common = { p_request: c.requestId, p_token: c.token, p_generation: s.generation, p_policy: 'fixture', p_worker: 'fixture' };
    const args = { ...common, p_actor: user, p_admin: admin, p_limit: 500 };
    const erase = (patch = {}) => db.client.rpc('erase_media_events_for_actor', { ...args, ...patch });
    const counts = () => db.query(`SELECT deleted_counts,
      (SELECT count(*)::int FROM media_events WHERE payload->>'viewer_id'='${user}') remaining,
      (SELECT count(*)::int FROM media_event_erasure_fences WHERE user_id='${user}') fences
      FROM user_deletion_requests WHERE deletion_request_id='${c.requestId}'`);
    for (const patch of [{p_admin:user},{p_generation:randomUUID()},{p_request:randomUUID()},{p_token:randomUUID()},
      {p_actor:admin},{p_worker:''},{p_policy:' '}]) assert.ok((await erase(patch)).error);
    assert.deepEqual(await counts(), [{deleted_counts:{}, remaining:1, fences:0}]);
    const seed = (count: number) => db.exec(`UPDATE user_deletion_requests SET deleted_counts=jsonb_build_object('media_events',${count})
      WHERE deletion_request_id='${c.requestId}'`);
    await seed(Number.MAX_SAFE_INTEGER);
    assert.match((await erase()).error?.message ?? '', /deletion count overflow/);
    assert.deepEqual(await counts(), [{deleted_counts:{media_events:Number.MAX_SAFE_INTEGER}, remaining:1, fences:0}]);
    await seed(0);
    assert.deepEqual(await rpc('erase_media_events_for_actor', args), {deleted:1,more:false});
    assert.deepEqual(await rpc('erase_media_events_for_actor', args), {deleted:0,more:false});
    assert.equal(await rpc('finish_account_deletion_attempt', { ...common, p_actor:admin, p_success:false, p_deleted:{}, p_tombstoned:{} }), true);
    assert.ok((await erase()).error);
    const next = await claim(s);
    assert.ok((await erase()).error);
    assert.equal(await rpc('prepare_account_auth_deletion', { ...common, p_token:next.token, p_actor:admin, p_deleted:{}, p_tombstoned:{} }), true);
    assert.ok((await erase({p_token:next.token})).error);
    assert.deepEqual(await counts(), [{deleted_counts:{media_events:1}, remaining:0, fences:1}]);
  });

  it('refuses before claiming when the media receipt writer is absent', async () => {
    const s = await source(), before = await state(s.user);
    const signature = '(uuid,jsonb,uuid,uuid,uuid,uuid,text,text)';
    await db.exec(`ALTER FUNCTION public.remove_account_media_asset${signature} RENAME TO test_missing_media_receipt`);
    try {
      const result = await executeAccountDeletion(executionClient(s.user), s.user, {
        actorId:admin, generation:s.generation, reason:'Synthetic incomplete media rollout',
      });
      assert.equal(result.ok, false);
      assert.deepEqual(result.steps.map(step => step.step), ['authorize_permanent_deletion']);
      assert.deepEqual(await state(s.user), before);
    } finally {
      await db.exec(`ALTER FUNCTION public.test_missing_media_receipt${signature} RENAME TO remove_account_media_asset`);
    }
  });

  it('refuses before claiming when the partial receipt writer is absent', async () => {
    const s = await source(), before = await state(s.user);
    const signature = '(uuid,uuid,boolean,uuid,uuid,jsonb,jsonb,text,text)';
    await db.exec(`ALTER FUNCTION public.finish_account_deletion_attempt${signature} RENAME TO test_missing_partial_finish`);
    try {
      const outcome = await executeAccountDeletion(executionClient(s.user), s.user, {
        actorId:admin, generation:s.generation, reason:'Synthetic partial receipt rollout',
      });
      assert.equal(outcome.ok, false);
      assert.deepEqual(outcome.steps.map(step => step.step), ['authorize_permanent_deletion']);
      assert.deepEqual(await state(s.user), before);
    } finally {
      await db.exec(`ALTER FUNCTION public.test_missing_partial_finish${signature} RENAME TO finish_account_deletion_attempt`);
    }
  });
  it('old API claim signatures and unsupported protocols cannot begin erasure', async () => {
    const s=await source(), before=await state(s.user);
    const args={p_actor:admin,p_user:s.user,p_generation:s.generation,p_token:randomUUID(),p_reason:'Synthetic old client'};
    assert.deepEqual(await rpc('claim_account_permanent_deletion',args),{ok:false,error:'deletion_protocol_required'});
    assert.deepEqual(await rpc('claim_account_permanent_deletion',{...args,p_protocol:2}),{ok:false,error:'deletion_protocol_required'});
    assert.deepEqual(await state(s.user),before);
  });
  it('partial terminal-schema rollout refuses before the claim or any account erase', async () => {
    const s = await source(), before = await state(s.user);
    await db.exec('ALTER FUNCTION public.account_deletion_terminal_ready() RENAME TO test_missing_terminal_ready');
    try {
      const result=await executeAccountDeletion(executionClient(s.user),s.user,{actorId:admin,generation:s.generation,reason:'Synthetic partial rollout'});
      assert.equal(result.ok,false); assert.deepEqual(await state(s.user),before);
      assert.equal((await db.query(`SELECT id FROM auth.users WHERE id='${s.user}'`)).length,1);
      assert.deepEqual(result.steps.map(step=>step.step),['authorize_permanent_deletion']);
    } finally {await db.exec('ALTER FUNCTION public.test_missing_terminal_ready() RENAME TO account_deletion_terminal_ready');}
    assert.equal(await rpc('account_deletion_terminal_ready',{}),true);
  });
  it('the actual permanent-deletion executor commits a terminal receipt and erases the sign-in identity', async () => {
    const s = await source();
    const client = executionClient(s.user);
    const result = await executeAccountDeletion(client, s.user, { actorId: admin, generation: s.generation, reason: 'Synthetic explicit permanent deletion' });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(await db.query(`SELECT id FROM auth.users WHERE id='${s.user}'`), []);
    assert.deepEqual(await db.query(`SELECT account_status FROM profiles WHERE id='${s.user}'`), [], 'canonical auth deletion cascades the profile');
    assert.deepEqual(await db.query(`SELECT status,user_id FROM user_deletion_requests WHERE recovery_generation='${s.generation}'`), [{ status: 'completed', user_id: null }]);
    assert.equal((await restore(s, admin)).ok, false);
  });
  it('an unconfirmed Auth response retains the dispatch claim and cannot authorize a retry', async () => {
    const s = await source(), options = { actorId: admin, generation: s.generation, reason: 'Synthetic administrator-approved erasure' };
    let dispatches = 0;
    const underlying = executionClient(s.user, 'synthetic unknown Auth outcome');
    const client = new Proxy(underlying, { get(target, property) {
      if (property === 'auth') return { admin: { deleteUser: async (id: string) => { dispatches++; return underlying.auth.admin.deleteUser(id); } } };
      return Reflect.get(target, property);
    } });
    const failed = await executeAccountDeletion(client, s.user, options); assert.equal(failed.ok, false);
    const request = (await state(s.user))[0]!; assert.equal(request.status, 'executing'); assert.ok(request.execution_token);
    assert.equal((await restore(s, admin)).error, 'permanent_deletion_started');
    assert.equal((await executeAccountDeletion(client, s.user, options)).ok, false); assert.equal(dispatches, 1);
    const receipt = (await db.query(`SELECT deletion_request_id,execution_subject_id FROM user_deletion_requests WHERE recovery_generation='${s.generation}'`))[0]!;
    assert.equal(receipt.execution_subject_id, s.user);
    assert.deepEqual(await reconcileAccountDeletion(db.client, String(receipt.deletion_request_id), options), { ok: false, error: 'auth_deletion_unsettled' });
    assert.equal(await rpc('finish_account_deletion_attempt', { p_request: receipt.deletion_request_id, p_token: request.execution_token, p_success: false }), false);
    assert.equal((await state(s.user))[0]!.status, 'executing');
  });
  it('a lost Auth acknowledgement settles the exact receipt from absence without another erase', async () => {
    const s = await source(), options = { actorId: admin, generation: s.generation, reason: 'Synthetic lost Auth response' };
    let dispatches = 0;
    const underlying = executionClient(s.user);
    const client = new Proxy(underlying, { get(target, property) {
      if (property === 'auth') return { admin: { deleteUser: async (id: string) => { dispatches++; await underlying.auth.admin.deleteUser(id); throw new Error('Synthetic lost Auth acknowledgement'); } } };
      return Reflect.get(target, property);
    } });
    const outcome = await executeAccountDeletion(client, s.user, options); assert.equal(outcome.ok, true, JSON.stringify(outcome)); assert.equal(dispatches, 1);
    const [receipt] = await db.query(`SELECT deletion_request_id,status,user_id,execution_subject_id FROM user_deletion_requests WHERE recovery_generation='${s.generation}'`);
    assert.equal(receipt!.status, 'completed'); assert.equal(receipt!.user_id, null); assert.equal(receipt!.execution_subject_id, null);
    assert.deepEqual(await reconcileAccountDeletion(db.client, String(receipt!.deletion_request_id), options), { ok: true, completed: true, alreadyCompleted: true });
    assert.equal(dispatches, 1);
  });
  it('lost dispatch preparation acknowledgement stays held and never sends Auth deletion', async () => {
    const s = await source(), underlying = executionClient(s.user); let dispatches = 0;
    const client = new Proxy(underlying, { get(target, property) {
      if (property === 'auth') return { admin: { deleteUser: async () => { dispatches++; throw new Error('Must not dispatch'); } } };
      if (property === 'rpc') return async (name: string, args: Record<string, unknown>) => { const result = await db.client.rpc(name,args); if (name === 'prepare_account_auth_deletion') throw new Error('Synthetic lost dispatch receipt'); return result; };
      return Reflect.get(target, property);
    } });
    const result = await executeAccountDeletion(client, s.user, { actorId: admin, generation: s.generation, reason: 'Synthetic dispatch acknowledgement loss' });
    assert.equal(result.ok, false); assert.equal(dispatches, 0); assert.equal((await state(s.user))[0]!.status, 'executing'); assert.equal((await claim(s)).ok, false);
  });
  it('admin result reconciliation addresses a receipt after the profile FK is erased and records one audit', async () => {
    const s = await source(), underlying = executionClient(s.user); let dispatches = 0;
    const client = new Proxy(underlying, { get(target, property) {
      if (property === 'auth') return { admin: { deleteUser: async (id: string) => { dispatches++; return underlying.auth.admin.deleteUser(id); } } };
      if (property === 'rpc') return async (name: string, args: Record<string, unknown>) => name === 'settle_account_auth_deletion' ? { data: null, error: { message: 'Synthetic completion unavailable' } } : db.client.rpc(name,args);
      return Reflect.get(target, property);
    } });
    const result = await executeAccountDeletion(client, s.user, { actorId: admin, generation: s.generation, reason: 'Synthetic interruption after Auth erase' }); assert.equal(result.ok,false);
    const [receipt] = await db.query(`SELECT deletion_request_id,status,user_id,execution_subject_id,execution_token FROM user_deletion_requests WHERE recovery_generation='${s.generation}'`);
    assert.equal(receipt!.status,'executing'); assert.equal(receipt!.user_id,null); assert.equal(receipt!.execution_subject_id,s.user);
    const path = `/admin/deletion-requests/${receipt!.deletion_request_id}/reconcile`, body = { generation: s.generation, reason: 'Verify interrupted deletion result' };
    const listed = await http('GET','/admin/deletion-requests',adminToken);
    const row = (listed.body.requests as unknown as Record<string,unknown>[]).find(row=>row.deletion_request_id===receipt!.deletion_request_id)!;
    assert.equal(row.can_reconcile,true); assert.equal(row.user_id,null); assert.equal(row.execution_subject_id,undefined); assert.equal(row.execution_token,undefined);
    assert.equal((await http('POST',path,adminToken,{...body,generation:randomUUID()})).status,409);
    const ordinary = await db.seedUser('nonadmin-reconciler'); assert.equal((await http('POST',path,ordinary.token,body)).status,403);
    assert.equal((await http('POST',path,adminToken,body)).status,200); assert.equal((await http('POST',path,adminToken,body)).status,200);
    assert.equal(dispatches,1);
    const audits = await db.query(`SELECT metadata FROM moderation_actions WHERE action_type='account_permanent_deletion_reconciled' AND metadata->>'deletion_request_id'='${receipt!.deletion_request_id}'`);
    assert.equal(audits.length,1); assert.equal(JSON.stringify(audits).includes(s.user),false);
  });
  it('a lost completion acknowledgement is reconciled without another Auth call or audit', async () => {
    const s = await source(), underlying = executionClient(s.user); let dispatches = 0;
    const options = { actorId: admin, generation: s.generation, reason: 'Synthetic lost completion acknowledgement' };
    const client = new Proxy(underlying, { get(target,property) {
      if (property === 'auth') return {admin:{deleteUser:async(id:string)=>{dispatches++;return underlying.auth.admin.deleteUser(id);}}};
      if (property === 'rpc') return async(name:string,args:Record<string,unknown>)=>{ const result=await db.client.rpc(name,args); if(name==='settle_account_auth_deletion'||name==='finish_account_deletion_attempt') throw new Error('Synthetic lost completion acknowledgement'); return result; };
      return Reflect.get(target,property);
    } });
    const result=await executeAccountDeletion(client,s.user,options); assert.equal(result.ok,false); assert.equal(dispatches,1);
    const [receipt]=await db.query(`SELECT deletion_request_id,status,execution_subject_id FROM user_deletion_requests WHERE recovery_generation='${s.generation}'`);
    assert.equal(receipt!.status,'completed'); assert.equal(receipt!.execution_subject_id,null);
    assert.deepEqual(await reconcileAccountDeletion(db.client,String(receipt!.deletion_request_id),options),{ok:true,completed:true,alreadyCompleted:true});
    assert.deepEqual(await db.query(`SELECT count(*)::int AS count FROM moderation_actions WHERE action_type='account_permanent_deletion_reconciled' AND metadata->>'deletion_request_id'='${receipt!.deletion_request_id}'`),[{count:1}]);
  });
  async function terminalReceipt() {
    const s = await source(), c = await claim(s);
    const args = { p_actor: admin, p_request: c.requestId, p_token: c.token, p_generation: s.generation,
      p_deleted: {}, p_tombstoned: {}, p_policy: 'synthetic-policy', p_worker: 'synthetic-worker' };
    assert.equal(await rpc('prepare_account_auth_deletion',args),true);
    return { ...s, c, args, options: { actorId: admin, generation: s.generation, reason: 'Verify terminal result' } };
  }
  it('terminal completion and its anonymous audit roll back together; other actions still require a target', async () => {
    const s = await terminalReceipt(); await db.exec(`DELETE FROM auth.users WHERE id='${s.user}'`);
    await assert.rejects(db.exec(`INSERT INTO moderation_actions(target_user_id,performed_by,action_type,reason) VALUES(NULL,'${admin}','permanent_ban','Must refuse')`),/moderation_actions_terminal_target/);
    await db.exec(`CREATE FUNCTION public.test_terminal_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action_type='account_permanent_deletion_reconciled' THEN RAISE EXCEPTION 'synthetic terminal audit failure'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER test_terminal_audit_failure BEFORE INSERT ON moderation_actions FOR EACH ROW EXECUTE FUNCTION public.test_terminal_audit_failure()`);
    try {
      assert.equal((await reconcileAccountDeletion(db.client,s.c.requestId,s.options)).ok,false);
      assert.deepEqual(await db.query(`SELECT status,execution_subject_id FROM user_deletion_requests WHERE deletion_request_id='${s.c.requestId}'`),[{status:'executing',execution_subject_id:s.user}]);
    } finally { await db.exec('DROP TRIGGER test_terminal_audit_failure ON moderation_actions; DROP FUNCTION public.test_terminal_audit_failure()'); }
    assert.equal((await reconcileAccountDeletion(db.client,s.c.requestId,s.options)).ok,true);
  });
  it('terminal reconciliation requires current admin authority and rejects an unfenced legacy receipt', async () => {
    const s = await terminalReceipt(); await db.exec(`DELETE FROM auth.users WHERE id='${s.user}'; UPDATE profiles SET role='user' WHERE id='${admin}'`);
    try { assert.deepEqual(await reconcileAccountDeletion(db.client,s.c.requestId,s.options),{ok:false,error:'admin_reconciliation_required'}); }
    finally { await db.exec(`UPDATE profiles SET role='admin' WHERE id='${admin}'`); }
    assert.equal((await reconcileAccountDeletion(db.client,s.c.requestId,s.options)).ok,true);
    const legacy = await source(), c = await claim(legacy);
    await db.exec(`DELETE FROM auth.users WHERE id='${legacy.user}'`);
    assert.deepEqual(await reconcileAccountDeletion(db.client,c.requestId,{...s.options,generation:legacy.generation}),{ok:false,error:'terminal_dispatch_unverified'});
    for (const role of ['anon','authenticated']) for (const fn of ['prepare_account_auth_deletion(uuid,uuid,uuid,uuid,jsonb,jsonb,text,text)','settle_account_auth_deletion(uuid,uuid,uuid,text)']) {
      assert.deepEqual(await db.query(`SELECT has_function_privilege('${role}','public.${fn}','EXECUTE') AS allowed`),[{allowed:false}]);
    }
  });
  it('a terminal fence never expires into another dispatch; a late Auth commit can then settle', async () => {
    const s = await terminalReceipt();
    await db.exec(`UPDATE user_deletion_requests SET execution_started_at=clock_timestamp()-interval '2 years' WHERE deletion_request_id='${s.c.requestId}'`);
    assert.equal(await rpc('prepare_account_auth_deletion',s.args),false); assert.equal((await claim(s)).ok,false);
    assert.deepEqual(await reconcileAccountDeletion(db.client,s.c.requestId,s.options),{ok:false,error:'auth_deletion_unsettled'});
    await db.exec(`DELETE FROM auth.users WHERE id='${s.user}'`);
    assert.equal((await reconcileAccountDeletion(db.client,s.c.requestId,s.options)).ok,true);
  });
  it('two independent terminal reconciliation sessions complete once and preserve one audit', { timeout: 25_000 }, async () => {
    const s = await terminalReceipt(); await db.exec(`DELETE FROM auth.users WHERE id='${s.user}'`);
    const a = new Client({connectionString:db.databaseUrl!}), b = new Client({connectionString:db.databaseUrl!}); sessions.push(a,b); await Promise.all([a.connect(),b.connect()]);
    const sql = `SELECT public.settle_account_auth_deletion('${admin}','${s.c.requestId}','${s.generation}','Concurrent result verification') AS result`;
    const results = await Promise.all([a.query(sql),b.query(sql)]);
    assert.deepEqual(results.map(r=>r.rows[0].result.alreadyCompleted).sort(),[false,true]);
    assert.deepEqual(await db.query(`SELECT count(*)::int AS count FROM moderation_actions WHERE action_type='account_permanent_deletion_reconciled' AND metadata->>'deletion_request_id'='${s.c.requestId}'`),[{count:1}]);
  });
  for (const winner of ['restore', 'delete'] as const) it(`${winner} commits first and the other independent session refuses`, { skip: !process.env.LOCAL_DB_URL, timeout: 25_000 }, async () => {
    const s = await source(); const a = new Client({ connectionString: db.databaseUrl! }), b = new Client({ connectionString: db.databaseUrl! }); sessions.push(a, b); await Promise.all([a.connect(), b.connect()]);
    const pidA = Number((await a.query('SELECT pg_backend_pid() AS pid')).rows[0].pid), pidB = Number((await b.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
    const restoreSql = `SELECT public.recover_deleted_account('${admin}','${s.user}','${s.generation}','concurrent proof') AS result`;
    const claimSql = `SELECT public.claim_account_permanent_deletion('${admin}','${s.user}','${s.generation}','${randomUUID()}','concurrent proof',1) AS result`;
    let pending: Promise<QueryResult> | undefined;
    try {
      await a.query("BEGIN; SET LOCAL ROLE service_role; SET LOCAL statement_timeout='10s'");
      assert.equal((await a.query(winner === 'restore' ? restoreSql : claimSql)).rows[0].result.ok, true);
      await b.query("SET ROLE service_role; SET statement_timeout='10s'"); pending = b.query(winner === 'restore' ? claimSql : restoreSql); void pending.catch(() => {});
      let waited = false;
      for (let n = 0; n < 100; n++) { if ((await db.query<{ blocked: boolean }>(`SELECT ${pidA}=ANY(pg_blocking_pids(${pidB})) AS blocked`))[0].blocked) { waited = true; break; } await new Promise(r => setTimeout(r, 20)); }
      assert.equal(waited, true, 'independent backend must actually wait on the authority transaction');
      await a.query('COMMIT'); const result = await pending; assert.equal((result as any).rows[0].result.ok, false);
    } finally { await a.query('ROLLBACK'); await pending?.catch(() => {}); }
  });
});
