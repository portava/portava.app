// One API process per attempt in tripContinuity.http.db.test, and the one that
// is killed in releasedAppJoinRequests.http.db.test. All inputs
// arrive over the parent test's IPC channel and refer to its local fixture.
import assert from 'node:assert/strict';
import {createClient} from '@supabase/supabase-js';
import express from 'express';
import {_setTestClient} from '../../lib/http.ts';
import {_setTestServiceClient} from '../../lib/supabase.ts';
import trips from '../../routes/trips.ts';
import requests from '../../routes/requests.ts';
import tripsExpansion from '../../routes/trips-expansion.ts';
import {assertDisposableLocalBenchmarkTarget} from '../helpers/liveWallCorpus.ts';

assert.ok(process.send, 'Requires the local invitation test harness');
// The parent names the loopback gateway it spawned. Without that name this is
// an ordinary process that can reach Supabase, so it takes the front door.
const CONFIGURED_LOCAL_ORIGIN = process.env['TRIP_INVITATION_LOCAL_ORIGIN'] ?? '';
if (CONFIGURED_LOCAL_ORIGIN.trim() === '') await import('../../lib/ciSupabaseGuard.mjs');
process.once('disconnect', () => process.exit(1));
process.once('message', ({origin,service,actor,drop}: {origin:string;service:string;actor:string;drop:boolean}) => {
  assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
  const target=assertDisposableLocalBenchmarkTarget(origin,CONFIGURED_LOCAL_ORIGIN);
  const client=createClient(target,service,{auth:{persistSession:false,autoRefreshToken:false},
    global:{fetch:(url,init)=>{
      const path=String(url).replace('/rest/v1/','/');
      assert.equal(new URL(path).origin,target);
      return fetch(path,{...init,redirect:'error'});
    }}});
  client.auth.getUser=(async(token?:string)=>({data:{user:token===actor
    ? {id:actor,app_metadata:{},user_metadata:{}}:null},error:null})) as typeof client.auth.getUser;
  _setTestClient(client,true);
  _setTestServiceClient(client);
  const app=express();
  app.use(express.json());
  app.use((req,res,next)=>{
    Object.assign(req,{log:{warn(){},error(){},debug(){},info(){}}});
    if(drop){
      const send=res.json.bind(res);
      res.json=(body:unknown)=>{
        // The mounted route has returned from the database. Exit before
        // sending any response bytes so the retry cannot use process state.
        if(res.statusCode===200) process.exit(86);
        return send(body);
      };
    }
    next();
  });
  app.use('/api',trips,requests,tripsExpansion);
  const server=app.listen(0,'127.0.0.1',()=>{
    const bound=server.address();
    assert.ok(bound && typeof bound==='object');
    process.send!({port:bound.port});
  });
});
