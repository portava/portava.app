/**
 * Extra evidence for the named shared CI project only. See
 * docs/ci-catalog-proof.md for the independent replay and bootstrap checks.
 * No learning from the target, schema-wide exclusions or writes.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { functionIdentityKey } from "./liveVsCanonicalCore.js";
import type { LiveInventory, Model } from "./liveVsCanonicalCore.js";
import type { ExplainedEntry, LedgerKind } from "../explainedLiveObjects.js";
import type { RlsDisposition } from "../rlsDispositions.js";

type Digests = Record<string, string>;
interface Proof {
  sources: string;
  platform: Record<string, { digest: string; names: string }>;
  migrations: Digests;
  legacy: Digests;
  vector: Digests;
  replay: Digests;
  policies: Record<string,Policy>;
}
const proof: Proof = JSON.parse(readFileSync(new URL("./ciCatalogProof.json", import.meta.url), "utf8"));

// Same project identity as .github/scripts/assert-nonprod-supabase.sh.
// Do not generalize to any URL labelled "CI" or any non-production target.
export const usesCiProof = (ref: string) => ref === "hwokxgbmezheskbzskfr";
export const digest = (value: string) => createHash("sha256").update(value).digest("hex");
export function sourceFingerprint(baseline: string, migrations: Map<string, string>): string {
  let text = "20260819_baseline_structure.sql " + digest(baseline) + "\n";
  for (const name of [...migrations.keys()].sort()) text += name + " " + digest(migrations.get(name)!) + "\n";
  return digest(text);
}

type Policy = LiveInventory["policies"] extends Map<string, infer P> ? P : never;
export function policyFingerprint(p: Policy): string {
  return digest(JSON.stringify([p.cmd, p.mode, [...p.roles].sort(), p.using, p.withCheck]));
}

interface Component { ns: string; fingerprint: string; keys: string[] }
interface Definition { kind: LedgerKind; identity: string; fingerprint: string }
interface Receipt { version: string; fingerprint: string }
interface Access { name: string; protected: boolean }
export interface Snapshot {
  components: Component[];
  definitions: Definition[];
  receipts: Receipt[];
  access: Access[];
}

const platformSql = `with managed as (
  select c.*, n.nspname::text as ns, pg_get_userbyid(n.nspowner) as schema_owner,
    pg_get_userbyid(c.relowner) as owner, e.extname
  from pg_class c join pg_namespace n on n.oid=c.relnamespace
  left join pg_depend d on d.classid='pg_class'::regclass and d.objid=c.oid
    and d.deptype='e' and d.refclassid='pg_extension'::regclass
  left join pg_extension e on e.oid=d.refobjid
  where n.nspname in ('auth','storage','cron','realtime','vault','extensions','supabase_migrations')
), components as (
  select ns, 'column' as kind, format('%I.%I.%I',ns,relname,a.attname) as key,
    json_build_array(schema_owner,owner,extname,relkind,relrowsecurity,relforcerowsecurity,
      format_type(a.atttypid,a.atttypmod),a.attnotnull,pg_get_expr(d.adbin,d.adrelid),a.attgenerated,a.attidentity) as attributes
  from managed m join pg_attribute a on a.attrelid=m.oid and a.attnum>0 and not a.attisdropped
  left join pg_attrdef d on d.adrelid=m.oid and d.adnum=a.attnum
  where relkind in ('r','p','v','f')
  union all
  select ns, 'index', format('%I.%I',ns,relname),
    json_build_array(schema_owner,owner,extname,relkind,i.indisvalid,i.indisready,pg_get_indexdef(m.oid))
  from managed m join pg_index i on i.indexrelid=m.oid
)
select ns, count(*) as components,
  encode(sha256(convert_to(json_agg(json_build_array(kind,key,attributes) order by kind,key collate "C")::text,'utf8')),'hex') as fingerprint,
  json_agg(kind||':'||key order by kind,key collate "C") as keys
from components group by ns order by ns`;

// Same rendering as the qualification catalog, with public and extensions
// visible. Compare full identities before normalizing to the auditor's keys.
const definitionsSql = String.raw`with rel as (
  select c.*,n.nspname,format('%I.%I',n.nspname,c.relname) as fq
  from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where n.nspname in ('public','authz','intelligence_monitor','telegraph_crypto_private','memory_snapshot_private')
), facts(kind, identity, definition) as (
  select 'column', r.fq||'.'||quote_ident(a.attname),
         format('%s notnull=%s default=%s generated=%s identity=%s',format_type(a.atttypid,a.atttypmod),a.attnotnull,
                coalesce(pg_get_expr(d.adbin,d.adrelid),''),a.attgenerated,a.attidentity)
  from rel r join pg_attribute a on a.attrelid=r.oid and a.attnum>0 and not a.attisdropped
  left join pg_attrdef d on d.adrelid=r.oid and d.adnum=a.attnum
  where r.relkind in ('r','p','v','m','f')
  union all
  select 'constraint', r.fq||'.'||quote_ident(k.conname),pg_get_constraintdef(k.oid)||' validated='||k.convalidated
  from pg_constraint k join rel r on r.oid=k.conrelid where k.contype <> 't'
  union all
  select 'index',r.fq,pg_get_indexdef(r.oid)||' valid='||i.indisvalid
  from rel r join pg_index i on i.indexrelid=r.oid
  union all
  select 'trigger',r.fq||'.'||quote_ident(t.tgname),pg_get_triggerdef(t.oid)
  from pg_trigger t join rel r on r.oid=t.tgrelid where not t.tgisinternal and t.tgenabled='O'
  union all
  select 'function',format('public.%I(%s)',p.proname,pg_get_function_identity_arguments(p.oid)),
         pg_get_functiondef(p.oid)||E'\nowner='||pg_get_userbyid(p.proowner)
  from pg_proc p where p.pronamespace='public'::regnamespace and p.prokind in ('f','p')
  union all
  select 'relation',fq,relkind::text||relpersistence::text||E'\nowner='||pg_get_userbyid(relowner)||' options='||coalesce(array_to_string(reloptions,','),'')
  from rel where relkind='r'
)
select kind, identity, encode(sha256(convert_to(definition,'utf8')),'hex') as fingerprint
from facts where (kind,identity) in (values __REQUESTED__)
order by kind, identity`;
const accessSql = `select c.relname as name,
  c.relrowsecurity and not c.relforcerowsecurity
  and not exists (select from pg_policy where polrelid=c.oid)
  and not exists (select from pg_trigger where tgrelid=c.oid and not tgisinternal)
  and not exists (select from unnest(array['anon','authenticated']) u
    where has_table_privilege(u,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
       or has_any_column_privilege(u,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))
  and not exists (select from aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) g
    where g.grantee not in (c.relowner,'service_role'::regrole)) as protected
from pg_class c where c.relnamespace='public'::regnamespace and c.relkind='r'
  and c.relname in ('sensing_anon_projection','sensing_anon_publications')
union all
select p.proname,p.prosecdef and p.proconfig=array['search_path=""']
  and has_function_privilege('service_role',p.oid,'EXECUTE')
  and not has_function_privilege('anon',p.oid,'EXECUTE')
  and not has_function_privilege('authenticated',p.oid,'EXECUTE')
  and not exists (select from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) g
    where g.grantee not in (p.proowner,'service_role'::regrole))
from pg_proc p where p.pronamespace='public'::regnamespace
  and p.proname in ('purge_sensing_expired','sensing_publication_cas')
order by name`;
const historySql = String.raw`select version,
  encode(sha256(convert_to(array_to_string(statements,E'\n'),'utf8')),'hex') as fingerprint
from supabase_migrations.schema_migrations
where version in ('20260907024317','20260916193206','20260916193211')
  and cardinality(statements)=1`;

function split(id: string): [LedgerKind, string] {
  const i = id.indexOf(":");
  if (i < 1) throw new Error("Invalid proof identity");
  return [id.slice(0,i) as LedgerKind, id.slice(i+1)];
}

const facts = { ...proof.replay, ...proof.vector, ...proof.legacy };
export async function readCiSnapshot(query: <T>(sql: string) => Promise<T[]>): Promise<Snapshot> {
  // Only checked-in object identifiers, never database values or CLI arguments.
  const requested = Object.keys(facts).map(id => {
    const [kind, name] = split(id);
    if (!/^[a-z]+$/.test(kind) || !/^[A-Za-z0-9_., ()\[\]"]+$/.test(name)) throw new Error("Unexpected proof identity " + id);
    return "('" + kind + "','" + name + "')";
  });
  const [components, definitions, receipts, access] = await Promise.all([
    query<Component>(platformSql),
    query<Definition>(definitionsSql.replace("__REQUESTED__", requested.join(","))),
    query<Receipt>(historySql),
    query<Access>(accessSql),
  ]);
  return { components, definitions, receipts, access };
}

function check(condition: unknown, id: string): asserts condition {
  if (!condition) throw new Error("CI catalog proof missing or changed for " + id);
}
export function checkDigests(expected: Digests, rows: [string,string][]): void {
  const todo = new Map(Object.entries(expected));
  for (const [id, fingerprint] of rows) {
    check(todo.has(id) && todo.get(id) === fingerprint, id);
    todo.delete(id);
  }
  check(!todo.size, [...todo.keys()].join(", "));
}
const isolated = ["sensing_anon_projection","sensing_anon_publications"];
function confirmedComponents(snapshot: Snapshot): string[] {
  const keys: string[] = [];
  const pending = new Map(Object.entries(proof.platform));
  for (const row of snapshot.components) {
    const expected = pending.get(row.ns);
    check(expected && row.fingerprint === expected.digest &&
      digest(JSON.stringify(row.keys)) === expected.names, "platform " + row.ns);
    pending.delete(row.ns);
    keys.push(...row.keys);
  }
  check(!pending.size, "platform " + [...pending.keys()].join(", "));
  return keys;
}

function auditKey(kind: LedgerKind, identity: string): string {
  const name = identity.replace(/^public\./,"");
  if (kind !== "function") return name.toLowerCase();
  const m = /^([a-z_0-9]+)\((.*)\)$/.exec(name);
  check(m, identity);
  return functionIdentityKey(m[1],m[2]);
}

export function checkCiEvidence(ref: string, sources: string, live: LiveInventory, snapshot: Snapshot) {
  check(usesCiProof(ref), "project");
  check(Math.floor(live.pgVersionNum / 10000) === 17, "PostgreSQL major");
  check(sources === proof.sources, "baseline and migrations (repeat qualification)");
  check(!live.extensions.has("unaccent"), "unexpected extension unaccent");
  checkDigests(proof.migrations, snapshot.receipts.map(r => [r.version, r.fingerprint]));
  checkDigests(facts, snapshot.definitions.map(r => [r.kind + ":" + r.identity, r.fingerprint]));
  const required = [...isolated,"purge_sensing_expired","sensing_publication_cas"].sort();
  check(JSON.stringify(snapshot.access.map(r => r.name).sort()) === JSON.stringify(required), "access inventory");
  for (const entry of snapshot.access) check(entry.protected === true, "access " + entry.name);
  const components = confirmedComponents(snapshot);
  for (const [name, expected] of Object.entries(proof.policies)) {
    const p = live.policies.get(name);
    check(p && policyFingerprint(p) === policyFingerprint(expected), "policy " + name);
  }

  // Keep the existing inverse sweep and stale-entry tests. Only these
  // three hosted migrations have independent historical provenance.
  const additions: ExplainedEntry[] = Object.keys(proof.legacy).map(id => {
    const [kind,name] = split(id);
    const highlight = name.startsWith("public.highlights");
    return {
      kind, key: kind + ":" + auditKey(kind,name),
      provenance: "supabase_migrations.schema_migrations:" + (highlight ? "20260907024317" : "20260916193211"),
      disposition: "LEGACY_PROVENANCE",
      reason: highlight ? "Earlier CI highlights archive and expiry rule." :
        "CI publication state from 20260916193206 and its reconciliation. Client access must stay closed.",
      reviewed_on: "2026-12-29",
    };
  });
  return {
    ledger(base: readonly ExplainedEntry[]) {
      return [...base.filter(e => e.key !== "extension:unaccent"), ...additions];
    },
    extend(model: Model, dispositions: Record<string,RlsDisposition>) {
      for (const name of isolated) {
        check(!Object.hasOwn(dispositions, name), name + " already has a disposition");
        dispositions[name] = { class:"DENY_ALL_BY_DESIGN", policyCount:0,
          reason:"Historical shared CI state. RLS with no policies and no client privileges is required." };
      }
      for (const id of [...components,...Object.keys(proof.replay),...Object.keys(proof.vector)]) {
        const [kind,name] = split(id);
        const key = auditKey(kind,name);
        switch (kind) {
          case "column": model.columns.add(key); break;
          case "index": model.indexes.add(key); break;
          case "function": model.functions.add(key); break;
          case "constraint": model.constraints.add(key); break;
          case "trigger": model.triggers.add(key); break;
          default: throw new Error("Invalid supplemental evidence kind " + kind);
        }
      }
      // Only after exact, case-sensitive verification of BOTH predicates,
      // command, permissiveness and roles against the clean PG17 replay.
      for (const [name, p] of Object.entries(proof.policies)) {
        const old = model.policies.get(name);
        check(old && !old.restriction, "existing source policy " + name);
        model.policies.set(name, { using:p.using, withCheck:p.withCheck, roles:[...p.roles] });
      }
    },
  };
}
