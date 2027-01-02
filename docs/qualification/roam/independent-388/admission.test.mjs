import { test } from 'node:test';
import assert from 'node:assert/strict';
import { admission, wireKey, Unsupported, actionReply, commandGap } from './admission.mjs';
const ctx = { outing:'O', card:'reviewed', checkpoint:3, requestId:'R', bookerId:'B', party:4, stepKey:'step-5' };
test('intent survives changed terms and explicit stale checkpoints', () => {
  const request = {op:'request', checkpoint:1, party:3, key:'a1'};
  const first = admission(request,ctx);
  assert.equal(first.body.checkpoint,1);
  assert.equal(first.body.card,'reviewed');
  assert.throws(()=>admission(request,{...ctx,card:null}),Unsupported);
  assert.equal(first.body.key,admission({...request,party:5},ctx).body.key);
  assert.equal(wireKey(first.body.key),first.body.key);
  assert.notEqual(first.body.key,wireKey('a2'));
  assert.throws(()=>wireKey(''),Unsupported);
});
test('host binds the reviewed request, party and booker', () => {
  assert.deepEqual(admission({op:'approve',key:'h1'},ctx).body,
    {key:wireKey('h1'),action:'approve',checkpoint:3,requestId:'R',bookerId:'B',party:4});
  assert.throws(()=>admission({op:'offer'}, {...ctx,requestId:null}),Unsupported);
});
test('resize preserves the reviewed old size even on mismatch', () => {
  const resize = {op:'resize',confirmed:true,expect:2,party:1};
  assert.equal(admission(resize,ctx).body.expectedParty,2);
  assert.throws(()=>admission({...resize,confirmed:false},ctx),Unsupported);
});
test('read and host controls remain distinct from unsupported commands', () => {
  assert.deepEqual(admission({op:'detail'},ctx),{method:'GET',path:'/roam/outings/O'});
  assert.equal(admission({op:'set_waitlist',value:false},ctx).body.action,'disable_waitlist');
  for (const op of ['decline','cancel','link','accept_move']) assert.throws(()=>admission({op},ctx),Unsupported);
});
test('preserve unknown errors and never manufacture missing reply fields', () => {
  assert.deepEqual(actionReply(200,{outcome:'pending',checkpoint:2}),{outcome:'ok',plan_checkpoint:2});
  assert.equal(actionReply(409,{error:'key_conflict'}).reason,'key_conflict');
  assert.equal(actionReply(200,{outcome:'full'}).reason,'no_whole_party_fit');
  assert.equal(actionReply(200,{outcome:'unknown'}).reason,'unknown');
  assert.equal(actionReply(200,{outcome:'ended',action:'end'}).outcome,'ok');
  assert.equal(actionReply(200,{outcome:'ended',action:'request'}).reason,'ended');
});
test('input gaps distinguish an absent interaction from a positive one', () => {
  for (const [op,field] of [['resize','confirmed'],['accept_move','confirmed'],['show_backup','opened'],['file_backup','tapped']]) {
    assert.ok(commandGap({op}));
    assert.ok(commandGap({op,[field]:false}));
    assert.equal(commandGap({op,[field]:true}),undefined);
  }
  for (const op of ['decline','cancel']) assert.match(commandGap({op}),/No admission mapping/);
  assert.equal(commandGap({op:'withdraw'}),undefined);
});
