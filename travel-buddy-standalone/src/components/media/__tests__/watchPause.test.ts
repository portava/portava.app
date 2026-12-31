/** Stopping and starting the video of Watch that is open: a tap, a hold, leaving it, and "Tap to play". */
import test from 'node:test';
import assert from 'node:assert/strict';
import { afterHold, afterTap, pauseAtStart, pauseMark, pauseSet, whileHeld, withTapToPlay, type WatchPause } from '../watchPause.ts';

// What the gesture handler reports, in its order. The end of the hold comes at every touch, once or twice.
const tap = (now: WatchPause) => afterTap(afterHold(now));
const hold = (now: WatchPause) => afterHold(afterHold(whileHeld(now)));
const doubleTap = afterHold, swipe = afterHold;

test('every tap turns it round, as often as somebody taps', () => {
  for (const tapToPlay of [false, true]) {
    let now = pauseAtStart(tapToPlay);
    for (let i = 0; i < 5; i++) {
      const next = tap(now);
      assert.equal(next.userPaused, !now.userPaused);
      now = next;
    }
  }
});

test('a double tap, a swipe and a scroll leave it as it is', () => {
  for (const tapToPlay of [false, true]) for (const paused of [false, true]) {
    const now = pauseSet(pauseAtStart(tapToPlay), paused);
    assert.equal(doubleTap(now), now);
    assert.equal(swipe(now), now);
  }
});

test('a hold stops it while it lasts, and it plays on afterwards', () => {
  const playing = pauseAtStart(false);
  assert.equal(whileHeld(playing).userPaused, true);
  assert.deepEqual(hold(playing), playing);
  assert.equal(tap(hold(playing)).userPaused, true);
});

test('with "Tap to play", a video that waited goes on waiting after a hold, and one that played plays on', () => {
  const waiting = pauseAtStart(true);
  assert.equal(waiting.userPaused, true);
  assert.deepEqual(hold(waiting), waiting);
  const playing = tap(waiting);
  assert.deepEqual(hold(playing), playing);
});

test('leaving the video, or "Tap to play" switched on, ends the hold: letting go starts nothing', () => {
  const held = whileHeld(pauseAtStart(false));
  assert.equal(afterHold(withTapToPlay(held, true)).userPaused, true);
  assert.equal(afterHold(pauseSet(whileHeld(tap(pauseAtStart(true))), true)).userPaused, true);
});

test('"Tap to play" switched off starts nothing by itself, and the first tap plays', () => {
  const now = withTapToPlay(pauseAtStart(true), false);
  assert.equal(now.userPaused, true);
  assert.equal(tap(now).userPaused, false);
});

test('a stopped video always says so, and only the small mark is used where the large one would lie on words', () => {
  const stopped = afterTap(pauseAtStart(false));
  assert.equal(pauseMark(stopped, false, false), 'large');
  assert.equal(pauseMark(stopped, true, false), 'small');
  assert.equal(pauseMark(stopped, false, true), 'small');
  assert.equal(pauseMark(stopped, true, true), 'small');
  assert.equal(pauseMark(pauseAtStart(true), true, true), 'tap to play');
  for (const captions of [false, true]) for (const low of [false, true]) assert.equal(pauseMark(pauseAtStart(false), captions, low), null);
});

test('on a film that cannot be played nothing lies over the words that say so', () => {
  for (const now of [pauseAtStart(false), pauseAtStart(true), afterTap(pauseAtStart(false))])
    for (const captions of [false, true]) for (const noRoom of [false, true]) assert.equal(pauseMark(now, captions, noRoom, true), null);
});
