#!/usr/bin/env node
'use strict';
/**
 * Applies the suggested repairs to a throwaway copy of the input and scans it again.
 *   node test/replay-repairs.cjs <folder with app/ and src/>
 * Every confirmed finding should close and no new problem should appear. The input is only read.
 * It proves that the repairs satisfy this checker. It does not prove how the app behaves.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { run } = require('../lib/run.cjs');
const { loadTypescript } = require('../lib/program.cjs');
const config = require('../a11y-check.config.json');
const book = require('../reviews.json');

/** Attributes each rule's repair adds. Labels are placeholders; the report says what each should say. */
const ATTRS = {
  'swallows-controls': { accessible: 'accessible={false}' },
  unnamed: { accessibilityLabel: 'accessibilityLabel="Repair label"' },
  'symbol-only-name': { accessibilityLabel: 'accessibilityLabel="Repair label"', accessibilityState: 'accessibilityState={{ checked: true }}' },
  'name-lost-while-busy': { accessibilityLabel: 'accessibilityLabel="Repair label"' },
  'state-visual-only': { accessibilityState: 'accessibilityState={{ selected: true }}' },
  'failure-not-announced': { accessibilityRole: 'accessibilityRole="alert"' },
};
/** Repairs that are more than one attribute, written out as the report proposes them. */
const moveButtons = (cls) => (src) => src.replace('<View\n                  {...makeResponder(key).panHandlers}', `<Pressable style={${cls}.eyeBtn} onPress={() => moveSection(key, -1)} disabled={index === 0} hitSlop={8} accessibilityRole="button" accessibilityLabel={\`Move \${SECTION_LABELS[key]} up\`}><ChevronUp size={16} /></Pressable>\n                <View\n                  {...makeResponder(key).panHandlers}`);
const SPECIAL = {
  'app/event/[id].tsx|swallows-controls': (src) => {
    const a = src.indexOf('<Pressable\n          style={styles.rsvpMenuOverlay}'); const b = src.indexOf('{/* Host Dashboard */}', a);
    if (a < 0 || b < 0) return src;
    const block = src.slice(a, b).replace('<Pressable\n          style={styles.rsvpMenuOverlay}\n          onPress={() => setShowRsvpMenu(false)}\n        >', '<View style={styles.rsvpMenuOverlay}>\n          <Pressable style={StyleSheet.absoluteFillObject} onPress={() => setShowRsvpMenu(false)} accessibilityRole="button" accessibilityLabel="Close RSVP menu" />').replace(/<\/Pressable>(\s*\)\}\s*)$/, '</View>$1');
    return src.slice(0, a) + block + src.slice(b);
  },
  'src/components/passport/PassportSectionReorderSheet.tsx|gesture-without-equivalent': moveButtons('rs'),
  'app/profile/edit/passport-layout.tsx|gesture-without-equivalent': moveButtons('sx'),
};

function repair(root, dir, reviews) {
  const { ts } = loadTypescript();
  const jobs = new Map(); const special = new Map(); let edits = 0;
  for (const f of reviews) if (f.verdict === 'confirmed') for (const t of f.targets) {
    if (t.status !== 'open') continue;
    const s = SPECIAL[`${t.file}|${t.rule}`];
    if (s) { special.set(t.file, [...(special.get(t.file) ?? []), s]); continue; }
    if (!ATTRS[t.rule]) throw new Error(`No repair written for ${t.rule} in ${t.file}`);
    const el = t.el; const op = ts.isJsxElement(el) ? el.openingElement : el;
    const k = `${t.file}|${op.getStart()}`;
    const j = jobs.get(k) ?? { file: t.file, op, want: {} }; Object.assign(j.want, ATTRS[t.rule]); jobs.set(k, j);
  }
  const byFile = new Map(); for (const j of jobs.values()) byFile.set(j.file, [...(byFile.get(j.file) ?? []), j]);
  for (const file of new Set([...byFile.keys(), ...special.keys()])) {
    let src = fs.readFileSync(path.join(root, file), 'utf8'); const cuts = [];
    for (const { op, want } of byFile.get(file) ?? []) {
      const add = [];
      for (const [name, text] of Object.entries(want)) {
        const had = op.attributes.properties.find((a) => ts.isJsxAttribute(a) && a.name.getText() === name);
        if (had) cuts.push([had.getStart(), had.end, text]); else add.push(text);
      }
      if (add.length) { const at = op.typeArguments?.end ?? op.tagName.end; cuts.push([at, at, ` ${add.join(' ')}`]); }
    }
    for (const [a, b, text] of cuts.sort((x, y) => y[0] - x[0])) { src = src.slice(0, a) + text + src.slice(b); edits++; }
    for (const fn of special.get(file) ?? []) { const next = fn(src); if (next === src) throw new Error(`Special repair did not apply to ${file}`); src = next; edits++; }
    fs.writeFileSync(path.join(dir, file), src);
  }
  return { edits, files: new Set([...byFile.keys(), ...special.keys()]).size };
}

const root = path.resolve(process.argv[2] ?? '');
const before = run({ root, config, reviews: book.findings });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a11y-repair-'));
try {
  for (const d of ['app', 'src']) fs.cpSync(path.join(root, d), path.join(dir, d), { recursive: true });
  const done = repair(root, dir, before.reviews);
  console.log(`Applied ${done.edits} edits to ${done.files} files in a temporary copy`);
  const after = run({ root: dir, config, reviews: book.findings });
  let bad = 0;
  for (const f of after.reviews.filter((x) => x.verdict === 'confirmed')) {
    const left = f.targets.filter((t) => t.status !== 'fixed');
    console.log(`${f.id} ${left.length ? f.status : 'fixed'} (${f.targets.length - left.length} of ${f.targets.length})`);
    for (const t of left) { bad++; console.log(`   ${t.status} ${t.file}:${t.line ?? '?'} ${t.rule} ${t.why ?? ''}`); }
  }
  const tally = (r) => { const m = new Map(); for (const c of r.controls) for (const fl of c.flags) { const k = `${c.file} ${c.component} ${fl}`; m.set(k, (m.get(k) ?? 0) + 1); } return m; };
  const a = tally(before), b = tally(after); const extra = [...b].filter(([k, n]) => n > (a.get(k) ?? 0));
  console.log(`New rule hits after the repairs: ${extra.length}`); for (const [k, n] of extra) console.log(`   ${k} (${a.get(k) ?? 0} before, ${n} after)`);
  const sum = (r) => `${r.totals.byClass.confirmed} confirmed, ${r.totals.byClass.potential} potential, ${r.totals.byClass.covered} covered`;
  console.log(`Before: ${sum(before)}\nAfter:  ${sum(after)}`);
  process.exitCode = bad ? 1 : 0;
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
