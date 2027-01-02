// Disposable loopback server. Only identity is synthetic. Requests run the
// release router, supabase-js and a separate PostgREST gateway.
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { resolve } from 'node:path';
const require = createRequire(resolve('package.json'));
const {origin,service} = await new Promise(resolve=>process.once('message',resolve));
const client = require('@supabase/supabase-js').createClient(origin,service,{
  auth:{persistSession:false,autoRefreshToken:false},
  global:{fetch:(input,opts)=>fetch(String(input).replace('/rest/v1/','/'),opts)},
});
client.auth.getUser = async token => ({
  data:{user:/^fixture:[0-9a-f-]{36}$/.test(token) ? {id:token.slice(8),app_metadata:{},user_metadata:{}} : null},
  error:null,
});
(await import(resolve('src/lib/http.ts')))._setTestClient(client,true);
const express = require('express');
const app = express();
app.use(express.json());
app.use((req,res,next)=>{
  req.log = { warn(){},info(){},debug(){},error(){} };
  if (req.headers['x-interrupt'] === 'before') return process.send({interrupted:'before'});
  if (req.headers['x-interrupt'] === 'after') res.json = () => {
    process.send({interrupted:'after'});
    return res;
  };
  next();
});
app.use('/api',(await import(resolve('src/routes/roamOutings.ts'))).default);
const server = app.listen(0,'127.0.0.1');
await once(server,'listening');
process.send({base:'http://127.0.0.1:'+server.address().port+'/api'});
process.on('disconnect',()=>process.exit(0));

// IPC only. Run one real inbox job. The interruption points bracket the
// provider transaction, before the worker can acknowledge its outcome.
process.on('message',async ({dispatch,interrupt})=>{
  if (!dispatch) return;
  try {
    const {dispatchRoamOffer}=await import(resolve('src/services/roam/AssistedDelivery.ts'));
    const {inboxDelivery}=await import(resolve('src/services/roam/InboxDelivery.ts'));
    const provider=inboxDelivery(client);
    const pause=()=>new Promise(()=>process.send({interrupted:interrupt}));
    const state=await dispatchRoamOffer(client,{
      lookup:provider.lookup,
      async settle(...args) {
        if (interrupt==='before') return pause();
        const result=await provider.settle(...args);
        if (interrupt==='after') return pause();
        return result;
      },
    },'app_inbox');
    process.send({state});
  } catch (e) {process.send({failure:e.message});}
});

process.on('message',async ({issue,race})=>{
  if (!issue) return;
  try {
    const {issueLastCall}=await import(resolve('src/services/roam/InboxDelivery.ts'));
    const issued=race
      ? (await Promise.all([issueLastCall(client,issue),issueLastCall(client)])).flat()
      : await issueLastCall(client,issue);
    process.send({issued});
  } catch (e) {process.send({failure:e.message});}
});
