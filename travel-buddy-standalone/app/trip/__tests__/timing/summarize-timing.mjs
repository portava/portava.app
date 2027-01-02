#!/usr/bin/env node
/**
 * node summarize-timing.mjs raw.ndjson [last round to use]
 *
 * Sample 0 of a process is cold, 1-29 are warming, 30 and later are warm; the
 * three are never pooled. V8 finishes compiling the screen at a different mount in
 * each arm, so read the "by mount" lines before trusting a warm comparison: both
 * arms must be flat from 30 on. p95 is nearest rank.
 * Samples from one process are not independent, so the 95% intervals resample
 * whole rounds. An interval that spans zero, or a p95 from fewer than 100 samples, is
 * inconclusive.
 */
import { readFileSync } from 'node:fs';

const rows = readFileSync(process.argv[2], 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(row => row.round > 0 && row.round <= Number(process.argv[3] ?? Infinity));
const quantile = (values, q) => [...values].sort((a, b) => a - b)[Math.max(0, Math.ceil(values.length * q) - 1)];
const step = (row, name) => row.steps.find(each => each.name === name);
const effects = each => each.layoutMs + each.passiveMs;
const edits = (row, pick) => row.steps.filter(each => each.name.startsWith('edit:')).reduce((sum, each) => sum + pick(each), 0);

const METRICS = {
  trips: {
    'open, total': row => row.openMs,
    '  render': row => step(row, 'open').renderMs,
    '    own hooks (inside render)': row => step(row, 'open').hookMs,
    '  effects': row => effects(step(row, 'open')),
    '  other': row => step(row, 'open').otherMs,
    'readiness requested at': row => row.reads[0].issuedMs,
    'mocked reply and render queue': row => row.reads[0].repliedMs - row.reads[0].issuedMs,
    'reply to settled': row => row.openMs - row.reads[0].repliedMs,
    'pull, handler': row => step(row, 'pull').dispatchMs,
    'pull, total': row => step(row, 'pull').wallMs,
  },
  booking: {
    'open to form ready': row => row.readyMs,
    'form ready to submission': row => row.issuedMs - row.readyMs,
    '  edits, handlers': row => edits(row, each => each.dispatchMs),
    '  edits, render': row => edits(row, each => each.renderMs),
    '  edits, effects': row => edits(row, effects),
    '  edits, other': row => edits(row, each => each.otherMs),
    '  confirm to submission': row => row.issuedMs - row.confirmMs,
    '    own hooks, all steps': row => row.steps.reduce((sum, each) => sum + each.hookMs, 0),
    'submission to pending shown': row => row.pendingMs - row.issuedMs,
    'mocked reply': row => row.repliedMs - row.pendingMs,
    'reply to settled': row => step(row, 'reply').wallMs,
  },
};
const PHASES = { cold: row => row.sample === 0, warming: row => row.sample > 0 && row.sample < 30, warm: row => row.sample >= 30 };

let seed = 390;
const random = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const byRound = (list, metric) => Object.values(Object.groupBy(list, row => row.round)).map(group => group.map(metric));

function interval(base, other, q) {
  const deltas = Array.from({ length: 1000 }, () => {
    const picks = base.map(() => Math.floor(random() * base.length));
    return quantile(picks.flatMap(i => other[i]), q) - quantile(picks.flatMap(i => base[i]), q);
  });
  return [quantile(deltas, 0.025), quantile(deltas, 0.975)];
}
const ms = value => (Math.abs(value) < 0.005 ? 0 : value).toFixed(2);

for (const [set, inSet] of Object.entries(Object.groupBy(rows, row => row.set))) {
  for (const [journey, list] of Object.entries(Object.groupBy(inSet, row => row.journey))) {
    const arms = Object.groupBy(list, row => row.arm);
    const labels = Object.keys(arms).sort((a, b) => ['skipped', 'before', 'tests'].includes(b) - ['skipped', 'before', 'tests'].includes(a) || a.localeCompare(b));
    const [first, ...others] = labels;
    const loads = list.map(row => row.load1);
    console.log(`\n### ${set}, ${journey}\n\n1-minute load ${ms(quantile(loads, 0.05))} to ${ms(quantile(loads, 0.95))} (p5 to p95).`);
    if (journey === 'booking') {
      console.log(`Submissions: ${list.reduce((sum, row) => sum + row.submissions, 0)} in ${list.length} confirmed bookings, most in one booking ${Math.max(...list.map(row => row.submissions))}.`);
    }
    for (const [phase, within] of Object.entries(PHASES)) {
      const pick = label => arms[label].filter(within);
      const reads = arms[first].filter(within).map(row => row.modulesLoaded);
      console.log(`\n${phase}, ${labels.map(label => `${label} n=${pick(label).length}`).join(', ')}, modules loaded during a ${first} sample p50 ${quantile(reads, 0.5)}\n`);
      console.log(`| ms, p50 / p95 | ${labels.join(' | ')} | ${others.map(label => `${label} change in p50, p95 [95% interval]`).join(' | ')} |`);
      console.log(`|---|${labels.map(() => '---:|').join('')}${others.map(() => '---|').join('')}`);
      for (const [name, metric] of Object.entries(METRICS[journey])) {
        const cells = labels.map(label => { const all = pick(label).map(metric); return `${ms(quantile(all, 0.5))} / ${ms(quantile(all, 0.95))}`; });
        const base = byRound(pick(first), metric);
        const changes = others.map(label => {
          const other = byRound(pick(label), metric);
          if (other.length !== base.length) return 'unpaired rounds';
          return [0.5, 0.95].map(q => {
            const [low, high] = interval(base, other, q);
            const delta = quantile(other.flat(), q) - quantile(base.flat(), q);
            const open = (low <= 0 && high >= 0) || (q === 0.95 && other.flat().length < 100);
            return `${ms(delta)} [${ms(low)}, ${ms(high)}]${open ? ' inconclusive' : ''}`;
          }).join('; ');
        });
        console.log(`| ${name} | ${cells.join(' | ')} | ${changes.join(' | ')} |`);
      }
    }
    const total = journey === 'trips' ? row => row.openMs : row => row.issuedMs - row.readyMs;
    for (const label of labels) {
      const median = [...new Set(arms[label].map(row => row.sample))].sort((a, b) => a - b)
        .map(sample => quantile(arms[label].filter(row => row.sample === sample).map(total), 0.5).toFixed(1));
      console.log(`\n${label}, median ${journey === 'trips' ? 'open' : 'form ready to submission'} by mount: ${median.join(' ')}`);
    }
  }
}
