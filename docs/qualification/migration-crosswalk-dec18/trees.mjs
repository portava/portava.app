// trees.mjs: the two migration trees, read so that every script still works once
// PR 827's files have been added to the release tree, or proposal G to its overrides.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MIGRATIONS_DIR, listMigrationFiles, parseOrderOverrides, readOrderOverrides } from '../../../scripts/src/apply-migrations.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIRST_OWN = '4044'; // both trees are the same through 4043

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

const proposalG = parseOrderOverrides(JSON.parse(readFileSync(join(HERE, 'proposals/g-leave-out-4383.json'), 'utf8')));
const skipped = (o) => ('skip' in o ? o.skip : null);
/** The overrides without and with proposal G, whether or not the tree has adopted it. */
export const overrides = readOrderOverrides(MIGRATIONS_DIR).filter((o) => !proposalG.some((g) => skipped(g) === skipped(o)));
export const overridesWithG = [...overrides, ...proposalG];
/** Files a planner may record as 'backfill' without running them. */
export const leftOut = overridesWithG.map(skipped).filter((f) => f && f >= FIRST_OWN);
/** The entries that apply to a list of files. The planner throws on an entry whose files are absent. */
export const overridesFor = (names, list) => { const has = new Set(names); return list.filter((o) => ('skip' in o ? [o.skip, ...o.superseded_by] : [o.move, o.before ?? o.after]).every((f) => has.has(f))); };
