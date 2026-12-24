/**
 * mediaPrivacy — the composer's privacy words are derived from one disclosure
 * table and never promise more than it says (census-media MD321 §22). The
 * table's agreement with the SERVER is proved separately, on the server side:
 * artifacts/api-server/src/test/mediaPrivacyClientParity.test.ts.
 *
 * Run: node --import tsx --test src/services/media/__tests__/mediaPrivacy.test.ts
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  COMPOSER_LOCATION_MODES,
  DISCLOSURE,
  LOCATION_CHOICES,
  NEIGHBORHOOD_ONLY_MODE_FLAG,
  locationChoices,
  disclosureFor,
  effectiveMode,
  locationPrivacyHint,
  locationRequestFields,
} from '../mediaPrivacy.ts';

describe('the disclosure table', () => {
  it('only `none` ever discloses the tagged place, and no mode lets any audience see more than another', () => {
    for (const m of COMPOSER_LOCATION_MODES) {
      assert.equal(DISCLOSURE[m].placeName, m === 'none', m);
      assert.equal(DISCLOSURE[m].anyAudienceSeesMore, false, m);
      assert.equal(DISCLOSURE[m].city && DISCLOSURE[m].country, true, `${m}: city and country stay on every post`);
    }
  });
  it('an unknown mode reads as a delayed one — never as `none`', () => {
    assert.equal(disclosureFor('publish_everything').placeName, false);
    assert.equal(disclosureFor(undefined).release, 'after_exit');
  });
  it('offers every mode the post API carries, exactly once — neighbourhood only while its flag is on', () => {
    // census-media §36: `neighborhood_only` (§34 "Show neighborhood only") is a
    // mode the post API parses, but the server refuses it until
    // media_neighborhood_only_mode_enabled, so the composer offers it only then.
    assert.deepEqual(
      [...locationChoices({ neighborhoodOnly: true }).map((c) => c.mode)].sort(),
      [...COMPOSER_LOCATION_MODES].sort(),
    );
    assert.deepEqual(
      [...LOCATION_CHOICES.map((c) => c.mode)].sort(),
      [...COMPOSER_LOCATION_MODES.filter((m) => m !== 'neighborhood_only')].sort(),
    );
  });
});

describe('effectiveMode — what the server will apply', () => {
  it('"Now" with a place attached is after-exit, because `none` is sent absent', () => {
    assert.equal(effectiveMode('none', true), 'delayed_until_exit');
    assert.equal(effectiveMode('none', false), 'none');
    for (const m of COMPOSER_LOCATION_MODES.filter((x) => x !== 'none')) assert.equal(effectiveMode(m, true), m);
  });
});

describe('locationPrivacyHint — words backed by the table', () => {
  const hint = (m: string, scheduledTime: Date | null = null) => locationPrivacyHint(m, { hasPlace: true, scheduledTime });
  it('no hint for a withheld place ever says it is completely hidden or visible to a circle', () => {
    for (const m of COMPOSER_LOCATION_MODES) {
      const h = hint(m);
      assert.doesNotMatch(h, /completely hidden/i, m);
      assert.doesNotMatch(h, /only people in your trusted circle/i, m);
      if (!disclosureFor(effectiveMode(m, true)).placeName && m !== 'delayed_until_exit' && m !== 'delayed_until_time' && m !== 'none') {
        assert.match(h, /city and country/i, `${m} must say what is still shared`);
      }
    }
  });
  it('the delayed modes say the whole post waits', () => {
    assert.match(hint('delayed_until_exit'), /Your post waits until you've left/);
    assert.match(hint('delayed_until_time', new Date(2026, 8, 26, 21, 30)), /Your post appears at /);
    assert.equal(hint('delayed_until_time', null), 'Pick a time for your post to appear.');
  });
  it('"Now" with a place does not claim to publish now', () => {
    assert.doesNotMatch(hint('none'), /^Published now/);
    assert.match(hint('none'), /held until you've left it/);
    assert.equal(locationPrivacyHint('none', { hasPlace: false }), 'Published now, with the place you tagged.');
  });
  it('"Trusted circle" says the circle sees no more than anyone', () => {
    assert.match(hint('trusted_circle_only'), /your Trusted Circle included/);
  });
});

describe('locationRequestFields — the wire is unchanged', () => {
  it('`none` is absent; a time is sent only for the timed mode', () => {
    const at = new Date('2026-09-26T21:30:00.000Z');
    assert.deepEqual(locationRequestFields('none', at), { locationPrivacyMode: undefined, publishAfterTime: null });
    assert.deepEqual(locationRequestFields('hidden', at), { locationPrivacyMode: 'hidden', publishAfterTime: null });
    assert.deepEqual(locationRequestFields('delayed_until_time', at), {
      locationPrivacyMode: 'delayed_until_time',
      publishAfterTime: '2026-09-26T21:30:00.000Z',
    });
    assert.deepEqual(locationRequestFields('garbage', null), { locationPrivacyMode: 'delayed_until_exit', publishAfterTime: null });
  });
});

describe('§34 "Show neighborhood only" (census-media §36)', () => {
  it('flag OFF: the composer offers exactly what it offered before — the same array', () => {
    assert.equal(locationChoices({ neighborhoodOnly: false }), LOCATION_CHOICES);
  });
  it('flag ON: "Neighbourhood" is offered once, just before "City only" (§34 order)', () => {
    const modes = locationChoices({ neighborhoodOnly: true }).map((c) => c.mode);
    assert.equal(modes.filter((m) => m === 'neighborhood_only').length, 1);
    assert.equal(modes.indexOf('neighborhood_only') + 1, modes.indexOf('city_only'));
  });
  it('reads the server flag by its seeded name', () => {
    assert.equal(NEIGHBORHOOD_ONLY_MODE_FLAG, 'media_neighborhood_only_mode_enabled');
  });
  it('says what the server does: the venue is withheld, at most the neighbourhood is shown, released now', () => {
    assert.equal(DISCLOSURE.neighborhood_only.placeName, false);
    assert.equal(DISCLOSURE.neighborhood_only.tier, 'neighborhood');
    assert.equal(DISCLOSURE.neighborhood_only.release, 'now');
    const hint = locationPrivacyHint('neighborhood_only', { hasPlace: true });
    assert.match(hint, /Nobody sees the place you tagged/);
    assert.match(hint, /At most its neighbourhood/);
    assert.doesNotMatch(hint, /with the place/);
  });
  it('is sent as itself (not dropped like `none`)', () => {
    assert.equal(locationRequestFields('neighborhood_only', null).locationPrivacyMode, 'neighborhood_only');
    assert.equal(effectiveMode('neighborhood_only', true), 'neighborhood_only');
  });
});

it('a place that cannot be watched is not promised to wait until somebody has left', () => {
  for (const mode of ['delayed_until_exit', 'none']) {
    assert.match(locationPrivacyHint(mode, { hasPlace: true, watched: false }), /waits 24 hours/);
    assert.doesNotMatch(locationPrivacyHint(mode, { hasPlace: true, watched: true }), /24 hours\. Others/);
  }
  assert.doesNotMatch(locationPrivacyHint('city_only', { hasPlace: true, watched: false }), /waits/);
});
