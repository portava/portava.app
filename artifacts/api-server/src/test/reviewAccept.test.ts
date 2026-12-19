import {it,beforeEach,afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {makeWorld,killAfter,nth,ANA,BEN,REVERSED,PREVIEW,type World} from './helpers/acceptRecoveryWorld.ts';

let w:World;
beforeEach(async()=>{w=await makeWorld();});
afterEach(async()=>{await w.close();});
async function interrupted(at:string){
  const service=await w.api();
  killAfter(w,service,nth(at));
  assert.equal((await service.accept()).lost,true);
  w.gw.after=null;
}
const previews=async()=> (await w.gw.rows('messages')).filter(m=>m.body===PREVIEW).length;
for (const at of ['members:create','request:accept']) {
 it('48h retry cannot recreate a preview after interruption at '+at,async()=>{
   await interrupted(at);
   const response=await (await w.api({clockOffsetMs:48*3600000})).accept();
   console.log('48h',at,'status',response.status,'previews',await previews());
   assert.equal(response.status,200);
   assert.ok(response.body.threadId);
   assert.equal(await previews(),0);
 });
}
for (const fault of [false,true]) {
 it('deleted sender stays absent on interrupted retry with profile read failure='+fault,async()=>{
   await interrupted('members:create');
   await w.gw.sql("UPDATE profiles SET account_status='deleted' WHERE id='"+ANA+"'");
   let checked=0;
   w.gw.before=op=>{
     if(op.table==='profiles' && op.query.get('id')==='eq.'+ANA && op.query.get('select')?.includes('account_status')){
       checked++;
       if(fault)return {error:{status:503,code:'57014',message:'unavailable'}};
     }
     return undefined;
   };
   const response=await (await w.api()).accept();
   console.log('deleted sender','failure',fault,'status',response.status,'checks',checked,'previews',await previews());
   assert.equal(response.status,200);
   assert.ok(checked>=1);
   assert.equal(await previews(),0);
 });
}
for(const at of ['request:accept','members:create']){
 it('a newer refusal must withhold a missing introduction after '+at,async()=>{
   await interrupted(at);
   const now=new Date(Date.now()+1000).toISOString();
   await w.gw.insert('message_requests',{id:REVERSED,sender_id:BEN,recipient_id:ANA,status:'declined',created_at:now,responded_at:now});
   const r=await(await w.api({clockOffsetMs:10*60000})).accept();
   console.log('refusal',at,'status',r.status,'previews',await previews());
   assert.equal(r.status,400);
   assert.equal(r.body.threadId,undefined);
   assert.equal(await previews(),0);
 });
}