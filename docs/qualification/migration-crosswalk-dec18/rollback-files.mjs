// rollback-files.mjs: which script takes a release migration back, and what it asks for first.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROLLBACKS = resolve(dirname(fileURLToPath(import.meta.url)), '../../../db/rollback');
const scripts = readdirSync(ROLLBACKS).filter((f) => f.endsWith('-rollback.sql'));

// Several files refuse until their writers are paused. These are the operator's confirmations,
// each only for the session of one script, on a disposable database without writers.
export const PAUSED = [
  'discovery_writers', 'event_writers', 'memory_callers', 'postcard_writers', 'group_call_writers', 'fare_writers', 'roam_delivery', 'notification_writers',
].map((group) => `SET rumazi.${group}_paused = 'on';\n`).join('');
// Only the new stamp reversals need this additional acknowledgement. Extra SET
// lines in unrelated scripts would also change the locations of recorded refusals.
export function pausesFor(script) {
  return /^2026-12-29-446[345]-/.test(script) ? PAUSED + "SET rumazi.stamp_writers_paused = 'on';\n" : PAUSED;
}
/** The Roam scripts read the switch itself. */
export const ROAM_OFF = `INSERT INTO public.feature_flags(flag, enabled) VALUES ('shared_moments_enabled', false) ON CONFLICT (flag) DO UPDATE SET enabled = false;`;

/** The script for one release file, or null. Two would be a mistake in the folder. */
export function rollbackOf(migration) {
  const own = scripts.filter((s) => s.includes(`-${migration.slice(0, 4)}-`));
  if (own.length > 1) throw new Error(`${migration} has more than one rollback script: ${own.join(', ')}`);
  return own[0] ?? null;
}
export const readRollback = (script) => readFileSync(join(ROLLBACKS, script), 'utf8');

/**
 * The two orders that a guide writes down and that are not newest first. A number stands for the rollback of that file.
 * `forward` runs before the planner puts the files back, `afterwards` once they are back. `differs` is all that may differ
 * then: 4329 drops a column of the chat members and adds it again, and PostgreSQL puts a new column last. crosswalk.test.mjs
 * holds the lists to the guides.
 */
export const WRITTEN_ORDERS = [
  { name: 'way back of 4395', guide: 'docs/qualification/rc-capture-withdrawal/DRAIN.md', steps: ['4411', '4403', '4474', '4473', '4471', '4441', '4440', '4395'], forward: [], afterwards: [], differs: [] },
  { name: 'way back of the trip invitations', guide: 'docs/qualification/trip-invitations/README.md',
    steps: ['4474', '4473', '4471', '4443', '4442', '4441', '4440', '2026-12-27-4440-return-to-previous-server.sql', '4427', '4329', '4328', '4327', '4326', '2026-12-29-4329-return-to-previous-server.sql', '4325'],
    forward: ['2026-12-27-4440-rows-back-after-previous-server.sql'], afterwards: ['2026-12-29-4329-chat-starts-after-previous-server.sql'],
    differs: ['column-order\tpublic.message_thread_members'] },
];
