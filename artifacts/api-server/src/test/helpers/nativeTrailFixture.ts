import assert from 'node:assert/strict';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { VideoSegmentNativeCluster } from '../memoryVideoSegmentsPostgresFixture.js';

type Connection = { connectionString: string } | { host: string; port: number; database: string; user: string };

/** Roles the production migrations grant to. Cluster-wide, so a shared server may already hold them. */
export const RACE_ROLES_SQL = `DO $roles$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['service_role','anon','authenticated'] LOOP
    -- Parallel test files share the cluster: a concurrent creator wins, we carry on.
    BEGIN EXECUTE format('CREATE ROLE %I', r);
    EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END;
  END LOOP;
  ALTER ROLE service_role BYPASSRLS;
END $roles$;`;

/**
 * Where the race proofs run: TRIPS_RACE_DATABASE_URL names any PostgreSQL server
 * (CI's kernel-SQL service) and each fixture gets its own fresh database there;
 * TRIPS_NATIVE_RACE_BIN starts a private cluster from local binaries. Neither
 * set → null, and the race tests skip (PGlite has one session, so it cannot race).
 */
export function raceDatabaseConfigured(): boolean {
  return Boolean(process.env.TRIPS_RACE_DATABASE_URL || process.env.TRIPS_NATIVE_RACE_BIN);
}

export async function openRaceFixture() {
  if (process.env.TRIPS_RACE_DATABASE_URL) return openServerTrailFixture(process.env.TRIPS_RACE_DATABASE_URL);
  if (process.env.TRIPS_NATIVE_RACE_BIN) return openNativeTrailFixture(process.env.TRIPS_NATIVE_RACE_BIN);
  throw new Error('No race database: set TRIPS_RACE_DATABASE_URL or TRIPS_NATIVE_RACE_BIN');
}

export async function openServerTrailFixture(serverUrl: string) {
  const name = 'trail_race_' + randomBytes(6).toString('hex');
  const admin = new Client({ connectionString: serverUrl });
  await admin.connect();
  try { await admin.query(`CREATE DATABASE ${name}`); } finally { await admin.end(); }
  const url = new URL(serverUrl); url.pathname = '/' + name;
  const drop = async () => {
    const c = new Client({ connectionString: serverUrl });
    await c.connect();
    try { await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); } finally { await c.end(); }
  };
  try {
    const fixture = await connectTrailFixture({ connectionString: url.toString() }, drop);
    await fixture.exec(RACE_ROLES_SQL);
    return fixture;
  } catch (error) { await drop().catch(() => {}); throw error; }
}

export async function openNativeTrailFixture(binaryDirectory: string) {
  const cluster = new VideoSegmentNativeCluster(binaryDirectory);
  try {
    await cluster.start(false);
    return await connectTrailFixture({ host:join(cluster.root,'socket'), port:55433, database:'postgres', user:'postgres' }, () => cluster.close());
  } catch (error) { await cluster.close(); throw error; }
}

async function connectTrailFixture(connection: Connection, release: () => Promise<void>) {
  let main: Client | undefined;
  try {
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
        const target='connectionString' in connection ? connection.connectionString : connection.host;
        const result=await promisify(execFile)(process.execPath,['--import','tsx/esm',probe,target,actor,trip,request,instruction],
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
      async close(){try{await db.end();}finally{await release();}},
    };
  } catch(error){await main?.end().catch(()=>{}); throw error;}
}
