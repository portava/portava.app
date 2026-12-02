/** Before 4038 the reports queried 3376's base table. An incomplete 4038
 * installation must never select that fallback. */
export const REQUEST_LOG_SCHEMA_SQL = `SELECT CASE
  WHEN to_regclass('public.recommendations_visible') IS NOT NULL THEN 't'
  WHEN to_regclass('public.recommendations') IS NOT NULL
   AND NOT EXISTS (SELECT FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname='discovery_request_event_cutoff')
  THEN 'legacy' ELSE 'f' END;`;

export function requestLogSource(legacy: boolean) {
  return legacy
    ? { table: "public.recommendations", cutoff: "NULL::timestamptz" }
    : { table: "public.recommendations_visible", cutoff: "public.discovery_request_event_cutoff()" };
}
