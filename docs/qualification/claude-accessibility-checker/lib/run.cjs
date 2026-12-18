'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { collect } = require('./files.cjs');
const { loadTypescript, createProgram } = require('./program.cjs');
const { Model } = require('./model.cjs');
const { Names } = require('./names.cjs');
const { Context } = require('./context.cjs');
const { Size } = require('./size.cjs');
const { Controls } = require('./controls.cjs');
const { screens } = require('./graph.cjs');
const { host } = require('./hosts.cjs');
const { Reviews } = require('./reviews.cjs');

/** Rules weak enough that a hit alone is worth little: a missing role, a small box, a name that is only a placeholder. */
const MINOR = new Set(['missing-role', 'small-target', 'input-placeholder-only', 'unnamed-backdrop']);
/** Reviewed and set aside: not a fault, or a fault nobody can reach yet. */
const CLEARED = new Set(['false-positive', 'dormant']);
const CLASSES = {
  confirmed: 'Confirmed: read in source and listed under a finding below',
  potential: 'Potential: a rule found a naming, state or reach problem; not reviewed',
  minor: 'Potential, minor: only a missing role, a small box, a placeholder used as the name, or an unnamed tap-away area',
  'device-only': 'Device-only: source cannot answer it',
  unresolved: 'Unresolved: the checker could not follow the code',
  covered: 'Covered: no rule fired',
  'not-a-control': 'Not a control: a wrapper with an empty press handler or none',
  'switched-off': 'Switched off by a constant in source, so never drawn in this revision',
  'other-screen': 'On screens outside the ten areas only',
  'no-screen': 'Not drawn by any screen in this revision',
};

function classify(c) {
  if (c.off) return 'switched-off';
  if (c.kind === 'shield' || c.kind === 'inert') return 'not-a-control';
  if (c.findings.length) return 'confirmed';
  if (!c.screens.length) return 'no-screen';
  if (!c.areas.length) return 'other-screen';
  const flags = c.flags.filter((f) => !c.dismissed?.includes(f));
  if (flags.some((f) => !MINOR.has(f))) return 'potential';
  if (c.unresolved.length) return 'unresolved';
  if (flags.length) return 'minor';
  if (c.device.length) return 'device-only';
  return 'covered';
}

/** Plain count of control-like elements in files that are deliberately not judged. */
function countUnjudged(ts, file) {
  const sf = ts.createSourceFile(file.abs, fs.readFileSync(file.abs, 'utf8'), ts.ScriptTarget.ESNext, true, /x$/.test(file.abs) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  let n = 0;
  const visit = (x) => {
    if (ts.isJsxOpeningElement(x) || ts.isJsxSelfClosingElement(x)) {
      const h = host('react-native', x.tagName.getText(sf)).type;
      if (['press', 'button', 'switch', 'input'].includes(h) || x.attributes.properties.some((a) => ts.isJsxAttribute(a) && a.name.getText(sf) === 'onPress')) n++;
    }
    ts.forEachChild(x, visit);
  };
  visit(sf);
  return n;
}

function run({ root, config, reviews = [], typescript }) {
  root = path.resolve(root);
  if (!['app', 'src'].some((d) => fs.existsSync(path.join(root, d)))) throw new Error(`No app/ or src/ folder in ${root}`);
  const { ts, from } = loadTypescript(typescript);
  const files = collect(root, config);
  const inGraph = files.filter((f) => f.cls === 'production' || f.cls === 'excluded');
  const { program, checker } = createProgram(ts, root, inGraph.map((f) => f.abs));
  const model = new Model({ ts, program, checker, root, files: inGraph });
  const names = new Names(model), context = new Context(model, names), size = new Size(model);
  const judge = new Controls({ model, names, context, size, config });
  const controls = judge.all();
  const graph = screens(model, config);
  for (const c of controls) {
    const comp = model.owner(c.el);
    c.screens = comp ? graph.of(comp, c.file) : graph.ofFile(c.file);
    c.areas = [...new Set(c.screens.flatMap(graph.areaOf))];
    c.findings = []; c.off = model.switchedOff(c.el);
  }
  const silent = judge.silentFailures();
  const checked = new Reviews({ model, context, controls, silent, reviews }).check();
  const harmless = new Set();
  for (const r of checked) for (const t of r.targets) {
    if (CLEARED.has(r.verdict) && t.rule === 'swallows-controls' && t.el) harmless.add(t.el);
    for (const c of t.controls ?? []) {
      if (r.verdict === 'confirmed') { if (!c.findings.includes(r.id)) c.findings.push(r.id); (c.reviewedRules ??= []).push(t.rule === 'swallows-controls' ? 'swallowed-by-wrapper' : t.rule); }
      else if (CLEARED.has(r.verdict) && t.rule !== 'swallows-controls') (c.dismissed ??= []).push(t.rule);
    }
  }
  // A nested control is only cleared when every wrapper around it was judged harmless.
  for (const c of controls) { const w = (c.context ?? []).filter((x) => x.end === 'swallowed'); if (w.length && w.every((x) => harmless.has(x.byEl))) (c.dismissed ??= []).push('swallowed-by-wrapper'); }
  for (const c of controls) c.class = classify(c);
  for (const r of checked) {
    const cs = r.targets.flatMap((t) => t.controls ?? []);
    // A wrapper fault belongs to the screens that draw the wrapper, not to every screen that uses the control inside it.
    const reach = new Set();
    for (const t of r.targets) {
      if (t.status !== 'open') continue;
      const comp = t.el && model.owner(t.el);
      const found = t.controls.length && t.rule !== 'swallows-controls' ? t.controls.flatMap((c) => c.screens) : comp ? graph.of(comp, t.file) : graph.ofFile(t.file);
      t.screens = found.length; found.forEach((x) => reach.add(x));
    }
    r.screens = [...reach].sort();
    r.areas = config.areas.map((a) => a.name).filter((n) => r.screens.some((s) => graph.areaOf(s).includes(n)));
    r.controlCount = new Set(cs.map((c) => c.key)).size;
    for (const t of r.targets) if (t.controls) t.controls = t.controls.map((c) => ({ file: c.file, line: c.line, component: c.component, name: c.name?.texts?.slice(0, 2) ?? [], purpose: c.purpose }));
  }

  const unjudged = files.filter((f) => f.cls === 'excluded' || f.cls === 'web-sibling').map((f) => ({ file: f.rel, reason: f.reason, controls: countUnjudged(ts, f) }));
  const tally = (list, f) => { const o = {}; for (const x of list) for (const k of [].concat(f(x))) o[k] = (o[k] ?? 0) + 1; return o; };
  const judged = controls.filter((c) => !['not-a-control', 'no-screen', 'other-screen', 'switched-off'].includes(c.class));
  const totals = {
    files: tally(files, (f) => f.cls),
    controls: controls.length,
    byClass: Object.fromEntries(Object.keys(CLASSES).map((k) => [k, controls.filter((c) => c.class === k).length])),
    byArea: Object.fromEntries(config.areas.map((a) => [a.name, tally(judged.filter((c) => c.areas.includes(a.name)), (c) => c.class)])),
    byRule: tally(judged, (c) => c.flags),
    byPurpose: tally(judged, (c) => c.purpose),
    excludedControls: tally(unjudged.flatMap((u) => Array(u.controls).fill(u.reason)), (r) => r),
    silentFailures: { drawn: silent.length, notAnnounced: silent.filter((s) => !s.announced).length },
  };
  const sum = Object.values(totals.byClass).reduce((a, b) => a + b, 0);
  if (sum !== controls.length) throw new Error(`Totals do not reconcile: ${sum} classified, ${controls.length} found`);
  const digest = crypto.createHash('sha256');
  for (const f of files.filter((x) => x.cls !== 'not-source')) digest.update(f.rel).update('\0').update(fs.readFileSync(f.abs)).update('\0');
  return {
    root, files, controls, reviews: checked, totals, unjudged,
    silent: silent.map(({ el, ...s }) => ({ ...s, screens: graph.ofFile(s.file) })),
    dropped: judge.droppedProps().map(({ el, ...d }) => d),
    meta: { typescript: ts.version, typescriptFrom: from, node: process.version, sourceDigest: digest.digest('hex'), areas: config.areas.map((a) => a.name) },
  };
}

module.exports = { run, CLASSES, MINOR };
