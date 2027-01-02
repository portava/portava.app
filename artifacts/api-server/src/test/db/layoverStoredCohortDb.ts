/**
 * layoverStoredCohortDb — the stored-decision cohort on a REAL database. Not a
 * test file; `layoverStoredCohortRoundTrip.db.test.ts` and the lab's
 * generator/reader processes import it.
 *
 *   - `openCohortDatabase(url)` puts the REAL supabase-js client (through
 *     postgrestSqlBridge, exactly as pressedLayoverDb does) on an EXISTING
 *     loopback database and, unlike pressedLayoverDb, never drops it on close —
 *     so a writer process can exit and a separate reader process can open the
 *     same rows afterwards. It refuses any host but loopback.
 *   - `seedCohort` inserts the spec's synthetic travellers and sessions with
 *     their stable ids.
 *   - `writeCohortDecisions` walks every session's timeline: it updates the
 *     session row for a disruption first (as an edit does), certifies with the
 *     engine it is HANDED, and stores with the writer it is HANDED — this tree's
 *     `persistDecision`, or the previous build's in its own process.
 *
 * Imports no engine module, so a previous build's process can use it too.
 */
import pg from "pg";
import { assertReusableDatabaseIdentity, reusableDatabaseName } from "./pressedSnapshot.js";
import { makeBridge, lit, type BridgeEngine, type Row } from "./postgrestSqlBridge.js";
import { pressedPostgresServer, pressedPostgresConnection } from "./pressedPostgres.js";
import { resolvedSteps, sessionIdOf, travellerIdOf, type CohortSession, type SessionFacts } from "../fixtures/layoverStoredCohortSpec.js";

const { Client, types } = pg;
types.setTypeParser(1184, (value: string) => value);
types.setTypeParser(1114, (value: string) => value);

export interface CohortDb {
  client: any;
  /** A client acting as `authenticated` with this user's sub: RLS and grants apply. */
  userClient(userId: string): any;
  databaseUrl: string;
  query<T = Row>(sql: string): Promise<T[]>;
  exec(sql: string): Promise<void>;
  tokens: Record<string, string>;
  setFlags(flags: Record<string, boolean>): Promise<void>;
  setFlag(flag: string, state: boolean | "absent", metadata?: Record<string, unknown>): Promise<void>;
  flag(flag: string): Promise<boolean | "absent">;
  seedUser(label: string): Promise<{ id: string; token: string; handle: string }>;
  /** A bearer token for an EXISTING user (a cohort traveller) in this process. */
  tokenFor(userId: string): { id: string; token: string; handle: string };
  close(): Promise<void>;
}

const prelude = (role: string, claims: Record<string, unknown>) =>
  `SET LOCAL ROLE ${role}; SET LOCAL TIME ZONE 'UTC'; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true), set_config('request.jwt.claim.role', ${lit(String(claims["role"] ?? ""))}, true), set_config('request.jwt.claim.sub', ${lit(String(claims["sub"] ?? ""))}, true);`;

/** Database names this helper creates or opens. Nothing else is touched. */
export const COHORT_DB_NAME = /^(layover_replay_[a-z0-9_]{4,40}|pressed_work_[a-f0-9]{32})$/;

/** Create `name` from the replayed pressed template on the same loopback server. */
export async function createCohortDatabase(serverUrl: string, name: string, template: string): Promise<string> {
  if (!/^layover_replay_[a-z0-9_]{4,40}$/.test(name) || !/^pressed_template_[a-f0-9]{24}$/.test(template)) throw new Error("refusing an unexpected database name");
  const admin = new Client({ connectionString: pressedPostgresConnection(pressedPostgresServer(serverUrl).toString(), "postgres") });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${name}" TEMPLATE "${template}"`);
  } finally { await admin.end(); }
  return pressedPostgresConnection(pressedPostgresServer(serverUrl).toString(), name);
}

export async function dropCohortDatabase(serverUrl: string, name: string): Promise<void> {
  if (!/^layover_replay_[a-z0-9_]{4,40}$/.test(name)) throw new Error("refusing an unexpected database name");
  const admin = new Client({ connectionString: pressedPostgresConnection(pressedPostgresServer(serverUrl).toString(), "postgres") });
  await admin.connect();
  try { await admin.query(`DROP DATABASE IF EXISTS "${name}"`); } finally { await admin.end(); }
}

/** The real supabase-js client on an existing loopback database. Closing ends the connection and keeps the data. */
export async function openCohortDatabase(url: string): Promise<CohortDb> {
  const parsed = pressedPostgresServer(url);
  const name = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  if (!COHORT_DB_NAME.test(name)) throw new Error(`openCohortDatabase opens only layover_replay_* or pressed_work_* databases, not ${JSON.stringify(name)}`);
  return connectCohort(url, name);
}

// The replay child reads the parent's fixture. The standalone writer above
// still accepts only disposable cohort names and never a reusable database.
export async function openLeasedCohortReader(url: string, parentPid: number): Promise<Pick<CohortDb, "client" | "close">> {
  const name = reusableDatabaseName(pressedPostgresServer(url));
  if (!Number.isSafeInteger(parentPid) || parentPid <= 0) throw new Error("Missing cohort lease owner");
  const { client, close } = await connectCohort(url, name, parentPid);
  return { client, close };
}

async function connectCohort(url: string, name: string, parentPid?: number): Promise<CohortDb> {
  const conn = new Client({ connectionString: url });
  await conn.connect();
  try {
    if (parentPid !== undefined) {
      await conn.query("SET default_transaction_read_only = on");
      const identity = (await conn.query(`SELECT current_database() AS name, current_user AS role,
        host(inet_server_addr()) AS host, system_identifier::text AS cluster,
        current_setting('transaction_read_only') AS readonly,
        EXISTS (SELECT FROM pg_locks
          WHERE locktype='advisory' AND pid=$1 AND granted AND mode='ExclusiveLock'
            AND database=(SELECT oid FROM pg_database WHERE datname=current_database())
            AND objsubid=1 AND ((classid::bigint << 32) | objid::bigint)=hashtext('pressed-reusable-fixture')::bigint
        ) AS leased FROM pg_control_system()`, [parentPid])).rows[0];
      assertReusableDatabaseIdentity(identity, pressedPostgresServer(url));
      if (!identity.leased || identity.readonly !== "on") throw new Error("No active parent cohort lease");
    }
    await conn.query("SET TIME ZONE 'UTC'; SET search_path=public,extensions");
  } catch (error) {
    await conn.end();
    throw error;
  }
  let tail: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = tail.then(work, work); tail = next.catch(() => {}); return next; };
  const last = (r: any) => (Array.isArray(r) ? r[r.length - 1] : r);
  const engine: BridgeEngine & { exec(sql: string): Promise<void> } = {
    query: (sql) => serial(async () => last(await conn.query(sql)).rows as Row[]),
    exec: (sql) => serial(async () => { await conn.query(sql); }),
    request: (statements, role, claims) => serial(async () => {
      await conn.query("BEGIN");
      try {
        await conn.query(prelude(role, claims));
        let result: any;
        for (const s of statements) result = last(await conn.query(s));
        await conn.query("COMMIT");
        const row = result?.rows?.[0]; const value = row ? Object.values(row)[0] : null;
        return typeof value === "string" ? value : JSON.stringify(value ?? null);
      } catch (error) { await conn.query("ROLLBACK"); throw error; }
    }),
  };
  const tokens: Record<string, string> = {};
  const host = `http://layover-replay-${process.pid}-${name.slice(-8)}.invalid`;
  const bridge = makeBridge(engine, { url: host, tokens: () => tokens });
  try { const { _markPostgrestBackedForTest } = await import("../../lib/supabase.js"); _markPostgrestBackedForTest(bridge.client); } catch { /* an older tree may not have the marker */ }
  const upsertFlag = (flag: string, on: boolean) => `INSERT INTO public.feature_flags (flag, enabled) VALUES (${lit(flag)}, ${on}) ON CONFLICT (flag) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now();`;
  return {
    client: bridge.client,
    userClient: (userId) => makeBridge(engine, { url: `${host.replace(".invalid", "")}-as-${userId.slice(0, 8)}.invalid`, tokens: () => tokens, role: "authenticated", sub: userId }).client,
    databaseUrl: url,
    query: (sql) => engine.query(sql) as any,
    exec: (sql) => engine.exec(sql),
    tokens,
    async setFlags(flags) { const names = Object.keys(flags); if (names.length) await engine.exec(names.map((f) => upsertFlag(f, flags[f] === true)).join("")); },
    async setFlag(flag, state, metadata) {
      if (state === "absent") { await engine.exec(`DELETE FROM public.feature_flags WHERE flag = ${lit(flag)}`); return; }
      await engine.exec(upsertFlag(flag, state));
      if (metadata !== undefined) await engine.exec(`UPDATE public.feature_flags SET metadata = ${lit(JSON.stringify(metadata))}::jsonb WHERE flag = ${lit(flag)}`);
    },
    async flag(flag) { const r = await engine.query(`SELECT enabled FROM public.feature_flags WHERE flag = ${lit(flag)}`); return r[0] ? Boolean(r[0]["enabled"]) : "absent"; },
    async seedUser(label) {
      const id = travellerIdOf(`route|${label}`);
      const handle = `${label.replace(/[^a-z0-9_]/gi, "_").toLowerCase()}_${id.slice(0, 8)}`;
      await engine.exec(`INSERT INTO auth.users (id, email, created_at) VALUES (${lit(id)}, ${lit(`${handle}@replay.test`)}, now()) ON CONFLICT (id) DO NOTHING;` +
        `INSERT INTO public.profiles (id, handle, name) VALUES (${lit(id)}, ${lit(handle)}, ${lit(label)}) ON CONFLICT (id) DO NOTHING;`);
      const token = `replay-token-${id}`;
      tokens[token] = id;
      return { id, token, handle };
    },
    tokenFor(userId) { const token = `replay-token-${userId}`; tokens[token] = userId; return { id: userId, token, handle: userId.slice(0, 8) }; },
    close: () => serial(async () => { await conn.end(); }),
  };
}

// ── the cohort ───────────────────────────────────────────────────────────────

const sessionColumns = (f: SessionFacts) => ({
  arrival_time: f.arrivalTime, departure_time: f.departureTime, boarding_time: f.boardingTime,
  flight_type: f.flightType, immigration_required: f.immigrationRequired, checked_bags: f.checkedBags, wants_to_leave: f.wantsToLeave,
});
const sqlValue = (v: unknown) => (v === null ? "NULL" : typeof v === "boolean" ? String(v) : lit(String(v)));

/** Insert the spec's travellers (auth.users + profiles) and sessions, with their stable ids. Idempotent. */
export async function seedCohort(db: Pick<CohortDb, "exec">, sessions: readonly CohortSession[]): Promise<void> {
  const travellers = [...new Set(sessions.map((s) => s.traveller))];
  for (const t of travellers) {
    const id = travellerIdOf(t);
    await db.exec(`INSERT INTO auth.users (id, email, created_at) VALUES (${lit(id)}, ${lit(`${t}@replay.test`)}, now()) ON CONFLICT (id) DO NOTHING;` +
      `INSERT INTO public.profiles (id, handle, name) VALUES (${lit(id)}, ${lit(t.replace(/-/g, "_"))}, ${lit(`Synthetic ${t}`)}) ON CONFLICT (id) DO NOTHING;`);
  }
  for (const s of sessions) {
    const first = resolvedSteps(s)[0]!.session;
    const cols = { id: sessionIdOf(s), user_id: travellerIdOf(s.traveller), ...sessionColumns(first), manual_iata: s.airport.iataCode, status: "active" };
    await db.exec(`INSERT INTO public.layover_sessions (${Object.keys(cols).join(", ")}) VALUES (${Object.values(cols).map(sqlValue).join(", ")}) ON CONFLICT (id) DO NOTHING;`);
  }
}

export interface StepOutcome {
  sessionKey: string;
  sessionId: string;
  userId: string;
  step: number;
  label: string;
  nowMs: number;
  /** `recorded`, `already_recorded`, `active_snapshot`, `write_unconfirmed`, or the refusal reason. */
  state: string;
  ok: boolean;
  snapshotId: string | null;
  inputHash: string;
  engineVersion: string;
  verdict: string;
  hardReturnTime: string;
  /** TRUE when this step wrote a NEW parent row (recorded / write_unconfirmed). */
  newRow: boolean;
}

export interface CohortWriter {
  /** The engine's `certifySessionFeasibility`. */
  certify(airport: unknown, session: Record<string, unknown>, opts: Record<string, unknown>): any;
  /** The build's `persistDecision`. */
  persist(client: any, userId: string, sessionId: string, record: any): Promise<any>;
}

/** Walk every timeline in order and store each decision. Never stops early: every outcome is returned. */
export async function writeCohortDecisions(db: Pick<CohortDb, "client" | "exec">, sessions: readonly CohortSession[], writer: CohortWriter): Promise<StepOutcome[]> {
  const out: StepOutcome[] = [];
  for (const s of sessions) {
    const sessionId = sessionIdOf(s), userId = travellerIdOf(s.traveller);
    let rowFacts: SessionFacts | null = null;
    for (const r of resolvedSteps(s)) {
      if (rowFacts && JSON.stringify(sessionColumns(rowFacts)) !== JSON.stringify(sessionColumns(r.session))) {
        const set = Object.entries(sessionColumns(r.session)).map(([k, v]) => `${k} = ${sqlValue(v)}`).join(", ");
        await db.exec(`UPDATE public.layover_sessions SET ${set}, updated_at = now() WHERE id = ${lit(sessionId)};`);
      }
      rowFacts = r.session;
      const record = writer.certify(r.airport, { id: sessionId, ...r.session }, {
        nowMs: r.step.nowMs, entry: r.entry, liveConditions: r.liveConditions, landsideProbe: r.landsideProbe, constraints: r.constraints,
      });
      const res = await writer.persist(db.client, userId, sessionId, record);
      const state = res.ok ? String(res.state) : String(res.reason);
      out.push({
        sessionKey: s.key, sessionId, userId, step: r.index, label: r.step.label, nowMs: r.step.nowMs,
        state, ok: Boolean(res.ok), snapshotId: res.ok ? String(res.snapshotId) : null,
        inputHash: record.inputHash, engineVersion: record.engineVersion, verdict: record.verdict,
        hardReturnTime: record.deadline.hardReturnTime.toISOString(),
        newRow: res.ok && (res.state === "recorded" || res.state === "write_unconfirmed"),
      });
    }
  }
  return out;
}
