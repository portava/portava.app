/** The heartbeat line: every beat a loaded activity at its own time, and none for show. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EDGE, hourMarks, lineFor, spanFor, STEP, xOf } from '../beatGeometry.ts';
import { HOUR, MINUTE } from '../cityBeat.ts';

const NOW = Date.parse('2026-12-30T09:20:00Z');
const beat = (id: string, minutes: number, phase: 'soon' | 'running' | 'later') => ({ id, start: NOW + minutes * MINUTE, phase });

test('each stands at its real distance from now, on both sides', () => {
  const span = spanFor([NOW - HOUR, NOW + 2 * HOUR], NOW), at = (minutes: number) => xOf(NOW + minutes * MINUTE, span, 375);
  assert.ok(Math.abs((at(0) - at(-30)) - (at(30) - at(0))) < 0.001);
  assert.ok(at(-60) >= EDGE && at(240) <= 375 - EDGE);
});

test('one beat for each activity, and the one that starts soon is the strongest', () => {
  const beats = [beat('r', -30, 'running'), beat('s', 60, 'soon'), beat('l', 200, 'later')], span = spanFor(beats.map(one => one.start), NOW);
  const { peaks, baseline, heights } = lineFor(beats, span, 375, 96);
  assert.deepEqual(peaks.map(peak => peak.id), ['r', 's', 'l']);
  const [running, soon, later] = peaks.map(peak => baseline - peak.y) as [number, number, number];
  assert.ok(soon > running && running > later && later > 0);
  for (const peak of peaks) assert.ok(Math.abs(peak.x - xOf(beats.find(one => one.id === peak.id)!.start, span, 375)) < 0.001);
  assert.ok(heights.length * STEP >= 375);
});

test('several at the same minute reach higher and stay on the picture', () => {
  const beats = Array.from({ length: 8 }, (_, i) => beat(`${i}`, 10, 'soon')), { peaks, heights } = lineFor(beats, spanFor(beats.map(one => one.start), NOW), 375, 96);
  assert.ok(peaks.every(peak => peak.y >= 4));
  assert.ok(Math.min(...heights) >= 4 && Math.max(...heights) <= 96);
});

test('with nothing loaded the line rests: no beat, no peak', () => {
  const { peaks, heights } = lineFor([], spanFor([], NOW), 375, 96);
  assert.deepEqual(peaks, []);
  assert.ok(Math.max(...heights) - Math.min(...heights) <= 10);
});

test('the hours below are those of the place, and keep clear of "Now" and of each other', () => {
  const span = spanFor([NOW + 6 * HOUR], NOW), marks = hourMarks(span, 'Asia/Kolkata', NOW, 375);
  assert.ok(marks.length >= 2);
  for (const mark of marks) assert.match(new Date(mark.at).toISOString(), /:30:00/, 'a full hour in Kolkata is a half one elsewhere');
  marks.reduce((before, mark) => { assert.ok(mark.x - before >= 40); return mark.x; }, xOf(NOW, span, 375));
  assert.ok(marks.every(mark => mark.x <= 375 - EDGE / 2));
});
