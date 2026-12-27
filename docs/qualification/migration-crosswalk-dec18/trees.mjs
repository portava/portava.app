// trees.mjs: the two migration trees, read so that every script still works once
// PR 827's files have been added to the release tree.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MIGRATIONS_DIR, listMigrationFiles, readOrderOverrides, readSharedPrefixes } from '../../../scripts/src/apply-migrations.ts';

const FIRST_OWN = '4044'; // both trees are the same through 4043
/** The first release file that needs both histories: 4407 reads PR 827's commission tables. */
export const FOLLOWUPS = '4407';

export function readTrees(pr827Dir) {
  const all827 = listMigrationFiles(pr827Dir);
  const own827 = all827.filter((f) => f >= FIRST_OWN);
  const of827 = new Set(own827);
  const release = listMigrationFiles(MIGRATIONS_DIR).filter((f) => !of827.has(f));
  const path = (f) => join(of827.has(f) ? pr827Dir : MIGRATIONS_DIR, f);
  const read = (f) => readFileSync(path(f), 'utf8');
  for (const f of all827) if (existsSync(join(MIGRATIONS_DIR, f)) && readFileSync(join(MIGRATIONS_DIR, f), 'utf8') !== readFileSync(join(pr827Dir, f), 'utf8')) throw new Error(`${f} differs between the two trees`);
  const common = release.filter((f) => existsSync(join(pr827Dir, f)));
  if (!common.length || !own827.length || common.length !== all827.length - own827.length || common.some((f) => f >= FIRST_OWN)) throw new Error(`${pr827Dir} is not a migration tree that shares every file before ${FIRST_OWN}`);
  return { common, own827, release, ownRelease: release.filter((f) => f >= FIRST_OWN), all827, merged: [...release, ...own827].sort((a, b) => (a < b ? -1 : 1)), read };
}

export const REPAIR = '4383_restore_service_grants.sql';
/** The PR 827 files whose access limits 4383 would undo. */
export const WITHDRAWALS = ['4053_trail_audit_minimization.sql', '4059_discovery_request_event_retention.sql', '4075_discovery_shadow_event_retention.sql', '4076_creator_booking_rate_publication.sql'];
/** The files that share a number on purpose. Owner decision D2 of 2026-12-19 allows 4075 and 4076. */
export const shared = readSharedPrefixes(MIGRATIONS_DIR);
const skipped = (o) => ('skip' in o ? o.skip : null);
/** The overrides in force. Decision D1 leaves 4383 out, and every order here depends on it. */
export const overrides = readOrderOverrides(MIGRATIONS_DIR);
if (!overrides.some((o) => skipped(o) === REPAIR)) throw new Error(`ORDER_OVERRIDES.json no longer leaves out ${REPAIR}. Decision D1 of 2026-12-18 does.`);
/** Only for the control order that shows what 4383 would do. */
export const overridesWith4383 = overrides.filter((o) => skipped(o) !== REPAIR);
/** Files a planner may record as 'backfill' without running them. */
export const leftOut = overrides.map(skipped).filter((f) => f && f >= FIRST_OWN);
/** The entries that apply to a list of files. The planner throws on an entry whose files are absent. */
export const overridesFor = (names, list) => { const has = new Set(names); return list.filter((o) => ('skip' in o ? [o.skip, ...o.superseded_by] : [o.move, o.before ?? o.after]).every((f) => has.has(f))); };
