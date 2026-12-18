// Timer calibration: how late a 4 ms setTimeout and a 50 ms setTimeout (RNTL waitFor interval) fire
// under the current machine load. Separates fixture/test delays from product work.
// usage: node bench/timer-calibration.mjs OUT.ndjson TAG
import { appendFileSync } from 'node:fs';
import { loadavg } from 'node:os';
const [out, tag = 'calibration'] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (const target of [0, 4, 50]) {
  const n = target === 50 ? 40 : 200;
  const late = [];
  for (let i = 0; i < n; i++) {
    const t0 = performance.now();
    await sleep(target);
    late.push(performance.now() - t0 - target);
  }
  late.sort((a, b) => a - b);
  const q = (p) => late[Math.min(late.length - 1, Math.floor(p * (late.length - 1)))];
  const row = { tag, targetMs: target, n, lateP50: q(0.5), lateP95: q(0.95), lateMax: late[late.length - 1], load1: loadavg()[0], at: new Date().toISOString() };
  appendFileSync(out, JSON.stringify(row) + '\n');
  console.log(JSON.stringify(row));
}
