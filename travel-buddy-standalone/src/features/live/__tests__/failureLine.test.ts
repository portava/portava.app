/**
 * The sentence for a call that did not succeed, read with every `what` that a surface hands in: in plain words, never as
 * "nothing there", and without a code. Run: node --import tsx/esm --test src/features/live/__tests__/failureLine.test.ts
 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { failureLine } from '../liveApi.ts';

const lost = (detail = 'http_500') => ({ kind: 'unavailable', status: 500, detail }) as const;
const refused = (detail: string | null) => ({ kind: 'refused', status: 403, error: 'forbidden', reason: null, detail, body: null }) as const;
const off = (reason: 'not_configured' | 'signed_out' | 'feature_disabled') => ({ kind: 'off', reason, detail: null }) as const;

it('says what could not be loaded, as a sentence, for every surface', () => {
  for (const [what, begins] of [
    ["Compass's decision", "Compass's decision"], ["what's happening here", "What's happening here"], ["this place's usual pattern", "This place's usual pattern"],
    ['the neighborhood pulse', 'The neighborhood pulse'], ['your open Compass session', 'Your open Compass session'], ['live opportunities here', 'Live opportunities here'],
    ['the Sense check', 'The Sense check'], ['your nudges', 'Your nudges'], ['the meeting places', 'The meeting places'], ['what changed at these places', 'What changed at these places'],
  ] as const) {
    assert.equal(failureLine(lost(), what), `${begins} could not be loaded. That does not mean there is nothing to tell you.`);
    assert.equal(failureLine(refused(null), what), `${begins} cannot be shown.`);
  }
  assert.equal(failureLine(lost(), 'the trip pulse', 'nothing changed'), 'The trip pulse could not be loaded. That does not mean nothing changed.');
});

it('adds the sentence of the server where it has one for people, and never a code or a raw error', () => {
  assert.equal(failureLine(refused('Only accepted crew can see this'), 'the trip pulse'), 'The trip pulse cannot be shown. Only accepted crew can see this.');
  assert.equal(failureLine(lost('SOURCE_DOWN — Live reports are paused.'), 'your nudges', 'you have none'), 'Your nudges could not be loaded. That does not mean you have none. Live reports are paused.');
  assert.equal(failureLine(lost('Network request failed'), 'your nudges', 'you have none'), 'Your nudges could not be loaded. That does not mean you have none. Check your connection.');
  for (const raw of ['TypeError: x is undefined', 'unreadable response', 'TRIP_PROJECTION_UNAVAILABLE: x', 'Your nudges could not be read']) {
    assert.equal(failureLine(lost(raw), 'your nudges', 'you have none'), 'Your nudges could not be loaded. That does not mean you have none.', raw);
  }
});

it('says nothing twice, and leaves out notes for developers: the messages that the server really sends', () => {
  const none = 'Your nudges could not be loaded. That does not mean you have none.', line = (detail: string) => failureLine(lost(detail), 'your nudges', 'you have none');
  assert.equal(line('Your recent nudges could not be read right now. Please try again shortly.'), `${none} Please try again shortly.`);
  for (const note of ['Canonical subject unavailable', 'Place visibility unavailable', 'Opportunity projection refused', 'Session refused', 'TRIP_PROJECTION_UNAVAILABLE — Freedom windows: The crew could not be read']) assert.equal(line(note), none, note);
  assert.equal(line('Your settings could not be read, so nothing was changed. Please try again shortly.'), `${none} Your settings could not be read, so nothing was changed. Please try again shortly.`); // this says more
  assert.equal(failureLine({ ...refused('Place unavailable'), status: 404 }, 'live opportunities here'), 'Live opportunities here cannot be shown. Place unavailable.'); // the reason of a refusal stays
});

it('too many requests is over in a moment, so it does not read like a refusal for good', () => {
  assert.equal(failureLine({ ...refused('Too many requests. Please try again later.'), status: 429 }, 'the neighborhood pulse'), 'The neighborhood pulse could not be loaded. That does not mean there is nothing to tell you. Too many requests. Please try again later.');
});

it('not asked at all is neither a failure nor an empty answer', () => {
  assert.equal(failureLine(off('signed_out'), 'your nudges'), 'Sign in to see your nudges.');
  for (const reason of ['feature_disabled', 'not_configured'] as const) assert.equal(failureLine(off(reason), 'your nudges'), 'This is not available yet.');
});
