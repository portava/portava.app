/**
 * Preload for a test that runs a hosted check as its own program: `--import` this file, and the
 * script's one connection, fetch() to the Management API, is answered here. Nothing leaves this
 * computer and no real project is named: the ref and the token are placeholders.
 *
 *   STUB_PSQL_URL   each query goes to this local database through psql: a SELECT as a subquery,
 *                   anything else as it is, with PostgreSQL's own error in the refusal
 *   STUB_ANSWERS    JSON: [[text in the query, rows], ...]. The first match answers, else no rows.
 */
import { spawnSync } from "node:child_process";

const url = process.env.STUB_PSQL_URL ?? "";
const answers = JSON.parse(process.env.STUB_ANSWERS ?? "[]");
if (url && !/^postgres(ql)?:\/\/[^/]*@?(127\.0\.0\.1|localhost)[:/]/.test(url)) throw new Error("managementApiStub: only a database on this computer");

globalThis.fetch = async (target, init) => {
  if (!/^https:\/\/api\.supabase\.com\/v1\/projects\/a{20}\/database\/query$/.test(String(target))) throw new Error(`unexpected request to ${target}`);
  const { query } = JSON.parse(init.body);
  if (!url) return Response.json(answers.find(([text]) => query.includes(text))?.[1] ?? []);
  const reads = !/^\s*do\b/i.test(query);
  const r = spawnSync("psql", ["-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", url], {
    input: reads ? `SELECT coalesce(json_agg(q.*), '[]') FROM (${query}) q;` : query, encoding: "utf8", maxBuffer: 1 << 28,
  });
  return r.status === 0 ? new Response(reads ? r.stdout : "[]") : new Response(r.stderr, { status: 400 });
};
