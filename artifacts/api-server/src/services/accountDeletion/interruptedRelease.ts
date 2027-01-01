/** Give back the claim of a deletion that never reported back. Owner, 27 December 2026:
 * an administrator may, 15 minutes after the attempt began, and one is enough.
 *
 * It erases nothing and starts nothing, so it also works while permanent deletion is
 * switched off (deletionSwitch.ts, which it does not read). Going on needs a new reviewed
 * attempt, and that one asks the switch. The database decides everything else in one
 * transaction (4455): who may, for which request, how long ago, and that the deletion of
 * the sign-in identity was never sent. It stores who released it and why. */
import { migrationContracts } from '../../lib/capability/v2MigrationContracts.js';

export const RELEASE_AFTER_MINUTES = 15;
/** The migration that brings the release, with its exact text. */
export const RELEASE_MIGRATION = (([filename, checksum]) => ({ filename, checksum }))(
  migrationContracts.find(([, , objects]) => objects.includes('release_interrupted_account_deletion()'))!);

/** Whether this database can release a claim. What cannot be read is not a yes. */
export async function releaseReady(sc: any): Promise<boolean> {
  try {
    const { data, error } = await sc.from('schema_migration_ledger').select('filename, checksum').eq('filename', RELEASE_MIGRATION.filename).maybeSingle();
    return !error && data?.checksum === RELEASE_MIGRATION.checksum;
  } catch { return false; }
}

const REFUSED: Record<string, string> = {
  admin_reconciliation_required: 'Only an active administrator can release this attempt, with a reason. Nothing was changed.',
  deletion_changed: 'The request changed. Refresh the list. Nothing was changed.',
  deletion_still_running: `This attempt began less than ${RELEASE_AFTER_MINUTES} minutes ago and may still be at work. Wait, then try again. Nothing was changed.`,
};

/** This database has no release: the service client did not send the call, or there is no such function. */
const ABSENT = ['SCHEMA_MISSING', 'SCHEMA_UNKNOWN', 'PGRST202', '42883'];

/** `held`: the request is as it was. `unconfirmed`: it may have been released, and the answer was lost.
 * Asking again is safe, because a claim is released once. */
export type ReleaseResult = { kind: 'released'; alreadyReleased: boolean } | { kind: 'refused'; message: string } | { kind: 'held' } | { kind: 'unconfirmed'; message: string };
export async function releaseInterruptedDeletion(sc: any, requestId: string, opts: { actorId: string; generation: string; reason: string }): Promise<ReleaseResult> {
  const unconfirmed = { kind: 'unconfirmed', message: 'The release could not be confirmed. Refresh the list before you try again.' } as const;
  try {
    const { data, error } = await sc.rpc('release_interrupted_account_deletion', { p_actor: opts.actorId, p_request: requestId, p_generation: opts.generation, p_reason: opts.reason });
    if (error) return ABSENT.includes(error.code) ? { kind: 'held' } : unconfirmed;
    if (data?.ok === true && typeof data.alreadyReleased === 'boolean') return { kind: 'released', alreadyReleased: data.alreadyReleased };
    if (data?.ok !== false) return unconfirmed;
    const message = REFUSED[String(data.error)];
    return message ? { kind: 'refused', message } : { kind: 'held' };
  } catch { return unconfirmed; }
}
