// Micro-measurement of the label work behind Payer approval's localTime():
//   historical: new Date(s * 1000).toLocaleString()
//   current:    tripInstantLabel(iso, zone)  (builds an Intl.DateTimeFormat per call)
//   variant:    tripInstantLabel from a variant tree (formatter reused per zone)
// Also asserts that current and variant labels are identical over a sweep of instants and zones.
// usage: node bench/intl-label.mjs LAB OUT.ndjson [variant=current-zonefmt]
import { appendFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { pathToFileURL } from 'node:url';
const [lab, out, variant = 'current-zonefmt'] = process.argv.slice(2);
const rel = 'travel-buddy-standalone/src/features/trips/shared/tripLocalTime.ts';
const cur = await import(pathToFileURL(`${lab}/snapshots/current/${rel}`).href);
const vari = await import(pathToFileURL(`${lab}/work/${variant}/${rel}`).href);
const zones = ['Asia/Ho_Chi_Minh', 'Europe/Lisbon', 'America/New_York', 'Asia/Tokyo', 'Australia/Lord_Howe', 'Asia/Kathmandu', 'UTC', 'Not/AZone', null];
const base = Date.parse('2026-10-24T22:00:00Z');
// equivalence: every 15 minutes across two DST weekends, every zone
let compared = 0, mismatches = 0;
for (const z of zones) for (let i = 0; i < 4 * 24 * 10; i++) {
  const iso = new Date(base + i * 15 * 60000).toISOString();
  const a = cur.tripInstantLabel(iso, z), b = vari.tripInstantLabel(iso, z);
  compared++; if (a !== b) mismatches++;
}
const N = 4000;
const secs = Array.from({ length: N }, (_, i) => Math.floor(base / 1000) + i * 997);
function time(label, fn) {
  for (let w = 0; w < 3; w++) for (let i = 0; i < 500; i++) fn(secs[i]);
  const reps = [];
  for (let r = 0; r < 7; r++) { const t0 = performance.now(); for (const s of secs) fn(s); reps.push((performance.now() - t0) / N * 1000); }
  reps.sort((x, y) => x - y);
  return { label, usPerCallP50: reps[3], usPerCallMin: reps[0], usPerCallMax: reps[6] };
}
const zone = 'Asia/Ho_Chi_Minh';
const rows = [
  time('historical toLocaleString()', (s) => new Date(s * 1000).toLocaleString()),
  time('current tripInstantLabel', (s) => cur.tripInstantLabel(new Date(s * 1000).toISOString(), zone)),
  time('variant tripInstantLabel (formatter per zone)', (s) => vari.tripInstantLabel(new Date(s * 1000).toISOString(), zone)),
];
for (const r of rows) {
  const row = { ...r, compared, mismatches, load1: loadavg()[0], node: process.version, at: new Date().toISOString() };
  appendFileSync(out, JSON.stringify(row) + '\n');
  console.log(JSON.stringify(row));
}
