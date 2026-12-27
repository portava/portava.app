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
/** The Roam scripts read the switch itself. */
export const ROAM_OFF = `INSERT INTO public.feature_flags(flag, enabled) VALUES ('shared_moments_enabled', false) ON CONFLICT (flag) DO UPDATE SET enabled = false;`;

/** The script for one release file, or null. Two would be a mistake in the folder. */
export function rollbackOf(migration) {
  const own = scripts.filter((s) => s.includes(`-${migration.slice(0, 4)}-`));
  if (own.length > 1) throw new Error(`${migration} has more than one rollback script: ${own.join(', ')}`);
  return own[0] ?? null;
}
export const readRollback = (script) => readFileSync(join(ROLLBACKS, script), 'utf8');
