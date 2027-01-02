/**
 * requireAdmin — the single admin authorisation guard.
 *
 * WHY THIS EXISTS
 * ---------------
 * Before this file there were 30 local `requireAdmin` definitions across 30
 * route files, under four different names (requireAdmin, requireAdminGuard,
 * requireAdminCtx, requireAdminForStamps). Thirty hand-rolled copies of an
 * authorisation check is thirty chances for one to drift weaker, and one weak
 * copy is the whole door.
 *
 * They were audited before consolidation rather than after. The result matters,
 * because it is the opposite of what the count suggests:
 *
 *   - ALL 30 fail closed. Twelve did not destructure `error` from the profile
 *     lookup, which looks alarming, but supabase-js returns `data: null` on
 *     error and every one of the twelve guards on `!data` or `?.role === …`.
 *     So the missing `error` check was untidy, never exploitable.
 *   - Every variant required exactly `role === 'admin'` EXCEPT ONE.
 *   - Only one variant used a different call shape.
 *
 * The two genuine divergences are preserved deliberately below. Consolidating
 * them away would have been a silent security change in one direction or a
 * silent feature break in the other:
 *
 *   1. rentABuddyRollout.ts accepted `admin` OR `owner`. Folding it onto the
 *      common implementation would have revoked `owner` access to a working
 *      feature; folding everything onto ITS implementation would have granted
 *      `owner` admin rights across 29 other route groups. Hence `roles`.
 *   2. hiddenGems.ts used `(sc, userId) => Promise<boolean>` — it does not own
 *      the response and never sends 403; its callers do. Hence `isAdmin`.
 *
 * CONTRACT
 * --------
 * requireAdmin(req, res)      → ctx | null. Sends 403 itself when it returns
 *                               null, so callers just `if (!ctx) return;`.
 * isAdmin(sc, userId)         → boolean. Sends nothing. For call sites that
 *                               already own their response.
 *
 * Both fail closed on a query error (503: isAdmin throws), a missing profile, or a non-matching role.
 */

import { requireUser } from "./http"; import { logger } from "./logger.js";
import { getServiceClient, isPostgrestBackedClient } from "./supabase";

export type AdminRole = "admin" | "owner";

export interface AdminContext {
  /** The authenticated admin's user id. */
  userId: string;
  /** Service-role client where available, else the caller's user client. */
  sc: any;
  /** The caller's own (RLS-scoped) client. */
  client: any;
  /** The matched role — 'admin' unless the route opted into a wider set. */
  role: AdminRole;
  /** display_name ?? username ?? handle ?? null. Only populated when asked for. */
  displayName: string | null;
}

export interface RequireAdminOptions {
  /**
   * Roles accepted by this route. Defaults to ['admin'].
   * Pass ['admin','owner'] to preserve the rentABuddyRollout behaviour.
   */
  roles?: readonly AdminRole[];
  /**
   * Fetch display_name/username/handle as well. Off by default so the common
   * case selects one column. admin.ts needs it for audit-log labelling.
   */
  withDisplayName?: boolean;
}

const DEFAULT_ROLES: readonly AdminRole[] = ["admin"];

/**
 * Authorise an admin request.
 *
 * Returns null AND sends 403 when the caller is not authorised, so the caller
 * pattern is simply:
 *
 *   const ctx = await requireAdmin(req, res);
 *   if (!ctx) return;
 *
 * requireUser() has already sent 401 if there was no valid session, so a null
 * return covers both cases and the caller never needs to distinguish them.
 */
export async function requireAdmin(
  req: any,
  res: any,
  opts: RequireAdminOptions = {},
): Promise<AdminContext | null> {
  const roles = opts.roles ?? DEFAULT_ROLES;

  const auth = await requireUser(req, res);
  if (!auth) return null;
  const { client, user } = auth;

  const columns = opts.withDisplayName
    ? "role, account_status, display_name, username, handle"
    : "role, account_status";

  // Read the role through the caller's own client, not the service client:
  // the profile row is the caller's own, so RLS is not an obstacle, and using
  // the user client keeps this testable without real Supabase credentials
  // (in tests the user client IS the injected _testClient).
  const { data, error } = await client
    .from("profiles")
    .select(columns)
    .eq("id", user.id)
    .maybeSingle();

  // Fail closed on all three: query error, absent profile, unmatched role.
  //
  // A READ FAILURE IS NOT A ROLE DENIAL, and until now it was reported as one.
  // `!data` already denies on a failed read — supabase-js RESOLVES on a database
  // error with data null — so the direction was always safe. What was wrong was
  // the ANSWER: a real admin, locked out by a database outage, was told "Admin
  // role required", and nothing anywhere logged it. Six entries in
  // UNCHECKED_READS_ALLOWLIST.json described exactly this shape on the local
  // guards this one replaced ("a DB error is silently reported as that denial and
  // never logged"), and replacing them with a shared guard that does the same
  // thing would have moved the defect rather than retired it.
  //
  // So the outage case is separated: still denied, never widened, but answered as
  // what it is and logged at error level so an operator sees it.
  if (error) {
    (req.log?.error ?? logger.error).call(
      req.log?.error ? req.log : logger,
      { err: error, userId: user.id },
      "requireAdmin: profiles role read failed — denying, and this is NOT a role denial",
    );
    res.status(503).json({ error: "db_error", message: "Could not verify admin role" });
    return null;
  }

  // `error` having been handled above, `!data` now means the profile row is
  // genuinely absent, and the role check is a real answer about a real row.
  const role = (data as any)?.role;
  if (!data || !roles.includes(role)) {
    res.status(403).json({ error: "forbidden", message: "Admin role required" });
    return null;
  }
  const standing = accountStanding(data, client);
  if (standing === "unknown") {
    (req.log?.error ?? logger.error).call(
      req.log?.error ? req.log : logger, { userId: user.id }, "requireAdmin: the role was read without the account's state — denying",
    );
    res.status(503).json({ error: "db_error", message: "Could not verify admin role" });
    return null;
  }
  if (standing === "closed") {
    res.status(403).json({ error: "forbidden", message: "This administrator account is not active" });
    return null;
  }

  // Prefer the real service client in production; fall back to the user client
  // so routes stay fully testable without service credentials.
  const sc = getServiceClient() ?? client;

  const displayName: string | null = opts.withDisplayName
    ? ((data as any).display_name ?? (data as any).username ?? (data as any).handle ?? null)
    : null;

  return { userId: user.id, sc, client, role: role as AdminRole, displayName };
}

/**
 * Predicate form — answers "is this user an admin?" without owning the
 * response. For call sites that have already begun composing their own reply
 * and must not have a 403 written underneath them (hiddenGems.ts).
 *
 * Fails closed: a missing row, an unmatched role or an account that is not active returns false. A read that failed is no answer about the role: it THROWS, and the request ends with 503 instead of telling an administrator that they are none.
 */
export async function isAdmin(
  sc: any,
  userId: string,
  roles: readonly AdminRole[] = DEFAULT_ROLES,
): Promise<boolean> {
  const { data, error } = await sc
    .from("profiles")
    .select("role, account_status")
    .eq("id", userId)
    .maybeSingle();

  if (error) throw new RoleUnreadableError(error);
  return !!data && roles.includes((data as any).role) && standsActive(accountStanding(data, sc));
}

/**
 * Whether an administrator's account may act. `profiles.role` stays 'admin' when
 * an account is deactivated, waits for its deletion or is deleted, and requireUser
 * serves all three to their owner. So both forms above read `account_status` in the
 * SAME read and accept only 'active'. Banned and suspended accounts never get here
 * (requireUser). A restricted account (user_account_states) is not refused: the
 * owner decides. A route that asks for the role itself uses `isAdmin`, never a read
 * of its own (adminAccountState.test.ts finds one).
 *
 * `account_status` is NOT NULL with a
 * CHECK (active, deactivated, pending_deletion, deleted), so every other answer of
 * the database is not this column's: "unknown", and the door stays closed. Only an
 * injected test double that models the role alone reads as active, by the rule of
 * the gate in lib/accountStateGate.ts (readGateInputs).
 */
function accountStanding(row: any, client: unknown): "active" | "closed" | "unknown" {
  const status = row?.account_status;
  if (status === "active") return "active";
  if (typeof status === "string") return "closed";
  return isPostgrestBackedClient(client) ? "unknown" : "active";
}

/** Whether the caller is an administrator could not be read. The error handler answers it as requireAdmin does: 503, "Could not verify admin role" (lib/errorEnvelope.ts). */
export class RoleUnreadableError extends Error {
  readonly status = 503;
  readonly code = "db_error";
  constructor(readonly cause: unknown) { super("Could not verify admin role"); }
}
function standsActive(standing: ReturnType<typeof accountStanding>): boolean {
  if (standing === "unknown") throw new RoleUnreadableError("the role was read without the account's state");
  return standing === "active";
}
