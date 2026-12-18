'use strict';
const { CLASSES, MINOR } = require('./run.cjs');

const RULES = {
  unnamed: 'Nothing gives the control a name',
  'sometimes-unnamed': 'The name disappears in some states',
  'name-lost-while-busy': 'The only text is swapped for a spinner',
  'symbol-only-name': 'The only name is a symbol such as ★ or ▲',
  'input-unnamed': 'A text field with no label and no placeholder',
  'input-placeholder-only': 'A text field named only by its placeholder',
  'missing-role': 'No role, so it is not announced as a button',
  'state-visual-only': 'The chosen state changes only the styling',
  'disabled-not-exposed': 'The press handler is switched off without saying so',
  'swallowed-by-wrapper': 'Inside an accessible wrapper (iOS cannot focus it)',
  'hidden-from-assistive-tech': 'Inside a subtree hidden from screen readers',
  'gesture-without-equivalent': 'Drag or swipe with no button or action',
  'adjustable-without-actions': 'Role adjustable without increment or decrement',
  'small-target': 'Declared size plus hitSlop is under 44 points',
  'unnamed-backdrop': 'A tap-away area with no name',
};

const esc = (s) => String(s).replace(/\|/g, '\\|');
const lines = (ts) => {
  const g = new Map();
  for (const t of ts) (g.get(t.file) ?? g.set(t.file, []).get(t.file)).push(t);
  return [...g].map(([f, l]) => `\`${f}\`: ${l.map((t) => `${t.line ?? '?'}${t.note ? ` (${t.note})` : ''}${t.status === 'open' ? '' : ` [${t.status}]`}`).join(', ')}`);
};

function report(r, config) {
  const o = []; const p = (s = '') => o.push(s); const t = r.totals;
  const confirmed = r.reviews.filter((x) => x.verdict === 'confirmed').sort((a, b) => a.rank - b.rank);
  p('# Mobile accessibility check'); p();
  p('Source reading only. Nothing here was heard on a phone, and none of the app\'s own tests were run.'); p();
  p(`- Input: \`${r.meta.revision ?? 'revision not given'}\``);
  p(`- Digest of the scanned files: \`${r.meta.sourceDigest}\``);
  p(`- Findings were reviewed at: \`${r.meta.reviewedAt ?? 'none'}\``);
  p(`- Parser: TypeScript ${r.meta.typescript}`); p();

  p('## Totals'); p();
  p('Each control is counted once, in the first class that fits.'); p();
  p('| Controls | Class |'); p('|---:|---|');
  for (const [k, v] of Object.entries(t.byClass)) p(`| ${v} | ${CLASSES[k]} |`);
  p(`| **${t.controls}** | **All controls in scope** |`); p();
  p(`Excluded on purpose and only counted: ${Object.entries(t.excludedControls).map(([k, v]) => `${v} ${k}`).join('; ') || 'none'}.`);
  p(`Files: ${Object.entries(t.files).map(([k, v]) => `${v} ${k}`).join(', ')}.`); p();
  p('**Confirmed** findings were read in source by Claude. A second Claude reader, given the claims but not this tool, then tried to disprove them; each finding says what that changed. They are tested again on every run. **Potential** ones are rule results that were not reviewed. Expect some to be wrong.'); p();

  p('## Confirmed findings, most important first'); p();
  p('| # | Finding | Places | Screens | Severity | Status |'); p('|---:|---|---:|---:|---|---|');
  for (const f of confirmed) p(`| ${f.rank} | ${f.id}: ${esc(f.title)} | ${f.targets.length} | ${f.screens.length} | ${f.severity} | ${f.status} |`);
  p(); p('Places are the spots to edit. One shared component counts once, however many screens use it. Wherever a finding says "on iPhone", Android is expected to behave better but was not tested.'); p();
  p('**Grouping test**, used below: draw the component, find the inner button, walk up its parents and assert that none of them has `accessible === true` (a Pressable counts as true unless it has `accessible={false}`). Finding a button by its label is not enough: that passes today while a wrapper hides it.'); p();
  for (const f of confirmed) {
    p(`### ${f.id}: ${f.title}`); p();
    p(`- **User action:** ${f.action}`); p(`- **Impact:** ${f.impact}`); p(`- **Expected:** ${f.expected}`); p(`- **Observed:** ${f.observed}`);
    for (const e of f.evidence) p(`- **Evidence:** \`${e.file}:${e.line ?? '?'}\` ${e.says}${e.status === 'stale' ? ' **This text has changed; review again.**' : ''}`);
    p(`- **Smallest repair:** ${f.repair}`); p(`- **Regression test:** ${f.regressionTest}`);
    if (f.reader) p(`- **Second reader:** ${f.reader}`);
    p(`- **Areas:** ${f.areas.join(', ') || 'none'}`);
    const ls = lines(f.targets);
    if (ls.length <= 4) p(`- **Where:** ${ls.join('; ')}`);
    else { p(); p(`<details><summary>Where (${f.targets.length} places)</summary>`); p(); ls.forEach((l) => p(`- ${l}`)); p(); p('</details>'); }
    p();
  }

  p('## Potential issues, not reviewed'); p();
  p('Counts are controls in the ten areas. One control can break several rules. The exact list is in `inventory.json`.'); p();
  const pot = r.controls.filter((c) => ['potential', 'minor', 'confirmed'].includes(c.class));
  p('| Rule | Meaning | Not yet reviewed |'); p('|---|---|---:|');
  const left = (rule) => pot.filter((c) => c.flags.includes(rule) && !c.dismissed?.includes(rule) && !c.reviewedRules?.includes(rule)).length;
  for (const [k, v] of Object.entries(RULES)) { const n = left(k); if (n) p(`| \`${k}\`${MINOR.has(k) ? ' (minor)' : ''} | ${v} | ${n} |`); }
  p(`| \`failure-not-announced\` | An error text with no alert role or live region | ${t.silentFailures.notAnnounced} of ${t.silentFailures.drawn} texts, including any confirmed above |`); p();

  p('## By area'); p();
  p('A shared control counts in every area that uses it, so columns do not add up to the total.'); p();
  const ks = ['confirmed', 'potential', 'minor', 'device-only', 'unresolved', 'covered'];
  p(`| Area | ${ks.join(' | ')} |`); p(`|---|${ks.map(() => '---:').join('|')}|`);
  for (const [a, c] of Object.entries(t.byArea)) p(`| ${a} | ${ks.map((k) => c[k] ?? 0).join(' | ')} |`);
  p();

  const set = r.reviews.filter((x) => x.verdict !== 'confirmed');
  if (set.length) { p('## Looked at and set aside'); p(); for (const f of set) p(`- **${f.title}** (${f.verdict}): ${f.observed} ${lines(f.targets).join('; ')}`); p(); }

  const un = r.controls.filter((c) => c.class === 'unresolved');
  p('## Unresolved'); p();
  p(un.length ? 'The checker could not follow these, so it makes no claim about them:' : 'None.'); p();
  for (const c of un) p(`- \`${c.file}:${c.line}\` ${c.component}: ${[...new Set(c.unresolved)].join('; ')}`);
  p();
  p('## Excluded'); p();
  for (const e of config.excluded) p(`- ${e.reason}`);
  p('- Tests, mocks, stories, scripts and web-only sibling files');
  const other = [...new Set(r.controls.filter((c) => c.class === 'other-screen').flatMap((c) => c.screens))].map((s) => s.replace(/^app\/(\(tabs\)\/)?/, '').split('/')[0].replace(/\.tsx$/, ''));
  p(`- Screens outside the ten areas, inventoried but not ranked: ${[...new Set(other)].sort().join(', ') || 'none'}`); p();
  p('Existing test coverage, assumptions, known blind spots and commands are in `README.md`. Phone-only checks are in `DEVICE-SCRIPT.md`.');
  return `${o.join('\n')}\n`;
}

/** Stable, machine-readable output: no times, no absolute paths. */
function inventory(r) {
  const controls = r.controls.map((c) => ({
    key: c.key, file: c.file, line: c.line, component: c.component, tag: c.tag, kind: c.kind, purpose: c.purpose, class: c.class,
    findings: c.findings, flags: c.flags, dismissed: c.dismissed ?? [], device: c.device, unresolved: c.unresolved,
    role: c.role ?? null, name: c.name ? { present: c.name.v, texts: c.name.texts, source: c.name.source, missingWhen: c.name.when } : null,
    states: c.states ?? [], visualConditions: c.stateConditions ?? [], size: c.size ?? null,
    inside: [...new Set((c.context ?? []).filter((x) => x.by && ['swallowed', 'hidden'].includes(x.end)).map((x) => `${x.end} by ${x.by}`))],
    callers: (c.instances ?? []).filter((i) => i.name !== 'always').slice(0, 20), areas: c.areas, screens: c.screens,
  })).sort((a, b) => (a.file === b.file ? a.line - b.line || (a.key < b.key ? -1 : 1) : a.file < b.file ? -1 : 1));
  const { typescriptFrom, node, ...meta } = r.meta;
  return `${JSON.stringify({ meta, classes: CLASSES, rules: RULES, totals: r.totals, findings: r.reviews, controls, silentFailures: r.silent, droppedAccessibilityProps: r.dropped, notJudged: r.unjudged, files: r.files.filter((f) => f.cls !== 'test').map((f) => ({ file: f.rel, class: f.cls, reason: f.reason })) }, null, 1)}\n`;
}

module.exports = { report, inventory, RULES };
