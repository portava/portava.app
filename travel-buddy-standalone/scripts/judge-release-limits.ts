#!/usr/bin/env node
/**
 * judge-release-limits: the verdict on measurements that were made on a phone.
 * It reads files and prints lines for the ledger. It measures nothing itself.
 *
 *   node --import tsx/esm scripts/judge-release-limits.ts saved device-timing.json
 *   node --import tsx/esm scripts/judge-release-limits.ts start 2410 2380 incomplete ...
 *   node --import tsx/esm scripts/judge-release-limits.ts withdrawn 3200 still-shown ...
 *   node --import tsx/esm scripts/judge-release-limits.ts scroll frames.xml 3.0-12.4 13.1-22.8
 *
 * Times are in ms, scroll passes in seconds of the trace. The exit code is 0
 * only when every line says PASS. How to measure: docs/qualification/release-device-limits.md
 */
import { readFileSync } from 'node:fs';
import {
  displayedFrames, formatScroll, formatTimes, judgeScroll, judgeTimes, savedScreenRuns, type Run,
} from '../src/lib/perf/releaseLimits.ts';

const [what, ...args] = process.argv.slice(2);
const lines: string[] = [];

if (what === 'start' || what === 'withdrawn') {
  const runs = args.map((arg): Run => (arg === 'still-shown' ? 'still shown' : /^\d+(\.\d+)?$/.test(arg) ? Number(arg) : 'incomplete'));
  lines.push(formatTimes(judgeTimes(what === 'start' ? 'appStart' : 'withdrawn', runs)));
} else if (what === 'saved' && args[0]) {
  const screens = savedScreenRuns(readFileSync(args[0], 'utf8'));
  for (const [screen, runs] of screens) lines.push(`${screen}: ${formatTimes(judgeTimes('savedScreen', runs))}`);
  if (!screens.size) lines.push(formatTimes(judgeTimes('savedScreen', [])));
} else if (what === 'scroll' && args[0]) {
  const { frames, unreadable } = displayedFrames(readFileSync(args[0], 'utf8'));
  const passes = args.slice(1).map(arg => {
    const [from, to] = arg.split('-').map(Number);
    return { fromMs: from! * 1000, toMs: to! * 1000 };
  });
  lines.push(`${frames.length} frames read, ${unreadable} rows unreadable`, formatScroll(judgeScroll(passes, frames, unreadable)));
} else {
  console.error('Usage: judge-release-limits.ts saved <file> | start <ms>... | withdrawn <ms>... | scroll <xml> <from-to>...');
  process.exit(2);
}
console.log(lines.join('\n'));
process.exitCode = lines.filter(line => /: (?:PASS|FAIL|NOT RUN)$/.test(line)).every(line => line.endsWith(': PASS')) ? 0 : 1;
