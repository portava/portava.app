/** The server's sentences are set as a person reads them, and nothing in them changes. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inOnePiece, inSentences } from '../layoverFormat.ts';

test('what stands behind a long dash becomes a sentence of its own, with every word kept', () => {
  assert.equal(inSentences('no routed travel time exists \u2014 plan with the distance'), 'No routed travel time exists. Plan with the distance.');
  assert.equal(inSentences('Security can take 30 minutes.'), 'Security can take 30 minutes.');
  assert.equal(inSentences('Is the desk open?'), 'Is the desk open?');
  assert.equal(inSentences('live queue times at immigration'), 'Live queue times at immigration');
});

test('a bare code stays exactly what it is', () => {
  assert.equal(inSentences('provider_unavailable'), 'provider_unavailable');
  assert.equal(inSentences(''), '');
});

test('a thought between a pair of dashes stays inside its sentence', () => {
  assert.equal(
    inSentences('Whether your flights are on separate tickets changes this answer \u2014 you would have to check in again \u2014 so we won\'t say it\'s safe to leave.'),
    'Whether your flights are on separate tickets changes this answer (you would have to check in again) so we won\'t say it\'s safe to leave.',
  );
  // Two sentences with a dash each are no pair.
  assert.equal(inSentences('Security is slow \u2014 allow an hour. The bags are late \u2014 ask the desk.'), 'Security is slow. Allow an hour. The bags are late. Ask the desk.');
});

test('an hour stays in one piece at the end of a line, whatever space the phone writes before "PM"', () => {
  assert.equal(inOnePiece('5:20 PM'), '5:20\u00A0PM');
  assert.equal(inOnePiece('5:20\u202FPM'), '5:20\u00A0PM');
  assert.equal(inOnePiece('17:20'), '17:20');
});
