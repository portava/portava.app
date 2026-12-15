import assert from 'node:assert/strict';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from 'pg';
import { VideoSegmentNativeCluster } from '../memoryVideoSegmentsPostgresFixture.js';

export async function openNativeTrailFixture(binaryDirectory: string) {
  const cluster = new VideoSegmentNativeCluster(binaryDirectory);
  let main: Client | undefined;
  try {
    await cluster.start(false);
    const connection = { host:join(cluster.root,'socket'), port:55433, database:'postgres', user:'postgres' };
    main = new Client(connection);
    await main.connect();
    const db = main;
    return {
      exec: async (sql:string) => { await db.query(sql); },
      query: async <T=Record<string,unknown>>(sql:string, params?: unknown[]) => ({ rows:(await db.query(sql,params)).rows as T[] }),
      async concurrent(sql:string, args:unknown[][]) {
        const sessions=args.map(()=>new Client(connection));
        try {
          await Promise.all(sessions.map(async c=>{await c.connect();await c.query('SET ROLE service_role');}));
          return await Promise.all(sessions.map(async(c,i)=>(await c.query(sql,args[i])).rows[0]));
        }finally{await Promise.allSettled(sessions.map(c=>c.end()));}
      },
      async restartedFareReader(actor:string,trip:string,request:string,instruction:string) {
        const probe=fileURLToPath(new URL('./trailFareRestartProbe.ts',import.meta.url));
        const result=await promisify(execFile)(process.execPath,['--import','tsx/esm',probe,connection.host,actor,trip,request,instruction],
          {env:{...process.env,PAYMENT_PROVIDER:'none'},timeout:15000});
        return result.stdout.trim();
      },
      async race(actor:string, device:string, trip:string, request:string, terms:Record<string,unknown>) {
        const sessions = [new Client(connection),new Client(connection)];
        try {
          await Promise.all(sessions.map(async c => { await c.connect(); await c.query('SET ROLE service_role'); }));
          const results=await Promise.all(sessions.map(c=>c.query(
            "SELECT trail_review_action($1,$2,$3,$4,'approve_payment',$5::jsonb) value",
            [actor,device,trip,request,JSON.stringify(terms)])));
          const answers=results.map(r=>r.rows[0].value);
          assert.equal(answers.filter(r=>r.revision===Number(terms.expected)+1).length,1);
          assert.equal(answers.filter(r=>r.error==='conflict').length,1);
          const journal=await db.query("SELECT action,amount FROM trail_itinerary_decisions WHERE version=$1 AND person=$2 AND revision>$3",
            [terms.version,actor,terms.expected]);
          assert.deepEqual(journal.rows.map(r=>[r.action,Number(r.amount)]),[['approve_payment',terms.amount]]);
        } finally {await Promise.allSettled(sessions.map(c=>c.end()));}
      },
      async close(){try{await db.end();}finally{await cluster.close();}},
    };
  } catch(error){await main?.end().catch(()=>{}); await cluster.close(); throw error;}
}
