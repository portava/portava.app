/** Whether this server may delete an account for good. Owner, 22 December 2026.
 *
 * Off unless whoever runs the server set ACCOUNT_PERMANENT_DELETION_ENABLED to exactly `true`.
 * Anything else is off: not set, empty, `TRUE`, `1`, a space too many. It is read on
 * every attempt, before the first call to the database and again before the claim.
 *
 * It is not one of the feature flags. Those can be turned on in the app, one by one or
 * many together, and a deletion cannot be taken back. No administrator who may delete
 * an account can turn this on from there. The retired flag
 * `account_deletion_worker_enabled` is not read, whatever it says.
 *
 * It speaks for one server. Every server that reaches the same database needs its own,
 * and one with an older version does not know it.
 *
 * It stops every erasure that starts in executeAccountDeletion, also one that keeps the
 * account and one that goes on after an interruption. Asking for a deletion, recovering
 * an account, reading the report, confirming a result and closing a receipt erase
 * nothing, and go on working. */
export const ACCOUNT_DELETION_SETTING = 'ACCOUNT_PERMANENT_DELETION_ENABLED';

export function accountDeletionEnabled(env: Record<string, string | undefined> = process.env): boolean {
  try { return env[ACCOUNT_DELETION_SETTING] === 'true'; } catch { return false; } // Unreadable is off.
}

/** Not a hold on the person: nobody can be deleted here. */
export const DELETION_SWITCHED_OFF = 'Permanent deletion is switched off on this server';
