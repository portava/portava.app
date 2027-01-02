/** Before 4059 the reports queried 3376's base table. An incomplete 4059
 * installation must never select that fallback. */
export const REQUEST_LOG_SCHEMA_SQL = `SELECT CASE
  WHEN to_regclass('public.recommendations_visible') IS NOT NULL
   AND to_regprocedure('public.discovery_request_event_cutoff()') IS NOT NULL THEN 't'
  WHEN to_regclass('public.recommendations') IS NOT NULL
   AND to_regclass('public.recommendations_visible') IS NULL
   AND NOT EXISTS (SELECT FROM public.schema_migration_ledger WHERE filename='4059_discovery_request_event_retention.sql')
   AND NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid=to_regclass('public.recommendations') AND tgname='recommendations_guard_event_insert')
   AND NOT EXISTS (SELECT FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname='discovery_request_event_cutoff')
  THEN 'legacy' ELSE 'f' END;`;

export function requestLogSource(legacy: boolean) {
  return legacy
    ? { table: "public.recommendations", cutoff: "NULL::timestamptz" }
    : { table: "public.recommendations_visible", cutoff: "public.discovery_request_event_cutoff()" };
}
