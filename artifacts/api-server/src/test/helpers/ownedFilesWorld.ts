/**
 * An in-memory stand-in for the database and the file store, spoken to over the
 * same HTTP requests supabase-js sends. The client in front of it is the real
 * one, so a filter that is missing from a query is missing here too, and the
 * backfill script can be pointed at it over a local port.
 *
 * Only the operators these suites use are modelled. Anything else throws, so a
 * query this file cannot read fails the test instead of matching everything.
 */
import http from "node:http";
import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

type Row = Record<string, any>;

export interface OwnedFilesWorld {
  client: SupabaseClient;
  tables: Record<string, Row[]>;
  /** `<bucket>/<path>` of every stored file. */
  files: Set<string>;
  /** `<bucket>/<path>` of every file read with the client, in order. Each one is the same small picture. */
  downloads: string[];
  /** Bearer token to user id. */
  tokens: Record<string, string>;
  /** People whose account may not see any file now. */
  withoutMedia: Set<string>;
  /** Table name to the error its reads answer with. `<table> <id>`: only the reads of that one row by its id. */
  readErrors: Record<string, { code: string; message: string }>;
  /** Called with a table name before each write to it, for a write that lands in between. */
  beforeWrite: (table: string) => void;
  listen(): Promise<{ url: string; close(): Promise<void> }>;
}

/** A one-pixel PNG. */
const PICTURE = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

/** The parents a list may ask for beside its rows, `parent!inner(columns)`, with the column that names them. */
const PARENT_KEY: Record<string, string> = { memories: "memory_id", posts: "post_id", media_assets: "media_asset_id", stories: "story_id", hidden_gems: "gem_id" };

const asText = (v: unknown): string => (typeof v === "boolean" ? String(v) : String(v ?? ""));

function listOf(raw: string): string[] {
  const body = raw.slice(1, -1);
  const out: string[] = [];
  let cur = "", quoted = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (quoted && ch === "\\") { cur += body[++i] ?? ""; continue; }
    if (ch === '"') { quoted = !quoted; continue; }
    if (ch === "," && !quoted) { out.push(cur); cur = ""; continue; }
    cur += ch;
  }
  if (cur !== "") out.push(cur);
  return out;
}

function test(col: string, expr: string): (r: Row) => boolean {
  if (expr.startsWith("not.")) { const inner = test(col, expr.slice(4)); return (r) => !inner(r); }
  const dot = expr.indexOf("."), op = expr.slice(0, dot);
  const raw = expr.slice(dot + 1);
  const get = (r: Row) => col.split(/->>?|\./).reduce<any>((v, k) => v?.[k], r);
  const has = (r: Row) => get(r) !== null && get(r) !== undefined;
  switch (op) {
    case "eq": return (r) => has(r) && (Array.isArray(get(r)) ? `{${get(r).join(",")}}` : asText(get(r))) === raw; // a list is compared as PostgreSQL writes it
    case "neq": return (r) => has(r) && asText(get(r)) !== raw;
    case "is": return (r) => (raw === "null" ? !has(r) : asText(get(r)) === raw);
    case "in": { const vals = listOf(raw); return (r) => has(r) && vals.includes(asText(get(r))); }
    case "gt": return (r) => has(r) && (typeof get(r) === "number" ? get(r) > Number(raw) : asText(get(r)) > raw);
    case "gte": return (r) => has(r) && (typeof get(r) === "number" ? get(r) >= Number(raw) : asText(get(r)) >= raw);
    case "lt": return (r) => has(r) && (typeof get(r) === "number" ? get(r) < Number(raw) : asText(get(r)) < raw);
    case "lte": return (r) => has(r) && (typeof get(r) === "number" ? get(r) <= Number(raw) : asText(get(r)) <= raw);
    case "like": {
      const begins = /^([^%*]+)%$/.exec(raw);
      if (!begins) throw new Error(`ownedFilesWorld: a pattern in like on ${col} is not modelled`);
      return (r) => has(r) && asText(get(r)).startsWith(begins[1]!);
    }
    case "ilike": {
      const like = new RegExp(`^${raw.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/[%*]/g, ".*").replace(/_/g, ".")}$`, "is"); // PostgREST reads * as %
      return (r) => has(r) && like.test(asText(get(r)));
    }
    case "cs": { const vals = listOf(raw); return (r) => Array.isArray(get(r)) && vals.every((v) => get(r).includes(v)); }
    case "ov": { const vals = listOf(raw); return (r) => Array.isArray(get(r)) && vals.some((v) => get(r).includes(v)); }
    default: throw new Error(`ownedFilesWorld: operator ${op} on ${col} is not modelled`);
  }
}

function anyOf(expr: string, all = false): (r: Row) => boolean {
  const parts: string[] = [];
  let depth = 0, quoted = false, cur = "";
  for (const ch of expr.slice(1, -1)) {
    if (ch === '"') quoted = !quoted;
    if (!quoted && (ch === "(" || ch === "{")) depth++;
    if (!quoted && (ch === ")" || ch === "}")) depth--;
    if (ch === "," && depth === 0 && !quoted) { parts.push(cur); cur = ""; continue; }
    cur += ch;
  }
  parts.push(cur);
  const tests = parts.map((p) => {
    if (p.startsWith("and(")) return anyOf(p.slice(3), true);
    if (p.startsWith("or(")) return anyOf(p.slice(2));
    const dot = p.indexOf(".");
    return test(p.slice(0, dot), p.slice(dot + 1));
  });
  return (r) => (all ? tests.every((t) => t(r)) : tests.some((t) => t(r)));
}

export function ownedFilesWorld(): OwnedFilesWorld {
  const tables: Record<string, Row[]> = {};
  const files = new Set<string>();
  const tokens: Record<string, string> = {};
  const readErrors: OwnedFilesWorld["readErrors"] = {};
  const downloads: string[] = [];
  const world = { tables, files, downloads, tokens, readErrors, withoutMedia: new Set<string>(), beforeWrite: () => {} } as unknown as OwnedFilesWorld;

  const reply = (body: unknown, status = 200) =>
    new Response(body === null ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  const handle = (url: URL, method: string, headers: Record<string, string>, body: string | null): Response => {
    if (url.pathname === "/auth/v1/user") {
      const id = tokens[(headers["authorization"] ?? "").replace(/^Bearer\s+/i, "")];
      return id ? reply({ id, aud: "authenticated", role: "authenticated" }) : reply({ code: 401, msg: "invalid JWT" }, 401);
    }
    if (url.pathname.startsWith("/storage/v1/object/list/")) {
      const bucket = url.pathname.slice("/storage/v1/object/list/".length);
      const ask = JSON.parse(body ?? "{}");
      const at = `${bucket}/${ask.prefix ? `${ask.prefix}/` : ""}`;
      return reply([...files].filter((f) => f.startsWith(at)).map((f) => f.slice(at.length))
        .filter((n) => !n.includes("/") && n.startsWith(ask.search ?? "")).map((name) => ({ name })));
    }
    if (url.pathname.startsWith("/storage/v1/object/") && method === "DELETE") {
      const bucket = url.pathname.slice("/storage/v1/object/".length);
      const gone = (JSON.parse(body ?? "{}").prefixes as string[]).filter((p) => files.delete(`${bucket}/${p}`));
      return reply(gone.map((name) => ({ name })));
    }
    if (url.pathname.startsWith("/storage/v1/object/") && method === "GET") {
      const file = decodeURIComponent(url.pathname.slice("/storage/v1/object/".length));
      downloads.push(file);
      return files.has(file) ? new Response(PICTURE, { headers: { "content-type": "image/png" } }) : reply({ message: "Object not found" }, 400);
    }
    // No hosted database takes an address of any length: a list of ids that grows with the account is read in parts (lib/idParts.ts).
    if (url.pathname.startsWith("/rest/v1/") && url.pathname.length + url.search.length > LONGEST_ADDRESS) return new Response("414 Request-URI Too Large", { status: 414 });
    if (url.pathname === "/rest/v1/rpc/account_recovery_status") {
      const userId = JSON.parse(body ?? "{}").p_user;
      return reply({ userId, accountStatus: "active", mediaAccessAllowed: !world.withoutMedia.has(userId) });
    }
    if (url.pathname.startsWith("/rest/v1/rpc/")) return reply({ code: "PGRST202", message: "no such function" }, 404);

    const table = url.pathname.slice("/rest/v1/".length);
    const rows = (tables[table] ??= []);
    const prefer = headers["prefer"] ?? "";
    const filters: Array<(r: Row) => boolean> = [];
    for (const [k, v] of url.searchParams) {
      if (["select", "order", "limit", "offset", "on_conflict", "columns"].includes(k)) continue;
      filters.push(k === "or" ? anyOf(v) : k.endsWith(".or") ? ((of, any) => (r: Row) => any(r[of]))(k.slice(0, -3), anyOf(v)) : test(k, v));
    }
    // An inner join, as PostgREST makes it: a row without its parent is not in the answer, and `parent.column` can be filtered on.
    const asked = url.searchParams.get("select") ?? "*";
    const parents = [...asked.matchAll(/(\w+)!inner\(([\w,]*)\)/g)].filter(([, name]) => name! in PARENT_KEY).map(([text, name, cols]) => ({ text: text!, name: name!, cols: cols!.split(",") }));
    const joined = method === "GET" || method === "HEAD" ? parents.reduce((list, { name }) => list.flatMap((r) => {
      const parent = (tables[name] ?? []).find((p) => p.id === r[PARENT_KEY[name]!]);
      return parent ? [{ ...r, [name]: parent }] : [];
    }), rows) : rows;
    const hit = () => joined.filter((r) => filters.every((f) => f(r)));
    const answer = (out: Row[], status: number) => {
      if (!(headers["accept"] ?? "").includes("vnd.pgrst.object")) return reply(out, status);
      return out.length === 1 ? reply(out[0], status) : reply({ code: "PGRST116", message: "not one row", details: `The result contains ${out.length} rows` }, 406);
    };

    if (method === "GET" || method === "HEAD") {
      const failure = readErrors[table] ?? readErrors[`${table} ${url.searchParams.get("id")?.replace(/^eq\./, "")}`];
      if (failure) return reply(failure, 400);
      let out = hit();
      const order = url.searchParams.get("order")?.split(",")[0]?.split(".");
      if (order) {
        const key = (r: Row) => r[order[0]!] ?? null, desc = order.includes("desc");
        const nullsFirst = order.includes("nullsfirst") || (desc && !order.includes("nullslast")); // as PostgreSQL has it
        out = [...out].sort((a, b) => key(a) === null || key(b) === null
          ? (key(a) === key(b) ? 0 : (key(a) === null) === nullsFirst ? -1 : 1)
          : asText(key(a)).localeCompare(asText(key(b))) * (desc ? -1 : 1));
      }
      const found = out.length;
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const limit = url.searchParams.get("limit");
      out = out.slice(offset, limit === null ? undefined : offset + Number(limit));
      // Only the columns that were asked for come back, so a query that forgets one does not get it here either. A list with an embed or a rename is left whole.
      const only = (r: Row, cols: string[]): Row => Object.fromEntries(cols.filter((c) => c in r).map((c) => [c, r[c]]));
      const plainly = parents.reduce((text, p) => text.replace(p.text, p.name), asked);
      if (/^\w+(,\w+)*$/.test(plainly)) out = out.map((r) => ({ ...only(r, plainly.split(",")), ...Object.fromEntries(parents.map((p) => [p.name, only(r[p.name], p.cols)])) }));
      const answered = answer(out, 200);
      if (prefer.includes("count=exact")) answered.headers.set("content-range", `${out.length ? `${offset}-${offset + out.length - 1}` : "*"}/${found}`);
      return method === "HEAD" ? new Response(null, answered) : answered;
    }
    world.beforeWrite(table);
    const back = prefer.includes("return=representation");
    if (method === "POST") {
      const parsed = JSON.parse(body ?? "[]");
      const written: Row[] = [];
      const keys = url.searchParams.get("on_conflict")?.split(",") ?? [];
      for (const incoming of Array.isArray(parsed) ? parsed : [parsed]) {
        const there = keys.length ? rows.find((r) => keys.every((k) => asText(r[k]) === asText(incoming[k]))) : undefined;
        if (there && prefer.includes("resolution=ignore-duplicates")) continue;
        if (there) { Object.assign(there, incoming); written.push(there); continue; }
        const row = { id: randomUUID(), ...incoming };
        rows.push(row); written.push(row);
      }
      return back ? answer(written, 201) : reply(null, 201);
    }
    const found = hit();
    if (method === "PATCH") for (const r of found) Object.assign(r, JSON.parse(body ?? "{}"));
    else tables[table] = rows.filter((r) => !found.includes(r));
    return back ? answer(found, 200) : reply(null, 204);
  };

  const plain = (h: any): Record<string, string> => Object.fromEntries([...new Headers(h).entries()]);
  world.client = createClient("http://owned-files.invalid", "not-a-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (async (input: any, init: any = {}) =>
      handle(new URL(String(input)), String(init.method ?? "GET"), plain(init.headers), typeof init.body === "string" ? init.body : null)) as typeof fetch },
  });
  world.listen = async () => {
    const server = http.createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      try {
        const r = handle(new URL(req.url ?? "/", "http://owned-files.invalid"), req.method ?? "GET", plain(req.headers), body || null);
        res.writeHead(r.status, { "content-type": "application/json" });
        res.end(await r.text());
      } catch (err) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ code: "XX000", message: (err as Error).message }));
      }
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    return {
      url: `http://127.0.0.1:${(server.address() as any).port}`,
      close: () => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); }),
    };
  };
  return world;
}

/** The path and the filters of one database read, in characters. */
export const LONGEST_ADDRESS = 8_192;
