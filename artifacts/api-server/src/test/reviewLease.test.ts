import {it,beforeEach,afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {makeWorld,killAfter,nth,PREVIEW,type World} from './helpers/acceptRecoveryWorld.ts';
let w:World;
beforeEach(async()=>{w=await makeWorld();});
afterEach(async()=>{await w.close();});
const requests=async()=> (await w.gw.rows('message_requests'))[0]!;
const previews=async()=> (await w.gw.rows('messages')).filter(m=>m.body===PREVIEW).length;
for (const step of ['request:resume','members:create']) {
  it('a second crash at '+step+' does not restart the disclosure period',async()=>{
    const api=await w.api();
    killAfter(w,api,nth('request:accept'));
    assert.equal((await api.accept()).lost,true);
    w.gw.after=null;
    const initial=(await requests()).responded_at;
    const again=await w.api({clockOffsetMs:23*3600000});
    killAfter(w,again,nth(step));
    assert.equal((await again.accept()).lost,true);
    w.gw.after=null;
    assert.equal((await requests()).responded_at,initial);
    const retry=await w.api({clockOffsetMs:25*3600000});
    const accepted=await retry.accept();
    assert.equal(accepted.status,200);
    assert.ok(accepted.body.threadId);
    assert.equal((await retry.accept()).body.threadId,accepted.body.threadId);
    assert.equal((await requests()).responded_at,initial);
    assert.equal(await previews(),0);
  });
}
