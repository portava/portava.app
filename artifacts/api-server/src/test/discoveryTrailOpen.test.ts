import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient, _clearTestClient } from "../lib/http.js";
import rankEventsRouter from "../routes/rankEvents.js";
import { TRAIL_OPEN_FLAG, TRAIL_OPEN_PRIVACY_FLAG } from "../lib/discoveryTrailOpen.js";
import { makeTelemetryDb } from "./helpers/fakeDiscoveryTelemetryDb.js";

const A="a11ce000-0000-4000-8000-000000000001", B="b0b00000-0000-4000-8000-000000000002";
const T="7a000000-0000-4000-8000-000000000001", E="0f0f0f0f-1111-4222-8333-444444444444", V="0f0f0f0f-1111-4222-8333-555555555555";
const OPEN={trail_id:T,client_event_id:E,consent_version:V};
const FLAGS={ [TRAIL_OPEN_FLAG]:{enabled:true}, [TRAIL_OPEN_PRIVACY_FLAG]:{enabled:true} };
let openResult: unknown, preference: any;
let calls: Array<{name:string; params:any}>;
const app=express(); app.use(express.json()); app.use("/api",rankEventsRouter);
const server=http.createServer(app); let base="";
function install(flags:Record<string,{enabled:boolean}>, error=false) {
  calls=[];
  const rpc=(name:string)=>(params:any)=>{ calls.push({name,params}); return {data:name==="record" ? openResult : preference,error:error?{code:"42883"}:null}; };
  const db=makeTelemetryDb({ flags, users:{"alice-token":A,"bob-token":B},
    rpc:{record_discovery_trail_open:rpc("record"),discovery_trail_open_privacy:rpc("pref")} });
  _setTestClient(db.client as any,true);
}
const request=async(method:string,path:string,token="alice-token",body?:unknown)=>{
  const response=await fetch(base+path,{method,headers:{...(token?{authorization:`Bearer ${token}`}:{}),"content-type":"application/json"},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
  return {status:response.status,body:await response.json(),cache:response.headers.get("cache-control")};
};
before(async()=>{await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));base=`http://127.0.0.1:${(server.address() as any).port}/api/rank-events/trail-open`;});
after(async()=>{_clearTestClient();await new Promise<void>(r=>server.close(()=>r()));});
beforeEach(()=>{openResult="recorded"; preference={status:"ok",enabled:false,available:false,version:null,hasHistory:false}; install(FLAGS);});

describe("signed-in Trail history privacy boundary",()=>{
  it("requires both release switches and an authenticated viewer before any collection RPC",async()=>{
    const closed: Array<Record<string,{enabled:boolean}>> = [{},{[TRAIL_OPEN_FLAG]:{enabled:true}},{[TRAIL_OPEN_PRIVACY_FLAG]:{enabled:true}}];
    for(const flags of closed){
      install(flags);assert.equal((await request("POST","","alice-token",OPEN)).status,404); assert.equal(calls.length,0);
    }
    install(FLAGS); assert.equal((await request("POST","","",OPEN)).status,401);
    assert.equal((await request("PATCH","/privacy","",{enabled:true})).status,401);assert.equal(calls.length,0);
  });
  it("records the verified viewer alone, retries idempotently, refuses stale consent and hidden Trails",async()=>{
    assert.deepEqual((await request("POST","","bob-token",OPEN)).body,{ok:true,recorded:1,duplicate:false});
    assert.deepEqual(calls[0],{name:"record",params:{p_viewer:B,p_trail:T,p_event:E,p_version:V}});
    openResult="duplicate"; assert.deepEqual((await request("POST","","bob-token",OPEN)).body,{ok:true,recorded:0,duplicate:true});
    for(const state of ["disabled","paused","not_found"]){openResult=state;assert.equal((await request("POST","","alice-token",OPEN)).status,404);}
    install(FLAGS,true);assert.equal((await request("POST","","alice-token",OPEN)).status,503);
  });
  it("rejects an old client lacking a generation, a session ID, another account, and unrelated telemetry",async()=>{
    for(const body of [{trail_id:T,client_event_id:E},{...OPEN,session_id:E},{...OPEN,user_id:B},{...OPEN,dwell_ms:1000},
      {...OPEN,trail_id:"bad"},{...OPEN,schema_version:9}]){
      assert.equal((await request("POST","","alice-token",body)).status,400);
    }
    assert.equal(calls.length,0);
  });
  it("supports account-scoped read, pause and clear while rollout is closed and fails closed on unreadable consent",async()=>{
    install({}); const r=await request("GET","/privacy");assert.equal(r.status,200);assert.match(r.cache??"",/no-store/);
    assert.deepEqual(r.body,{enabled:false,available:false,version:null,hasHistory:false});
    assert.equal((await request("PATCH","/privacy","alice-token",{enabled:false})).status,200);
    assert.equal((await request("DELETE","/privacy","bob-token")).status,200);
    assert.deepEqual(calls.map(c=>c.params),[{p_viewer:A,p_operation:"get"},{p_viewer:A,p_operation:"pause"},{p_viewer:B,p_operation:"clear"}]);
    preference={status:"disabled"};assert.equal((await request("PATCH","/privacy","alice-token",{enabled:true})).status,404);
    assert.equal((await request("PATCH","/privacy","alice-token",{enabled:true,user_id:B})).status,400);
    preference={status:"ok",enabled:true,available:true,version:null,hasHistory:false};assert.equal((await request("GET","/privacy")).status,503);
  });
});
