/** Takes the four changes for the owner's rulings out of a copy of the database, in the reverse
 * of the order they go in. The tests of these changes begin without them, put them in and take
 * them back. Once they have numbers, the database that is copied has them already.
 *
 * Only for a copy that is dropped afterwards. Each is recognised by something only it brings. */
import { readFileSync } from 'node:fs';

const undo = (name: string) => readFileSync(new URL(`../db/${name}.sql`, import.meta.url), 'utf8');
const CHANGES: ReadonlyArray<readonly [there: string, undo: string]> = [
  ["to_regprocedure('public.account_table_doors_ready()') IS NOT NULL", 'proposals/account_table_doors.rollback'],
  ["to_regprocedure('public.account_table_rulings_ready(jsonb)') IS NOT NULL", 'proposals/account_table_rulings.rollback'],
  ["to_regprocedure('public.account_booking_records_ready()') IS NOT NULL", 'proposals/booking_records_without_person.rollback'],
  ["(SELECT md5(prosrc)='01b7ac750857772f38086e761593e9b7' FROM pg_proc WHERE oid=to_regprocedure('public.event_guard_manager_decision()'))", 'fixtures/eventManagerErasureRollbackProposal'],
];

/** `query` runs one text as the owner of the copy. */
export async function takeBackRulingChanges(query: (sql: string) => Promise<{ rows: any[] }>): Promise<void> {
  for (const [there, name] of CHANGES) if ((await query(`SELECT coalesce(${there},false) AS yes`)).rows[0]!.yes) await query(undo(name));
}
