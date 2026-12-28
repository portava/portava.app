/**
 * Owner decision D1 of 2026-12-18: where one of these PR 827 migrations is recorded, the
 * server role stays without the privilege that migration took away.
 *
 * certify:migrations asks this in stage 3, on every run and whatever the run applied, and
 * audit:schema asks it with the same query. No other check covers all four:
 * audit:shadow-append-only notices an open discovery_shadow_serves, and 4059 and 4075 check their
 * own limit again in stage 4. For 4053 and 4076 there is nothing else. A database that records none
 * of the four files is not asked for anything.
 *
 * A receipt counts whatever it proves: the row says the limit belongs here, and the catalog says
 * whether it holds. A privilege on a single column counts as open too.
 */
export const SERVER_PRIVILEGE_LIMITS = [
  ["4053_trail_audit_minimization.sql", "SELECT", "discovery_admin_audit_events"],
  ["4059_discovery_request_event_retention.sql", "SELECT", "recommendations"],
  ["4075_discovery_shadow_event_retention.sql", "SELECT", "discovery_shadow_serves"],
  ["4076_creator_booking_rate_publication.sql", "INSERT", "creator_rule_versions"],
] as const;

export interface OpenLimit { filename: string; privilege: string; tbl: string }

/** One row for each limit that is recorded and does not hold. Read-only. */
export const OPEN_LIMITS_SQL =
  "SELECT l.filename, l.privilege, l.tbl FROM (VALUES " +
  SERVER_PRIVILEGE_LIMITS.map((l) => `(${l.map((v) => `'${v}'`).join(", ")})`).join(", ") +
  ") AS l(filename, privilege, tbl) JOIN public.schema_migration_ledger r ON r.filename = l.filename " +
  "WHERE has_any_column_privilege('service_role', to_regclass('public.' || l.tbl)::oid, l.privilege) ORDER BY 1";

export function limitsVerdict(open: readonly OpenLimit[]): { ok: boolean; detail: string[] } {
  if (open.length === 0) return { ok: true, detail: ["owner decision D1: no server privilege that a recorded PR 827 migration took away is open."] };
  return {
    ok: false,
    detail: [
      `owner decision D1 of 2026-12-18 does not hold here: ${open.length} server privilege(s) are open although the migration that removes them is recorded.`,
      ...open.map((o) => `service_role has ${o.privilege} on public.${o.tbl}, which ${o.filename} takes away`),
      "Close them with a new forward migration (proposal A in docs/qualification/migration-crosswalk-dec18), or get a new owner decision.",
    ],
  };
}

/** What audit:schema ends with. A grant that must not be there fails it as a missing one does. */
export function auditExitCode(missing: number, limitsHold: boolean): 0 | 1 {
  return missing > 0 || !limitsHold ? 1 : 0;
}
