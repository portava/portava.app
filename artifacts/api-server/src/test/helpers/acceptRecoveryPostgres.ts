/**
 * acceptRecoveryPostgres — the acceptRecoveryGateway store over an ACTUAL
 * PostgreSQL. Not a test file.
 *
 * LAB_PG is the directory of a Unix socket belonging to a disposable cluster
 * the caller started. There is no default and no TCP: an unset LAB_PG means the
 * suites run on simulated storage. Each world gets its own schema, left in
 * place afterwards; nothing here drops or empties anything. The tables are the
 * synthetic ones in acceptRecoveryGateway.ts with no row security and none of
 * the product's triggers; what is real here is PostgreSQL's statements,
 * constraints, locking and row order.
 */
import { randomBytes } from "node:crypto";
import pg from "pg";
import { TABLES, ddl, type Row, type Store, type StoreError } from "./acceptRecoveryGateway.ts";

/** An instant keeps the microseconds PostgreSQL printed; node-postgres would round it to a Date. */
const types = { getTypeParser: (oid: number, format?: any) => (oid === 1184 ? (v: string) => v : pg.types.getTypeParser(oid, format)) };

export function socketDirectory(): string {
  const dir = process.env["LAB_PG"] ?? "";
  if (!dir.startsWith("/")) throw new Error("LAB_PG must be the socket directory of a disposable local cluster");
  return dir;
}

export interface PostgresStore extends Store {
  pool: pg.Pool;
  schema: string;
}

export async function openPostgres(prepare: string[] = []): Promise<PostgresStore> {
  const host = socketDirectory();
  const schema = `world_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Client({ host, user: "lab", database: "postgres" });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${schema}`);
  await admin.end();
  const pool = new pg.Pool({ host, user: "lab", database: "postgres", max: 12, types: types as any, options: `-c search_path=${schema} -c TimeZone=UTC` });
  pool.on("error", () => {});
  for (const statement of [...ddl("postgresql"), ...prepare]) await pool.query(statement);
  const sqlType = { uuid: "uuid", text: "text", timestamptz: "timestamptz", bool: "boolean", int: "integer", json: "jsonb" };
  return {
    kind: "postgresql",
    pool,
    schema,
    async run(sql, params) {
      try {
        return (await pool.query(sql, params as any[])).rows as Row[];
      } catch (e) {
        const err = e as { code?: string; message?: string; detail?: string };
        throw { code: err.code ?? "", message: err.message ?? String(e), details: err.detail } satisfies StoreError;
      }
    },
    placeholder: (i, t, c) => `$${i}::${sqlType[TABLES[t]!.columns[c]!]}`,
    encode: (t, c, v) => (v === null || v === undefined ? null : TABLES[t]!.columns[c] === "json" ? JSON.stringify(v) : v),
    decode(t, row) {
      const out: Row = {};
      // As PostgREST spells an instant: 2026-12-16T19:24:46.951+00:00.
      for (const [k, v] of Object.entries(row)) out[k] = v !== null && TABLES[t]?.columns[k] === "timestamptz" ? String(v).replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00") : v;
      return out;
    },
    async close() {
      await pool.end();
    },
  };
}
