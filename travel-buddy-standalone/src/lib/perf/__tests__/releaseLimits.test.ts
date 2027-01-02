/**
 * The four release limits and their verdicts. This proves the instrument, not
 * the speed of the app: no phone was measured here.
 * See docs/qualification/release-device-limits.md.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  RELEASE_LIMITS, REQUIRED_RUNS, displayedFrames, formatScroll, formatTimes, judgeScroll, judgeTimes, savedScreenRuns,
  type Run,
} from '../releaseLimits.ts';

const times = (n: number, ms: Run): Run[] => Array.from({ length: n }, () => ms);
/** Frame times at a steady rate, in ms, from `from` up to and including `to`. */
const steady = (fps: number, from: number, to: number): number[] =>
  Array.from({ length: Math.floor(((to - from) * fps) / 1000 + 1e-6) + 1 }, (_, i) => from + (i * 1000) / fps);

describe('the four limits', () => {
  it('are the ones the owner approved on 27 December 2026', () => {
    assert.deepEqual(RELEASE_LIMITS, { appStart: 3000, savedScreen: 300, withdrawn: 5000, scrollFps: 55 });
  });
});

describe('times', () => {
  it('no run, too few runs and an unfinished run are NOT RUN, never a pass', () => {
    for (const kind of ['appStart', 'savedScreen', 'withdrawn'] as const) {
      assert.equal(judgeTimes(kind, []).verdict, 'NOT RUN');
      assert.equal(judgeTimes(kind, times(REQUIRED_RUNS - 1, 1)).verdict, 'NOT RUN');
      assert.equal(judgeTimes(kind, [...times(REQUIRED_RUNS, 1), 'incomplete']).verdict, 'NOT RUN');
      assert.equal(judgeTimes(kind, [...times(REQUIRED_RUNS, 1), -5]).verdict, 'NOT RUN');
      assert.equal(judgeTimes(kind, [...times(REQUIRED_RUNS, 1), Number.NaN]).verdict, 'NOT RUN');
    }
  });

  it('start and saved screen must be under the limit, a withdrawal within it', () => {
    assert.equal(judgeTimes('appStart', times(REQUIRED_RUNS, 2999)).verdict, 'PASS');
    assert.equal(judgeTimes('appStart', times(REQUIRED_RUNS, 3000)).verdict, 'FAIL');
    assert.equal(judgeTimes('savedScreen', times(REQUIRED_RUNS, 299)).verdict, 'PASS');
    assert.equal(judgeTimes('savedScreen', times(REQUIRED_RUNS, 300)).verdict, 'FAIL');
    assert.equal(judgeTimes('withdrawn', times(REQUIRED_RUNS, 5000)).verdict, 'PASS');
    assert.equal(judgeTimes('withdrawn', times(REQUIRED_RUNS, 5001)).verdict, 'FAIL');
  });

  it('one slow run fails, and the median is reported beside it', () => {
    const report = judgeTimes('appStart', [...times(REQUIRED_RUNS - 1, 1200), 3400]);
    assert.equal(report.verdict, 'FAIL');
    assert.equal(report.distribution.median, 1200);
    assert.equal(report.overLimit, 1);
    assert.match(formatTimes(report), /median 1200 ms, slowest 3400 ms, 1 over the limit .* FAIL$/);
  });

  it('an item that never left is a run over the limit, not a missing one', () => {
    const report = judgeTimes('withdrawn', [...times(REQUIRED_RUNS - 1, 900), 'still shown']);
    assert.equal(report.verdict, 'FAIL');
    assert.equal(report.stillShown, 1);
    assert.match(formatTimes(report), /1 still shown/);
  });
});

describe('scrolling', () => {
  const passes = [{ fromMs: 0, toMs: 9_000 }, { fromMs: 10_000, toMs: 19_000 }];
  const all = (fps: number) => passes.flatMap(p => steady(fps, p.fromMs, p.toMs));

  it('no frames, one pass, a short pass and frames that stop early are NOT RUN', () => {
    assert.equal(judgeScroll(passes, []).verdict, 'NOT RUN');
    assert.equal(judgeScroll([], all(60)).verdict, 'NOT RUN');
    assert.equal(judgeScroll(passes.slice(0, 1), all(60)).verdict, 'NOT RUN');
    assert.equal(judgeScroll([passes[0]!, { fromMs: 10_000, toMs: 17_000 }], all(60)).verdict, 'NOT RUN');
    assert.equal(judgeScroll(passes, steady(60, 0, 9_000)).verdict, 'NOT RUN');
    assert.equal(judgeScroll(passes, all(60), 1).verdict, 'NOT RUN'); // one row that could not be read
  });

  it('reports the average and the worst second', () => {
    const report = judgeScroll(passes, all(60));
    assert.equal(report.verdict, 'PASS');
    assert.equal(Math.round(report.averageFps!), 60);
    assert.equal(report.worstFps, 60);
  });

  it('exactly 55 passes and 54 fails', () => {
    assert.equal(judgeScroll(passes, all(55)).verdict, 'PASS');
    assert.equal(judgeScroll(passes, all(54)).verdict, 'FAIL');
  });

  it('a good average does not hide one stall', () => {
    const stalled = all(60).filter(t => t <= 4_000 || t > 4_400);
    const report = judgeScroll(passes, stalled);
    assert.ok(report.averageFps! >= 55, `average ${report.averageFps}`);
    assert.equal(report.worstFps, 36);
    assert.equal(report.verdict, 'FAIL');
    assert.match(formatScroll(report), /average 58\.7.*meets.*worst second 36.*below.*FAIL$/);
  });

  it('does not count the time between two passes', () => {
    const report = judgeScroll(passes, all(60).filter(t => t <= 9_000 || t >= 10_000));
    assert.equal(report.verdict, 'PASS');
    assert.equal(report.movingMs, 18_000);
  });
});

describe('the display table that Instruments exports', () => {
  const xml = `<?xml version="1.0"?><trace-query-result><node xpath='//x'><schema name="displayed-surfaces-interval"><col><mnemonic>start</mnemonic></col></schema>
<row><start-time id="1" fmt="00:01.000.000">1000000000</start-time><duration id="2" fmt="16.67 ms">16666667</duration></row>
<row><start-time id="5" fmt="00:01.016.667">1016666667</start-time><duration ref="2"/></row>
<row><start-time ref="5"/><duration ref="2"/></row>
<row><sentinel/><duration ref="2"/></row></node></trace-query-result>`;

  it('reads each swap once, in ms, and counts the rows it could not read', () => {
    const { frames, unreadable } = displayedFrames(xml);
    assert.deepEqual(frames, [1000, 1016.666667]);
    assert.equal(unreadable, 1);
  });

  it('another table or no table gives no frames', () => {
    assert.deepEqual(displayedFrames('not a trace'), { frames: [], unreadable: 0 });
    assert.deepEqual(displayedFrames(xml.replace('displayed-surfaces-interval', 'time-profile')).frames, []);
  });
});

describe('the timing file of the phone', () => {
  const row = (launch: number, screen: string, source: string, ms: number) => ({ launch, screen, open: 'cold', source, ms, sinceJsMs: ms });

  it('takes the first saved copy of each launch, per screen', () => {
    const runs = savedScreenRuns(JSON.stringify([
      row(1, 'Inbox', 'saved', 120), row(1, 'Inbox', 'saved', 20), row(1, 'Telegraph', 'any', 900),
      row(2, 'Inbox', 'saved', 140), row(2, 'Discovery', 'memory', 5), row(2, 'Passport', 'saved', 210),
    ]));
    assert.deepEqual([...runs], [['Inbox', [120, 140]], ['Passport', [210]]]);
  });

  it('a file that cannot be read gives no runs', () => {
    assert.equal(savedScreenRuns('').size, 0);
    assert.equal(savedScreenRuns('{"a":1}').size, 0);
  });
});

it('no build profile switches the measuring on', () => {
  const eas = readFileSync(fileURLToPath(import.meta.url).replace(/src\/lib\/perf\/.*$/, 'eas.json'), 'utf8');
  assert.ok(eas.includes('EXPO_PUBLIC_API_BASE_URL'));
  assert.ok(!eas.includes('EXPO_PUBLIC_DEVICE_TIMING'));
});
