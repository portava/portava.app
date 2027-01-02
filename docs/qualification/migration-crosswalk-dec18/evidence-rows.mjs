// evidence-rows.mjs: turns what the replays recorded into rows that compare.mjs holds
// against the committed evidence. Pure functions, so a lost effect can be tested.
import { posix } from 'node:path';

/** What each proposal did on each order: whether it applies, the checks whose answer it changes, the catalog facts it changes. */
export function proposalRows(order, proposals) {
  return Object.entries(proposals).sort(([a], [b]) => (a < b ? -1 : 1)).flatMap(([file, p]) => [
    [order, file, 'applies', p.applies, ''],
    ...Object.entries(p.checksChanged ?? {}).map(([check, v]) => [order, file, `check: ${check}`, v.before, v.after]),
    ...(p.factsChanged ?? []).map((c) => [order, file, `${c.op} ${c.kind}`, c.key, '']).sort((a, b) => (a.join() < b.join() ? -1 : 1)),
  ]);
}

/** Tables whose rows differ from a clean release, and rows either branch's files wrote or deleted that a mixed order lost or kept. */
export const dataRows = (differences) => differences.map((d) => [d.arm, d.table, d.missing.length, d.resurrected.length, d.extraVsRelease, d.missingVsRelease]).sort((a, b) => (a.slice(0, 2).join() < b.slice(0, 2).join() ? -1 : 1));

const timeless = (l) => l.replace(/, applied \d{4}-.*$/, '');
/** The lines of a target check that ask for something, without the times a run happened to have. */
export const verifierRows = (order, when, report) => report.split('\n').filter((l) => /^(STOP|REVIEW|RESULT) \| /.test(l)).map((l) => [order, when, timeless(l)]);
/** A role that cannot read the receipts finds every trigger and function unexpected. Those lines follow from the first and grow with every migration, so they and their count are left out. */
export const controlRows = (order, controls) => Object.entries(controls).flatMap(([name, c]) => {
  const noticed = c.noticed ?? [], blind = noticed.some((l) => l.startsWith('STOP | ledger is fully visible'));
  const lines = blind ? [...noticed.filter((l) => !/^STOP \| (trigger|function|service_role|readiness) /.test(l)), c.result.replace(/\d+ stop, .*/, 'count left out')] : [...noticed, c.result];
  return lines.map((l) => [order, `control: ${name}`, timeless(l)]);
});

/**
 * Each migration's own final check, run again at the end. `runs` holds one recheck per order.
 * A mixed order lists every check that passes on at least one clean order and fails here, and
 * says which clean order fails it alone. The clean orders list their own failures by name, so
 * that a new one shows up. The last apply lists what certification reports right after it.
 */
export function finalCheckRows(runs, mixed) {
  const state = (order) => {
    const r = runs[order]?.lists[order];
    if (!r) return () => 'not run';
    const failed = new Set(r.failed.map((f) => f.check)), ran = new Set(r.checks);
    return (check) => (failed.has(check) ? 'fails' : ran.has(check) ? 'passes' : 'not there');
  };
  const onRelease = state('release'), on827 = state('pr827');
  const rows = (order, scope, list, { failed, refused }, keep = () => true, message = true) => {
    const all = [
      ...failed.filter((f) => keep(f.check)).map((f) => [order, scope, list, f.check, onRelease(f.check), on827(f.check), message ? stableFailure(f.check, f.message) : '']),
      ...refused.map((m) => [order, scope, list, 'refused', '', '', m]),
    ];
    return all.length ? all : [[order, scope, list, 'none', '', '', '']];
  };
  const out = [];
  for (const order of ['release', 'pr827']) if (runs[order]) out.push(...rows(order, 'whole ledger', order, runs[order].lists[order], undefined, false));
  for (const order of mixed) for (const [list, r] of Object.entries(runs[order]?.lists ?? {})) out.push(...rows(order, 'whole ledger', list, r, (c) => onRelease(c) === 'passes' || on827(c) === 'passes'));
  for (const order of ['release', ...mixed]) if (runs[order]) out.push(...rows(order, `last apply (${runs[order].lastApply.files} files, ${runs[order].lastApply.checks.length} checks)`, 'release', runs[order].lastApply));
  return out;
}

/** Lines that are in only one of two recorded files. */
export function differences(recorded, now) {
  const left = new Map();
  for (const l of recorded.split('\n')) left.set(l, (left.get(l) ?? 0) + 1);
  const added = [];
  for (const l of now.split('\n')) { const n = left.get(l) ?? 0; if (n) left.set(l, n - 1); else added.push(l); }
  return { added, gone: [...left].flatMap(([l, n]) => Array(n).fill(l)) };
}

/**
 * The files that can start one of `targets`, directly or through other files. `sources` maps each
 * path to its text. Follows `from`, bare `import` and `import()` of a literal relative path, and not
 * type-only imports, which run nothing. A path put together while the code runs cannot be seen.
 */
export function startersOf(sources, targets) {
  const importers = new Map();
  for (const [file, text] of Object.entries(sources)) for (const m of text.matchAll(/(?:\b(?:import|export)\s+(?!type\b)[^;'"`]*?\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'`](\.{1,2}\/[^"'`]+)["'`]/g)) {
    const to = posix.join(posix.dirname(file), m[1]).replace(/\.[cm]?js$/, '.ts');
    importers.set(to, (importers.get(to) ?? new Set()).add(file));
  }
  const reached = new Set(targets), queue = [...targets];
  while (queue.length) for (const file of importers.get(queue.pop()) ?? []) if (!reached.has(file)) { reached.add(file); queue.push(file); }
  return [...reached].filter((f) => !targets.includes(f)).sort();
}

/** Data rows without the port a scheduled job was created on. Each replay has its own. */
export const portless = (d) => Object.fromEntries(Object.entries(d).map(([t, r]) => [t, t === 'cron.job' ? r.map((x) => x.replace(/"nodeport":\d+/, '"nodeport":0')) : r]));

// The 16 replay skips 2490 (MAINTAIN needs 17). When 4399 runs, two
// relation grants on user_stamps remain only on 16. Keep the exact records.
export function evidenceFile(name, server) {
  const major = /^(16|17)\./.exec(server)?.[1];
  if (!major) throw new Error('Unrecognized PostgreSQL replay version: ' + server);
  const separate = ['files-release.csv', 'indirect-tables.csv', 'rollback.csv'];
  return major === '17' && separate.includes(name) ? 'pg17/' + name : name;
}

// These checks aggregate role.column pairs without ORDER BY. Sort only the
// recognized messages, retaining the complete list, including duplicates.
const unorderedGrants = new Map([
  ['3363_place_copies_client_column_grants.sql:179', 'POSTCONDITION FAILED (3363): a client role lost a column of post_media it must keep: '],
  ['3520_user_stamps_client_column_grants.sql:333', 'POSTCONDITION FAILED (3520): a client role lost a column it must keep: '],
  ['3801_posts_release_timing_columns_withheld.sql:294', 'POSTCONDITION FAILED (3801): a client role lost a posts column it must keep: '],
]);
export function stableFailure(check, message) {
  const prefix = unorderedGrants.get(check);
  if (!prefix || !message?.startsWith(prefix) || !message.endsWith('.')) return message;
  const pairs = message.slice(prefix.length, -1).split(', ');
  if (!pairs.every(pair => /^(anon|authenticated)\.[a-z_]+$/.test(pair))) return message;
  return prefix + pairs.sort().join(', ') + '.';
}
