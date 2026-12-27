/**
 * The four speed limits of a release and the verdict on a measured run.
 *
 * Approved by the owner on 27 December 2026. How to measure, and the ledger:
 * docs/qualification/release-device-limits.md. scripts/judge-release-limits.ts
 * applies this module to what the phone and Instruments wrote. The app does not
 * import it.
 *
 * The limits of the map (features/map/perf) and of the Wall (W149) are separate and stay
 * as they are.
 */
import { cleanSamples, describe, type Distribution } from '../../features/map/perf/statistics.ts';

export const RELEASE_LIMITS = {
  /** From the tap on the icon to the first usable screen: under 3 s. */
  appStart: 3000,
  /** From opening a screen to its saved content: under 0.3 s. */
  savedScreen: 300,
  /** From the withdrawal to the item being gone from the other phone: within 5 s. */
  withdrawn: 5000,
  /** Displayed frames a second while the list moves: 55 or more. */
  scrollFps: 55,
} as const;

/** As many as the map's cold starts (features/map/perf/coldStart.ts). */
export const REQUIRED_RUNS = 10;
/** There and back through the feed, 8 to 12 seconds each way (W149, step 4). */
export const REQUIRED_PASSES = 2;
export const MIN_PASS_MS = 8_000;
const STRETCH_MS = 1_000;

export type Verdict = 'PASS' | 'FAIL' | 'NOT RUN';
export type TimeKind = 'appStart' | 'savedScreen' | 'withdrawn';
/** Milliseconds, a run that was not finished, or an item that never left. */
export type Run = number | 'incomplete' | 'still shown';

export interface TimeReport {
  kind: TimeKind;
  verdict: Verdict;
  distribution: Distribution;
  incomplete: number;
  stillShown: number;
  /** Finished runs that missed the limit. */
  overLimit: number;
}

/**
 * PASS only when at least REQUIRED_RUNS runs were made, all of them were
 * finished and each one kept the limit. The median is reported, not judged.
 */
export function judgeTimes(kind: TimeKind, runs: readonly Run[]): TimeReport {
  const limit = RELEASE_LIMITS[kind];
  const ms = cleanSamples(runs.filter((run): run is number => typeof run === 'number')).filter(run => run >= 0);
  const stillShown = runs.filter(run => run === 'still shown').length;
  const incomplete = runs.length - ms.length - stillShown;
  const missed = ms.filter(run => (kind === 'withdrawn' ? run > limit : run >= limit)).length;
  const overLimit = missed + stillShown;
  const complete = incomplete === 0 && ms.length + stillShown >= REQUIRED_RUNS;
  return {
    kind, distribution: describe(ms), incomplete, stillShown, overLimit,
    verdict: !complete ? 'NOT RUN' : overLimit ? 'FAIL' : 'PASS',
  };
}

export function formatTimes(report: TimeReport): string {
  const { distribution: d } = report;
  const ms = (value: number | null) => (value === null ? 'none' : `${Math.round(value)} ms`);
  return `${report.kind}: ${d.n} timed, ${report.incomplete} incomplete, ${report.stillShown} still shown, `
    + `median ${ms(d.median)}, slowest ${ms(d.max)}, ${report.overLimit} over the limit `
    + `(${RELEASE_LIMITS[report.kind]} ms, ${REQUIRED_RUNS} runs needed): ${report.verdict}`;
}

/** One continuous scroll, in the time of the trace. */
export interface ScrollPass { fromMs: number; toMs: number }

export interface ScrollReport {
  verdict: Verdict;
  movingMs: number;
  /** Displayed frames a second over all passes together. */
  averageFps: number | null;
  /** The fewest frames in any one second of a pass. */
  worstFps: number | null;
}

/**
 * Both the average and the worst second must reach the limit: an average alone
 * hides a stall. `unreadable` is the number of rows of the trace that could not be read.
 */
export function judgeScroll(passes: readonly ScrollPass[], displayedAtMs: readonly number[], unreadable = 0): ScrollReport {
  const frames = [...new Set(cleanSamples(displayedAtMs))];
  const within = (from: number, to: number) => frames.filter(at => at > from + 1e-6 && at <= to + 1e-6).length;
  let movingMs = 0, shown = 0, worst = Infinity;
  let complete = unreadable === 0 && passes.length >= REQUIRED_PASSES;
  for (const { fromMs, toMs } of passes) {
    // The trace must cover the pass: frames that stop early are a short recording.
    if (!(toMs - fromMs >= MIN_PASS_MS) || !frames.length
        || frames[0]! > fromMs + STRETCH_MS || frames[frames.length - 1]! < toMs - STRETCH_MS) { complete = false; continue; }
    movingMs += toMs - fromMs;
    shown += within(fromMs, toMs);
    // The emptiest second begins right after a frame, or at an end of the pass.
    const starts = [fromMs, toMs - STRETCH_MS, ...frames.filter(at => at > fromMs && at <= toMs - STRETCH_MS)];
    for (const start of starts) worst = Math.min(worst, within(start, start + STRETCH_MS));
  }
  const averageFps = movingMs ? (shown * 1000) / movingMs : null;
  const worstFps = movingMs ? worst : null;
  const fast = averageFps !== null && averageFps >= RELEASE_LIMITS.scrollFps - 1e-6 && worst >= RELEASE_LIMITS.scrollFps;
  return { verdict: !complete ? 'NOT RUN' : fast ? 'PASS' : 'FAIL', movingMs, averageFps, worstFps };
}

export function formatScroll(report: ScrollReport): string {
  const say = (value: number | null) => (value === null ? 'none'
    : `${Number(value.toFixed(1))} (${value >= RELEASE_LIMITS.scrollFps - 1e-6 ? 'meets' : 'below'} ${RELEASE_LIMITS.scrollFps})`);
  return `scroll: ${(report.movingMs / 1000).toFixed(1)} s moving, average ${say(report.averageFps)}, `
    + `worst second ${say(report.worstFps)} frames a second: ${report.verdict}`;
}

/**
 * The times at which the display took a new picture, in ms of the trace, from
 * the table `displayed-surfaces-interval` that `xcrun xctrace export` writes.
 * A value that occurred before is a reference to it.
 */
export function displayedFrames(xml: string): { frames: number[]; unreadable: number } {
  if (!xml.includes('name="displayed-surfaces-interval"')) return { frames: [], unreadable: 0 };
  const known = new Map([...xml.matchAll(/<start-time id="(\d+)"[^>]*>(\d+)</g)].map(m => [m[1]!, Number(m[2]) / 1e6]));
  const frames = new Set<number>();
  let unreadable = 0;
  for (const [row] of xml.matchAll(/<row>.*?<\/row>/gs)) {
    const id = /^<row>\s*<start-time (?:id|ref)="(\d+)"/.exec(row)?.[1];
    const at = id === undefined ? undefined : known.get(id);
    if (at === undefined) unreadable++;
    else frames.add(at);
  }
  return { frames: [...frames].sort((a, b) => a - b), unreadable };
}

/** For each screen, the first saved copy after each start of the app (lib/perf/deviceTiming.ts). */
export function savedScreenRuns(file: string): Map<string, number[]> {
  const runs = new Map<string, Map<number, number>>();
  let rows: unknown = null;
  try { rows = JSON.parse(file); } catch { /* no runs */ }
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row?.source !== 'saved' || typeof row.screen !== 'string') continue;
    const launches = runs.get(row.screen) ?? new Map<number, number>();
    if (!launches.has(row.launch)) launches.set(row.launch, row.ms);
    runs.set(row.screen, launches);
  }
  return new Map([...runs].map(([screen, launches]) => [screen, [...launches.values()]]));
}
