import { it } from 'node:test';
import assert from 'node:assert/strict';
import { contrastOf, readableOn } from '../readableOn.ts';
import { color } from '../tokens.ts';
import { getPlaceCategoryFallback } from '../../utils/placeCategoryFallback.ts';

const CATEGORIES = ['food', 'nightlife', 'activities', 'events', 'beaches', 'transport', 'places', 'for_you', 'arts', 'outdoors', 'shopping', 'services', 'health', 'lodging', 'parks', 'museums', 'landmarks', 'unknown'];

it('measures contrast as WCAG does', () => {
  assert.equal(contrastOf('#000', '#ffffff'), 21);
  assert.equal(contrastOf(color.paper, color.haze)?.toFixed(2), '1.21');
  assert.equal(contrastOf('rgba(0,0,0,0)', color.paper), 1);
  assert.equal(contrastOf('tomato', '#fff'), null);
});
it('the label of a place without a picture can be read on the pale ground of every category', () => {
  for (const name of CATEGORIES) {
    const ground = getPlaceCategoryFallback(name).color + '33';
    assert.ok(contrastOf(readableOn(ground), ground)! >= 4.5, name);
  }
});
it('keeps paper on dark grounds and takes ink when a ground cannot be read', () => {
  for (const ground of [color.ink, color.deep, color.mute]) assert.equal(readableOn(ground), color.paper);
  for (const ground of [color.haze, color.paper, 'transparent']) assert.equal(readableOn(ground), color.ink);
});
