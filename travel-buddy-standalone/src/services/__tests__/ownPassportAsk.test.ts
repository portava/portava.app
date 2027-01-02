/**
 * ownPassportAsk: what stays of the own Passport when it is read again.
 *
 * Run: node --import tsx/esm --test src/services/__tests__/ownPassportAsk.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { errorCopy } from '../../lib/errorCopy.ts';
import { NOT_REACHED, readingAgain, staysOpen, unanswered } from '../ownPassportAsk.ts';

const me = { id: 'me' }, cards: unknown[] = [], memories: unknown[] = [];
const asked = { profile: me, postcards: cards, memories };

test('the postcards are being read until the server has answered for them', () => {
  assert.equal(readingAgain(null, 'postcards', cards, true), false, 'nobody asked');
  assert.equal(readingAgain(asked, 'postcards', cards, true), true);
  assert.equal(readingAgain(asked, 'postcards', [], true), false, 'read again, and failed again');
  assert.equal(readingAgain(asked, 'postcards', cards, false), false, 'they were there: what was asked for was another part');
});

test('the memories too, each part for itself', () => {
  assert.equal(readingAgain(asked, 'memories', memories, true), true);
  assert.equal(readingAgain(asked, 'memories', [], true), false, 'the memories were answered; the postcards may still be waiting');
  assert.equal(readingAgain(asked, 'memories', cards, true), false);
});

test('without an answer the open Passport stays, and only then', () => {
  assert.equal(staysOpen(me, 'me', { refused: false }), true);
  assert.equal(staysOpen(me, 'me', { refused: true }), false, 'the server said no');
  assert.equal(staysOpen(me, 'me', null), false, 'nothing failed');
});

test('it does not stay for somebody else, for nobody, or when nothing was read', () => {
  assert.equal(staysOpen(me, 'you', { refused: false }), false);
  assert.equal(staysOpen(me, null, { refused: false }), false);
  assert.equal(staysOpen({ id: '' }, '', { refused: false }), false);
  assert.equal(staysOpen(null, 'me', { refused: false }), false);
});

test('only what says so counts as unanswered; every other failure is a no', () => {
  assert.equal(unanswered({ errorKind: 'network_unreachable' }), true);
  assert.equal(unanswered({ errorKind: 'unauthenticated', unanswered: true }), true, 'no token could be had to ask with');
  for (const errorKind of ['unauthenticated', 'forbidden', 'not_found', 'db_error', 'config_error', undefined]) assert.equal(unanswered({ errorKind }), false, errorKind ?? 'nothing said');
});

test('the words of a missing answer reach the page unchanged', () => {
  assert.equal(errorCopy(NOT_REACHED, 'Could not load profile'), NOT_REACHED);
});
