/** How the rail of tickets drifts, is thrown, turns round at its end, and how each ticket is drawn once. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DRIFT, driftStep, frontness, shiftFor, trackFor, withinTrack, type RailState, type RailTrack } from '../railMotion.ts';

const LOOP: RailTrack = { loops: true, room: 0 };
const run = (state: RailState, frames: number, track: RailTrack, rests = false) => {
  for (let i = 0; i < frames; i++) state = driftStep(state, 16, track, rests);
  return state;
};
const start: RailState = { offset: 0, velocity: 0, direction: 1 };

test('it drifts at its own slow speed', () => {
  const second = run(run(start, 200, LOOP), 0, LOOP), next = run(second, 125, LOOP);
  assert.ok(Math.abs((next.offset - second.offset) / 2 - DRIFT) < 0.5);
});

test('it rests while it is touched, and picks up again', () => {
  const held = run(start, 60, LOOP, true);
  assert.deepEqual(held, { offset: 0, velocity: 0, direction: 1 });
  assert.ok(run(held, 60, LOOP).offset > 0);
});

test('a throw goes the way of the hand and turns back into the drift', () => {
  const thrown = run({ offset: 500, velocity: -1500, direction: 1 }, 20, LOOP);
  assert.ok(thrown.offset < 300);
  assert.ok(Math.abs(run(thrown, 400, LOOP).velocity - DRIFT) < 1);
});

test('a long pause does not make it jump', () => {
  assert.ok(driftStep({ offset: 0, velocity: DRIFT, direction: 1 }, 60_000, LOOP, false).offset < 5);
});

test('with few tickets it goes to its end and comes back, and one alone does not move', () => {
  const track = trackFor(2, 248, 375, 20, 12);
  assert.equal(track.loops, false);
  assert.ok(track.room > 0);
  const end = run(start, 60 * 9, track);
  assert.ok(end.offset > 0 && end.offset <= track.room);
  assert.equal(end.direction, -1);
  assert.ok(run(end, 60, track).offset < end.offset);
  assert.deepEqual(run(start, 60, trackFor(1, 248, 375, 20, 12)), { offset: 0, velocity: 0, direction: 1 });
  assert.equal(withinTrack(9999, track), track.room);
  assert.equal(withinTrack(-50, track), 0);
});

test('going round, no place on the screen is ever empty and no ticket is needed twice', () => {
  const count = 3, pitch = 248, view = 375, edge = 20, total = count * pitch;
  assert.equal(trackFor(count, pitch, view, edge, 12).loops, true);
  for (let offset = -2 * total; offset < 2 * total; offset += 7) {
    const lefts = Array.from({ length: count }, (_, i) => edge + i * pitch + shiftFor(edge + i * pitch, offset, total, pitch, true) - offset).sort((a, b) => a - b);
    assert.ok(lefts[0]! <= edge + 0.001, `a gap on the left at ${offset}`);
    assert.ok(lefts[count - 1]! + pitch >= view, `a gap on the right at ${offset}`);
    lefts.reduce((before, left) => { assert.ok(Math.abs(left - before - pitch) < 0.001); return left; });
  }
});

test('exactly one ticket is in front, and it hands over smoothly', () => {
  for (const track of [LOOP, { loops: false, room: 300 }]) {
    for (let offset = 0; offset <= 300; offset += 10) {
      const all = Array.from({ length: 4 }, (_, i) => frontness(i, 4, offset, 100, track));
      assert.ok(Math.abs(all.reduce((sum, value) => sum + value, 0) - 1) < 0.001);
    }
  }
  assert.equal(frontness(0, 1, 123, 100, LOOP), 1);
});
