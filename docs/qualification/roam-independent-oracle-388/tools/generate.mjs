// Builds expected/ from scenarios/ and the reference model.
// Deterministic: the same inputs always produce byte-identical files.
//
//   node tools/generate.mjs            write expected/
//   node tools/generate.mjs --check    regenerate in memory and compare with expected/

import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { journeys } from '../scenarios/journeys.mjs';
import { runJourney, paths } from '../model/runner.mjs';
import { MODEL_VERSION } from '../model/roam-model.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const check = process.argv.includes('--check');
const files = new Map();

const cmdText = (c) => {
  const { op, actor, occ, key, ...rest } = c;
  const args = Object.entries(rest).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(' ');
  return `${actor ?? 'system'} ${op}${occ ? ` @${occ}` : ''}${args ? ` ${args}` : ''}${key ? ` [intent ${key}]` : ''}`;
};

const replyText = (r) => {
  if (!r) return '(no reply: process died)';
  const bits = [r.outcome + (r.reason ? `:${r.reason}` : '')];
  const v = r.target ?? r;
  if (v.membership_state) bits.push(`${v.membership_state}${v.actual_party != null ? ` for ${v.actual_party}` : ''}`);
  if (v.deadline != null) bits.push(`deadline ${v.deadline}`);
  if (r.next_action) bits.push(`next ${r.next_action}`);
  for (const k of ['backup_state', 'offer_state', 'job', 'suppressed_because', 'provider_acceptances']) if (r[k] != null) bits.push(`${k} ${r[k]}`);
  if (r.options) bits.push(`options [${r.options.map((o) => o.target).join(', ')}]`);
  if (r.results) bits.push(`results ${JSON.stringify(r.results)}`);
  if (r.issued) bits.push(`issued [${r.issued.join(', ')}] suppressed ${JSON.stringify(r.suppressed)}`);
  if (r.amb) bits.push(`UNSCORED ${r.amb}`);
  return bits.join(' | ');
};

const obsText = (o) => {
  const lines = [];
  for (const [id, x] of Object.entries(o.occurrences)) {
    const parties = Object.values(o.parties[id]).map((p) => `${p.owner}:${p.party}:${p.state}${p.seats ? `(${p.seats} seats)` : ''}${p.deadline != null ? `<${p.deadline}` : ''}`);
    lines.push(
      `      ${id} ${x.status}/${x.admission} rev ${x.checkpoint} seats ${x.occupied}/${x.capacity} free ${x.free} | pending [${x.pending_queue.join(', ')}] waitlist [${x.waitlist.join(', ')}] | ${parties.join(' ') || 'no parties'}`,
    );
  }
  const cal = [];
  for (const [a, m] of Object.entries(o.calendar)) for (const [id, c] of Object.entries(m)) if (c.linked || c.confirmed) cal.push(`${a}@${id}:${c.confirmed ? 'confirmed' : 'not confirmed'}${c.needs_reconfirm ? ' (reconfirm)' : ''}`);
  if (cal.length) lines.push(`      calendar ${cal.join(' ')}`);
  if (o.backups.length) lines.push(`      backups ${o.backups.map((b) => `${b.owner}->${b.target}:${b.party}:${b.status}`).join(' ')}`);
  if (o.offers.length) lines.push(`      offers ${o.offers.map((f) => `${f.owner}->${f.target}:${f.party}:${f.state}<${f.expires} job ${f.job} provider ${f.provider_acceptances}`).join(' ')}`);
  return lines.join('\n');
};

function readable(exp) {
  const out = [`${exp.journey}  ${exp.title}`, `scoring: ${exp.scoring}   tags: ${exp.tags.join(', ')}   requirements: ${exp.requirements.join(', ')}`, ''];
  const all = paths(exp.steps);
  for (const p of all) {
    if (all.length > 1) out.push(`--- legal history ${p.label} ---`);
    for (const n of p.nodes) {
      const tag = n.unscored_step ? `  (UNSCORED ${n.unscored_step})` : '';
      if (n.kind === 'command') {
        out.push(`  ${String(n.i).padStart(2)}. t=${n.at}  ${cmdText(n.cmd)}${tag}`, `      -> ${replyText(n.expect.reply)}`, obsText(n.expect.obs));
      } else if (n.kind === 'restart') {
        out.push(`  ${String(n.i).padStart(2)}. t=${n.at}  RESTART (no command in flight)`, obsText(n.expect.obs));
      } else if (n.kind === 'concurrent') {
        out.push(`  ${String(n.i).padStart(2)}. t=${n.at}  SIMULTANEOUS, outcome ${n.chosen.id} (serial orders ${JSON.stringify(n.chosen.serial_orders)})`);
        n.cmds.forEach((c, k) => out.push(`      (${k + 1}) ${cmdText(c)}`, `          -> ${replyText(n.chosen.replies[k])}`));
        out.push(obsText(n.chosen.obs));
      } else if (n.kind === 'crash') {
        out.push(`  ${String(n.i).padStart(2)}. t=${n.at}  PROCESS DIES during: ${cmdText(n.cmd)}  => ${n.chosen.id}`, obsText(n.chosen.obs));
      }
      if (n.note) out.push(`      note: ${n.note}`);
    }
    out.push('');
  }
  return out.join('\n');
}

const count = (nodes) => nodes.reduce((n, x) => n + 1 + (x.outcomes ? Math.max(...x.outcomes.map((o) => count(o.then))) : 0), 0);
const ops = (j) => j.steps.map((s) => (s.cmd ? s.cmd.op : s.concurrent ? `{${s.concurrent.map((c) => c.op).join('|')}}` : s.crash ? `!${s.crash.op}` : 'restart')).join('>');

const index = [];
for (const j of journeys) {
  const exp = runJourney(j);
  files.set(`expected/${j.id}.json`, JSON.stringify(exp, null, 1) + '\n');
  files.set(`expected/${j.id}.txt`, readable(exp));
  index.push({
    id: j.id,
    title: j.title,
    scoring: exp.scoring,
    tags: exp.tags,
    requirements: exp.requirements,
    steps: j.steps.length,
    simultaneous_steps: j.steps.filter((s) => s.concurrent).length,
    process_deaths: j.steps.filter((s) => s.crash || s.restart).length,
    legal_histories: paths(exp.steps).length,
    author_assertions: j.steps.reduce((n, s) => n + Object.keys(s.assert ?? {}).length + (s.outcomes != null ? 1 : 0), 0),
    // For the evaluator's overlap check against consumed journeys: the ordered
    // operations and the fixture shape, independent of names and intents.
    signature: { operations: ops(j), capacities: j.fixture.occurrences.map((o) => o.capacity), parties: [...new Set(j.steps.flatMap((s) => [s.cmd, s.crash, ...(s.concurrent ?? [])]).filter(Boolean).map((c) => c.party).filter((p) => p != null))] },
  });
}
// Seeded sequences: frozen as data in scenarios/seeded.json (drawn once by
// tools/generate-seeded.mjs); their expected histories are built here.
const seeded = JSON.parse(readFileSync(join(root, 'scenarios/seeded.json'), 'utf8'));
const seededIndex = [];
for (const j of seeded.journeys) {
  const exp = runJourney(j);
  files.set(`expected/seeded/${j.id}.json`, JSON.stringify(exp) + "\n"); // compact: these are read by the tool, not by people
  seededIndex.push({ id: j.id, title: j.title, seed: j.seed, draw: j.draw, steps: j.steps.length, signature: { operations: ops(j), capacities: j.fixture.occurrences.map((o) => o.capacity) } });
}
files.set('expected/INDEX.json', JSON.stringify({ model_version: MODEL_VERSION, journeys: index, seeded: seededIndex }, null, 1) + '\n');

{
  const rows = index.map((x) => `| ${x.id} | ${x.title} | ${x.scoring} | ${x.steps} | ${x.simultaneous_steps || ''} | ${x.process_deaths || ''} | ${x.legal_histories} | ${x.tags.join(', ')} |`);
  files.set('expected/JOURNEYS.md', ['# Journeys in this package', '', 'Generated by `tools/generate.mjs`. One row per authored journey.', '',
    '| Id | Journey | Scoring | Steps | Simultaneous steps | Process deaths or restarts | Legal histories | Tags |', '|---|---|---|---:|---:|---:|---:|---|', ...rows, '',
    `Seeded sequences: ${seededIndex.length} (S01 to S${String(seededIndex.length).padStart(2, '0')}), ${seededIndex.reduce((n, x) => n + x.steps, 0)} commands, reported separately from the authored journeys.`, ''].join('\n'));
}

if (check) {
  let bad = 0;
  for (const [rel, body] of files) {
    const p = join(root, rel);
    if (!existsSync(p) || readFileSync(p, 'utf8') !== body) {
      console.error(`DIFFERS ${rel}`);
      bad++;
    }
  }
  for (const sub of ['expected', 'expected/seeded']) {
    for (const f of readdirSync(join(root, sub))) if (f !== 'seeded' && !files.has(`${sub}/${f}`)) { console.error(`EXTRA ${sub}/${f}`); bad++; }
  }
  console.log(bad ? `generate --check: ${bad} difference(s)` : `generate --check: ${files.size} files identical`);
  process.exit(bad ? 1 : 0);
}

mkdirSync(join(root, 'expected/seeded'), { recursive: true });
for (const [rel, body] of files) writeFileSync(join(root, rel), body);
const scored = index.filter((x) => x.scoring === 'scored');
console.log(`journeys: ${scored.length} scored, ${index.length - scored.length} unscored probe sets`);
console.log(`steps: ${index.reduce((n, x) => n + x.steps, 0)}  simultaneous: ${index.reduce((n, x) => n + x.simultaneous_steps, 0)}  process deaths/restarts: ${index.reduce((n, x) => n + x.process_deaths, 0)}`);
console.log(`author assertions checked against the model: ${index.reduce((n, x) => n + x.author_assertions, 0)}`);
console.log(`seeded sequences: ${seededIndex.length} with ${seededIndex.reduce((n, x) => n + x.steps, 0)} commands`);
