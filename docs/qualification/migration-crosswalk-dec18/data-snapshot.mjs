// data-snapshot.mjs: what the replay and the restore rehearsal compare rows with.
// Every row of every populated table, with clock and random values reduced to
// whether they are set: two replays never agree on those.
export function dataSnapshot({ rows, json }) {
  const counts = rows(`SELECT format('%I.%I', n.nspname, c.relname)||E'\\t'||(xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', n.nspname, c.relname), false, true, '')))[1]::text
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r','p') AND n.nspname IN ('public','authz','auth','storage','cron') AND c.relname NOT IN ('schema_migration_ledger','spatial_ref_sys');`).filter(([, n]) => Number(n) > 0);
  const out = {};
  for (const [table] of counts) {
    const volatile = new Set(json(`SELECT a.attname FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attrelid = '${table}'::regclass AND a.attnum > 0 AND NOT a.attisdropped
        AND (a.atttypid IN ('timestamptz'::regtype,'timestamp'::regtype) OR pg_get_expr(d.adbin, d.adrelid) ~ '(random|nextval|now\\(|timestamp)' OR a.attidentity <> '')`).map((r) => r.attname));
    out[table] = json(`SELECT to_jsonb(t) AS r FROM ${table} t`).map(({ r }) => JSON.stringify(Object.fromEntries(Object.keys(r).sort().map((k) => [k, r[k] === null ? null : volatile.has(k) ? '<set>' : r[k]])))).sort();
  }
  return out;
}
