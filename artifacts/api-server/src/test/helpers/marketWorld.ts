/** For the database tests of the five countries: a throwaway copy of the real schema with the proposals installed, the real
 * client of the server on it, and SYNTHETIC proofs. The proofs exist in the copy only, which is dropped afterwards. They show
 * that the lock opens for the right key; they say nothing about a real country. */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express, { type Router } from 'express';
import type pg from 'pg';
import { _setTestClient } from '../../lib/http.js';
import { invalidateUserAuthCache } from '../../lib/hotPathCache.js';
import { _setTestServiceClient } from '../../lib/supabase.js';
import { _resetRateLimit } from '../../lib/rateLimit.js';
import type { Feature } from '../../lib/markets/requirements.js';
import { FEATURE_FLAG } from '../../lib/markets/requirements.js';
import { lit, makeBridge, type Bridge } from '../db/postgrestSqlBridge.js';
import { tableRulingsWorld, type Json } from '../db/tableRulingsWorld.js';

export const proposalFile = (name: string) => readFileSync(new URL(`../db/proposals/${name}.sql`, import.meta.url), 'utf8');
export function marketWorld(proposals: readonly string[]) {
  const world = tableRulingsWorld([]), { owner, server, witness, operator } = world;
  let http: Server | undefined; const tokens: Record<string, string> = {}, staff: Record<string, string> = { first: operator };
  const it = { bridge: undefined as unknown as Bridge, url: '', pristine: [] as string[] };
  const one = async (sql: string, values: unknown[] = []): Promise<Json | undefined> => (await witness.query(sql, values)).rows[0];
  const all = async (sql: string, values: unknown[] = []): Promise<Json[]> => (await witness.query(sql, values)).rows;

  async function open(routers: Router[]): Promise<void> {
    await world.open(); it.pristine = await world.catalog();
    // As at the provider: whatever is made there can be reached by a client until the migration says otherwise.
    for (const what of ['ALL ON TABLES', 'EXECUTE ON FUNCTIONS']) await owner.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ${what} TO anon, authenticated`);
    for (const name of proposals) await owner.query(proposalFile(name));
    it.bridge = makeBridge({
      query: async sql => (await owner.query(sql)).rows,
      async request(statements, role, claims) {
        const client = await server.connect();
        try {
          await client.query(`BEGIN; SET LOCAL ROLE ${role}; SET LOCAL TIME ZONE 'UTC'; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
          let out: any; for (const statement of statements) { out = await client.query(statement); if (Array.isArray(out)) out = out.at(-1); }
          await client.query('COMMIT'); const value = (out as pg.QueryResult)?.rows[0] ? Object.values(out.rows[0])[0] : null;
          return typeof value === 'string' ? value : JSON.stringify(value ?? null);
        } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      },
    }, { url: 'https://markets.invalid', tokens: () => tokens });
    it.bridge.client.auth.admin.updateUserById = async () => ({ data: {}, error: null });
    _setTestClient(it.bridge.client, true); _setTestServiceClient(it.bridge.client);
    for (const name of ['second', 'third']) { staff[name] = await world.person(name); await owner.query("UPDATE public.profiles SET role='admin' WHERE id=$1", [staff[name]]); }
    Object.assign(tokens, staff);
    const app = express(); app.set('trust proxy', true); app.use(express.json()); app.use((req: any, _res, next) => { req.log = { info() {}, warn() {}, error() {}, debug() {} }; next(); }); if (routers.length > 0) app.use('/api', ...routers);
    http = await new Promise<Server>(up => { const s = app.listen(0, '127.0.0.1', () => up(s)); }); it.url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/api`;
  }
  async function close(): Promise<void> { http?.close(); http?.closeAllConnections(); _setTestClient(null, false); _setTestServiceClient(null); await world.close(); }

  /** SYNTHETIC. Everything of a feature confirmed, and its command. `except`: one line that stays open. */
  async function confirm(feature: Feature, except?: { id: string; market: string }): Promise<void> {
    await owner.query(`INSERT INTO public.market_evidence(requirement_id,market,decision,document_title,document_sha256,issued_by,valid_from,valid_until)
      SELECT DISTINCT r.requirement_id,r.market,'confirmed','SYNTHETIC test document',repeat('0',64),'SYNTHETIC',(now() AT TIME ZONE 'UTC')::date-1,(now() AT TIME ZONE 'UTC')::date+30 FROM public.market_requirements r WHERE r.feature=$1 AND NOT (r.requirement_id=$2 AND r.market=$3)`, [feature, except?.id ?? '', except?.market ?? '']);
  }
  const command = (feature: Feature, what: 'activate' | 'stop' = 'activate') => owner.query("INSERT INTO public.market_activation_commands(feature,command,words) VALUES($1,$2,'SYNTHETIC command of a test')", [feature, what]);
  const flag = (feature: Feature, on: boolean) => owner.query('UPDATE public.feature_flags SET enabled=$2 WHERE flag=$1', [FEATURE_FLAG[feature], on]);
  const turnOn = async (feature: Feature) => { await confirm(feature); await command(feature); if (FEATURE_FLAG[feature]) await flag(feature, true); };

  const call = async (method: string, path: string, body?: Json, as: string | null = 'first', from?: string) => {
    const answer = await fetch(it.url + path, { method, headers: { ...(as && { authorization: `Bearer ${as}` }), ...(from && { 'x-forwarded-for': from }), 'content-type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) }), text = await answer.text();
    return { status: answer.status, body: (text ? JSON.parse(text) : null) as any };
  };
  const box = () => `someone.${randomBytes(6).toString('hex')}@example.invalid`, number = () => `+4479${Math.floor(1e7 + Math.random() * 8.9e7)}`;
  /** Somebody with a confirmed address, and a confirmed number if one is named. Signed in under their own id. */
  async function signUp({ email = box(), phone, country = 'TH', language = 'en', at = new Date(Date.now() - 60_000) }: { email?: string; phone?: string; country?: string | null; language?: string; at?: Date } = {}): Promise<string> {
    const id = randomUUID();
    await owner.query('INSERT INTO auth.users(id,email,email_confirmed_at,created_at) VALUES($1,$2,$3,$3)', [id, email, at]);
    await owner.query("INSERT INTO public.profiles(id,handle,name) VALUES($1,$2,'Synthetic') ON CONFLICT(id) DO NOTHING", [id, `s_${id.slice(0, 8)}`]);
    await owner.query('UPDATE public.profiles SET country_code=$2, preferred_language=$3 WHERE id=$1', [id, country, language]);
    if (phone) await owner.query('UPDATE public.profiles SET phone_e164=$2, phone_verified_at=now() WHERE id=$1', [id, phone]);
    tokens[id] = id; return id;
  }
  const fresh = (...ids: string[]) => { for (const id of ids) invalidateUserAuthCache(id); _resetRateLimit(); };
  return { ...world, it, staff, one, all, open, close, confirm, command, flag, turnOn, call, signUp, box, number, fresh, assert };
}
