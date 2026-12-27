import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createMapLive } from './mapLivePosition.ts';

describe('whether the screen may go to the nearest pin by itself', () => {
  it('may once for each pin, and its own move does not count as a hand', () => {
    const live = createMapLive();
    assert.equal(live.mayGoToPin('a', 'default'), true);
    live.place(); // the step to the pin itself
    assert.equal(live.mayGoToPin('a', 'default'), false);
    assert.equal(live.mayGoToPin('b', 'default'), true);
  });

  it('may not for a search that a later wish has overtaken, and may again for the next search', () => {
    const live = createMapLive(), late = ['a'], next = ['a'];
    live.stayFor(late);
    assert.equal(live.mayGoToPin('a', late), false);
    assert.equal(live.mayGoToPin('b', late), false);
    assert.equal(live.mayGoToPin('a', next), true);
  });

  it('may not after a hand, a link or a button, until the pins come from somewhere else', () => {
    const live = createMapLive(), found = ['a'];
    live.place();
    assert.equal(live.mayGoToPin('a', 'default'), false);
    assert.equal(live.mayGoToPin('b', 'default'), false);
    assert.equal(live.mayGoToPin('b', found), true, 'a new search, also when its first result is the pin before');
    live.place();
    assert.equal(live.mayGoToPin('b', found), false);
    live.place();
    assert.equal(live.mayGoToPin('c', found), false);
    assert.equal(live.mayGoToPin('c', 'default'), false, 'the search is closed');
    assert.equal(live.mayGoToPin('c', 'passport'), true, 'another mode');
  });
});
