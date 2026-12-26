/** What a person reads when a change of the plan was refused: the server's sentence if it is one, and never its technical text. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PlanChangeError, planChangeWords } from '../planChangeError.ts';

const PAGE = 'Could not update item.';
const said = (message: unknown, status = 400) => planChangeWords(new PlanChangeError('updatePlanItem', status, { message }), PAGE);

describe('the words for a plan that could not be changed', () => {
  it('a sentence of the server for the person is shown as it is', () => {
    for (const sentence of [
      'Only the person who added this private plan can change it.', 'This plan follows your layover. Change it in the layover.', 'This trip is full',
      'Something in this trip is already fixed at that time. Choose another time.', 'This could not be saved. Please try again.',
    ]) assert.equal(said(sentence), sentence);
  });

  it('a technical text is replaced by the words of the page', () => {
    for (const text of ['Invalid ID', 'feature_disabled', 'expected_plan_version must be a positive integer', 'Idempotency-Key header is malformed', 'Invalid command']) assert.equal(said(text), PAGE, text);
  });

  it('so is no text at all, and an error of another kind', () => {
    for (const nothing of [undefined, null, '', '  ', 7]) assert.equal(said(nothing), PAGE);
    assert.equal(planChangeWords(new PlanChangeError('updatePlanItem', 500, null), PAGE), PAGE);
    assert.equal(planChangeWords(new TypeError('Network request failed'), PAGE), PAGE);
  });
});
