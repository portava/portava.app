#!/usr/bin/env node
// compare.mjs: three-way comparison of the replays replay.mjs recorded.
//
//   node compare.mjs --in <dir with one folder per arm> --out <dir>
//
// For every catalog fact there are three references: the shared base (through
// 4043), the release branch alone and PR 827 alone. A hybrid database is correct
// for a fact only one side changed when it holds that side's version. A fact both
// sides changed is an overlap and is always listed.
import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { REPAIR } from './trees.mjs';
import { controlRows, dataRows, differences, finalCheckRows, proposalRows, verifierRows } from './evidence-rows.mjs';

const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i < 0 ? d : argv[i + 1]; };
const IN = resolve(opt('in', 'crosswalk-out'));
const OUT = resolve(opt('out', join(IN, 'comparison')));
mkdirSync(OUT, { recursive: true });

const ARMS = ['release', 'pr827', 'pr827-first', 'shared-ci', 'release-first', 'merged'];
const HYBRIDS = ['pr827-first', 'shared-ci', 'release-first', 'merged'];
const read = (arm, f) => readFileSync(join(IN, arm, f), 'utf8');
const json = (arm, f) => JSON.parse(read(arm, f));
const unescape = (s) => s.replace(/\\(.)/g, (_, c) => ({ n: '\n', t: '\t', r: '\r', '\\': '\\' })[c] ?? c);
const catalog = (arm, label) => new Map(read(arm, `catalog-${label}.tsv`).split('\n').filter(Boolean).map((l) => { const [k, key, def] = l.split('\t'); return [`${k}\t${key}`, unescape(def)]; }));

const result = Object.fromEntries(ARMS.map((a) => [a, json(a, 'result.json')]));
const files = Object.fromEntries(ARMS.map((a) => [a, json(a, 'files.json')]));
const last = Object.fromEntries(ARMS.map((a) => [a, result[a].stages.at(-1).stage]));
const csv = (rows) => rows.map((r) => r.map((v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(',')).join('\n') + '\n';

// The bases were built on separate clusters. They must agree, or no
// later difference means anything.
const base = catalog('release', 'base');
const same = (a, b) => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);
for (const a of ARMS) if (!same(base, catalog(a, 'base'))) { console.error(`::error::crosswalk: ${a} started from a different base`); process.exit(2); }

const R = catalog('release', last.release);
const P = catalog('pr827', last.pr827);
const authors = (arm) => { const m = new Map(); for (const f of files[arm]) for (const c of f.changes) { const k = `${c.kind}\t${c.key}`; m.set(k, [...(m.get(k) ?? []), f.filename]); } return m; };
const byRelease = authors('release');
const by827 = authors('pr827');

const keys = new Set([...base.keys(), ...R.keys(), ...P.keys()]);
const summary = { base: base.size, releaseOnly: 0, pr827Only: 0, both: 0 };
for (const k of keys) { const b = base.get(k), r = R.get(k) !== b, p = P.get(k) !== b; if (r && p) summary.both++; else if (r) summary.releaseOnly++; else if (p) summary.pr827Only++; }

const diffs = [];
for (const arm of HYBRIDS) {
  if (!existsSync(join(IN, arm, `catalog-${last[arm]}.tsv`))) continue;
  const H = catalog(arm, last[arm]);
  const author = authors(arm);
  for (const k of new Set([...keys, ...H.keys()])) {
    const [b, r, p, h] = [base.get(k), R.get(k), P.get(k), H.get(k)];
    const rel = r !== b, pr = p !== b;
    let verdict;
    if (rel && pr) verdict = r === p ? 'both made the same change' : h === r ? 'both changed: release version won' : h === p ? 'both changed: PR 827 version won' : 'both changed: result matches neither';
    else if (rel) verdict = h === r ? null : h === b ? 'release change lost' : 'release change altered';
    else if (pr) verdict = h === p ? null : h === b ? 'PR 827 change lost' : 'PR 827 change altered';
    else verdict = h === b ? null : 'changed only in the hybrid';
    if (!verdict) continue;
    const [kind, key] = k.split('\t');
    diffs.push({ arm, kind, key, verdict, release: byRelease.get(k) ?? [], pr827: by827.get(k) ?? [], applied: author.get(k) ?? [], defs: { base: b ?? null, release: r ?? null, pr827: p ?? null, hybrid: h ?? null } });
  }
}
// Column order is cosmetic unless a writer depends on position; keep it apart.
const cosmetic = diffs.filter((d) => d.kind === 'column-order');
const real = diffs.filter((d) => d.kind !== 'column-order');

// What a clean release build lacks or has extra compared with each hybrid, i.e. what
// "the target does not match the candidate" consists of.
const versusRelease = {};
for (const arm of HYBRIDS) {
  const H = catalog(arm, last[arm]);
  const t = {};
  for (const k of new Set([...R.keys(), ...H.keys()])) { if (R.get(k) === H.get(k)) continue; const kind = k.split('\t')[0]; t[kind] ??= { extra: 0, missing: 0, different: 0 }; t[kind][!R.has(k) ? 'extra' : !H.has(k) ? 'missing' : 'different']++; }
  versusRelease[arm] = t;
}

// Tables each side acts on, through any catalog fact attached to the table.
const tableOf = (kind, key) => (/^(table|rls|column|column-order|constraint|trigger|trigger-enabled|policy|grant-relation|grant-column)$/.test(kind) ? key.split(' TO ')[0].split('.').slice(0, 2).join('.') : null);
const touching = (arm) => { const m = new Map(); for (const f of files[arm]) for (const c of f.changes) { const t = tableOf(c.kind, c.key); if (!t) continue; if (!m.has(t)) m.set(t, new Map()); const e = m.get(t); if (!e.has(c.kind)) e.set(c.kind, new Set()); e.get(c.kind).add(f.filename.slice(0, 4)); } return m; };
const tr = touching('release'), tp = touching('pr827');
const sharedTables = [...tr.keys()].filter((t) => tp.has(t)).sort();
const fmt = (m) => [...m].map(([k, s]) => `${k}: ${[...s].sort().join(' ')}`).join('; ');

// Tables only one side changes while the other side's SQL or server code uses them. A
// list of shared objects misses these: a new trigger can refuse the other server's write.
const treeDirs = { release: opt('release', null), pr827: opt('pr827', null) };
const indirect = [];
if (treeDirs.release && treeDirs.pr827) {
  const walk = (d) => readdirSync(d, { withFileTypes: true, recursive: true }).filter((e) => e.isFile() && /\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name)).map((e) => join(e.parentPath, e.name));
  const uses = (tree, arm) => {
    const src = resolve(treeDirs[tree], 'artifacts/api-server/src');
    const sql = files[arm].map(({ filename }) => [filename.slice(0, 4), readFileSync(join(src, 'migrations', filename), 'utf8').replace(/--[^\n]*/g, '')]);
    const writes = new Map();
    for (const f of ['routes', 'services', 'lib'].flatMap((d) => walk(join(src, d)))) for (const m of readFileSync(f, 'utf8').matchAll(/\.from\(\s*["'`](\w+)["'`]\s*\)\s*\.(insert|update|upsert|delete)\(/g)) writes.set(m[1], (writes.get(m[1]) ?? new Set()).add(m[2]));
    return { sql, writes };
  };
  const other = { release: uses('pr827', 'pr827'), pr827: uses('release', 'release') };
  for (const [side, mine, theirs] of [['release', tr, tp], ['pr827', tp, tr]]) for (const [t, m] of mine) {
    if (theirs.has(t) || !base.has(`table\t${t}`)) continue;
    const name = t.split('.')[1];
    const sql = t.startsWith('public.') ? other[side].sql.filter(([, s]) => new RegExp(`\\b${name}\\b`).test(s)).map(([n]) => n) : [];
    const writes = t.startsWith('public.') ? [...(other[side].writes.get(name) ?? [])].sort() : [];
    if (sql.length || writes.length) indirect.push([t, side === 'pr827' ? 'PR 827' : 'release', fmt(m), sql.sort().join(' '), writes.join(' ')]);
  }
  indirect.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  writeFileSync(join(OUT, 'indirect-tables.csv'), csv([['table', 'definition changed only by', 'what it changes (kind: files)', "the other side's migrations that name it", "what the other side's server writes to it"], ...indirect]));
}

const data = {};
const portless = (d) => Object.fromEntries(Object.entries(d).map(([t, r]) => [t, t === 'cron.job' ? r.map((x) => x.replace(/"nodeport":\d+/, '"nodeport":0')) : r]));
const rowsOf = (arm) => portless(json(arm, `data-${last[arm]}.json`));
const dataRef = { release: rowsOf('release'), pr827: rowsOf('pr827'), base: portless(json('release', 'data-base.json')) };
const dataDiffs = [];
for (const arm of HYBRIDS) {
  const H = rowsOf(arm);
  for (const t of new Set([...Object.keys(dataRef.release), ...Object.keys(dataRef.pr827), ...Object.keys(dataRef.base), ...Object.keys(H)])) {
    const set = (o) => o[t] ?? [];
    const minus = (a, b) => { const left = [...b]; return a.filter((x) => { const i = left.indexOf(x); if (i < 0) return true; left.splice(i, 1); return false; }); };
    const expectGone = [...minus(set(dataRef.base), set(dataRef.release)), ...minus(set(dataRef.base), set(dataRef.pr827))];
    const missing = minus([...minus(set(dataRef.release), set(dataRef.base)), ...minus(set(dataRef.pr827), set(dataRef.base))], set(H));
    const resurrected = expectGone.filter((x) => set(H).includes(x));
    const extraVsRelease = minus(set(H), set(dataRef.release)).length, missingVsRelease = minus(set(dataRef.release), set(H)).length;
    if (missing.length || resurrected.length || extraVsRelease || missingVsRelease) dataDiffs.push({ arm, table: t, missing, resurrected, extraVsRelease, missingVsRelease, rowsOnlyInHybrid: minus(set(H), set(dataRef.release)), rowsOnlyInRelease: minus(set(dataRef.release), set(H)) });
  }
}

// The mixed orders against each other: anything here depends on the order alone.
const betweenOrders = [];
for (const arm of HYBRIDS.slice(1)) { const A = catalog(HYBRIDS[0], last[HYBRIDS[0]]), B = catalog(arm, last[arm]); for (const k of new Set([...A.keys(), ...B.keys()])) if (A.get(k) !== B.get(k)) betweenOrders.push([HYBRIDS[0], arm, ...k.split('\t'), k.startsWith('grant') ? A.get(k) ?? '(none)' : '', k.startsWith('grant') ? B.get(k) ?? '(none)' : '']); }
writeFileSync(join(OUT, 'between-orders.csv'), csv([['order A', 'order B', 'kind', 'object', 'grants in A', 'grants in B'], ...betweenOrders]));

// The control: the same shared CI history with 4383 run anyway. It must end exactly where
// shared-ci ends, except for the four privileges that 4383 gives back.
const G = 'shared-ci-4383', gProblems = [];
if (!existsSync(join(IN, G, 'result.json'))) gProblems.push(`${G} did not run`);
else {
  const g = json(G, 'result.json'), end = g.stages.at(-1).stage;
  result[G] = g;
  if (!g.completed) gProblems.push(`${G} stopped: ${JSON.stringify(g.stages.at(-1).stoppedAt ?? g.stages.at(-1).refused)} ${(g.stages.at(-1).commandRefuses ?? []).join(' ')}`);
  else {
    const A = catalog('shared-ci', last['shared-ci']), B = catalog(G, end);
    const changed = [...new Set([...A.keys(), ...B.keys()])].filter((k) => A.get(k) !== B.get(k)).sort();
    const four = ['creator_rule_versions', 'discovery_admin_audit_events', 'discovery_shadow_serves', 'recommendations'].map((t) => `grant-relation\tpublic.${t} TO service_role`);
    writeFileSync(join(OUT, 'control-4383.csv'), csv([['kind', 'object', 'shared-ci', 'shared-ci with 4383 run anyway'], ...changed.map((k) => [...k.split('\t'), A.get(k) ?? '(none)', B.get(k) ?? '(none)'])]));
    if (JSON.stringify(changed) !== JSON.stringify(four)) gProblems.push(`4383 changes something other than the four privileges: ${changed.join(', ')}`);
    // pg_class enumeration order can differ. Compare every populated table by
    // name and preserve the full sorted array of rows, including duplicates.
    const rowsA = rowsOf('shared-ci'), rowsB = portless(json(G, `data-${end}.json`));
    for (const table of new Set([...Object.keys(rowsA), ...Object.keys(rowsB)])) {
      if (!isDeepStrictEqual(rowsA[table], rowsB[table])) gProblems.push(`4383 changes a data row in ${table}`);
    }
    const omit = REPAIR;
    const baseline = result['shared-ci'].stages;
    if (g.stages.length !== baseline.length || g.stages.some((stage, i) =>
      JSON.stringify(stage.pending.filter(f => f !== omit)) !== JSON.stringify(baseline[i].pending)) || !g.stages.at(-1).pending.includes(omit)) {
      gProblems.push('the control must run exactly the shared CI plan and 4383');
    }
    const receipts = json(G, `ledger-${end}.json`);
    if (receipts.find(r => r.filename === omit)?.applied_by !== 'ci') gProblems.push('the control has no receipt for 4383');
    // The two runs have different wall clocks and run notes. Compare every other
    // migration's identity, checksum and writer, including pre-existing receipts.
    const ledgerFacts = rows => rows.filter(r => r.filename !== omit)
      .map(r => [r.filename, r.checksum, r.applied_by]).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    if (JSON.stringify(ledgerFacts(receipts)) !== JSON.stringify(ledgerFacts(json('shared-ci', `ledger-${last['shared-ci']}.json`)))) {
      gProblems.push('4383 changed another migration receipt');
    }
  }
}

const ledger = {};
for (const a of ARMS) {
  const rows = json(a, `ledger-${last[a]}.json`);
  ledger[a] = { rows: rows.length, byAppliedBy: rows.reduce((m, r) => ({ ...m, [r.applied_by]: (m[r.applied_by] ?? 0) + 1 }), {}), alteredReceipts: result[a].stages.flatMap((s) => s.alteredReceipts ?? []) };
}
const relLedger = new Map(json('release', `ledger-${last.release}.json`).map((r) => [r.filename, r.checksum]));
for (const a of HYBRIDS) { const m = new Map(json(a, `ledger-${last[a]}.json`).map((r) => [r.filename, r.checksum])); ledger[a].extraVsRelease = [...m.keys()].filter((f) => !relLedger.has(f)); ledger[a].missingVsRelease = [...relLedger.keys()].filter((f) => !m.has(f)); ledger[a].checksumDiffers = [...m].filter(([f, c]) => relLedger.has(f) && relLedger.get(f) !== c).map(([f]) => f); }

// Readiness probes and behaviour checks whose answer depends on the history.
const answers = (file) => { const all = Object.fromEntries(ARMS.map((a) => [a, existsSync(join(IN, a, file(a))) ? json(a, file(a)) : {}])); const names = [...new Set(ARMS.flatMap((a) => Object.keys(all[a])))]; return names.map((n) => [n, ...ARMS.map((a) => all[a][n] ?? '(absent)')]); };
const probeRows = answers((a) => `probes-${last[a]}.json`).filter((r) => new Set(r.slice(1)).size > 1);
const checkRows = answers(() => 'scenarios.json');
// Each migration's own final check, run again at the end (recheck-postconditions.mjs).
const finalChecks = Object.fromEntries([...ARMS, G].filter((a) => existsSync(join(IN, a, 'postconditions.json'))).map((a) => [a, json(a, 'postconditions.json')]));
const MIXED = [...HYBRIDS, G];
// Decision D1. Wherever a release tree is in the order, 4383 is recorded and never run. Every mixed
// order keeps the four limits: the final checks of 4059 and 4075 run there and pass. The control has
// to fail both, or passing them would prove nothing.
for (const a of ['release', ...HYBRIDS]) {
  const receipt = json(a, `ledger-${last[a]}.json`).find((r) => r.filename === REPAIR);
  if (receipt?.checksum !== 'backfill' || receipt.applied_by !== 'backfill') gProblems.push(`${a}: 4383 is not recorded as left out`);
  if (files[a].some((f) => f.filename === REPAIR)) gProblems.push(`${a}: 4383 ran`);
}
for (const a of MIXED) for (const [list, r] of Object.entries(finalChecks[a]?.lists ?? {})) for (const file of ['4059_discovery_request_event_retention.sql', '4075_discovery_shadow_event_retention.sql']) {
  const ran = r.checks.some((c) => c.startsWith(`${file}:`)), failed = r.failed.some((f) => f.check.startsWith(`${file}:`));
  if (!ran) gProblems.push(`${a}: the final check of ${file} did not run (${list} list)`);
  else if (failed !== (a === G)) gProblems.push(`${a}: the final check of ${file} ${failed ? 'fails' : 'passes although 4383 ran'} (${list} list)`);
}
const stored = (a, f) => (existsSync(join(IN, a, f)) ? json(a, f) : {});
// What the target check says at the end of every order, at every step of the shared CI order,
// and under each planted change.
const stagesOf = (a) => result[a].stages.map((s) => s.stage);
const verdicts = [...ARMS, G].filter((a) => result[a]).flatMap((a) => (a.startsWith('shared-ci') ? ['base', ...stagesOf(a)] : stagesOf(a).slice(-1))
  .flatMap((s) => (existsSync(join(IN, a, `verify-${s}.txt`)) ? verifierRows(a, s, read(a, `verify-${s}.txt`)) : [[a, s, 'the target check did not run']])));
// What the server needs of the four privileges (check-service-boundary.mjs). The control holds all
// four, so a path that answers differently there depends on them.
const boundary = Object.fromEntries([...ARMS, G].map((a) => [a, stored(a, 'service-boundary.json')]));
const pathNames = [...new Set(Object.values(boundary).flatMap((b) => Object.keys(b.answers ?? {})))];
writeFileSync(join(OUT, 'service-boundary.csv'), csv([['as the server role', ...ARMS, G], ...pathNames.map((n) => [n, ...[...ARMS, G].map((a) => boundary[a].answers?.[n] ?? '(not run)')])]));
const where = new Map();
for (const a of [...ARMS, G]) for (const d of boundary[a].dependants ?? []) { const k = d.join('\t'); where.set(k, [...(where.get(k) ?? []), a]); }
writeFileSync(join(OUT, 'service-dependants.csv'), csv([['kind', 'object', 'table', 'how it runs, or what it does', 'why it needs none of the four', 'orders'],
  ...[...where].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, orders]) => [...k.split('\t'), orders.length === ARMS.length + 1 ? 'all' : orders.join(' ')]),
  ...(boundary.release.code ?? []).map(([table, verb, file]) => ['server source', file, table, verb, '', 'release code'])]));
for (const a of [...ARMS, G]) if (!boundary[a].answers) gProblems.push(`${a}: the server role check did not run`);
for (const n of pathNames) {
  const at = (a) => boundary[a].answers?.[n] ?? '(not run)';
  if (n.startsWith('direct ')) { for (const a of MIXED) if (at(a).startsWith('error 42501') !== (a !== G)) gProblems.push(`${a}: ${n} answered ${at(a)}`); }
  else for (const a of HYBRIDS) if (at(a) !== at(G)) gProblems.push(`${a}: "${n}" needs one of the four privileges: ${at(a)} without them, ${at(G)} with them`);
}
writeFileSync(join(OUT, 'readiness.csv'), csv([['probe', ...ARMS], ...probeRows]));
writeFileSync(join(OUT, 'behaviour.csv'), csv([['check', ...ARMS], ...checkRows]));
writeFileSync(join(OUT, 'final-checks.csv'), csv([['order', 'files checked', 'list of replaced checks', 'failing check', 'on clean release', 'on clean PR 827', 'message'], ...finalCheckRows(finalChecks, MIXED)]));
writeFileSync(join(OUT, 'proposals.csv'), csv([['order', 'proposal', 'what it changes', 'before, or the object', 'after'], ...['release', ...MIXED].flatMap((a) => proposalRows(a, stored(a, 'proposals.json')))]));
writeFileSync(join(OUT, 'data-differences.csv'), csv([['order', 'table', 'rows written by a branch and lost', 'rows deleted by a branch and kept', 'rows a clean release does not have', 'rows only a clean release has'], ...dataRows(dataDiffs)]));
writeFileSync(join(OUT, 'verifier.csv'), csv([['order', 'when', 'line'], ...verdicts, ...controlRows('shared-ci', stored('shared-ci', 'verifier-tamper.json'))]));
writeFileSync(join(OUT, 'summary.json'), JSON.stringify({ summary, stages: Object.fromEntries(ARMS.map((a) => [a, { server: result[a].server, completed: result[a].completed, stages: result[a].stages.map(({ pending, orphaned, ...s }) => ({ ...s, pending: pending.length, orphaned: orphaned.length })) }])), versusRelease, ledger }, null, 1));
writeFileSync(join(OUT, 'overlaps.json'), JSON.stringify(real, null, 1));
writeFileSync(join(OUT, 'overlaps.csv'), csv([['hybrid order', 'kind', 'object', 'result', 'release files', 'PR 827 files', 'files that changed it in the hybrid'], ...real.map((d) => [d.arm, d.kind, d.key, d.verdict, d.release.join(' '), d.pr827.join(' '), d.applied.join(' ')])]));
writeFileSync(join(OUT, 'column-order.csv'), csv([['hybrid order', 'table', 'result'], ...cosmetic.map((d) => [d.arm, d.key, d.verdict])]));
writeFileSync(join(OUT, 'shared-tables.csv'), csv([['table', 'PR 827 changes (kind: files)', 'release changes (kind: files)'], ...sharedTables.map((t) => [t, fmt(tp.get(t)), fmt(tr.get(t))])]));
writeFileSync(join(OUT, 'data.json'), JSON.stringify(dataDiffs, null, 1));
const perFile = (arm) => files[arm].map((f) => [f.filename, f.status, f.changes.filter((c) => c.op === 'add').length, f.changes.filter((c) => c.op === 'change').length, f.changes.filter((c) => c.op === 'remove').length, f.changes.filter((c) => c.op !== 'add' && !/^(column-order|comment)$/.test(c.kind)).map((c) => `${c.op} ${c.kind} ${c.key}`).join('; '), f.dml.map((d) => `${d.table} +${d.ins} ~${d.upd} -${d.del}`).sort().join('; ')]);
for (const a of ['release', 'pr827']) writeFileSync(join(OUT, `files-${a}.csv`), csv([['file', 'status', 'facts added', 'facts changed', 'facts removed', 'changes to existing objects', 'rows written (inserted ~updated -deleted)'], ...perFile(a)]));
console.log(JSON.stringify({ summary, completed: Object.fromEntries(Object.keys(result).map((a) => [a, result[a].completed])), overlaps: real.length, columnOrder: cosmetic.length, sharedTables: sharedTables.length, indirectTables: indirect.length, dataTables: dataDiffs.length }, null, 1));
for (const d of real) console.log(`${d.arm}\t${d.verdict}\t${d.kind}\t${d.key}\trelease=${d.release.map((f) => f.slice(0, 4))}\tpr827=${d.pr827.map((f) => f.slice(0, 4))}`);
for (const r of [...probeRows, ...checkRows]) console.log(r.join('\t'));
for (const d of dataDiffs) console.log(`data\t${d.arm}\t${d.table}\tlost=${d.missing.length}\tresurrected=${d.resurrected.length}\textra=${d.extraVsRelease}\tabsent=${d.missingVsRelease}`);
for (const r of betweenOrders) console.log(`between orders\t${r.join('\t')}`);

// Findings are results. These are not: each means the run proved less than it claims.
const problems = [...gProblems];
for (const a of Object.keys(result)) {
  if (!result[a].completed) problems.push(`${a} stopped before the end: ${JSON.stringify(result[a].stages.at(-1)?.stoppedAt ?? result[a].stages.at(-1)?.refused)}`);
  for (const s of result[a].stages) if (s.applied !== s.pending.length || s.drifted.length || (s.alteredReceipts ?? []).length) problems.push(`${a} stage ${s.stage}: applied ${s.applied} of ${s.pending.length}, ${s.drifted.length} drifted, ${(s.alteredReceipts ?? []).length} receipts altered`);
  if (result[a].fixtureRefused?.length) problems.push(`${a}: ${result[a].fixtureRefused.length} fixture rows were refused`);
  if (!existsSync(join(IN, a, 'scenarios.json'))) problems.push(`${a}: the behaviour checks did not run`);
  if (!finalChecks[a]?.lists.both?.checks.length || !finalChecks[a].lastApply?.checks.length) problems.push(`${a}: the final checks did not run again`);
}
for (const a of MIXED) { const p = stored(a, 'proposals.json'); if (!Object.keys(p).length) problems.push(`${a}: no proposal was tested`); for (const [f, r] of Object.entries(p)) if (r.applies.startsWith('error')) problems.push(`${a}: ${f} does not apply: ${r.applies}`); }
{ const a = Object.entries(stored('release', 'proposals.json')).find(([f]) => f.startsWith('a-'))?.[1];
  if (!a) problems.push('release: proposal A was not tried'); else if (a.applies.startsWith('error') || a.factsChanged.length || Object.keys(a.checksChanged).length) problems.push(`release: proposal A must change nothing there: ${a.applies}, ${a.factsChanged?.length} facts`); }
// Proposal A repairs a database that already ran 4383. It has nothing to do anywhere else.
for (const a of MIXED) { const p = Object.entries(stored(a, 'proposals.json')).find(([f]) => f.startsWith('a-'))?.[1], n = a === G ? 4 : 0; if (p && p.factsChanged?.length !== n) problems.push(`${a}: proposal A changed ${p.factsChanged?.length} facts, expected ${n}`); }
// The committed evidence is the record. A rerun that disagrees, or a file nobody recorded, fails.
const recorded = opt('recorded', null);
if (recorded) for (const f of ['overlaps.csv', 'between-orders.csv', 'shared-tables.csv', 'indirect-tables.csv', 'readiness.csv', 'behaviour.csv', 'final-checks.csv', 'proposals.csv', 'data-differences.csv', 'verifier.csv', 'files-release.csv', 'files-pr827.csv', 'control-4383.csv', 'service-boundary.csv', 'service-dependants.csv']) {
  if (!existsSync(join(recorded, f))) { problems.push(`evidence/${f} is not recorded`); continue; }
  const { added, gone } = differences(readFileSync(join(recorded, f), 'utf8'), existsSync(join(OUT, f)) ? readFileSync(join(OUT, f), 'utf8') : '');
  for (const l of added) problems.push(`evidence/${f}, new: ${l.slice(0, 400)}`);
  for (const l of gone) problems.push(`evidence/${f}, gone: ${l.slice(0, 400)}`);
}
for (const p of problems) console.log(`::error::${p}`);
process.exitCode = problems.length ? 1 : 0;
